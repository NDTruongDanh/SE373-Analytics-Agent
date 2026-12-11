import fs from 'node:fs';
import {SseProgressEventSchema} from '/app/packages/contracts/dist/answers.js';
const entries=[['09','20261212'],['10','20261212-fix'],['13','20261212'],['23','20261212'],['26','20261212'],['27','20261212-final']];
const results=[];
for(const [id,folder] of entries){
 const dir=`/qa/uc01-clarification-${folder}/uc01-${id}/`;
 const summary=JSON.parse(fs.readFileSync(dir+'summary.json','utf8'));
 for(const phase of ['ask','resume']){
  const raw=fs.readFileSync(dir+phase+'-attempt-1-sse.txt','utf8');
  const events=raw.split(/\r?\n\r?\n/).filter(Boolean).map(part=>JSON.parse(/^data:\s*(.+)$/m.exec(part)[1]));
  const errors=events.flatMap((e,i)=>{const r=SseProgressEventSchema.safeParse(e);return r.success?[]:[{index:i,event:e.event,issues:r.error.issues.map(x=>x.message)}]});
  results.push({id:'UC01-'+id,phase,count:events.length,idsMatch:events.every(e=>e.runId===summary.runId&&e.threadId===summary.threadId),errors});
 }
}
fs.writeFileSync('/qa/uc01-clarification-20261212-final/sse-contract.json',JSON.stringify(results,null,2)+'\n');
console.log(JSON.stringify(results));
