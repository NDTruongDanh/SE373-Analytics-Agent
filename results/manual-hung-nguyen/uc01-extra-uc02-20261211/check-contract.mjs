import fs from 'node:fs';
import { SseProgressEventSchema, SSE_EVENT_NAMES } from '/app/packages/contracts/dist/index.js';
for(const id of ['UC01-STD-01','UC01-HARD-01','UC01-REPAIR-01','UC02-01','UC02-02','UC02-03','UC02-04']){
 const dir='/tmp/qa-extra-run-20261211/'+id+'/attempt-1',s=fs.readFileSync(dir+'/sse.txt','utf8');
 const events=s.split(/\r?\n\r?\n/).filter(x=>x.trim()).map(b=>{const name=/^event:\s*(.+)$/m.exec(b)?.[1]?.trim(),raw=/^data:\s*(.+)$/m.exec(b)?.[1];try{const data=JSON.parse(raw);return {name,ok:SSE_EVENT_NAMES.includes(name)&&name===data.event&&SseProgressEventSchema.safeParse(data).success}}catch{return {name,ok:false}}});
 let result={count:events.length,invalid:events.filter(x=>!x.ok)};fs.writeFileSync(dir+'/sse-contract.json',JSON.stringify(result,null,2));console.log(id+': events='+events.length+', invalid='+result.invalid.length);
}
