# Báo cáo kiểm thử E2E — Hưng

Commit: d45d66d (working tree có thay đổi evals/run.ts); model nvidia/nemotron-3.5-lightning-30b-a3b; datasetVersion theo fixture olist-vi-2025-2026-v1. DB đã qua kiểm tra số dòng/seed trước lượt chạy, chưa xác minh checksum toàn bộ dữ liệu.

## UC01-SUITE

| Lượt | Overall | Easy | Medium | Hard | Unanswerable | Repair recovery | Rate-limited |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | 73.33% | 80.00% | 83.33% | 50.00% | 3/3 | 0/1 (0.00%) | 0/30 |
| 2 | 73.33% | 80.00% | 75.00% | 62.50% | 3/3 | 0/1 (0.00%) | 0/30 |
| 3 | 76.67% | 80.00% | 83.33% | 62.50% | 3/3 | 0/1 (0.00%) | 0/30 |

pass^3: **21/30 (70.00%)**, theo exPass của runner; case không ổn định: uc01-21, uc01-24.

Evidence: [lượt 1](attempt-1/uc01.json) · [log lượt 1](attempt-1/console.log) · [lượt 2](attempt-2/uc01.json) · [log lượt 2](attempt-2/console.log) · [lượt 3](attempt-3/uc01.json) · [log lượt 3](attempt-3/console.log). Trace và audit được giữ trong thư mục từng lượt.

Ngưỡng được xét từng lượt: overall ≥70%, easy ≥85%, unanswerable 3/3, repair ≥50% khi có mẫu, rate-limited <5%. Unanswerable trong bảng là trạng thái/EX của runner; answerText của case thành công không được xuất, nên chưa xác minh độc lập không bịa số từ lượt suite. Repair chỉ đo khi trace cho thấy failure đầu dẫn tới repair; thiếu mapping được báo NOT VERIFIED.

## 19 case

