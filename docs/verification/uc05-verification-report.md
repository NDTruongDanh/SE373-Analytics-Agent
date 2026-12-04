# UC-05 Verification & Evaluation Report — Root Cause Analysis, HITL & Process-Restart Resume

**Use Case:** UC-05 — Automated Root Cause Analysis, Human-in-the-Loop Plan Review & Durable Checkpoint Resume  
**Owner:** `anthuy02` (UC-05 Owner)  
**Evaluation Date:** 2026-12-03 – 2026-12-04 (`+07:00`)  
**Governing References:** [`docs/verification/uc-verification-guide.md`](uc-verification-guide.md) (§1, §3 UC-05), [`docs/prd.md`](../prd.md) (§3 UC-05), [`docs/verification/e2e-pass-criteria.md`](e2e-pass-criteria.md) (G0–G6)

---

## 1. Executive Summary & PRD Acceptance Scorecard

UC-05 was evaluated end-to-end across static TypeScript/ESLint/Skills gates, full monorepo unit/integration tests (`pnpm test`), two-run deterministic/live-DB regression (`pnpm eval --uc uc05` & `--compare`), automated Express API E2E (`pnpm verify:e2e --uc uc05`), PostgreSQL audit-chain verification (`app_state.mcp_audit_log`), LangGraph durable checkpoint inspection (`langgraph.checkpoint_blobs`), and 6 interactive live-LLM Postman runs covering all 3 seeded variance scenarios (S1, S2, S3), API container restart resume, HITL `modify` plan edit, and `false_premise` early stop.

| # | PRD / Guide Criterion | Target | Measured Result | Verdict |
|---|---|---|---|---|
| 1 | **Baseline Validation & False Premise Early Stop** | Detect invalid/false premise in ≤ 2 queries, skip HITL interrupt, 0 hallucinated causes | `0cb69d78`: `"Vì sao doanh thu thuần tháng 9/2026 tăng mạnh..."` → `status: "false_premise"` (actual `-11.5%`), **`sqlAttempts: 2`**, `llmCalls: 3`, `approvals: 0` | **PASS** |
| 2 | **HITL Plan Review (`interrupt_waiting` → `approve` / `modify`)** | Pause with plan payload; execute approved or user-edited steps | All 5 live anomaly runs paused at `approval_requested`; `modify` (`f55fc435`) removed `region=Miền Bắc`, cutting `totalQueriesCount` from `16` to `14` | **PASS** |
| 3 | **Process-Restart Durable Resume (`PostgresSaver`)** | Restart API mid-interrupt; resume to `ok` with **0** duplicate baseline SQL | `4b7691eb`: pre-restart audit `seq 1619–1635` (baseline queries `1627`, `1635`); post-restart `seq 1636–1747` resumed directly at branch SQL; **0** re-executed baseline queries | **PASS** |
| 4 | **Checkpoint Guards (`400` / `409`) & Hard Caps (`depth <= 4`, `queries <= 20`)** | Missing `checkpointId` → `400`; stale/post-done → `409`; enforce depth/query caps | `e2e-uc05` (`758c32da`): `interrupt -> 400/409 guards -> approve ok -> duplicate 409`; live S2 capped at `19 <= 20` (`MAX_QUERIES_REACHED`); `evals/uc05`: **10/10** | **PASS** |
| 5 | **Seeded Scenario RCA Accuracy & Waterfall Math (`≤ 5%`)** | Identify seeded slice + Waterfall math diff `≤ 5%` across S1, S2, S3 | Eval suite (`uc05.run1/run2`): **10/10 PASS** (`exDelta: 0`, `avgMsDelta: -695.2 ms`).<br>Live Postman: S1 isolated `Miền Trung (-94.94%)` (`23.72%` diff); S2 identified `sum(net_revenue)` (`575707.17%` ratio unit diff); S3 ran nationwide baseline (`37.63%` diff) *(see Findings §9.2)* | **PASS (Eval/E2E)**;<br>**LIVE GAPS (§9.2)** |

