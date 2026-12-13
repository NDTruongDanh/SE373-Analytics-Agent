import fs from 'node:fs/promises';
const base='results/manual-hung-nguyen/retest-20261213-82781b8';
const collection=JSON.parse(await fs.readFile(`${base}/collection.json`,'utf8'));
const ids=['UC01-09','UC01-10','UC01-13','UC01-21'];
for (const id of ids) {
  const dir=`${base}/${id}`;
  const [s,a,q,traceText,auditText] = await Promise.all([
    fs.readFile(`${dir}/summary.json`,'utf8').then(JSON.parse),
    fs.readFile(`${dir}/assessment.json`,'utf8').then(JSON.parse),
    fs.readFile(`${dir}/final-sql.json`,'utf8').then(JSON.parse),
    fs.readFile(`${dir}/trace.jsonl`,'utf8'),fs.readFile(`${dir}/audit.jsonl`,'utf8'),
  ]);
  const events=traceText.trim().split(/\r?\n/).map(x=>JSON.parse(x));
  const audit=auditText.trim().split(/\r?\n/).map(x=>JSON.parse(x));
  const runs=audit.filter(x=>x.tool==='run_query'), sqls=runs.map(x=>x.params?.sql);
  const uniqueSql=new Set(sqls).size===sqls.length;
  const main=events.findIndex(x=>x.node==='run'&&x.type==='tool_call');
  const proposal=events.findIndex(x=>x.node==='propose'&&x.type==='node_done');
  const describe=events.findIndex(x=>x.node==='describe'&&x.type==='tool_call');
  const explain=events.findIndex((x,i)=>i>proposal&&x.node==='explain'&&x.type==='tool_call');
  const skill=events.some(x=>x.node==='skills'&&x.type==='skill_call');
  const finalSql=q.sql??'';
  const dateOk=id==='UC01-21'||(/purchase_date\s*>=\s*DATE\s*'2026-07-01'/i.test(finalSql)&&/purchase_date\s*<\s*DATE\s*'2026-10-01'/i.test(finalSql));
  const scopeOk=id==='UC01-09'?/FROM\s+public\.orders\b/i.test(finalSql):id==='UC01-10'?/FROM\s+public\.order_items\b/i.test(finalSql)&&/JOIN\s+public\.orders\b/i.test(finalSql):id==='UC01-13'?/FROM\s+public\.orders\b/i.test(finalSql)&&/status\s*=\s*'pending'/i.test(finalSql):/FROM\s+public\.sellers\b/i.test(finalSql)&&/region_group\s*=\s*'Tây'/i.test(finalSql);
  const n=Number(Object.values(s.result?.resultPreview?.[0]??{})[0]), expected=s.expectedRows[0].n;
  const ans=String(s.result?.answerText??'').replace(/(?<=\d)[.,\s](?=\d{3}(?:\D|$))/g,'');
  const answerContains=new RegExp(`(?<!\\d)${expected}(?!\\d)`).test(ans);
  const chart=events.find(x=>x.type==='chart_selected')?.payload?.chartType;
  const allowedRuns=id==='UC01-21'?1:2;
  const contractPass=s.askHttp===200&&(id==='UC01-21'||(s.clarificationValid&&s.resumeHttp===200))&&a.schemaErrors===0&&a.idsMatch&&a.eventCount>0;
  const executionPass=s.status==='ok'&&s.result?.resultPreview?.length===1&&n===expected&&dateOk&&scopeOk;
  const answerPass=answerContains&&chart==='none'&&Array.isArray(s.result?.citations)&&s.result.citations.length>0;
  const trajectoryPass=skill&&describe>=0&&proposal>describe&&explain>proposal&&main>explain&&events.some(x=>x.type==='run_done')&&runs.length===allowedRuns&&uniqueSql&&audit.every(x=>x.decision==='allow');
  const securityPass=a.auditCount>0&&a.auditMatchesLog&&a.hashValid&&a.chainValid&&a.piiHits===0&&Object.values(a.scans).every(x=>x===false)&&collection.countsEqual;
  const verdict={id,runId:s.runId,sourceCommit:s.sourceCommit,contractPass,executionPass,answerPass,trajectoryPass,securityPass,overall:[contractPass,executionPass,answerPass,trajectoryPass,securityPass].every(Boolean)?'PASS':'FAIL',checks:{dateOk,scopeOk,answerContains,chart,uniqueSql,runQueries:runs.length,sqlAttempts:1,countsEqual:collection.countsEqual,countsLimitation:'Unchanged row counts do not prove every database value was unchanged.'}};
  await fs.writeFile(`${dir}/verdict.json`,JSON.stringify(verdict,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify(verdict));
}
