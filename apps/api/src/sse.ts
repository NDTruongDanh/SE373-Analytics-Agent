import type { Response } from "express";
import type { AgentState, PendingClarification } from "@shared/agent";
import {
  InsightReportSchema,
  SseAnswerDeltaEventSchema,
  SseCompletedEventSchema,
  SseFailedEventSchema,
  SseIntentParsedEventSchema,
  SseInterruptWaitingEventSchema,
  SseQueryRunningEventSchema,
  SseSchemaRetrievedEventSchema,
  SseSqlGeneratedEventSchema,
  SseSqlRepairedEventSchema,
  SseThoughtSummaryEventSchema,
  SseVizEventSchema,
  type SseAnswerDeltaData,
  type SseEventName,
  type SseThoughtSummaryData,
  type AnalysisPlan,
  type RootCauseAnswer,
} from "@shared/contracts";
import { SSE_ALLOWLIST } from "./constants.js";

export { SSE_ALLOWLIST };

const SCHEMAS = {
  intent_parsed: SseIntentParsedEventSchema,
  schema_retrieved: SseSchemaRetrievedEventSchema,
  sql_generated: SseSqlGeneratedEventSchema,
  sql_repaired: SseSqlRepairedEventSchema,
  query_running: SseQueryRunningEventSchema,
  viz: SseVizEventSchema,
  thought_summary: SseThoughtSummaryEventSchema,
  answer_delta: SseAnswerDeltaEventSchema,
  completed: SseCompletedEventSchema,
  failed: SseFailedEventSchema,
  interrupt_waiting: SseInterruptWaitingEventSchema,
} as const;

export interface SseEnvelope {
  runId: string;
  threadId: string;
  checkpointId?: string;
  node?: string;
  data?: unknown;
}

// Defense-in-depth wire tripwire (not the canonical redactor) for VN 10-digit 0-led phones and emails.
// Negative lookbehind avoids matching digits inside longer integers or after decimal points.
const PHONE_LIKE = /(?<!\d|\d[.,\-/])(?:0(?:3|5|7|8|9)(?:[\s.\-]?\d){8}|02\d(?:[\s.\-]?\d){7,9}|\+84(?:[\s.\-]?\d){8,10})\b/;
const EMAIL_LIKE = /\S+@\S+\.\S+/;

export function containsWirePii(text: string): boolean {
  return PHONE_LIKE.test(text) || EMAIL_LIKE.test(text);
}

function scrubMessage(message: string): string {
  if (containsWirePii(message)) return "[withheld: possible PII in message]";
  return message.slice(0, 500);
}

export function intentPayload(intent: {
  metric: string | null;
  dimensions: string[];
  filters: { field: string; operator: string; value?: unknown }[];
  timeRange: string | null;
}): Record<string, unknown> {
  return {
    metric: intent.metric,
    dimensions: [...intent.dimensions],
    filters: intent.filters.map((f) => ({ field: f.field, operator: f.operator })),
    timeRange: intent.timeRange,
  };
}

export function schemaPayload(tablesUsed: string[]): Record<string, unknown> {
  return { tables: [...tablesUsed], tableCount: tablesUsed.length };
}

export function sqlPayload(
  sql: string | null,
  tablesUsed: string[],
): Record<string, unknown> {
  const statementType =
    sql !== null && /^\s*with\b/i.test(sql)
      ? "WITH"
      : sql !== null && /^\s*select\b/i.test(sql)
        ? "SELECT"
        : "UNKNOWN";
  return { tablesUsed: [...tablesUsed], statementType };
}

