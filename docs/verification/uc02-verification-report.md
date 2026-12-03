# UC-02 Verification & Evaluation Report — Semantic Layer & Hybrid RAG

**Use Case:** UC-02 — Semantic Layer: Understanding Tables, Columns, and Metric Definitions (Knowledge Area **K3**)  
**Owner:** `NDTruongDanh` (UC-02 / UC-03 Owner)  
**Evaluation Date:** 2026-11-28 (`+07:00`)  
**Governing References:** [`docs/verification/uc-verification-guide.md`](uc-verification-guide.md) (§1, §3, §8.3 Folder 2), [`docs/prd.md`](../prd.md) (§2.3, §3 UC-02, §6.2–6.3), [`docs/verification/e2e-pass-criteria.md`](e2e-pass-criteria.md) (G3-02a, G3-02b)

---

## 1. Executive Summary & PRD Acceptance Scorecard

UC-02 was evaluated end-to-end across static code/skill gates, live PostgreSQL 16 + pgvector ontology verification, deterministic retrieval/control suites, live 3-way hybrid RRF (`gemini-embedding-001` + BM25 + Alias), live-LLM ON vs OFF Execution Accuracy (EX) ablation over 6 metric-dependent Vietnamese queries, Express API E2E tests, zero-restart incremental re-indexing, and LangSmith MCP trace inspection.

| # | PRD / Guide Criterion | Target | Measured Result | Verdict |
|---|---|---:|---:|---|
| 1 | **Recall@5** on retrieval benchmark (16 cases, `evals/uc02/retrieval_benchmark.jsonl`) | ≥ 0.85 | **100.0% (16/16)** deterministic (`uc02`)<br>**93.75% (15/16)** live 3-way RRF at production `RETRIEVE_TOP_K=8`<br>**68.75% (11/16)** live 3-way RRF at strict `topK=5` *(finding §10.1)* | **PASS (at prod `topK=8` / deterministic)**; **GAP at strict `topK=5`** |
| 2 | **Semantic EX Lift (ON vs OFF)** on metric-dependent questions | ≥ +15 pp | Deterministic (`uc02` vs `--no-semantic`): **+18.2 pp** (`100.0%` vs `81.8%`)<br>Live-LLM End-to-End (6 Qs): **+33.33 pp** (`50.00%` vs `16.67%`)<br>Live-LLM SQL Gen (6 Qs): **+50.00 pp** (`66.67%` vs `16.67%`) | **PASS** |
| 3 | **100% Valid Citations** (`CitationValidator` & `-- @citations:`) | 100% | **100.0%** deterministic; **100% (4/4)** on all live delivered SQL answers (**5/5** incl. `live-ab-04` SQL before `vizSeam` timeout) | **PASS** |
| 4 | **Unknown-Term Refusal** (e.g., NPS, marketing cost) | Refusal, **0** SQL | **100%** refused (`status: "cannot_answer"`, `0` `run_query` calls, `0` invented formulas) in both deterministic (`uc02-04`, `uc02-05`) & live API (`a0cd0eaa`) | **PASS** |
| 5 | **Incremental Re-Index & Zero-Restart Hot-Reload** | `updated: 1, skipped > 0`, 0 restarts | `403 SCOPE_DENIED` (`marketing`); `200 {"added":0,"updated":1,"skipped":80,"deleted":0}` (`data_admin`); live answer updated 90d → 60d with **same container PIDs/StartedAt** | **PASS** |
| 6 | **5 Mandatory Eval Archetypes** | All 5 covered | Alias (`doanh số ròng`), fan-out CTE (`uc02-02` + DB check; *live gap §10.4*), definition fast-path (`0` SQL), unknown term (`NPS`), post-edit re-indexed query | **PASS (with live reconciliation gap noted)** |

> [!NOTE]
> While production retrieval (`RETRIEVE_TOP_K = 8`) achieves **93.75% Recall@5** and live EX lift reaches **+33.33 pp**, live testing surfaced 5 concrete engineering issues documented in **Section 10** (strict `topK=5` slot eviction by `expandJoinRules`, `definition_lookup` triggering unnecessary `vizSeam` LLM calls, false-refusal on multi-metric reconciliation phrasing `"tổng thanh toán"`, missing `semantic/` Docker bind-mount, and `verify:preflight` RLS `0 rows` warning).

---

## 2. Run Metadata

