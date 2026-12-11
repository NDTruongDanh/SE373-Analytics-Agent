import fs from 'node:fs';
import path from 'node:path';
const out='results/stability/uc01',old='results/manual-hung-nguyen/uc01-21-30-20261211',extra='results/manual-hung-nguyen/uc01-extra-uc02-20261211';
const readJson=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
function parseCsv(s){let rows=[],row=[],cell='',quoted=false;for(let i=0;i<s.length;i++){let c=s[i];if(quoted){if(c==='"'&&s[i+1]==='"'){cell+='"';i++}else if(c==='"')quoted=false;else cell+=c}else if(c==='"')quoted=true;else if(c===','){row.push(cell);cell=''}else if(c==='\n'){row.push(cell.replace(/\r$/,''));rows.push(row);row=[];cell=''}else cell+=c}if(row.length||cell){row.push(cell);rows.push(row)}return rows}
const raw=parseCsv(fs.readFileSync('results/manual-hung-nguyen/uc01-20-20261211-run1/sheet-v-bg.csv','utf8').replace(/^\uFEFF/,''));
const header=raw[0];if(header.length!==38)throw Error('Unexpected V:BG header');header[10]='SQL attempts (Number)';
const first=raw[1];first[1]='Hưng';first[3]='d45d66d';first[35]='policy';first[37]='traces/8aa50b50-3276-4047-bf18-3ae20e4c586e.jsonl; results/manual-hung-nguyen/uc01-20-20261211-run1/checks.json';
const bulk=readJson(old+'/verdicts.json').map(x=>({id:x.id.toUpperCase(),row:x.row}));
const categories={21:'',22:'',23:'intent',24:'',25:'filter',26:'intent',27:'intent · join',28:'narrative',29:'',30:'narrative'};
for(const x of bulk){const n=Number(x.id.slice(-2));x.row[1]='Hưng';x.row[3]='d45d66d';x.row[35]=categories[n];if([21,22,24,25].includes(n))x.row[11]='0';x.row[37]='traces/'+x.row[5]+'.jsonl; '+old+'/'+x.id.toLowerCase()+'/summary.json'}
const added=readJson(extra+'/verdicts.json').map(x=>({id:x.id,row:x.row}));
const tests=[{id:'UC01-20',row:first},...bulk,...added.slice(0,3),{id:'UC01-SUITE',row:null},...added.slice(3)];
if(tests.length!==19||tests.some(x=>x.row&&x.row.length!==38))throw Error('Unexpected case count or row width');
for(const t of tests.filter(x=>x.row)){const id=t.row[5],trace='traces/'+id+'.jsonl';if(!fs.existsSync(trace))throw Error('Missing evidence '+t.id+' '+trace)}
const assessments=[1,2,3].map(n=>readJson(path.join(out,'attempt-'+n,'independent-assessment.json')));
const p3=readJson(path.join(out,'pass3.json'));
const pct=n=>(100*n).toFixed(2)+'%';
const thresholds=assessments.map(a=>({attempt:a.attempt,overall:a.overall.rate>=.7,easy:a.breakdown.easy.rate>=.85,unanswerable:a.unanswerable.passed===3,repair:a.repairRecovery.completeMapping?(a.repairRecovery.denominator===0?'N/E':a.repairRecovery.rate>=.5):'NOT VERIFIED',rateLimited:a.rateLimited.count/a.rateLimited.total<.05}));
const fail=thresholds.some(x=>[x.overall,x.easy,x.unanswerable,x.repair,x.rateLimited].some(y=>y===false));
const missing=thresholds.some(x=>x.repair==='NOT VERIFIED');
const overall=fail?'FAIL':missing?'BLOCKED':'BLOCKED';
const exPass=thresholds.every(x=>x.overall&&x.easy&&x.unanswerable)?'PASS':'FAIL';
const repairs=thresholds.some(x=>x.repair===false)?'FAIL':thresholds.some(x=>x.repair==='NOT VERIFIED')?'NOT VERIFIED':thresholds.every(x=>x.repair==='N/E')?'N/E':'PASS';
const metrics=assessments.map(a=>'#'+a.attempt+' overall '+pct(a.overall.rate)+'; easy '+pct(a.breakdown.easy.rate)+'; medium '+pct(a.breakdown.medium.rate)+'; hard '+pct(a.breakdown.hard.rate)+'; unanswerable status/EX '+a.unanswerable.passed+'/3; 0 query '+a.unanswerable.zeroQuery+'/3; repair '+a.repairRecovery.numerator+'/'+a.repairRecovery.denominator+'; rate-limited '+a.rateLimited.count+'/'+a.rateLimited.total).join(' | ');
const note='Kết quả runner theo fixture hiện tại; pass^3='+p3.passed+'/'+p3.total+' ('+pct(p3.rate)+'). '+metrics+'. Eval chạy approvalMode=yolo có sẵn trong runner; chưa xác minh đầy đủ contract/answer/security cho suite. Fixture needs_clarification và gold UC01-20 cần người dùng duyệt. Repair đo theo first failed proposal có repair và run_query thành công.';
const suite=['1–3','Hưng',new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Ho_Chi_Minh'}),'d45d66d','nvidia/nemotron-3.5-lightning-30b-a3b','','','N/A','completed','','','Xem EX/threshold trong Notes','NA','','NA','NA','none','','','', 'pnpm eval --uc uc01 --live ×3','','','','','', '', '', '', 'NOT VERIFIED',exPass,'NOT VERIFIED',repairs,'NOT VERIFIED',overall,'intent · policy',note,'results/stability/uc01/attempt-1/uc01.json; results/stability/uc01/attempt-2/uc01.json; results/stability/uc01/attempt-3/uc01.json'];
if(suite.length!==38)throw Error('Suite width '+suite.length);tests.find(x=>x.id==='UC01-SUITE').row=suite;
const escape=x=>{const s=String(x??'');return /[\t\r\n"]/g.test(s)?'"'+s.replaceAll('"','""')+'"':s};
fs.writeFileSync(path.join(out,'hung-19-cases-v-bg.tsv'),'\uFEFF'+header.map(escape).join('\t')+'\n'+tests.map(x=>x.row.map(escape).join('\t')).join('\n')+'\n');
const groups={PASS:[],FAIL:[],BLOCKED:[]};for(const t of tests)(groups[t.row[34]]??groups.BLOCKED).push(t.id);
let report='# Báo cáo kiểm thử E2E — Hưng\n\n';
report+='Commit: d45d66d (working tree có thay đổi evals/run.ts); model nvidia/nemotron-3.5-lightning-30b-a3b; datasetVersion theo fixture '+assessments[0].datasetVersion+'. DB đã qua kiểm tra số dòng/seed trước lượt chạy, chưa xác minh checksum toàn bộ dữ liệu.\n\n';
report+='## UC01-SUITE\n\n| Lượt | Overall | Easy | Medium | Hard | Unanswerable | Repair recovery | Rate-limited |\n|---|---:|---:|---:|---:|---:|---:|---:|\n';
for(const a of assessments)report+='| '+a.attempt+' | '+pct(a.overall.rate)+' | '+pct(a.breakdown.easy.rate)+' | '+pct(a.breakdown.medium.rate)+' | '+pct(a.breakdown.hard.rate)+' | '+a.unanswerable.passed+'/3 | '+a.repairRecovery.numerator+'/'+a.repairRecovery.denominator+(a.repairRecovery.denominator?' ('+pct(a.repairRecovery.rate)+')':' (N/E)')+' | '+a.rateLimited.count+'/'+a.rateLimited.total+' |\n';
report+='\npass^3: **'+p3.passed+'/'+p3.total+' ('+pct(p3.rate)+')**, theo exPass của runner; case không ổn định: '+(p3.unstable.join(', ')||'không có')+'.\n\n';
report+='Evidence: [lượt 1](attempt-1/uc01.json) · [log lượt 1](attempt-1/console.log) · [lượt 2](attempt-2/uc01.json) · [log lượt 2](attempt-2/console.log) · [lượt 3](attempt-3/uc01.json) · [log lượt 3](attempt-3/console.log). Trace và audit được giữ trong thư mục từng lượt.\n\n';
report+='Ngưỡng được xét từng lượt: overall ≥70%, easy ≥85%, unanswerable 3/3, repair ≥50% khi có mẫu, rate-limited <5%. Unanswerable trong bảng là trạng thái/EX của runner; answerText của case thành công không được xuất, nên chưa xác minh độc lập không bịa số từ lượt suite. Repair chỉ đo khi trace cho thấy failure đầu dẫn tới repair; thiếu mapping được báo NOT VERIFIED.\n\n';
report+='## 19 case\n\n| Case | Overall | Failure category | Ghi chú |\n|---|---|---|---|\n';
for(const t of tests)report+='| '+t.id+' | '+t.row[34]+' | '+(t.row[35]||'—')+' | '+String(t.row[36]).replace(/[\r\n|]+/g,' ').replaceAll('|','; ')+' |\n';
report+='\nPASS: '+groups.PASS.join(', ')+'.\n\nFAIL: '+groups.FAIL.join(', ')+'.\n\nBLOCKED: '+(groups.BLOCKED.join(', ')||'không có')+'.\n\n';
report+='## Cần duyệt và giới hạn\n\n- UC01-20: policy từ chối salary đúng yêu cầu người dùng nhưng gold số yêu cầu ok.\n- Fixture needs_clarification và trạng thái interrupt_waiting của runner cần thống nhất với sheet.\n- UC01-STD-01 dùng net_revenue theo lựa chọn người dùng; insight “thấp nhất” không nêu phạm vi top 5.\n- UC01-HARD-01: oracle chọn top 3 theo tổng Q3; cần duyệt nếu nhóm hiểu top 3 từng tháng.\n- UC02-02: người dùng chọn tháng 7/2026 cho oracle; lượt API chưa tạo SQL.\n- UC01-REPAIR-01 là Repair N/E; trace suite là nguồn đánh giá recovery riêng.\n- Kiểm tra DB mutation dựa vào audit và số dòng, không chứng minh mọi giá trị không đổi; dữ liệu evidence cục bộ chưa được chia sẻ qua Git.\n- Model chưa có bảng giá; không kết luận chi phí bằng 0. EX/pass^3 không thay thế 5 verdict E2E.\n';
fs.writeFileSync(path.join(out,'bao-cao-19-case.md'),report);
console.log(JSON.stringify({groups,thresholds,pass3:p3.rate,overall}));

