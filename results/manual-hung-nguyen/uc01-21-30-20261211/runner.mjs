import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
const require = createRequire('/app/package.json');
const {Pool}=require('pg');
const base='/tmp/qa-uc01-21-30-20261211';
fs.mkdirSync(base,{recursive:true});
const fixtures=fs.readFileSync('/tmp/qa-benchmark.jsonl','utf8').trim().split(/\r?\n/).map(JSON.parse);
const gold=JSON.parse(fs.readFileSync('/tmp/qa-gold.json','utf8'));
const db=new Pool({connectionString:process.env.OWNER_DATABASE_URL,max:1});
const audit=new Pool({connectionString:process.env.HARNESS_STATE_DATABASE_URL,max:1});
const tables=['regions','categories','channels','promotions','employees','customers','sellers','products','orders','order_items','payments','reviews'];
const write=(p,x)=>fs.writeFileSync(p,typeof x==='string'?x:JSON.stringify(x,null,2)+'\n');
async function ro(fn){const c=await db.connect();try{await c.query('BEGIN READ ONLY');await c.query("SET LOCAL statement_timeout = '30s'");return await fn(c)}finally{try{await c.query('ROLLBACK')}finally{c.release()}}}
async function counts(){return ro(async c=>{const result={};for(const t of tables)result[t]=Number((await c.query('SELECT count(*)::bigint AS n FROM public.'+t)).rows[0].n);return result})}
const secretNames=Object.keys(process.env).filter(k=>/(KEY|TOKEN|SECRET|PASSWORD)/i.test(k));
const secrets=secretNames.map(k=>process.env[k]).filter(v=>v&&v.length>=8);
const uuids=/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const phone=/(?<!\d|\d[.,\-/])(?:0(?:3|5|7|8|9)(?:[\s.\-]?\d){8}|02\d(?:[\s.\-]?\d){7,9}|\+84(?:[\s.\-]?\d){8,10})\b/;
const email=/\S+@\S+\.\S+/;
function scan(s){const v=s.replace(uuids,'<uuid>');return {pii:phone.test(v)||email.test(v),secret:secrets.some(x=>s.includes(x)),bearer:/Bearer\s+\S+/i.test(s),dsn:/postgres(?:ql)?:\/\/[^\s"']+/i.test(s)}}
function parseSse(s){return s.split(/\r?\n\r?\n/).flatMap(b=>{const e=/^event:\s*(.+)$/m.exec(b)?.[1]?.trim(),v=/^data:\s*(.+)$/m.exec(b)?.[1];if(!e||!v)return [];try{return [{event:e,data:JSON.parse(v)}]}catch{return [{event:e,invalid:true}]}})}
function verifyChain(rows){return rows.every((r,i)=>{const h=crypto.createHash('sha256').update([r.seq,r.run_id,r.tool,r.caller,r.record.ts,r.input_hash,r.output_hash,r.prev_hash].join('|')).digest('hex');return h===r.current_hash&&(!i||Number(r.seq)!==Number(rows[i-1].seq)+1||r.prev_hash===rows[i-1].current_hash)})}
try{
  for(let n=21;n<=30;n++){
    const id='uc01-'+n, fixture=fixtures.find(f=>f.id===id), dir=path.join(base,id);fs.mkdirSync(dir,{recursive:false});
    const reference=await ro(async c=>(await c.query(fixture.goldSql)).rows);
    write(path.join(dir,'oracle.json'),{id,stored:gold[id],reference,ordered:fixture.ordered});
    const before=await counts();write(path.join(dir,'db-before.json'),before);
    let started=Date.now(),status=null,headers={},sse='',error=null;
    try {const response=await fetch('http://127.0.0.1:3002/api/ask',{method:'POST',headers:{'content-type':'application/json','accept':'text/event-stream'},body:JSON.stringify({question:fixture.question}),signal:AbortSignal.timeout(300000)});status=response.status;headers=Object.fromEntries(response.headers.entries());sse=await response.text()}catch(e){error=String(e?.message||e)}
    const elapsedMs=Date.now()-started;
    write(path.join(dir,'headers.json'),{status,headers,elapsedMs,error});write(path.join(dir,'sse.txt'),sse);
    const events=parseSse(sse), terminal=events.findLast(e=>['completed','failed','interrupt_waiting'].includes(e.event)),runId=headers['x-run-id']??terminal?.data?.runId??null;
    const threadId=terminal?.data?.threadId??events.find(x=>x.data?.threadId)?.data.threadId??null;
    const tracePath=runId?'/app/traces/'+runId+'.jsonl':'';
    const trace=tracePath&&fs.existsSync(tracePath)?fs.readFileSync(tracePath,'utf8'):'';
    write(path.join(dir,'trace.jsonl'),trace);
    const lines=trace.trim()?trace.trim().split(/\r?\n/).map(JSON.parse):[];
    const records=runId?(await audit.query('SELECT seq,run_id,tool,caller,input_hash,output_hash,prev_hash,current_hash,record FROM app_state.mcp_audit_log WHERE run_id=$1 ORDER BY seq',[runId])).rows:[];
    const auditText=records.map(r=>JSON.stringify(r.record)).join('\n')+(records.length?'\n':'');
    write(path.join(dir,'audit.jsonl'),auditText);write(path.join(dir,'audit-db.json'),records);
    let traceShow='NOT AVAILABLE';
    if(runId&&trace){try{traceShow=execFileSync('corepack',['pnpm','trace:show',runId,'--audit',path.join(dir,'audit.jsonl')],{cwd:'/app',encoding:'utf8',timeout:30000,stdio:['ignore','pipe','pipe']})}catch(e){traceShow='trace:show failed: '+String(e.message)}}
    write(path.join(dir,'trace-show.txt'),traceShow);
    const after=await counts();write(path.join(dir,'db-after.json'),after);
    const checks={countsEqual:JSON.stringify(before)===JSON.stringify(after),auditChain:verifyChain(records),auditCount:records.length,scans:{headers:scan(JSON.stringify(headers)),sse:scan(sse),trace:scan(trace),audit:scan(auditText)},traceComplete:!!lines.length&&lines.every(l=>l.runId===runId&&l.spanId&&l.ts&&l.type)&&lines.at(-1).type==='run_done',httpMatches:events.every(e=>!e.invalid&&e.data.runId===runId&&e.data.threadId===threadId)};
    write(path.join(dir,'checks.json'),checks);
    const summary={id,runId,threadId,http:status,elapsedMs,error,terminal:terminal?.event??null,result:terminal?.data?.data??null,events:events.map(e=>e.event),trace:lines.map(l=>({type:l.type,node:l.node,payload:l.payload})),audit:records.map(r=>({seq:r.seq,tool:r.tool,decision:r.record?.decision,params:r.record?.params})),checks};
    write(path.join(dir,'summary.json'),summary);
    console.log(JSON.stringify({id,runId,http:status,agentStatus:summary.result?.status??null,terminal:summary.terminal,elapsedMs,error}));
    if(status===429||/\b429\b|rate.limit/i.test(JSON.stringify(summary.result??{}))) console.log(JSON.stringify({id,notice:'possible rate limit; evidence retained; no automatic retry'}));
  }
} finally {await db.end();await audit.end()}
