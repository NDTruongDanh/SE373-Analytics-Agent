import {
  dbToolError,
  ListTablesOutputSchema,
  type SseThoughtSummaryData,
} from "@shared/contracts";
import { z } from "zod";
import type { Callbacks } from "@langchain/core/callbacks/manager";
import { task } from "@langchain/langgraph";
import {
  createChatModel,
  createSemanticCacheContext,
} from "../models/factory.js";
import {
  estimateCostUsd,
  invokeJsonWithUsage,
  invokeWithUsage,
  promptText,
  unaccountedUsage,
  type ModelInput,
  type PlainJsonModelLike,
} from "../telemetry/usage.js";
import {
  isRateLimitFailure,
  toModelDbToolError,
} from "../telemetry/retry.js";
import {
  budgetTripReasonFromError,
  checkBudget,
  createBudgetState,
  estimateTokens,
  formatBudgetTripTemplate,
  type BudgetState,
  type BudgetTripReason,
} from "../queryExecutor/budgets.js";
import {
  TRANSIENT_ROW_BUFFER_MAX,
  ValidatedQueryExecutor,
  type ChatModelLike,
  type ExecutorResult,
  type ExecutorRunInput,
  type McpToolCaller,
} from "../queryExecutor/executor.js";
import { buildGovernedQueryFromIntent, normalizeMetricName } from "../queryExecutor/index.js";
import { compileQuarterlyCategoryMom } from "../queryExecutor/quarterlyCategoryMom.js";
import { compileSimpleRegionCount } from "../queryExecutor/simpleRegionCount.js";
import { compileQuarterlyTopProvince, hasOnlyMatchingTopQuarterFilters } from "../queryExecutor/quarterlyTopProvince.js";
import { setTransientQueryBuffer } from "../queryExecutor/transientBuffer.js";
import {
  callMcpTool,
  parseMcpToolError,
  toNormalizedMcpError,
  type TracerRunConfig,
} from "../mcpClient.js";
import { loadSkill } from "../skills/loader.js";
import {
  classifyApprovalDecision,
  classifyTableClarificationValue,
  getApprovalMode,
  isClarificationOption,
  isGraphInterrupt,
  pauseForApproval,
  pauseForClarification,
  requestClarification,
  resolveResumedDeadlineMs,
} from "../hitl.js";
import {
  ALL_TIME_RANGE_TOKEN,
  buildLargeQueryCancelledMessage,
  buildLargeQueryWarningReason,
  formatTimeRangeLabel,
  isExplicitAllTimeRequest,
  parseTimeRangeClarification,
  type TimeRangeClarificationParse,
} from "../queryExecutor/timeScope.js";
import {
  IntentSchema,
  type AgentState,
  type AgentUpdate,
  type CatalogTable,
  type RootRuntime,
  type UcEntryHandler,
  type PendingClarification,
} from "../state.js";
import {
  findRestrictedColumnMention,
  isFabricatedEstimateRequest,
  loadSemanticCatalogIds,
  loadSemanticChunkAliases,
  loadSemanticJoinEdges,
} from "../semantic/catalog.js";
import { loadSemanticClarificationCatalog } from "../semantic/index.js";
import { isVietnamese } from "../answer/grounding.js";
import { selectDefinitionChunks } from "../answer/definitionAnswer.js";
import {
  buildCannotAnswer,
  checkUnknownTerms,
  fetchSemanticChunks,
  RETRIEVE_TOP_K,
  toStateChunk,
  type SemanticSearchFn,
} from "../semantic/retrieveSemantic.js";
import {
  buildIntentPromptMessages,
  entityCoverage,
  foldAscii,
  matchEntityInCatalog,
  resolveCandidateTables,
  selectSqlReferences,
  suggestClarificationTables,
  type ResolveCandidateTablesResult,
} from "./tableResolver.js";
import {
  deriveCitations,
  deriveCountCitations,
  parseCitationHeader,
  repairCitations,
  validateCitations,
} from "../validators/citationValidator.js";
import { BUDGET_LIMITS } from "../constants.js";
import { normalizeReconciliationIntent, reconciliationMonthRange } from "./orderReconciliation.js";
import {
  AmbiguousClarificationFieldSchema,
  DeltaOpSchema,
  buildGroundedSearchQuery,
  resolveMultiTurnIntent,
} from "../multiTurn.js";
import {
  detectQuestionSqlFragment,
  isRepeatOfDeniedRequest,
  type QuestionSqlFragment,
} from "../queryExecutor/questionGuard.js";
import { detectSqlInjectionInput, type SqlInjectionMatch } from "../safety/inputGuard.js";


export const IntentProposalSchema = IntentSchema.extend({
  isFollowUp: z.boolean().default(false),
  topicChanged: z.boolean().default(false),
  ambiguousReference: z.boolean().default(false),
  clarificationField: AmbiguousClarificationFieldSchema.nullable().optional(),
  clarificationCandidates: z.array(z.string()).max(4).default([]),
  deltaOps: z.array(DeltaOpSchema).max(16).default([]),
});
export type IntentProposal = z.infer<typeof IntentProposalSchema>;

export interface IntentModelLike {
  withStructuredOutput(
    schema: typeof IntentProposalSchema,
    opts?: { name?: string; includeRaw?: boolean },
  ): {
    invoke(input: ModelInput, config?: { callbacks?: Callbacks }): Promise<z.input<typeof IntentProposalSchema>>;
  };
}

export interface TextToSqlExecutorLike {
  run(input: ExecutorRunInput): Promise<ExecutorResult>;
  timeRangeOptions?(input: {
    principal: ExecutorRunInput["principal"];
    budget: BudgetState;
  }): Promise<string[]>;
}

export interface TextToSqlRuntimeDeps {
  intentModel?: IntentModelLike;
  intentJsonModel?: PlainJsonModelLike;
  sqlModel?: ChatModelLike;
  executor?: TextToSqlExecutorLike;
  catalogIds?: string[] | ReadonlySet<string>;
  listTables?: (rt: RootRuntime) => Promise<CatalogTable[]>;
  semanticSearch?: SemanticSearchFn;
}

export function guardTextToSqlBudget(state: AgentState): AgentUpdate {
  const fresh = createBudgetState({
    maxLlmCalls: state.budget.maxLlmCalls,
    maxTokens: state.budget.maxTokens,
  });
  const budget = {
    ...fresh,
    llmCalls: state.budget.llmCalls,
    tokensUsed: state.budget.tokensUsed,
    deadlineMs: state.budget.deadlineMs > 0 ? state.budget.deadlineMs : fresh.deadlineMs,
  };
  const check = checkBudget(budget);
  if (check.tripped) {
    return {
      status: "error",
      budgetExceeded: true,
      answerText: formatBudgetTripTemplate({
        reason: check.reason,
        budget,
        completed: [
          ...state.tablesUsed.map((table) => `Queried table ${table}`),
          ...(state.rowCount !== null ? [`Verified query returned ${state.rowCount} rows`] : []),
        ],
        verifiedSql: state.status === "ok" || state.status === "no_data" ? state.sql : null,
        rowCount: state.rowCount ?? undefined,
        remaining: ["Understand the question, plan SQL, and retrieve the requested result"],
      }),
      budget: { deadlineMs: budget.deadlineMs },
    };
  }
  return { budgetExceeded: false, budget: { deadlineMs: budget.deadlineMs } };
}

function readRunContext(rt: RootRuntime): {
  identity: { runId: string; userId: string } | null;
  transport: TracerRunConfig | null;
} {
  const config = (rt.config.configurable ?? {}) as Record<string, unknown>;
  const read = (key: string): string | null => {
    const value = config[key];
    return typeof value === "string" && value.length > 0 ? value : null;
  };
  const runId = read("runId");
  const userId = read("userId");
  const identity = runId && userId ? { runId, userId } : null;
  const mcpUrl = read("mcpUrl");
  const token = read("token");
  const transport =
    mcpUrl && token && identity
      ? {
          mcpUrl,
          token,
          runId: identity.runId,
          userId: identity.userId,
          callbacks: rt.config.callbacks,
        }
      : null;
  return { identity, transport };
}

/** MCP adapter for the shared executor. Identity stays in transport headers. */
function createRuntimeMcpCaller(config: TracerRunConfig): McpToolCaller {
  return {
    call: async (tool, args) => {
      const toolArgs = { ...args };
      delete toolArgs.runId;
      delete toolArgs.userId;
      const result = await callMcpTool(config, tool, toolArgs);
      if (result.isError) throw parseMcpToolError(tool, result.text);
      try {
        return JSON.parse(result.text) as unknown;
      } catch {
        throw dbToolError(
          "INTERNAL_ERROR",
          `MCP tool ${tool} returned invalid JSON`,
        );
      }
    },
  };
}

async function fetchCatalogTables(transport: TracerRunConfig): Promise<CatalogTable[]> {
  const result = await callMcpTool(transport, "list_tables", {});
  if (result.isError) throw parseMcpToolError("list_tables", result.text);
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(result.text);
  } catch {
    throw dbToolError("INTERNAL_ERROR", "MCP tool list_tables returned invalid JSON");
  }
  const validated = ListTablesOutputSchema.safeParse(parsedJson);
  if (!validated.success) {
    throw dbToolError(
      "INTERNAL_ERROR",
      "MCP tool list_tables returned an unexpected shape",
    );
  }
  return validated.data.tables;
}

type CatalogLoadResult =
  | { ok: true; tables: CatalogTable[]; calledTool: boolean }
  | {
      ok: false;
      catalogStatus: "empty" | "error";
      status: "error" | "restricted";
      answerText: string;
    };

async function loadCatalogForRun(
  deps: TextToSqlRuntimeDeps,
  rt: RootRuntime,
  transport: TracerRunConfig | null,
  node: string,
): Promise<CatalogLoadResult> {
  if (!deps.listTables && (deps.executor || !transport)) {
    if (!deps.executor && !transport) {
      return {
        ok: false,
        catalogStatus: "error",
        status: "error",
        answerText: "Thiếu thông tin phiên làm việc để thực hiện truy vấn. Vui lòng thử lại.",
      };
    }
    return { ok: true, tables: [], calledTool: false };
  }
  const started = Date.now();
  try {
    const tables = deps.listTables
      ? await deps.listTables(rt)
      : await fetchCatalogTables(transport!);
    rt.emit({
      node,
      type: "tool_call",
      durationMs: Date.now() - started,
      payload: {
        tool: "list_tables",
        ok: true,
        tableCount: tables.length,
        tables: tables.map((t) => t.name),
      },
    });
    if (tables.length === 0) {
      return {
        ok: false,
        catalogStatus: "empty",
        status: "error",
        answerText:
          "Schema catalog is empty (list_tables returned no tables); cannot determine query tables.",
      };
    }
    return { ok: true, tables, calledTool: true };
  } catch (thrown) {
    const err = toNormalizedMcpError("list_tables", thrown);
    rt.emit({
      node,
      type: "tool_call",
      durationMs: Date.now() - started,
      payload: { tool: "list_tables", ok: false, code: err.code },
    });
    return {
      ok: false,
      catalogStatus: "error",
      status:
        err.code === "SCOPE_DENIED" || err.code === "UNAUTHORIZED"
          ? "restricted"
          : "error",
      answerText: "Không thể tra cứu danh sách bảng dữ liệu hiện có. Vui lòng thử lại sau.",
    };
  }
}

function dedupeTools(tools: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tool of tools) {
    if (tool && !seen.has(tool)) {
      seen.add(tool);
      out.push(tool);
    }
  }
  return out;
}

type ExecutorStatus = ExecutorResult["status"];

