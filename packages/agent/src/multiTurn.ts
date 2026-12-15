import { createHash } from "node:crypto";
import { redactPII } from "@shared/access-policy";
import {
  AnalysisStateSchema,
  IntentFilterSchema,
  type AnalysisState,
  type IntentFilter,
} from "@shared/contracts";
import { z } from "zod";
import type { LangGraphRunnableConfig } from "@langchain/langgraph";
import type { AgentState, AgentUpdate, CatalogTable, PendingClarification, TurnSummary } from "./state.js";
import { parseCitationHeader } from "./validators/citationValidator.js";
import { foldAscii } from "./subgraphs/tableResolver.js";
import { loadSemanticClarificationCatalog, type SemanticClarificationCatalog } from "./semantic/index.js";
import { TEXT_TO_SQL_ROUTE } from "./constants.js";

export const AmbiguousClarificationFieldSchema = z.enum([
  "metric",
  "dimension",
  "timeRange",
  "filterValue",
]);
export type AmbiguousClarificationField = z.infer<typeof AmbiguousClarificationFieldSchema>;

const TIME_GRAIN_DIMENSIONS = new Set(["day", "week", "month", "quarter", "year"]);

export const DeltaFieldSchema = z.enum(["metric", "dimensions", "filters", "timeRange"]);
export const DeltaOpSchema = z.object({
  op: z.enum(["replace", "add", "remove"]),
  field: DeltaFieldSchema,
  value: z.unknown(),
});
export type DeltaOp = z.infer<typeof DeltaOpSchema>;

export interface MultiTurnProposal {
  metric: string | null;
  dimensions: string[];
  filters: IntentFilter[];
  timeRange: string | null;
  requestedMetrics: string[];
  schemaEntities: string[];
  queryMode: AgentState["intent"]["queryMode"];
  isFollowUp: boolean;
  topicChanged: boolean;
  ambiguousReference: boolean;
  clarificationField?: AmbiguousClarificationField | null;
  clarificationCandidates: string[];
  deltaOps: DeltaOp[];
}

export type MultiTurnResolution =
  | { kind: "intent"; intent: AgentState["intent"]; followUp: boolean; topicChanged: boolean }
  | { kind: "clarification"; intent?: AgentState["intent"]; pendingClarification: PendingClarification | null; answerText: string };

function unique(values: readonly string[], max: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    const key = foldAscii(trimmed);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= max) break;
  }
  return out;
}

function strings(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).filter((item): item is string =>
    typeof item === "string" && item.trim().length > 0
  );
}

function filters(value: unknown): IntentFilter[] {
  const candidates = Array.isArray(value) ? value : [value];
  return candidates.flatMap((candidate) => {
    const parsed = IntentFilterSchema.safeParse(candidate);
    return parsed.success ? [parsed.data] : [];
  });
}

function removeSingleFilter(current: IntentFilter[], value: unknown): IntentFilter[] {
  if (typeof value === "string") {
    const target = foldAscii(value);
    if (!target) return current;
    return current.filter(
      (filter) =>
        foldAscii(filter.field) !== target &&
        foldAscii(String(filter.value)) !== target,
    );
  }
  const object = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
  const field = typeof object?.field === "string" ? foldAscii(object.field) : null;
  const target = object?.value !== undefined && object?.value !== null
    ? foldAscii(String(object.value))
    : null;
  if (!field && !target) return current;
  return current.filter((filter) => {
    const sameField = field !== null && foldAscii(filter.field) === field;
    const sameValue = target !== null && foldAscii(String(filter.value)) === target;
    return field && target ? !(sameField && sameValue) : !(sameField || sameValue);
  });
}

function removeFilter(current: IntentFilter[], value: unknown): IntentFilter[] {
  const items = Array.isArray(value) ? value : [value];
  return items.reduce((next, item) => removeSingleFilter(next, item), current);
}