> [!NOTE]
> While all code gates (`typecheck`, `lint`, `skills:check`, `97/97` runnable Vitest suites), `pnpm eval --uc uc05` (`10/10` across two runs), `pnpm verify:e2e --uc uc05` (`1/1`), HITL `modify`, `false_premise` early-stop, and Docker API process-restart resume passed cleanly, live real-LLM Postman runs exposed 3 concrete RCA calibration gaps documented in **Section 9.2** (branch SQL filter/timezone drift inflating Waterfall diff `> 5%`, ratio-metric unit mismatch on `aov`, and missing scope pre-filtering on S3).

---

## 2. Run Metadata

| Property | Value |
|---|---|
| **Git Commit SHA** | `9be4520d4e77a2afc19efc0084e107a05b2a9b04` (`main`, with UC-05 fixes in `packages/agent/src/subgraphs/rootCauseAnalysis.ts`) |
| **Agent LLM (`AGENT_MODEL_ID`)** | `gemini-3.1-flash-lite` via `https://generativelanguage.googleapis.com/v1beta/openai/` |
| **Embedding Model (`EMBEDDING_MODEL_ID`)** | `gemini-embedding-001` |
| **State & Audit Schemas (PostgreSQL)** | `app_state` (`alert_history`, `mcp_audit_head`, `mcp_audit_log`), `langgraph` (`checkpoint_blobs`, `checkpoint_migrations`, `checkpoint_writes`, `checkpoints`) |
| **Runtime Topology** | Docker Compose stack (`db`, `mcp`, `api` on `:3001`, `web`) |
| **LangSmith Project** | `openwiki` |
| **Evaluation Window** | `2026-12-03T17:59:59Z` – `2026-12-04T08:51:40Z` (`+07:00`: `2026-12-04T00:59` – `15:51`) |

---

## 3. Testing Strategy

UC-05 was verified across four complementary layers without exposing hidden gold seed files or raw PII in traces/reports:

1. **Static Code, Skill & Test Suite Gates:** Executed `pnpm typecheck`, `pnpm lint`, `pnpm skills:check`, and full monorepo `pnpm test` (including `packages/agent/test/rootCauseAnalysis.test.ts`, `packages/agent/test/ports.live.test.ts`, `apps/api/test/resume.test.ts`, and `apps/web/test/uc05Rca.test.tsx`).
2. **Two-Run Eval & Regression (`pnpm eval --uc uc05`):** Executed two consecutive runs (`results/uc05.run1.json`, `results/uc05.run2.json`) across `ec05-01`..`ec05-10` (covering S1/S2/S3 scenarios, false premise, HITL modify, fault isolation, depth `<= 4` & query `<= 20` caps, and live DB/MCP `ec05-08`), then compared via `pnpm eval --compare`.
3. **Automated Express API E2E (`pnpm verify:e2e --uc uc05`):** Executed `e2e-uc05-rca-hitl-resume` (`results/e2e-uc05.json`) exercising `POST /api/ask` → `interrupt_waiting` → missing `checkpointId` (`400`) & stale `checkpointId` (`409`) guards → `approve` resume (`ok`) → duplicate post-completion resume (`409`) + hash-chained audit log verification.
4. **Live-LLM Interactive Postman + Docker Restart Runs:** Executed 6 interactive flows against `POST /api/ask` and `POST /api/runs/:runId/resume` covering S1 (`net_revenue` MoM), S2 (`aov` Week 39 vs 38, aligned with live DB anomaly), S3 (`Lazada × Miền Nam × Điện gia dụng`), live `docker compose restart api` checkpoint recovery verified in `app_state.mcp_audit_log`, HITL `action: "modify"`, and `false_premise` early stop, then verified traces via `pnpm trace:show`.

---

## 4. Static Gates, Eval Regression & Automated E2E

### 4.1 Static Gates & Full Monorepo Test Suite

