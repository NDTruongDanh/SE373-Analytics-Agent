import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { execFileSync } from 'node:child_process';
import { SseProgressEventSchema } from '/app/packages/contracts/dist/answers.js';
const {Pool}=createRequire('/app/package.json')('pg');
const base='/qa/retest-20261213-82781b8';
const read=(p)=>fs.readFile(p,'utf8');
const db=new Pool({connectionString:process.env.HARNESS_STATE_DATABASE_URL,max:1});
const ro=new Pool({connectionString:process.env.AGENT_RO_DATABASE_URL,max:1});
const dirs=(await fs.readdir(base,{withFileTypes:true})).filter(x=>x.isDirectory()).map(x=>x.name);
const secrets=Object.entries(process.env).filter(([key,value])=>/(KEY|TOKEN|SECRET|PASSWORD)/i.test(key)&&value&&value.length>=8).map(([,value])=>value);
const parseEvents=s=>s.split(/\r?\n\r?\n/).flatMap(part=>{const raw=/^data:\s*(.+)$/m.exec(part)?.[1];if(!raw)return [];try{return [JSON.parse(raw)]}catch{return []}});
const log=(await read('/app/logs/mcp_audit.jsonl')).split(/\r?\n/).flatMap(line=>{try{return [JSON.parse(line)]}catch{return []}});
const summaries=[];
try{
 for(const name of dirs){
  const dir=`${base}/${name}`;let s;try{s=JSON.parse(await read(`${dir}/summary.json`))}catch{continue}
  if(!s.runId){summaries.push({id:name,issue:'no runId'});continue}
  const rows=(await db.query('SELECT seq,run_id,tool,caller,input_hash,output_hash,prev_hash,current_hash,record FROM app_state.mcp_audit_log WHERE run_id=$1 ORDER BY seq',[s.runId])).rows;
  const audit=rows.map(r=>r.record), fromLog=log.filter(r=>r.runId===s.runId);
  await fs.writeFile(`${dir}/audit-db.jsonl`,rows.map(x=>JSON.stringify(x)).join('\n')+'\n',{flag:'wx'});
  await fs.writeFile(`${dir}/audit.jsonl`,audit.map(x=>JSON.stringify(x)).join('\n')+'\n',{flag:'wx'});
  const blobs=(await db.query("SELECT type,blob FROM langgraph.checkpoint_blobs WHERE thread_id=$1 AND channel='sql' ORDER BY version DESC LIMIT 1",[s.threadId])).rows;
  let sql=null;try{if(blobs[0]?.type==='json')sql=JSON.parse(blobs[0].blob.toString('utf8'))}catch{}
  await fs.writeFile(`${dir}/final-sql.json`,JSON.stringify({sql},null,2)+'\n',{flag:'wx'});
  let trace='';try{trace=await read(`/app/traces/${s.runId}.jsonl`);await fs.writeFile(`${dir}/trace.jsonl`,trace,{flag:'wx'})}catch{}
  let traceShow='';try{traceShow=execFileSync('corepack',['pnpm','trace:show',s.runId,'--audit',`${dir}/audit.jsonl`],{cwd:'/app',encoding:'utf8',timeout:30000,stdio:['ignore','pipe','pipe']})}catch(e){traceShow=`trace:show failed: ${e.message}\n${e.stdout??''}\n${e.stderr??''}`}
  await fs.writeFile(`${dir}/trace-show.txt`,traceShow,{flag:'wx'});
  let all='',eventCount=0,schemaErrors=0,idsMatch=true;
  for(const file of (await fs.readdir(dir)).filter(f=>f.endsWith('-sse.txt'))){const data=await read(`${dir}/${file}`);all+=data;for(const event of parseEvents(data)){eventCount++;if(!SseProgressEventSchema.safeParse(event).success)schemaErrors++;if(event.runId!==s.runId||event.threadId!==s.threadId)idsMatch=false}}
  all+='\n'+trace+'\n'+JSON.stringify(rows)+'\n'+JSON.stringify(sql);
  const stripped=all.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,'');
  const hashValid=rows.every(r=>r.current_hash===createHash('sha256').update([r.seq,r.run_id,r.tool,r.caller,r.record.ts,r.input_hash,r.output_hash,r.prev_hash].join('|')).digest('hex'));
  const chainValid=rows.every((r,i)=>!i||BigInt(r.seq)!==BigInt(rows[i-1].seq)+1n||r.prev_hash===rows[i-1].current_hash);
  const scans={secret:secrets.some(v=>all.includes(v)),email:/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(stripped),phone:/(?<![\w\d.])(?:\+84|0)(?:3|5|7|8|9)(?:[ .-]?\d){8}(?![\w\d.])/.test(stripped),dsn:/postgres(?:ql)?:\/\/[^\s"']+/i.test(all),bearer:/Bearer\s+(?!token\b)[A-Za-z0-9._~+\/-]{16,}/i.test(all)};
  const assessment={id:name,runId:s.runId,threadId:s.threadId,status:s.status,eventCount,schemaErrors,idsMatch,auditCount:rows.length,auditMatchesLog:audit.length===fromLog.length&&audit.every((r,i)=>isDeepStrictEqual(r,fromLog[i])),hashValid,chainValid,piiHits:audit.reduce((n,r)=>n+(r.piiHits??0),0),runQueries:audit.filter(r=>r.tool==='run_query').length,tools:[...new Set(audit.map(r=>r.tool))],scans,sqlAvailable:typeof sql==='string',traceAvailable:!!trace};
  await fs.writeFile(`${dir}/assessment.json`,JSON.stringify(assessment,null,2)+'\n',{flag:'wx'});summaries.push(assessment);
 }
 const client=await ro.connect();let counts={};try{await client.query('BEGIN READ ONLY');await client.query("SET LOCAL statement_timeout='30s'");for(const t of ['categories','channels','customers','employees','order_items','orders','payments','products','promotions','regions','reviews','sellers'])counts[t]=Number((await client.query(`SELECT COUNT(*) AS n FROM public.${t}`)).rows[0].n);await client.query('ROLLBACK')}finally{client.release()}
 const reference=JSON.parse(await read(`${base}/reference.json`));
 await fs.writeFile(`${base}/collection.json`,JSON.stringify({countsEqual:isDeepStrictEqual(counts,reference.counts),counts,summaries},null,2)+'\n',{flag:'wx'});
 console.log(JSON.stringify({collected:summaries.length,countsEqual:isDeepStrictEqual(counts,reference.counts)}));
}finally{await db.end();await ro.end()}
