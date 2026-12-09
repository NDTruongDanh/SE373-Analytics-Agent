# @shared/contracts

Shared zod schemas (v4) for the SE373 Analytics Agent harness. Every package
imports these types — nothing in `packages/contracts` imports anything else.

## Governance: additive-only evolution

After the Phase 1 freeze, contract changes follow the **additive-only** rule:

- **Allowed with 1 code-owner review:** adding new optional fields, adding new
  schemas, adding new enum members that widen (never reinterpret) a result.
- **Breaking changes** — removing or renaming fields, tightening types
  (e.g. lowering a `max()`, making an optional field required), changing enum
  members, changing error codes — require a `CONTRACTS_VERSION` major bump
  **plus approval from every affected UC owner**.

`CONTRACTS_VERSION` (`src/index.ts`, currently `2.0.0`) is the single version
constant consumers can assert against. Enforcement is by CODEOWNERS review on
`packages/contracts/` (see `.github/CODEOWNERS`).

## Version history

- **Unreleased (additive):** `PlanStep.periodValues` records the two measured
  formula inputs so UC-05 can recalculate factor contributions after resuming.
  Checkpoints without this field still parse.
- **Unreleased (additive):** `AnalysisPlan.relativeChangePct` and
  `RootCauseAnswer.relativeChangePct` carry the relative change in percent.
  New responses send `null` for a zero baseline. Read this field in preference
  to the legacy numeric `pctDelta`, which keeps its old zero-baseline value of
  `0` for compatibility. For older responses where the field is absent, use
  `baselineVal === 0 ? null : pctDelta`.
  Successful UC-05 `completed` events include the structured
  `rootCauseAnswer` and `analysisPlan` when the wire privacy and size checks pass.

- **2.0.0** (breaking): removed user-role and row-scope concepts across the
  harness (`TraceEventSchema.role` and `RunQueryOutputSchema.rowScopeApplied` /
  `RowScopeAppliedSchema`).
- **1.3.0** (additive, one code-owner review): `RawSubscriptionSchema` and
  `SubscriptionSchema` in `src/alert.ts` gain optional `wowThreshold` /
  `wow_threshold` (positive percentage, default `20`) so alert subscriptions can
  configure custom WoW thresholds (#134). Pre-1.3.0 configs without the field
  still parse with the default. Also includes additive optional `AnalysisPlan.asOf`
  (`src/rca.ts`) and `SseInterruptWaitingEvent.checkpointId` (`src/answers.ts`).
- **1.2.0** (additive, one code-owner review): `describe_table` columns gain
  optional `large`, the large-table flag the gateway catalog already set from
  `LARGE_TABLES`. Zod was stripping it, so live runs never saw a large table
  (#129). Pre-1.2.0 payloads without the field still parse (absent = not large).
- **1.1.0** (additive, one code-owner review): `RunQueryOutputSchema` gains
  optional `rowScopeApplied` (`RowScopeAppliedSchema`: strict `{ table, column }`,
  column names only) carrying the server-minted row-scope record the MCP
  gateway already returned. Pre-1.1.0 payloads without the field still parse
  (`default: []`). Single authority lives here; `@shared/access-policy`
  re-exports the schema. Also includes additive UC-10 schemas in `src/alert.ts`
  (`SubscriptionsConfigSchema`, `SubscriptionSchema`, `AnomalyAlertSchema`,
  `AlertChannelSchema`, etc.) for periodic anomaly detection without breaking
  existing envelopes (`AnomalyAlertResponseSchema.data` remains `z.unknown()`).

## Naming: camelCase is canonical

All schema fields are **camelCase** (`tablesUsed`, `resultPreview`,
`answerText`, `promptTokens`). UC-02's design notes use snake_case variants
(`tables_used`, `result_preview`, `answer_text`, `prompt_tokens`, …) — those
are **not** added. There is exactly one canonical shape per the freeze; any
consumer holding snake_case payloads maps them at its own boundary.

## Error codes (12, frozen)

The `ErrorCodes` table maps UC-09 §A.7 E-codes to exported names. E10
(truncation) is **not** an error — it is the `truncated: true` flag on
`RunQueryOutputSchema`. `RATE_LIMITED` is reserved per UC-09 F17.
`SQL_EXECUTION_ERROR` (E12) is the 12th code for runtime data errors from
valid-parse SQL (PG classes 22/42): repairable by the SQL generator, never
retried by the transport (ARCH-REVIEW C1).

| E-code | Exported name            | retryable | repairable |
|--------|--------------------------|-----------|------------|
| E1     | `UNAUTHORIZED`           | no        | no         |
| E2     | `SCOPE_DENIED`           | no        | no         |
| E3     | `INVALID_PARAMS`         | no        | no         |
| E4     | `INVALID_SQL`            | no        | yes        |
| E5     | `FORBIDDEN_STATEMENT`    | no        | no         |
| E6     | `FORBIDDEN_FUNCTION`     | no        | no         |
| E7     | `UNKNOWN_TABLE`          | no        | yes        |
| E8     | `SENSITIVE_COLUMN_DENIED`| no        | no         |
| E12    | `SQL_EXECUTION_ERROR`    | no        | yes        |
| E9     | `TIMEOUT`                | yes       | no         |
| E10    | — (truncated flag)       | n/a       | n/a        |
| E11    | `INTERNAL_ERROR`         | yes       | no         |
| F17    | `RATE_LIMITED` (reserved)| yes       | no         |

### Retryable vs repairable routing (mirrors architecture §5.1)

| Category              | Codes                                            | Harness action                                                        |
|-----------------------|--------------------------------------------------|-----------------------------------------------------------------------|
| Transport / transient | `TIMEOUT`, `RATE_LIMITED`, `INTERNAL_ERROR`      | MCP client retries with backoff; `TIMEOUT` allows one simplification rewrite |
| SQL / schema diagnostic | `INVALID_SQL`, `UNKNOWN_TABLE`, `SQL_EXECUTION_ERROR` | `ValidatedQueryExecutor` repairs with sanitized code + `cursorPosition` (≤3 attempts) |
| Hard security / policy | `UNAUTHORIZED`, `SCOPE_DENIED`, `INVALID_PARAMS`, `FORBIDDEN_*`, `SENSITIVE_COLUMN_DENIED` | Immediate hard abort on attempt 1 |

`retryable` and `repairable` are computed by `dbToolError()` from
`RETRYABLE_CODES` and `REPAIRABLE_CODES`; `cursorPosition` is an optional
non-negative integer returned with `INVALID_SQL`.

## Generated interface docs

`docs/mcp_interface.md` is **generated output, never hand-edited**. It is
produced from these schemas via `z.toJSONSchema()`:

```sh
pnpm docs:interface
```

See `scripts/generate-interface.mjs` for the generator.