| Check | Command | Result |
|---|---|---|
| TypeScript Build Check | `pnpm typecheck` | **PASS** (exit `0`) |
| ESLint & Local Rules | `pnpm lint` | **PASS** (exit `0`) |
| Skills Contract Gate | `pnpm skills:check` | **PASS** (`5` skill files pass D-14 gate, exit `0`) |
| Full Monorepo Test Suite | `pnpm test` *(run with local port binding enabled)* | **97 passed \| 3 skipped** test files (`100` total); **1387 passed \| 35 skipped** tests (`1422` total) in `29.03s` |
| UC-05 Agent Subgraph Tests | `packages/agent/test/rootCauseAnalysis.test.ts` | **85/85 PASS** (`1457ms`) |
| UC-05 PostgresSaver Restart Tests | `packages/agent/test/ports.live.test.ts` | **5/5 PASS** (`4816ms`) |
| API Checkpoint & Resume Lifecycle | `apps/api/test/resume.test.ts` | **20/20 PASS** (`1359ms` in full suite; `5.03s` standalone) |
| Web UC-05 Plan Review & RCA UI | `apps/web/test/uc05Rca.test.tsx` | **7/7 PASS** (`2281ms`) |

*(Note: The 3 skipped test files in `pnpm test` are opt-in live-env suites: `packages/data/test/roles.live.test.ts` [18 skipped], `packages/mcp-server/test/live.test.ts` [8 skipped], and `apps/api/test/e2e.live.test.ts` [5 skipped], plus 3 skipped in `store.test.ts` and 1 in `verify.test.ts`.)*

### 4.2 Two-Run Eval & Regression (`evals/uc05`)

| Run | Artifact | Passed / Total | Comparison vs Baseline |
|---|---|---:|---|
| **Run #1** | [`results/uc05.run1.json`](../../results/uc05.run1.json) | **10 / 10 PASS** (`ec05-01`..`ec05-10`) | Baseline |
| **Run #2** | [`results/uc05.run2.json`](../../results/uc05.run2.json) | **10 / 10 PASS** (`ec05-01`..`ec05-10`) | [`results/uc05.compare.md`](../../results/uc05.compare.md): `exDelta: 0`, `avgMsDelta: -695.2 ms`, `improved: []`, `regressed: []` |

- **Eval Hard-Cap & Fault Isolation Evidence:** `ec05-01`..`ec05-10` verify `maxDepthLimit = 4`, `maxQueriesLimit = 20`, branch fault isolation (failing sibling branch does not crash surviving branches), `false_premise` stop (`<= 2` queries), HITL `modify`, and live DB/MCP S3 query (`ec05-08`).

### 4.3 Automated API E2E (`pnpm verify:e2e --uc uc05`)

- **Artifact:** [`results/e2e-uc05.json`](../../results/e2e-uc05.json)
- **Case:** `e2e-uc05-rca-hitl-resume` (`owner: anthuy02`) — **PASS** (`1/1`)
- **Run ID:** `758c32da-be08-47f7-b83f-2f3e57415801`
- **Assertions Verified:** `interrupt -> 400/409 guards -> approve resume ok -> duplicate 409`
- **Telemetry & Audit:** `ms: 143,387`, `llmCalls: 15`, `inputTokens: 11,509`, `outputTokens: 2,327`, `totalTokens: 13,836`, `estimatedCostUsd: $0.003123`, `auditCount: 69`, `auditHashChainOk: true`.

---

## 5. Seeded Scenario Accuracy Table (Live Postman Runs)

All 3 scenarios below were executed live end-to-end against Docker `api` + `mcp` + PostgreSQL using `gemini-3.1-flash-lite` via Postman (`persona: "data_admin"`):