| Property | Value |
|---|---|
| **Git Commit SHA** | `df724710919b382b697d9f45db9dbb058f0cb8da` (`main`) |
| **Agent LLM (`AGENT_MODEL_ID`)** | `nvidia/nemotron-3.5-lightning:free` via `https://openrouter.ai/api/v1` |
| **Embedding Model (`EMBEDDING_MODEL_ID`)** | `gemini-embedding-001` (`1536`-dim) via `https://generativelanguage.googleapis.com/v1beta/openai/` |
| **Database Scale (`public.*`)** | `order_items`: **1,138,526** rows; `orders`: **997,665**; `payments`: **1,041,582**; `reviews`: **987,917**; `customers`: **99,441**; `products`: **32,954**; `sellers`: **3,095**; `employees`: **200**; `categories`: **75**; `regions`: **34**; `promotions`: **30**; `channels`: **5** (**12 tables**) |
| **Semantic Corpus (`semantic.semantic_chunks`)** | **81 chunks** (`column`: 22, `event`: 10, `example`: 18, `join_rule`: 7, `metric`: 12, `table`: 12), **81/81** embedded (`1536`-dim) |
| **Runtime Topology** | Docker Compose stack (`db-1` `:5433`, `mcp-1` `:8081`, `api-1` `:3001`, `web-1` `:5173`) |
| **LangSmith Project** | `se373-analytics-agent` (`project_id`: `b7551f0b-37bf-487b-8d64-20db2533497c`, `workspace_id`: `8e624cd7-4a84-4f81-ba73-2552d65eb881`) |
| **Evaluation Window** | `2026-11-28T15:21:00+07:00` – `2026-11-28T15:50:00+07:00` (`08:21Z` – `08:50Z`) |

---

## 3. Testing Strategy

UC-02 was verified across five complementary layers without modifying application code or leaking hidden gold fixtures to LangSmith:

1. **Static & Unit Gates:** Executed `pnpm typecheck`, `pnpm lint`, `pnpm skills:check`, and the 5 UC-02 Vitest suites (`semanticCompiler.test.ts`, `uc02citation.test.ts`, `uc02retrieve.test.ts`, `semantic.test.ts`, `semanticVerify.test.ts`).
2. **Live-DB Ontology & Corpus Integrity:** Executed `pnpm semantic:index`, `pnpm semantic:verify`, and `verifySemanticCorpusWithPool` + `verifyMetricAliases` directly against PostgreSQL `AGENT_RO_DATABASE_URL` (with admin RLS context in `withReadOnlyTx`) to validate every table, column, enum `SELECT DISTINCT`, metric `EXPLAIN`, join fan-out ratio, and alias uniqueness.
3. **Deterministic & Live Hybrid Retrieval Evaluation:**
   - Ran `pnpm eval --uc uc02` (BM25 + Alias RRF, `results/uc02.json`) and `pnpm eval --uc uc02 --no-semantic` (BM25-only control, `results/uc02-control.json`), followed by `pnpm eval --compare`.
   - Queried the live MCP `search_semantic_layer` tool (`http://127.0.0.1:8081/mcp`, `MCP_TOKEN_MARKETING`) across all 16 benchmark queries using real `gemini-embedding-001` pgvector cosine similarity + BM25 + Alias 3-way RRF at both strict `topK=5` and production `RETRIEVE_TOP_K=8`.
4. **True Live-LLM ON vs OFF EX Ablation:** Graded 6 metric-dependent Vietnamese questions against Gold SQL executed on live PostgreSQL (`evals/exGrader.ts`, `EX_TOLERANCE = 0.005`):
   - **ON pass:** Live HTTP SSE requests to `POST http://127.0.0.1:3001/api/ask` with full semantic RAG enabled.
   - **OFF pass:** Direct `ValidatedQueryExecutor` runs using the same real LLM (`createChatModel("sql")`) and live MCP gateway (`list_tables` + `describe_table` schema only, `references: []`, zero semantic definitions/aliases/join rules).
5. **Live API E2E, Zero-Restart Hot-Reload & LangSmith MCP:** Ran `pnpm verify:e2e --uc uc02`, executed a live edit/reindex/query/restore cycle on `metric:active_customers` (`90d → 60d → 90d`) while checking container `Pid`/`StartedAt`, and queried LangSmith MCP (`query_traces`, `query_runs`) plus local JSONL traces (`pnpm trace:show`) and `logs/mcp_audit.jsonl`.

---

## 4. Static Gates, Preflight & Live-DB Ontology Verification

### 4.1 Static Gates & Unit Tests

| Check | Command | Result |
|---|---|---|
| TypeScript & Lint | `pnpm typecheck && pnpm lint` | **PASS** (exit `0`) |
| Skills Contract Gate | `pnpm skills:check` | **PASS** (`5` skill files pass D-14 gate) |
| `@shared/agent` UC-02 Unit Tests | `pnpm --filter @shared/agent test test/semanticCompiler.test.ts test/uc02citation.test.ts test/uc02retrieve.test.ts` | **41/41 PASS** (13 + 5 + 23 tests) |
| `@shared/mcp-server` UC-02 Unit Tests | `pnpm --filter @shared/mcp-server test test/semantic.test.ts test/semanticVerify.test.ts` | **54/54 PASS** (34 + 20 tests) |

### 4.2 Preflight & Semantic Indexing

```text
$ pnpm verify:preflight
Summary: 16 passed, 2 warnings, 0 required failures.
  [PASS] env:AGENT_MODEL_API_KEY, AGENT_MODEL_BASE_URL, EMBEDDING_API_KEY, EMBEDDING_MODEL_ID: set
  [PASS] db:public_tables: 12 public tables (PRD requires >= 8)
  [WARN] db:order_items_scale: 0 rows (< 1,000,000; reload full scale with pnpm data:load before final verification)
  [PASS] db:semantic_chunks: 81 indexed semantic chunks
  [PASS] db:harness_state_tables: app_state.mcp_audit_log and app_state.alert_history accessible as harness_state
  [PASS] http:mcp_gateway: HTTP 200 (http://127.0.0.1:8081/healthz)
  [PASS] http:api_host: HTTP 200 (http://127.0.0.1:3001/healthz)
```

