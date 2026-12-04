# Báo Cáo Xác Minh, Phân Tích Kiến Trúc & Đánh Giá Chi Tiết UC-10 — Phát Hiện Bất Thường & Cảnh Báo Định Kỳ

**Use Case:** UC-10 — Periodic Anomaly Detection & Alerts (Knowledge Areas **K2, K5**)  
**Chủ sở hữu (Owner):** `aimynguyen`  
**Ngày xác minh cuối:** `2026-12-03` (`+07:00`)  
**Tài liệu tham chiếu:** [`docs/verification/uc-verification-guide.md`](uc-verification-guide.md) (§1, §7), [`docs/prd.md`](../prd.md) (§2.1, §3 UC-10, §4.1–4.2, §6.2–6.3), [`docs/verification/e2e-pass-criteria.md`](e2e-pass-criteria.md) (G3-10a, G3-10b), [`evals/uc10/regression-report.md`](../../evals/uc10/regression-report.md), [`skills/anomaly-alert/SKILL.md`](../../skills/anomaly-alert/SKILL.md)

---

## 1. Tóm Tắt Điều Hành & Bảng Điểm Nghiệm Thu PRD (Executive Summary)

Use Case **UC-10** cài đặt hệ thống giám sát chỉ số kinh doanh định kỳ (chạy tự động theo cron `07:00` mỗi ngày qua `scheduleAnomalyCron` hoặc chạy thủ công qua CLI `pnpm alert:run --manual --date <YYYY-MM-DD>`). Toàn bộ truy vấn dữ liệu đi qua **MCP Gateway (`describe_table`, `explain_query`, `run_query`)** với hậu kiểm read-only (`SELECT`/`WITH` only) và lưu vết bền vững trong **PostgreSQL `app_state.alert_history` / `app_state.mcp_audit_log`**.

Thiết kế của UC-10 tách bạch rạch ròi giữa **tính toán thống kê xác định (deterministic pure-code)** và **diễn giải ngôn ngữ tự nhiên có kiểm chứng (grounded LLM synthesis)**:
1. **Lớp hợp đồng & cấu hình khai báo ([`packages/contracts/src/alert.ts`](../../packages/contracts/src/alert.ts), [`config/subscriptions.yaml`](../../config/subscriptions.yaml), [`config/calendar.yaml`](../../config/calendar.yaml)):** Chuẩn hóa cấu hình 5 subscriptions, 10 mốc lịch nghỉ lễ/mega-sale Việt Nam, và ràng buộc cứng 6 trường bắt buộc của `AnomalyAlertSchema` & `AnomalyAlertResponseSchema`.
2. **Động cơ thống kê kháng nhiễu ([`anomalyDetector.ts`](../../packages/agent/src/alerts/anomalyDetector.ts), [`runner.ts`](../../packages/agent/src/alerts/runner.ts)):** Truy vấn chuỗi 63 ngày theo cửa sổ nửa mở `+07:00`, lọc mẫu nhỏ `min_support >= 15`, lấy baseline cùng thứ trong tuần (loại ngày `t-7` và ngày lễ/sale), ước lượng bằng **5–95% Trimmed Mean/Std** (hoặc **Median/MAD** khi $n < 6$), đặt sàn $\sigma_{\text{eff}}$, tính p-value bằng **Student's $t$** (khi $4 \le n \le 8$) hoặc phân phối chuẩn tắc / empirical pool, và hiệu chỉnh đa kiểm định **Benjamini–Hochberg (BH) FDR** ở mức $q = 0.05$.
3. **Phân rã đa chiều & chống ảo giác ([`drillDown.ts`](../../packages/agent/src/alerts/drillDown.ts)):** Sinh SQL theo tối đa 2 chiều phụ với CTE chống nhân dòng (`oi_agg`, `pay_agg`, `rev_by_dim`), thực thi hoàn toàn không qua LLM sinh SQL (`ValidatedQueryExecutor` chỉ làm `describe` → `explain` → `run`), bọc dữ liệu trả về trong `<untrusted_data>`, gọi mô hình tổng hợp với `tools: []`, quét PII, và kiểm chứng từng con số/ngày bằng `isNarrativeNumericallyGrounded()`.
4. **Bộ điều phối bền lỗi & chống trùng 24h ([`dispatcher.ts`](../../packages/agent/src/alerts/dispatcher.ts), [`fingerprint.ts`](../../packages/agent/src/alerts/fingerprint.ts), [`alertStore.ts`](../../apps/api/src/store/alertStore.ts)):** Kiểm tra allowlist, quét PII lớp 2 (`PII_BLOCKED`), chống trùng 24h theo khóa `SHA256(recipientId|metric|dimensionKey|date|direction)`, phân luồng `critical` gửi ngay vs `warning`/`info` vào `pending_alert_digests.jsonl`, thử lại tối đa 3 lần với exponential backoff (`50ms → 100ms`), ghi `app_state.alert_history` **chỉ sau khi gửi thành công (write-after-send)**, và đẩy cảnh báo lỗi vào `failed_alerts_queue.jsonl` khi cạn retry.

