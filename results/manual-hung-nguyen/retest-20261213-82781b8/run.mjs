import fs from 'node:fs/promises';
import path from 'node:path';
const base = 'results/manual-hung-nguyen/retest-20261213-82781b8';
const cases = [
  ['UC01-09', 'Có bao nhiêu đơn hàng?', true],
  ['UC01-10', 'Có bao nhiêu dòng hàng trong đơn?', true],
  ['UC01-13', 'Có bao nhiêu đơn ở trạng thái pending?', true],
  ['UC01-21', 'Có bao nhiêu người bán thuộc vùng Tây?', false],
];
const range = '2026-07-01/2026-10-01';
function parse(s) { return s.split(/\r?\n\r?\n/).flatMap(b => { const raw = /^data:\s*(.+)$/m.exec(b)?.[1]; if (!raw) return []; try { return [JSON.parse(raw)]; } catch { return []; } }); }
async function request(dir, phase, url, body) {
  for (let attempt=1; attempt<=2; attempt++) {
    const prefix=path.join(dir, `${phase}-attempt-${attempt}`), started=Date.now(); let response;
    try {
      response=await fetch(url, {method:'POST', headers:{'content-type':'application/json',accept:'text/event-stream'}, body:JSON.stringify(body), signal:AbortSignal.timeout(240000)});
      const headers=Object.fromEntries(response.headers.entries());
      await fs.writeFile(`${prefix}-headers.json`,JSON.stringify({status:response.status,headers},null,2),{flag:'wx'});
      await fs.writeFile(`${prefix}-sse.txt`,'',{flag:'wx'});
      let text=''; const reader=response.body?.getReader(), decoder=new TextDecoder();
      if(reader) { for (;;) { const part=await reader.read(); if(part.done) break; const chunk=decoder.decode(part.value,{stream:true}); text+=chunk; await fs.appendFile(`${prefix}-sse.txt`,chunk); } const tail=decoder.decode(); text+=tail; await fs.appendFile(`${prefix}-sse.txt`,tail); }
      const events=parse(text), limited=response.status===429 || events.some(x=>/rate.?limit|\b429\b/i.test(JSON.stringify(x.data??{})));
      if(limited && attempt===1) { console.log(JSON.stringify({phase,attempt,rateLimited:true,retry:true})); continue; }
      return {http:response.status,headers,events,attempt,rateLimited:limited,elapsedMs:Date.now()-started};
    } catch(error) { await fs.writeFile(`${prefix}-error.txt`,String(error),{flag:'wx'}); return {http:response?.status??null,events:[],attempt,error:String(error),elapsedMs:Date.now()-started}; }
  }
}
const oracle=JSON.parse(await fs.readFile(`${base}/reference.json`,'utf8'));
for (const [id, question, needsRange] of cases) {
  const dir=path.join(base,id); await fs.mkdir(dir,{recursive:false});
  const ask=await request(dir,'ask','http://127.0.0.1:3004/api/ask',{question});
  const interrupt=ask.events.find(x=>x.event==='interrupt_waiting'), pending=interrupt?.data?.pendingClarification, runId=ask.headers?.['x-run-id'];
  const clarificationValid=needsRange && ask.http===200 && interrupt?.data?.action==='clarify_then_query' && pending?.field==='timeRange' && Array.isArray(pending.options) && pending.options.includes(range) && typeof interrupt?.data?.checkpointId==='string' && interrupt.runId===runId;
  let resume;
  if(clarificationValid) resume=await request(dir,'resume',`http://127.0.0.1:3004/api/runs/${encodeURIComponent(runId)}/resume`,{value:range,checkpointId:interrupt.data.checkpointId});
  const end=(resume??ask).events.findLast(x=>['completed','failed','interrupt_waiting'].includes(x.event));
  const result=end?.data??null;
  const summary={id,question,sourceCommit:'82781b89e7313a4590becc871714f273e67176ed',runId,threadId:end?.threadId??interrupt?.threadId,askHttp:ask.http,askAttempt:ask.attempt,askRateLimited:ask.rateLimited??false,clarificationValid:needsRange?!!clarificationValid:null,selectedRange:clarificationValid?range:null,resumeHttp:resume?.http??null,resumeAttempt:resume?.attempt??null,resumeRateLimited:resume?.rateLimited??false,status:result?.status??null,terminal:end?.event??null,result,expectedRows:oracle.references[id].rows,elapsedMs:ask.elapsedMs+(resume?.elapsedMs??0)};
  await fs.writeFile(path.join(dir,'summary.json'),JSON.stringify(summary,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify({id,runId,http:ask.http,resume:resume?.http??null,status:summary.status,terminal:summary.terminal,elapsedMs:summary.elapsedMs}));
}