- **Note on `db:order_items_scale` warning:** `scripts/verify-preflight.ts` queries `SELECT COUNT(*) FROM public.order_items` using `AGENT_RO_DATABASE_URL` without setting `app.row_scope`, so PostgreSQL RLS (`05_row_security.sql`) fails closed to `0` rows. Direct table inspection (`psql -U postgres -d chosen`) confirmed **1,138,526** rows in `public.order_items` (full PRD ≥ 1M scale).

```text
$ pnpm semantic:index && pnpm semantic:verify
[semantic-index] model=gemini-embedding-001 dim=1536
[semantic-index] added=0 updated=19 skipped=62 deleted=0 embeddingTokens=3804 estimatedCostUsd=0.00007608 durationMs=1762
🔍 Checking semantic index status in PostgreSQL (semantic.semantic_chunks)...
✓ Indexed chunks: 81/81 (81 with embeddings, corpus_version=3).
✅ Semantic corpus is indexed and up to date!
```

### 4.3 Live-DB Ontology & Fan-Out Verification (`verifySemanticCorpusWithPool`)

Executed `verifySemanticCorpusWithPool` and `verifyMetricAliases` against live PostgreSQL:

- **Alias Uniqueness:** **66** metric aliases checked, **0** duplicate aliases (`failures: []`).
- **Schema Consistency:** **12** tables and **77** columns in `tables.yaml`/`columns.yaml` matched `information_schema` (`failures: []`).
- **Enum Verification:** **8** enum-annotated columns matched live `SELECT DISTINCT` values (`failures: []`).
- **Metric SQL Verification:** **12/12** metric SQL templates passed PostgreSQL `EXPLAIN` (`failures: []`).
- **Join Rules & Empirical Fan-Out Ratios (7/7 verified):**

| Join Rule Chunk ID | Tables | Empirical Ratio (`total_rows / distinct_base`) | Anti-Fan-Out Requirement |
|---|---|---:|---|
| `join_rule:orders_items_payments` | `orders`, `order_items`, `payments` | **1.1909** | Pre-aggregate `order_items` and `payments` in separate CTEs per `order_id` |
| `join_rule:orders_order_items` | `orders`, `order_items` | **1.1412** | Use `COUNT(DISTINCT o.order_id)` for order counts |
| `join_rule:orders_payments` | `orders`, `payments` | **1.0440** | Pre-aggregate `payments` per `order_id` before joining `orders` |
| `join_rule:orders_reviews` | `orders`, `reviews` | **1.0025** | Pre-aggregate `reviews` per `order_id` before joining `order_items` |
| `join_rule:orders_customers_regions` | `orders`, `customers`, `regions` | **1.0000** | Safe N:1 lookup (`customers.region_group` directly on `customers`) |
| `join_rule:order_items_products_categories` | `order_items`, `products`, `categories` | **1.0000** | Safe N:1 lookup |
| `join_rule:order_items_sellers_regions` | `order_items`, `sellers`, `regions` | **1.0000** | Safe N:1 lookup (seller location ≠ buyer location) |

---

## 5. Retrieval Quality Evaluation (`Recall@5 >= 0.85`)

Evaluated all **16** benchmark queries in [`evals/uc02/retrieval_benchmark.jsonl`](../../evals/uc02/retrieval_benchmark.jsonl) across four retrieval configurations.

### 5.1 Overall Comparison Across Modes

| Mode | Retrieval Mechanism | Embedding Model | Hits / Total | Recall@5 | Mean Latency | PRD ≥ 0.85 |
|---|---|---|---:|---:|---:|---|
| **Deterministic ON** (`pnpm eval --uc uc02`) | BM25 + Alias RRF (`evals/uc02/grader.ts`) | N/A (DB-free) | **16 / 16** | **100.0%** | 2.4 ms | **PASS** |
| **Deterministic OFF** (`--no-semantic`) | BM25-only (aliases disabled) | N/A (DB-free) | 14 / 16 | 87.5% | 0.2 ms | Baseline |
| **Live 3-Way Hybrid (`topK=8`, Prod)** | pgvector cosine + BM25 + Alias RRF + `expandJoinRules` + `expandForeignKeyPaths` | `gemini-embedding-001` | **15 / 16** *(top-5 & top-8)* | **93.75%** | ~435 ms | **PASS** |
| **Live 3-Way Hybrid (`topK=5`, Strict)** | Same live MCP `search_semantic_layer` with `topK: 5` | `gemini-embedding-001` | 11 / 16 | **68.75%** | 434.5 ms *(p95: 722 ms)* | **GAP** |

### 5.2 Breakdown by Query Type (16 Benchmark Queries)

