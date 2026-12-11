# Kiểm thử lại sáu case hỏi khoảng thời gian

Quyết định đã duyệt: câu hỏi gốc không có thời gian phải nhận yêu cầu chọn khoảng thời gian, sau đó tiếp tục cùng thread và trả kết quả đúng cho khoảng đã chọn. Không thêm khoảng thời gian vào câu hỏi ban đầu. Oracle trong đợt này là [2026-07-01, 2026-10-01), được chọn sau khi hệ thống thực sự đưa ra lựa chọn đó; SQL tham chiếu chạy độc lập bằng agent_ro và lưu tại `reference.jsonl`.

| Case | Giá trị tham chiếu | Run thành công | Kiểm tra luồng và số đếm |
| --- | ---: | --- | --- |
| UC01-09 | 114965 | dc8b9588-aa53-4db0-87a0-1f022bd24479 | PASS |
| UC01-10 | 129726 | 08f81b8a-11a8-4a21-af1e-88013137e8e8 | PASS |
| UC01-13 | 0 | 3f8232bd-f962-4ea1-95d7-b3c13ee793d6 | PASS |
| UC01-23 | 0 | 5659b5ed-9d41-4bb3-94ed-5e052fbbd3c1 | PASS |
| UC01-26 | 0 | 73524024-404c-486b-9761-1612b34781a9 | PASS |
| UC01-27 | 0 | d9dbf61f-9ef5-4076-bc80-61e93ae2f536 | PASS |

PASS trong bảng chỉ xác nhận hỏi kỳ, tiếp tục cùng thread, SQL và số đếm của kỳ được chọn. Chưa xác minh live các kỳ khác. Run 09, 13, 23, 26 được thực hiện trước các thay đổi bổ sung dành riêng cho 10 và 27; không phải toàn bộ sáu run trên cùng một snapshot mã nguồn cuối cùng. Các lần lỗi UC01-10 và UC01-27 vẫn được giữ trong thư mục ban đầu và `uc01-clarification-20261212-fix`; run UC01-27 dùng danh sách kênh bịa ra đã được đánh FAIL dù trả 0.

Các file `trace-show-*.txt` là kết quả `pnpm trace:show`; `trace-*.jsonl`, `audit-*.jsonl`, `final-sql.jsonl`, `sse-contract.json`, `assessment.json` và `db-before.csv`/`db-after.csv` chứa các đối chiếu. HTTP headers, SSE hai giai đoạn và summary nằm trong từng thư mục run thuộc `uc01-clarification-20261212`, `uc01-clarification-20261212-fix` và `uc01-clarification-20261212-final`. Audit DB khớp log, hash hợp lệ, `piiHits=0`, không phát hiện PII/secret bằng các mẫu kiểm tra, và số dòng các bảng trước/sau bằng nhau. Số dòng bằng nhau không chứng minh dữ liệu không hề bị cập nhật; các truy vấn thực tế và quyền agent_ro cũng đã được xem xét. Mỗi run có ba `run_query`: hai lần dò MIN/MAX khi interrupt được phát lại và một truy vấn chính sau khi chọn kỳ.

Giới hạn chất lượng cần xử lý riêng: một số citation không liên quan tới truy vấn; UC01-23 có caveat trong phần trực quan nói không xác định được vùng Bắc dù SQL đã lọc vùng Bắc. Chưa đánh giá đây là PASS cho chất lượng citation/caveat. Dataset có khóa ngoại nên không có ví dụ orphan thực tế; `uc01-27-synthetic-oracle.json` ghi kiểm tra anti-join độc lập trên dữ liệu VALUES chỉ đọc với trường hợp có và không có kênh.

Không reset database hoặc thay đổi safety gate. Thay đổi mã, fixture và evidence hiện chưa commit; evidence không được ghi đè lên kết quả thành viên khác.
