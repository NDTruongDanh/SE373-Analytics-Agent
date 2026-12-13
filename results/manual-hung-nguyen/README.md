# Minh chứng kiểm thử của Hưng

Hai báo cáo riêng là điểm bắt đầu để báo cáo với nhóm:

- [Báo cáo UC01](bao-cao/uc01.md): 30 case benchmark, case bổ sung, kết quả suite lịch sử và các vấn đề còn mở.
- [Báo cáo UC02](bao-cao/uc02.md): semantic, đối soát, các lượt reindex và vấn đề còn mở.
- [Sheet Test Result](https://docs.google.com/spreadsheets/d/1SSt11W6UPI0_H7XZi1Yj5aMkrZ6AJF-oi-I5K4fwzmo/edit): kết quả chi tiết, người kiểm thử, commit, runId và evidence theo từng dòng.

## Cách tìm evidence

| Thư mục | Nội dung |
| --- | --- |
| `uc01-20-*`, `uc01-21-30-*` | Lượt ban đầu và retest UC01-20–30. |
| `uc01-clarification-20261212*` | Lượt hỏi kỳ, resume cùng thread, oracle và các lần thất bại. File `uc01-clarification-20261212-final/report.md` chỉ kết luận luồng và số đếm theo kỳ đã chọn. |
| `uc01-extra-uc02-20261211` | STD, HARD, REPAIR và UC02-01–04 trong đợt đầu. |
| `uc02-02-20261212-fix-retest-1` đến `-7` | Các lần kiểm tra đối soát UC02-02; giữ cả lần thất bại và lần chạy lại. |
| `retest-grouped-*`, `retest-main-*` | Các đợt retest theo nhóm và trên main. |
| `retest-20261213-<commit>` | Các lượt retest tách theo snapshot; `-retry` là lần chạy lại, không thay thế lượt trước. |
| `../stability/uc01` | Evidence UC01-SUITE theo snapshot và từng attempt. |

Trong từng lượt, tìm `summary.json`, `assessment.json`, HTTP headers, SSE, trace, audit và oracle khi có. PR chỉ đưa lên một số assessment và oracle được báo cáo liên kết; bộ evidence đầy đủ của các lượt vẫn nằm trong workspace tương ứng, không phải mọi đường dẫn trong bảng trên đều tồn tại ở checkout PR. Không phải thư mục nào cũng có đủ mọi loại file; xem assessment và báo cáo theo case trước khi kết luận. Các tên và vị trí evidence lịch sử được giữ vì sheet và tài liệu khác đang tham chiếu.

`pr-description.md` và `inspect-uc01-27-intent.mjs` là tài liệu/script phục vụ các bước làm việc trước, không phải báo cáo kết quả hiện tại.