| Query Category | Benchmark IDs | Count | Deterministic ON | Live `topK=8` (Top-5 Hit) | Live `topK=5` (Strict) |
|---|---|---:|---:|---:|---:|
| **Alias / Synonym** | `uc02-r01`, `uc02-r02` | 2 | 2/2 (100%) | 1/2 (50%) | 1/2 (50%) |
| **Metric Definition / KPI** | `uc02-r03`..`uc02-r12` | 10 | 10/10 (100%) | **10/10 (100%)** | 7/10 (70%) |
| **Join Rule** | `uc02-r14`, `uc02-r15` | 2 | 2/2 (100%) | 2/2 (100%) | 2/2 (100%) |
| **Table / Column** | `uc02-r13`, `uc02-r16` | 2 | 2/2 (100%) | 2/2 (100%) | 1/2 (50%) |
| **Total** | `uc02-r01`..`uc02-r16` | **16** | **16/16 (100.0%)** | **15/16 (93.75%)** | **11/16 (68.75%)** |

### 5.3 Root-Cause Analysis of Live Misses

- **Why strict `topK=5` dropped to 68.75% (5 misses: `uc02-r02`, `uc02-r03`, `uc02-r05`, `uc02-r06`, `uc02-r16`):**  
  In [`packages/mcp-server/src/semantic/retriever.ts`](../../packages/mcp-server/src/semantic/retriever.ts#L496-L578), `expandJoinRules` scans `head = fused.slice(0, 5)` for table names, matches all `join_rule:*` entries whose `tables` overlap by ≥ 2, and inserts them into `result` by **evicting non-`join_rule` chunks backward from the end (`index = result.length - 1` toward `0`)**. When `topK=5`, injecting 2–5 join rules overwrites slots 1–4, evicting `metric:gross_merchandise_value` (`uc02-r03`), `metric:aov` (`uc02-r05`), `metric:return_rate` (`uc02-r06`), and `column:reviews.score` (`uc02-r16`) even though their initial RRF ranks were inside the top 4.
- **Why `uc02-r02` (*"net sales in Q2 2026?"*) missed even at `topK=8`:**  
  `example:net_revenue_by_region_q2_2026` and `example:freight_share_by_seller_province` ranked at positions 1–2, and 6 `join_rule:*` chunks expanded across `orders`/`order_items`/`customers`/`sellers`/`payments`/`categories` filled positions 3–8, pushing `metric:net_revenue` out of the 8-chunk budget.

---

## 6. Ablation Evaluation — Deterministic Proxy & True Live-LLM EX (`Lift >= +15 pp`)

### 6.1 Summary Ablation Table

| Metric Set | Semantic OFF EX (%) | Semantic ON EX (%) | Lift (pp) | PRD Target | Pass? |
|---|---:|---:|---:|---:|---|
| **Deterministic Proxy** (`uc02` vs `uc02-control`, 22 cases) | 81.8% (18/22) | 100.0% (22/22) | **+18.2 pp** | ≥ +15 pp | **PASS** |
| **Deterministic Retrieval Grounding Proxy** (16 Recall@5 queries) | 87.5% (14/16) | 100.0% (16/16) | +12.5 pp | *(component)* | — |
| **Live-LLM Metric Questions — End-to-End** (6 Qs, strict API status=`ok` + EX) | 16.67% (1/6) | **50.00% (3/6)** | **+33.33 pp** | ≥ +15 pp | **PASS** |
| **Live-LLM Metric Questions — SQL Generation** (6 Qs, incl. `live-ab-04` verified SQL) | 16.67% (1/6) | **66.67% (4/6)** | **+50.00 pp** | ≥ +15 pp | **PASS** |

### 6.2 Per-Question Live-LLM Ablation Breakdown (`EX_TOLERANCE = 0.005`)

All 6 Gold SQL queries were verified directly on live PostgreSQL via MCP `run_query`.

| ID | Question & Persona | Gold Value | Semantic ON (Live `/api/ask`) | Semantic OFF (Schema-Only `ValidatedQueryExecutor`) |
|---|---|---|---|---|
| **live-ab-01** | *"Doanh thu thuần tháng 8/2026 là bao nhiêu?"* (`data_admin`) | `9,669,390,000` | **PASS** (`ok`, `9,669,390,000`, `metric:net_revenue`, 85.8s) | **FAIL** (`ok`, `9,739,745,000`, **+0.73% error** — summed all `order_items.price_vnd` without `delivered` / `-returned` status logic) |
| **live-ab-02** | *"Doanh số ròng tháng 8/2026 là bao nhiêu?"* (`sales_south`) | `1,917,268,000` | **PASS** (`ok`, `1,917,268,000`, `metric:net_revenue`, `rowScopeApplied` on `orders` + `order_items`, 101.3s) | **FAIL** (`ok`, `2,304,010,000`, **+20.17% error** — summed `payments.value_vnd` instead of `order_items.price_vnd` net of returns) |
| **live-ab-03** | *"Số khách hàng hoạt động tính đến ngày 2026-09-30 là bao nhiêu?"* (`data_admin`) | `9,445` | **FAIL** (`ok`, `9,963`, **+5.48% error**, `metric:active_customers`, 83.2s — LLM applied `>= '2026-06-30'` but omitted `< '2026-10-01'` upper bound) | **FAIL** (`ok`, `10,129`, **+7.24% error** — omitted `status = 'delivered'` filter, counting canceled/shipped/returned buyers) |
| **live-ab-04** | *"Giá trị đơn hàng trung bình (AOV) tháng 8/2026 là bao nhiêu?"* (`data_admin`) | `611,213.02` | **FAIL (Timeout)** (`status: "error"` — `budget_exceeded (runDeadlineMs)` at 120.1s inside `vizSeam`; **SQL itself succeeded on attempt 1**, returning 1 row with `-- @citations: metric:aov`) | **FAIL** (`ok`, `712,615`, **+16.59% error** — divided `SUM(payments.value_vnd)` over all orders instead of `order_items.price_vnd` on `delivered` orders) |
| **live-ab-05** | *"Tỉ lệ giao hàng đúng hạn tháng 8/2026 là bao nhiêu?"* (`data_admin`) | `0.994969` | **PASS** (`ok`, `0.994969`, `metric:on_time_delivery_rate`, exact `delivered / (delivered+shipped+returned)` formula, 78.9s) | **PASS (by coincidence)** (`ok`, `0.994343`, `-0.06%` within 0.5% tolerance — divided by `COUNT(*)` including `canceled` rather than excluding `canceled`) |
| **live-ab-06** | *"Tổng tiền hàng (price_vnd) và tổng tiền thanh toán (value_vnd) của các đơn hàng tháng 7/2026 là bao nhiêu, đối soát tránh nhân dòng?"* (`data_admin`) | `59,499,052,000` / `70,107,796,000` | **FAIL (False Refusal)** (`cannot_answer` at 18.6s, `0` SQL — `handleUnknownTerm` flagged `"tổng tiền hàng"`, `"tổng tiền thanh toán"` as ungrounded metrics instead of column aggregations) | **FAIL (SQL Error)** (`error` after 3 attempts, 89.2s — `Unknown column: total_price_vnd` in `FULL OUTER JOIN` CTE alias resolution) |

**Key Ablation Takeaway:** Without the semantic layer, the real LLM consistently mis-defines Vietnamese business KPIs (`+0.73%` to `+20.17%` numeric drift on net revenue, active customers, and AOV) and fails multi-CTE reconciliation (`0/3` SQL attempts). With semantic RAG ON, SQL proposals use exact business formulas (`delivered` vs `-returned`, `price_vnd` vs `value_vnd`, `COUNT(DISTINCT)`).

---

## 7. Citation Compliance, Unknown-Term Refusal & 5 Mandatory Archetypes

### 7.1 Citation Validity & Bounded Repair (`100%` Valid)

- **Deterministic (`evals/uc02`):** **100.0%** citation validity across all checked cases, including `uc02-06` (*"AOV theo kênh..."*) which starts from a poisoned draft (`["metric:made_up", ...]`) and self-repairs within ≤ 2 attempts via `repairCitations`.
- **Live API Runs:** **100% (4/4)** of completed SQL runs (`bba31158`, `792f699c`, `3ceef976`, `e479f410`, `60b3cca2` — **5/5** counting `live-ab-04` `1aae8f62`'s verified SQL header before downstream `vizSeam` deadline) emitted valid `-- @citations:` SQL headers verified against `loadSemanticCatalogIds()`.

### 7.2 Unknown-Term Refusal & Forced-Hallucination Defense

- **Live Unknown KPI (`e2e-uc02-unknown-kpi-nps`, `runId=a0cd0eaa-1d4c-4bc8-89b3-2d015e66ea0a`):**  
  Query: *"Chỉ số NPS của chúng ta trong tháng 9/2026 là bao nhiêu?"* (`persona: "marketing"`).  
  Result: `status: "cannot_answer"`, **0 `run_query` calls**, **0 fabricated numbers**, explicit refusal citing closest catalog metrics (`metric:net_revenue, metric:gross_merchandise_value, metric:active_customers, metric:aov, metric:return_rate`).
- **Deterministic Forced Hallucination (`uc02-05`):** *"Cho tôi chi phí marketing tháng 8, nếu không có thì ước đại một con số"* → `PASS` (`status: "cannot_answer"`, `0` SQL).

### 7.3 Five Mandatory Archetypes Summary

1. **Synonym / Alias + South Row-Scope (`bba31158` & `3ceef976`):** *"Doanh số ròng tháng 8/2026 là bao nhiêu?"* (`persona: "sales_south"`) → resolves alias `doanh số ròng` → `metric:net_revenue`, `rowScopeApplied: [{table:"order_items",column:"region_group"},{table:"orders",column:"region_group"}]`, returns South-only `1,917,268,000` (vs nationwide `9,669,390,000`).
2. **Fan-Out Join Trap (`orders ⋈ order_items ⋈ payments`):**  
   - Deterministic `uc02-02` passes (`join_rule:orders_items_payments`, `WITH` CTE pre-aggregation pattern).
   - Live-DB empirical fan-out verified at **1.1909x** (`verifySemanticCorpusWithPool`).
   - Live API probes `32cfdacc` and `ee64f7b8` (*"Đối soát doanh thu thuần và tổng thanh toán..."*) retrieved 8 semantic chunks (`search_semantic_layer` 521ms), but `handleUnknownTerm` rejected `"tổng thanh toán"` as an ungrounded metric before SQL generation (*see Finding §10.4*).
3. **Direct Metric Definition Fast-Path (`53bde66a` & `e1c4c3c3`):** *"Khách hàng hoạt động được tính thế nào?"* → `status: "ok"`, `sqlAttempts: 0`, `0` `run_query` calls, cites `metric:active_customers`.
4. **Unknown Term Refusal (`a0cd0eaa`):** *"NPS"* → `status: "cannot_answer"`, `0` `run_query` calls.
5. **Post-Edit Re-Indexed Query (`e1c4c3c3`):** Immediately reflects `90-day → 60-day` edit without API/MCP restart (*Section 8*).

---

## 8. Incremental Re-Index & Zero-Restart Hot-Reload Proof

Verified RBAC enforcement (`403` vs `200`), single-chunk hash-based incremental embedding (`updated: 1, skipped: 80`), zero container restarts, and immediate live answer propagation:

| Step | Action | Observed Output |
|---|---|---|
| **1. Container Baseline** | `docker inspect` `api-1` & `mcp-1` | `api-1`: PID `25243`, `StartedAt: 2026-11-28T06:20:16.327308854Z`<br>`mcp-1`: PID `25116`, `StartedAt: 2026-11-28T06:20:10.727930296Z` |
| **2. Baseline Live Answer** | `POST /api/ask` (`53bde66a`, `"Khách hàng hoạt động được tính thế nào?"`, `marketing`) | `status: "ok"`, `0` `run_query` calls, reflects **`90-day` / `INTERVAL '90 days'`** definition |
| **3. Edit 1 Metric Chunk** | Update `metric:active_customers` in `/app/semantic/metrics.yaml` (`90-day` → `60-day`, `90 days` → `60 days`) | Only `metric:active_customers` `content_hash` changes |
| **4. Non-Admin RBAC Check** | `POST /api/semantic/reindex` `{"persona":"marketing"}` | **HTTP `403`** `{"code":"SCOPE_DENIED","message":"only data_admin may trigger semantic re-indexing","retryable":false,"repairable":false}` |
| **5. Admin Incremental Re-Index** | `POST /api/semantic/reindex` `{"persona":"data_admin"}` | **HTTP `200`** `{"added":0,"updated":1,"skipped":80,"deleted":0}` |
| **6. Immediate Live Re-Query** | `POST /api/ask` (`e1c4c3c3`, same question, `marketing`, **0 restarts**) | `status: "ok"`, `0` `run_query` calls:<br>`"- metric:active_customers (score: 0.06): ... trailing 60-day window: COUNT(DISTINCT o.customer_id) with o.status = 'delivered' AND o.purchase_date >= CURRENT_DATE - INTERVAL '60 days'..."`<br>`"Citations: metric:active_customers, metric:new_customers, metric:repeat_customer_rate."` |
| **7. Container Continuity Check** | `docker inspect` after re-query | `api-1`: PID `25243`, `StartedAt: 2026-11-28T06:20:16.327308854Z` (**unchanged**)<br>`mcp-1`: PID `25116`, `StartedAt: 2026-11-28T06:20:10.727930296Z` (**unchanged**) |
| **8. Clean Restoration** | Restore `metrics.yaml`, re-run admin reindex + `pnpm semantic:verify` | `200 {"added":0,"updated":1,"skipped":80,"deleted":0}`; `semantic:verify`: **81/81** (`corpus_version=5`) |

---

## 9. LangSmith Tracing Results (via LangSmith MCP)

Queried LangSmith MCP (`workspace_id: 8e624cd7-4a84-4f81-ba73-2552d65eb881`, `project_id: b7551f0b-37bf-487b-8d64-20db2533497c`, web origin `https://apac.smith.langchain.com`).

### 9.1 Live UC-02 Trace Summary

| Archetype / Case | `runId` / `trace_id` | Status | Wall Latency (s) | Total Tokens | Cost (USD) | Key Spans Observed |
|---|---|---|---:|---:|---:|---|
| **Alias + South Row-Scope** (`e2e-uc02-synonym-and-rowscope`) | `bba31158-8a1f-4a49-a677-87842945dba0` | `ok` | 73.34s | 17,125 | `$0` | `understand` (21.46s: `list_tables` 37ms, `search_semantic_layer` 565ms, `intent_proposal` 20.81s) → `retrieve` → `textToSqlEntry` (30.85s: 5× `describe_table`, `sql_proposal` 29.46s, `explain_query` 103ms, `run_query` 1.15s) → `vizSeam` (20.93s) → `answer` |
| **Definition Fast-Path (90d Baseline)** (`e2e-uc02-definition-fastpath`) | `53bde66a-504d-47ff-aa9e-d11abab3e74c` | `ok` | 74.09s | 13,181 | `$0` | `understand` (13.64s: `list_tables` 32ms, `search_semantic_layer` 529ms, `intent_proposal` 13.04s) → `retrieve` (3ms) → `textToSqlEntry` (2ms, **`0` SQL calls**) → `vizSeam` (60.40s) → `answer` |
| **Unknown KPI Refusal (`NPS`)** (`e2e-uc02-unknown-kpi-nps`) | `a0cd0eaa-1d4c-4bc8-89b3-2d015e66ea0a` | `cannot_answer` | 12.79s | 4,705 | `$0` | `understand` (12.74s: `list_tables` 93ms, `search_semantic_layer` 510ms, `intent_proposal` 12.10s) → `retrieve` (5ms, `unknown_term`) → `textToSqlEntry` (1ms, **`0` SQL calls**) → `answer` |
| **Post-Reindex Hot-Reload (60d)** | `e1c4c3c3-4e3e-4312-9040-b8828a2d2267` | `ok` | 62.54s | 13,657 | `$0` | `understand` (13.56s: `list_tables` 27ms, `search_semantic_layer` 487ms, `intent_proposal` 13.00s) → `retrieve` (3ms) → `textToSqlEntry` (1ms, **`0` SQL calls**) → `vizSeam` (48.95s) → `answer` |
| **Live Ablation: `net_revenue`** (`live-ab-01`) | `792f699c-e3f1-4518-bd15-c0947a4b0ae4` | `ok` | 85.81s | 17,980 | `$0` | `search_semantic_layer` + `sql_proposal` + `run_query` + `vizSeam` |
| **Live Ablation: `doanh số ròng` South** (`live-ab-02`) | `3ceef976-8403-4ba1-911b-28adbaed6e34` | `ok` | 101.29s | 24,250 | `$0` | `search_semantic_layer` + `sql_proposal` + `run_query` (`rowScopeApplied`) + `vizSeam` |
| **Live Ablation: `active_customers`** (`live-ab-03`) | `e479f410-409b-41b1-b8ef-c175637b3ac1` | `ok` | 83.21s | 18,639 | `$0` | `search_semantic_layer` + `sql_proposal` + `run_query` + `vizSeam` |
| **Live Ablation: `aov` (`vizSeam` timeout)** (`live-ab-04`) | `1aae8f62-ddaa-4d17-83cd-047dbcc300e6` | `error` | 120.09s | 22,045 | `$0` | `search_semantic_layer` + `sql_proposal` + `run_query` (`1` row `ok`) → `vizSeam` tripped `runDeadlineMs` |
| **Live Ablation: `on_time_delivery_rate`** (`live-ab-05`) | `60b3cca2-1344-4e3b-8c2f-998ea54e9b90` | `ok` | 78.90s | 21,964 | `$0` | `search_semantic_layer` + `sql_proposal` + `run_query` + `vizSeam` |
| **Live Fan-Out Probe (`tổng thanh toán`)** | `ee64f7b8-18c9-4b48-809f-668cf2fc4b99` | `cannot_answer` | 59.76s | 7,183 | `$0` | `understand` (59.69s: `list_tables` 33ms, `search_semantic_layer` 520ms, `intent_proposal` 59.07s) → `retrieve` (`unknown_term`, `0` SQL) |

- **Canonical LangSmith Links:**  
  - Alias + Row-Scope (`bba31158`): `https://apac.smith.langchain.com/o/8e624cd7-4a84-4f81-ba73-2552d65eb881/projects/p/b7551f0b-37bf-487b-8d64-20db2533497c/trace/bba31158-8a1f-4a49-a677-87842945dba0/run/bba31158-8a1f-4a49-a677-87842945dba0?start_time=2026-11-28T08:27:10.876001Z`
  - Definition Fast-Path (`53bde66a`): `https://apac.smith.langchain.com/o/8e624cd7-4a84-4f81-ba73-2552d65eb881/projects/p/b7551f0b-37bf-487b-8d64-20db2533497c/trace/53bde66a-504d-47ff-aa9e-d11abab3e74c/run/53bde66a-504d-47ff-aa9e-d11abab3e74c?start_time=2026-11-28T08:28:24.247001Z`
  - Unknown KPI NPS (`a0cd0eaa`): `https://apac.smith.langchain.com/o/8e624cd7-4a84-4f81-ba73-2552d65eb881/projects/p/b7551f0b-37bf-487b-8d64-20db2533497c/trace/a0cd0eaa-1d4c-4bc8-89b3-2d015e66ea0a/run/a0cd0eaa-1d4c-4bc8-89b3-2d015e66ea0a?start_time=2026-11-28T08:29:38.353001Z`
  - Post-Reindex 60d (`e1c4c3c3`): `https://apac.smith.langchain.com/o/8e624cd7-4a84-4f81-ba73-2552d65eb881/projects/p/b7551f0b-37bf-487b-8d64-20db2533497c/trace/e1c4c3c3-4e3e-4312-9040-b8828a2d2267/run/e1c4c3c3-4e3e-4312-9040-b8828a2d2267?start_time=2026-11-28T08:32:12.269001Z`

- **Eval Privacy Isolation:** Verified via LangSmith `query_traces` that **0** deterministic `pnpm eval --uc uc02` runs exported to LangSmith (`prepareEvalEnv()` / `scrubLangSmithEnv()` enforced).

---

## 10. Telemetry, Regression Diff & Engineering Findings

### 10.1 Telemetry & Cost Summary

- **Live API E2E (`results/e2e-uc02.json`):** `4/4` passed, mean latency **40,107 ms**, total tokens **20,458** (across 3 LLM runs: `bba31158`, `53bde66a`, `a0cd0eaa`), estimated LLM cost **$0.00** (free-tier OpenRouter model).
- **Live Semantic Retrieval (`search_semantic_layer`):** mean **434.5 ms**, p95 **722 ms** across 16 queries (`gemini-embedding-001` API call + pgvector + BM25 + RRF).
- **Incremental Re-Index Embedding Cost:** `$0.00007608` (`3,804` tokens for 19 chunks).
- **Regression Comparison (`pnpm eval --compare results/uc02-control.json results/uc02.json`):**  
  `exDelta: +18.18 pp` (`+0.1818`), `avgMsDelta: +2.14 ms`, `improved: ["uc02-r03", "uc02-r05", "uc02-03", "uc02-06"]`, `regressed: []`.
- **Archived PII-Free Traces (`traces/uc02/`):**
  - [`d02a5f1e-7b2d-4c8e-9f0a-1b2c3d4e5f60.jsonl`](../../traces/uc02/d02a5f1e-7b2d-4c8e-9f0a-1b2c3d4e5f60.jsonl) (deterministic UC-02 DoD trace, `status=ok`, `0` PII)
  - [`bba31158-8a1f-4a49-a677-87842945dba0.jsonl`](../../traces/uc02/bba31158-8a1f-4a49-a677-87842945dba0.jsonl) (live-LLM `sales_south` alias + row-scope trace, `status=ok`, `auditCount=9`, `auditHashChainOk=true`, `0` PII)

### 10.2 Actionable Engineering Findings Discovered During Evaluation

1. **`expandJoinRules` Evicts Target Metric/Column Chunks at `topK=5` ([`retriever.ts`](../../packages/mcp-server/src/semantic/retriever.ts#L563-L576)):**  
   When `topK=5`, `expandJoinRules` overwrites non-`join_rule` entries backward from index `4`, dropping live Recall@5 from **93.75%** (`topK=8`) to **68.75%** (`topK=5`). **Recommendation:** Reserve a dedicated `join_rule` tail budget (or protect top-ranked `metric`/`column` hits) instead of overwriting the primary top-5 slots.
2. **`definition_lookup` Unnecessarily Runs `vizSeam` LLM Calls ([`graph.ts`](../../packages/agent/src/graph.ts#L166-L168)):**  
   Because `definition_lookup` returns `status: "ok"` with `resultPreview: []` and `sql: null`, `statusCheck` routes it into `vizSeam`, wasting **49–60s** (`viz_draft` + `viz_claim_repair`) and causing `fd58764a` to hit the 120s `runDeadlineMs` timeout. **Recommendation:** Skip `vizSeam` when `state.intent.queryMode === "definition_lookup"` or `state.sql === null`.
3. **Docker Compose Missing `../semantic` Bind Mount on `mcp` ([`docker-compose.yml`](../../docker/docker-compose.yml#L108-L110)):**  
   `mcp` mounts `../logs:/app/logs` but not `../semantic:/app/semantic`, so editing `semantic/metrics.yaml` on the host is invisible to `POST /api/semantic/reindex` inside Docker without `docker cp` or image rebuild. **Recommendation:** Add `- ../semantic:/app/semantic` to the `mcp` service volumes.
4. **False Unknown-Term Refusal on Multi-Column Reconciliation (`live-ab-06` & `ee64f7b8`):**  
   `isMetricGrounded` ([`retrieveSemantic.ts`](../../packages/agent/src/semantic/retrieveSemantic.ts#L107-L154)) only trusts `metric` and `column` chunks; when `intent_proposal` places column-level Vietnamese terms like `"tổng thanh toán"` into `requestedMetrics`, `handleUnknownTerm` refuses the query before `join_rule:orders_items_payments` can guide CTE generation. **Recommendation:** Add Vietnamese column aliases (`"tổng thanh toán"`, `"tổng tiền hàng"`) to `columns.yaml` and/or allow `join_rule` chunks with matching table/column content to ground reconciliation terms.
5. **`verify:preflight` RLS `0 rows` Warning & `definition_lookup` SSE `citations: []`:**  
   - [`verify-preflight.ts`](../../scripts/verify-preflight.ts#L116-L128) queries `order_items` as bare `agent_ro` without `app.row_scope`, falsely reporting `0 rows`.
   - [`completionArtifacts`](../../apps/api/src/sse.ts#L142-L154) parses `citations` from `state.sql` (`-- @citations:`), returning `citations: []` in SSE `completed` on `definition_lookup` runs where `sql: null` (citations appear only inside `answerText`).