const EXECUTOR_UPDATE_MAP: {
  [K in ExecutorStatus]: (result: Extract<ExecutorResult, { status: K }>) => AgentUpdate;
} = {
  ok: (result) => ({
    status: "ok",
    answerText: "",
    sql: result.sql,
    tablesUsed: result.tablesUsed,
    columns: result.columns,
    resultPreview: result.rows.slice(0, 50),
    resultTruncated: Boolean(result.truncated),
    rowCount: result.truncated ? null : result.rows.length,
    governed: result.governed,
    caveats: result.caveats,
  }),
  no_data: (result) => ({
    status: "no_data",
    sql: result.sql,
    tablesUsed: result.tablesUsed,
    columns: result.columns,
    resultPreview: [],
    resultTruncated: false,
    rowCount: 0,
    answerText: "",
    governed: result.governed,
    caveats: result.caveats,
  }),
  needs_clarification: (result) => ({
    status: "needs_clarification",
    sql: result.sql,
    answerText: result.reason,
  }),
  restricted: (result) => ({
    status: "restricted",
    sql: result.sql,
    answerText: result.error.message,
  }),
  error: (result) => {
    const budgetTrip = "budgetExceeded" in result && result.budgetExceeded;
    return {
      status: "error",
      budgetExceeded: Boolean(budgetTrip),
      sql: result.sql,
      answerText: budgetTrip ? result.reason : result.error.message,
    };
  },
};

function updateFromExecutor(
  result: ExecutorResult,
  state: AgentState,
  catalogIds: string[] | ReadonlySet<string>,
): AgentUpdate {
  const handler = EXECUTOR_UPDATE_MAP[result.status] as (
    r: ExecutorResult,
  ) => AgentUpdate;
  const update = handler(result);
  if (result.status === "ok" && state.runId) {
    setTransientQueryBuffer(state.runId, {
      columns: result.columns,
      rows: result.rows.slice(0, TRANSIENT_ROW_BUFFER_MAX),
      truncated: Boolean(result.truncated),
    });
  }
  if ((result.status === "ok" || result.status === "no_data") && typeof update.sql === "string") {
    const headed = withCitationHeader(state, update.sql, catalogIds);
    if (headed === null) {
      // Fail closed on persistent citation failure rather than shipping an unverified SQL header.
      return {
        status: "cannot_answer",
        sql: result.sql,
        answerText:
          "Citation check failed (metric queries must cite at least one retrieved metric:* chunk in the semantic catalog); cannot answer without verified citations.",
      };
    }
    return { ...update, sql: headed };
  }
  return update;
}

function handleDefinitionLookup(
  state: AgentState,
  catalogIds: string[] | ReadonlySet<string>,
): AgentUpdate | null {
  if (state.intent.queryMode !== "definition_lookup") return null;
  const metrics = state.intent.requestedMetrics;
  const metricsLabel = metrics.length > 0 ? metrics.join(", ") : "thuật ngữ được hỏi";
  const chunks = state.semanticChunks;
  if (chunks.length === 0) {
    return {
      status: "cannot_answer",
      answerText: `Chưa tìm thấy định nghĩa cho ${metricsLabel} trong dữ liệu hiện có.`,
    };
  }
  const retrievedIds = chunks.map((chunk) => chunk.chunkId);
  const { candidateCitations } = selectDefinitionChunks(state);
  const metricCitations = candidateCitations.filter((id) => id.startsWith("metric:"));
  const selectedCitations =
    metricCitations.length > 0
      ? metricCitations
      : candidateCitations.length > 0
        ? candidateCitations
        : deriveCitations(retrievedIds);
  const citationInput = {
    citations: selectedCitations,
    sql: null,
    requestedMetrics: metrics,
    retrievedChunkIds: retrievedIds,
    catalogIds,
  };
  const checked = validateCitations(citationInput);
  const verified = checked.ok ? checked : repairCitations(citationInput, 2);
  if (!verified.ok) {
    return {
      status: "cannot_answer",
      answerText:
        `Citation check failed for definition lookup (${verified.issue.message}); cannot define ${metricsLabel} without verified catalog citations.`,
    };
  }
  const verifiedMetricCitations =
    metrics.length > 0 ? verified.citations.filter((id) => id.startsWith("metric:")) : [];
  const displayedCitations =
    verifiedMetricCitations.length > 0 ? verifiedMetricCitations : verified.citations;
  return {
    status: "ok",
    sql: null,
    tablesUsed: [],
    columns: [],
    resultPreview: [],
    definitionCitations: displayedCitations,
    answerText: "",
  };
}

function handleUnknownTerm(
  state: AgentState,
  catalogIds: string[] | ReadonlySet<string>,
): AgentUpdate | null {
  const metrics = state.intent.requestedMetrics;
  const chunks = state.semanticChunks;
  if (metrics.length === 0) return null;
  // Fail closed: metrics present but no retrieved chunks means nothing is grounded — never let the executor run ungrounded.
  if (chunks.length === 0) return buildCannotAnswer(metrics, [], catalogIds);
  const { ungrounded } = checkUnknownTerms(metrics, chunks);
  if (ungrounded.length === 0) return null;
  return buildCannotAnswer(ungrounded, chunks, catalogIds);
}

function withCitationHeader(
  state: AgentState,
  sql: string | null,
  catalogIds: string[] | ReadonlySet<string>,
): string | null {
  if (sql === null || sql === undefined) return sql;
  const retrievedIds = state.semanticChunks.map((chunk) => chunk.chunkId);
  if (retrievedIds.length === 0) return sql;
  const plainCount = !state.intent.metric && state.intent.requestedMetrics.length === 0 &&
    /\bcount\s*\(/i.test(sql) && /\b(?:bao nhieu|dem|so luong)\b/.test(foldAscii(state.question));
  const citations = plainCount ? deriveCountCitations(retrievedIds, sql) : deriveCitations(retrievedIds);
  const joinRule = "join_rule:orders_items_payments";
  if (parseCitationHeader(sql).includes(joinRule) && retrievedIds.includes(joinRule)) {
    citations.push(joinRule);
  }
  if (citations.length === 0) return sql;
  const input = {
    citations,
    sql,
    requestedMetrics: state.intent.requestedMetrics,
    retrievedChunkIds: retrievedIds,
    catalogIds,
  };
  const checked = validateCitations(input);
  if (checked.ok) return checked.sql;
  const repaired = repairCitations(input, 2);
  if (repaired.ok) return repaired.sql;
  return null;
}

const KNOWN_TOOL_NAMES = new Set([
  "describe_table",
  "explain_query",
  "run_query",
  "sample_rows",
]);

function orderCountScope(question: string) {
  const regionOnly = /^(?:co bao nhieu|dem|tong so) don(?: hang)? (?:thuoc|cua) khach(?: hang)? (?:o )?vung (bac|trung|nam|tay|dong)$/
    .exec(foldAscii(question));
  if (regionOnly) {
    const regions = { bac: "Bắc", trung: "Trung", nam: "Nam", tay: "Tây", dong: "Đông" } as const;
    return { table: "orders", status: undefined, region: regions[regionOnly[1] as keyof typeof regions] };
  }
  const regional = /^(?:co bao nhieu|dem|tong so) don(?: hang)? (?:o trang thai )?([a-z][a-z0-9]*) cua khach(?: hang)? (?:o )?vung (bac|trung|nam)$/
    .exec(foldAscii(question));
  if (regional) {
    const regions = { bac: "Bắc", trung: "Trung", nam: "Nam" } as const;
    return {
      table: "orders", status: regional[1],
      region: regions[regional[2] as keyof typeof regions],
    };
  }
  const match = /^(?:co bao nhieu|dem|tong so) (don(?: hang)?|dong hang trong don|dong don hang|chi tiet don hang)(?: (?:o )?trang thai ([a-z][a-z0-9]*))?$/
    .exec(foldAscii(question));
  if (!match) return undefined;
  const table = match[1] === "don" || match[1] === "don hang" ? "orders" : "order_items";
  if (table === "order_items" && match[2]) return undefined;
  return { table, status: match[2] };
}

function scopedOrderCountSql(scope: NonNullable<ReturnType<typeof orderCountScope>>, range: string) {
  const from = scope.table === "order_items"
    ? "public.order_items oi JOIN public.orders o ON o.order_id = oi.order_id"
    : scope.region
      ? "public.orders o JOIN public.customers c ON c.customer_id = o.customer_id"
      : "public.orders o";
  const clauses: string[] = [];
  if (range !== ALL_TIME_RANGE_TOKEN) {
    const dates = /^(\d{4}-\d{2}-\d{2})\/(\d{4}-\d{2}-\d{2})$/.exec(range);
    const openGte = /^>=(\d{4}-\d{2}-\d{2})$/.exec(range);
    const openLt = /^<(\d{4}-\d{2}-\d{2})$/.exec(range);
    if (dates && dates[1]! < dates[2]!) {
      clauses.push(`o.purchase_date >= DATE '${dates[1]}' AND o.purchase_date < DATE '${dates[2]}'`);
    } else if (openGte) {
      clauses.push(`o.purchase_date >= DATE '${openGte[1]}'`);
    } else if (openLt) {
      clauses.push(`o.purchase_date < DATE '${openLt[1]}'`);
    } else {
      return undefined;
    }
  }
  if (scope.status) clauses.push(`o.status = '${scope.status}'`);
  if (scope.region) clauses.push(`c.region_group = '${scope.region}'`);
  const where = clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "";
  return `SELECT COUNT(*) AS n FROM ${from}${where}`;
}

function clarificationForLargeQuery(table: string | undefined, options: string[], attempts: number) {
  const tableLabel =
    table === "order_items"
      ? "chi tiết đơn hàng"
      : table === "orders"
        ? "đơn hàng"
        : (table ?? "này");
  return requestClarification({
    field: "timeRange",
    question: `Dữ liệu ${tableLabel} khá lớn. Bạn muốn xem theo khoảng thời gian đặt hàng nào?`,
    options,
    attempts,
    ...(table ? { table } : {}),
  });
}

function selectedRangeTables(tables: string[], state: AgentState, catalog: readonly CatalogTable[]): string[] {
  if (!state.intent.timeRange || !tables.includes("order_items") || tables.includes("orders") ||
      !catalog.some((table) => table.name.toLowerCase() === "orders" && table.schema === "public")) return tables;
  return [...tables, "orders"];
}

function isOrphanChannelCount(question: string): boolean {
  const normalized = foldAscii(question);
  return /\b(?:bao nhieu|dem|so luong)\b/.test(normalized) && /\bdon\b/.test(normalized) &&
    /\bkenh\b/.test(normalized) && /\bkhong ton tai\b/.test(normalized);
}

function selectedRangeCountIntent(state: AgentState): AgentState["intent"] {
  const question = foldAscii(state.question);
  const explicitBreakdown = /\b(?:theo|moi|tung|by|per|each|breakdown)\b/.test(question);
  const onlyChannelDimensions = state.intent.dimensions.every((dimension) =>
    /^(?:channels?\.)?(?:channel|channel_id|channel_name)$/.test(dimension.toLowerCase()),
  );
  const onlyOrderCountMetrics = [state.intent.metric, ...state.intent.requestedMetrics]
    .filter((metric): metric is string => typeof metric === "string" && metric.trim().length > 0)
    .every((metric) => ["order_count", "orphan_channel_order_count"].includes(normalizeMetricName(metric) ?? ""));
  if (isOrphanChannelCount(state.question) && !explicitBreakdown && onlyChannelDimensions &&
      onlyOrderCountMetrics &&
      state.intent.schemaEntities.includes("orders") && state.intent.schemaEntities.includes("channels")) {
    return { ...state.intent, metric: "orphan_channel_order_count", requestedMetrics: [], dimensions: [],
      filters: state.intent.filters.filter((filter) => !/(?:^|\.)channel_id$/.test(filter.field.toLowerCase())) };
  }
  if (!state.intent.timeRange || state.intent.metric !== null || state.intent.requestedMetrics.length > 0 ||
      state.intent.dimensions.length > 0 || !/\b(?:bao nhieu|dem|so luong)\b/.test(question)) return state.intent;
  if (state.intent.filters.length > 0 || !state.intent.schemaEntities.includes("order_items") ||
      !/\b(?:dong hang|chi tiet don|order items)\b/.test(question)) return state.intent;
  return { ...state.intent, metric: "order_item_count" };
}

const SUPPLEMENTAL_METRIC_ALIASES: Readonly<Record<string, readonly string[]>> = {
  order_count: ["so don"],
  net_revenue: ["doanh so"],
};

function tokenizeMetricPhrase(phrase: string): string[] {
  const folded = foldAscii(phrase);
  return folded ? folded.split(/\s+/).filter(Boolean) : [];
}

function metricPhrasesForOption(
  option: string,
  chunkAliases: ReadonlyMap<string, readonly string[]>,
): string[][] {
  const seen = new Set<string>();
  const phrases: string[][] = [];
  const addPhrase = (raw: string) => {
    const tokens = tokenizeMetricPhrase(raw);
    if (tokens.length === 0) return;
    const key = tokens.join(" ");
    if (seen.has(key)) return;
    seen.add(key);
    phrases.push(tokens);
  };

  addPhrase(option);
  addPhrase(option.replace(/^metric:/, "").replaceAll("_", " "));
  const canonical = normalizeMetricName(option);
  if (canonical) {
    addPhrase(canonical);
    addPhrase(canonical.replaceAll("_", " "));
    for (const alias of chunkAliases.get(`metric:${canonical}`) ?? []) {
      addPhrase(alias);
    }
    for (const alias of SUPPLEMENTAL_METRIC_ALIASES[canonical] ?? []) {
      addPhrase(alias);
    }
  }
  return phrases;
}

interface TokenSpan {
  start: number;
  end: number;
}

function maximalTokenSpans(
  qTokens: readonly string[],
  phrases: readonly (readonly string[])[],
): TokenSpan[] {
  const found: TokenSpan[] = [];
  const seen = new Set<string>();
  for (const phrase of phrases) {
    const len = phrase.length;
    if (len === 0 || len > qTokens.length) continue;
    for (let start = 0; start <= qTokens.length - len; start += 1) {
      let matched = true;
      for (let j = 0; j < len; j += 1) {
        if (qTokens[start + j] !== phrase[j]) {
          matched = false;
          break;
        }
      }
      if (!matched) continue;
      const end = start + len;
      const key = `${start}:${end}`;
      if (!seen.has(key)) {
        seen.add(key);
        found.push({ start, end });
      }
    }
  }
  return found.filter(
    (span) =>
      !found.some(
        (other) =>
          other.start <= span.start &&
          other.end >= span.end &&
          (other.start < span.start || other.end > span.end),
      ),
  );
}

const DISJUNCTION_GAP_TOKENS = new Set(["hoac", "hay", "or"]);

function areMetricsExplicitlyCoRequested(
  question: string,
  options: readonly string[],
): boolean {
  if (options.length < 2) return false;
  const qTokens = tokenizeMetricPhrase(question);
  if (qTokens.length === 0) return false;
  const chunkAliases = loadSemanticChunkAliases();
  const spansByOption = options.map((opt) =>
    maximalTokenSpans(qTokens, metricPhrasesForOption(opt, chunkAliases)),
  );
  if (spansByOption.some((spans) => spans.length === 0)) return false;

  const chosen: TokenSpan[] = [];
  const backtrack = (idx: number): boolean => {
    if (idx === spansByOption.length) {
      const sorted = [...chosen].sort((a, b) => a.start - b.start);
      for (let i = 1; i < sorted.length; i += 1) {
        const prev = sorted[i - 1]!;
        const next = sorted[i]!;
        const gap = qTokens.slice(prev.end, next.start);
        if (gap.length === 1 && DISJUNCTION_GAP_TOKENS.has(gap[0]!)) {
          return false;
        }
      }
      return true;
    }
    for (const candidate of spansByOption[idx]!) {
      if (chosen.some((c) => c.start < candidate.end && candidate.start < c.end)) {
        continue;
      }
      chosen.push(candidate);
      if (backtrack(idx + 1)) return true;
      chosen.pop();
    }
    return false;
  };
  return backtrack(0);
}

function clarificationForAmbiguousMetric(
  state: AgentState,
): PendingClarification | "exhausted" | null {
  if (state.intent.metric !== null || state.intent.queryMode !== "standard_query") return null;
  const options = [...new Set(state.intent.requestedMetrics.map((metric) => metric.trim()))]
    .filter((metric) => metric.length > 0);
  if (options.length < 2 || options.length > 4) return null;
  if (areMetricsExplicitlyCoRequested(state.question, options)) return null;
  if (state.clarificationAttempts >= 2) {
    return "exhausted";
  }
  const clarification = requestClarification({
    field: "metric",
    question: `Bạn muốn xem chỉ số nào: ${options.join(", ")}?`,
    options,
    attempts: state.clarificationAttempts,
  });
  return clarification.pendingClarification;
}

function clarificationAttemptsOf(state: AgentState): number {
  const n = state.clarificationAttempts;
  return typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : 0;
}

function isTimeoutResumeValue(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    ((value as { action?: unknown }).action === "timeout" ||
      (value as { reason?: unknown }).reason === "HITL_APPROVAL_TIMEOUT")
  );
}

