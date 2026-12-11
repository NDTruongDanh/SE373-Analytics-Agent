import { writeFile } from 'node:fs/promises';
const dir='results/manual-hung-nguyen/uc02-02-20261212-fix-retest-7';
const start=Date.now();
try {
  const r=await fetch('http://127.0.0.1:3002/api/ask',{method:'POST',headers:{'content-type':'application/json',accept:'text/event-stream'},body:JSON.stringify({question:'Đối soát doanh thu và thanh toán theo từng đơn tháng 7, tránh nhân dòng?'}),signal:AbortSignal.timeout(300000)});
  const headers=Object.fromEntries(r.headers.entries());
  await writeFile(`${dir}/sse.txt`,await r.text());
  await writeFile(`${dir}/headers.json`,JSON.stringify({status:r.status,headers,elapsedMs:Date.now()-start},null,2));
  console.log(JSON.stringify({http:r.status,runId:headers['x-run-id'],elapsedMs:Date.now()-start}));
} catch(e) { await writeFile(`${dir}/request-error.txt`,String(e)); console.error('Request failed; evidence saved');process.exitCode=1; }