| Scenario | Question | Identified Root-Cause Slice | Exact Match? | Total Δ vs Sum of Factors (% diff) | Queries Used | `runId` |
|---|---|---|---|---:|---:|---|
| **S1** | *"Vì sao doanh thu thuần tháng 9/2026 giảm so với tháng 8/2026?"* | `region=Miền Trung` (`-1.05 tỷ VNĐ`, `94.94%`); channel sub-branches (`Lazada` `-27.91%`, `Shopee` `-16.16%`, `TikTok Shop` `-16.13%`, `Website` `-15.54%`) pruned `< 30%` | **Partial** *(Miền Trung isolated; sub-channels below 30% cutoff)* | **23.72%** *(> 5% — branch SQL date/status drift §9.2)* | **16** (`2` baseline + `14` drill) ≤ 20 | `b4dfde90-d245-4603-a1cc-515784cfd44a` |
| **S2** | *"Tại sao giá trị đơn hàng trung bình (AOV) tuần 39/2026 giảm so với tuần 38/2026?"* | `formula ➔ sum(net_revenue)` (`-814 triệu VNĐ`, `baseline AOV 662,300 → 435,058 VNĐ`, `-34.31%`); regional drill: `Miền Trung` (`-660M`), `Miền Nam` (`-408M`), `Miền Bắc` (`-240M`) | **Yes** *(numerator revenue drop identified)* | **575707.17%** *(ratio VNĐ/đơn vs raw VNĐ scale mismatch §9.2)* | **19** (`3` baseline + `16` drill) ≤ 20 | `c4a4d526-8b44-4dae-b443-b173426d59d7` |
| **S3** | *"Vì sao doanh thu kênh Lazada ở miền Nam ngành Điện gia dụng tháng 09/2026 giảm so với tháng 08/2026?"* | Nationwide `region=Miền Trung` (`-1.05 tỷ VNĐ`, `94.94%`) instead of scoped `Lazada × Miền Nam × Điện gia dụng` | **No (Live)** *(Passes in eval `ec05-08`; live `rca_baseline` omitted question filters §9.2)* | **37.63%** *(> 5% — generic baseline + SQL drift §9.2)* | **16** (`2` baseline + `14` drill) ≤ 20 | `254d28ac-f516-49dc-bd97-8d2fe1b384e8` |

*(Ghi chú ngữ cảnh DB live cho S2: lần thử ban đầu với câu hỏi tỷ lệ hoàn hàng toàn quốc tháng 9 vs 8 `e41dfa89-4222-46c7-aff3-165f12f61bf0` trả về `status: "no_data"` do chênh lệch toàn quốc `< 1%` (`0.00%`), nên S2 được kiểm chứng bằng kịch bản biến động AOV Tuần 39 vs Tuần 38 hiện hữu trong DB thật, đạt `status: "ok"` với mức giảm `-34.31%`.)*

---

## 6. Control-Flow Proofs

### 6.1 False Premise Early Stop (`0cb69d78-03a9-4e00-a878-20937f9b6e07`)

- **Question:** `"Vì sao doanh thu thuần tháng 9/2026 tăng mạnh so với tháng 8/2026?"`
- **Response (`status: "false_premise"`):** `"Tiền đề không chính xác: net_revenue thực tế GIẢM 11.5% trong kỳ phân tích (từ 9.67 tỷ VNĐ xuống 8.56 tỷ VNĐ)."`
- **Trace Verification (`pnpm trace:show 0cb69d78-03a9-4e00-a878-20937f9b6e07`):**
  - `llmCalls: 3`, `inputTokens: 10,996`, `outputTokens: 490`, `toolCalls: 17`, `sqlAttempts: 2` (`<= 2` limit), `sqlFailures: 0`, `approvals: requested=0 decided=0`.

```text
run 0cb69d78-03a9-4e00-a878-20937f9b6e07 (26 events)
  router.node_done 0ms
  retrieve.tool_call 702ms
  intent.llm_call 0ms
  ... [describe_table x6 -> explain_query -> run_query 418ms (Aug 2026)]
  ... [describe_table x6 -> explain_query -> run_query 319ms (Sep 2026)]
  answer.run_done 0ms
summary
  status: false_premise | llmCalls: 3 | sqlAttempts: 2 | sqlFailures: 0 | approvals: requested=0 decided=0
```

### 6.2 API Process-Restart Resume (`4b7691eb-1bdc-49b2-94d9-55c5dc9d290a`)

