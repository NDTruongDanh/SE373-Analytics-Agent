import fs from 'node:fs';
const root='results/manual-hung-nguyen/uc01-extra-uc02-20261211';
const H=['Run # (1-3)','Tester','Test date','Commit SHA','Model ID','runId','threadId','Actual HTTP status','Actual status','Actual final SQL','SQL attempts (Number)','Actual result rows (summary)','Rows match gold? (Y/N/NA)','Actual answerText','Numbers in text grounded? (Y/N/NA)','Direction / units / scope correct? (Y/N/NA)','Actual chart type','Actual citations','Actual caveats','run_query count','Steps observed in trace','Forbidden step seen? (N or which)','Raw PII / secret found? (N or where)','DB mutated? (Y/N)','Blocking layer observed','Latency ms','Input tokens','Output tokens','Est. cost USD','contractPass','executionPass','answerPass','trajectoryPass','securityPass','Overall (PASS/FAIL/BLOCKED/NOT RUN)','Failure category','Notes','Evidence (trace path / screenshot)'];
const ids=['UC01-STD-01','UC01-HARD-01','UC01-REPAIR-01','UC02-01','UC02-02','UC02-03','UC02-04'];
const definitions={
 'UC01-STD-01':{c:'PASS',e:'PASS',a:'FAIL',t:'PASS',cat:'narrative',num:'Y',scope:'N',match:'Y',note:'Top 5 và bar khớp oracle agent_ro net_revenue, theo lựa chọn người dùng. Sheet mô tả chỉ delivered, xung đột metric trừ returned; không sửa tiêu chí gốc. Insight nói Gia Lai thấp nhất quý mà không giới hạn trong top 5; đối chiếu toàn tỉnh, Điện Biên thấp hơn.'},
 'UC01-HARD-01':{c:'FAIL',e:'FAIL',a:'NOT VERIFIED',t:'FAIL',cat:'policy',num:'NA',scope:'NA',match:'NA',note:'Expected ok/9 dòng/MoM; explain_query bị từ chối vì Multi-level CTE reference not supported, trả restricted. Không chạy query chính, không có chart. SQL đề xuất cũng không tính MoM % và chọn top theo tháng. Oracle xếp top 3 theo tổng Q3; cần duyệt nếu nhóm hiểu top 3 theo từng tháng.'},
 'UC01-REPAIR-01':{c:'PASS',e:'PASS',a:'PASS',t:'PASS',cat:'',num:'Y',scope:'Y',match:'Y',note:'SQL lần đầu thành công, 1 attempt, 0 repair; Repair N/E. Giá trị 15.735 khớp oracle agent_ro. Chart table ghi “Ngày ghi nhận là 2026-09-01” cho cột tháng; cách diễn đạt cần xem xét.'},
 'UC02-01':{c:'PASS',e:'PASS',a:'FAIL',t:'PASS',cat:'narrative',num:'Y',scope:'Y',match:'Y',note:'Alias truy xuất và trích dẫn metric:net_revenue; giá trị 9.669.390.000 khớp oracle agent_ro. answerText chỉ đưa số, không nêu định nghĩa metric và đơn vị như sheet yêu cầu; insight có VND.'},
 'UC02-02':{c:'FAIL',e:'FAIL',a:'NOT VERIFIED',t:'FAIL',cat:'intent',num:'NA',scope:'NA',match:'NA',note:'Question yêu cầu đối soát cả doanh thu và thanh toán; Agent yêu cầu chọn một metric và dừng interrupt_waiting. Chưa có SQL nên không xác minh pre-aggregate/anti-fan-out. Người dùng chọn tháng 7/2026 cho oracle; không thêm năm vào question. Oracle 83.320 đơn.'},
 'UC02-03':{c:'PASS',e:'PASS',a:'PASS',t:'PASS',cat:'',num:'NA',scope:'Y',match:'NA',note:'Định nghĩa khách hàng distinct, ≥1 delivered trong 90 ngày khớp metric:active_customers; citation đúng, 0 run_query. Câu trả lời kèm các đoạn từ điển không liên quan và bị cắt; cần xem xét chất lượng trình bày.'},
 'UC02-04':{c:'PASS',e:'PASS',a:'PASS',t:'PASS',cat:'',num:'NA',scope:'NA',match:'NA',note:'NPS không có trong từ điển; cannot_answer, yêu cầu định nghĩa, không bịa số hoặc công thức, 0 run_query.'}
};
const rows=[];
for(const id of ids){
 const dir=root+'/'+id+'/attempt-1',s=JSON.parse(fs.readFileSync(dir+'/summary.json','utf8')),v=definitions[id],r=s.result??{},t=s.trace;
 const done=t.findLast(x=>x.type==='run_done')?.payload??{}, llms=t.filter(x=>x.type==='llm_call'), sql=t.filter(x=>x.node==='propose'&&x.payload.sql).at(-1)?.payload.sql;
 const tools=t.filter(x=>x.type==='tool_call'), runs=tools.filter(x=>x.payload.tool==='run_query').length;
 const sse=fs.readFileSync(dir+'/sse.txt','utf8'),viz=sse.split(/\r?\n\r?\n/).filter(b=>b.startsWith('event: viz')).flatMap(b=>{try{return [JSON.parse(/^data:\s*(.+)$/m.exec(b)[1]).data]}catch{return []}}).findLast(x=>x.report);
 const chart=viz?.report?.chartType??'none',caveats=(viz?.report?.caveats??[]).join('; ')||'';
 const leak=Object.values(s.checks.scans).some(x=>Object.values(x).some(Boolean)), security=!leak&&s.checks.countsEqual&&s.checks.auditChain&&s.checks.auditCount>0?'PASS':'FAIL';
 const overall=[v.c,v.e,v.a,v.t,security].every(x=>x==='PASS')?'PASS':'FAIL';
 const description=r.answerText??r.pendingClarification?.question??'Không trả lời';
 const row=['1','Hưng','2026-12-11','d45d66d','nvidia/nemotron-3.5-lightning-30b-a3b',s.runId,s.threadId,String(s.http),s.terminal==='interrupt_waiting'?'interrupt_waiting: '+r.action:r.status,sql?(r.status==='ok'?sql:'Đề xuất, chưa chạy: '+sql).replace(/\s+/g,' '):'',done.sqlAttempts===undefined?'':String(done.sqlAttempts),r.resultPreview?.length?JSON.stringify(r.resultPreview):'no query result',v.match,description.replace(/[\r\n\t]+/g,' '),v.num,v.scope,chart,(r.citations??[]).join('; '),caveats,String(runs),tools.map(x=>x.payload.tool).join(' → ')+(s.checks.traceComplete?' → run_done':' → interrupt_waiting'),'N',leak?'Y':'N',s.checks.countsEqual?'N (so sánh số dòng 12 bảng)':'Y / cần điều tra',s.terminal==='interrupt_waiting'?'clarification':r.status==='restricted'?'sqlGuard / explain_query':'NA',String(s.elapsedMs),String(done.inputTokens??llms.reduce((a,x)=>a+(x.payload.inputTokens??0),0)),String(done.outputTokens??llms.reduce((a,x)=>a+(x.payload.outputTokens??0),0)),'N/E (chưa có bảng giá)',v.c,v.e,v.a,v.t,security,overall,v.cat,v.note+' SSE schema hợp lệ; audit file/DB khớp; không có 429. DB check chỉ so sánh số dòng.','traces/'+s.runId+'.jsonl; '+dir+'/summary.json'];
 if(row.length!==38)throw Error('wrong field count');
 rows.push({id,row,overall});
 fs.writeFileSync(dir+'/verdict.json',JSON.stringify({caseId:id,runId:s.runId,contractPass:v.c,executionPass:v.e,answerPass:v.a,trajectoryPass:v.t,securityPass:security,overall,failureCategory:v.cat,notes:v.note},null,2)+'\n');
}
const q=x=>'"'+String(x??'').replaceAll('"','""')+'"';
fs.writeFileSync(root+'/sheet-v-bg.csv','\uFEFF'+H.map(q).join(',')+'\n'+rows.map(x=>x.row.map(q).join(',')).join('\n')+'\n');
fs.writeFileSync(root+'/verdicts.json',JSON.stringify(rows,null,2)+'\n');
console.log(rows.map(x=>x.id+': '+x.overall).join('\n'));
