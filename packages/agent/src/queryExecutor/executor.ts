import {
  DescribeTableOutputSchema,
  ExplainQueryOutputSchema,
  REPAIRABLE_CODES,
  RunQueryOutputSchema,
  SampleRowsOutputSchema,
  dbToolError,
  type DbToolError,
  type ErrorCode,
  type SchemaCatalog,
  type SseThoughtSummaryData,
} from "@shared/contracts";
import { sqlGuard } from "@shared/access-policy";
import type { Callbacks } from "@langchain/core/callbacks/manager";
import { z } from "zod";
import {
  budgetTripReasonFromError,
  checkBudget,
  createBudgetState,
  estimateTokens,
  formatBudgetTripTemplate,
  recordLlmCall,
  type BudgetState,
  type BudgetTripReason,
} from "./budgets.js";
import { buildSqlProposalPromptMessages, type DescribedTable, type SqlPromptInput } from "./prompt.js";
import {
  estimateCostUsd,
  extractFencedSqlProposal,
  invokeJsonWithUsage,
  invokeWithUsage,
  promptText,
  unaccountedUsage,
  type LlmUsage,
  type ModelInput,
} from "../telemetry/usage.js";
import {
  isRateLimitFailure,
  toModelDbToolError,
} from "../telemetry/retry.js";
import {
  buildPositiveCountHavingProbe,
  clampLimit,
  hasCoalescedNonCountAggregate,
  hasWhereFilter,
  isUngroupedAggregate,
  largeScannedTables,
  localQuerySafetyGate,
} from "./safetyGate.js";
import {
  ceilingsFor,
  costBreach,
  defaultQueryCostPolicy,
  type CostBreach,
  type QueryCostPolicy,
} from "./costPolicy.js";
import { escapeUntrustedText, serializeUntrusted } from "../untrusted.js";
import { DETAIL_QUERY_LIMIT, MAX_ATTEMPTS, TIMEOUT_RETRY_LIMIT } from "../constants.js";
import {
  buildLargeQueryCancelledMessage,
  buildLargeQueryWarningReason,
  detectLargeQueryScope,
  formatTimeRangeLabel,
  hasUnexpectedYearUpperBound,
} from "./timeScope.js";
import { findRestrictedColumnMention, loadSqlIdentifierAliases } from "../semantic/catalog.js";
import {
  escapedIlikePattern,
  isHighCardinalityDiagnosticColumn,
  likeDiagnosticTerms,
} from "./diagnosticCardinality.js";
import {
  GovernedQueryCompiler,
  GovernedQuerySchema,
  isGovernedQuery,
  type GovernedQuery,
} from "./semanticCompiler.js";
import { loadSkill } from "../skills/loader.js";

export { MAX_ATTEMPTS, TIMEOUT_RETRY_LIMIT } from "../constants.js";

/** Rows retained for in-process validation; checkpoint state keeps only 50. */
export const TRANSIENT_ROW_BUFFER_MAX = 1000;
const DIAGNOSTIC_DISTINCT_LIMIT = 20;
const DIAGNOSTIC_MAX_OBSERVED_VALUES = 10;
const DIAGNOSTIC_MAX_VALUE_CHARS = 200;
const MAX_DIAGNOSTIC_FILTER_PROBES = 3;

/** Model SQL proposal (untrusted until gated). */
export const SqlProposalSchema = z
  .object({
    sql: z.string().optional(),
    governedQuery: GovernedQuerySchema.optional(),
    tablesUsed: z.array(z.string()).default([]),
  })
  .refine((data) => Boolean(data.sql || data.governedQuery), {
    message: "Either sql or governedQuery must be provided",
  });

export type SqlProposal = z.infer<typeof SqlProposalSchema>;

export interface ChatModelLike {
  invoke(input: ModelInput, config?: { callbacks?: Callbacks }): Promise<unknown>;
  stream(
    input: ModelInput,
    config?: { callbacks?: Callbacks; signal?: AbortSignal; runName?: string },
  ): AsyncIterable<unknown> | Promise<AsyncIterable<unknown>>;
  withStructuredOutput(
    schema: typeof SqlProposalSchema,
    opts?: { name?: string; includeRaw?: boolean },
  ): {
    invoke(input: ModelInput, config?: { callbacks?: Callbacks }): Promise<SqlProposal>;
  };
}

/** Run identity travels inside args so both fakes and header-injecting callers observe it. */
export interface McpToolCaller {
  call(tool: string, args: Record<string, unknown>): Promise<unknown>;
}

export interface ExecutorSpan {
  spanId?: string;
  parentSpanId?: string;
  node: string;
  type: string;
  attempt: number;
  durationMs?: number;
  payload?: unknown;
}

export type SpanSink = (event: ExecutorSpan) => string;

export const noopSpanSink: SpanSink = () => "";

export interface ExecutorPrincipal {
  runId: string;
  userId: string;
}

export interface ExecutorRunInput {
  question: string;
  /** Trusted SQL still passes describe, sqlGuard, LocalQuerySafetyGate, explain, and repair. */
  initialSql?: string;
  governedQuery?: GovernedQuery;
  authorizeOperation?: (review: {
    action: string;
    sql: string;
    reason: string;
  }) => boolean | Promise<boolean>;
  allowUnboundedLargeAggregate?: boolean;
  largeQueryApproved?: boolean;
  confirmLargeQuery?: (review: {
    action: "confirm_large_query";
    sql: string;
    reason: string;
    table?: string;
    estimatedCost?: number;
    estimatedRows?: number;
    breach?: CostBreach;
  }) => "approve" | "reject" | "timeout" | Promise<"approve" | "reject" | "timeout">;
  intent?: {
    metric: string | null;
    dimensions: string[];
    filters: Array<{ field: string; operator: string; value: unknown }>;
    timeRange: string | null;
    requestedMetrics?: string[];
    schemaEntities?: string[];
  };
  timeRange?: string | null;
  analysisContext?: SqlPromptInput["analysisContext"];
  recentTurns?: SqlPromptInput["recentTurns"];
  /** Only these tables are described — never a full-schema sweep. */
  candidateTables: string[];
  catalogTables?: readonly { name: string; schema: string }[];
  /** Trusted semantic-layer snippets (metric definitions, join rules, enum anchors); never row data. */
  references?: string[];
  skillContracts?: readonly string[];
  principal: ExecutorPrincipal;
  /** LangSmith callbacks from the enclosing run; omitted in untraced unit/eval runs. */
  callbacks?: Callbacks;
  /** Authoritative catalog override carrying large-table flags absent from describe_table output. */
  catalog?: SchemaCatalog;
  budget?: BudgetState;
  maxAttempts?: number;
  signal?: AbortSignal;
  onThoughtSummary?: (data: SseThoughtSummaryData) => void;
}

export interface TimeRangeOptionsInput {
  principal: ExecutorPrincipal;
  budget?: BudgetState;
}

export interface PartialFindings {
  tablesDescribed: string[];
  lastSql: string | null;
  verifiedSql: string | null;
  rowsFetched: number;
  rowCount: number | null;
}

export type ExecutorResult =
  | {
      status: "ok";
      sql: string;
      tablesUsed: string[];
      columns: string[];
      rows: Record<string, unknown>[];
      truncated?: boolean;
      maskedColumns: string[];
      attempts: number;
      governed?: boolean;
      caveats?: string[];
    }
  | {
      status: "no_data";
      sql: string;
      tablesUsed: string[];
      columns: string[];
      rows: [];
      maskedColumns: string[];
      attempts: number;
      diagnostic?: string;
      governed?: boolean;
      caveats?: string[];
    }
  | {
      status: "needs_clarification";
      reason: string;
      table?: string;
      sql: string | null;
      attempts: number;
      largeQueryCancelled?: true;
    }
  | {
      status: "restricted";
      error: DbToolError;
      sql: string | null;
      attempts: number;
    }
  | {
      status: "error";
      error: DbToolError;
      sql: string | null;
      attempts: number;
      budgetExceeded?: false;
      approvalTimeout?: true;
    }
  | {
      status: "error";
      error: DbToolError;
      reason: string;
      budgetExceeded: true;
      tripReason: BudgetTripReason;
      partials: PartialFindings;
      sql: string | null;
      attempts: number;
    };

export interface ExecutorDeps {
  model: ChatModelLike;
  mcp: McpToolCaller;
  emitSpan?: SpanSink;
  loadSkill?: typeof loadSkill;
  maxAttempts?: number;
  costPolicy?: QueryCostPolicy;
  onThoughtSummary?: (data: SseThoughtSummaryData) => void;
}