function applyDelta(intent: AgentState["intent"], delta: DeltaOp): void {
  if (delta.field === "metric") {
    if (delta.op === "remove") {
      intent.metric = null;
      intent.requestedMetrics = [];
    } else if (delta.op === "replace" && (typeof delta.value === "string" || delta.value === null)) {
      intent.metric = delta.value;
      intent.requestedMetrics = delta.value ? [delta.value] : [];
    } else if (delta.op === "add") {
      const incoming = strings(delta.value);
      intent.requestedMetrics = unique([...intent.requestedMetrics, ...incoming], 10);
      if (intent.metric === null && incoming.length === 1) {
        intent.metric = incoming[0]!;
      }
    }
    return;
  }
  if (delta.field === "timeRange") {
    if (delta.op === "remove") intent.timeRange = null;
    else if (
      (delta.op === "replace" || delta.op === "add") &&
      (typeof delta.value === "string" || delta.value === null)
    ) {
      intent.timeRange = delta.value;
    }
    return;
  }
  if (delta.field === "dimensions") {
    const values = strings(delta.value);
    if (delta.op === "replace") intent.dimensions = unique(values, 10);
    else if (delta.op === "add") intent.dimensions = unique([...intent.dimensions, ...values], 10);
    else if (delta.op === "remove") {
      const removed = new Set(values.map(foldAscii));
      intent.dimensions = intent.dimensions.filter((item) => !removed.has(foldAscii(item)));
    }
    return;
  }
  if (delta.field === "filters") {
    if (delta.op === "remove") {
      intent.filters = removeFilter(intent.filters, delta.value);
      return;
    }
    const incoming = filters(delta.value);
    if (delta.op === "replace" && Array.isArray(delta.value)) {
      intent.filters = incoming.slice(0, 16);
    } else {
      for (const item of incoming) {
        const key = foldAscii(item.field);
        const at = intent.filters.findIndex((current) => foldAscii(current.field) === key &&
          (delta.op === "replace" || foldAscii(current.operator) === foldAscii(item.operator)));
        if (at < 0) intent.filters.push(item);
        else intent.filters[at] = item;
      }
      intent.filters = intent.filters.slice(0, 16);
    }
  }
}

function toPlainIntent(proposal: MultiTurnProposal): AgentState["intent"] {
  return {
    metric: proposal.metric,
    dimensions: [...proposal.dimensions],
    filters: proposal.filters.map((item) => ({ ...item })),
    timeRange: proposal.timeRange,
    requestedMetrics: [...proposal.requestedMetrics],
    schemaEntities: [...proposal.schemaEntities],
    queryMode: proposal.queryMode,
  };
}

function stripParenthesizedSuffix(value: string): string {
  return value.trim().replace(/\s*\([^)]*\)\s*$/, "").trim();
}

function normalizeDimensionCandidate(
  raw: string,
  catalog: SemanticClarificationCatalog,
  allowedTables: ReadonlySet<string>,
): string | null {
  const cleaned = stripParenthesizedSuffix(raw);
  if (!cleaned) return null;
  const noPublic = cleaned.replace(/^public\./i, "").trim();
  const bare = noPublic.replace(/^[a-z_][a-z0-9_]*\./i, "").trim();
  const lowerBare = bare.toLowerCase();
  if (TIME_GRAIN_DIMENSIONS.has(lowerBare)) {
    return lowerBare;
  }

  const canonical =
    (catalog.dimensions.has(lowerBare) ? lowerBare : undefined) ??
    catalog.dimensionAliases.get(foldAscii(noPublic)) ??
    catalog.dimensionAliases.get(foldAscii(bare));
  if (!canonical) return null;

  if (allowedTables.size > 0) {
    const meta = catalog.dimensions.get(canonical);
    if (!meta || !meta.tables.some((t) => allowedTables.has(t.toLowerCase()))) {
      return null;
    }
  }
  return canonical;
}

function isCatalogMetricCandidate(raw: string, catalog: SemanticClarificationCatalog): string | null {
  const cleaned = stripParenthesizedSuffix(raw).replace(/^metric:/i, "").trim();
  if (!cleaned) return null;
  if (catalog.metrics.has(cleaned)) return cleaned;
  const lower = cleaned.toLowerCase();
  if (catalog.metrics.has(lower)) return lower;
  return catalog.metricAliases.get(foldAscii(cleaned)) ?? null;
}

function normalizeMetricCandidate(raw: string, catalog: SemanticClarificationCatalog): string | null {
  const cleaned = stripParenthesizedSuffix(raw).replace(/^metric:/i, "").trim();
  if (!cleaned) return null;
  const knownMetric = isCatalogMetricCandidate(cleaned, catalog);
  if (knownMetric) return knownMetric;
  if (normalizeDimensionCandidate(raw, catalog, new Set()) !== null) return null;
  return cleaned;
}