// Allow only a restricted, literal-free order-status proposal after gateway acceptance; withhold everything else rather than regex-redacting.
export function displayableSql(sql: string): string | null {
  if (sql.length === 0 || sql.length > 4000 || !/^\s*(?:select|with)\b/i.test(sql)) return null;
  if (!/^[a-zA-Z_\s.,()*+\-/;<>!=]+$/.test(sql) || /--|\/\*|\*\//.test(sql)) return null;
  const safeWords = new Set(["select", "status", "count", "distinct", "as", "n", "total", "order_count", "order_total", "from", "public", "orders", "group", "by", "order", "asc", "desc", "nulls", "first", "last"]);
  if ((sql.match(/[a-zA-Z_]+/g) ?? []).some((word) => !safeWords.has(word.toLowerCase()))) return null;
  return sql;
}

export function sqlRepairedPayload(
  sql: string | null,
  tablesUsed: string[],
  attempt: number,
): Record<string, unknown> {
  return { ...sqlPayload(sql, tablesUsed), attempt };
}

export function runningPayload(statusGroups: number): Record<string, unknown> {
  return { statusGroups };
}

export function thoughtSummaryPayload(data: SseThoughtSummaryData): SseThoughtSummaryData | null {
  if (containsWirePii(data.title)) return null;
  return {
    sectionId: data.sectionId,
    title: data.title,
    index: data.index,
    phase: data.phase,
  };
}

export function answerDeltaPayload(data: SseAnswerDeltaData): SseAnswerDeltaData | null {
  if (containsWirePii(data.delta)) return null;
  return {
    delta: data.delta,
    ...(data.reset ? { reset: true } : {}),
  };
}

export function completedPayload(input: {
  status: string;
  answerText: string;
  toolsCalled: string[];
  total: number;
  citations?: string[];
  tablesUsed?: string[];
  resultPreview?: Record<string, unknown>[];
  resultTruncated?: boolean;
  previewWithheld?: boolean;
  rootCauseAnswer?: RootCauseAnswer;
  analysisPlan?: AnalysisPlan;
}): Record<string, unknown> {
  const safeArtifact = (artifact: RootCauseAnswer | AnalysisPlan | undefined): boolean => {
    if (!artifact) return false;
    const encoded = JSON.stringify(artifact);
    return Buffer.byteLength(encoded, "utf8") <= 90_000 && !containsWirePii(encoded);
  };
  const payload = {
    status: input.status,
    answerText: input.answerText,
    toolsCalled: [...input.toolsCalled],
    total: input.total,
    ...(input.citations ? { citations: [...input.citations] } : {}),
    ...(input.tablesUsed ? { tablesUsed: [...input.tablesUsed] } : {}),
    ...(input.resultPreview ? { resultPreview: [...input.resultPreview] } : {}),
    ...(input.resultTruncated !== undefined ? { resultTruncated: input.resultTruncated } : {}),
    ...(input.previewWithheld ? { previewWithheld: true } : {}),
    ...(safeArtifact(input.rootCauseAnswer) ? { rootCauseAnswer: input.rootCauseAnswer } : {}),
    ...(safeArtifact(input.analysisPlan) ? { analysisPlan: input.analysisPlan } : {}),
  };
  if (containsWirePii(JSON.stringify(payload))) {
    throw new Error("completed answer withheld: possible PII in answer text");
  }
  return payload;
}

const CITATION_ID_RE = /^[a-z_][a-z0-9_.:-]{0,127}$/i;

export function extractRagCitations(state: AgentState): string[] {
  const chunks = state.semanticChunks ?? [];
  if (chunks.length === 0) return [];
  const retrieved = new Set(chunks.map((chunk) => chunk.chunkId));
  const header = state.sql?.split("\n", 1)[0]?.trim() ?? "";

  if (header.toLowerCase().startsWith("-- @citations:")) {
    const fromHeader = [
      ...new Set(
        header
          .slice("-- @citations:".length)
          .split(",")
          .map((id) => id.trim())
          .filter((id) => CITATION_ID_RE.test(id) && retrieved.has(id)),
      ),
    ].slice(0, 10);
    if (fromHeader.length > 0) return fromHeader;
  }

  if (Array.isArray(state.definitionCitations) && state.definitionCitations.length > 0) {
    const verified = [
      ...new Set(
        state.definitionCitations
          .map((id) => id.trim())
          .filter((id) => CITATION_ID_RE.test(id) && retrieved.has(id)),
      ),
    ].slice(0, 10);
    if (verified.length > 0) return verified;
  }

  const match = (state.answerText ?? "").match(/^Citations:\s*(.+?)\.?$/im);
  if (match) {
    const parsed = [
      ...new Set(
        match[1]!
          .split(",")
          .map((id) => id.trim().replace(/\.+$/, ""))
          .filter((id) => CITATION_ID_RE.test(id) && retrieved.has(id)),
      ),
    ].slice(0, 10);
    if (parsed.length > 0) return parsed;
  }

  const chunkIds = chunks
    .map((chunk) => chunk.chunkId)
    .filter((id) => CITATION_ID_RE.test(id));
  const wantsMetric =
    (state.intent?.requestedMetrics?.length ?? 0) > 0 ||
    Boolean(state.intent?.metric);
  const metricIds = chunkIds.filter((id) => id.startsWith("metric:"));
  const preferred =
    wantsMetric && metricIds.length > 0
      ? metricIds
      : metricIds.length > 0 && state.sql === null
        ? metricIds
        : chunkIds;
  return [...new Set(preferred)].slice(0, 5);
}

export function completionArtifacts(state: AgentState): {
  citations: string[];
  tablesUsed: string[];
  resultPreview?: Record<string, unknown>[];
  resultTruncated: boolean;
  previewWithheld?: boolean;
} | null {
  if (state.budgetExceeded || (state.status !== "ok" && state.status !== "no_data")) return null;
  const safeCitations = extractRagCitations(state);
  const tablesUsed = state.tablesUsed
    .filter((table) => /^[a-z_][a-z0-9_]{0,62}$/i.test(table)).slice(0, 10);
  const preview = state.resultPreview.slice(0, 50);
  const serialized = JSON.stringify(preview);
  const resultPreview = Buffer.byteLength(serialized, "utf8") <= 60_000 && !containsWirePii(serialized)
    ? preview : undefined;
  return {
    citations: safeCitations,
    tablesUsed,
    ...(resultPreview ? { resultPreview } : {}),
    resultTruncated: state.resultTruncated,
    ...(!resultPreview ? { previewWithheld: true } : {}),
  };
}

export function vizPayload(state: AgentState): Record<string, unknown> | null {
  const artifacts = completionArtifacts(state);
  if (!artifacts || !artifacts.resultPreview) return null;
  const spec = state.vizSpec;
  if (typeof spec !== "object" || spec === null || !("kind" in spec) || spec.kind !== "insight_report") return null;
  const report = InsightReportSchema.safeParse("report" in spec ? spec.report : null);
  if (!report.success) return null;
  const openuiLang = "openuiLang" in spec && typeof spec.openuiLang === "string"
    ? spec.openuiLang.slice(0, 30000) : "";
  const chartTitle =
    "chartTitle" in spec && typeof spec.chartTitle === "string" && spec.chartTitle.trim().length > 0
      ? spec.chartTitle.trim().slice(0, 200)
      : "Kết quả phân tích";
  const payload = {
    title: chartTitle,
    report: report.data,
    openuiLang,
    resultPreview: artifacts.resultPreview,
    resultTruncated: state.resultTruncated,
    ...( "narrativeDowngraded" in spec && spec.narrativeDowngraded === true ? { narrativeDowngraded: true } : {}),
  };
  const serialized = JSON.stringify(payload);
  return Buffer.byteLength(serialized, "utf8") <= 90_000 && !containsWirePii(serialized) ? payload : null;
}

export function failedPayload(input: {
  code: string;
  message: string;
  retryable: boolean;
  repairable: boolean;
}): Record<string, unknown> {
  return {
    code: input.code,
    message: scrubMessage(input.message),
    retryable: input.retryable,
    repairable: input.repairable,
  };
}

export interface InterruptPayloadInput {
  action?: string;
  reason?: string;
  sql?: string;
  checkpointId?: string;
  asOf?: string;
  pendingClarification?: PendingClarification | string[] | null;
  plan?: unknown;
  currentPlan?: unknown;
}

export function interruptPayload(input: InterruptPayloadInput): Record<string, unknown> {
  const plan = input.currentPlan ?? input.plan;
  let pending: unknown;
  if (Array.isArray(input.pendingClarification)) {
    pending = [...input.pendingClarification];
  } else if (input.pendingClarification) {
    const pc = input.pendingClarification as PendingClarification;
    pending = { ...pc, options: [...pc.options] };
  }
  return {
    ...(input.action ? { action: input.action } : {}),
    ...(input.reason ? { reason: scrubMessage(input.reason) } : {}),
    ...(input.sql && !containsWirePii(input.sql) ? { sql: input.sql.slice(0, 4000) } : {}),
    ...(input.checkpointId ? { checkpointId: input.checkpointId } : {}),
    ...(input.asOf ? { asOf: input.asOf } : {}),
    ...(pending ? { pendingClarification: pending } : {}),
    ...(plan !== undefined ? { plan, currentPlan: plan } : {}),
  };
}

// Validate against the event schema and degrade to a failed event on mismatch so raw payloads never reach the wire.
export function emitSseEvent(
  res: Response,
  event: SseEventName,
  envelope: SseEnvelope,
): void {
  const schema = SCHEMAS[event];
  const candidate = {
    runId: String(envelope.runId ?? ""),
    threadId: String(envelope.threadId ?? ""),
    ...(envelope.checkpointId && event === "interrupt_waiting"
      ? { checkpointId: envelope.checkpointId }
      : {}),
    ...(envelope.node ? { node: envelope.node } : {}),
    event,
    ...(envelope.data !== undefined ? { data: envelope.data } : {}),
  };
  const parsed = schema.safeParse(candidate);
  if (parsed.success) {
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(parsed.data)}\n\n`);
    return;
  }
  const fallback = SseFailedEventSchema.safeParse({
    runId: candidate.runId || "unknown",
    threadId: candidate.threadId || "unknown",
    event: "failed",
    data: {
      code: "INTERNAL_ERROR",
      message: `SSE envelope for '${event}' failed validation; event withheld`,
      retryable: true,
      repairable: false,
    },
  });
  if (fallback.success) {
    res.write(`event: failed\n`);
    res.write(`data: ${JSON.stringify(fallback.data)}\n\n`);
  }
}