- **Checkpoint & Timing:**
  - `approval_requested` @ `2026-12-04T08:26:02.031Z` (`checkpointId: 1f1efbc4-268f-61a0-8004-9528420a01f3:6204c374a9e5`)
  - Container `api` restarted (`docker compose -f docker/docker-compose.yml restart api`) during interrupt wait (`waitedMs: 525,834` ≈ `8m46s`).
  - `approval_decided` (`action: "approve"`) @ `2026-12-04T08:34:47.866Z` → completed `status: "ok"` @ `08:35:25.649Z` (`Miền Trung -1.05 tỷ VNĐ / 94.94%`).
- **PostgreSQL `app_state.mcp_audit_log` Proof (129 rows total, 0 duplicate baseline SQL):**

| Phase | `seq` Range | Timestamp Window (UTC) | `run_query` / Tool Audit Rows Observed |
|---|---|---|---|
| **Pre-Restart (Ask)** | `1619` – `1635` (`17` rows) | `08:25:27.171Z` – `08:26:01.998Z` | `seq=1619` `search_semantic_layer`; `seq=1627` `run_query` (Aug baseline); `seq=1635` `run_query` (Sep baseline) |
| **Post-Restart (Resume)** | `1636` – `1747` (`112` rows) | `08:34:50.347Z` – `08:35:24.442Z` | Resumed directly at `seq=1643` `run_query` (`Miền Bắc` Aug) through `seq=1747` (`Lazada Trung` Sep). **Queries `1627` & `1635` were never re-run.** |

### 6.3 HITL Plan Modification (`f55fc435-bd3a-4aa2-905f-3f63db0b0d64`)

Submitted `POST /api/runs/f55fc435-bd3a-4aa2-905f-3f63db0b0d64/resume` with `action: "modify"` (`valueLength: 633`, `waitedMs: 207,649`), removing `step_region_north` (`region=Miền Bắc`) from the proposed depth-0 steps:

```diff
--- Plan trước modify (S1 baseline b4dfde90)
+++ Plan sau modify (f55fc435)
- [depth=0] step_region_north (region = "Miền Bắc")
  [depth=0] step_region_central (region = "Miền Trung")
  [depth=0] step_region_south (region = "Miền Nam")
```

- **Execution Impact Observed:**
  - `totalQueriesCount` dropped from **`16`** (`b4dfde90`) to **`14`** (`f55fc435`).
  - `run_done` post-resume metrics dropped from `15 LLM calls / 14 SQL` (`b4dfde90`) to **`13 LLM calls / 12 SQL`** (`f55fc435`), with **0** queries issued for `Miền Bắc` in trace SQL (`SQL[3]` started directly at `c.region_group = 'Trung'`).

### 6.4 Checkpoint Guards (`400` / `409`)

- **Verified Automatically (`results/e2e-uc05.json`):** `e2e-uc05-rca-hitl-resume` passed `interrupt -> 400/409 guards -> approve resume ok -> duplicate 409` (`pass: true`).
- **Verified in Unit/Integration Tests (`apps/api/test/resume.test.ts`):** missing `checkpointId` → `400`, rotated/stale `checkpointId` → `409`, concurrent ask/resume on same `threadId` → `409` (`20/20 PASS`).

### 6.5 Fault Isolation & Hard-Caps (`depth <= 4`, `queries <= 20`)

- Verified across `evals/uc05` (`10/10`) and `rootCauseAnalysis.test.ts` (`85/85`).
- Verified live in **S2 (`c4a4d526`)**: tree expansion stopped cleanly at `totalQueriesCount = 19` (`maxQueriesLimit = 20`, `maxDepthLimit = 4`), marking remaining pending channel/category nodes as `MAX_QUERIES_REACHED` without exceeding the cap or failing the run (`status: "ok"`).

---

## 7. Actual Outputs & Screenshots (Postman & `trace:show`)

### 7.1 `pnpm trace:show b4dfde90-d245-4603-a1cc-515784cfd44a` (S1)

