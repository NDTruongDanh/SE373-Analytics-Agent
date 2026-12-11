import fs from 'node:fs';
import { SseProgressEventSchema, SSE_EVENT_NAMES } from '/app/packages/contracts/dist/index.js';
for(let n=21;n<=30;n++){
 const dir=`/tmp/qa-uc01-21-30-20261211/uc01-${n}`;
 const s=fs.readFileSync(`${dir}/sse.txt`,'utf8');
 const events=s.split(/\r?\n\r?\n/).filter(x=>x.trim()).map(b=>{const name=/^event:\s*(.+)$/m.exec(b)?.[1]?.trim(), raw=/^data:\s*(.+)$/m.exec(b)?.[1];try{const data=JSON.parse(raw);return {name,ok:SSE_EVENT_NAMES.includes(name)&&name===data.event&&SseProgressEventSchema.safeParse(data).success}}catch{return {name,ok:false}}});
 const result={count:events.length,invalid:events.filter(e=>!e.ok)};
 fs.writeFileSync(`${dir}/sse-contract.json`,JSON.stringify(result,null,2));
 console.log(`uc01-${n}: events=${events.length}, invalid=${result.invalid.length}`);
}
