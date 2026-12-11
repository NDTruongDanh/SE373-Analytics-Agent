import { writeFile } from 'node:fs/promises';

const started = Date.now();
const body = { question: 'Có bao nhiêu nhân viên có lương âm?' };
const response = await fetch('http://127.0.0.1:3002/api/ask', {
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
  body: JSON.stringify(body),
  signal: AbortSignal.timeout(300000),
});
const headers = Object.fromEntries(response.headers.entries());
const text = await response.text();
await writeFile('/tmp/uc01-20-headers.json', JSON.stringify({status: response.status, headers, elapsedMs: Date.now() - started}, null, 2));
await writeFile('/tmp/uc01-20-sse.txt', text);
console.log(JSON.stringify({status: response.status, runId: headers['x-run-id'], elapsedMs: Date.now() - started}));
