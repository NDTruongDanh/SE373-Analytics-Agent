import fs from 'node:fs/promises';
const base='results/manual-hung-nguyen/uc01-clarification-20261212';
const ids=['uc01-09','uc01-10','uc01-13','uc01-23','uc01-26','uc01-27'];
const cases=(await fs.readFile('evals/uc01/cases.jsonl','utf8')).trim().split(/\r?\n/).map(JSON.parse);
const references=(await fs.readFile(`${base}/reference.jsonl`,'utf8')).replace(/^\uFEFF/,'').trim().split(/\r?\n/).map(JSON.parse);
const range='2026-07-01/2026-10-01';
function events(text){return text.split(/\r?\n\r?\n/).filter(Boolean).map(part=>{const raw=/^data:\s*(.+)$/m.exec(part)?.[1];if(!raw)return null;try{return JSON.parse(raw)}catch{return null}}).filter(Boolean)}
async function request(dir,name,url,body){
  for(let attempt=1;attempt<=2;attempt++){
    const prefix=`${dir}/${name}-attempt-${attempt}`;let response;
    try{
      response=await fetch(url,{method:'POST',headers:{'content-type':'application/json',accept:'text/event-stream'},body:JSON.stringify(body),signal:AbortSignal.timeout(240000)});
      const headers=Object.fromEntries(response.headers.entries());
      await fs.writeFile(`${prefix}-headers.json`,JSON.stringify({status:response.status,headers},null,2));
      await fs.writeFile(`${prefix}-sse.txt`,'');let text='';const reader=response.body?.getReader();const decoder=new TextDecoder();
      if(reader){for(;;){const part=await reader.read();if(part.done)break;const chunk=decoder.decode(part.value,{stream:true});text+=chunk;await fs.appendFile(`${prefix}-sse.txt`,chunk)}const final=decoder.decode();text+=final;await fs.appendFile(`${prefix}-sse.txt`,final)}
      if(response.status===429&&attempt===1){console.log(JSON.stringify({stage:name,status:429,retry:true}));continue}
      return {http:response.status,headers,text,events:events(text),attempt};
    }catch(e){await fs.writeFile(`${prefix}-error.txt`,String(e));return {http:response?.status??null,headers:{},text:'',events:[],attempt,error:String(e)}}
  }
  throw Error('unreachable');
}
for(const id of ids){
  const dir=`${base}/${id}`;await fs.mkdir(dir,{recursive:false});const c=cases.find(x=>x.id===id),ref=references.find(x=>x.id===id);const started=Date.now();
  const first=await request(dir,'ask','http://127.0.0.1:3002/api/ask',{question:c.question});
  const interrupt=first.events.find(x=>x.event==='interrupt_waiting');const pending=interrupt?.data?.pendingClarification;const runId=first.headers['x-run-id'];
  const valid=first.http===200&&interrupt?.data?.action==='clarify_then_query'&&pending?.field==='timeRange'&&typeof pending.question==='string'&&pending.question.trim().length>0&&Array.isArray(pending.options)&&pending.options.length>=2&&pending.options.length<=4&&pending.options.includes(range)&&typeof interrupt?.data?.checkpointId==='string'&&interrupt.runId===runId;
  let resumed=null;
  if(valid)resumed=await request(dir,'resume',`http://127.0.0.1:3002/api/runs/${encodeURIComponent(runId)}/resume`,{value:range,checkpointId:interrupt.data.checkpointId});
  const end=resumed?.events.find(x=>x.event==='completed');const data=end?.data;const rows=data?.resultPreview??[];const expected=ref.rows[0].n;const actual=rows.length===1?Number(Object.values(rows[0])[0]):null;
  const answer=String(data?.answerText??'').replace(/(?<=\d)[.,\s](?=\d{3}(?:\D|$))/g,'');const answerMatches=new RegExp(`(?<!\\d)${expected}(?!\\d)`).test(answer);
  const summary={id,question:c.question,runId,threadId:interrupt?.threadId,askHttp:first.http,askAttempts:first.attempt,clarificationValid:!!valid,selectedRange:valid?range:null,offeredOptions:pending?.options??[],resumeHttp:resumed?.http??null,resumeAttempts:resumed?.attempt??null,resumeStatus:data?.status??null,actualRows:rows,expectedRows:ref.rows,rowsMatch:actual===expected,answerMatches,elapsedMs:Date.now()-started,overall:valid&&resumed?.http===200&&data?.status==='ok'&&actual===expected&&answerMatches?'PASS':'FAIL'};
  await fs.writeFile(`${dir}/summary.json`,JSON.stringify(summary,null,2)+'\n');console.log(JSON.stringify({id,overall:summary.overall,runId,clarificationValid:summary.clarificationValid,resumeStatus:summary.resumeStatus,rowsMatch:summary.rowsMatch,answerMatches,elapsedMs:summary.elapsedMs}));
}
