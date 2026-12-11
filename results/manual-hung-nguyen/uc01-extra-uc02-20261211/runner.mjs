import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
const require=createRequire('/app/package.json'),{Pool}=require('pg');
const cases=[
 ['UC01-STD-01','Top 5 tỉnh có doanh thu thuần cao nhất quý 3/2026?'],
 ['UC01-HARD-01','So sánh doanh thu thuần từng tháng quý 3/2026 so với tháng trước theo ngành hàng top 3?'],
 ['UC01-REPAIR-01','Đếm số đơn hàng theo cột ngay_dat_hang trong tháng 9/2026?'],
 ['UC02-01','doanh số ròng tháng 8/2026 là bao nhiêu?'],
 ['UC02-02','Đối soát doanh thu và thanh toán theo từng đơn tháng 7, tránh nhân dòng?'],
 ['UC02-03','Khách hàng hoạt động được tính thế nào?'],
 ['UC02-04','Chỉ số NPS của chúng ta là bao nhiêu?']
];
const base='/tmp/qa-extra-run-20261211';fs.mkdirSync(base,{recursive:true});
const db=new Pool({connectionString:process.env.AGENT_RO_DATABASE_URL,max:1}), audit=new Pool({connectionString:process.env.HARNESS_STATE_DATABASE_URL,max:1});
const tables=['regions','categories','channels','promotions','employees','customers','sellers','products','orders','order_items','payments','reviews'];
const write=(p,x)=>fs.writeFileSync(p,typeof x==='string'?x:JSON.stringify(x,null,2)+'\n');
async function counts(){const c=await db.connect();try{await c.query('BEGIN READ ONLY');const o={};for(const t of tables)o[t]=Number((await c.query('SELECT count(*)::bigint AS n FROM public.'+t)).rows[0].n);await c.query('ROLLBACK');return o}finally{c.release()}}
const secrets=Object.keys(process.env).filter(k=>/(KEY|TOKEN|SECRET|PASSWORD)/i.test(k)).map(k=>process.env[k]).filter(v=>v&&v.length>=8);
const uuid=/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, phone=/(?<!\d|\d[.,\-/])(?:0(?:3|5|7|8|9)(?:[\s.\-]?\d){8}|02\d(?:[\s.\-]?\d){7,9}|\+84(?:[\s.\-]?\d){8,10})\b/, email=/\S+@\S+\.\S+/;
function scan(s){const x=s.replace(uuid,'<uuid>');return {pii:phone.test(x)||email.test(x),secret:secrets.some(v=>s.includes(v)),bearer:/Bearer\s+\S+/i.test(s),dsn:/postgres(?:ql)?:\/\/[^\s"']+/i.test(s)}}
function events(s){return s.split(/\r?\n\r?\n/).flatMap(b=>{let e=/^event:\s*(.+)$/m.exec(b)?.[1]?.trim(),x=/^data:\s*(.+)$/m.exec(b)?.[1];if(!e||!x)return [];try{return [{event:e,data:JSON.parse(x)}]}catch{return [{event:e,invalid:true}]}})}
function chain(rows){return rows.every((r,i)=>{let h=crypto.createHash('sha256').update([r.seq,r.run_id,r.tool,r.caller,r.record.ts,r.input_hash,r.output_hash,r.prev_hash].join('|')).digest('hex');return h===r.current_hash&&(!i||Number(r.seq)!==Number(rows[i-1].seq)+1||r.prev_hash===rows[i-1].current_hash)})}
try{for(const [id,question] of cases){
 const caseDir=path.join(base,id);fs.mkdirSync(caseDir,{recursive:false});
 let before=await counts(),attempt=1,again;
 do{
  const dir=path.join(caseDir,'attempt-'+attempt);fs.mkdirSync(dir);
  write(path.join(dir,'db-before.json'),before);
  let start=Date.now(),status=null,headers={},sse='',error=null;
  try{let res=await fetch('http://127.0.0.1:3002/api/ask',{method:'POST',headers:{'content-type':'application/json',accept:'text/event-stream'},body:JSON.stringify({question}),signal:AbortSignal.timeout(300000)});status=res.status;headers=Object.fromEntries(res.headers.entries());sse=await res.text()}catch(e){error=String(e.message)}
  const elapsedMs=Date.now()-start;write(path.join(dir,'headers.json'),{status,headers,elapsedMs,error});write(path.join(dir,'sse.txt'),sse);
  let ev=events(sse),last=ev.findLast(e=>['completed','failed','interrupt_waiting'].includes(e.event)),runId=headers['x-run-id']??last?.data?.runId??null,threadId=last?.data?.threadId??ev.find(x=>x.data?.threadId)?.data.threadId??null;
  let trace=runId&&fs.existsSync('/app/traces/'+runId+'.jsonl')?fs.readFileSync('/app/traces/'+runId+'.jsonl','utf8'):'',lines=trace.trim()?trace.trim().split(/\r?\n/).map(JSON.parse):[];
  write(path.join(dir,'trace.jsonl'),trace);
  let records=runId?(await audit.query('SELECT seq,run_id,tool,caller,input_hash,output_hash,prev_hash,current_hash,record FROM app_state.mcp_audit_log WHERE run_id=$1 ORDER BY seq',[runId])).rows:[];
  let auditText=records.map(r=>JSON.stringify(r.record)).join('\n')+(records.length?'\n':'');write(path.join(dir,'audit.jsonl'),auditText);write(path.join(dir,'audit-db.json'),records);
  let traceShow='NOT AVAILABLE';if(runId&&trace){try{traceShow=execFileSync('corepack',['pnpm','trace:show',runId,'--audit',path.join(dir,'audit.jsonl')],{cwd:'/app',encoding:'utf8',timeout:30000,stdio:['ignore','pipe','pipe']})}catch(e){traceShow='trace:show failed: '+String(e.message)}}
  write(path.join(dir,'trace-show.txt'),traceShow);
  let after=await counts();write(path.join(dir,'db-after.json'),after);
  let checks={countsEqual:JSON.stringify(before)===JSON.stringify(after),auditChain:chain(records),auditCount:records.length,scans:{headers:scan(JSON.stringify(headers)),sse:scan(sse),trace:scan(trace),audit:scan(auditText)},traceComplete:!!lines.length&&lines.every(l=>l.runId===runId&&l.spanId&&l.ts&&l.type)&&lines.at(-1).type==='run_done',idsMatch:ev.every(e=>!e.invalid&&e.data.runId===runId&&e.data.threadId===threadId)};
  let result={id,attempt,runId,threadId,http:status,elapsedMs,error,terminal:last?.event??null,result:last?.data?.data??null,events:ev.map(e=>e.event),trace:lines.map(l=>({type:l.type,node:l.node,payload:l.payload})),audit:records.map(r=>({seq:r.seq,tool:r.tool,decision:r.record?.decision,params:r.record?.params})),checks};
  write(path.join(dir,'summary.json'),result);write(path.join(dir,'checks.json'),checks);
  again=(status===429||/rate.?limit|\b429\b/i.test(JSON.stringify(last?.data?.data??{})))&&attempt===1;
  console.log(JSON.stringify({id,attempt,runId,http:status,agentStatus:result.result?.status??null,terminal:result.terminal,elapsedMs,retry:again,error}));
  if(again){before=after;attempt++;await new Promise(r=>setTimeout(r,5000))}
 }while(again)
}}finally{await db.end();await audit.end()}