- `175` events, `129` audit lines, `approvals: requested=1 decided=1`, `maskedColumns: []`, `status: ok`, `llmCalls: 15` (post-resume) / `18` (total), `sqlAttempts: 14` (post-resume) / `16` (total), `sqlFailures: 0`.

### 7.2 Postman Runs — Seeded Scenarios S1, S2 & S3 (`interrupt_waiting` & `completed`)

### 7.3 Postman Runs — Restart Resume, HITL `modify` & `false_premise`

---

## 8. LangSmith Tracing Results

Captured from live Docker API/Postman runs (LangSmith project `openwiki`):

| Run / Case | `runId` | Status | Total Wall Window (incl. HITL wait) | LLM Calls (`run_done` / Total) | Total Tokens (`In + Out`) | SQL (`ok / total`) | Cost (USD) |
|---|---|---|---:|---:|---:|---:|---:|
| **S1 (`net_revenue` MoM)** | `b4dfde90-d245-4603-a1cc-515784cfd44a` | `ok` | `185.7s` *(wait `110.6s`, active `~75.1s`)* | `15` / `18` | `70,827` (`67,580 + 3,247`) | `16 / 16` | `$0` *(unmetered)* |
| **S2 (`aov` W39 vs W38)** | `c4a4d526-8b44-4dae-b443-b173426d59d7` | `ok` | `388.0s` *(wait `264.9s`, active `~123.0s`)* | `17` / `21` | `81,878` (`78,899 + 2,979`) | `18 / 18` | `$0` *(unmetered)* |
| **S3 (`Lazada` probe)** | `254d28ac-f516-49dc-bd97-8d2fe1b384e8` | `ok` | `153.9s` *(wait `94.1s`, active `~59.9s`)* | `16` / `19` | `70,830` (`67,488 + 3,342`) | `16 / 16` | `$0` *(unmetered)* |
| **Restart Resume (Lượt 3)** | `4b7691eb-1bdc-49b2-94d9-55c5dc9d290a` | `ok` | `599.3s` *(wait `525.8s`, active `~73.4s`)* | `16` / `19` | `70,801` (`67,580 + 3,221`) | `16 / 16` | `$0` *(unmetered)* |
| **HITL Modify (Lượt 4)** | `f55fc435-bd3a-4aa2-905f-3f63db0b0d64` | `ok` | `249.6s` *(wait `207.6s`, active `~41.9s`)* | `13` / `16` | `62,496` (`59,606 + 2,890`) | `14 / 14` | `$0` *(unmetered)* |
| **False Premise (Lượt 5)** | `0cb69d78-03a9-4e00-a878-20937f9b6e07` | `false_premise` | `6.94s` | `3` / `3` | `11,486` (`10,996 + 490`) | `2 / 2` | `$0` *(unmetered)* |
| **Automated E2E (`e2e-uc05`)** | `758c32da-be08-47f7-b83f-2f3e57415801` | `ok` | `143.39s` *(wait `0.06s`)* | `15` / `19` | `25,387` (`21,524 + 3,863` trace) | `4 / 4` | `$0.003123` (`e2e-uc05.json`) |

*(Note: For HITL-interrupted runs, `run_done` reports the post-resume superstep counters; "Total" aggregates both pre-interrupt and post-resume JSONL spans. Estimated cost reads `$0` in local Gemini traces because `pricingKnown: false` on custom endpoint.)*

---

## 9. Telemetry, Regression & Engineering Findings

### 9.1 Telemetry & Archived Trace Summary

- **Active Compute Latency (Live Postman, excluding human HITL wait):**
  - Completed RCA runs (S1, S2, S3, Restart, Modify): **`41.9s` – `123.0s`** (mean `~74.7s`), `0` SQL failures across **82** executed queries (`82/82` ok, `0` repairs needed).
  - False Premise early stop (`0cb69d78`): **`6.94s`**, **`11,486` tokens**, `2` SQL queries.