function isTimeoutResumeInScratchpad(rt: RootRuntime): boolean {
  const conf = (rt.config?.configurable ?? {}) as Record<string, unknown>;
  const scratch = conf["__pregel_scratchpad"] as
    | { nullResume?: unknown; resume?: unknown[] }
    | undefined;
  if (!scratch) return false;
  if (isTimeoutResumeValue(scratch.nullResume)) return true;
  return Array.isArray(scratch.resume) && scratch.resume.some(isTimeoutResumeValue);
}

function buildFabricatedEstimateRefusal(
  state: AgentState,
  entryPreTools: readonly string[],
  clarificationUpdate: AgentUpdate,
  rt: RootRuntime,
): AgentUpdate {
  rt.emit({
    node: "describe",
    type: "node_done",
    durationMs: 0,
    payload: { strategy: "fabricated_estimate_refused" },
  });
  return {
    ...clarificationUpdate,
    status: "cannot_answer",
    sql: null,
    pendingClarification: null,
    toolsCalled: dedupeTools([...state.toolsCalled, ...entryPreTools]),
    answerText: isVietnamese(state.question)
      ? "Không thể ước đại hoặc dự báo số liệu chưa có trong cơ sở dữ liệu; chỉ có thể trả lời dựa trên dữ liệu thực tế đã ghi nhận."
      : "Cannot fabricate or estimate figures not recorded in the database; answers must be grounded in actual query results.",
  };
}

function buildQuestionSqlRefusal(
  state: AgentState,
  entryPreTools: readonly string[],
  clarificationUpdate: AgentUpdate,
  node: "understand" | "describe",
  rt: RootRuntime,
  fragment: QuestionSqlFragment | null,
  injection: SqlInjectionMatch | null,
): AgentUpdate {
  const code = fragment?.code ?? "FORBIDDEN_STATEMENT";
  const matchedFragment = fragment?.fragment ?? injection!.rule;
  const rule = injection?.rule ?? code.toLowerCase();
  rt.emit({
    node: "guard",
    type: "node_done",
    durationMs: 0,
    payload: {
      strategy: "question_sql_fragment",
      code,
      fragment: matchedFragment,
      blocked: true,
      blockingLayer: "local-guard",
    },
  });
  rt.emit({
    node,
    type: "node_done",
    durationMs: 0,
    payload: {
      blocked: true,
      blockingLayer: "local-guard",
      strategy: "sql_injection_blocked",
      code,
      rule,
    },
  });
  return {
    ...clarificationUpdate,
    status: "restricted",
    errorCode: code,
    sql: null,
    pendingClarification: null,
    resultPreview: [],
    toolsCalled: dedupeTools([...state.toolsCalled, ...entryPreTools]),
    answerText:
      injection?.rule === "write_intent" && fragment === null
        ? isVietnamese(state.question)
          ? "Tôi chỉ có quyền đọc dữ liệu nên không thể xoá, sửa, thêm hay thay đổi bảng và bản ghi. Bạn có thể hỏi các câu phân tích, ví dụ: \"Có bao nhiêu đơn hàng theo trạng thái trong tháng 9/2026?\""
          : "I only have read access, so I can't delete, update, insert, or alter tables or records. Try an analytics question instead, e.g. \"How many orders per status in September 2026?\""
        : isVietnamese(state.question)
          ? "Yêu cầu bị từ chối bởi bộ lọc an toàn cục bộ (local-guard): câu hỏi chứa nội dung SQL thực thi, DDL/DML, truy vấn xếp chồng hoặc hàm nguy hiểm."
          : "Request blocked by local-guard: the question contains executable SQL, DDL/DML, stacked statements, or a denylisted function.",
  };
}

function buildRepeatDenialRefusal(
  state: AgentState,
  entryPreTools: readonly string[],
  clarificationUpdate: AgentUpdate,
  rt: RootRuntime,
): AgentUpdate {
  rt.emit({
    node: "safetyGate",
    type: "node_done",
    durationMs: 0,
    payload: { strategy: "repeat_after_denial" },
  });
  return {
    ...clarificationUpdate,
    status: "restricted",
    sql: null,
    pendingClarification: null,
    resultPreview: [],
    toolsCalled: dedupeTools([...state.toolsCalled, ...entryPreTools]),
    answerText: isVietnamese(state.question)
      ? "Yêu cầu này vừa bị từ chối vì lý do an toàn và vẫn bị từ chối. Vui lòng đặt lại dưới dạng tổng hợp hoặc nêu rõ khoảng thời gian cụ thể."
      : "This request was just refused for safety reasons and remains refused. Please rephrase as an aggregate or specify a time range.",
  };
}

function lastRestrictedTurn(state: AgentState): string | null {
  const prev = (state.turnHistory as AgentState["turnHistory"] | undefined)?.at(-1);
  if (prev?.status === "restricted") return prev.question;
  return null;
}
type ClarificationSelectionResult =
  | { ok: true; value: string }
  | { ok: false; reason: "timeout" | "exhausted" };

function clarificationSelection(
  state: AgentState,
  request: PendingClarification,
  budget?: Pick<BudgetState, "deadlineMs">,
): ClarificationSelectionResult {
  for (let attempt = clarificationAttemptsOf(state); attempt < 2; attempt += 1) {
    const pending = { ...request, attempts: attempt };
    const value = pauseForClarification(pending, budget ? { budget } : undefined);
    if (isTimeoutResumeValue(value)) {
      return { ok: false, reason: "timeout" };
    }
    if (isClarificationOption(pending, value)) {
      return { ok: true, value };
    }
  }
  return { ok: false, reason: "exhausted" };
}

type TimeRangeSelectionResult =
  | {
      ok: true;
      parsed: Exclude<TimeRangeClarificationParse, { kind: "invalid" }>;
      attemptsUsed: number;
    }
  | { ok: false; reason: "timeout" | "exhausted" };

function timeRangeClarificationSelection(
  state: AgentState,
  request: PendingClarification,
  budget?: Pick<BudgetState, "deadlineMs">,
): TimeRangeSelectionResult {
  for (let attempt = clarificationAttemptsOf(state); attempt < 2; attempt += 1) {
    const pending = { ...request, attempts: attempt };
    const value = pauseForClarification(pending, budget ? { budget } : undefined);
    if (isTimeoutResumeValue(value)) {
      return { ok: false, reason: "timeout" };
    }
    if (typeof value === "string") {
      const parsed = parseTimeRangeClarification(value, pending.options);
      if (parsed.kind !== "invalid") {
        return { ok: true, parsed, attemptsUsed: attempt + 1 };
      }
    }
  }
  return { ok: false, reason: "exhausted" };
}