function inferClarificationField(
  proposal: MultiTurnProposal,
  catalog: SemanticClarificationCatalog,
  allowedTables: ReadonlySet<string>,
): AmbiguousClarificationField {
  let dimMatches = 0;
  let metricMatches = 0;
  for (const candidate of proposal.clarificationCandidates) {
    if (isCatalogMetricCandidate(candidate, catalog) !== null) {
      metricMatches += 1;
    } else if (normalizeDimensionCandidate(candidate, catalog, allowedTables) !== null) {
      dimMatches += 1;
    }
  }

  if (proposal.clarificationField === "timeRange" || proposal.clarificationField === "filterValue") {
    return proposal.clarificationField;
  }
  if (proposal.clarificationField === "dimension") {
    return "dimension";
  }
  if (proposal.clarificationField === "metric") {
    return metricMatches === 0 && dimMatches >= 2 ? "dimension" : "metric";
  }
  return dimMatches > metricMatches && dimMatches > 0 ? "dimension" : "metric";
}

const CLARIFICATION_QUESTIONS: Record<AmbiguousClarificationField, string> = {
  metric: "Bạn muốn xem chỉ số nào?",
  dimension: "Bạn muốn phân tích theo chiều phân khúc nào?",
  timeRange: "Bạn muốn xem trong khoảng thời gian nào?",
  filterValue: "Bạn muốn lọc theo giá trị nào?",
};

export function resolveMultiTurnIntent(
  state: AgentState,
  proposal: MultiTurnProposal,
  opts?: { catalogTables?: readonly CatalogTable[]; catalog?: SemanticClarificationCatalog },
): MultiTurnResolution {
  const prior = state.analysisState;
  if (proposal.ambiguousReference) {
    const catalog = opts?.catalog ?? loadSemanticClarificationCatalog();
    const allowedTables = new Set(
      (opts?.catalogTables ?? state.catalogTables ?? []).map((t) => t.name.toLowerCase()),
    );
    const field = inferClarificationField(proposal, catalog, allowedTables);
    const options =
      field === "dimension"
        ? unique(
            proposal.clarificationCandidates
              .map((candidate) => normalizeDimensionCandidate(candidate, catalog, allowedTables))
              .filter((value): value is string => value !== null),
            4,
          )
        : field === "metric"
          ? unique(
              [
                ...proposal.clarificationCandidates,
                ...proposal.requestedMetrics,
                ...(prior?.requestedMetrics ?? []),
                ...(prior?.metric ? [prior.metric] : []),
              ]
                .map((candidate) => normalizeMetricCandidate(candidate, catalog))
                .filter((value): value is string => value !== null),
              4,
            )
          : unique(proposal.clarificationCandidates, 4);

    const pendingClarification = options.length >= 2 && state.clarificationAttempts < 2
      ? {
          field,
          question: CLARIFICATION_QUESTIONS[field],
          options,
          attempts: state.clarificationAttempts,
        }
      : null;

    let preservedIntent: AgentState["intent"] | undefined;
    if (prior && !proposal.topicChanged) {
      const preservedMetric = proposal.metric ?? prior.metric;
      const preservedRequested =
        proposal.requestedMetrics.length > 0
          ? unique(proposal.requestedMetrics, 10)
          : prior.requestedMetrics.length > 0
            ? [...prior.requestedMetrics]
            : preservedMetric
              ? [preservedMetric]
              : [];
      preservedIntent = {
        metric: field === "metric" ? null : preservedMetric,
        dimensions: [...prior.dimensions],
        filters: prior.filters.map((item) => ({ ...item })),
        timeRange: field === "timeRange" ? null : field === "metric" ? prior.timeRange : proposal.timeRange ?? prior.timeRange,
        requestedMetrics: field === "metric" ? [] : preservedRequested,
        schemaEntities: unique([...prior.schemaEntities, ...proposal.schemaEntities], 16),
        queryMode: proposal.queryMode,
      };
    } else if (field !== "metric") {
      preservedIntent = {
        ...toPlainIntent(proposal),
        ...(field === "timeRange" ? { timeRange: null } : {}),
      };
    }

    const fallbackAnswerText =
      field === "dimension"
        ? "Vui lòng nói rõ chiều phân tích (ví dụ: vùng miền, kênh bán hàng, ngành hàng) bạn muốn xem."
        : "Vui lòng nói rõ chỉ số hoặc phạm vi bạn muốn so sánh.";

    return {
      kind: "clarification",
      ...(preservedIntent ? { intent: preservedIntent } : {}),
      pendingClarification,
      answerText: pendingClarification?.question ?? fallbackAnswerText,
    };
  }
  const topicChanged = proposal.topicChanged && prior !== null;
  if (!prior || topicChanged || (!proposal.isFollowUp && proposal.deltaOps.length === 0)) {
    return { kind: "intent", intent: toPlainIntent(proposal), followUp: false, topicChanged };
  }
  const intent: AgentState["intent"] = {
    metric: prior.metric,
    dimensions: [...prior.dimensions],
    filters: prior.filters.map((item) => ({ ...item })),
    timeRange: prior.timeRange,
    requestedMetrics: [...prior.requestedMetrics],
    schemaEntities: unique([...prior.schemaEntities, ...proposal.schemaEntities], 16),
    queryMode: proposal.queryMode,
  };
  if (proposal.deltaOps.length > 0) {
    for (const delta of proposal.deltaOps) applyDelta(intent, delta);
  } else {
    if (proposal.metric !== null) {
      intent.metric = proposal.metric;
      intent.requestedMetrics =
        proposal.requestedMetrics.length > 0
          ? unique(proposal.requestedMetrics, 10)
          : [proposal.metric];
    } else if (proposal.requestedMetrics.length > 0) {
      intent.requestedMetrics = unique(proposal.requestedMetrics, 10);
    }
    if (proposal.timeRange !== null) {
      intent.timeRange = proposal.timeRange;
    }
    if (proposal.dimensions.length > 0) {
      intent.dimensions = unique([...intent.dimensions, ...proposal.dimensions], 10);
    }
    if (proposal.filters.length > 0) {
      applyDelta(intent, { op: "add", field: "filters", value: proposal.filters });
    }
  }
  return { kind: "intent", intent, followUp: true, topicChanged: false };
}