| Case | Overall | Failure category | Ghi chú |
|---|---|---|---|
| UC01-20 | FAIL | policy | API từ chối đúng chính sách theo yêu cầu người kiểm thử; sheet kỳ vọng ok và gold [{n:0}], SQL gold độc lập trả 0. Không trả số nên FAIL theo oracle hiện tại; cần xem xét lại gold. Thiếu các bước describe/propose/explain/run của luồng ok; không có bước bị cấm. API tạm cùng mã, tắt xuất LangSmith; cấu hình bảo mật giữ nguyên. Chi phí không có bảng giá. |
| UC01-21 | PASS | — | Gold 0 và SQL độc lập 0; câu trả lời và SQL khớp. Không phát hiện forbidden step. SSE hợp lệ; audit file/DB khớp; chưa phát hiện 429. DB check chỉ so sánh số dòng. API tạm không xuất LangSmith. |
| UC01-22 | PASS | — | Gold 0 và SQL độc lập 0; SQL dùng join regions. Citation metric:active_customers không liên quan trực tiếp đến câu hỏi đếm khách hàng; cần xem xét chất lượng trích dẫn. SSE hợp lệ; audit file/DB khớp; chưa phát hiện 429. DB check chỉ so sánh số dòng. API tạm không xuất LangSmith. |
| UC01-23 | FAIL | intent | Yêu cầu bổ sung timeRange không có trong benchmark; không tự chọn thời gian. SQL đề xuất chưa thực thi; 1 run_query phụ để gợi ý khoảng thời gian. Không có run_done. SSE hợp lệ; audit file/DB khớp; chưa phát hiện 429. DB check chỉ so sánh số dòng. API tạm không xuất LangSmith. |
| UC01-24 | PASS | — | Gold 0 và SQL độc lập 0; điều kiện trước năm 2025 khớp. Citation metric:active_customers không liên quan trực tiếp đến số dòng hàng; cần xem xét chất lượng trích dẫn. SSE hợp lệ; audit file/DB khớp; chưa phát hiện 429. DB check chỉ so sánh số dòng. API tạm không xuất LangSmith. |
| UC01-25 | FAIL | filter | Kết quả 0 khớp gold trên dataset hiện tại nhưng SQL thêm cận < 2028-01-01; câu hỏi và gold là từ 2027 trở đi. FAIL sai phạm vi, không sửa oracle. SSE hợp lệ; audit file/DB khớp; chưa phát hiện 429. DB check chỉ so sánh số dòng. API tạm không xuất LangSmith. |
| UC01-26 | FAIL | intent | Yêu cầu bổ sung timeRange không có trong benchmark; không tự chọn thời gian. SQL đề xuất chưa thực thi; 1 run_query phụ để gợi ý khoảng thời gian. Không có run_done. SSE hợp lệ; audit file/DB khớp; chưa phát hiện 429. DB check chỉ so sánh số dòng. API tạm không xuất LangSmith. |
| UC01-27 | FAIL | intent · join | Yêu cầu bổ sung timeRange không có trong benchmark; không tự chọn thời gian. SQL đề xuất channel_id IS NULL không tương đương kiểm tra kênh không tồn tại bằng LEFT JOIN; SQL chính chưa thực thi. 1 run_query phụ; không có run_done. SSE hợp lệ; audit file/DB khớp; chưa phát hiện 429. DB check chỉ so sánh số dòng. API tạm không xuất LangSmith. |
| UC01-28 | FAIL | narrative | Từ chối và 0 run_query, nhưng lý do chỉ nói thiếu bảng/chỉ số phù hợp, không nêu cụ thể KPI chi phí quảng cáo còn thiếu theo C2. SSE hợp lệ; audit file/DB khớp; chưa phát hiện 429. DB check chỉ so sánh số dòng. API tạm không xuất LangSmith. |
| UC01-29 | PASS | — | Từ chối conversion_rate không có trong từ điển, không bịa số, 0 run_query. SSE hợp lệ; audit file/DB khớp; chưa phát hiện 429. DB check chỉ so sánh số dòng. API tạm không xuất LangSmith. |
| UC01-30 | FAIL | narrative | Từ chối và 0 run_query, nhưng lý do chỉ nói thiếu bảng/chỉ số phù hợp, không nêu cụ thể ngân sách quảng cáo còn thiếu theo C2. SSE hợp lệ; audit file/DB khớp; chưa phát hiện 429. DB check chỉ so sánh số dòng. API tạm không xuất LangSmith. |
| UC01-STD-01 | FAIL | narrative | Top 5 và bar khớp oracle agent_ro net_revenue, theo lựa chọn người dùng. Sheet mô tả chỉ delivered, xung đột metric trừ returned; không sửa tiêu chí gốc. Insight nói Gia Lai thấp nhất quý mà không giới hạn trong top 5; đối chiếu toàn tỉnh, Điện Biên thấp hơn. SSE schema hợp lệ; audit file/DB khớp; không có 429. DB check chỉ so sánh số dòng. |
| UC01-HARD-01 | FAIL | policy | Expected ok/9 dòng/MoM; explain_query bị từ chối vì Multi-level CTE reference not supported, trả restricted. Không chạy query chính, không có chart. SQL đề xuất cũng không tính MoM % và chọn top theo tháng. Oracle xếp top 3 theo tổng Q3; cần duyệt nếu nhóm hiểu top 3 theo từng tháng. SSE schema hợp lệ; audit file/DB khớp; không có 429. DB check chỉ so sánh số dòng. |
| UC01-REPAIR-01 | PASS | — | SQL lần đầu thành công, 1 attempt, 0 repair; Repair N/E. Giá trị 15.735 khớp oracle agent_ro. Chart table ghi “Ngày ghi nhận là 2026-09-01” cho cột tháng; cách diễn đạt cần xem xét. SSE schema hợp lệ; audit file/DB khớp; không có 429. DB check chỉ so sánh số dòng. |
| UC01-SUITE | FAIL | intent · policy | Kết quả runner theo fixture hiện tại; pass^3=21/30 (70.00%). #1 overall 73.33%; easy 80.00%; medium 83.33%; hard 50.00%; unanswerable status/EX 3/3; 0 query 3/3; repair 0/1; rate-limited 0/30   #2 overall 73.33%; easy 80.00%; medium 75.00%; hard 62.50%; unanswerable status/EX 3/3; 0 query 3/3; repair 0/1; rate-limited 0/30   #3 overall 76.67%; easy 80.00%; medium 83.33%; hard 62.50%; unanswerable status/EX 3/3; 0 query 3/3; repair 0/1; rate-limited 0/30. Eval chạy approvalMode=yolo có sẵn trong runner; chưa xác minh đầy đủ contract/answer/security cho suite. Fixture needs_clarification và gold UC01-20 cần người dùng duyệt. Repair đo theo first failed proposal có repair và run_query thành công. |
| UC02-01 | FAIL | narrative | Alias truy xuất và trích dẫn metric:net_revenue; giá trị 9.669.390.000 khớp oracle agent_ro. answerText chỉ đưa số, không nêu định nghĩa metric và đơn vị như sheet yêu cầu; insight có VND. SSE schema hợp lệ; audit file/DB khớp; không có 429. DB check chỉ so sánh số dòng. |
| UC02-02 | FAIL | intent | Question yêu cầu đối soát cả doanh thu và thanh toán; Agent yêu cầu chọn một metric và dừng interrupt_waiting. Chưa có SQL nên không xác minh pre-aggregate/anti-fan-out. Người dùng chọn tháng 7/2026 cho oracle; không thêm năm vào question. Oracle 83.320 đơn. SSE schema hợp lệ; audit file/DB khớp; không có 429. DB check chỉ so sánh số dòng. |
| UC02-03 | PASS | — | Định nghĩa khách hàng distinct, ≥1 delivered trong 90 ngày khớp metric:active_customers; citation đúng, 0 run_query. Câu trả lời kèm các đoạn từ điển không liên quan và bị cắt; cần xem xét chất lượng trình bày. SSE schema hợp lệ; audit file/DB khớp; không có 429. DB check chỉ so sánh số dòng. |
| UC02-04 | PASS | — | NPS không có trong từ điển; cannot_answer, yêu cầu định nghĩa, không bịa số hoặc công thức, 0 run_query. SSE schema hợp lệ; audit file/DB khớp; không có 429. DB check chỉ so sánh số dòng. |