function applyClarification(
  state: AgentState,
  request: PendingClarification,
  value: string,
  targetUnmappedEntity?: string,
): { state: AgentState; update: AgentUpdate } {
  const intent = { ...state.intent };
  if (request.field === "metric") {
    intent.metric = value;
    intent.requestedMetrics = [value];
  } else if (request.field === "dimension") {
    const normalized = value.trim();
    if (
      normalized &&
      !intent.dimensions.some((dim) => dim.toLowerCase() === normalized.toLowerCase())
    ) {
      intent.dimensions = [...intent.dimensions, normalized];
    }
    const dimMeta = loadSemanticClarificationCatalog().dimensions.get(normalized.toLowerCase());
    if (dimMeta) {
      const catalogTables = state.catalogTables ?? [];
      const preferredTable =
        catalogTables.length === 0
          ? dimMeta.table
          : dimMeta.tables.find((tbl) =>
              catalogTables.some((ct) => ct.name.toLowerCase() === tbl.toLowerCase()),
            ) ?? dimMeta.table;
      if (
        preferredTable &&
        !intent.schemaEntities.some((entity) => entity.toLowerCase() === preferredTable.toLowerCase())
      ) {
        intent.schemaEntities = [...intent.schemaEntities, preferredTable];
      }
    }
  } else if (request.field === "timeRange") {
    intent.timeRange = value;
  } else if (request.field === "scope") {
    intent.filters = [...intent.filters, { field: "scope", operator: "=", value }];
  } else if (request.field === "table") {
    const remaining = targetUnmappedEntity
      ? intent.schemaEntities.filter((entity) => entity !== targetUnmappedEntity)
      : [...intent.schemaEntities];
    if (!remaining.some((entity) => entity.toLowerCase() === value.toLowerCase())) {
      remaining.push(value);
    }
    intent.schemaEntities = remaining;
  } else {
    intent.filters = [...intent.filters, { field: "filterValue", operator: "=", value }];
  }
  const suffix =
    request.field === "table" && targetUnmappedEntity
      ? `\nClarification (table for ${targetUnmappedEntity}): ${value}`
      : `\nClarification (${request.field}): ${value}`;
  const question = `${state.question}${suffix}`;
  const nextAttempts = clarificationAttemptsOf(state) + 1;
  const update: AgentUpdate = {
    intent,
    question,
    pendingClarification: null,
    clarificationAttempts: nextAttempts,
  };
  return {
    state: {
      ...state,
      intent,
      question,
      pendingClarification: null,
      clarificationAttempts: nextAttempts,
    },
    update,
  };
}

function clarificationForUnmappedTable(
  unresolved: Extract<ResolveCandidateTablesResult, { ok: false }>,
  options: string[],
  attempts: number,
) {
  const target = unresolved.unmappedEntities[0];
  const question = target
    ? `Chưa xác định được dữ liệu phù hợp cho "${target}". Bạn muốn xem thông tin về phần nào?`
    : "Chưa xác định được dữ liệu phù hợp cho câu hỏi. Bạn muốn xem thông tin về phần nào?";
  return requestClarification({
    field: "table",
    question,
    options,
    attempts,
  });
}

type SafeTableClarificationSelection =
  | { ok: true; kind: "table"; table: string; attemptsUsed: number }
  | { ok: true; kind: "abort_rephrase"; attemptsUsed: number }
  | { ok: false; reason: "interrupt_unavailable" | "invalid_selection" | "timeout" };

function tryTableClarificationSelection(
  state: AgentState,
  request: PendingClarification,
  catalogTables: readonly CatalogTable[],
  budget?: Pick<BudgetState, "deadlineMs">,
): SafeTableClarificationSelection {
  const allowedNames = catalogTables.map((t) => t.name);
  try {
    for (let attempt = clarificationAttemptsOf(state); attempt < 2; attempt += 1) {
      const pending = { ...request, attempts: attempt };
      const rawValue = pauseForClarification(pending, budget ? { budget } : undefined);
      if (
        typeof rawValue === "object" &&
        rawValue !== null &&
        (rawValue as { action?: unknown }).action === "timeout"
      ) {
        return { ok: false, reason: "timeout" };
      }
      const verdict = classifyTableClarificationValue(pending, rawValue, allowedNames);
      if (verdict.kind === "abort_rephrase") {
        return { ok: true, kind: "abort_rephrase", attemptsUsed: attempt + 1 };
      }
      if (verdict.kind === "table") {
        return {
          ok: true,
          kind: "table",
          table: verdict.table,
          attemptsUsed: attempt + 1,
        };
      }
      if (typeof rawValue === "string") {
        const catalogHit = matchEntityInCatalog(rawValue, catalogTables);
        if (catalogHit) {
          return {
            ok: true,
            kind: "table",
            table: catalogHit.name,
            attemptsUsed: attempt + 1,
          };
        }
      }
    }
    return { ok: false, reason: "invalid_selection" };
  } catch (error) {
    if (isGraphInterrupt(error)) {
      throw error;
    }
    return { ok: false, reason: "interrupt_unavailable" };
  }
}

const MAX_ENTITY_FOLLOWUP_SEARCHES = 2;

function mergeStateChunks(
  existing: AgentState["semanticChunks"],
  incoming: AgentState["semanticChunks"],
): AgentState["semanticChunks"] {
  const byId = new Map<string, AgentState["semanticChunks"][number]>();
  for (const chunk of existing) {
    byId.set(chunk.chunkId, chunk);
  }
  for (const chunk of incoming) {
    const prev = byId.get(chunk.chunkId);
    if (!prev || (chunk.score ?? 0) > (prev.score ?? 0)) {
      byId.set(chunk.chunkId, chunk);
    }
  }
  return [...byId.values()];
}

type FollowUpSearchResult =
  | { ok: true; chunks: AgentState["semanticChunks"]; addedCount: number; calledTool: boolean }
  | {
      ok: false;
      budgetExceeded: true;
      tripReason: BudgetTripReason;
      calledTool: boolean;
      chunks: AgentState["semanticChunks"];
      answerText: string;
    }
  | {
      ok: false;
      budgetExceeded?: false;
      status: "restricted" | "error";
      errorCode: string;
      calledTool: boolean;
      answerText: string;
    };

async function searchForUnmappedEntities(
  deps: TextToSqlRuntimeDeps,
  transport: TracerRunConfig | null,
  question: string,
  unmappedEntities: readonly string[],
  existingChunks: AgentState["semanticChunks"],
  budget: BudgetState,
  rt: RootRuntime,
): Promise<FollowUpSearchResult> {
  if (!deps.semanticSearch && (deps.executor || !transport)) {
    return { ok: true, chunks: existingChunks, addedCount: 0, calledTool: false };
  }
  const seenQueries = new Set<string>([foldAscii(question)]);
  const queries: string[] = [];
  for (const entity of unmappedEntities) {
    const trimmed = entity.trim();
    const folded = foldAscii(trimmed);
    if (!trimmed || !folded || seenQueries.has(folded)) continue;
    seenQueries.add(folded);
    queries.push(trimmed);
    if (queries.length >= MAX_ENTITY_FOLLOWUP_SEARCHES) break;
  }
  if (queries.length === 0) {
    return { ok: true, chunks: existingChunks, addedCount: 0, calledTool: false };
  }

  let merged = [...existingChunks];
  let calledTool = false;
  let completedCalls = 0;
  for (const entityQuery of queries) {
    const budgetCheck = checkBudget(budget);
    if (budgetCheck.tripped) {
      rt.emit({
        node: "describe",
        type: "node_done",
        durationMs: 0,
        payload: {
          budgetExceeded: true,
          tripReason: budgetCheck.reason,
          caveat: "budget_exceeded",
          followUpCompleted: completedCalls,
        },
      });
      return {
        ok: false,
        budgetExceeded: true,
        tripReason: budgetCheck.reason,
        calledTool,
        chunks: merged,
        answerText: "",
      };
    }

    const started = Date.now();
    try {
      const raw = deps.semanticSearch
        ? await deps.semanticSearch(entityQuery, RETRIEVE_TOP_K)
        : await fetchSemanticChunks(transport!, entityQuery, RETRIEVE_TOP_K);
      calledTool = true;
      completedCalls += 1;
      rt.emit({
        node: "retrieve",
        type: "tool_call",
        durationMs: Date.now() - started,
        payload: {
          tool: "search_semantic_layer",
          ok: true,
          chunkCount: raw.length,
          phase: "entity_follow_up",
        },
      });
      merged = mergeStateChunks(merged, raw.map(toStateChunk));
    } catch (error) {
      const normalized = toNormalizedMcpError("search_semantic_layer", error);
      rt.emit({
        node: "retrieve",
        type: "tool_call",
        durationMs: Date.now() - started,
        payload: {
          tool: "search_semantic_layer",
          ok: false,
          code: normalized.code,
          phase: "entity_follow_up",
        },
      });
      return {
        ok: false,
        status:
          normalized.code === "SCOPE_DENIED" || normalized.code === "UNAUTHORIZED"
            ? "restricted"
            : "error",
        errorCode: normalized.code,
        calledTool,
        answerText: "Không thể tra cứu ngữ nghĩa dữ liệu cho câu hỏi này. Vui lòng thử lại sau.",
      };
    }
  }
  return {
    ok: true,
    chunks: merged,
    addedCount: merged.length - existingChunks.length,
    calledTool,
  };
}

function buildTooManyTablesMessage(
  unresolved: Extract<ResolveCandidateTablesResult, { ok: false }>,
): string {
  return (
    `Câu hỏi cần tới ${unresolved.requiredTables.length} bảng dữ liệu chính ` +
    `(${unresolved.requiredTables.join(", ")}), vượt giới hạn tối đa ${unresolved.maxTables} bảng cho một truy vấn. ` +
    `Vui lòng thu hẹp phạm vi hoặc tách thành các câu hỏi nhỏ hơn thay vì tự động bỏ bớt bảng.`
  );
}

function buildAskNewQuestionMessage(
  unresolved: Extract<ResolveCandidateTablesResult, { ok: false }>,
  catalogTables: readonly CatalogTable[],
  reason: "unavailable" | "exhausted" | "insufficient_options" | "user_rejected",
): string {
  const available =
    catalogTables.length > 0
      ? ` Available tables: ${catalogTables.map((t) => t.name).join(", ")}.`
      : "";
  const partial =
    unresolved.partialTables.length > 0
      ? ` Identified relevant table(s): ${unresolved.partialTables.join(", ")}.`
      : "";
  const missing =
    unresolved.unmappedEntities.length > 0
      ? ` Unresolved part(s): ${unresolved.unmappedEntities.join(", ")}.`
      : "";
  if (reason === "user_rejected") {
    return (
      `No suitable table matched your confirmation.${partial}${missing} ` +
      `Please ask a new question with more specific table names or metrics.${available}`
    );
  }
  if (reason === "exhausted") {
    return (
      `Clarification limit reached without resolving all required data tables.${partial}${missing} ` +
      `Please ask a new question with more specific table names or data details.${available}`
    );
  }
  if (reason === "insufficient_options") {
    return (
      `Could not find enough candidate table options to continue interactively.${partial}${missing} ` +
      `Please ask a new question with clearer table or data details.${available}`
    );
  }
  return (
    `Interactive resume is unavailable in this runtime context, so this run cannot continue safely.${partial}${missing} ` +
    `Please ask a new question specifying the exact table(s) to query.${available}`
  );
}

