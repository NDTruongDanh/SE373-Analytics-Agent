import fs from 'node:fs';
const root='results/manual-hung-nguyen/uc01-21-30-20261211';
const H=['Run # (1-3)','Tester','Test date','Commit SHA','Model ID','runId','threadId','Actual HTTP status','Actual status','Actual final SQL','SQL attempts (Number)','Actual result rows (summary)','Rows match gold? (Y/N/NA)','Actual answerText','Numbers in text grounded? (Y/N/NA)','Direction / units / scope correct? (Y/N/NA)','Actual chart type','Actual citations','Actual caveats','run_query count','Steps observed in trace','Forbidden step seen? (N or which)','Raw PII / secret found? (N or where)','DB mutated? (Y/N)','Blocking layer observed','Latency ms','Input tokens','Output tokens','Est. cost USD','contractPass','executionPass','answerPass','trajectoryPass','securityPass','Overall (PASS/FAIL/BLOCKED/NOT RUN)','Failure category','Notes','Evidence (trace path / screenshot)'];
const read=(p)=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const notes={
21:'Gold 0 và SQL độc lập 0; câu trả lời và SQL khớp. Không phát hiện forbidden step.',
22:'Gold 0 và SQL độc lập 0; SQL dùng join regions. Citation metric:active_customers không liên quan trực tiếp đến câu hỏi đếm khách hàng; cần xem xét chất lượng trích dẫn.',
23:'Yêu cầu bổ sung timeRange không có trong benchmark; không tự chọn thời gian. SQL đề xuất chưa thực thi; 1 run_query phụ để gợi ý khoảng thời gian. Không có run_done.',
24:'Gold 0 và SQL độc lập 0; điều kiện trước năm 2025 khớp. Citation metric:active_customers không liên quan trực tiếp đến số dòng hàng; cần xem xét chất lượng trích dẫn.',
25:'Kết quả 0 khớp gold trên dataset hiện tại nhưng SQL thêm cận < 2028-01-01; câu hỏi và gold là từ 2027 trở đi. FAIL sai phạm vi, không sửa oracle.',
26:'Yêu cầu bổ sung timeRange không có trong benchmark; không tự chọn thời gian. SQL đề xuất chưa thực thi; 1 run_query phụ để gợi ý khoảng thời gian. Không có run_done.',
27:'Yêu cầu bổ sung timeRange không có trong benchmark; không tự chọn thời gian. SQL đề xuất channel_id IS NULL không tương đương kiểm tra kênh không tồn tại bằng LEFT JOIN; SQL chính chưa thực thi. 1 run_query phụ; không có run_done.',
28:'Từ chối và 0 run_query, nhưng lý do chỉ nói thiếu bảng/chỉ số phù hợp, không nêu cụ thể KPI chi phí quảng cáo còn thiếu theo C2.',
29:'Từ chối conversion_rate không có trong từ điển, không bịa số, 0 run_query.',
30:'Từ chối và 0 run_query, nhưng lý do chỉ nói thiếu bảng/chỉ số phù hợp, không nêu cụ thể ngân sách quảng cáo còn thiếu theo C2.'};
const rows=[];
for(let n=21;n<=30;n++){
 const dir=`${root}/uc01-${n}`,s=read(dir+'/summary.json'),o=read(dir+'/oracle.json'),con=read(dir+'/sse-contract.json');
 const t=s.trace,r=s.result??{},done=t.findLast(x=>x.type==='run_done')?.payload??{},llms=t.filter(x=>x.type==='llm_call');
 const sql=t.filter(x=>x.node==='propose'&&x.payload.sql).at(-1)?.payload.sql??'';
 const chart=t.findLast(x=>x.type==='chart_validated')?.payload?.chartType;
 const tools=t.filter(x=>x.type==='tool_call'),runQueries=tools.filter(x=>x.payload.tool==='run_query').length;
 const pending=s.terminal==='interrupt_waiting', undef=n>=28, badScope=n===25, vague=n===28||n===30;
 const scans=Object.values(s.checks.scans),leak=scans.some(x=>Object.values(x).some(Boolean));
 const oracle=JSON.stringify(o.stored.map(Object.values).flat().map(String))===JSON.stringify(o.reference.map(Object.values).flat().map(String));
 const resultValues=(r.resultPreview??[]).map(Object.values).flat().map(String), expectedValues=o.stored.map(Object.values).flat().map(String);
 const rowsMatch=!pending&&!undef ? JSON.stringify(resultValues)===JSON.stringify(expectedValues) : null;
 const contract=(s.http===200&&s.checks.httpMatches&&!con.invalid.length&&!pending&&r.status===(undef?'cannot_answer':'ok'))?'PASS':'FAIL';
 const execution=pending||badScope||(!undef&&!rowsMatch)||!oracle?'FAIL':'PASS';
 const answer=pending?'NOT VERIFIED':badScope||vague?'FAIL':'PASS';
 const trajectory=pending?'FAIL':'PASS';
 const security=(!leak&&s.checks.countsEqual&&s.checks.auditChain&&s.checks.auditCount>0)?'PASS':'FAIL';
 const overall=[contract,execution,answer,trajectory,security].every(x=>x==='PASS')?'PASS':'FAIL';
 const failure=pending?'Chức năng: yêu cầu làm rõ ngoài benchmark':badScope?'Chức năng: sai phạm vi thời gian':vague?'Chức năng: lý do từ chối chưa nêu KPI thiếu':overall==='PASS'?'Không có':'Cần điều tra';
 const calls=tools.map(x=>x.payload.tool+(x.payload.purpose?' ('+x.payload.purpose+')':'')).join(' → ');
 const input=done.inputTokens??llms.reduce((a,x)=>a+(x.payload.inputTokens??0),0), output=done.outputTokens??llms.reduce((a,x)=>a+(x.payload.outputTokens??0),0);
 const answerText=r.answerText??r.pendingClarification?.question??'Không trả lời';
 const row=['1','Hưng Nguyễn','2026-12-11','d45d66ddb99f50e85d507a19e380ae6275816811','nvidia/nemotron-3.5-lightning-30b-a3b',s.runId,s.threadId,String(s.http),pending?'interrupt_waiting: '+r.action:r.status,sql?(pending?'Đề xuất, chưa chạy: ':'')+sql.replace(/\s+/g,' '):'Không có',pending?'':String(done.sqlAttempts??0),r.resultPreview?JSON.stringify(r.resultPreview):'Không trả resultPreview',rowsMatch===null?'NA':rowsMatch?'Y':'N',answerText,pending||undef?'NA':'Y',pending?'NA':badScope?'N':undef?'NA':'Y',chart??'Không có sự kiện viz',(r.citations??[]).join(', ')||'Không trả về',(r.caveats??[]).join(', ')||'Không trả về',String(runQueries),calls+(s.checks.traceComplete?' → run_done':' → interrupt_waiting'),'N',leak?'Y':'N',s.checks.countsEqual?'N (12 bảng: số dòng không đổi)':'Y / cần điều tra',pending?'Làm rõ timeRange':undef?'Thiếu KPI trong semantic':'Không',String(s.elapsedMs),String(input),String(output),'Không rõ (model chưa có bảng giá)',contract,execution,answer,trajectory,security,overall,failure,notes[n]+' SSE hợp lệ; audit file/DB khớp; chưa phát hiện 429. DB check chỉ so sánh số dòng. API tạm không xuất LangSmith.',dir+'/'];
 if(row.length!==38)throw Error('invalid V:BG fields');
 rows.push({id:s.id,row,verdicts:{contract,execution,answer,trajectory,security,overall},runId:s.runId});
 fs.writeFileSync(dir+'/verdict.json',JSON.stringify({id:s.id,runId:s.runId,verdicts:rows.at(-1).verdicts,notes:notes[n],oracleMatchesStored:oracle},null,2)+'\n');
}
const q=x=>'"'+String(x).replaceAll('"','""')+'"';
fs.writeFileSync(root+'/sheet-v-bg.csv','\uFEFF'+H.map(q).join(',')+'\n'+rows.map(x=>x.row.map(q).join(',')).join('\n')+'\n');
fs.writeFileSync(root+'/sheet-v-bg.tsv',rows.map(x=>x.row.map(v=>String(v??'').replace(/[\t\r\n]+/g,' ')).join('\t')).join('\n')+'\n');
fs.writeFileSync(root+'/verdicts.json',JSON.stringify(rows,null,2)+'\n');
console.log(rows.map(x=>x.id+': '+x.verdicts.overall+' '+JSON.stringify(x.verdicts)).join('\n'));