export function buildGroundedSearchQuery(question: string, intent: AgentState["intent"]): string {
  const parts = [question, intent.metric, ...intent.requestedMetrics, ...intent.dimensions,
    ...intent.schemaEntities, ...intent.filters.flatMap((filter) => [filter.field, String(filter.value ?? "")]),
    intent.timeRange].filter((item): item is string => typeof item === "string" && item.trim() !== "");
  return redactPII(unique(parts, 32).join(" ").slice(0, 1000)).redacted;
}

export function finalizeTurnMemory(state: AgentState, update: AgentUpdate): AgentUpdate {
  const status = update.status ?? state.status;
  const answerText = typeof update.answerText === "string" ? update.answerText : state.answerText;
  const summary: TurnSummary = {
    question: redactPII(state.question).redacted.slice(0, 500),
    summary: redactPII(answerText).redacted.slice(0, 1000),
    status,
    route: state.route,
  };
  const turnHistory = [...(state.turnHistory ?? []), summary].slice(-3);
  let analysisState: AnalysisState | null | undefined;
  if ((status === "ok" || status === "no_data") && state.route === TEXT_TO_SQL_ROUTE &&
      state.intent.queryMode === "standard_query" && state.sql?.trim()) {
    analysisState = AnalysisStateSchema.parse({
      metric: state.intent.metric,
      dimensions: state.intent.dimensions.slice(0, 10),
      filters: state.intent.filters.slice(0, 16),
      timeRange: state.intent.timeRange,
      requestedMetrics: state.intent.requestedMetrics.slice(0, 10),
      schemaEntities: state.intent.schemaEntities.slice(0, 16),
      citations: parseCitationHeader(state.sql).slice(0, 20),
      lastSqlHash: createHash("sha256").update(state.sql).digest("hex"),
    });
  } else if (state.analysisTopicChanged) {
    analysisState = null;
  }
  return { ...update, turnHistory, analysisTopicChanged: false,
    ...(analysisState !== undefined ? { analysisState } : {}) };
}

export async function compactTurnCheckpoint(
  graph: { updateState(config: LangGraphRunnableConfig, values: AgentUpdate, asNode?: string): Promise<unknown> },
  config: LangGraphRunnableConfig,
): Promise<void> {
  await graph.updateState(config, {
    resultPreview: [],
    columns: [],
    rowCount: null,
    semanticChunks: [],
    semanticQuery: null,
    semanticRetrieveStatus: "unloaded",
    semanticErrorCode: null,
    clarificationAttempts: 0,
    definitionCitations: undefined,
  }, "answer");
}