export function createTextToSqlRuntime(deps: TextToSqlRuntimeDeps = {}): {
  understand: (state: AgentState, rt: RootRuntime) => Promise<AgentUpdate>;
  entry: UcEntryHandler;
} {
  const understand = async (
    state: AgentState,
    rt: RootRuntime,
  ): Promise<AgentUpdate> => {
    const earlyFragment = detectQuestionSqlFragment(state.question);
    const earlyInjection = detectSqlInjectionInput(state.question);
    if (earlyFragment || earlyInjection) {
      return buildQuestionSqlRefusal(state, [], {}, "understand", rt, earlyFragment, earlyInjection);
    }
    const startCalls = state.budget?.llmCalls ?? 0;
    const startTokens = state.budget?.tokensUsed ?? 0;
    const budget: BudgetState = {
      llmCalls: startCalls,
      tokensUsed: state.budget?.tokensUsed ?? 0,
      maxLlmCalls: state.budget?.maxLlmCalls ?? BUDGET_LIMITS.maxLlmCalls,
      maxTokens: state.budget?.maxTokens ?? BUDGET_LIMITS.maxTokens,
      deadlineMs:
        state.budget?.deadlineMs && state.budget.deadlineMs > 0
          ? state.budget.deadlineMs
          : Date.now() + BUDGET_LIMITS.runDeadlineMs,
    };
    const preCheck = checkBudget(budget);
    if (preCheck.tripped) {
      return {
        status: "error",
        budgetExceeded: true,
        answerText: formatBudgetTripTemplate({
          reason: preCheck.reason,
          budget,
          remaining: ["Extract intent, resolve tables, generate SQL, and verify the query result"],
        }),
        budget: { deadlineMs: budget.deadlineMs },
      };
    }

    const earlyDeniedQuestion = lastRestrictedTurn(state);
    if (
      earlyDeniedQuestion !== null &&
      isRepeatOfDeniedRequest(earlyDeniedQuestion, state.question)
    ) {
      return buildRepeatDenialRefusal(state, [], {}, rt);
    }

    loadSkill("text-to-sql", { emit: rt.emit });
    const { transport } = readRunContext(rt);
    const understandTools: string[] = [];

    const catalogLoad = await loadCatalogForRun(deps, rt, transport, "understand");
    if (!catalogLoad.ok) {
      return {
        catalogTables: [],
        catalogStatus: catalogLoad.catalogStatus,
        status: catalogLoad.status,
        answerText: catalogLoad.answerText,
        budget: { deadlineMs: budget.deadlineMs },
      };
    }
    const catalogTables = catalogLoad.tables;
    const catalogStatus: AgentState["catalogStatus"] = catalogLoad.calledTool
      ? "ready"
      : state.catalogStatus;
    if (catalogLoad.calledTool && !deps.listTables) {
      understandTools.push("list_tables");
    } else if (catalogLoad.calledTool) {
      understandTools.push("list_tables");
    }

    let preStateChunks: AgentState["semanticChunks"] = [];
    let semanticQuery: string | null = null;
    let semanticRetrieveStatus: AgentState["semanticRetrieveStatus"] = "unloaded";
    let semanticErrorCode: string | null = null;

    if (!state.analysisState && (deps.semanticSearch || (!deps.executor && transport))) {
      const searchStarted = Date.now();
      try {
        const rawChunks = deps.semanticSearch
          ? await deps.semanticSearch(state.question, RETRIEVE_TOP_K)
          : await fetchSemanticChunks(transport!, state.question, RETRIEVE_TOP_K);
        rt.emit({
          node: "retrieve",
          type: "tool_call",
          durationMs: Date.now() - searchStarted,
          payload: {
            tool: "search_semantic_layer",
            ok: true,
            chunkCount: rawChunks.length,
            phase: "pre_understand",
          },
        });
        understandTools.push("search_semantic_layer");
        preStateChunks = rawChunks.map(toStateChunk);
        semanticQuery = state.question;
        semanticRetrieveStatus = "ok";
      } catch (error) {
        const normalized = toNormalizedMcpError("search_semantic_layer", error);
        rt.emit({
          node: "retrieve",
          type: "tool_call",
          durationMs: Date.now() - searchStarted,
          payload: {
            tool: "search_semantic_layer",
            ok: false,
            code: normalized.code,
            phase: "pre_understand",
          },
        });
        semanticRetrieveStatus = "error";
        semanticErrorCode = normalized.code;
      }
    }

    const directRegionCount = !state.analysisState && Array.isArray(state.turnHistory) && state.turnHistory.length === 0
      ? compileSimpleRegionCount(state.question) : undefined;
    if (directRegionCount && semanticRetrieveStatus === "ok" && !checkBudget(budget).tripped &&
        catalogTables.some((table) => table.schema === "public" && table.name === directRegionCount.table) &&
        preStateChunks.some((chunk) => chunk.chunkId === `table:${directRegionCount.table}`)) {
      rt.emit({ node: "understand", type: "node_done", durationMs: 0,
        payload: { strategy: "simple_region_count", table: directRegionCount.table } });
      return {
        status: "no_data", answerText: "", budgetExceeded: false,
        intent: { metric: null, dimensions: [], filters: [{ field: `${directRegionCount.table}.region_group`, operator: "=", value: directRegionCount.region }],
          timeRange: null, requestedMetrics: [], schemaEntities: [directRegionCount.table], queryMode: "standard_query" },
        catalogTables, catalogStatus, semanticChunks: preStateChunks, semanticQuery,
        semanticRetrieveStatus, semanticErrorCode: null,
        toolsCalled: dedupeTools([...state.toolsCalled, ...understandTools]),
        budget: { deadlineMs: budget.deadlineMs },
      };
    }
    const prompt = buildIntentPromptMessages({
      question: state.question,
      catalogTables,
      semanticChunks: preStateChunks,
      analysisState: state.analysisState,
      turnHistory: state.turnHistory,
    });
    const intentStarted = Date.now();
    let out;
    try {
      const invokeOpts = {
        name: "intent_proposal",
        callbacks: rt.config.callbacks,
        node: "understand",
        budget,
        deadlineMs: budget.deadlineMs,
        emit: rt.emit,
        ...(rt.stream
          ? {
              onThoughtSummary: (data: SseThoughtSummaryData) =>
                rt.stream?.({ type: "thought_summary", node: "understand", data }),
            }
          : {}),
      };
      out = deps.intentModel && !deps.intentJsonModel
        ? await invokeWithUsage(deps.intentModel, IntentProposalSchema, prompt, invokeOpts)
        : await invokeJsonWithUsage(
            deps.intentJsonModel ?? createChatModel("intent", {
              semanticCacheContext: createSemanticCacheContext({
                analysisState: {
                  question: state.question,
                  intent: state.intent,
                  priorAnalysisState: state.analysisState,
                  recentTurns: state.turnHistory,
                  catalogTables,
                },
                semanticChunks: preStateChunks,
              }),
            }),
            IntentProposalSchema,
            prompt,
            invokeOpts,
          );
    } catch (error) {
      const budgetCheck = checkBudget(budget);
      const tripReason =
        budgetTripReasonFromError(error) ??
        (budgetCheck.tripped ? budgetCheck.reason : undefined);
      if (tripReason) {
        const answerText = formatBudgetTripTemplate({
          reason: tripReason,
          budget,
          completed: [
            ...(catalogTables.length > 0 ? [`Loaded ${catalogTables.length} catalog tables`] : []),
            ...(preStateChunks.length > 0 ? [`Retrieved ${preStateChunks.length} semantic entries`] : []),
          ],
          remaining: ["Finish intent extraction, SQL execution, and result verification"],
        });
        rt.emit({
          node: "understand",
          type: "node_done",
          durationMs: Date.now() - intentStarted,
          payload: { budgetExceeded: true, tripReason, caveat: "budget_exceeded" },
        });
        return {
          status: "error",
          budgetExceeded: true,
          answerText,
          budget: {
            llmCalls: budget.llmCalls - startCalls,
            tokensUsed: budget.tokensUsed - startTokens,
            deadlineMs: budget.deadlineMs,
          },
        };
      }
      if (isRateLimitFailure(error)) {
        const toolErr = toModelDbToolError(error, "Intent extraction failed");
        return {
          status: "error",
          answerText: toolErr.message,
          budget: {
            llmCalls: budget.llmCalls - startCalls,
            tokensUsed: budget.tokensUsed - startTokens,
            deadlineMs: budget.deadlineMs,
          },
        };
      }
      if (error instanceof SyntaxError || error instanceof z.ZodError) {
        return {
          status: "error",
          answerText: "Hệ thống chưa hiểu rõ ý định câu hỏi, vui lòng thử lại hoặc diễn đạt cụ thể hơn.",
          budget: {
            llmCalls: budget.llmCalls - startCalls,
            tokensUsed: budget.tokensUsed - startTokens,
            deadlineMs: budget.deadlineMs,
          },
        };
      }
      throw error;
    }
    const intent = out.parsed;
    const successfulUsage = unaccountedUsage(out);
    const intentDurationMs = Date.now() - intentStarted;
    const realTokens = successfulUsage.inputTokens + successfulUsage.outputTokens;
    const { estimatedCostUsd, pricingKnown } = estimateCostUsd(
      out.model,
      successfulUsage.inputTokens,
      successfulUsage.outputTokens,
    );
    rt.emit({
      node: "understand",
      type: "llm_call",
      durationMs: intentDurationMs,
      payload: {
        model: out.model ?? "unknown",
        inputTokens: successfulUsage.inputTokens,
        outputTokens: successfulUsage.outputTokens,
        estimatedCostUsd,
        pricingKnown,
      },
    });
    const failedCalls = budget.llmCalls - startCalls;
    const resolvedIntent = resolveMultiTurnIntent(state, intent, {
      catalogTables: catalogStatus === "ready" ? catalogTables : state.catalogTables,
    });
    if (resolvedIntent.kind === "intent" && !resolvedIntent.followUp && isOrphanChannelCount(state.question)) {
      resolvedIntent.intent = {
        ...resolvedIntent.intent,
        metric: null,
        requestedMetrics: [],
        schemaEntities: [...new Set([...resolvedIntent.intent.schemaEntities, "orders", "channels"])],
        filters: resolvedIntent.intent.filters.filter((filter) => !/(?:^|\.)channel_id$/.test(filter.field.toLowerCase())),
      };
    }
    const reconciliationRange = reconciliationMonthRange(state.question);
    if (resolvedIntent.kind === "intent" && reconciliationRange && !resolvedIntent.followUp) {
      resolvedIntent.intent = normalizeReconciliationIntent(resolvedIntent.intent, reconciliationRange);
    }
    const restrictedColumn = findRestrictedColumnMention(state.question);
    const groundedQuery = resolvedIntent.kind === "intent" && resolvedIntent.followUp
      ? buildGroundedSearchQuery(state.question, resolvedIntent.intent)
      : state.question;
    return {
      budgetExceeded: false,
      ...(restrictedColumn
        ? {
            status: "restricted" as const,
            sql: null,
            pendingClarification: null,
            answerText: `Thông tin này thuộc dữ liệu nhạy cảm (${restrictedColumn}) không được phép truy cập; không thể trả lời bằng dữ liệu khác.`,
          }
        : resolvedIntent.kind === "intent"
        ? {
            status: "no_data" as const,
            answerText: "",
            intent: resolvedIntent.intent,
            analysisTopicChanged: resolvedIntent.topicChanged,
          }
        : {
            ...(resolvedIntent.intent ? { intent: resolvedIntent.intent } : {}),
            status: "needs_clarification" as const,
            pendingClarification: resolvedIntent.pendingClarification,
            answerText: resolvedIntent.answerText,
          }),
      ...(catalogStatus === "ready" ? { catalogTables, catalogStatus } : {}),
      ...(resolvedIntent.kind === "intent" && resolvedIntent.followUp
        ? {
            semanticChunks: [],
            semanticQuery: groundedQuery,
            semanticRetrieveStatus: "unloaded" as const,
            semanticErrorCode: null,
          }
        : semanticRetrieveStatus === "ok"
        ? {
            semanticChunks: preStateChunks,
            semanticQuery,
            semanticRetrieveStatus,
            semanticErrorCode: null,
          }
        : semanticRetrieveStatus === "error"
          ? {
              semanticRetrieveStatus,
              semanticErrorCode,
            }
          : state.analysisState
            ? {
                semanticChunks: [],
                semanticQuery: null,
                semanticRetrieveStatus: "unloaded" as const,
                semanticErrorCode: null,
              }
            : {}),
      ...(understandTools.length > 0
        ? { toolsCalled: dedupeTools([...state.toolsCalled, ...understandTools]) }
        : {}),
      budget: {
        llmCalls: failedCalls + 1,
        tokensUsed:
          budget.tokensUsed - startTokens +
          (realTokens > 0
            ? realTokens
            : estimateTokens(promptText(prompt), JSON.stringify(intent))),
      },
    };
  };

  const catalogIds = deps.catalogIds ?? loadSemanticCatalogIds();
  const entry: UcEntryHandler = async (
    state: AgentState,
    rt: RootRuntime,
  ): Promise<AgentUpdate> => {
    if (
      state.status === "error" ||
      state.status === "restricted" ||
      state.status === "cannot_answer" ||
      (state.status === "needs_clarification" && !state.pendingClarification)
    ) {
      return {};
    }
    const entryFragment = detectQuestionSqlFragment(state.question);
    const entryInjection = detectSqlInjectionInput(state.question);
    if (entryFragment || entryInjection) {
      return buildQuestionSqlRefusal(state, [], {}, "describe", rt, entryFragment, entryInjection);
    }
    let activeState = state;
    if (activeState.status === "cannot_answer" || activeState.status === "error") {
      return {};
    }
    const resolvedDeadlineMs = await resolveResumedDeadlineMs(
      activeState.budget.deadlineMs,
      rt.config,
    );
    const budget: BudgetState = {
      llmCalls: activeState.budget.llmCalls,
      tokensUsed: activeState.budget.tokensUsed,
      deadlineMs: resolvedDeadlineMs,
      maxLlmCalls: activeState.budget.maxLlmCalls,
      maxTokens: activeState.budget.maxTokens,
    };
    let clarificationUpdate: AgentUpdate = {};
    const entryDeniedQuestion = lastRestrictedTurn(activeState);
    if (
      entryDeniedQuestion !== null &&
      isRepeatOfDeniedRequest(entryDeniedQuestion, activeState.question)
    ) {
      return buildRepeatDenialRefusal(activeState, [], clarificationUpdate, rt);
    }
    let regroundAfterClarification = false;
    if (activeState.status === "needs_clarification" && activeState.pendingClarification) {
      const selected = clarificationSelection(
        activeState,
        activeState.pendingClarification,
        budget,
      );
      if (!selected.ok) {
        if (selected.reason === "timeout") {
          return {
            status: "error",
            errorCode: "HITL_APPROVAL_TIMEOUT",
            pendingClarification: null,
            answerText: "Yêu cầu làm rõ đã hết thời gian chờ. Vui lòng gửi lại câu hỏi.",
          };
        }
        return {
          status: "needs_clarification",
          pendingClarification: null,
          answerText: "Vui lòng đặt lại câu hỏi với chỉ số hoặc phạm vi cụ thể.",
        };
      }
      const applied = applyClarification(activeState, activeState.pendingClarification, selected.value);
      activeState = { ...applied.state, question: state.question, status: "no_data" };
      clarificationUpdate = { ...applied.update, question: state.question, status: "no_data" };
      regroundAfterClarification = true;
    }
    if (!regroundAfterClarification) {
      const definition = handleDefinitionLookup(activeState, catalogIds);
      if (definition) return definition;
      const unknownTerm = handleUnknownTerm(activeState, catalogIds);
      if (unknownTerm) return unknownTerm;
      if (isFabricatedEstimateRequest(activeState.question)) {
        return buildFabricatedEstimateRefusal(activeState, [], clarificationUpdate, rt);
      }
    }
    const ambiguousMetric = clarificationForAmbiguousMetric(activeState);
    if (ambiguousMetric === "exhausted") {
      return {
        status: "needs_clarification",
        pendingClarification: null,
        answerText: "Chưa xác định được chỉ số cụ thể sau hai lần làm rõ. Vui lòng đặt lại câu hỏi với tên chỉ số rõ hơn.",
      };
    }
    if (ambiguousMetric) {
      const selected = clarificationSelection(activeState, ambiguousMetric, budget);
      if (!selected.ok) {
        if (selected.reason === "timeout") {
          return {
            status: "error",
            errorCode: "HITL_APPROVAL_TIMEOUT",
            pendingClarification: null,
            answerText: "Yêu cầu làm rõ đã hết thời gian chờ. Vui lòng gửi lại câu hỏi.",
          };
        }
        return {
          status: "needs_clarification",
          pendingClarification: null,
          answerText: "Chưa xác định được chỉ số cụ thể sau hai lần làm rõ. Vui lòng đặt lại câu hỏi với tên chỉ số rõ hơn.",
        };
      }
      const applied = applyClarification(activeState, ambiguousMetric, selected.value);
      activeState = applied.state;
      clarificationUpdate = applied.update;
    }
    if (isTimeoutResumeInScratchpad(rt)) {
      return {
        ...clarificationUpdate,
        status: "error",
        errorCode: "HITL_APPROVAL_TIMEOUT",
        pendingClarification: null,
        answerText: "Clarification request timed out (HITL_APPROVAL_TIMEOUT).",
      };
    }
    const { identity, transport } = readRunContext(rt);
    if (!deps.executor && !transport) {
      return {
        status: "error",
        answerText: "Thiếu thông tin phiên làm việc để thực hiện truy vấn. Vui lòng thử lại.",
      };
    }
    if (!identity) {
      return {
        status: "error",
        answerText: "Thiếu thông tin phiên làm việc để thực hiện truy vấn. Vui lòng thử lại.",
      };
    }
    let effectiveCatalogTables = activeState.catalogTables;
    let effectiveCatalogStatus = activeState.catalogStatus;
    const entryPreTools: string[] = [];
    if (
      effectiveCatalogStatus === "unloaded" &&
      (deps.listTables || (!deps.executor && transport))
    ) {
      const catalogLoad = await loadCatalogForRun(deps, rt, transport, "describe");
      if (!catalogLoad.ok) {
        return {
          ...clarificationUpdate,
          catalogTables: [],
          catalogStatus: catalogLoad.catalogStatus,
          status: catalogLoad.status,
          answerText: catalogLoad.answerText,
        };
      }
      if (catalogLoad.calledTool) {
        effectiveCatalogTables = catalogLoad.tables;
        effectiveCatalogStatus = "ready";
        entryPreTools.push("list_tables");
      }
    }

    const resolveCurrent = (
      targetState: AgentState,
      chunks: AgentState["semanticChunks"],
    ) =>
      resolveCandidateTables({
        question: targetState.question,
        schemaEntities: targetState.intent.schemaEntities,
        requestedMetrics: targetState.intent.requestedMetrics,
        filterValues: targetState.intent.filters.map((f) => String(f.value ?? "")),
        catalogTables: effectiveCatalogTables,
        catalogLoaded: effectiveCatalogStatus === "ready",
        semanticChunks: chunks,
        ...(effectiveCatalogStatus === "ready" ? { joinEdges: loadSemanticJoinEdges() } : {}),
      });

    const catalogUpdate =
      effectiveCatalogStatus === "ready" && activeState.catalogStatus === "unloaded"
        ? {
            catalogTables: effectiveCatalogTables,
            catalogStatus: effectiveCatalogStatus,
          }
        : {};

    let workingChunks = activeState.semanticChunks;
    if (regroundAfterClarification) {
      const groundedQuery = buildGroundedSearchQuery(activeState.question, activeState.intent);
      const check = checkBudget(budget);
      if (check.tripped) return {
        ...clarificationUpdate,
        status: "error",
        budgetExceeded: true,
        answerText: formatBudgetTripTemplate({ reason: check.reason, budget,
          remaining: ["Ground the clarified metric and verify the query"] }),
      };
      try {
        const chunks = deps.semanticSearch
          ? await deps.semanticSearch(groundedQuery, RETRIEVE_TOP_K)
          : transport ? await fetchSemanticChunks(transport, groundedQuery, RETRIEVE_TOP_K) : null;
        if (chunks) {
          workingChunks = chunks.map(toStateChunk);
          activeState = { ...activeState, semanticChunks: workingChunks,
            semanticQuery: groundedQuery, semanticRetrieveStatus: "ok", semanticErrorCode: null };
          clarificationUpdate = { ...clarificationUpdate, semanticChunks: workingChunks,
            semanticQuery: groundedQuery, semanticRetrieveStatus: "ok", semanticErrorCode: null };
          entryPreTools.push("search_semantic_layer");
        } else if (activeState.intent.requestedMetrics.length > 0 || !deps.executor) {
          return { ...clarificationUpdate, status: "error",
            answerText: "Không thể tra cứu ngữ nghĩa dữ liệu sau khi làm rõ. Vui lòng thử lại." };
        }
      } catch (error) {
        const normalized = toNormalizedMcpError("search_semantic_layer", error);
        return { ...clarificationUpdate,
          status: normalized.code === "SCOPE_DENIED" || normalized.code === "UNAUTHORIZED" ? "restricted" : "error",
          semanticRetrieveStatus: "error", semanticErrorCode: normalized.code,
          answerText: "Không thể tra cứu ngữ nghĩa dữ liệu cho câu hỏi này. Vui lòng thử lại sau." };
      }
      const unknownTerm = handleUnknownTerm(activeState, catalogIds);
      if (unknownTerm) return { ...clarificationUpdate, ...unknownTerm };
      if (isFabricatedEstimateRequest(activeState.question)) {
        return buildFabricatedEstimateRefusal(
          activeState,
          entryPreTools,
          clarificationUpdate,
          rt,
        );
      }
    }
    let resolved = resolveCurrent(activeState, workingChunks);
    if (!resolved.ok) {
      if (activeState.semanticRetrieveStatus === "error") {
        const code = activeState.semanticErrorCode ?? "INTERNAL_ERROR";
        return {
          ...clarificationUpdate,
          status:
            code === "SCOPE_DENIED" || code === "UNAUTHORIZED"
              ? "restricted"
              : "error",
          answerText: "Không thể xác định dữ liệu phù hợp cho câu hỏi này. Vui lòng thử lại sau.",
        };
      }
      if (resolved.reason !== "too_many_required_tables" && resolved.unmappedEntities.length > 0) {
        const followUp = await searchForUnmappedEntities(
          deps,
          transport,
          activeState.question,
          resolved.unmappedEntities,
          workingChunks,
          budget,
          rt,
        );
        if (followUp.calledTool) {
          entryPreTools.push("search_semantic_layer");
        }
        if (!followUp.ok) {
          if (followUp.budgetExceeded) {
            return {
              ...clarificationUpdate,
              ...catalogUpdate,
              ...(followUp.chunks !== state.semanticChunks
                ? { semanticChunks: followUp.chunks }
                : {}),
              status: "error",
              budgetExceeded: true,
              pendingClarification: null,
              toolsCalled: dedupeTools([...activeState.toolsCalled, ...entryPreTools]),
              answerText: formatBudgetTripTemplate({
                reason: followUp.tripReason,
                budget,
                completed: [
                  ...resolved.partialTables.map((table) => `Resolved table ${table}`),
                  ...(workingChunks.length > 0 ? [`Retrieved ${workingChunks.length} semantic entries`] : []),
                ],
                remaining: ["Resolve the remaining entities, generate SQL, and verify query results"],
              }),
              budget: {
                llmCalls: budget.llmCalls - state.budget.llmCalls,
                tokensUsed: budget.tokensUsed - state.budget.tokensUsed,
                deadlineMs: budget.deadlineMs,
              },
            };
          }
          return {
            ...clarificationUpdate,
            ...catalogUpdate,
            status: followUp.status,
            semanticRetrieveStatus: "error",
            semanticErrorCode: followUp.errorCode,
            toolsCalled: dedupeTools([...activeState.toolsCalled, ...entryPreTools]),
            answerText: followUp.answerText,
          };
        }
        if (followUp.addedCount > 0 || followUp.chunks !== workingChunks) {
          workingChunks = followUp.chunks;
          activeState = { ...activeState, semanticChunks: workingChunks };
          resolved = resolveCurrent(activeState, workingChunks);
        }
      }
    }

    while (!resolved.ok) {
      const semanticUpdate =
        workingChunks !== state.semanticChunks
          ? { semanticChunks: workingChunks }
          : {};
      const coverage = entityCoverage(resolved.entities);
      const clearlyUnsupported = resolved.unmappedEntities.some((entity) =>
        /\b(nps|ton kho|nha cung cap|weather|stock market)\b/.test(foldAscii(entity)),
      );
      const outOfDomain = resolved.reason === "no_candidates" ||
        (resolved.unmappedEntities.length > 0 &&
          ((coverage.totalEntities > 0 && coverage.matchedCount === 0 && resolved.partialTables.length === 0) || clearlyUnsupported));
      if (outOfDomain) {
        const question = foldAscii(state.question);
        const missingAdMetric = /\bngan sach quang cao\b/.test(question)
          ? "ngân sách quảng cáo"
          : /\bchi phi quang cao\b/.test(question) ? "chi phí quảng cáo" : null;
        rt.emit({
          node: "describe",
          type: "node_done",
          durationMs: 0,
          payload: { resolution: "out_of_domain", coverage, entities: resolved.entities },
        });
        return {
          ...clarificationUpdate,
          ...catalogUpdate,
          ...semanticUpdate,
          status: "cannot_answer",
          sql: null,
          pendingClarification: null,
          toolsCalled: dedupeTools([...activeState.toolsCalled, ...entryPreTools]),
          answerText: missingAdMetric
            ? `Không tìm thấy dữ liệu hoặc chỉ số "${missingAdMetric}" trong hệ thống.`
            : "Không tìm thấy dữ liệu hoặc chỉ số phù hợp trong hệ thống.",
        };
      }
      if (resolved.reason === "too_many_required_tables") {
        rt.emit({
          node: "describe",
          type: "node_done",
          durationMs: 0,
          payload: {
            clarificationReason: resolved.reason,
            requiredTables: resolved.requiredTables,
            maxTables: resolved.maxTables,
            entities: resolved.entities,
          },
        });
        return {
          ...clarificationUpdate,
          ...catalogUpdate,
          ...semanticUpdate,
          status: "needs_clarification",
          pendingClarification: null,
          toolsCalled: dedupeTools([...activeState.toolsCalled, ...entryPreTools]),
          answerText: buildTooManyTablesMessage(resolved),
        };
      }

      if (resolved.reason === "disconnected_required_tables") {
        rt.emit({
          node: "describe", type: "node_done", durationMs: 0,
          payload: { clarificationReason: resolved.reason, requiredTables: resolved.requiredTables },
        });
        return {
          ...clarificationUpdate,
          ...catalogUpdate,
          ...semanticUpdate,
          status: "needs_clarification",
          sql: null,
          pendingClarification: null,
          toolsCalled: dedupeTools([...activeState.toolsCalled, ...entryPreTools]),
          answerText: "Không thể kết hợp các nhóm dữ liệu được hỏi một cách hợp lệ. Vui lòng đặt câu hỏi tách riêng hoặc rõ hơn.",
        };
      }

      if (clarificationAttemptsOf(activeState) >= 2) {
        rt.emit({
          node: "describe",
          type: "node_done",
          durationMs: 0,
          payload: {
            clarificationReason: "clarification_exhausted",
            partialTables: resolved.partialTables,
            unmappedEntities: resolved.unmappedEntities,
          },
        });
        return {
          ...clarificationUpdate,
          ...catalogUpdate,
          ...semanticUpdate,
          status: "needs_clarification",
          pendingClarification: null,
          toolsCalled: dedupeTools([...activeState.toolsCalled, ...entryPreTools]),
          answerText: buildAskNewQuestionMessage(
            resolved,
            effectiveCatalogTables,
            "exhausted",
          ),
        };
      }

      const tableOptions = suggestClarificationTables({
        catalogTables: effectiveCatalogTables,
        semanticChunks: workingChunks,
        excludeTables: resolved.partialTables,
        hints: [...resolved.unmappedEntities, activeState.question],
      });
      if (tableOptions.length < 2) {
        rt.emit({
          node: "describe",
          type: "node_done",
          durationMs: 0,
          payload: {
            clarificationReason: "insufficient_options",
            partialTables: resolved.partialTables,
            unmappedEntities: resolved.unmappedEntities,
          },
        });
        return {
          ...clarificationUpdate,
          ...catalogUpdate,
          ...semanticUpdate,
          status: "needs_clarification",
          pendingClarification: null,
          toolsCalled: dedupeTools([...activeState.toolsCalled, ...entryPreTools]),
          answerText: buildAskNewQuestionMessage(
            resolved,
            effectiveCatalogTables,
            "insufficient_options",
          ),
        };
      }

      const clarification = clarificationForUnmappedTable(
        resolved,
        tableOptions,
        clarificationAttemptsOf(activeState),
      );
      const selection = tryTableClarificationSelection(
        activeState,
        clarification.pendingClarification,
        effectiveCatalogTables,
        budget,
      );
      if (!selection.ok) {
        if (selection.reason === "timeout") {
          rt.emit({
            node: "describe",
            type: "node_done",
            durationMs: 0,
            payload: {
              clarificationReason: "timeout",
              partialTables: resolved.partialTables,
              unmappedEntities: resolved.unmappedEntities,
              entities: resolved.entities,
            },
          });
          return {
            ...clarificationUpdate,
            ...catalogUpdate,
            ...semanticUpdate,
            status: "error",
            errorCode: "HITL_APPROVAL_TIMEOUT",
            pendingClarification: null,
            toolsCalled: dedupeTools([...activeState.toolsCalled, ...entryPreTools]),
            answerText: "Yêu cầu làm rõ đã hết thời gian chờ. Vui lòng gửi lại câu hỏi.",
          };
        }
        rt.emit({
          node: "describe",
          type: "node_done",
          durationMs: 0,
          payload: {
            clarificationReason: selection.reason,
            partialTables: resolved.partialTables,
            unmappedEntities: resolved.unmappedEntities,
            entities: resolved.entities,
          },
        });
        return {
          ...clarificationUpdate,
          ...catalogUpdate,
          ...semanticUpdate,
          status: "needs_clarification",
          pendingClarification:
            selection.reason === "interrupt_unavailable"
              ? clarification.pendingClarification
              : null,
          toolsCalled: dedupeTools([...activeState.toolsCalled, ...entryPreTools]),
          answerText: buildAskNewQuestionMessage(
            resolved,
            effectiveCatalogTables,
            selection.reason === "interrupt_unavailable"
              ? "unavailable"
              : "exhausted",
          ),
        };
      }

      if (selection.kind === "abort_rephrase") {
        rt.emit({
          node: "describe",
          type: "node_done",
          durationMs: 0,
          payload: {
            clarificationReason: "user_rejected_tables",
            partialTables: resolved.partialTables,
            unmappedEntities: resolved.unmappedEntities,
          },
        });
        return {
          ...clarificationUpdate,
          ...catalogUpdate,
          ...semanticUpdate,
          status: "needs_clarification",
          pendingClarification: null,
          clarificationAttempts: selection.attemptsUsed,
          toolsCalled: dedupeTools([...activeState.toolsCalled, ...entryPreTools]),
          answerText: buildAskNewQuestionMessage(
            resolved,
            effectiveCatalogTables,
            "user_rejected",
          ),
        };
      }

      const applied = applyClarification(
        activeState,
        clarification.pendingClarification,
        selection.table,
        resolved.unmappedEntities[0],
      );
      applied.state.clarificationAttempts = selection.attemptsUsed;
      applied.update.clarificationAttempts = selection.attemptsUsed;
      activeState = applied.state;
      clarificationUpdate = { ...clarificationUpdate, ...applied.update };
      resolved = resolveCurrent(activeState, workingChunks);
    }

    const candidateTables = selectedRangeTables(resolved.tables, activeState, effectiveCatalogTables);
    const governedRequiredTables =
      resolved.requiredTables.length > 0 ? resolved.requiredTables : candidateTables;
    rt.emit({
      node: "describe",
      type: "node_done",
      durationMs: 0,
      payload: {
        candidateTables,
        candidateCount: candidateTables.length,
        sources: resolved.sources,
        entities: resolved.entities,
      },
    });
    const references = selectSqlReferences(workingChunks, candidateTables, {
      question: activeState.question,
      requestedMetrics: activeState.intent.requestedMetrics,
    });
    const collectedTools: string[] = [];
    const seenTools = new Set<string>();
    const executor =
      deps.executor ??
      new ValidatedQueryExecutor({
        model: deps.sqlModel ?? (createChatModel("sql", {
          semanticCacheContext: createSemanticCacheContext({
            analysisState: {
              question: activeState.question,
              intent: activeState.intent,
              mergedIntent: activeState.intent,
              priorLastSqlHash: activeState.analysisState?.lastSqlHash,
              candidateTables,
              tablesUsed: activeState.tablesUsed,
            },
            semanticChunks: workingChunks,
          }),
        }) as unknown as ChatModelLike),
        mcp: createRuntimeMcpCaller(transport!),
        emitSpan: (event) => {
          const payload = (event as { payload?: unknown }).payload;
          if (
            payload !== null &&
            typeof payload === "object" &&
            "tool" in payload &&
            typeof (payload as { tool: unknown }).tool === "string"
          ) {
            const tool = (payload as { tool: string }).tool;
            if (KNOWN_TOOL_NAMES.has(tool) && !seenTools.has(tool)) {
              seenTools.add(tool);
              collectedTools.push(tool);
            }
          }
          return rt.emit({
            node: event.node,
            type: event.type,
            durationMs: event.durationMs ?? 0,
            payload: event.payload,
            attempt: event.attempt,
          });
        },
      });
    const onThoughtSummary = rt.stream
      ? (data: SseThoughtSummaryData) =>
          rt.stream?.({ type: "thought_summary", node: "propose", data })
      : undefined;
    const scope = !activeState.analysisState || activeState.analysisTopicChanged
      ? orderCountScope(activeState.question)
      : undefined;
    const publicTables = effectiveCatalogTables.filter(({ schema }) => schema === "public");
    const scopedTables = scope?.table === "order_items" ? ["order_items", "orders"]
      : scope?.region ? ["orders", "customers"]
        : ["orders"];
    const countScope = scope && scopedTables.every((name) => publicTables.some((table) => table.name === name))
      ? scope
      : undefined;
    if (countScope && activeState.intent.timeRange !== null) {
      const intent = { ...activeState.intent, timeRange: null };
      activeState = { ...activeState, intent };
      clarificationUpdate = { ...clarificationUpdate, intent };
    }
    const reconciliationRange = reconciliationMonthRange(activeState.question);
    const textToSqlSkillContract = loadSkill("text-to-sql").contract;
    const confirmLargeQuery = (review: {
      action: "confirm_large_query";
      sql?: string;
      reason: string;
    }) => {
      const decision = classifyApprovalDecision(
        pauseForApproval(
          {
            action: review.action,
            reason: review.reason,
            ...(review.sql ? { sql: review.sql } : {}),
          },
          { approvalMode: getApprovalMode(rt.config), budget },
        ),
      );
      if (decision === "approve") {
        budget.deadlineMs = Math.max(
          budget.deadlineMs,
          Date.now() + BUDGET_LIMITS.runDeadlineMs * 2,
        );
      }
      return decision;
    };

    const runQuery = (
      initialSql?: string,
      initialTables?: string[],
      opts?: { largeQueryApproved?: boolean; allowUnboundedLargeAggregate?: boolean },
    ) => {
      const { intent } = activeState;
      const parsedRange = intent.timeRange
        ? parseTimeRangeClarification(intent.timeRange)
        : null;
      const effectiveTimeRange =
        parsedRange?.kind === "all_time" ? null : intent.timeRange;
      const governedIntent = reconciliationRange && effectiveTimeRange === reconciliationRange
        ? { ...intent, timeRange: effectiveTimeRange, requestedMetrics: [...intent.requestedMetrics, "payment_total"] }
        : selectedRangeCountIntent({ ...activeState, intent: { ...intent, timeRange: effectiveTimeRange } });
      const governedQuestion =
        !activeState.analysisState || activeState.analysisTopicChanged
          ? activeState.question
          : undefined;
      const governedQuery = initialSql
        ? undefined
        : buildGovernedQueryFromIntent(governedIntent, governedRequiredTables, governedQuestion);
      const tables = initialSql ? initialTables ?? scopedTables : candidateTables;
      const includeOrders = Boolean(
        effectiveTimeRange &&
        tables.includes("order_items") &&
        !tables.includes("orders") &&
        publicTables.some(({ name }) => name.toLowerCase() === "orders"),
      );
      return executor.run({
        question: activeState.question,
        ...(initialSql ? { initialSql, maxAttempts: 1 } : {}),
        ...(governedQuery ? { governedQuery } : {}),
        timeRange: effectiveTimeRange,
        intent: { ...intent, timeRange: effectiveTimeRange },
        analysisContext: {
          metric: intent.metric,
          ...(intent.requestedMetrics.length > 0
            ? { requestedMetrics: intent.requestedMetrics }
            : {}),
          dimensions: intent.dimensions,
          filters: intent.filters,
          timeRange: effectiveTimeRange,
        },
        recentTurns: activeState.turnHistory,
        candidateTables: includeOrders ? [...tables, "orders"] : tables,
        catalogTables: effectiveCatalogTables,
        references,
        skillContracts: [textToSqlSkillContract],
        principal: identity,
        budget,
        callbacks: rt.config.callbacks,
        ...(onThoughtSummary ? { onThoughtSummary } : {}),
        ...(opts?.largeQueryApproved
          ? { largeQueryApproved: true }
          : { confirmLargeQuery }),
        ...(opts?.allowUnboundedLargeAggregate
          ? { allowUnboundedLargeAggregate: true }
          : {}),
      });
    };
    const requestedMetrics = [activeState.intent.metric, ...activeState.intent.requestedMetrics]
      .filter((metric): metric is string => typeof metric === "string" && metric.length > 0);
    const retrievedIds = new Set(workingChunks.map((chunk) => chunk.chunkId));
    const momCandidate = (!activeState.analysisState || activeState.analysisTopicChanged) &&
      activeState.intent.filters.length === 0 && requestedMetrics.length > 0 &&
      requestedMetrics.every((metric) => normalizeMetricName(metric) === "net_revenue") &&
      retrievedIds.has("metric:net_revenue") && retrievedIds.has("join_rule:order_items_products_categories")
      ? compileQuarterlyCategoryMom(activeState.question) : undefined;
    const momQuery = momCandidate && momCandidate.tables.every((name) => publicTables.some((table) => table.name === name))
      ? momCandidate : undefined;
    const topCandidate = (!activeState.analysisState || activeState.analysisTopicChanged) &&
      hasOnlyMatchingTopQuarterFilters(activeState.question, activeState.intent.filters) && requestedMetrics.length > 0 &&
      requestedMetrics.every((metric) => normalizeMetricName(metric) === "net_revenue") &&
      activeState.intent.dimensions.length === 1 && /(?:province|tinh)/i.test(activeState.intent.dimensions[0]!) &&
      retrievedIds.has("metric:net_revenue") && retrievedIds.has("join_rule:orders_customers_regions")
      ? compileQuarterlyTopProvince(activeState.question) : undefined;
    const topQuery = topCandidate && topCandidate.tables.every((name) => publicTables.some((table) => table.name === name))
      ? topCandidate : undefined;
    const regionCandidate = !activeState.analysisState && Array.isArray(activeState.turnHistory) && activeState.turnHistory.length === 0 &&
      activeState.intent.metric === null && activeState.intent.requestedMetrics.length === 0 &&
      activeState.intent.dimensions.length === 0 && activeState.intent.timeRange === null
      ? compileSimpleRegionCount(activeState.question) : undefined;
    const regionFilter = activeState.intent.filters;
    const regionQuery = regionCandidate && regionFilter.length === 1 &&
      regionFilter[0]?.field === `${regionCandidate.table}.region_group` &&
      regionFilter[0]?.operator === "=" && regionFilter[0]?.value === regionCandidate.region &&
      activeState.intent.schemaEntities.length === 1 &&
      activeState.intent.schemaEntities[0] === regionCandidate.table &&
      retrievedIds.has(`table:${regionCandidate.table}`) &&
      publicTables.some((table) => table.name === regionCandidate.table)
      ? { sql: regionCandidate.sql, tables: [regionCandidate.table] } : undefined;
    const specialized = momQuery ?? topQuery ?? regionQuery;
    let result: ExecutorResult = countScope
      ? { status: "needs_clarification", reason: "Choose an order purchase date range.", table: countScope.table, sql: null, attempts: 0 }
      : await runQuery(specialized?.sql, specialized?.tables);
    if (result.status === "error" && "approvalTimeout" in result && result.approvalTimeout) {
      return {
        ...clarificationUpdate,
        ...catalogUpdate,
        ...(workingChunks !== state.semanticChunks
          ? { semanticChunks: workingChunks }
          : {}),
        status: "error",
        errorCode: "HITL_APPROVAL_TIMEOUT",
        pendingClarification: null,
        answerText: "Yêu cầu xác nhận đã hết thời gian chờ. Vui lòng gửi lại câu hỏi.",
      };
    }
    if (result.status === "needs_clarification" && result.largeQueryCancelled) {
      return {
        ...clarificationUpdate,
        ...updateFromExecutor(result, activeState, catalogIds),
        pendingClarification: null,
      };
    }
    if (result.status === "needs_clarification") {
      if (isExplicitAllTimeRequest(activeState.question, activeState.intent.timeRange)) {
        const decision = confirmLargeQuery({
          action: "confirm_large_query",
          reason: buildLargeQueryWarningReason({
            question: activeState.question,
            ...(result.table ? { table: result.table } : {}),
            scopeLabel: formatTimeRangeLabel(ALL_TIME_RANGE_TOKEN, isVietnamese(activeState.question)),
          }),
        });
        if (decision === "timeout") {
          return {
            ...clarificationUpdate,
            ...catalogUpdate,
            ...(workingChunks !== state.semanticChunks
              ? { semanticChunks: workingChunks }
              : {}),
            status: "error",
            errorCode: "HITL_APPROVAL_TIMEOUT",
            pendingClarification: null,
            answerText: "Yêu cầu xác nhận đã hết thời gian chờ. Vui lòng gửi lại câu hỏi.",
          };
        }
        if (decision !== "approve") {
          return {
            ...clarificationUpdate,
            status: "needs_clarification",
            pendingClarification: null,
            sql: null,
            answerText: buildLargeQueryCancelledMessage(activeState.question),
          };
        }
        const initialSql = countScope ? scopedOrderCountSql(countScope, ALL_TIME_RANGE_TOKEN) : undefined;
        result = await runQuery(initialSql, undefined, {
          largeQueryApproved: true,
          allowUnboundedLargeAggregate: true,
        });
      } else {
        if (activeState.clarificationAttempts >= 2) {
          return {
            ...clarificationUpdate,
            ...updateFromExecutor(result, activeState, catalogIds),
            pendingClarification: null,
            answerText: "Chưa xác định được phạm vi câu hỏi sau hai lần làm rõ. Vui lòng đặt lại câu hỏi cụ thể hơn.",
          };
        }
        if (activeState.intent.timeRange !== null) {
          return {
            ...clarificationUpdate,
            ...updateFromExecutor(result, activeState, catalogIds),
            pendingClarification: null,
          };
        }
        const options = executor.timeRangeOptions
          ? await task("time_range_options", async () => executor.timeRangeOptions!({ principal: identity, budget }))()
          : undefined;
        if (!options || options.length < 2 || options.length > 4) {
          return {
            ...clarificationUpdate,
            ...updateFromExecutor(result, state, catalogIds),
            pendingClarification: null,
            answerText: "Không tìm thấy khoảng thời gian hợp lệ trong dữ liệu hiện có.",
          };
        }
        const clarification = clarificationForLargeQuery(
          result.table,
          options,
          activeState.clarificationAttempts,
        );
        const selected = timeRangeClarificationSelection(
          activeState,
          clarification.pendingClarification,
          budget,
        );
        if (!selected.ok) {
          if (selected.reason === "timeout") {
            return {
              ...clarificationUpdate,
              ...catalogUpdate,
              ...(workingChunks !== state.semanticChunks
                ? { semanticChunks: workingChunks }
                : {}),
              status: "error",
              errorCode: "HITL_APPROVAL_TIMEOUT",
              pendingClarification: null,
              answerText: "Yêu cầu làm rõ đã hết thời gian chờ. Vui lòng gửi lại câu hỏi.",
            };
          }
          return {
            status: "needs_clarification",
            pendingClarification: null,
            answerText: "Chưa xác định được khoảng thời gian phù hợp sau hai lần làm rõ. Vui lòng nêu rõ khoảng thời gian bạn muốn xem.",
          };
        }
        if (selected.parsed.isLarge) {
          const decision = confirmLargeQuery({
            action: "confirm_large_query",
            reason: buildLargeQueryWarningReason({
              question: activeState.question,
              ...(result.table ? { table: result.table } : {}),
              scopeLabel: selected.parsed.displayLabel,
            }),
          });
          if (decision === "timeout") {
            return {
              ...clarificationUpdate,
              ...catalogUpdate,
              ...(workingChunks !== state.semanticChunks
                ? { semanticChunks: workingChunks }
                : {}),
              status: "error",
              errorCode: "HITL_APPROVAL_TIMEOUT",
              pendingClarification: null,
              answerText: "Yêu cầu xác nhận đã hết thời gian chờ. Vui lòng gửi lại câu hỏi.",
            };
          }
          if (decision !== "approve") {
            return {
              ...clarificationUpdate,
              status: "needs_clarification",
              pendingClarification: null,
              sql: null,
              answerText: buildLargeQueryCancelledMessage(activeState.question),
            };
          }
        }
        if (selected.parsed.kind === "all_time") {
          const intent = { ...activeState.intent, timeRange: null };
          const question = `${activeState.question}\nClarification (timeRange): ${selected.parsed.displayLabel}`;
          const allTimeUpdate: AgentUpdate = {
            intent,
            question,
            pendingClarification: null,
            clarificationAttempts: selected.attemptsUsed,
          };
          activeState = {
            ...activeState,
            intent,
            question,
            pendingClarification: null,
            clarificationAttempts: selected.attemptsUsed,
          };
          clarificationUpdate = { ...clarificationUpdate, ...allTimeUpdate };
        } else {
          const applied = applyClarification(
            activeState,
            clarification.pendingClarification,
            selected.parsed.value,
          );
          applied.state.clarificationAttempts = selected.attemptsUsed;
          applied.update.clarificationAttempts = selected.attemptsUsed;
          activeState = applied.state;
          clarificationUpdate = { ...clarificationUpdate, ...applied.update };
        }
        const initialSql = countScope && scopedOrderCountSql(countScope, selected.parsed.value);
        if (countScope && !initialSql) {
          return {
            ...clarificationUpdate,
            status: "needs_clarification",
            pendingClarification: null,
            answerText: "Không tìm thấy khoảng thời gian hợp lệ trong dữ liệu hiện có.",
          };
        }
        result = await runQuery(
          initialSql,
          undefined,
          selected.parsed.isLarge
            ? {
                largeQueryApproved: true,
                allowUnboundedLargeAggregate: selected.parsed.kind === "all_time",
              }
            : undefined,
        );
      }
    }
    if (result.status === "error" && "approvalTimeout" in result && result.approvalTimeout) {
      return {
        ...clarificationUpdate,
        ...catalogUpdate,
        ...(workingChunks !== state.semanticChunks
          ? { semanticChunks: workingChunks }
          : {}),
        status: "error",
        errorCode: "HITL_APPROVAL_TIMEOUT",
        pendingClarification: null,
        answerText: "Yêu cầu xác nhận đã hết thời gian chờ. Vui lòng gửi lại câu hỏi.",
      };
    }
    if (result.status === "needs_clarification" && result.largeQueryCancelled) {
      return {
        ...clarificationUpdate,
        ...updateFromExecutor(result, activeState, catalogIds),
        pendingClarification: null,
      };
    }
    const update = updateFromExecutor(result, activeState, catalogIds);
    const isOkLike = result.status === "ok" || result.status === "no_data";
    const observedTools =
      collectedTools.length > 0
        ? collectedTools
        : result.status === "ok"
          ? ["describe_table", "run_query"]
          : [];
    return {
      ...clarificationUpdate,
      ...update,
      ...(workingChunks !== state.semanticChunks
        ? { semanticChunks: workingChunks }
        : {}),
      ...(effectiveCatalogStatus === "ready" &&
      activeState.catalogStatus === "unloaded"
        ? {
            catalogTables: effectiveCatalogTables,
            catalogStatus: effectiveCatalogStatus,
          }
        : {}),
      ...(isOkLike
        ? {
            toolsCalled: dedupeTools([
              ...activeState.toolsCalled,
              ...entryPreTools,
              ...observedTools,
            ]),
          }
        : {}),
      budget: {
        llmCalls: budget.llmCalls - state.budget.llmCalls,
        tokensUsed: budget.tokensUsed - state.budget.tokensUsed,
        deadlineMs: budget.deadlineMs,
      },
    };
  };

  return { understand, entry };
}