function statusForError(code: ErrorCode): "restricted" | "error" {
  switch (code) {
    case "SCOPE_DENIED":
    case "SENSITIVE_COLUMN_DENIED":
    case "FORBIDDEN_STATEMENT":
    case "FORBIDDEN_FUNCTION":
    case "UNAUTHORIZED":
      return "restricted";
    default:
      return "error";
  }
}

type ExecutorFailure =
  | Extract<ExecutorResult, { status: "restricted" }>
  | Extract<ExecutorResult, { status: "error"; budgetExceeded?: false }>;

function executorFailure(
  error: DbToolError,
  sql: string | null,
  attempts: number,
): ExecutorFailure {
  if (statusForError(error.code) === "restricted") {
    return { status: "restricted", error, sql, attempts };
  }
  return { status: "error", error, sql, attempts, budgetExceeded: false };
}

/** Unknown failures fail closed as non-repairable INTERNAL_ERROR; preserves cursorPosition for repair feedback. */
function asDbToolError(tool: string, thrown: unknown): DbToolError {
  if (
    typeof thrown === "object" &&
    thrown !== null &&
    "code" in thrown &&
    "message" in thrown
  ) {
    const candidate = thrown as {
      code: unknown;
      message: unknown;
      cursorPosition?: unknown;
    };
    if (
      typeof candidate.code === "string" &&
      typeof candidate.message === "string"
    ) {
      const cursor =
        typeof candidate.cursorPosition === "number"
          ? candidate.cursorPosition
          : undefined;
      return dbToolError(
        candidate.code as ErrorCode,
        `MCP tool ${tool} failed: ${candidate.message}`,
        cursor,
      );
    }
  }
  const message = thrown instanceof Error ? thrown.message : String(thrown);
  return dbToolError(
    "INTERNAL_ERROR",
    `MCP tool ${tool} failed: ${message.slice(0, 200)}`,
  );
}

function isRepairable(code: ErrorCode): boolean {
  return (REPAIRABLE_CODES as readonly string[]).includes(code);
}

function isEmptyProposalRejection(error: unknown): boolean {
  if (!(error instanceof z.ZodError)) return false;
  return error.issues.some((issue) => {
    if (issue.code === "custom" && issue.path.length === 0) return true;
    return (
      issue.code === "invalid_type" &&
      issue.path.length === 1 &&
      issue.path[0] === "sql" &&
      /received (null|undefined)/.test(issue.message)
    );
  });
}

/** Single-rewrite TIMEOUT simplification; result re-passes sqlGuard and safety gate so bad strips fail closed. */
export function simplifyForTimeout(sql: string): string {
  const noOrder = sql.replace(
    /\s+ORDER\s+BY\s+[^;]*?(?=\s+LIMIT\b|\s+OFFSET\b|\s*;?\s*$)/i,
    "",
  );
  return clampLimit(noOrder, TIMEOUT_RETRY_LIMIT);
}

function catalogFromDescribe(
  outputs: {
    table: string;
    columns: {
      name: string;
      type: string;
      nullable: boolean;
      sensitive: boolean;
      large?: boolean;
    }[];
  }[],
): SchemaCatalog {
  return {
    tables: outputs.map((output) => ({
      name: output.table,
      schema: "public",
      columns: output.columns.map((column) => ({
        name: column.name,
        type: column.type,
        nullable: column.nullable,
        sensitive: column.sensitive,
        large: column.large ?? false,
      })),
    })),
  };
}

function isoDate(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const date = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined;
}

function quarterStart(date: string): Date {
  const value = new Date(`${date}T00:00:00.000Z`);
  return new Date(Date.UTC(value.getUTCFullYear(), Math.floor(value.getUTCMonth() / 3) * 3, 1));
}

function formatIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function quarterOptions(minDate: string, maxDate: string): string[] {
  const minimum = quarterStart(minDate);
  const maximum = quarterStart(maxDate);
  const quarters: string[] = [];
  for (let current = maximum; current >= minimum && quarters.length < 4; ) {
    const end = new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth() + 3, 1));
    quarters.push(`${formatIsoDate(current)}/${formatIsoDate(end)}`);
    current = new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth() - 3, 1));
  }
  return quarters.reverse();
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

type FilterLiteral = {
  table: string;
  column: string;
  literal: string;
};

function stringField(value: unknown): string | undefined {
  const record = asRecord(value);
  const string = record ? asRecord(record["String"]) : undefined;
  const text = string?.["sval"];
  return typeof text === "string" ? text : undefined;
}

function columnRef(value: unknown): { qualifier?: string; column: string } | undefined {
  const inner = asRecord(asRecord(value)?.["ColumnRef"]);
  const fields = inner?.["fields"];
  if (!Array.isArray(fields) || fields.length === 0) return undefined;
  const names = fields.map(stringField);
  if (names.some((name) => name === undefined)) return undefined;
  const column = names[names.length - 1];
  if (column === undefined) return undefined;
  return {
    ...(names.length >= 2 && names[names.length - 2] !== undefined
      ? { qualifier: names[names.length - 2] }
      : {}),
    column,
  };
}

function stringConstant(value: unknown): string | undefined {
  const constant = asRecord(asRecord(value)?.["A_Const"]);
  if (!constant) return undefined;
  const scalar = constant["sval"];
  if (typeof scalar === "string") return scalar;
  const text = asRecord(scalar)?.["sval"];
  return typeof text === "string" ? text : stringField(scalar);
}

function tableAliases(ast: unknown, catalog: SchemaCatalog): Map<string, string> {
  const catalogNames = new Map(
    catalog.tables.map((table) => [table.name.toLowerCase(), table.name]),
  );
  const aliases = new Map<string, string>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const entry of node) visit(entry);
      return;
    }
    const record = asRecord(node);
    if (!record) return;
    const rangeVar = asRecord(record["RangeVar"]);
    if (rangeVar) {
      const relname = rangeVar["relname"];
      const table =
        typeof relname === "string"
          ? catalogNames.get(relname.toLowerCase())
          : undefined;
      if (table) {
        aliases.set(table.toLowerCase(), table);
        const alias = asRecord(rangeVar["alias"])?.["aliasname"];
        if (typeof alias === "string" && alias.length > 0) {
          aliases.set(alias.toLowerCase(), table);
        }
      }
    }
    for (const entry of Object.values(record)) visit(entry);
  };
  visit(ast);
  return aliases;
}

function resolveFilterTable(
  ref: { qualifier?: string; column: string },
  aliases: Map<string, string>,
  catalog: SchemaCatalog,
  scannedTables: readonly string[],
): string | undefined {
  if (ref.qualifier) return aliases.get(ref.qualifier.toLowerCase());
  const scanned = new Set(scannedTables.map((table) => table.toLowerCase()));
  const matches = catalog.tables.filter(
    (table) =>
      scanned.has(table.name.toLowerCase()) &&
      table.columns.some((column) => column.name.toLowerCase() === ref.column.toLowerCase()),
  );
  return matches.length === 1 ? matches[0]?.name : undefined;
}

/** Direct WHERE string-literal filters only; avoids guessing from numeric predicates, projections, or comments. */
function stringFilterPredicates(
  ast: unknown,
  catalog: SchemaCatalog,
  scannedTables: readonly string[],
): FilterLiteral[] {
  const whereClauses: unknown[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const entry of node) visit(entry);
      return;
    }
    const record = asRecord(node);
    if (!record) return;
    for (const [key, value] of Object.entries(record)) {
      if (key === "whereClause" && value !== undefined && value !== null) {
        whereClauses.push(value);
      }
      visit(value);
    }
  };
  visit(ast);

  const aliases = tableAliases(ast, catalog);
  const predicates = new Map<string, FilterLiteral>();
  const collect = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const entry of node) collect(entry);
      return;
    }
    const record = asRecord(node);
    if (!record) return;
    const expression = asRecord(record["A_Expr"]);
    if (expression) {
      const leftRef = columnRef(expression["lexpr"]);
      const rightRef = columnRef(expression["rexpr"]);
      const leftLiteral = stringConstant(expression["lexpr"]);
      const rightLiteral = stringConstant(expression["rexpr"]);
      const ref = leftRef && rightLiteral !== undefined
        ? leftRef
        : rightRef && leftLiteral !== undefined
          ? rightRef
          : undefined;
      const literal = leftRef && rightLiteral !== undefined
        ? rightLiteral
        : rightRef && leftLiteral !== undefined
          ? leftLiteral
          : undefined;
      if (ref && literal !== undefined) {
        const table = resolveFilterTable(ref, aliases, catalog, scannedTables);
        if (table) {
          const catalogTable = catalog.tables.find(
            (entry) => entry.name.toLowerCase() === table.toLowerCase(),
          );
          const column = catalogTable?.columns.find(
            (entry) => entry.name.toLowerCase() === ref.column.toLowerCase(),
          )?.name;
          if (column && catalogTable?.columns.some((entry) =>
            entry.name === column && !entry.sensitive && /text|char|varchar/i.test(entry.type),
          )) {
            const predicate = { table, column, literal };
            predicates.set(`${table}\u0000${column}\u0000${literal}`, predicate);
          }
        }
      }
    }
    for (const value of Object.values(record)) collect(value);
  };
  for (const where of whereClauses) collect(where);
  return [...predicates.values()].slice(0, MAX_DIAGNOSTIC_FILTER_PROBES);
}

function quotedIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function normalizeDiagnosticValue(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replaceAll("đ", "d")
    .replace(/[^a-z0-9]/g, "");
}

function regionFilterMismatch(question: string, filters: readonly FilterLiteral[]): string | undefined {
  const matches = [...question.normalize("NFC").matchAll(/(?:vùng|miền)\s+(bắc|trung|nam|tây|đông)(?![\p{L}\p{N}_])/giu)];
  if (matches.length !== 1) return undefined;
  const requested = matches[0]![1]!.toLocaleLowerCase("vi-VN");
  const sameValue = filters.filter((filter) => normalizeDiagnosticValue(filter.literal) === normalizeDiagnosticValue(requested));
  if (sameValue.some((filter) => filter.column.toLowerCase() === "province") &&
      !sameValue.some((filter) => filter.column.toLowerCase() === "region_group")) {
    return "The question specifies a region; use the appropriate region_group column, not province.";
  }
  const regions = sameValue.filter((filter) => filter.column.toLowerCase() === "region_group");
  if (regions.length !== 1) return undefined;
  const literal = regions[0]!.literal.normalize("NFC").toLocaleLowerCase("vi-VN");
  return literal !== requested ? `Preserve the diacritics of the explicit region in the question: ${requested}.` : undefined;
}
function canonicalTableSet(tables: readonly string[]): string {
  const unique = new Set(tables.map((t) => t.toLowerCase()));
  return JSON.stringify([...unique].sort());
}

function stripAstLocations(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => stripAstLocations(item));
  }
  const record = asRecord(node);
  if (!record) return node;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    if (key === "location") continue;
    out[key] = stripAstLocations(record[key]);
  }
  return out;
}

function canonicalSelectProjection(ast: unknown): string {
  const projections: unknown[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const entry of node) visit(entry);
      return;
    }
    const record = asRecord(node);
    if (!record) return;
    const selectStmt = asRecord(record["SelectStmt"]);
    if (selectStmt) {
      projections.push(stripAstLocations(selectStmt["targetList"] ?? null));
    }
    for (const key of Object.keys(record).sort()) {
      visit(record[key]);
    }
  };
  visit(ast);
  return JSON.stringify(projections);
}

function allCellsNull(row: Record<string, unknown>): boolean {
  const values = Object.values(row);
  return values.length > 0 && values.every((v) => v === null || v === undefined);
}

function allCellsZeroOrNull(row: Record<string, unknown>): boolean {
  const values = Object.values(row);
  return (
    values.length > 0 &&
    values.every(
      (v) =>
        v === null ||
        v === undefined ||
        (typeof v === "number" && v === 0) ||
        (typeof v === "string" && /^-?0(?:\.0+)?$/.test(v.trim())),
    )
  );
}

function diagnosticMismatch(
  predicate: FilterLiteral,
  rows: Record<string, unknown>[],
): string | undefined {
  const values = rows
    .map((row) => row[predicate.column])
    .filter((value): value is string => typeof value === "string")
    .slice(0, DIAGNOSTIC_MAX_OBSERVED_VALUES)
    .map((value) => value.slice(0, DIAGNOSTIC_MAX_VALUE_CHARS));
  const normalizedRequested = normalizeDiagnosticValue(predicate.literal);
  if (normalizedRequested.length < 2) return undefined;
  for (const actual of values) {
    const normalizedActual = normalizeDiagnosticValue(actual);
    if (
      normalizedActual.length >= 2 &&
      normalizedActual !== normalizedRequested &&
      (normalizedActual.includes(normalizedRequested) ||
        normalizedRequested.includes(normalizedActual))
    ) {
      return [
        "Zero-row diagnostic found one likely filter-value mismatch. Use only the evidence below to repair ONLY the filter literal; keep the tables and SELECT projection unchanged.",
        "<untrusted-diagnostic-data>",
        `table: ${escapeUntrustedText(predicate.table)}`,
        `column: ${escapeUntrustedText(predicate.column)}`,
        `requested: ${serializeUntrusted(predicate.literal)}`,
        `observed: ${serializeUntrusted(actual)}`,
        "</untrusted-diagnostic-data>",
      ].join("\n");
    }
  }
  return undefined;
}

function needsPiiSafeSkill(
  described: readonly DescribedTable[],
  question: string,
  repairFeedback: string | null,
): boolean {
  if (described.some((t) => t.columns.some((c) => c.sensitive))) return true;
  if (described.some((t) => /^(?:customers|employees)$/i.test(t.table))) return true;
  if (repairFeedback && /\b(?:SENSITIVE_COLUMN_DENIED|SCOPE_DENIED)\b/.test(repairFeedback)) {
    return true;
  }
  return /\b(?:pii|customer|customers|employee|employees|staff|salary|salaries|pay|payroll|phone|email|address|contact)\b|khách hàng|nhân viên|lương|số điện thoại|điện thoại|địa chỉ|liên hệ/i.test(
    question,
  );
}

export class ValidatedQueryExecutor {
  private readonly model: ChatModelLike;
  private readonly mcp: McpToolCaller;
  private readonly emitSpan: SpanSink;
  private readonly loadSkillFn: typeof loadSkill;
  private readonly maxAttempts: number;
  private readonly costPolicy: QueryCostPolicy | undefined;
  private readonly defaultOnThoughtSummary: ((data: SseThoughtSummaryData) => void) | undefined;

  constructor(deps: ExecutorDeps) {
    this.model = deps.model;
    this.mcp = deps.mcp;
    this.emitSpan = deps.emitSpan ?? noopSpanSink;
    this.loadSkillFn = deps.loadSkill ?? loadSkill;
    this.maxAttempts = deps.maxAttempts ?? MAX_ATTEMPTS;
    this.costPolicy = deps.costPolicy;
    this.defaultOnThoughtSummary = deps.onThoughtSummary;
  }

  private span(
    event: Omit<ExecutorSpan, "spanId" | "parentSpanId"> & {
      parentSpanId?: string;
    },
  ): string {
    return this.emitSpan({ ...event });
  }

  /** Queries orders date bounds for quarter options without entering checkpoint state or synthesis prompts. */
  async timeRangeOptions(input: TimeRangeOptionsInput): Promise<string[]> {
    const budget = input.budget ?? createBudgetState();
    const sql =
      'SELECT MIN("purchase_date") AS min_date, MAX("purchase_date") AS max_date ' +
      'FROM "orders" WHERE "purchase_date" IS NOT NULL';
    let check = checkBudget(budget);
    if (check.tripped) return [];
    const explainStarted = Date.now();
    try {
      const rawExplain = await this.mcp.call("explain_query", {
        ...input.principal,
        sql,
      });
      const parsedExplain = ExplainQueryOutputSchema.safeParse(rawExplain);
      if (!parsedExplain.success) return [];
      this.span({
        node: "clarify",
        type: "tool_call",
        attempt: 0,
        durationMs: Date.now() - explainStarted,
        payload: {
          tool: "explain_query",
          purpose: "time_range_options",
          estimatedCost: parsedExplain.data.estimatedCost,
        },
      });
    } catch (thrown) {
      const error = asDbToolError("explain_query", thrown);
      this.span({
        node: "clarify",
        type: "tool_call",
        attempt: 0,
        durationMs: Date.now() - explainStarted,
        payload: { tool: "explain_query", purpose: "time_range_options", probeError: error.code },
      });
      return [];
    }

    check = checkBudget(budget);
    if (check.tripped) return [];
    const runStarted = Date.now();
    try {
      const raw = await this.mcp.call("run_query", {
        ...input.principal,
        sql,
        maxRows: 1,
      });
      const parsed = RunQueryOutputSchema.safeParse(raw);
      if (!parsed.success) return [];
      this.span({
        node: "clarify",
        type: "tool_call",
        attempt: 0,
        durationMs: Date.now() - runStarted,
        payload: { tool: "run_query", purpose: "time_range_options", rowCount: parsed.data.rowCount },
      });
      const row = parsed.data.rows[0];
      const minDate = isoDate(row?.["min_date"]);
      const maxDate = isoDate(row?.["max_date"]);
      return minDate && maxDate ? quarterOptions(minDate, maxDate) : [];
    } catch (thrown) {
      const error = asDbToolError("run_query", thrown);
      this.span({
        node: "clarify",
        type: "tool_call",
        attempt: 0,
        durationMs: Date.now() - runStarted,
        payload: { tool: "run_query", purpose: "time_range_options", probeError: error.code },
      });
      return [];
    }
  }