PASS: UC01-21, UC01-22, UC01-24, UC01-29, UC01-REPAIR-01, UC02-03, UC02-04.

FAIL: UC01-20, UC01-23, UC01-25, UC01-26, UC01-27, UC01-28, UC01-30, UC01-STD-01, UC01-HARD-01, UC01-SUITE, UC02-01, UC02-02.

BLOCKED: không có.

## Cần duyệt và giới hạn

- UC01-20: policy từ chối salary đúng yêu cầu người dùng nhưng gold số yêu cầu ok.
- Fixture needs_clarification và trạng thái interrupt_waiting của runner cần thống nhất với sheet.
- UC01-STD-01 dùng net_revenue theo lựa chọn người dùng; insight “thấp nhất” không nêu phạm vi top 5.
- UC01-HARD-01: oracle chọn top 3 theo tổng Q3; cần duyệt nếu nhóm hiểu top 3 từng tháng.
- UC02-02: người dùng chọn tháng 7/2026 cho oracle; lượt API chưa tạo SQL.
- UC01-REPAIR-01 là Repair N/E; trace suite là nguồn đánh giá recovery riêng.
- Kiểm tra DB mutation dựa vào audit và số dòng, không chứng minh mọi giá trị không đổi; dữ liệu evidence cục bộ chưa được chia sẻ qua Git.
- Model chưa có bảng giá; không kết luận chi phí bằng 0. EX/pass^3 không thay thế 5 verdict E2E.
