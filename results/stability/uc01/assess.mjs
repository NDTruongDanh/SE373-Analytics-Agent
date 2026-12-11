import fs from 'node:fs';
import path from 'node:path';
const root='results/stability/uc01',files=fs.readFileSync('evals/uc01/cases.jsonl','utf8').trim().split(/\r?\n/).map(JSON.parse);
const ids=new Map(files.map(c=>[c.id,c])),byQuestion=new Map(files.map(c=>[c.question,c.id]));
function jsonLines(p){if(!fs.existsSync(p))return [];return fs.readFileSync(p,'utf8').replace(/^\uFEFF/,'').split(/\r?\n/).filter(Boolean).map((line,i)=>{try{return JSON.parse(line)}catch{throw Error(p+': invalid JSONL line '+(i+1))}})}
function assess(n){
 const dir=path.join(root,'attempt-'+n),result=JSON.parse(fs.readFileSync(path.join(dir,'uc01.json'),'utf8')),audit=jsonLines(path.join(dir,'logs','mcp_audit.jsonl'));
 const traceDirs=fs.readdirSync(path.join(dir,'tmp')).filter(x=>x.startsWith('se373-eval-'));
 if(traceDirs.length!==1)throw Error('unexpected trace directories for '+n);
 const traceDir=path.join(dir,'tmp',traceDirs[0]),mapping=new Map();
 for(const a of audit){let id=byQuestion.get(a.params?.query);if(a.tool==='search_semantic_layer'&&id){let set=mapping.get(id)??new Set();set.add(a.runId);mapping.set(id,set)}}
 const grades=Object.fromEntries(result.cases.map(x=>[x.id,x]));
 if(result.cases.length!==files.length || Object.keys(grades).length!==files.length || files.some(c=>!grades[c.id]||typeof grades[c.id].exPass!=='boolean'))throw Error('Incomplete or mismatched benchmark result for attempt '+n);
 const diagnostics=[],missing=[];
 for(const c of files){
  const rs=mapping.get(c.id);if(!rs||rs.size!==1){missing.push({id:c.id,runIds:rs?[...rs]:[]});continue}
  const runId=[...rs][0],traceFile=path.join(traceDir,runId+'.jsonl');
  if(!fs.existsSync(traceFile)){missing.push({id:c.id,runIds:[runId],error:'missing trace'});continue}
  const events=jsonLines(traceFile),repair=events.filter(x=>x.node==='repair'&&x.type==='node_done'),firstFailed=repair.some(x=>x.payload?.nextAttempt===2);
  const firstRepair=events.findIndex(x=>x.node==='repair'&&x.type==='node_done'&&x.payload?.nextAttempt===2);
  const recovered=firstFailed&&events.slice(firstRepair+1).some(x=>x.type==='tool_call'&&x.node==='run'&&x.payload?.tool==='run_query'&&x.payload?.ok===true)&&grades[c.id]?.status==='ok';
  diagnostics.push({id:c.id,runId,firstFailed,recovered,repairs:repair.length,runQueryCount:events.filter(x=>x.type==='tool_call'&&x.payload?.tool==='run_query').length,status:grades[c.id]?.status,exPass:grades[c.id]?.exPass,trace:traceFile});
 }
 const breakdown={};
 for(const difficulty of ['easy','medium','hard']){const cases=files.filter(x=>x.difficulty===difficulty),passed=cases.filter(x=>grades[x.id]?.exPass===true).length;breakdown[difficulty]={passed,total:cases.length,rate:passed/cases.length}}
 const cases=result.cases,firstFailed=diagnostics.filter(x=>x.firstFailed),recovered=firstFailed.filter(x=>x.recovered);
 const unanswerableIds=['uc01-28','uc01-29','uc01-30'];
 const res={attempt:n,datasetVersion:result.datasetVersion,total:cases.length,overall:{passed:cases.filter(x=>x.exPass).length,total:cases.length,rate:cases.filter(x=>x.exPass).length/cases.length},breakdown,unanswerable:{passed:unanswerableIds.filter(x=>grades[x]?.exPass&&grades[x]?.status==='cannot_answer').length,total:3,zeroQuery:unanswerableIds.filter(id=>diagnostics.some(d=>d.id===id&&d.runQueryCount===0)).length,answerText:'NOT VERIFIED: runner does not export successful answerText'},rateLimited:{count:cases.filter(x=>x.rateLimited).length,total:cases.length},repairRecovery:{denominator:firstFailed.length,numerator:recovered.length,rate:firstFailed.length?recovered.length/firstFailed.length:null,completeMapping:missing.length===0,definition:'First failed SQL proposal produces repair nextAttempt=2; recovery requires later successful run_query and final ok.'},missingMapping:missing,repairEvidence:firstFailed,failed:cases.filter(x=>!x.exPass).map(x=>({id:x.id,status:x.status,note:x.note}))};
 fs.writeFileSync(path.join(dir,'independent-assessment.json'),JSON.stringify(res,null,2)+'\n');
 return res;
}
const completed=process.argv.slice(2).map(Number);for(const n of completed){let v=assess(n);console.log(JSON.stringify(v))}
if(completed.length===3){
 const runs=completed.map(n=>JSON.parse(fs.readFileSync(path.join(root,'attempt-'+n,'uc01.json'),'utf8')));
 const passing=files.filter(c=>runs.every(r=>r.cases.find(x=>x.id===c.id)?.exPass===true)).map(x=>x.id);
 const unstable=files.filter(c=>new Set(runs.map(r=>r.cases.find(x=>x.id===c.id)?.exPass)).size>1).map(x=>x.id);
 fs.writeFileSync(path.join(root,'pass3.json'),JSON.stringify({total:files.length,passed:passing.length,rate:passing.length/files.length,passing,unstable},null,2)+'\n');
 console.log('pass^3 '+passing.length+'/'+files.length);
}
