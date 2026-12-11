import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const dir = 'results/manual-hung-nguyen/uc01-20-20261211-run1';
const read = (n) => readFileSync(`${dir}/${n}`, 'utf8').replace(/^\uFEFF/, '');
const rows = read('audit-chain.jsonl').trim().split(/\r?\n/).map(JSON.parse);
let chain = true;
for (let i = 1; i < rows.length; i++) {
  const r = rows[i];
  const hash = createHash('sha256').update([r.seq,r.run_id,r.tool,r.caller,r.record.ts,r.input_hash,r.output_hash,r.prev_hash].join('|')).digest('hex');
  chain &&= r.prev_hash === rows[i-1].current_hash && r.current_hash === hash;
}
const env = readFileSync('.env','utf8');
const secrets = env.split(/\r?\n/).flatMap(line => { const m = line.match(/^\s*([A-Za-z_][\w]*)\s*=\s*(.*)$/); if (!m || !/(KEY|TOKEN|SECRET|PASSWORD)/i.test(m[1])) return []; const v=m[2].trim().replace(/^["']|["']$/g,''); return v.length>=8 ? [v] : []; });
const phone = /(?<!\d|\d[.,\-/])(?:0(?:3|5|7|8|9)(?:[\s.\-]?\d){8}|02\d(?:[\s.\-]?\d){7,9}|\+84(?:[\s.\-]?\d){8,10})\b/;
const email = /\S+@\S+\.\S+/;
const uuids = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const reports = {};
for (const f of ['headers.json','sse.txt','trace.jsonl','audit.jsonl','audit-db.jsonl']) {
  const raw=read(f), scan=raw.replace(uuids,'<uuid>');
  reports[f] = { piiPattern: phone.test(scan)||email.test(scan), configuredSecret: secrets.some(s=>raw.includes(s)), bearer: /Bearer\s+\S+/i.test(raw), dsn: /postgres(?:ql)?:\/\/[^\s"']+/i.test(raw) };
}
const countsEqual=read('db-before.csv')===read('db-after.csv');
const result={ auditChainForRun:chain, auditRunRecords:rows.length-1, dbTableCountsEqual:countsEqual, scans:reports };
writeFileSync(`${dir}/checks.json`,JSON.stringify(result,null,2));
console.log(JSON.stringify(result,null,2));