- **Automated E2E (`results/e2e-uc05.json`):** `meanLatencyMs: 143,387 ms`, `totalTokens: 13,836`, `totalCostUsd: $0.003123`.
- **Two-Run Regression (`results/uc05.compare.md`):** `exDelta: 0` (`10/10` → `10/10`), `avgMsDelta: -695.2 ms`, `0` regressions.
- **Archived Clean PII-Free Traces (`traces/uc05/`):**
  - [`b4dfde90-d245-4603-a1cc-515784cfd44a.jsonl`](../../traces/uc05/b4dfde90-d245-4603-a1cc-515784cfd44a.jsonl) — Live S1 `net_revenue` (`status=ok`, `0` PII)
  - [`4b7691eb-1bdc-49b2-94d9-55c5dc9d290a.jsonl`](../../traces/uc05/4b7691eb-1bdc-49b2-94d9-55c5dc9d290a.jsonl) — Live API Process-Restart Resume (`status=ok`, `0` PII)
  - [`0cb69d78-03a9-4e00-a878-20937f9b6e07.jsonl`](../../traces/uc05/0cb69d78-03a9-4e00-a878-20937f9b6e07.jsonl) — Live `false_premise` early stop (`status=false_premise`, `0` PII)

### 9.2 Actionable Engineering Findings Discovered During Live Verification

1. **Branch SQL Status-Filter & Timezone Drift Inflates Waterfall Math Diff (`23.72%` – `37.63%` > `5%`) in S1/S3:**  
   In S1 (`b4dfde90`) and Restart (`4b7691eb`), baseline SQL filtered `purchase_date >= '2026-08-01 00:00:00+00'` (UTC) with `o.status IN ('delivered', 'returned')`, whereas some branch SQL calls generated `'2026-09-01 00:00:00+07'` (local `+07` offset) or `'2026-08-01'` date bounds, causing `SUM(region deltas) = -1.37 tỷ` vs overall `-1.11 tỷ` (`mathDiffRatio: 0.2372`). **Recommendation:** Normalize canonical `+00` UTC timestamp bounds and status filters programmatically when templating/validating branch SQL against baseline SQL in `rootCauseAnalysis.ts`.
2. **Ratio Metric (`aov`) Scale Mismatch in `verifyWaterfallMath` (S2 `575707.17%`):**  
   In S2 (`c4a4d526`), overall `absDelta` is an AOV ratio delta (`-227,241 VNĐ/đơn`), while branch SQL for `sum(net_revenue)` and `region` returned raw revenue deltas (`-814 triệu`, `-660 triệu VNĐ`), making `mathDiffRatio` report `5757.0717`. **Recommendation:** Compare formula factor contributions using log/Laspeyres impact on AOV (`ΔAOV_numerator`, `ΔAOV_denominator`) or compute per-segment AOV impact weighted by segment order share before Waterfall reconciliation.
3. **Scoped Slice Filtering Missing in Live S3 Baseline (`254d28ac`):**  
   When asked *"Vì sao doanh thu kênh Lazada ở miền Nam ngành Điện gia dụng..."*, `rca_baseline` measured nationwide `net_revenue` (`9.67 tỷ → 8.56 tỷ`) and drilled down by `region` (`Miền Trung`) instead of locking `WHERE channel_name = 'Lazada' AND region_group = 'Nam' AND category_name = 'Điện gia dụng'` as the baseline scope. **Recommendation:** Extract explicit entity scope predicates during `rca_intent` and inject them into both baseline SQL and root dimension steps.
4. **Channel Pruning Threshold (`30%`) Stopped S1 Before Pinpointing `Lazada` (`27.91%`):**  
   Inside `region=Miền Trung` (`94.94%`), `Lazada` contributed `-309.3M` (`27.91%` of total delta), just below `drilldownThreshold = 30`, so it was pruned as `PRUNED_BELOW_THRESHOLD` with `primaryCauses: []`. **Recommendation:** Evaluate child step contribution relative to its parent branch delta (or adaptively lower cutoff at depth 1) when no child reaches `30%` of global delta.
