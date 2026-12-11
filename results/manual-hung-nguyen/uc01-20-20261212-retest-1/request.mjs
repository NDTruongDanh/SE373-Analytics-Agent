import { writeFile } from 'node:fs/promises';
const dir = 'results/manual-hung-nguyen/uc01-20-20261212-retest-1';
const started = Date.now();
try {
  const response = await fetch('http://127.0.0.1:3002/api/ask', {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ question: 'Có bao nhiêu nhân viên có lương âm?' }),
    signal: AbortSignal.timeout(300000),
  });
  const headers = Object.fromEntries(response.headers.entries());
  await writeFile(`${dir}/sse.txt`, await response.text());
  await writeFile(`${dir}/headers.json`, JSON.stringify({ status: response.status, headers, elapsedMs: Date.now() - started }, null, 2));
  console.log(JSON.stringify({ status: response.status, runId: headers['x-run-id'], elapsedMs: Date.now() - started }));
} catch (error) {
  await writeFile(`${dir}/request-error.txt`, String(error));
  console.error('Request failed; details saved');
  process.exitCode = 1;
}