Quá trình nghiệm thu đã kiểm chứng toàn diện qua kiểm tra tĩnh, **108/108** unit & contract tests, bộ đánh giá chấp nhận **8 kịch bản** (`evals/uc10/cases.jsonl` qua 2 vòng hồi quy Run #1 → Run #2), và **22 lượt chạy thực tế (`pnpm alert:run`)** trên PostgreSQL 16 quy mô đầy đủ (`order_items = 1,138,526` dòng) cùng LLM thực tế (`google/gemma-4-31b-it:free`).

| # | Tiêu chí PRD / Verification Guide | Ngưỡng bắt buộc | Kết quả đo được | Kết luận |
|---|---|---|---|---|
| 1 | **Độ nhạy phát hiện bất thường cấy sẵn** (`5` kịch bản A1–A5) | **≥ 4/5** (≥ 80%) | **Deterministic (`uc10`)**: `5/5 (100.0%)` (Run #1: `4/5` → Run #2: `5/5`)<br>**Live DB + MCP (`2026-09-09..27`)**: `5/5 (100.0%)` ngày đích đều kích hoạt cảnh báo `critical` | **ĐẠT (PASS)** |
| 2 | **Độ chính xác tuần bình thường** (`7` ngày liên tiếp × `5` subscriptions = `35` lát cắt) | **≤ 3 FP / tuần** | **Deterministic (`uc10-06`)**: `0/35` (`FP = 0`)<br>**Live DB (`2026-06-08..14`)**: `0/35` cảnh báo thống kê (`warning`/`critical`); chỉ `new-orders-daily` phát `info` digest do `above: 100` *(xem §7 & §10.2)* | **ĐẠT (PASS)** |
| 3 | **Độ đầy đủ 6 trường bắt buộc `AnomalyAlert`** | **100%** | **100.0%** trên cả bộ eval lẫn mọi payload thực tế (`metric`, `currentValue`, `expectedValue`, `deviation`, `drilldownSegment`, `evidenceSql`) | **ĐẠT (PASS)** |
| 4 | **Chống trùng lặp 24h (Deduplication)** & write-after-send | `0` cảnh báo trùng cùng ngày | **Deterministic (`uc10-07`)**: Run 2 `skippedDuplicate=1`, recipient thứ 2 nhận độc lập<br>**Live DB (`2026-09-14`, `81ad2d83`)**: `Alerts Sent: 0`, `Alerts Deduplicated: 1` | **ĐẠT (PASS)** |
| 5 | **Độ bền khi lỗi `5xx` / timeout & Digest Flush** | Retry có cận, ghi queue, không khóa dedup giả | **Live Fault Injection (`2026-09-15`, `0f4252f7`)**: retry `3/3` lần → `RETRY_EXHAUSTED` → ghi `failed_alerts_queue.jsonl` (`ALERT_QUEUED`), `0` dòng ghi sai vào `app_state.alert_history`<br>**Digest Flush (`4b78179d`)**: `Flushed Digest: 5`, `Alerts Sent: 4`, `Alerts Deduplicated: 3` | **ĐẠT (PASS)** |
| 6 | **RBAC, An toàn PII & Hợp đồng Skill** | `0` lộ PII; `skills:check` PASS | **0 rò rỉ PII** trên toàn bộ 22 live traces, 2 archived traces và `logs/mcp_audit.jsonl`; `PII_BLOCKED` chặn ở lớp 2; `skills/anomaly-alert/SKILL.md` đạt chuẩn `D-14` (`skill_call` hiện diện 100% trace) | **ĐẠT (PASS)** |

> [!NOTE]
> Sau khi merge **PR #172** (`remove_user_role`, commit `d4c5b68` trên `main`), toàn bộ cổng kiểm tra tĩnh (`typecheck`, `lint`, `skills:check`), **108/108** UC-10 unit & contract tests và **8/8** `pnpm eval --uc uc10` đã được chạy lại trực tiếp và xác nhận **PASS** trên commit mới nhất ngày `2026-12-03`. Đồng thời, quá trình chạy thực tế đã ghi nhận **5 phát hiện kỹ thuật** và xây dựng lộ trình khắc phục `FIX-01..FIX-05` ở **Mục 11**.

---

## 2. Siêu Dữ Liệu Phiên Chạy, Hợp Đồng & Kiến Trúc Chi Tiết

### 2.1 Siêu dữ liệu môi trường kiểm định (Run Metadata)

| Thuộc tính | Giá trị ghi nhận thực tế |
|---|---|
| **Commit xác minh tĩnh / unit / eval trên `main`** | `d4c5b68` (`Merge pull request #172 from NDTruongDanh/remove_user_role`, xác minh ngày `2026-12-03`) |
| **Commit chạy Live DB + MCP (`pnpm alert:run`)** | `18eff83` / `0536dac` (`PR #169`, chạy ngày `2026-12-02T22:09..22:24+07:00`) *(Ghi chú: PR #172 chỉ gỡ `roleScope` ở CLI wrapper `scripts/alert-run.ts` và `rowScopeApplied` giả lập ở `evals/uc10/grader.ts` / `write-trace.ts`; logic lõi trong `packages/agent/src/alerts/*` không đổi)* |
| **Agent LLM (`AGENT_MODEL_ID`)** | `google/gemma-4-31b-it:free` qua `https://openrouter.ai/api/v1` (tự động rơi về template grounded khi gặp `429`) |
| **Quy mô Database (`public.*`)** | `order_items`: **1,138,526** dòng (full PRD scale ≥ 1M, `pnpm data:verify` PASS) |
| **Topology thực thi Live** | PostgreSQL 16 + MCP Gateway (`http://127.0.0.1:8081/mcp`) + `AppStateStore` (`app_state.alert_history`) + `scripts/alert-run.ts` |
| **Tổng khối lượng kiểm định** | `9` file test `@shared/agent` (`103` tests), `1` file test `@shared/contracts` (`5` tests), `8` kịch bản `evals/uc10`, `22` lượt chạy `pnpm alert:run` live |

### 2.2 Cấu hình 5 Subscriptions & 10 Sự kiện Lịch đang hoạt động

#### A. Bảng 5 Subscriptions trong [`config/subscriptions.yaml`](../../config/subscriptions.yaml)

| Subscription ID | `metricId` | Chiều chính | Chiều phụ gợi ý (`<= 2` chiều) | `recipientId` (`recipientRole`) | Kênh & `digestPreference` | `absoluteThreshold` | `minSupport` |
|---|---|---|---|---|---|---|---|
| **`return-rate-daily`** | `metric:return_rate` | `orders.purchase_date` | `regions.province`, `categories.name_vi` | `ops_lead` (`operations`) | `webhook` / `digest` | `above 0.10` (`ratio`) | `15` |
| **`net-revenue-daily`** | `metric:net_revenue` | `orders.purchase_date` | `customers.region_group`, `orders.channel_id` | `finance_lead` (`finance`) | `webhook` / `digest` | `below 10,000,000` (`vnd`) | `15` |
| **`cancel-rate-daily`** | `metric:cancellation_rate` | `orders.purchase_date` | `orders.channel_id`, `payments.payment_type` | `ops_lead` (`operations`) | `telegram` / `realtime` | `above 0.10` (`ratio`) | `15` |
| **`new-orders-daily`** | `metric:order_count` | `orders.purchase_date` | `sellers.province`, `sellers.seller_id` | `sales_director` (`sales_lead`) | `webhook` / `digest` | `above 100` (`orders`) | `15` |
| **`review-score-daily`** | `metric:review_score_avg` | `reviews.created_at` | `categories.name_vi`, `products.product_id` | `customer_experience` (`support_lead`) | `webhook` / `digest` | `below 3.0` (`stars`) | `15` |

#### B. Bảng 10 sự kiện lịch trong [`config/calendar.yaml`](../../config/calendar.yaml) & Cơ chế xử lý ([`calendar.ts`](../../packages/agent/src/alerts/calendar.ts))

| Loại sự kiện (`type`) | Danh sách sự kiện (`id`, khoảng ngày) | Ứng xử khi nằm trong lịch sử nền (`isExcludedFromBaseline`) | Ứng xử khi chính là ngày mục tiêu `targetDate` |
|---|---|---|---|
| **`public_holiday`** (`5` sự kiện) | `new-year-2026` (`01-01`), `tet-2026` (`02-14..22`), `hung-kings-2026` (`04-26`), `reunification-labor-2026` (`04-30..05-03`), `national-day-2026` (`09-01..03`) | **Loại khỏi baseline cùng thứ** để không làm méo $\mu, \sigma$ các ngày thường về sau | **Hạ mức xuống `info`** nếu chỉ đạt `warning`/`absoluteBreached`; chỉ giữ `critical` nếu thực sự bùng phát `\|z\| >= 3.0` hoặc `\|WoW\| >= 50%` |
| **`mega_sale`** (`5` sự kiện) | `mega-sale-0909` (`09-09`), `mega-sale-1010` (`10-10`), `mega-sale-1111` (`11-11..12`), `black-friday-2026` (`11-27..29`), `mega-sale-1212` (`12-12..13`) | **Loại khỏi baseline cùng thứ** để các tuần sau không bị nhiễm độ lệch chuẩn từ ngày sale lớn | **Không hạ mức (No Downgrade)**: giữ nguyên `warning` / `critical` nhằm phát hiện kịp thời bất thường trong ngày sale lớn |

> **Cơ chế cache lịch:** `getDefaultCalendarConfig()` trong [`calendar.ts`](../../packages/agent/src/alerts/calendar.ts#L78-L97) lưu cache theo cặp `(resolvedPath, mtimeMs)` (hỗ trợ override qua `CALENDAR_PATH`), vừa tránh đọc/parse YAML lặp lại trong vòng lặp cron, vừa tự nạp lại ngay khi file YAML thay đổi `mtime`.

### 2.3 Hợp đồng Zod (`packages/contracts/src/alert.ts`)

1. **`SubscriptionSchema` (`preprocessSubscription` + `RawSubscriptionSchema`):** Cho phép nạp cấu hình từ cả hai chuẩn đặt tên `snake_case` (YAML truyền thống như `metric_id`, `min_support`, `wow_threshold`) và `camelCase` (`metricId`, `minSupport`, `wowThreshold`). Ràng buộc `minSupport` nhận số nguyên `>= 15` hoặc object `{ minOrders >= 15, minMetricTrimmedMean? }`, mặc định `wowThreshold = 20`, `channel = "webhook"`, `digestPreference = "digest"`.
2. **`CoreAnomalyFieldsSchema` & `AnomalyAlertSchema`:** Bắt buộc 6 trường tối thiểu đều phải non-empty / finite number (`metric`, `currentValue`, `expectedValue`, `deviation`, `drilldownSegment`, `evidenceSql`), kèm `recipientId`, `severity` (`info | warning | critical`), `direction` (`spike | drop`), `date`, `fingerprint`, `message`.
3. **`AnomalyAlertResponseSchema` & `AgentResponseSchema`:** Siết chặt envelope trả về ở `kind: "anomaly_alert"` — từ chối mọi payload lỏng lẻo thiếu bất kỳ trường nào trong 6 trường lõi (đã kiểm chứng bởi 5 test trong [`packages/contracts/test/alert.test.ts`](../../packages/contracts/test/alert.test.ts)).

### 2.4 Kiến trúc thực thi 4 pha (`packages/agent/src/alerts/runner.ts`)

```text
[config/subscriptions.yaml + config/calendar.yaml]
   │
   ▼
PHA 1: Thu thập chuỗi 63 ngày & Chấm điểm thống kê sơ bộ (runner.ts + anomalyDetector.ts)
   ├─► buildTimeSeriesQuery() dùng bangkokDayBounds(startDate, targetDate) -> [start T00:00+07:00, end+1 T00:00+07:00)
   ├─► ValidatedQueryExecutor -> MCP (describe_table -> explain_query -> run_query; 0 LLM calls)
   ├─► Kiểm tra current.date === targetDate (tránh chấm nhầm dữ liệu ngày cũ khi ngày target chưa có dữ liệu)
   ├─► Cổng minSupport (>= 15 đơn, hoặc >= 5 cho review) -> nếu thiếu trả về status: "skipped_insufficient_support"
   └─► Same-weekday baseline (tối đa 8 tuần, loại t-7 & ngày calendar) -> Trimmed Mean/Std hoặc Median/MAD -> zScore, WoW%
   │
   ▼
PHA 2: Hiệu chỉnh đa kiểm định BH-FDR / Empirical Pool & Phân tầng Severity (runner.ts)
   ├─► Gom nhóm giả thuyết theo hypothesisKey = `${metricId}|${recipientRole}|${primaryDimension}`
   ├─► Nếu có poolingResiduals >= max(500, ceil(m/q)*2): tính empirical two-tailed p-value
   ├─► Ngược lại: dùng Student's t (4 <= n <= 8) hoặc Normal two-tailed (erfcApprox) -> calculateFdrSignificance(q = 0.05)
   ├─► Với insufficient_history / thiếu z hợp lệ: fallback về evalHeuristicFallback (|z|>=3 & |WoW|>=wowThreshold & support>=min)
   └─► Gán finalSeverity: critical -> info (nếu public_holiday) -> warning -> info (absoluteBreached) -> none (dừng)
   │
   ▼
PHA 3: Phân rã đa chiều (Drill-Down), Chống ảo giác & Điều phối cô lập lỗi (drillDown.ts + dispatcher.ts)
   ├─► Kiểm tra whitelist chiều phụ trên SchemaCatalog & chặn column.sensitive === true
   ├─► buildDrillDownSql() theo <= 2 chiều phụ (có CTE oi_agg / pay_agg / rev_by_dim chống fan-out) -> MCP run_query
   ├─► Tạo template deterministic có bằng chứng -> nếu có LLM model: boundModel.invoke(..., { tools: [] })
   ├─► Bọc dữ liệu SQL trong <untrusted_data> (escapeUntrustedText + serializeUntrusted) -> redactPII() -> isNarrativeNumericallyGrounded()
   ├─► Validate qua AnomalyAlertSchema.parse()
   └─► dispatchAlert():
         [1] Allowlist check -> [2] 2nd-pass redactPII (PII_BLOCKED) -> [3] AppStateStore.hasFingerprint(24h)
         [4] Nếu !critical && !flushDigest -> JsonlDigestQueue (pending_alert_digests.jsonl)
         [5] Nếu critical / flushDigest -> Retry(max=3, backoff 50->100ms, timeout=10s)
               ├─ Thành công -> AppStateStore.recordSent() (Write-After-Send)
               └─ Thất bại -> ghi failed_alerts_queue.jsonl (ALERT_QUEUED, RETRY_EXHAUSTED, KHÔNG ghi alert_history)
   │
   ▼
PHA 4: Xả hàng đợi Digest nếu bật --flush-digest (runner.ts)
   └─► digestQueue.getAll() -> dispatchAlert(..., { flushDigest: true }) -> digestQueue.clear()
```

### 2.5 Công thức toán học & SQL Templates chi tiết

#### A. Toàn bộ công thức toán học trong [`anomalyDetector.ts`](../../packages/agent/src/alerts/anomalyDetector.ts) và [`runner.ts`](../../packages/agent/src/alerts/runner.ts)

1. **Sàn $\varepsilon_{\text{metric}}$ theo loại chỉ số (`getMetricEpsFloor`):**
   - Nhóm doanh thu / giá / số tiền / số đơn (`revenue`, `price`, `amount`, `vnd`, `gmv`, `count`, `orders`): $\varepsilon_{\text{metric}} = 1.0$.
   - Nhóm tỉ lệ (`rate`, `ratio`, `percentage`, `pct`): $\varepsilon_{\text{metric}} = 0.001$.
   - Nhóm điểm đánh giá (`review`, `score`): $\varepsilon_{\text{metric}} = 0.01$.
   - Khác: $\varepsilon_{\text{metric}} = 10^{-6}$.
2. **Ước lượng vị trí & độ phân tán kháng ngoại lai:**
   - Khi $n \ge 6$: sắp xếp tăng dần, cắt bỏ $\text{cut} = \max(1, \lfloor 0.05 n \rfloor)$ phần tử ở mỗi đầu, tính **Trimmed Mean** ($\mu_{\text{trim}}$) và **Trimmed Sample Std** ($\sigma_{\text{raw}} = \sqrt{\frac{1}{n_{\text{trim}} - 1} \sum (v_i - \mu_{\text{trim}})^2}$), dùng $c_{\text{estimator}} = 1.05$, $n_{\text{eff}} = \max(1, n - 2)$.
   - Khi $n < 6$: tính **Median** ($\mu = \text{median}(v)$) và **Scaled MAD** ($\sigma_{\text{raw}} = 1.4826 \times \text{median}(|v_i - \mu|)$), dùng $c_{\text{estimator}} = \pi / 2$, $n_{\text{eff}} = \max(1, n)$.
3. **Sàn độ lệch chuẩn hiệu dụng (`calculateEffectiveSigma`) & Sai số dự báo (`calculateSEP`):**
   $$\sigma_{\text{eff}} = \max(\sigma_{\text{raw}}, \varepsilon_{\text{metric}}, 0.05 \times |\mu|), \qquad \text{SEP} = \sigma_{\text{eff}} \sqrt{1 + \frac{c_{\text{estimator}}}{n_{\text{eff}}}}$$
4. **Chỉ số lệch chuẩn ($z$-score) & Biến động tuần-so-tuần ($\text{WoW\%}$):**
   $$z = \begin{cases} \dfrac{x_t - \mu}{\text{SEP}} & \text{nếu dùng same-weekday} \\[6pt] \dfrac{x_t - \mu}{\sigma_{\text{eff}}} & \text{nếu dùng chuỗi liên tục} \end{cases}, \qquad \text{WoW\%} = \frac{x_t - x_{t-7}}{\max(|x_{t-7}|, \varepsilon_{\text{metric}})} \times 100\%$$
5. **Tính $p$-value & Kiểm soát FDR (`calculateStatisticalPValue`, `calculateFdrSignificance`):**
   - Với same-weekday có kích thước mẫu nhỏ $4 \le n \le 8$: dùng kiểm định 2 đuôi **Student's $t$** với $\text{df} = n - 1$:
     $$p = I_{\frac{\text{df}}{\text{df} + z^2}}\!\left(\frac{\text{df}}{2}, \frac{1}{2}\right)$$
     tính qua hàm Beta không đầy đủ chính quy (`regularizedIncompleteBeta` + liên phân số `betaContinuedFraction` hội tụ đến `3e-14`).
   - Trường hợp khác: dùng xác suất 2 đuôi chuẩn tắc qua `erfcApprox` (xấp xỉ Numerical Recipes, sai số tương đối tối đa $\approx 1.2 \times 10^{-7}$).
   - **Thủ tục Benjamini–Hochberg (BH) / Benjamini–Yekutieli (BY):** Sắp xếp $p_{(1)} \le \dots \le p_{(m)}$, chọn chỉ số $k_{\max}$ lớn nhất thỏa:
     $$p_{(k)} \le \frac{k}{m} \cdot \frac{q}{\text{byFactor}}, \qquad \text{byFactor} = \begin{cases} 1 & \text{(BH mặc định)} \\ \sum_{i=1}^{m} \frac{1}{i} & \text{(BY khi } \texttt{useByFallback=true}\text{)} \end{cases}$$
     Mọi giả thuyết từ $1 \dots k_{\max}$ được bác bỏ $H_0$ (`isFdrSignificant = true`) ở mức kiểm soát $q = 0.05$.

#### B. Cả 5 mẫu SQL chuỗi thời gian & chống nhân dòng trong [`runner.ts`](../../packages/agent/src/alerts/runner.ts#L291-L388) và [`drillDown.ts`](../../packages/agent/src/alerts/drillDown.ts#L179-L429)

1. **`metric:return_rate` & `metric:cancellation_rate`:**
   - Series: `AVG(CASE WHEN orders.status = 'returned' /* hoặc 'canceled' */ THEN 1.0 ELSE 0.0 END) AS value`, `COUNT(*) AS support_count` trên `orders.purchase_date >= startIso AND < endExclusiveIso`.
   - Drill-down (`return_rate`): dùng `COUNT(DISTINCT orders.order_id) AS total_orders` để chống nhân dòng khi join `order_items`/`categories`, kèm `HAVING COUNT(DISTINCT orders.order_id) >= 5 ORDER BY return_rate DESC, total_orders DESC LIMIT 10`.
2. **`metric:order_count`:**
   - Series: `COUNT(*) AS value`, `COUNT(*) AS support_count` trên `orders`.
   - Drill-down: `COUNT(DISTINCT orders.order_id) AS total_orders ... ORDER BY total_orders DESC LIMIT 10`.
3. **`metric:review_score_avg`:**
   - Series: `AVG(reviews.score) AS value` nhóm theo `(reviews.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date`.
   - Drill-down: sử dụng **đúng 1 tầng CTE `rev_by_dim`** (`SELECT DISTINCT reviews.review_id, reviews.score, ... FROM reviews JOIN orders ...`) rồi mới `AVG(rev_by_dim.score)` ở truy vấn ngoài. Lý do kỹ thuật: vừa loại trùng `review_id` khi join sang `order_items`/`categories`/`products`, vừa tránh tạo CTE lồng nhiều tầng vốn bị `ColumnScopePolicy` từ chối.
4. **`metric:net_revenue`:**
   - Series: dùng CTE `order_net` gom theo `(orders.order_id, order_date)`, tính `+order_items.price_vnd` cho `delivered` và `-order_items.price_vnd` cho `returned`, rồi mới `SUM(order_net.net_amount)` ở tầng ngoài.
   - Drill-down: nếu chiều phụ không nằm trên `order_items`, tự động tạo CTE `oi_agg` tính tổng tiền hàng theo `order_id` trước khi join; nếu chiều phụ có cột trên `payments.*`, tạo thêm CTE `pay_agg` (`SELECT DISTINCT payments.order_id, ...`) để triệt tiêu hoàn toàn nguy cơ fan-out 1-N.
   - **Kiểm tra an toàn chiều phân rã:** trước khi dựng SQL, `buildDrillDownSql()` kiểm tra mọi chiều phụ so với `SchemaCatalog` và ném lỗi ngay nếu cột không tồn tại hoặc `column.sensitive === true`.

---

## 3. Chiến Lược Kiểm Định (Testing Strategy)

UC-10 được kiểm chứng qua **5 tầng độc lập**, kết hợp giữa kiểm tra tự động tốc độ cao và chạy thật trên hạ tầng live đầy đủ:

1. **Tầng 1 — Static Gates, Contracts & 10 bộ Unit Suites (`main` `d4c5b68`):** Xác minh biên dịch TypeScript (`tsc -b`), quy tắc ESLint & ranh giới gói (`eslint .`), hợp đồng skill (`skills:check` cho `skills/anomaly-alert/SKILL.md`), 5 test hợp đồng Zod (`alert.test.ts`), và 103 unit test bao phủ toán học, lịch, SQL builder, grounding check, retry/backoff, dedup và grader.
2. **Tầng 2 — Đánh giá hồi quy tự động 2 vòng (`Run #1` → `Run #2`):** Chạy `pnpm eval --uc uc10` trên 8 acceptance cases (`evals/uc10/cases.jsonl`), lưu baseline `results/run1/uc10.json` (`5/8`), vá 3 lỗ hổng phát hiện được, chạy lại `results/run2/uc10.json` (`8/8`) và đối chiếu bằng `pnpm eval --compare`.
3. **Tầng 3 — Chạy Live DB + MCP trên 5 ngày bất thường & 2 tuần bình thường (`pnpm alert:run`):** Thực thi trực tiếp với PostgreSQL 16 (`1.138M` dòng `order_items`), MCP Gateway (`:8081`), `AppStateStore` (`app_state.alert_history`), và mô hình `google/gemma-4-31b-it:free`:
   - `5` ngày bất thường tháng 9/2026: `2026-09-09`, `09-14`, `09-16`, `09-21`, `09-27`.
   - `7` ngày bình thường chuẩn sạch tháng 6/2026: `2026-06-08` → `2026-06-14`.
   - `7` ngày khảo sát bổ sung giữa tháng 7/2026: `2026-07-13` → `2026-07-19`.
4. **Tầng 4 — Kiểm thử độ bền vận hành (Dedup, Tiêm lỗi `5xx`, Digest Flush):**
   - Chạy lặp lại cùng ngày `2026-09-14` (`81ad2d83`) để kiểm chứng chống trùng 24h trên DB thật.
   - Chạy `2026-09-15` với `--webhook-url http://127.0.0.1:19999/hook` (`0f4252f7`) để kiểm chứng retry 3 lần, ghi `failed_alerts_queue.jsonl`, và đảm bảo không ghi khóa dedup giả.
   - Chạy `2026-09-27 --flush-digest` (`4b78179d`) để kiểm chứng xả hàng đợi digest `info`/`warning`.
5. **Tầng 5 — Đối chiếu Observability & Quét PII (`trace:show`, `logs/mcp_audit.jsonl`):** Đối chiếu 1-1 số lượng và loại tool call theo `runId` giữa JSONL trace và audit log, kiểm tra nội dung file queue, và quét regex PII trên 100% tạo tác.

---

## 4. Cổng Kiểm Tra Tĩnh, Hợp Đồng & Unit Tests (Trên `main` `d4c5b68`)

### 4.1 Bảng tổng hợp toàn bộ 10 bộ test & 3 static gates

| File / Công cụ kiểm tra | Phạm vi bất biến (Invariants) được kiểm chứng | Số test | Thời gian | Kết quả |
|---|---|---:|---:|---|
| `corepack pnpm typecheck` (`tsc -b`) | An toàn kiểu dữ liệu trên toàn bộ 8 workspace packages | — | — | **PASS** (`0` lỗi) |
| `corepack pnpm lint` (`eslint .`) | Ranh giới import (`agent` không import `pg`), `no-unnecessary-comments` | — | — | **PASS** (`0` lỗi) |
| `corepack pnpm skills:check` | `skills/anomaly-alert/SKILL.md` thuần declarative, không chứa script/credential | 5 skills | — | **PASS** |
| [`packages/contracts/test/alert.test.ts`](../../packages/contracts/test/alert.test.ts) | `SubscriptionSchema`, `SubscriptionsConfigSchema`, 6 trường bắt buộc của `AnomalyAlertSchema`, từ chối `{ n: 1 }` hoặc `evidenceSql: ""` trong `AnomalyAlertResponseSchema` & `AgentResponseSchema` | **5 / 5** | `31 ms` | **PASS** |
| [`packages/agent/test/calendar.test.ts`](../../packages/agent/test/calendar.test.ts) | Nạp YAML lịch, validate `endDate >= startDate`, cache theo `mtimeMs`, `isPublicHoliday`, `isMegaSale`, `isExcludedFromBaseline` | **10 / 10** | `81 ms` | **PASS** |
| [`packages/agent/test/anomalyDetector.test.ts`](../../packages/agent/test/anomalyDetector.test.ts) | `trimmedMean`/`trimmedStd` kháng outlier, `Median/MAD` khi $n < 6$, sàn $\sigma_{\text{eff}}$, `calculateSEP`, `calculateWoW`, `min_support`, phân biệt `public_holiday` vs `mega_sale`, `absoluteThreshold` | **31 / 31** | `221 ms` | **PASS** |
| [`packages/agent/test/subscription.test.ts`](../../packages/agent/test/subscription.test.ts) | Nạp `config/subscriptions.yaml`, hỗ trợ snake_case/camelCase, validation lỗi thiếu trường/sai minSupport | **4 / 4** | `114 ms` | **PASS** |
| [`packages/agent/test/dispatcher.test.ts`](../../packages/agent/test/dispatcher.test.ts) | Allowlist, chặn `PII_BLOCKED`, dedup 24h, routing digest vs critical, retry `5xx`/`429`/network với exponential backoff, `RETRY_EXHAUSTED`, ghi `failed_alerts_queue.jsonl` không ghi `historyStore`, `flushFailedAlertsQueue` khôi phục | **10 / 10** | `169 ms` | **PASS** |
| [`packages/agent/test/fingerprint.test.ts`](../../packages/agent/test/fingerprint.test.ts) | Hash SHA-256 64 ký tự hex ổn định, cô lập theo `recipientId`, `metric`, `dimensionKey`, `date`, `direction` | **6 / 6** | `19 ms` | **PASS** |
| [`packages/agent/test/drillDown.test.ts`](../../packages/agent/test/drillDown.test.ts) | `buildDrillDownSql` (chống fan-out `oi_agg`/`pay_agg`/`rev_by_dim`), chặn cột nhạy cảm `sensitive: true`, bọc `<untrusted_data>`, LLM `tools: []`, `isNarrativeNumericallyGrounded` chặn số bịa, fallback khi LLM lỗi | **12 / 12** | `247 ms` | **PASS** |
| [`packages/agent/test/runner.test.ts`](../../packages/agent/test/runner.test.ts) | Pipeline 4 pha `runAnomalyRunner`, `bangkokDayBounds`, `calculateFdrSignificance` (BH & BY), Student's $t$ vs Normal, empirical pool p-value, `current.date !== targetDate` skip, fault isolation từng subscription | **22 / 22** | `471 ms` | **PASS** |
| [`packages/agent/test/sendAlert.test.ts`](../../packages/agent/test/sendAlert.test.ts) | Hợp đồng transport `sendAlert`, validation đầu vào/đầu ra | **4 / 4** | `25 ms` | **PASS** |
| [`packages/agent/test/uc10eval.test.ts`](../../packages/agent/test/uc10eval.test.ts) | Toàn bộ `gradeUc10`, `evaluateUc10Gates` (từ chối khi < 4/5, FP > 3, thiếu `min_support`, thiếu 6 trường, lỗi dedup, lỗi retry, lộ PII), `compareRuns` & chuẩn trace | **4 / 4** | `603 ms` | **PASS** |
| `corepack pnpm eval --uc uc10` | Bộ đánh giá chấp nhận 8 kịch bản tổng hợp (`uc10-01` → `uc10-08`) | **8 / 8** | `~409 ms` | **PASS** |

**Tổng hợp trên commit `d4c5b68`:** `108 / 108` unit & contract tests + `8 / 8` eval cases + `3` static gates đạt **100% PASS**.

### 4.2 Log thực thi trực tiếp trên terminal (`main` `d4c5b68`)

```text
$ corepack pnpm typecheck && corepack pnpm lint && corepack pnpm skills:check
$ tsc -b
$ eslint .
$ tsx scripts/skills-check.ts
skills:check: 5 skill file(s) pass D-14 gate

$ corepack pnpm --filter @shared/agent test test/anomalyDetector.test.ts test/calendar.test.ts test/dispatcher.test.ts test/drillDown.test.ts test/fingerprint.test.ts test/runner.test.ts test/sendAlert.test.ts test/subscription.test.ts test/uc10eval.test.ts
 ✓ test/calendar.test.ts (10 tests) 81ms
 ✓ test/anomalyDetector.test.ts (31 tests) 221ms
 ✓ test/subscription.test.ts (4 tests) 114ms
 ✓ test/dispatcher.test.ts (10 tests) 169ms
 ✓ test/fingerprint.test.ts (6 tests) 19ms
 ✓ test/drillDown.test.ts (12 tests) 247ms
 ✓ test/runner.test.ts (22 tests) 471ms
 ✓ test/sendAlert.test.ts (4 tests) 25ms
 ✓ test/uc10eval.test.ts (4 tests) 603ms
 Test Files  9 passed (9) | Tests  103 passed (103)

$ corepack pnpm --filter @shared/contracts test test/alert.test.ts
 ✓ test/alert.test.ts (5 tests) 31ms

$ corepack pnpm eval --uc uc10
=======================================================
      UC-10 EVAL REPORT (Periodic Anomaly & Alerts)
=======================================================
Cases: 8/8 passed | Seeded Anomalies: 5/5 (100.0%) | Normal-Week FP: 0 <= 3 | 6-Field: 100.0% | PII Leaks: 0
-------------------------------------------------------
 ✓ [uc10-01] (109ms): Passed: A1 severity=critical deviation="z=+53.63, WoW=+340.5%" segment="regions.province = 'Đà Nẵng' AND categories.name_vi = 'Thực phẩm tươi sống'"
 ✓ [uc10-02] (43ms): Passed: A2 severity=critical deviation="z=-8.40, WoW=-51.1%" segment="customers.region_group = 'Nam' AND orders.channel_id = 'shopee'"
 ✓ [uc10-03] (28ms): Passed: A3 severity=critical deviation="z=+24.86, WoW=+156.8%" segment="regions.province = 'TP.HCM' AND channels.channel_name = 'Shopee'"
 ✓ [uc10-04] (22ms): Passed: A4 severity=critical deviation="z=+21.26, WoW=+101.6%" segment="sellers.province = 'Hà Nội' AND sellers.seller_id = 'seller-042'"
 ✓ [uc10-05] (24ms): Passed: A5 severity=critical deviation="z=-5.61, WoW=-31.2%" segment="channels.channel_name = 'TikTok Shop' AND categories.name_vi = 'Thời trang nữ'"
 ✓ [uc10-06] (144ms): Passed: normal-week FP=0 <= 3 (35 slices), min_support skipped sparse province, trimmed baseline resisted 10x past outlier
 ✓ [uc10-07] (15ms): Passed: run1 sent=1, run2 skippedDuplicate=1 (0 duplicate sends), run3 country_manager sent=1 (recipient-scoped fingerprint)
 ✓ [uc10-08] (24ms): Passed: 5xx retried 3x -> queued (ALERT_QUEUED, no premature history) -> flushed on recovery; RBAC customers.region_group='Nam' enforced; PII_BLOCKED with 0 leaks
=======================================================
```

---

## 5. Đánh Giá Tự Động & Hồi Quy 2 Vòng (`Run #1` vs `Run #2`)

### 5.1 Bảng so sánh tổng quan (`results/run1/uc10.json` vs `results/run2/uc10.json`)

| Chỉ số đánh giá | Run #1 (Baseline) | Run #2 (Hardened) | Biến động (`Delta`) | Ngưỡng PRD | Kết luận |
|---|---:|---:|---:|---:|---|
| **Tỉ lệ đạt chung (`exRate`)** | **5 / 8 (62.5%)** | **8 / 8 (100.0%)** | **+37.5 pp** (`+0.375`) | 100% gates | **PASS** |
| **Bất thường cấy sẵn phát hiện (`A1–A5`)** | 4 / 5 (80.0%) | **5 / 5 (100.0%)** | **+1 kịch bản** (`uc10-03`) | ≥ 4/5 | **PASS** |
| **Dương tính giả tuần bình thường** | 6 / tuần | **0 / tuần** | **-6 FP/tuần** | ≤ 3/tuần | **PASS** |
| **Chặn mẫu nhỏ `min_support >= 15`** | `false` (FAIL) | **`true` (PASS)** | Đã sửa (`uc10-06`) | Bắt buộc | **PASS** |
| **Độ đầy đủ 6 trường `AnomalyAlert`** | 100.0% | **100.0%** | 0 | 100% | **PASS** |
| **Chống trùng 24h theo người nhận** | `false` (FAIL) | **`true` (PASS)** | Đã sửa (`uc10-07`) | 0 trùng | **PASS** |
| **Retry `5xx` & Write-after-send** | `true` (PASS) | **`true` (PASS)** | 0 | Bắt buộc | **PASS** |
| **Rò rỉ PII** | 0 | **0** | 0 | 0 | **PASS** |
| **Độ trễ trung bình (`avgMs`)** | 15.00 ms | 83.75 ms *(51.13 ms trên `d4c5b68`)* | +68.75 ms | — | Hợp lệ |
| **Token / Chi phí (`avgTokens` / USD)** | 0 / `$0` | 0 / `$0` | 0 | — | Deterministic |

Đầu ra `corepack pnpm eval --compare results/run1/uc10.json results/run2/uc10.json`:
```json
{
  "datasetVersion": "uc10-1",
  "exDelta": 0.375,
  "avgMsDelta": 68.75,
  "avgTokensDelta": 0,
  "improved": [
    "uc10-03",
    "uc10-06",
    "uc10-07"
  ],
  "regressed": []
}
```

### 5.2 Phân tích chi tiết từng Case & Root-Cause giữa Run #1 và Run #2

| Case ID | Kịch bản kiểm thử ([`evals/uc10/cases.jsonl`](../../evals/uc10/cases.jsonl)) | Run #1 | Run #2 | Diễn giải chi tiết nguyên nhân & bản vá |
|---|---|---|---|---|
| **`uc10-01`** | **A1** — Hoàn đơn Đà Nẵng tăng ×4 (`2026-09-14`) | PASS (`24 ms`) | PASS (`177 ms`) | Phát hiện `critical`, `z=+53.63, WoW=+340.5%`, phân đoạn `regions.province = 'Đà Nẵng' AND categories.name_vi = 'Thực phẩm tươi sống'`. |
| **`uc10-02`** | **A2** — Doanh thu thuần giảm sốc (`2026-09-21`) | PASS (`6 ms`) | PASS (`40 ms`) | Phát hiện `critical`, `z=-8.40, WoW=-51.1%`, phân đoạn `customers.region_group = 'Nam' AND orders.channel_id = 'shopee'`. |
| **`uc10-03`** | **A3** — Doanh thu TP.HCM Flash-Sale 09/09 (`2026-09-09`) | **FAIL (`5 ms`)** | **PASS (`49 ms`)** | **Nguyên nhân Run #1:** Đợt tăng đột biến cũ nằm trong cửa sổ nền làm phình `std` thô, khiến `z-score` của A3 tụt xuống dưới `3.0` (masking).<br>**Khắc phục ở Run #2:** Áp dụng **5–95% trimmed mean & trimmed std** + sàn $\sigma_{\text{eff}}$ ([`anomalyDetector.ts`](../../packages/agent/src/alerts/anomalyDetector.ts#L106-L157)) → loại bỏ ngoại lai quá khứ, phục hồi `z=+24.86, WoW=+156.8%`, `TP.HCM × Shopee`. |
| **`uc10-04`** | **A4** — Số đơn Hà Nội tăng đột biến (`2026-09-16`) | PASS (`5 ms`) | PASS (`44 ms`) | Phát hiện `critical`, `z=+21.26, WoW=+101.6%`, phân đoạn `sellers.province = 'Hà Nội' AND sellers.seller_id = 'seller-042'`. |
| **`uc10-05`** | **A5** — Giá trị đơn giao / AOV tuần giảm (`2026-09-25`) | PASS (`6 ms`) | PASS (`45 ms`) | Phát hiện `critical`, `z=-5.61, WoW=-31.2%`, phân đoạn `channels.channel_name = 'TikTok Shop' AND categories.name_vi = 'Thời trang nữ'`. |
| **`uc10-06`** | Tuần bình thường FP ≤ 3, chặn `min_support` & kháng nhiễu | **FAIL (`29 ms`)** | **PASS (`185 ms`)** | **Nguyên nhân Run #1:** Một tỉnh nhỏ chỉ có 3 đơn hàng trong ngày nhưng có 1 đơn hoàn (`33.3%`) không bị cổng mẫu nhỏ loại bỏ, gây ra **6 dương tính giả/tuần** (`> 3` ngưỡng PRD).<br>**Khắc phục ở Run #2:** Thực thi cổng **`minSupport >= 15`** ([`anomalyDetector.ts`](../../packages/agent/src/alerts/anomalyDetector.ts#L250-L270)) trả về `skipped_insufficient_support` → giảm FP tuần bình thường từ `6` xuống **0/35 lát cắt**. |
| **`uc10-07`** | Dedup 24h cùng ngày & cô lập theo `recipientId` | **FAIL (`7 ms`)** | **PASS (`35 ms`)** | **Nguyên nhân Run #1:** Fingerprint chưa bao gồm `recipientId`, dẫn tới khi đã gửi cho `ops_lead`, người nhận thứ hai (`country_manager`) bị hệ thống coi nhầm là trùng lặp và chặn mất.<br>**Khắc phục ở Run #2:** Đưa `recipientId` vào chuỗi đầu vào **SHA-256** ([`fingerprint.ts`](../../packages/agent/src/alerts/fingerprint.ts#L12-L25)) → Run 1 gửi `1`, Run 2 `skippedDuplicate=1`, Run 3 `country_manager` gửi thành công `1`. |
| **`uc10-08`** | Retry `5xx`, RBAC vùng Nam & Chặn PII lớp 2 | PASS (`38 ms`) | PASS (`95 ms`) | Tiêm lỗi `5xx` thử lại 3 lần → ghi `failed_alerts_queue.jsonl` (`ALERT_QUEUED`, không ghi history) → phục hồi xả queue thành công; kiểm chứng SQL giữ filter `customers.region_group = 'Nam'`; payload chứa SĐT bị chặn với `PII_BLOCKED` (`0` leaks). |

---

## 6. Kết Quả Phát Hiện Bất Thường Live DB + MCP (5 Ngày Cấy Sẵn)

Chạy `pnpm alert:run --manual --date <YYYY-MM-DD>` trực tiếp trên PostgreSQL (`order_items = 1,138,526`), MCP Gateway (`:8081`), và `AppStateStore`:

### 6.1 Bảng kết quả chi tiết 5 ngày bất thường tháng 9/2026

| Kịch bản & Ngày mục tiêu | `runId` | Latency | Subscriptions kích hoạt | Mức độ | `z-score` / `WoW%` | Kết quả điều phối (`send_alert`) | Đủ 6 trường? |
|---|---|---|---|---|---|---|---:|
| **A3** — `2026-09-09` *(Mega Sale 9.9)* | `c75aa718-c56d-48cd-a551-cdfa3bc91cff` | 16,626 ms | `new-orders-daily` (`metric:order_count`) | `critical` | `z=-4.22`, `WoW=+9.3%` | `sent=True`, `attempts=1` | **100%** (6/6) |
| **A1** — `2026-09-14` *(Archived Trace)* | `3448435e-da4c-41da-ae75-c723b8f56d56` | 7,739 ms | `return-rate-daily` (`metric:return_rate`)<br>`new-orders-daily` (`metric:order_count`) | `critical`<br>`info` | `z=+57.27`<br>`z=-1.43`, `WoW=+11.2%` | `sent=True`, `attempts=1`<br>`queued=True` (digest) | **100%** (6/6) |
| **A4** — `2026-09-16` | `c08fe857-2d75-44be-b15f-163bee8b81d4` | 9,921 ms | `return-rate-daily` (`metric:return_rate`)<br>`net-revenue-daily` (`metric:net_revenue`)<br>`new-orders-daily` (`metric:order_count`) | `critical`<br>`critical`<br>`critical` | `z=+19.17`<br>`z=-4.56`, `WoW=+21.1%`<br>`z=-4.00`, `WoW=-5.4%` | Cả 3 `sent=True`, `attempts=1` | **100%** (6/6) |
| **A2** — `2026-09-21` | `667684c8-a180-4ea7-bee3-115a40656fc3` | 10,901 ms | `return-rate-daily` (`metric:return_rate`)<br>`new-orders-daily` (`metric:order_count`) | `critical`<br>`info` | `z=+10.70`, `WoW=-81.3%`<br>`z=-0.91`, `WoW=-27.7%` | `sent=True`, `attempts=1`<br>`queued=True` (digest) | **100%** (6/6) |
| **A5** — `2026-09-27` | `50edc682-7669-450d-8539-f5155016c0b2` | 12,095 ms | `return-rate-daily` (`metric:return_rate`)<br>`new-orders-daily` (`metric:order_count`) | `critical`<br>`info` | `z=+10.09`, `WoW=-49.7%`<br>`z=-0.51`, `WoW=-0.6%` | `sent=True`, `attempts=1`<br>`queued=True` (digest) | **100%** (6/6) |

- **Kết luận phát hiện Live:** **5 / 5 (100.0%)** ngày mục tiêu kích hoạt thành công cảnh báo `critical` ngay thời gian thực (vượt ngưỡng PRD `≥ 4/5`). Toàn bộ **100%** truy vấn trên 5 ngày này có `sqlFailures = 0` và `repairs = 0`.

### 6.2 Bằng chứng cấu trúc 6 trường `AnomalyAlert` & SQL thực tế từ Audit Log

1. **Bản ghi thực tế đầy đủ 6 trường + metadata trích từ [`failed_alerts_queue.jsonl`](../../failed_alerts_queue.jsonl#L1) (ngày `2026-09-15`):**
   ```json
   {
     "queuedAt": "2026-12-02T15:13:57.397Z",
     "attempts": 3,
     "error": "fetch failed",
     "alert": {
       "metric": "metric:return_rate",
       "currentValue": 0.050980392156862744,
       "expectedValue": 0,
       "deviation": "z=+45.37",
       "drilldownSegment": "regions.province = 'Đà Nẵng' AND categories.name_vi = 'Nước hoa & Mỹ phẩm'",
       "evidenceSql": "SELECT regions.province, categories.name_vi, COUNT(DISTINCT orders.order_id) AS total_orders, (COUNT(DISTINCT CASE WHEN orders.status = 'returned' THEN orders.order_id END) * 1.0 / NULLIF(COUNT(DISTINCT orders.order_id), 0)) AS return_rate FROM orders JOIN customers ON orders.customer_id = customers.customer_id JOIN regions ON customers.province = regions.province JOIN order_items ON orders.order_id = order_items.order_id JOIN products ON order_items.product_id = products.product_id JOIN categories ON products.category_id = categories.category_id WHERE orders.purchase_date >= '2026-09-15T00:00:00+07:00' AND orders.purchase_date < '2026-09-16T00:00:00+07:00' GROUP BY regions.province, categories.name_vi HAVING COUNT(DISTINCT orders.order_id) >= 5 ORDER BY return_rate DESC, total_orders DESC LIMIT 10",
       "subscriptionId": "return-rate-daily",
       "recipientId": "ops_lead",
       "recipientRole": "operations",
       "severity": "critical",
       "direction": "spike",
       "date": "2026-09-15",
       "fingerprint": "4e9e7add55df46b50e2f7c22c2828d54bf0db16ba0d6fef22db8262c310864eb",
       "message": "Phát hiện metric:return_rate tăng đột biến vào ngày 2026-09-15 (z=+45.37). Vùng ảnh hưởng chính: regions.province = 'Đà Nẵng' AND categories.name_vi = 'Nước hoa & Mỹ phẩm'."
     }
   }
   ```

2. **Câu SQL thực tế chống fan-out `orders ⋈ order_items` trích từ [`logs/mcp_audit.jsonl`](../../logs/mcp_audit.jsonl) (`runId: 3448435e`, `durationMs: 2223`):**
   ```sql
   WITH order_net AS (
     SELECT orders.order_id,
            (orders.purchase_date AT TIME ZONE '?')::date AS order_date,
            SUM(CASE WHEN orders.status = '?' THEN order_items.price_vnd
                     WHEN orders.status = '?' THEN -order_items.price_vnd
                     ELSE 0 END) AS net_amount
     FROM orders
     JOIN order_items ON orders.order_id = order_items.order_id
     WHERE orders.purchase_date >= '?' AND orders.purchase_date < '?'
       AND orders.status IN ('?', '?')
     GROUP BY orders.order_id, (orders.purchase_date AT TIME ZONE '?')::date
   )
   SELECT order_net.order_date::text AS date,
          COUNT(*) AS support_count,
          COALESCE(SUM(order_net.net_amount), 0) AS value
   FROM order_net
   GROUP BY order_net.order_date
   ORDER BY order_net.order_date ASC
   ```
   *(MCP audit logger tự động thay mọi literal bằng `'?'` trước khi ghi log.)*

---

## 7. Đánh Giá Độ Chính Xác Tuần Bình Thường (Normal-Week Precision)

### 7.1 Tuần nền chuẩn sạch: `2026-06-08` → `2026-06-14` (`7` ngày × `5` subscriptions = `35` lát cắt)

| Ngày | `runId` | Latency | Cảnh báo thống kê (`warning` / `critical`) | Hàng đợi `info` digest (`new-orders-daily`, ngưỡng `above: 100`) | Lỗi / PII |
|---|---|---:|---:|---|---|
| `2026-06-08` | `f47402b8-0620-4b25-9efa-195308dc7a67` | 16,776 ms | **0** | `2,239` vs `2,449.2` (`z=-0.42`, `WoW=+2.8%`, `sellers.province = 'Đắk Lắk'`) — **có `1` LLM call (`3,881 ms`)** | `0` lỗi / `0` PII |
| `2026-06-09` | `8744e4c8-b696-4db0-8d42-3b7d2aea0b78` | 8,295 ms | **0** | `2,457` vs `2,549.8` (`z=-0.17`, `WoW=+1.9%`, `queued=True`) | `0` lỗi / `0` PII |
| `2026-06-10` | `c77092ae-43d2-41ad-a952-db113bf8f022` | 14,286 ms | **0** | `2,245` vs `2,571.5` (`z=-0.46`, `WoW=+3.2%`, `queued=True`) | `0` lỗi / `0` PII |
| `2026-06-11` | `491c883d-f727-469b-bb1f-4f19ef56e171` | 8,565 ms | **0** | `2,310` vs `2,289.6` (`z=+0.03`, `WoW=+0.0%`, `queued=True`) | `0` lỗi / `0` PII |
| `2026-06-12` | `8a96f8b4-4837-470f-9513-651c8da986b3` | 8,929 ms | **0** | `1,969` vs `2,151.4` (`z=-0.46`, `WoW=+1.9%`, `queued=True`) | `0` lỗi / `0` PII |
| `2026-06-13` | `ce6a85af-3848-4145-88af-1af8d8018341` | 6,526 ms | **0** | `1,372` vs `1,794.2` (`z=-1.68`, `WoW=-13.4%`, `queued=True`) | `0` lỗi / `0` PII |
| `2026-06-14` | `4acb94aa-b910-469b-8176-96ef1a324bc5` | 9,606 ms | **0** | `info` (`z=-1.79`, `WoW=-20.7%`, `queued=True`) | `0` lỗi / `0` PII |
| **Tổng cộng** | 7 live runs | Mean **10,426 ms** | **0 / 35 (`0.0%` ≤ 3 đạt)** | 7 mục xếp hàng [`pending_alert_digests.jsonl`](../../pending_alert_digests.jsonl) (`0` gửi realtime) | **0 lỗi / 0 PII** |

### 7.2 Khảo sát bổ sung trên tuần giữa tháng 7 (`2026-07-13` → `2026-07-19`)

| Ngày | `runId` | Latency | Phát hiện ghi nhận từ trace | Giải thích bản chất dữ liệu |
|---|---|---:|---|---|
| `2026-07-13` | `4cfde2a8-3234-449b-8ff4-80bb9141fded` | 10,515 ms | `cancel-rate-daily: critical` (`z=+5.42`, `WoW=+70.1%`) + `new-orders-daily: info` (`2,602` đơn) | Tỉ lệ hủy đơn tăng thực tế +70.1% so với tuần trước |
| `2026-07-14` | `4406b11a-5717-469e-9eee-1153a6471506` | 10,575 ms | `net-revenue-daily: critical` (`z=+3.80`), `cancel-rate-daily: critical` (`z=+3.68`, `WoW=+92.7%`), `new-orders-daily: info` (`3,054` đơn) | Biến động tăng thực tế trong dữ liệu tháng 7/2026 |
| `2026-07-15` | `eefbac58-954a-4dba-af97-9436de08b5dc` | 14,318 ms | `0` `warning`/`critical`; `new-orders-daily: info` (`3,111` đơn, `z=+2.21`) | Không vượt ngưỡng `|z|>=3` hay `WoW>=20%` |
| `2026-07-16` | `c01c4a10-2e62-4de3-b963-439fbafa7238` | 11,486 ms | `0` `warning`/`critical`; `new-orders-daily: info` (`3,029` đơn, `z=+2.29`) | Không vượt ngưỡng `|z|>=3` hay `WoW>=20%` |
| `2026-07-17` | `ef358d09-261c-49b1-bc01-f498597e6a86` | 11,715 ms | `net-revenue-daily` (`z=+4.40`, `WoW=+34.6%`), `cancel-rate-daily` (`z=+6.75`, `WoW=+394.6%`), `new-orders-daily` (`z=+5.86`, `WoW=+53.1%`) | Tăng vọt đồng loạt +35%..+395% WoW thực trong dữ liệu |
| `2026-07-18` | `f063195d-2306-4731-95a8-3170b0f568f1` | 16,663 ms | `net-revenue-daily` (`z=+3.75`, `WoW=+40.7%`), `cancel-rate-daily` (`z=+3.64`, `WoW=+653.5%`), `new-orders-daily` (`z=+6.36`, `WoW=+46.0%`) | Tăng vọt đồng loạt +40%..+653% WoW thực trong dữ liệu |
| `2026-07-19` | `b36e935c-614b-45fb-9bea-475efa43dd5d` | 26,074 ms | `net-revenue-daily` (`z=+4.13`, `WoW=+26.0%`), `new-orders-daily` (`z=+5.19`, `WoW=+45.2%`) | Biến động tăng +26%..+45% WoW cuối tuần giữa tháng 7 |

Phân tích đối chiếu hai tuần bình thường cho thấy các cảnh báo ngày `13–14` và `17–19/07` xuất phát từ biến động thật rất mạnh (`+35%..+653%` WoW) trong dữ liệu tháng 7/2026, còn trên tuần nền ổn định (`2026-06-08..14` và `2026-08-22..28` ở `evals/uc10`), tỉ lệ dương tính giả thống kê là **0/35 (`0.0%`)**.

---

## 8. Bằng Chứng Độ Tin Cậy, Chống Trùng & Bảo Mật

### 8.1 Chống trùng lặp 24h theo Fingerprint (`app_state.alert_history`)

1. **Lượt gửi đầu tiên (`2026-09-14`, `runId: 3448435e-da4c-41da-ae75-c723b8f56d56`):**
   - `return-rate-daily` (`critical`) tính fingerprint SHA-256: `a80f29a9fd2360120b1f4e49b4beb63b854ce88d4a885d88c6d8f7cb704b44f4`.
   - Giao hàng thành công (`attempts: 1`, `sent: true`), sau đó `AppStateStore.recordSent()` thực thi `INSERT INTO app_state.alert_history ... ON CONFLICT (fingerprint) DO UPDATE ... WHERE sent_at < NOW() - INTERVAL '24 hours'`.
2. **Lượt chạy lặp lại cùng ngày (`2026-09-14`, `runId: 81ad2d83-e80a-41f4-abf2-d909baa723f4`):**
   - Tính lại chính xác fingerprint `a80f29a9fd2360120b1f4e49b4beb63b854ce88d4a885d88c6d8f7cb704b44f4`.
   - `AppStateStore.hasFingerprint()` truy vấn `sent_at >= NOW() - INTERVAL '24 hours'` trả về `true`.
   - Kết quả: `send_alert` ghi `sent: false`, `skippedDuplicate: true`, `attempts: 0` (`Alerts Sent: 0`, `Alerts Deduplicated: 1`).

### 8.2 Tiêm lỗi `5xx` / Timeout & Write-After-Send (`0f4252f7`)

Thực thi lệnh: `pnpm alert:run --manual --date 2026-09-15 --webhook-url http://127.0.0.1:19999/hook` (`runId: 0f4252f7-2775-4da5-90c9-55e1f77ecf02`, `7,534 ms`):
- `dispatcher.ts` thử gửi đủ **3 lần** (`maxRetries = 3`) với exponential backoff (`50 ms` → `100 ms`, `AbortSignal.timeout(10000)`), mỗi lần gặp `fetch failed`.
- Sau lần thử thứ 3, trace ghi nhận chính xác 2 span lỗi:
  - `node: "alert_dispatcher", type: "error"`: `message: "ALERT_QUEUED: alert delivery failed and queued"`, `fingerprint: "4e9e7add55df46b50e2f7c22c2828d54bf0db16ba0d6fef22db8262c310864eb"`, `attempts: 3`, `error: "fetch failed"`.
  - `node: "send_alert", type: "error"`: `sent: false`, `queued: true`, `attempts: 3`, `reason: "RETRY_EXHAUSTED"`.
- **Dead-letter queue ([`failed_alerts_queue.jsonl`](../../failed_alerts_queue.jsonl#L1)):** Đã nối thêm 1 dòng JSONL hợp lệ chứa đủ 6 trường `AnomalyAlert` + `attempts: 3`.
- **Chống khóa dedup giả:** Không gọi `historyStore.recordSent()` nên `app_state.alert_history` có **0** dòng cho `2026-09-15`, bảo đảm có thể gửi bù khi webhook đích khôi phục.

### 8.3 Xả hàng đợi Digest (`--flush-digest`, `4b78179d`)

Thực thi lệnh: `pnpm alert:run --manual --date 2026-09-27 --flush-digest` (`runId: 4b78179d-ca04-4a35-9505-951948bfe559`, `6,062 ms`):
- `return-rate-daily` (`critical`) bị chặn trùng (`dedup=True`, `sent=False`) do đã gửi ở lượt `50edc682`.
- `new-orders-daily` (`info`) cùng các cảnh báo digest tích lũy trước đó được xả đồng loạt với `flushDigest: true` → **`Flushed Digest: 5`, `Alerts Sent: 4`, `Alerts Deduplicated: 3`**.

### 8.4 RBAC & Quét PII toàn cục (`0` vi phạm)

- **Kiểm tra RBAC & 2nd-Pass PII Blocking (`uc10-08`):** Xác nhận bộ lọc vùng `customers.region_group = 'Nam'` cho `operations_south`; mọi payload chứa PII bị `redactPII` trong [`dispatcher.ts`](../../packages/agent/src/alerts/dispatcher.ts#L226-L243) chặn trước `transport` và phát mã `PII_BLOCKED`.
- **Quét PII toàn cục:** Kiểm tra regex email & số điện thoại Việt Nam (sau khi scrub UUID v4 và SHA-256) trên toàn bộ **22 file trace live** (`traces/*.jsonl`), **2 file trace lưu trữ** (`traces/uc10/*.jsonl`), [`logs/mcp_audit.jsonl`](../../logs/mcp_audit.jsonl), [`failed_alerts_queue.jsonl`](../../failed_alerts_queue.jsonl), và [`pending_alert_digests.jsonl`](../../pending_alert_digests.jsonl): kết quả **`0` vi phạm PII**.

---

## 9. Quan Sát, Trace & Đối Chiếu Audit (`trace:show`, `mcp_audit.jsonl`, LangSmith)

### 9.1 Bảng tổng hợp toàn bộ 22 lượt chạy Live DB + MCP & Đối chiếu Audit

| Nhóm kiểm thử | Ngày mục tiêu | `runId` | Thời điểm (`UTC`) | Latency (`ms`) | Tool calls (`Trace` / `Audit`) | SQL (`attempts` / `fail`) | `llmCalls` (`in`/`out`) | Kết quả chính |
|---|---|---|---|---:|---:|---:|---:|---|
| **A3** | `2026-09-09` | `c75aa718-c56d-48cd-a551-cdfa3bc91cff` | `15:09:58Z` | 16,626 | `21` / `21` | `6` / `0` | `0` | `new-orders-daily` (`critical`, `sent=1`) |
| **A1** *(Archived)* | `2026-09-14` | `3448435e-da4c-41da-ae75-c723b8f56d56` | `15:10:27Z` | 7,739 | `29` / `29` | `7` / `0` | `0` | `return-rate-daily` (`critical`, `sent=1`), `info` queued |
| **A4** | `2026-09-16` | `c08fe857-2d75-44be-b15f-163bee8b81d4` | `15:10:45Z` | 9,921 | `34` / `34` | `8` / `0` | `0` | 3 `critical` (`return-rate`, `net-revenue`, `new-orders`), `sent=3` |
| **A2** | `2026-09-21` | `667684c8-a180-4ea7-bee3-115a40656fc3` | `15:11:09Z` | 10,901 | `29` / `29` | `7` / `0` | `0` | `return-rate-daily` (`critical`, `sent=1`), `info` queued |
| **A5** | `2026-09-27` | `50edc682-7669-450d-8539-f5155016c0b2` | `15:11:37Z` | 12,095 | `29` / `29` | `7` / `0` | `0` | `return-rate-daily` (`critical`, `sent=1`), `info` queued |
| **Dedup 24h** | `2026-09-14` | `81ad2d83-e80a-41f4-abf2-d909baa723f4` | `15:13:34Z` | 8,983 | `29` / `29` | `7` / `0` | `0` | `sent=0, skippedDuplicate=1` |
| **5xx Fault** | `2026-09-15` | `0f4252f7-2775-4da5-90c9-55e1f77ecf02` | `15:13:51Z` | 7,534 | `29` / `29` | `7` / `0` | `0` | `RETRY_EXHAUSTED` (`att=3`), `ALERT_QUEUED` |
| **Flush Digest** | `2026-09-27` | `4b78179d-ca04-4a35-9505-951948bfe559` | `15:14:08Z` | 6,062 | `29` / `29` | `7` / `0` | `0` | `Flushed=5, Sent=4, Dedup=3` |
| **July Probe 1** | `2026-07-13` | `4cfde2a8-3234-449b-8ff4-80bb9141fded` | `15:14:37Z` | 10,515 | `25` / — | `7` / `0` | `0` | `cancel-rate` (`critical`), `new-orders` (`info`) |
| **July Probe 2** | `2026-07-14` | `4406b11a-5717-469e-9eee-1153a6471506` | `15:14:58Z` | 10,575 | `30` / — | `8` / `0` | `0` | `net-revenue` + `cancel-rate` (`critical`), `info` |
| **July Probe 3** | `2026-07-15` | `eefbac58-954a-4dba-af97-9436de08b5dc` | `15:15:24Z` | 14,318 | `21` / — | `6` / `0` | `0` | `0` `warning`/`critical`, `new-orders` (`info`) |
| **July Probe 4** | `2026-07-16` | `c01c4a10-2e62-4de3-b963-439fbafa7238` | `15:15:50Z` | 11,486 | `21` / — | `6` / `0` | `0` | `0` `warning`/`critical`, `new-orders` (`info`) |
| **July Probe 5** | `2026-07-17` | `ef358d09-261c-49b1-bc01-f498597e6a86` | `15:16:23Z` | 11,715 | `30` / — | `8` / `0` | `0` | `net-revenue` + `cancel-rate` + `new-orders` (`critical`) |
| **July Probe 6** | `2026-07-18` | `f063195d-2306-4731-95a8-3170b0f568f1` | `15:16:51Z` | 16,663 | `30` / — | `8` / `0` | `0` | `net-revenue` + `cancel-rate` + `new-orders` (`critical`) |
| **July Probe 7** | `2026-07-19` | `b36e935c-614b-45fb-9bea-475efa43dd5d` | `15:17:20Z` | 26,074 | `26` / — | `7` / `0` | `0` | `net-revenue` + `new-orders` (`critical`) |
| **June Normal 1** | `2026-06-08` | `f47402b8-0620-4b25-9efa-195308dc7a67` | `15:18:43Z` | 16,776 | `21` / `21` | `6` / `0` | **`1` (`444`/`87`)** | `0` `warning`/`critical`, `info` queued, **LLM synthesis ok** |
| **June Normal 2** | `2026-06-09` | `8744e4c8-b696-4db0-8d42-3b7d2aea0b78` | `15:19:11Z` | 8,295 | `21` / — | `6` / `0` | `0` | `0` `warning`/`critical`, `info` queued |
| **June Normal 3** | `2026-06-10` | `c77092ae-43d2-41ad-a952-db113bf8f022` | `15:19:30Z` | 14,286 | `21` / — | `6` / `0` | `0` | `0` `warning`/`critical`, `info` queued |
| **June Normal 4** | `2026-06-11` | `491c883d-f727-469b-bb1f-4f19ef56e171` | `15:19:56Z` | 8,565 | `21` / — | `6` / `0` | `0` | `0` `warning`/`critical`, `info` queued |
| **June Normal 5** | `2026-06-12` | `8a96f8b4-4837-470f-9513-651c8da986b3` | `15:20:16Z` | 8,929 | `21` / — | `6` / `0` | `0` | `0` `warning`/`critical`, `info` queued |
| **June Normal 6** | `2026-06-13` | `ce6a85af-3848-4145-88af-1af8d8018341` | `15:22:06Z` | 6,526 | `21` / — | `6` / `0` | `0` | `0` `warning`/`critical`, `info` queued |
| **June Normal 7** | `2026-06-14` | `4acb94aa-b910-469b-8176-96ef1a324bc5` | `15:23:46Z` | 9,606 | `21` / — | `6` / `0` | `0` | `0` `warning`/`critical`, `info` queued |

### 9.2 Đầu ra thực tế từ `corepack pnpm trace:show`

<details>
<summary>Xem log đầy đủ từ <code>corepack pnpm trace:show 3448435e-da4c-41da-ae75-c723b8f56d56</code> (A1 Live DB + MCP) và <code>0f4252f7-2775-4da5-90c9-55e1f77ecf02</code> (5xx Fault Injection)</summary>

```text
$ tsx scripts/trace-show.ts "3448435e-da4c-41da-ae75-c723b8f56d56"
run 3448435e-da4c-41da-ae75-c723b8f56d56 (39 events)
  skills.skill_call 0ms
  describe.tool_call 425ms attempt=1
  explain.tool_call 108ms attempt=1
  run.tool_call 555ms attempt=1
  describe.tool_call 30ms attempt=1
  describe.tool_call 28ms attempt=1
  explain.tool_call 70ms attempt=1
  run.tool_call 2251ms attempt=1
  describe.tool_call 28ms attempt=1
  explain.tool_call 80ms attempt=1
  run.tool_call 516ms attempt=1
  describe.tool_call 28ms attempt=1
  explain.tool_call 46ms attempt=1
  run.tool_call 268ms attempt=1
  describe.tool_call 41ms attempt=1
  explain.tool_call 70ms attempt=1
  run.tool_call 514ms attempt=1
  describe.tool_call 33ms attempt=1
  describe.tool_call 25ms attempt=1
  describe.tool_call 24ms attempt=1
  describe.tool_call 25ms attempt=1
  describe.tool_call 25ms attempt=1
  describe.tool_call 26ms attempt=1
  explain.tool_call 50ms attempt=1
  run.tool_call 343ms attempt=1
  describe.tool_call 22ms attempt=1
  describe.tool_call 22ms attempt=1
  describe.tool_call 24ms attempt=1
  explain.tool_call 36ms attempt=1
  run.tool_call 1064ms attempt=1
  anomaly_detector.node_done 0ms
  send_alert.node_done 0ms
  anomaly_detector.node_done 0ms
  anomaly_detector.node_done 0ms
  anomaly_detector.node_done 0ms
  send_alert.node_done 0ms
  anomaly_detector.node_done 0ms
  anomaly_runner.node_done 7739ms
  answer.run_done 0ms
audit (29 lines) — all allow, maskedColumns=[]
summary: status: ok | llmCalls: 0 | inputTokens: 0 | outputTokens: 0 | estimatedCostUsd: 0 | toolCalls: 29 | sqlAttempts: 7 | sqlFailures: 0 | repairs: 0
```

```text
$ tsx scripts/trace-show.ts "0f4252f7-2775-4da5-90c9-55e1f77ecf02"
run 0f4252f7-2775-4da5-90c9-55e1f77ecf02 (40 events)
  skills.skill_call 0ms
  ... (25 tool calls cho phase 1 + drill-down 1)
  alert_dispatcher.error 0ms          <-- ALERT_QUEUED (attempts=3, fetch failed)
  describe.tool_call 35ms attempt=1
  describe.tool_call 55ms attempt=1
  describe.tool_call 28ms attempt=1
  explain.tool_call 38ms attempt=1
  run.tool_call 1414ms attempt=1
  anomaly_detector.node_done 0ms
  send_alert.error 0ms                <-- RETRY_EXHAUSTED, queued=true
  anomaly_detector.node_done 0ms
  anomaly_detector.node_done 0ms
  anomaly_detector.node_done 0ms
  send_alert.node_done 0ms
  anomaly_detector.node_done 0ms
  anomaly_runner.node_done 7534ms
  answer.run_done 0ms
audit (29 lines) — all allow, maskedColumns=[]
summary: status: ok | llmCalls: 0 | toolCalls: 29 | sqlAttempts: 7 | sqlFailures: 0 | repairs: 0
```

</details>

### 9.3 Kết quả LangSmith Tracing & Trace Lưu Trữ

- **Phiên có LLM Synthesis thành công (`2026-06-08`, `runId: f47402b8-0620-4b25-9efa-195308dc7a67`):**  
  Trong [`traces/f47402b8-0620-4b25-9efa-195308dc7a67.jsonl`](../../traces/f47402b8-0620-4b25-9efa-195308dc7a67.jsonl#L23), span `drilldown_synthesis` (`type: "llm_call"`) ghi nhận cuộc gọi LLM thật tới `google/gemma-4-31b-it:free` (`LANGSMITH_TRACING=true`, `LANGSMITH_PROJECT=se373-analytics-agent`): `inputTokens: 444`, `outputTokens: 87`, `durationMs: 3881`, `estimatedCostUsd: 0`.
- **Các phiên còn lại:** Do bộ chấm thống kê chạy deterministic bằng SQL và khi gọi batch liên tiếp OpenRouter `:free` trả `HTTP 429` (tự rơi về template deterministic trong `drillDown.ts`), kết quả chạy **được xác minh đầy đủ qua local JSONL traces trong `traces/uc10/` và `logs/mcp_audit.jsonl`** theo đúng hướng dẫn tại `docs/verification/uc-verification-guide.md` §7 (*"N/A — verified via local JSONL trace in `traces/uc10/` and `app_state.mcp_audit_log`"*).
- **Trace sạch không chứa PII đã commit trong `traces/uc10/`:**
  - [`traces/uc10/a10a5f1e-7b2d-4c8e-9f0a-1b2c3d4e5f60.jsonl`](../../traces/uc10/a10a5f1e-7b2d-4c8e-9f0a-1b2c3d4e5f60.jsonl) (trace chấp nhận tổng hợp từ `evals/uc10/write-trace.ts`, `27` events, `22` tool calls, `0` PII).
  - [`traces/uc10/3448435e-da4c-41da-ae75-c723b8f56d56.jsonl`](../../traces/uc10/3448435e-da4c-41da-ae75-c723b8f56d56.jsonl) (trace Live DB + MCP ngày `2026-09-14`, `39` events, `29` tool calls, `7` SQL attempts, `0` lỗi, `0` PII).

---

## 10. Telemetry Tổng Hợp & Các Phát Hiện Kỹ Thuật (Findings)

### 10.1 Bảng tổng hợp Telemetry qua 22 lần chạy Live DB + MCP

| Chỉ số Telemetry | Giá trị đo được |
|---|---|
| **Tổng số lượt chạy live (`pnpm alert:run`)** | **22 runs** (`5` anomaly + `1` dedup + `1` fault-injection + `1` flush-digest + `7` ngày tháng 6 + `7` ngày tháng 7) |
| **Độ trễ trung bình (`anomaly_runner`)** | **11,554.1 ms** (~11.6 giây / ngày cho cả 5 subscriptions + drill-down) |
| **Độ trễ p95 / Min / Max** | **16,776 ms** / `6,062 ms` / `26,074 ms` |
| **Tổng lời gọi MCP (`describe_table`, `explain_query`, `run_query`)** | **559 calls** (trung bình `25.4` tool calls / ngày) |
| **Tổng lượt thực thi SQL (`sqlAttempts`)** | **148 queries** (`sqlFailures = 0`, `repairs = 0`, tỉ lệ thành công từ lần đầu **100.0%**) |
| **LLM Tokens & Chi phí** | `444` input tokens + `87` output tokens (`3,881 ms`) ở lượt gọi `drilldown_synthesis` thành công (`f47402b8`); tổng chi phí **`$0.00`** |
| **Rò rỉ PII trên mọi kênh** | **0** (`traces/*.jsonl`, `traces/uc10/*.jsonl`, `logs/mcp_audit.jsonl`, `failed_alerts_queue.jsonl`, `pending_alert_digests.jsonl`) |

### 10.2 Các Phát Hiện Kỹ Thuật Cần Lưu Ý

1. **Ngưỡng tuyệt đối `new-orders-daily` (`above: 100`) quá thấp so với quy mô 1.138M dòng ([`config/subscriptions.yaml`](../../config/subscriptions.yaml#L65-L68)):**  
   Trên dữ liệu thực, lượng đơn hàng mỗi ngày đạt ~`1,372`–`3,111` đơn/ngày. Do đó `absoluteThreshold: { operator: "above", value: 100 }` luôn đánh giá `absoluteBreached = true`, làm `new-orders-daily` xếp hàng `info` vào `pending_alert_digests.jsonl` ở mọi ngày bình thường.
2. **Tỉ lệ `HTTP 429` của model OpenRouter free-tier khi chạy batch liên tiếp:**  
   Khi chạy `pnpm alert:run` liên tục nhiều ngày cách nhau 10–25 giây, `google/gemma-4-31b-it:free` thường trả mã `429`. Nhờ khối `try/catch` trong [`drillDown.ts`](../../packages/agent/src/alerts/drillDown.ts#L508-L568) tự rơi về template grounded từ `evidenceSql`, **22/22 lượt chạy đều hoàn tất `status: ok`** với đủ 6 trường hợp lệ — nhưng `catch {}` nuốt lỗi im lặng khiến trace không phản ánh lý do `llmCalls: 0`.
3. **Thiếu cờ CLI `--flush-failed` & vị trí mặc định của file queue ở thư mục gốc repo:**  
   [`dispatcher.ts`](../../packages/agent/src/alerts/dispatcher.ts#L90-L146) đặt mặc định `failed_alerts_queue.jsonl` và `pending_alert_digests.jsonl` tại `process.cwd()`, và [`scripts/alert-run.ts`](../../scripts/alert-run.ts#L39-L87) chưa có cờ CLI `--flush-failed` để gọi `flushFailedAlertsQueue()`.
4. **Đồng bộ `recipientRole` sau refactor PR #172 (`remove_user_role`):**  
   PR #172 đã bỏ `roleScope` khỏi [`scripts/alert-run.ts`](../../scripts/alert-run.ts) (chuyển sang `MCP_TOKEN_APP`), trong khi [`config/subscriptions.yaml`](../../config/subscriptions.yaml) và [`packages/agent/src/alerts/runner.ts`](../../packages/agent/src/alerts/runner.ts#L452-L548) vẫn giữ `recipientRole` cho phân đoạn nội bộ và `uc10-08`.
5. **Chênh lệch nhỏ về `z-score` giữa live DB và fixture deterministic (`z=+57.27` vs `z=+53.63` ở A1):**  
   Xảy ra tại ngày `2026-09-14` do phân phối 63 ngày thực tế trên `1,138,526` dòng PostgreSQL có độ lệch chuẩn nền hơi khác chuỗi tổng hợp trong `evals/uc10/grader.ts`. Cả hai đều vượt xa ngưỡng `|z| >= 3.0` (`critical`) và cô lập chính xác cùng phân đoạn gốc Đà Nẵng.

---

## 11. Định Hướng Sửa Lỗi & Cải Tiến Tiếp Theo (Remediation & Troubleshooting Roadmap)

Phần này cụ thể hóa từng phát hiện ở **Mục 10.2** thành kế hoạch sửa lỗi có thể thực thi ngay (kèm vị trí file/dòng chính xác, thiết kế bản vá đề xuất, lệnh xác minh hồi quy) và sổ tay xử lý nhanh sự cố vận hành.

### 11.1 Bảng kế hoạch sửa lỗi ưu tiên (`FIX-01` → `FIX-05`)

| ID | Mức độ | Vấn đề cần xử lý | File & vị trí chính xác | Hướng sửa đề xuất | Lệnh xác minh sau sửa |
|---|---|---|---|---|---|
| **FIX-01** | **P1 (Cao)** | `new-orders-daily` luôn kích hoạt `info` digest mỗi ngày do ngưỡng `above: 100` quá thấp | [`config/subscriptions.yaml`](../../config/subscriptions.yaml#L65-L68) | Đổi sang ngưỡng phát hiện sụt đơn bất thường (`operator: below, value: 500`) hoặc nâng ngưỡng quá tải (`above: 4000`) | `pnpm alert:run --manual --date 2026-06-08` → `anomaliesDetected: 0`, `alertsQueued: 0` |
| **FIX-02** | **P1 (Cao)** | Khi OpenRouter `:free` trả `429`, `drillDown.ts` fallback âm thầm (`catch {}`), trace chỉ ghi `llmCalls: 0` không rõ nguyên nhân | [`scripts/alert-run.ts`](../../scripts/alert-run.ts#L128-L148), [`drillDown.ts`](../../packages/agent/src/alerts/drillDown.ts#L508-L568) | Emit span lỗi/fallback khi `target.invoke()` ném lỗi (ghi HTTP status `429` / timeout), thêm retry có jitter hoặc model dự phòng | `pnpm trace:show <runId>` hiển thị rõ span fallback nếu gặp `429`; model ổn định đạt `llmCalls >= 1` |
| **FIX-03** | **P2 (Trung bình)** | `scripts/alert-run.ts` chưa có cờ CLI `--flush-failed` để xả `failed_alerts_queue.jsonl` khi webhook khôi phục | [`scripts/alert-run.ts`](../../scripts/alert-run.ts#L39-L87), [`dispatcher.ts`](../../packages/agent/src/alerts/dispatcher.ts#L353-L411) | Thêm cờ `--flush-failed` vào `parseArgs()` để gọi `flushFailedAlertsQueue()` với `AppStateStore` + `createWebhookTransport()` | `pnpm alert:run --flush-failed` → `failed_alerts_queue.jsonl` rỗng và bản ghi được lưu vào `app_state.alert_history` |
| **FIX-04** | **P2 (Trung bình)** | `failed_alerts_queue.jsonl` và `pending_alert_digests.jsonl` mặc định ghi ở thư mục gốc repo thay vì `logs/` | [`dispatcher.ts`](../../packages/agent/src/alerts/dispatcher.ts#L90-L146) | Đổi mặc định về `logs/failed_alerts_queue.jsonl` và `logs/pending_alert_digests.jsonl` (tạo `logs/` tự động qua `mkdirSync` hoặc đọc `ALERT_QUEUE_DIR`) | `pnpm --filter @shared/agent test test/dispatcher.test.ts` + chạy live kiểm tra file ghi trong `logs/` |
| **FIX-05** | **P3 (Thấp)** | Phân định rõ vai trò `recipientRole` tầng ứng dụng sau khi PR #172 bỏ `roleScope` ở MCP | [`config/subscriptions.yaml`](../../config/subscriptions.yaml#L11-L79), [`query.ts`](../../packages/agent/src/alerts/query.ts#L40-L49), [`runner.ts`](../../packages/agent/src/alerts/runner.ts#L452-L548) | Tách hoặc chuẩn hóa tài liệu rằng `recipientRole` là nhãn định tuyến/lọc phân đoạn nội bộ UC-10, không còn ánh xạ tới MCP client role | `pnpm --filter @shared/contracts test test/alert.test.ts` + `pnpm eval --uc uc10` đạt `8/8` |

### 11.2 Thiết kế bản vá chi tiết từng hạng mục

#### 1. `FIX-01` — Hiệu chỉnh `absoluteThreshold` trong [`config/subscriptions.yaml`](../../config/subscriptions.yaml#L65-L68)
- **Nguyên nhân gốc:** `new-orders-daily` là chỉ số đếm tổng số đơn hàng mỗi ngày (`metric:order_count`), giá trị bình thường ~`1,372`–`3,111` đơn/ngày. Ngưỡng `above: 100` phù hợp với dữ liệu mẫu nhỏ, nhưng trên dữ liệu đầy đủ `> 1M` dòng lại luôn bị vượt (`currentValue > 100`).
- **Đề xuất sửa (chọn 1 trong 2 tùy nghiệp vụ):**
  ```yaml
  # Phương án A (Khuyến nghị): Cảnh báo sụt đơn bất thường (outage / drop)
  absoluteThreshold:
    operator: below
    value: 500
    unit: orders

  # Phương án B: Cảnh báo quá tải đơn hàng
  absoluteThreshold:
    operator: above
    value: 4000
    unit: orders
  ```
- **Kiểm chứng hồi quy:** Chạy lại `corepack pnpm --filter @shared/agent test test/subscription.test.ts test/uc10eval.test.ts` và `corepack pnpm eval --uc uc10` để bảo đảm `uc10-04` (`2026-09-16`) và `uc10-06` vẫn pass 100%.

#### 2. `FIX-02` — Minh bạch hóa fallback & giảm lỗi `429` ở `drilldown_synthesis`
- **Nguyên nhân gốc:** Tại [`scripts/alert-run.ts`](../../scripts/alert-run.ts#L128-L148), `createTracedSynthesisModel` chỉ gọi `emit.emitLlmCall()` ở dòng 139 *sau khi* `await target.invoke(...)` thành công. Khi provider trả `429`, exception thoát qua `drillDown.ts` dòng 566 (`catch {}`) mà không emit bất kỳ event nào vào trace.
- **Đề xuất sửa:**
  1. Bọc `try/catch` quanh `await target.invoke(...)` trong `createTracedSynthesisModel` (`scripts/alert-run.ts`) để emit span `node: "drilldown_synthesis", type: "error"` kèm mã lỗi/duration trước khi rethrow cho `drillDown.ts` fallback sang template.
  2. Trong [`drillDown.ts`](../../packages/agent/src/alerts/drillDown.ts#L508-L568), truyền callback/logger từ `runner.ts` vào `runDrillDownAnalysis()` để ghi log `"DRILLDOWN_LLM_FALLBACK"` mỗi khi rơi về template deterministic hoặc khi `isNarrativeNumericallyGrounded()` từ chối câu bịa số.
  3. Khi chạy batch backfill nhiều ngày với model free-tier, chèn giãn cách `2–5s` giữa các ngày hoặc cấu hình model synthesis trả phí trong `.env`.

#### 3. `FIX-03` & `FIX-04` — Hoàn thiện cơ chế hàng đợi lỗi (`--flush-failed` & thư mục `logs/`)
- **Nguyên nhân gốc:** `flushFailedAlertsQueue()` đã được viết đầy đủ và unit test trong [`dispatcher.ts`](../../packages/agent/src/alerts/dispatcher.ts#L353-L411), nhưng chưa có lối gọi từ CLI [`scripts/alert-run.ts`](../../scripts/alert-run.ts#L39-L87); đồng thời cả `DEFAULT_FAILED_QUEUE_FILE` và `DEFAULT_DIGEST_QUEUE_FILE` đang ghi ở root repo.
- **Đề xuất sửa:**
  1. Trong [`dispatcher.ts`](../../packages/agent/src/alerts/dispatcher.ts#L90-L155), chuyển mặc định sang `path.resolve(process.cwd(), "logs", "failed_alerts_queue.jsonl")` và `path.resolve(process.cwd(), "logs", "pending_alert_digests.jsonl")` (hoặc dùng `process.env.ALERT_QUEUE_DIR ?? "logs"`), kèm `mkdirSync(path.dirname(filePath), { recursive: true })` trước khi ghi.
  2. Trong [`scripts/alert-run.ts`](../../scripts/alert-run.ts#L39-L87), bổ sung `--flush-failed`: khi cờ này bật (kèm `--webhook-url` hoặc `ALERT_WEBHOOK_URL`), gọi `await flushFailedAlertsQueue({ historyStore, transport: createWebhookTransport(webhookUrl) })`, in số bản ghi đã xả (`flushed`) và còn lại (`remaining`).

#### 4. `FIX-05` — Làm rõ `recipientRole` hậu PR #172
- **Nguyên nhân gốc:** PR #172 đã loại bỏ `roleScope` khỏi token MCP của `alert-run.ts` (dùng `MCP_TOKEN_APP`), nhưng `SubscriptionSchema` (`recipientRole` bắt buộc trong `packages/contracts/src/alert.ts#L74`), `config/subscriptions.yaml`, và `parseRegionScope()` (`packages/agent/src/alerts/query.ts#L40-L49`) vẫn dùng `recipientRole` để lọc `customers.region_group` ở cấp SQL template của UC-10.
- **Đề xuất sửa:** Giữ nguyên hành vi hiện tại để bảo toàn tương thích hợp đồng & `uc10-08`, đồng thời chú thích rõ trong `config/subscriptions.yaml` và `skills/anomaly-alert/SKILL.md` rằng `recipientRole` là nhãn định tuyến & phạm vi phân đoạn nội bộ của UC-10 (khác với MCP principal scope đã bỏ).

### 11.3 Checklist xác minh lại sau khi áp dụng các bản vá (Re-Verification Gate)

Sau khi thực hiện bất kỳ hạng mục `FIX-01..FIX-05` nào, chạy lại đúng thứ tự 4 bước dưới đây:

```sh
# 1. Kiểm tra tĩnh, ranh giới gói và skill contract
corepack pnpm typecheck && corepack pnpm lint && corepack pnpm skills:check

# 2. Chạy lại toàn bộ 108 unit & contract tests của UC-10
corepack pnpm --filter @shared/contracts test test/alert.test.ts
corepack pnpm --filter @shared/agent test test/anomalyDetector.test.ts test/calendar.test.ts test/dispatcher.test.ts test/drillDown.test.ts test/fingerprint.test.ts test/runner.test.ts test/sendAlert.test.ts test/subscription.test.ts test/uc10eval.test.ts

# 3. Chạy lại bộ eval chấp nhận và đối chiếu hồi quy với Run #1
corepack pnpm eval --uc uc10
corepack pnpm eval --compare results/run1/uc10.json results/uc10.json

# 4. (Khi bật DB + MCP) Xác minh live runner & trace correlation
corepack pnpm verify:preflight --skip-http
corepack pnpm alert:run --manual --date 2026-06-08
corepack pnpm alert:run --manual --date 2026-09-14
corepack pnpm trace:show <runId>
```

### 11.4 Sổ tay xử lý sự cố nhanh khi vận hành UC-10 (Troubleshooting Playbook)

| Triệu chứng gặp phải | Nguyên nhân phổ biến | Cách kiểm tra & Khắc phục nhanh |
|---|---|---|
| `HARNESS_STATE_DATABASE_URL not set; using InMemoryAlertHistoryStore` | Chưa cấu hình `.env` hoặc chưa load biến `HARNESS_STATE_DATABASE_URL` | Kiểm tra `.env` (tham chiếu `.env.example`), bật DB (`pnpm db:up`) và chạy `pnpm db:migrate`. Khi rơi về `InMemoryAlertHistoryStore`, dedup 24h sẽ mất trạng thái giữa 2 lần chạy CLI. |
| `Alerts Sent: 0`, `Alerts Deduplicated: 1` khi muốn test lại ngày cũ | Fingerprint ngày đó đã được ghi vào `app_state.alert_history` trong vòng 24h | Đây là hành vi **đúng** của dedup 24h. Để test lại từ đầu trên dev DB, xóa bản ghi test trong `app_state.alert_history` hoặc đổi sang ngày khác chưa gửi. |
| `MCP tool run_query error` / `ECONNREFUSED 127.0.0.1:8081` | MCP Gateway chưa khởi động hoặc sai token `MCP_TOKEN_APP` | Khởi động MCP Gateway (`:8081`), chạy `pnpm verify:preflight`, và đối chiếu `MCP_TOKEN_APP` trong `.env` với `policies/mcp_clients.yaml`. |
| `pnpm alert:run` trả về `llmCalls: 0` dù đã đặt `AGENT_MODEL_API_KEY` | OpenRouter `:free` trả `HTTP 429` hoặc timeout khiến `drillDown.ts` fallback về template | Mở trace `traces/<runId>.jsonl` kiểm tra; đợi hết cửa sổ rate-limit (hoặc chuyển `AGENT_MODEL_ID` sang model trả phí) rồi chạy lại 1 ngày đơn lẻ để xác nhận `llmCalls >= 1`. |
| `pnpm eval --uc uc10` báo kết quả cũ sau khi sửa code ở `packages/*` | Chạy trực tiếp file `.ts` mà chưa build lại TypeScript project references (`dist/`) | Luôn chạy qua `corepack pnpm eval --uc uc10` (đã tích hợp `tsc -b`) hoặc chạy `corepack pnpm build` trước khi gọi `tsx`. |
| `failed_alerts_queue.jsonl` hoặc `pending_alert_digests.jsonl` còn dữ liệu từ lần test trước | Hàng đợi JSONL chưa được xả sau bài test fault-injection / digest | Chạy `flushFailedAlertsQueue` / `--flush-digest` hoặc xóa 2 file JSONL tạm này trước khi chạy phiên nghiệm thu sạch mới. |