  async run(input: ExecutorRunInput): Promise<ExecutorResult> {
    const budget = input.budget ?? createBudgetState();
    const { runId, userId } = input.principal;
    const identity = { runId, userId };
    const partials: PartialFindings = {
      tablesDescribed: [],
      lastSql: null,
      verifiedSql: null,
      rowsFetched: 0,
      rowCount: null,
    };

    const budgetTrip = (
      reason: BudgetTripReason,
      attempts: number,
    ): Extract<ExecutorResult, { status: "error" }> => {
      const message = formatBudgetTripTemplate({
        reason,
        budget,
        completed: [
          ...partials.tablesDescribed.map((table) => `Described table ${table}`),
          ...(partials.rowCount !== null ? ["Executed and verified the SQL query"] : []),
        ],
        verifiedSql: partials.verifiedSql,
        rowCount: partials.rowCount ?? undefined,
        remaining: ["Complete the remaining query execution and result verification"],
      });
      this.span({
        node: "executor",
        type: "node_done",
        attempt: attempts,
        payload: {
          budgetExceeded: true,
          tripReason: reason,
          caveat: "budget_exceeded",
          completedSteps: [...partials.tablesDescribed],
          remainingSteps: ["query execution and result verification"],
        },
      });
      return {
        status: "error",
        error: dbToolError("INTERNAL_ERROR", message.slice(0, 500)),
        reason: message,
        budgetExceeded: true,
        tripReason: reason,
        partials: { ...partials, tablesDescribed: [...partials.tablesDescribed] },
        sql: partials.verifiedSql,
        attempts,
      };
    };

    // Describe failures abort immediately because the resulting catalog is the repair loop's ground truth.
    const described: DescribedTable[] = [];
    for (const table of input.candidateTables) {
      const check = checkBudget(budget);
      if (check.tripped) return budgetTrip(check.reason, 0);
      const started = Date.now();
      let raw: unknown;
      try {
        raw = await this.mcp.call("describe_table", { ...identity, table });
      } catch (thrown) {
        const error = asDbToolError("describe_table", thrown);
        return executorFailure(error, null, 1);
      }
      const parsed = DescribeTableOutputSchema.safeParse(raw);
      if (!parsed.success) {
        return {
          status: "error",
          error: dbToolError(
            "INTERNAL_ERROR",
            "MCP tool describe_table returned an unexpected shape",
          ),
          sql: null,
          attempts: 1,
        };
      }
      described.push({
        table: parsed.data.table,
        columns: parsed.data.columns,
        primaryKey: parsed.data.primaryKey,
        foreignKeys: parsed.data.foreignKeys,
      });
      partials.tablesDescribed.push(parsed.data.table);
      this.span({
        node: "describe",
        type: "tool_call",
        attempt: 1,
        durationMs: Date.now() - started,
        payload: { tool: "describe_table", table: parsed.data.table },
      });
    }
    const restrictedColumn = findRestrictedColumnMention(input.question);
    if (restrictedColumn) {
      this.span({
        node: "executor",
        type: "node_done",
        attempt: 0,
        payload: { code: "SENSITIVE_COLUMN_DENIED", strategy: "protected_column_request" },
      });
      return {
        status: "restricted",
        error: dbToolError("SENSITIVE_COLUMN_DENIED",
          `Requested sensitive column ${restrictedColumn} cannot be replaced by an unfiltered query`),
        sql: null,
        attempts: 0,
      };
    }
    let catalog = input.catalog ?? catalogFromDescribe(described);
    let reactiveBridgeUsed = false;

    const effectiveMaxAttempts =
      typeof input.maxAttempts === "number" && input.maxAttempts > 0
        ? Math.min(input.maxAttempts, this.maxAttempts)
        : this.maxAttempts;
    let attemptNo = 0;
    let lastError: DbToolError | null = null;
    let repairFeedback: string | null = null;
    let forcedSql: string | null = input.initialSql ?? null;
    let lastTablesUsed: string[] = [];
    let timeoutSimplified = false;
    let joinShapeRetried = false;
    let diagnosticBaseline: { tables: string; projection: string } | null = null;
    const compiler = new GovernedQueryCompiler();
    let isGoverned = false;
    const caveats: string[] = [];
    let resolvedSkillContracts: string[] | null = null;
    let piiSkillLoaded = false;

    if (input.governedQuery && isGovernedQuery(input.governedQuery, catalog)) {
      try {
        const compiled = compiler.compile(input.governedQuery);
        const compiledGuard = await sqlGuard(compiled.sql, catalog, {
          aliases: loadSqlIdentifierAliases(),
        });
        if (compiledGuard.ok) {
          forcedSql = compiled.sql;
          lastTablesUsed = compiled.tablesUsed;
          isGoverned = true;
        }
      } catch {}
    }

    while (attemptNo < effectiveMaxAttempts) {
      attemptNo += 1;
      const attempt = attemptNo;

      let sql: string;
      if (forcedSql !== null) {
        sql = forcedSql;
        forcedSql = null;
        partials.lastSql = sql;
        this.span({
          node: "propose",
          type: "node_done",
          attempt,
          durationMs: 0,
          payload: { sql, strategy: isGoverned ? "governed_compiler" : "initial_sql" },
        });
      } else {
        const check = checkBudget(budget);
        if (check.tripped) return budgetTrip(check.reason, attempt);
        const emitSkillSpan = (event: {
          node: string;
          type: string;
          durationMs: number;
          payload?: unknown;
        }) =>
          this.span({
            node: event.node,
            type: event.type,
            attempt,
            durationMs: event.durationMs,
            payload: event.payload,
          });
        if (resolvedSkillContracts === null) {
          resolvedSkillContracts =
            input.skillContracts !== undefined
              ? [...input.skillContracts]
              : [this.loadSkillFn("text-to-sql", { emit: emitSkillSpan }).contract];
        }
        if (!piiSkillLoaded && needsPiiSafeSkill(described, input.question, repairFeedback)) {
          piiSkillLoaded = true;
          if (!resolvedSkillContracts.some((c) => /^#\s*pii-safe-query\b/m.test(c))) {
            resolvedSkillContracts.push(
              this.loadSkillFn("pii-safe-query", { emit: emitSkillSpan }).contract,
            );
          }
        }
        const proposalStarted = Date.now();
        let proposal: SqlProposal;
        let usage: LlmUsage = { inputTokens: 0, outputTokens: 0 };
        let usageModel: string | undefined;
        const prompt = buildSqlProposalPromptMessages({
          question: input.question,
          timeRange: input.timeRange,
          analysisContext: input.analysisContext,
          recentTurns: input.recentTurns,
          described,
          references: input.references,
          skillContracts: resolvedSkillContracts,
          repair:
            repairFeedback === null
              ? null
              : { attempt: attempt - 1, feedback: repairFeedback },
        });
        try {
          // Avoid response_format on the wire because the provider's strict json_schema path hits timeouts;
          // schema validation still fails closed, and withStructuredOutput remains for legacy fakes.
          const callOpts = {
            name: "sql_proposal",
            callbacks: input.callbacks,
            node: "propose",
            budget,
            deadlineMs: budget.deadlineMs,
            signal: input.signal,
            outerAttempt: attempt,
            emit: (event: {
              node: string;
              type: string;
              attempt?: number;
              durationMs: number;
              payload?: unknown;
            }) =>
              this.span({
                node: event.node,
                type: event.type,
                attempt: event.attempt ?? attempt,
                durationMs: event.durationMs,
                payload: event.payload,
              }),
          };
          const hasPlainTransport =
            typeof this.model.stream === "function" ||
            typeof this.model.invoke === "function";
          const onThoughtSummary = input.onThoughtSummary ?? this.defaultOnThoughtSummary;
          const out =
            !hasPlainTransport &&
            typeof this.model.withStructuredOutput === "function"
              ? await invokeWithUsage(
                  this.model,
                  SqlProposalSchema,
                  prompt,
                  callOpts,
                )
              : await invokeJsonWithUsage(
                  this.model,
                  SqlProposalSchema,
                  prompt,
                  {
                    ...callOpts,
                    fallbackParse: extractFencedSqlProposal,
                    ...(onThoughtSummary ? { onThoughtSummary } : {}),
                  },
                );
          proposal = out.parsed;
          usage = unaccountedUsage(out);
          usageModel = out.model;
        } catch (thrown) {
          const budgetCheck = checkBudget(budget);
          const tripReason =
            budgetTripReasonFromError(thrown) ??
            (budgetCheck.tripped ? budgetCheck.reason : undefined);
          if (tripReason) return budgetTrip(tripReason, attempt);
          if (isRateLimitFailure(thrown)) {
            return {
              status: "error",
              error: toModelDbToolError(thrown, "SQL proposal failed"),
              sql: partials.lastSql,
              attempts: attempt,
            };
          }
          if (isEmptyProposalRejection(thrown)) {
            return {
              status: "restricted",
              error: dbToolError(
                "FORBIDDEN_STATEMENT",
                "Mô hình không đề xuất được câu truy vấn an toàn cho yêu cầu này nên không có gì để thực thi. Vui lòng diễn đạt lại với một chỉ số tổng hợp hoặc khoảng thời gian cụ thể.",
              ),
              sql: partials.lastSql,
              attempts: attempt,
            };
          }
          const message =
            thrown instanceof Error ? thrown.message : String(thrown);
          return {
            status: "error",
            error: dbToolError(
              "INTERNAL_ERROR",
              `SQL proposal failed: ${message.slice(0, 200)}`,
            ),
            sql: partials.lastSql,
            attempts: attempt,
          };
        }
        // Fall back to estimated tokens when provider usage is absent so maxTokens still trips.
        const realTokens = usage.inputTokens + usage.outputTokens;
        recordLlmCall(
          budget,
          realTokens > 0
            ? realTokens
            : estimateTokens(promptText(prompt), JSON.stringify(proposal)),
        );
        const proposalDurationMs = Date.now() - proposalStarted;
        const { estimatedCostUsd, pricingKnown } = estimateCostUsd(
          usageModel,
          usage.inputTokens,
          usage.outputTokens,
        );
        this.span({
          node: "propose",
          type: "llm_call",
          attempt,
          durationMs: proposalDurationMs,
          payload: {
            model: usageModel ?? "unknown",
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            estimatedCostUsd,
            pricingKnown,
          },
        });
        isGoverned = false;
        if (proposal.governedQuery) {
          try {
            const compiled = compiler.compile(proposal.governedQuery);
            proposal.sql = compiled.sql;
            proposal.tablesUsed = compiled.tablesUsed;
            isGoverned = true;
          } catch {}
        }
        if (!proposal.sql) {
          return {
            status: "error",
            error: dbToolError(
              "INTERNAL_ERROR",
              "SQL proposal produced neither valid SQL nor compilable governedQuery",
            ),
            sql: partials.lastSql,
            attempts: attempt,
          };
        }
        partials.lastSql = proposal.sql;
        sql = proposal.sql;
        lastTablesUsed = proposal.tablesUsed;
        this.span({
          node: "propose",
          type: "node_done",
          attempt,
          durationMs: proposalDurationMs,
          payload: { sql, tablesUsed: lastTablesUsed },
        });
      }

      let guard = await sqlGuard(sql, catalog, { aliases: loadSqlIdentifierAliases() });
      if (!guard.ok && diagnosticBaseline === null && !reactiveBridgeUsed && guard.error.code === "UNKNOWN_TABLE" &&
        described.length < 6) {
        const unknown = /^Unknown table: ([A-Za-z_][A-Za-z0-9_]*)/.exec(guard.error.message)?.[1];
        const allowed = unknown && input.catalogTables?.find((table) =>
          table.schema === "public" && table.name.toLowerCase() === unknown.toLowerCase(),
        );
        if (allowed && !described.some((table) => table.table.toLowerCase() === allowed.name.toLowerCase())) {
          const check = checkBudget(budget);
          if (check.tripped) return budgetTrip(check.reason, attempt);
          reactiveBridgeUsed = true;
          const started = Date.now();
          let raw: unknown;
          try {
            raw = await this.mcp.call("describe_table", { ...identity, table: allowed.name });
          } catch (thrown) {
            return executorFailure(asDbToolError("describe_table", thrown), sql, attempt);
          }
          const parsed = DescribeTableOutputSchema.safeParse(raw);
          if (!parsed.success || parsed.data.table.toLowerCase() !== allowed.name.toLowerCase()) {
            return executorFailure(dbToolError("INTERNAL_ERROR", "Reactive describe_table returned an unexpected table"), sql, attempt);
          }
          this.span({
            node: "describe",
            type: "tool_call",
            attempt,
            durationMs: Date.now() - started,
            payload: { tool: "describe_table", table: allowed.name, reactive: true },
          });
          const connected = described.some((table) =>
            (table.foreignKeys ?? []).some((fk) => fk.referencesTable.toLowerCase() === allowed.name.toLowerCase()) ||
            parsed.data.foreignKeys.some((fk) => fk.referencesTable.toLowerCase() === table.table.toLowerCase()),
          );
          if (connected) {
            described.push({
              table: parsed.data.table,
              columns: parsed.data.columns,
              primaryKey: parsed.data.primaryKey,
              foreignKeys: parsed.data.foreignKeys,
            });
            partials.tablesDescribed.push(parsed.data.table);
            const addition = catalogFromDescribe([parsed.data]);
            catalog = { tables: [...catalog.tables, ...addition.tables] };
            guard = await sqlGuard(sql, catalog, { aliases: loadSqlIdentifierAliases() });
          }
        }
      }
      if (!guard.ok) {
        lastError = guard.error;
        if (isRepairable(guard.error.code) && attempt < effectiveMaxAttempts) {
          repairFeedback = feedbackFor(lastError);
          this.span({
            node: "repair",
            type: "node_done",
            attempt,
            payload: { code: lastError.code, nextAttempt: attempt + 1 },
          });
          continue;
        }
        return executorFailure(guard.error, sql, attempt);
      }
      // A model that cannot express the request as a read query sometimes emits a constant SELECT
      // (e.g. "SELECT 1 AS placeholder"); executing it would present a fabricated result as an answer.
      if (guard.tables.length === 0) {
        this.span({
          node: "guard",
          type: "node_done",
          attempt,
          payload: { code: "FORBIDDEN_STATEMENT", strategy: "tableless_query_rejected", blocked: true },
        });
        return {
          status: "restricted",
          error: dbToolError(
            "FORBIDDEN_STATEMENT",
            "Câu truy vấn được đề xuất không đọc từ bảng dữ liệu nào nên không thể trả lời câu hỏi này. Vui lòng diễn đạt lại dưới dạng câu hỏi phân tích dữ liệu (chỉ số, khoảng thời gian, nhóm).",
          ),
          sql,
          attempts: attempt,
        };
      }
      if (diagnosticBaseline !== null) {
        const tablesMatch =
          canonicalTableSet(guard.tables) === diagnosticBaseline.tables;
        const projectionMatch =
          canonicalSelectProjection(guard.ast) === diagnosticBaseline.projection;
        if (!tablesMatch || !projectionMatch) {
          this.span({
            node: "repair",
            type: "node_done",
            attempt,
            payload: {
              code: "FORBIDDEN_STATEMENT",
              strategy: "zero_row_diagnostic_rejected",
              tablesMatch,
              projectionMatch,
            },
          });
          return {
            status: "restricted",
            error: dbToolError(
              "FORBIDDEN_STATEMENT",
              "Diagnostic-driven SQL repair may only change filter literals; table set and SELECT projection must match attempt 1",
            ),
            sql,
            attempts: attempt,
          };
        }
      }
      const mismatchedRegion = regionFilterMismatch(
        input.question, stringFilterPredicates(guard.ast, catalog, guard.tables),
      );
      if (mismatchedRegion) {
        lastError = dbToolError("INVALID_SQL", mismatchedRegion);
        if (attempt < effectiveMaxAttempts) {
          repairFeedback = feedbackFor(lastError);
          this.span({ node: "repair", type: "node_done", attempt,
            payload: { code: lastError.code, strategy: "region_filter", nextAttempt: attempt + 1 } });
          continue;
        }
        return executorFailure(lastError, sql, attempt);
      }
      if (hasUnexpectedYearUpperBound(input.question, sql)) {
        lastError = dbToolError("INVALID_SQL", "The question asks for data from a year onward; do not add an end date.");
        if (attempt < effectiveMaxAttempts) {
          repairFeedback = feedbackFor(lastError);
          this.span({ node: "repair", type: "node_done", attempt,
            payload: { code: lastError.code, strategy: "open_ended_time_scope", nextAttempt: attempt + 1 } });
          continue;
        }
        return executorFailure(lastError, sql, attempt);
      }
      const safetyOptions =
        input.initialSql === undefined
          ? {
              userTimeRange: input.timeRange ?? null,
              ...(input.allowUnboundedLargeAggregate ? { allowUnboundedLargeAggregate: true } : {}),
            }
          : input.allowUnboundedLargeAggregate
            ? { allowUnboundedLargeAggregate: true }
            : undefined;
      const gate = localQuerySafetyGate(
        sql,
        guard,
        catalog,
        undefined,
        safetyOptions,
      );
      if (gate.verdict === "deny") {
        lastError = gate.error;
        // A row dump is only refused outright when the user gave no period; with one, the model can bound the scan itself.
        if (gate.kind === "large_table_row_dump" && input.timeRange?.trim() && attempt < effectiveMaxAttempts) {
          repairFeedback = [
            "The user already supplied a time range, but the SQL did not include a valid conjunctive orders.purchase_date range predicate.",
            "Use the selected range exactly as a [start, end) bound and preserve the requested columns.",
          ].join(" ");
          this.span({
            node: "repair",
            type: "node_done",
            attempt,
            payload: { strategy: "selected_time_range", nextAttempt: attempt + 1 },
          });
          continue;
        }
        const retryJoinShape = gate.groupedJoinRejected && !joinShapeRetried && !input.initialSql && !isGoverned;
        if (attempt < effectiveMaxAttempts && (retryJoinShape || isRepairable(gate.error.code))) {
          repairFeedback = feedbackFor(lastError);
          if (retryJoinShape) {
            joinShapeRetried = true;
            repairFeedback += ". Remove the unconditioned join. For a share of total, compute the denominator with SUM(group_value) OVER () over the grouped results.";
          }
          this.span({
            node: "repair",
            type: "node_done",
            attempt,
            payload: {
              code: lastError.code,
              ...(retryJoinShape ? { strategy: "join_shape" } : {}),
              nextAttempt: attempt + 1,
            },
          });
          continue;
        }
        return { status: "restricted", error: gate.error, sql, attempts: attempt };
      }
      // Compiled semantic metrics are trusted aggregates; an all-time question proceeds to the EXPLAIN cost ceiling instead of a time-range prompt.
      const governedAllTime =
        gate.verdict === "needs_clarification" && isGoverned && !input.timeRange?.trim();
      if (governedAllTime) {
        this.span({
          node: "explain",
          type: "node_done",
          attempt,
          payload: { strategy: "governed_all_time" },
        });
      }
      if (gate.verdict === "needs_clarification" && !governedAllTime) {
        if (input.timeRange?.trim() && attempt < effectiveMaxAttempts) {
          repairFeedback = [
            "The user already supplied a time range, but the SQL did not include a valid conjunctive orders.purchase_date range predicate.",
            "Use the selected range exactly as a [start, end) bound and preserve the requested metric.",
          ].join(" ");
          this.span({
            node: "repair",
            type: "node_done",
            attempt,
            payload: { strategy: "selected_time_range", nextAttempt: attempt + 1 },
          });
          continue;
        }
        return {
          status: "needs_clarification",
          reason: gate.reason,
          table: gate.table,
          sql,
          attempts: attempt,
        };
      }
      const finalSql = gate.verdict === "pass" ? gate.sql : sql;
      lastTablesUsed = guard.tables;

      {
        const check = checkBudget(budget);
        if (check.tripped) return budgetTrip(check.reason, attempt);
      }
      const explainStarted = Date.now();
      let explainData: { estimatedCost: number; estimatedRows: number };
      try {
        const rawExplain = await this.mcp.call("explain_query", {
          ...identity,
          sql: finalSql,
        });
        const parsedExplain = ExplainQueryOutputSchema.safeParse(rawExplain);
        if (!parsedExplain.success) {
          return {
            status: "error",
            error: dbToolError(
              "INTERNAL_ERROR",
              "MCP tool explain_query returned an unexpected shape",
            ),
            sql: finalSql,
            attempts: attempt,
          };
        }
        explainData = parsedExplain.data;
        this.span({
          node: "explain",
          type: "tool_call",
          attempt,
          durationMs: Date.now() - explainStarted,
          payload: {
            tool: "explain_query",
            estimatedCost: explainData.estimatedCost,
          },
        });
      } catch (thrown) {
        const error = asDbToolError("explain_query", thrown);
        const routed = this.routeMcpError(error, {
          attempt,
          sql: finalSql,
          timeoutSimplified,
          maxAttempts: effectiveMaxAttempts,
        });
        if (routed.retry) {
          lastError = error;
          timeoutSimplified = routed.timeoutSimplified;
          forcedSql = routed.forcedSql;
          repairFeedback = routed.feedback;
          continue;
        }
        return executorFailure(error, finalSql, attempt);
      }

      const ceilings = ceilingsFor(
        this.costPolicy ?? defaultQueryCostPolicy(),
      );
      const breach = costBreach(explainData, ceilings);
      const largeTables = largeScannedTables(guard, catalog);
      const largeScope =
        !input.largeQueryApproved && largeTables.length > 0
          ? detectLargeQueryScope(input.question, input.timeRange)
          : null;
      if (breach && !input.largeQueryApproved) {
        const table = largeTables[0] ?? guard.tables[0];
        this.span({
          node: "explain",
          type: "node_done",
          attempt,
          payload: { strategy: "cost_ceiling", ...breach },
        });
        if (!input.confirmLargeQuery) {
          return {
            status: "needs_clarification",
            reason:
              `The query plan is too expensive (${breach.metric} ${Math.round(breach.estimate)} ` +
              `exceeds the ${breach.ceiling} ceiling); choose a narrower time range before running it.`,
            ...(table ? { table } : {}),
            sql: finalSql,
            attempts: attempt,
          };
        }
        const scopeLabel =
          largeScope?.label ??
          (input.timeRange?.trim()
            ? formatTimeRangeLabel(
                input.timeRange,
                /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(
                  input.question,
                ),
              )
            : undefined);
        const decision = await input.confirmLargeQuery({
          action: "confirm_large_query",
          sql: finalSql,
          reason: buildLargeQueryWarningReason({
            question: input.question,
            ...(table ? { table } : {}),
            ...(scopeLabel ? { scopeLabel } : {}),
            estimatedCost: explainData.estimatedCost,
            estimatedRows: explainData.estimatedRows,
          }),
          ...(table ? { table } : {}),
          estimatedCost: explainData.estimatedCost,
          estimatedRows: explainData.estimatedRows,
          breach,
        });
        if (decision === "timeout") {
          return {
            status: "error",
            error: dbToolError(
              "INTERNAL_ERROR",
              "Large query confirmation timed out (HITL_APPROVAL_TIMEOUT).",
            ),
            sql: finalSql,
            attempts: attempt,
            approvalTimeout: true,
          };
        }
        if (decision !== "approve") {
          return {
            status: "needs_clarification",
            reason: buildLargeQueryCancelledMessage(input.question),
            ...(table ? { table } : {}),
            sql: finalSql,
            attempts: attempt,
            largeQueryCancelled: true,
          };
        }
      } else if (largeScope && !input.largeQueryApproved && input.confirmLargeQuery) {
        const table = largeTables[0] ?? guard.tables[0];
        this.span({
          node: "explain",
          type: "node_done",
          attempt,
          payload: {
            strategy: "large_scope_confirmation",
            scopeKind: largeScope.kind,
            estimatedCost: explainData.estimatedCost,
            estimatedRows: explainData.estimatedRows,
          },
        });
        const decision = await input.confirmLargeQuery({
          action: "confirm_large_query",
          sql: finalSql,
          reason: buildLargeQueryWarningReason({
            question: input.question,
            ...(table ? { table } : {}),
            scopeLabel: largeScope.label,
            estimatedCost: explainData.estimatedCost,
            estimatedRows: explainData.estimatedRows,
          }),
          ...(table ? { table } : {}),
          estimatedCost: explainData.estimatedCost,
          estimatedRows: explainData.estimatedRows,
        });
        if (decision === "timeout") {
          return {
            status: "error",
            error: dbToolError(
              "INTERNAL_ERROR",
              "Large query confirmation timed out (HITL_APPROVAL_TIMEOUT).",
            ),
            sql: finalSql,
            attempts: attempt,
            approvalTimeout: true,
          };
        }
        if (decision !== "approve") {
          return {
            status: "needs_clarification",
            reason: buildLargeQueryCancelledMessage(input.question),
            ...(table ? { table } : {}),
            sql: finalSql,
            attempts: attempt,
            largeQueryCancelled: true,
          };
        }
      }

      if (!isGoverned && input.authorizeOperation) {
        const approved = await input.authorizeOperation({
          action: "run_ungoverned_sql",
          sql: finalSql,
          reason:
            "This query uses exploratory LLM-authored SQL rather than a governed semantic metric. Confirm before executing against the database.",
        });
        if (!approved) {
          return {
            status: "restricted",
            error: dbToolError(
              "SCOPE_DENIED",
              "Ungoverned SQL execution was rejected by the user.",
            ),
            sql: finalSql,
            attempts: attempt,
          };
        }
      }

      // Emit ok/code only (never message/PII) per attempt so run_done can derive attempt/failure counts.
      {
        const check = checkBudget(budget);
        if (check.tripped) return budgetTrip(check.reason, attempt);
      }
      const runStarted = Date.now();
      let columns: string[];
      let rows: Record<string, unknown>[];
      let truncated = false;
      let maskedColumns: string[];
      try {
        const rawRun = await this.mcp.call("run_query", {
          ...identity,
          sql: finalSql,
          maxRows: TRANSIENT_ROW_BUFFER_MAX,
        });
        const parsedRun = RunQueryOutputSchema.safeParse(rawRun);
        if (!parsedRun.success) {
          this.span({
            node: "run",
            type: "tool_call",
            attempt,
            durationMs: Date.now() - runStarted,
            payload: { tool: "run_query", ok: false, code: "INTERNAL_ERROR" },
          });
          return {
            status: "error",
            error: dbToolError(
              "INTERNAL_ERROR",
              "MCP tool run_query returned an unexpected shape",
            ),
            sql: finalSql,
            attempts: attempt,
          };
        }
        columns = parsedRun.data.columns;
        rows = parsedRun.data.rows.slice(0, TRANSIENT_ROW_BUFFER_MAX);
        truncated = parsedRun.data.truncated ||
          (finalSql !== sql && rows.length >= DETAIL_QUERY_LIMIT);
        maskedColumns = parsedRun.data.maskedColumns;
        partials.rowsFetched = rows.length;
        partials.rowCount = parsedRun.data.rowCount;
        partials.verifiedSql = finalSql;
        this.span({
          node: "run",
          type: "tool_call",
          attempt,
          durationMs: Date.now() - runStarted,
          payload: {
            tool: "run_query",
            ok: true,
            rowCount: parsedRun.data.rowCount,
            truncated,
            maskedColumns,
          },
        });
      } catch (thrown) {
        const error = asDbToolError("run_query", thrown);
        this.span({
          node: "run",
          type: "tool_call",
          attempt,
          durationMs: Date.now() - runStarted,
          payload: { tool: "run_query", ok: false, code: error.code },
        });
        const routed = this.routeMcpError(error, {
          attempt,
          sql: finalSql,
          timeoutSimplified,
          maxAttempts: effectiveMaxAttempts,
        });
        if (routed.retry) {
          lastError = error;
          timeoutSimplified = routed.timeoutSimplified;
          forcedSql = routed.forcedSql;
          repairFeedback = routed.feedback;
          continue;
        }
        return executorFailure(error, finalSql, attempt);
      }

      if (
        !input.initialSql &&
        rows.length === 1 &&
        isUngroupedAggregate(guard.ast)
      ) {
        const onlyRow = rows[0]!;
        if (allCellsNull(onlyRow)) {
          rows = [];
          partials.rowsFetched = 0;
          partials.rowCount = 0;
        } else if (
          allCellsZeroOrNull(onlyRow) &&
          hasCoalescedNonCountAggregate(guard.ast)
        ) {
          const probe = await this.hasMatchingRowsForCoalescedAggregate(
            identity,
            budget,
            attempt,
            catalog,
            finalSql,
            guard.ast,
          );
          if (probe.budgetTripped) {
            return budgetTrip(probe.budgetTripped, attempt);
          }
          if (probe.empty) {
            rows = [];
            partials.rowsFetched = 0;
            partials.rowCount = 0;
          }
        }
      }

      if (rows.length === 0) {
        if (attempt === 1 && hasWhereFilter(guard.ast)) {
          const diagnostic = await this.zeroRowProbe(
            identity,
            budget,
            attempt,
            catalog,
            guard.ast,
            guard.tables,
          );
          if (diagnostic.budgetTripped) {
            return budgetTrip(diagnostic.budgetTripped, attempt);
          }
          if (diagnostic.repairFeedback && attempt < effectiveMaxAttempts) {
            diagnosticBaseline = {
              tables: canonicalTableSet(guard.tables),
              projection: canonicalSelectProjection(guard.ast),
            };
            repairFeedback = diagnostic.repairFeedback;
            this.span({
              node: "repair",
              type: "node_done",
              attempt,
              payload: { strategy: "zero_row_diagnostic", nextAttempt: attempt + 1 },
            });
            continue;
          }
          return {
            status: "no_data",
            sql: finalSql,
            tablesUsed: lastTablesUsed,
            columns,
            rows: [],
            maskedColumns,
            attempts: attempt,
            diagnostic: diagnostic.note,
            governed: isGoverned,
            caveats: [...caveats],
          };
        }
        return {
          status: "no_data",
          sql: finalSql,
          tablesUsed: lastTablesUsed,
          columns,
          rows: [],
          maskedColumns,
          attempts: attempt,
          governed: isGoverned,
          caveats: [...caveats],
        };
      }
      return {
        status: "ok",
        sql: finalSql,
        tablesUsed: lastTablesUsed,
        columns,
        rows,
        truncated,
        maskedColumns,
        attempts: attempt,
        governed: isGoverned,
        caveats: [...caveats],
      };
    }

    const terminal =
      lastError ??
      dbToolError("INTERNAL_ERROR", "repair loop exhausted without an error");
    return executorFailure(terminal, partials.lastSql, attemptNo);
  }

  private routeMcpError(
    error: DbToolError,
    ctx: { attempt: number; sql: string; timeoutSimplified: boolean; maxAttempts?: number },
  ): {
    retry: true;
    forcedSql: string | null;
    feedback: string | null;
    timeoutSimplified: boolean;
  } | { retry: false } {
    const maxAttempts = ctx.maxAttempts ?? this.maxAttempts;
    if (error.code === "TIMEOUT" && !ctx.timeoutSimplified && ctx.attempt < maxAttempts) {
      this.span({
        node: "repair",
        type: "node_done",
        attempt: ctx.attempt,
        payload: { code: "TIMEOUT", strategy: "simplify", nextAttempt: ctx.attempt + 1 },
      });
      return {
        retry: true,
        forcedSql: simplifyForTimeout(ctx.sql),
        feedback: null,
        timeoutSimplified: true,
      };
    }
    if (isRepairable(error.code) && ctx.attempt < maxAttempts) {
      this.span({
        node: "repair",
        type: "node_done",
        attempt: ctx.attempt,
        payload: { code: error.code, nextAttempt: ctx.attempt + 1 },
      });
      return {
        retry: true,
        forcedSql: null,
        feedback: feedbackFor(error),
        timeoutSimplified: ctx.timeoutSimplified,
      };
    }
    return { retry: false };
  }

  private async zeroRowProbe(
    identity: { runId: string; userId: string },
    budget: BudgetState,
    attempt: number,
    catalog: SchemaCatalog,
    ast: unknown,
    scannedTables: readonly string[],
  ): Promise<{
    note: string;
    repairFeedback?: string;
    budgetTripped?: BudgetTripReason;
  }> {
    const predicates = stringFilterPredicates(ast, catalog, scannedTables);
    if (predicates.length === 0) {
      return {
        note:
          "zero-row diagnostic: no direct string-literal filter could be " +
          "safely resolved, concluding no_data",
      };
    }

    const described = new Set<string>();
    const sampled = new Set<string>();
    const notes: string[] = [];
    for (const predicate of predicates) {
      const tableKey = predicate.table.toLowerCase();
      if (!described.has(tableKey)) {
        const check = checkBudget(budget);
        if (check.tripped) return { note: "", budgetTripped: check.reason };
        try {
          const started = Date.now();
          const raw = await this.mcp.call("describe_table", {
            ...identity,
            table: predicate.table,
          });
          const parsed = DescribeTableOutputSchema.safeParse(raw);
          if (!parsed.success) {
            notes.push(`describe_table ${predicate.table} returned an unexpected shape`);
            continue;
          }
          described.add(tableKey);
          this.span({
            node: "diagnose",
            type: "tool_call",
            attempt,
            durationMs: Date.now() - started,
            payload: { tool: "describe_table", table: predicate.table },
          });
        } catch (thrown) {
          const error = asDbToolError("describe_table", thrown);
          notes.push(`describe_table ${predicate.table} probe failed (${error.code})`);
          this.span({
            node: "diagnose",
            type: "tool_call",
            attempt,
            payload: { tool: "describe_table", table: predicate.table, probeError: error.code },
          });
          continue;
        }
      }

      let sampleNote = "sample_rows was unavailable";
      if (!sampled.has(tableKey)) {
        const check = checkBudget(budget);
        if (check.tripped) return { note: "", budgetTripped: check.reason };
        try {
          const started = Date.now();
          const raw = await this.mcp.call("sample_rows", {
            ...identity,
            table: predicate.table,
            n: 5,
          });
          const parsed = SampleRowsOutputSchema.safeParse(raw);
          sampleNote = parsed.success
            ? `sample_rows ${predicate.table} n=5 returned ${parsed.data.rowCount} rows`
            : `sample_rows ${predicate.table} returned an unexpected shape`;
          sampled.add(tableKey);
          this.span({
            node: "diagnose",
            type: "tool_call",
            attempt,
            durationMs: Date.now() - started,
            payload: {
              tool: "sample_rows",
              table: predicate.table,
              ...(parsed.success ? { rowCount: parsed.data.rowCount } : {}),
            },
          });
        } catch (thrown) {
          const error = asDbToolError("sample_rows", thrown);
          sampleNote = `sample_rows ${predicate.table} probe failed (${error.code})`;
          sampled.add(tableKey);
          this.span({
            node: "diagnose",
            type: "tool_call",
            attempt,
            payload: { tool: "sample_rows", table: predicate.table, probeError: error.code },
          });
        }
      }

      const highCardinality = isHighCardinalityDiagnosticColumn(predicate.table, predicate.column);
      const terms = highCardinality ? likeDiagnosticTerms(predicate.literal) : [""];
      for (const term of terms) {
        const probeLimit = highCardinality ? DIAGNOSTIC_MAX_OBSERVED_VALUES : DIAGNOSTIC_DISTINCT_LIMIT;
        const probeSql = highCardinality
          ? `SELECT DISTINCT ${quotedIdentifier(predicate.column)} FROM ${quotedIdentifier(predicate.table)} ` +
            `WHERE ${quotedIdentifier(predicate.column)} ILIKE ${escapedIlikePattern(term)} ESCAPE E'\\\\' LIMIT ${probeLimit}`
          : `SELECT DISTINCT ${quotedIdentifier(predicate.column)} ` +
            `FROM ${quotedIdentifier(predicate.table)} LIMIT ${probeLimit}`;
        const probeGuard = await sqlGuard(probeSql, catalog);
        if (!probeGuard.ok) {
          notes.push(`guarded diagnostic ${predicate.table}.${predicate.column} was denied`);
          continue;
        }

        const explainCheck = checkBudget(budget);
        if (explainCheck.tripped) return { note: "", budgetTripped: explainCheck.reason };
        try {
          const started = Date.now();
          const raw = await this.mcp.call("explain_query", { ...identity, sql: probeSql });
          const parsed = ExplainQueryOutputSchema.safeParse(raw);
          if (!parsed.success) {
            notes.push(`diagnostic ${predicate.table}.${predicate.column} explain returned an unexpected shape`);
            continue;
          }
          this.span({
            node: "diagnose",
            type: "tool_call",
            attempt,
            durationMs: Date.now() - started,
            payload: {
              tool: "explain_query", table: predicate.table,
              column: predicate.column, estimatedCost: parsed.data.estimatedCost,
            },
          });
          const breach = costBreach(parsed.data, ceilingsFor(
            this.costPolicy ?? defaultQueryCostPolicy(),
          ));
          if (breach) {
            notes.push(`diagnostic ${predicate.table}.${predicate.column} exceeded cost ceiling`);
            continue;
          }
        } catch (thrown) {
          const error = asDbToolError("explain_query", thrown);
          notes.push(`diagnostic ${predicate.table}.${predicate.column} explain failed (${error.code})`);
          continue;
        }

        const runCheck = checkBudget(budget);
        if (runCheck.tripped) return { note: "", budgetTripped: runCheck.reason };
        try {
          const started = Date.now();
          const raw = await this.mcp.call("run_query", { ...identity, sql: probeSql, maxRows: probeLimit });
          const parsed = RunQueryOutputSchema.safeParse(raw);
          if (!parsed.success) {
            notes.push(`diagnostic ${predicate.table}.${predicate.column} returned an unexpected shape`);
            continue;
          }
          this.span({
            node: "diagnose", type: "tool_call", attempt,
            durationMs: Date.now() - started,
            payload: { tool: "run_query", table: predicate.table, column: predicate.column,
              rowCount: parsed.data.rowCount },
          });
          const repairFeedback = diagnosticMismatch(predicate, parsed.data.rows);
          const resultNote = `${sampleNote}; ${highCardinality ? "ILIKE" : "distinct"} ` +
            `${predicate.table}.${predicate.column} returned ${parsed.data.rowCount} values`;
          if (repairFeedback) {
            return { note: `zero-row diagnostic: ${resultNote}; attempting one repair`, repairFeedback };
          }
          notes.push(resultNote);
          if (parsed.data.rows.length > 0) break;
        } catch (thrown) {
          const error = asDbToolError("run_query", thrown);
          notes.push(`diagnostic ${predicate.table}.${predicate.column} probe failed (${error.code})`);
        }
      }
    }
    return {
      note: `zero-row diagnostic: ${notes.join("; ")}; concluding no_data`,
    };
  }

  private async hasMatchingRowsForCoalescedAggregate(
    identity: { runId: string; userId: string },
    budget: BudgetState,
    attempt: number,
    catalog: SchemaCatalog,
    sql: string,
    ast: Parameters<typeof buildPositiveCountHavingProbe>[1],
  ): Promise<{ empty: boolean; budgetTripped?: BudgetTripReason }> {
    const probeSql = buildPositiveCountHavingProbe(sql, ast);
    if (!probeSql) return { empty: false };
    const probeGuard = await sqlGuard(probeSql, catalog, {
      aliases: loadSqlIdentifierAliases(),
    });
    if (!probeGuard.ok) return { empty: false };

    const explainCheck = checkBudget(budget);
    if (explainCheck.tripped) {
      return { empty: false, budgetTripped: explainCheck.reason };
    }
    try {
      const started = Date.now();
      const raw = await this.mcp.call("explain_query", {
        ...identity,
        sql: probeSql,
      });
      const parsed = ExplainQueryOutputSchema.safeParse(raw);
      if (!parsed.success) return { empty: false };
      this.span({
        node: "diagnose",
        type: "tool_call",
        attempt,
        durationMs: Date.now() - started,
        payload: {
          tool: "explain_query",
          purpose: "empty_aggregate_check",
          estimatedCost: parsed.data.estimatedCost,
        },
      });
      const breach = costBreach(
        parsed.data,
        ceilingsFor(this.costPolicy ?? defaultQueryCostPolicy()),
      );
      if (breach) return { empty: false };
    } catch {
      return { empty: false };
    }

    const runCheck = checkBudget(budget);
    if (runCheck.tripped) {
      return { empty: false, budgetTripped: runCheck.reason };
    }
    try {
      const started = Date.now();
      const raw = await this.mcp.call("run_query", {
        ...identity,
        sql: probeSql,
        maxRows: 1,
      });
      const parsed = RunQueryOutputSchema.safeParse(raw);
      if (!parsed.success) return { empty: false };
      this.span({
        node: "diagnose",
        type: "tool_call",
        attempt,
        durationMs: Date.now() - started,
        payload: {
          tool: "run_query",
          purpose: "empty_aggregate_check",
          rowCount: parsed.data.rowCount,
        },
      });
      return { empty: parsed.data.rows.length === 0 };
    } catch {
      return { empty: false };
    }
  }
}

function feedbackFor(error: DbToolError): string {
  const position =
    error.cursorPosition === undefined
      ? "unknown position"
      : `position ${error.cursorPosition}`;
  return `${error.code} at ${position}: ${error.message}`;
}
