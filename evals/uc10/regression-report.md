# UC-10 Eval — Run #1 vs Run #2 (Issue #45)

- **Suite:** `uc10` (`datasetVersion: "uc10-1"`, 8 acceptance cases covering seeded anomalies A1–A5, 7-day normal-week false-positive rate `<= 3/week`, `min_support >= 15` sparse-slice gating, 24h recipient-scoped deduplication, 5xx retry/queue + recovery write-after-send, query-time RBAC SQL injection, and 2nd-pass PII blocking)
- **Commands:**
  - `pnpm eval --uc uc10` (Run #2 -> `results/run2/uc10.json`, synced on `main` `d4c5b68`)
  - `pnpm eval --compare results/run1/uc10.json results/run2/uc10.json`
  - Live DB + MCP CLI verification: `pnpm alert:run --manual --date <YYYY-MM-DD>`
- **Full Vietnamese Verification Report:** [`docs/verification/uc10-verification-report.md`](../../docs/verification/uc10-verification-report.md)

## Summary (Automated Eval: Run #1 vs Run #2)

| Metric | Run #1 (Baseline) | Run #2 (Hardened) | Delta |
|---|---|---|---|
| Overall Pass Rate | 5/8 (62.5%) | 8/8 (100.0%) | **+37.5 pp** (`exDelta: +0.375`) |
| Seeded Anomalies Detected (A1–A5) | 4/5 (80.0%) | 5/5 (100.0%) | +1 anomaly |
| Normal-Week False Positives | 6 / week | 0 / week (<= 3 target) | **-6 FP/week** |
| `min_support >= 15` Skip | Failed | Passed (`skipped_insufficient_support`) | Fixed |
| 6-Field Alert Completeness | 100.0% | 100.0% | 0 |
| 24h Recipient-Scoped Dedup | Failed | Passed | Fixed |
| 5xx Retry / Queue + Write-After-Send | Passed | Passed | 0 |
| PII Leaks | 0 | 0 | 0 |
| Mean Latency per Case (`avgMs`) | 15.00 ms | 83.75 ms *(51.13 ms on `main` `d4c5b68`)* | +68.75 ms |
| Mean Tokens / Cost (`avgTokens` / USD) | 0 / \$0 | 0 / \$0 | 0 |

`pnpm eval --compare results/run1/uc10.json results/run2/uc10.json`:
- `exDelta`: **+0.375**
- `avgMsDelta`: **+68.75**
- `avgTokensDelta`: **0**
- `improved`: `["uc10-03", "uc10-06", "uc10-07"]`
- `regressed`: `[]`

## Per-Case Comparison

| Case | Description | Run #1 | Run #2 | Change |
|---|---|---|---|---|
| `uc10-01` | A1 — Da Nang Return Rate x4 Spike (2026-09-14) | PASS | PASS | Unchanged |
| `uc10-02` | A2 — Sharp Single-Day Net Revenue Drop (2026-09-21) | PASS | PASS | Unchanged |
| `uc10-03` | A3 — TP.HCM 09/09 Flash-Sale Revenue Spike | FAIL | PASS | **Improved** (5–95% trimmed baseline prevents past outlier contamination) |
| `uc10-04` | A4 — Ha Noi Daily Order Count Spike (2026-09-16) | PASS | PASS | Unchanged |
| `uc10-05` | A5 — Weekly Delivered Order Value / AOV Drop | PASS | PASS | Unchanged |
| `uc10-06` | Normal-Week FP <= 3/week & `min_support` Skip | FAIL | PASS | **Improved** (`min_support >= 15` suppresses sparse 3-order provinces; 0/35 normal slices triggered) |
| `uc10-07` | 24h Same-Day Dedup & Cross-Recipient Isolation | FAIL | PASS | **Improved** (fingerprint includes `recipientId`, preventing cross-recipient blocking) |
| `uc10-08` | 5xx Retry/Queue, RBAC SQL & 2nd-Pass PII Block | PASS | PASS | Unchanged |

## Live DB + MCP Telemetry (`pnpm alert:run`)

Executed against full-scale PostgreSQL (`order_items = 1,138,526`, `pnpm data:verify` PASS) and live MCP gateway (`127.0.0.1:8081`):
- **A1 Live Run (`2026-09-14`, `runId: 3448435e-da4c-41da-ae75-c723b8f56d56`):** `anomaly_runner` `7,739 ms`, `29` MCP tool calls, `7` SQL attempts, `0` failures, `return-rate-daily` critical alert (`z=+57.27`, Đà Nẵng × Nước hoa & Mỹ phẩm), `llmCalls: 0` (OpenRouter `google/gemma-4-31b-it:free` returned HTTP `429`, cleanly falling back to grounded template), `0` PII hits across trace, `logs/mcp_audit.jsonl`, and `app_state.mcp_audit_log`.
- **Same-Day Dedup (`2026-09-14` re-run, `runId: 81ad2d83-e80a-41f4-abf2-d909baa723f4`):** `Alerts Sent: 0`, `Alerts Deduplicated: 1`.
- **5xx/Network Fault Injection (`2026-09-15`, `--webhook-url http://127.0.0.1:19999/hook`, `runId: 0f4252f7-2775-4da5-90c9-55e1f77ecf02`):** `7,534 ms`, `attempts: 3`, `ALERT_QUEUED` logged in trace and appended to `failed_alerts_queue.jsonl`, `0` rows written to `app_state.alert_history` for `2026-09-15`.
- **Digest Flush (`2026-09-27 --flush-digest`, `runId: 4b78179d-ca04-4a35-9505-951948bfe559`):** `Flushed Digest: 5`, `Alerts Sent: 4`, `Alerts Deduplicated: 3`.
- **Normal-Week Baseline (`2026-06-08..2026-06-14`):** `0/35` statistical (`warning`/`critical`) false positives (`new-orders-daily` emits `info` digest due to `absoluteThreshold: above 100` vs ~1.4k–2.5k daily orders in `config/subscriptions.yaml`).

## What Caused the Improvement

1. **5–95% Trimmed Baseline + `sigma_eff` Floor (`anomalyDetector.ts`):** Eliminates historical outlier inflation so subsequent flash-sale spikes (`uc10-03`) are not masked by contaminated window variance, while `max(sigma_raw, EPS, 0.05 * |mu_trim|)` avoids division-by-zero FPs.
2. **`min_support >= 15` Gating (`uc10-06`):** Low-volume slices (e.g., 3 orders in a sparse province with 1 return = 33.3%) return `skipped_insufficient_support` before threshold evaluation, reducing normal-week false positives from 6/week to 0/week (`<= 3` gate satisfied).
3. **Recipient-Scoped Fingerprint + Write-After-Send (`fingerprint.ts`, `dispatcher.ts`, `uc10-07`):** `SHA256(recipientId|metric|dimensionKey|date|direction)` ensures same-day deduplication blocks duplicate sends to the same recipient without suppressing independent recipients, and `alert_history` is written strictly after `send_alert` succeeds.

## Evidence

- Archived Synthetic Trace (PII-redacted): `traces/uc10/a10a5f1e-7b2d-4c8e-9f0a-1b2c3d4e5f60.jsonl` (generated by `pnpm exec tsx evals/uc10/write-trace.ts`)
- Archived Live DB + MCP Trace (PII-redacted): `traces/uc10/3448435e-da4c-41da-ae75-c723b8f56d56.jsonl` (generated by `pnpm alert:run --manual --date 2026-09-14`)
- Run #1 JSON: `results/run1/uc10.json` (copied from `results/uc10.run1.json`)
- Run #2 JSON: `results/run2/uc10.json` (synced with `results/uc10.json`)
