import {
  AnalysisPlanSchema,
  InsightReportSchema,
  PlanStepSchema,
  RAG_CHUNK_ID_RE,
  RootCauseAnswerSchema,
  SQLAnswerSchema,
  SQLAnswerStatusSchema,
  SseAnswerDeltaDataSchema,
  SseThoughtSummaryDataSchema,
  TimePeriodSchema,
  readRcaRelativeChange,
  type AnalysisPlan,
  type InsightReport,
  type PlanStep,
  type RootCauseAnswer,
  type SQLAnswer,
  type SseEventName,
  type SseProgressEvent,
  type TimePeriod,
} from "@shared/contracts";

export const SSE_STAGE_LABELS: Record<SseEventName, string> = {
  intent_parsed: "Mình đã nhận câu hỏi và đang bắt đầu phân tích.",
  schema_retrieved: "Mình đã tìm được thông tin về nguồn dữ liệu.",
  sql_generated: "Model đã đề xuất truy vấn SQL; truy vấn này chưa được kiểm tra.",
  sql_repaired: "Mình đã điều chỉnh truy vấn.",
  query_running: "Mình đang kiểm tra và truy vấn dữ liệu.",
  viz: "Mình đang chuẩn bị biểu đồ.",
  thought_summary: "Mình đang tổng hợp suy luận.",
  answer_delta: "Mình đang trình bày câu trả lời.",
  completed: "Đã hoàn tất câu trả lời.",
  failed: "Mình chưa thể hoàn tất yêu cầu.",
  interrupt_waiting: "Mình cần bạn làm rõ trước khi tiếp tục.",
};

export interface ThoughtSection {
  sectionId: string;
  title: string;
  index: number;
  phase: "streaming" | "done";
  node?: string;
}

export interface DescribedSseEvent {
  label: string;
  tables: string[];
  statementType?: string;
  attempt?: number;
  sql?: string;
  withheld?: boolean;
}

export function describeSseEvent(event: SseProgressEvent): DescribedSseEvent {
  const data = record(event.data);
  const label =
    event.event === "intent_parsed" && data?.phase === "resuming"
      ? "Mình đang tiếp tục xử lý câu trả lời của bạn."
      : event.event === "interrupt_waiting" && data?.action === "review_analysis_plan"
        ? "Mình đã lập kế hoạch phân tích và đang chờ bạn kiểm duyệt."
        : event.event === "interrupt_waiting" && data?.action === "confirm_large_query"
          ? "Truy vấn dữ liệu lớn — đang chờ bạn xác nhận trước khi thực thi."
          : event.event === "interrupt_waiting" &&
              typeof data?.action === "string" &&
              data.action !== "clarify_then_query" &&
              !data.pendingClarification
            ? "Mình cần bạn phê duyệt thao tác trước khi thực thi."
          : event.event === "sql_generated" && data?.phase === "display"
          ? data.withheld === true
            ? "Truy vấn đã chạy; SQL chưa thể hiển thị an toàn trong bản demo."
            : "Truy vấn đã chạy. Bạn có thể xem SQL đề xuất bên dưới."
          : SSE_STAGE_LABELS[event.event];

  const tables = Array.isArray(data?.tables)
    ? data.tables.filter((value): value is string => typeof value === "string")
    : Array.isArray(data?.tablesUsed)
      ? data.tablesUsed.filter((value): value is string => typeof value === "string")
      : [];

  const statementType =
    typeof data?.statementType === "string" && data.statementType.trim().length > 0
      ? data.statementType
      : undefined;
  const attempt =
    typeof data?.attempt === "number" && Number.isFinite(data.attempt)
      ? data.attempt
      : undefined;
  const sql =
    typeof data?.sql === "string" && data.sql.trim().length > 0 ? data.sql : undefined;
  const withheld = data?.withheld === true ? true : undefined;

  return {
    label,
    tables,
    ...(statementType ? { statementType } : {}),
    ...(attempt !== undefined ? { attempt } : {}),
    ...(sql ? { sql } : {}),
    ...(withheld ? { withheld } : {}),
  };
}

export type Phase = "idle" | "streaming" | "waiting" | "completed" | "failed";
export type VizPhase = "idle" | "creating" | "cancelling";
export interface Clarification { question: string; options: string[]; field?: string }

export interface PlanReviewState {
  action: "review_analysis_plan";
  plan: AnalysisPlan;
  asOf?: string;
  checkpointId?: string;
  reason?: string;
}

export interface OperationApprovalState {
  action: string;
  reason?: string;
  sql?: string;
  checkpointId?: string;
}

export interface ChatRootCauseState {
  answer: RootCauseAnswer | null;
  plan: AnalysisPlan | null;
  steps: PlanStep[];
  status: SQLAnswer["status"];
  falsePremise: boolean;
  message?: string;
  metricName?: string;
  baselineVal?: number;
  currentVal?: number;
  absDelta?: number;
  pctDelta?: number;
  relativeChangePct?: number | null;
  baselinePeriod?: TimePeriod;
  currentPeriod?: TimePeriod;
  sql?: string | null;
}

export interface ChatVizState {
  title: string;
  report: InsightReport;
  openuiLang: string;
  truncated: boolean;
  narrativeDowngraded?: boolean;
  resultPreview?: Record<string, unknown>[];
}

export interface ChatAnswerArtifacts {
  citations: string[];
  tablesUsed: string[];
  resultPreview: Record<string, unknown>[];
  resultTruncated: boolean;
  previewWithheld: boolean;
}

export function extractCitations(value: unknown): string[] {
  const data = record(value);
  if (!data) return [];
  const parsedAnswer = SQLAnswerSchema.safeParse(data.answer ?? data);
  const rawList = parsedAnswer.success
    ? parsedAnswer.data.citations
    : Array.isArray(data.citations)
      ? data.citations
      : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of rawList) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!RAG_CHUNK_ID_RE.test(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= 10) break;
  }
  return out;
}

export function extractAnswerArtifacts(value: unknown): ChatAnswerArtifacts | null {
  const data = record(value);
  if (!data || (data.status !== "ok" && data.status !== "no_data")) return null;
  const rawPreview = data.resultPreview;
  const previewWithheld = data.previewWithheld === true;
  if ((rawPreview === undefined && !previewWithheld) || (rawPreview !== undefined && previewWithheld)) return null;
  if (rawPreview !== undefined && (!Array.isArray(rawPreview) || rawPreview.length > 50 ||
    rawPreview.some((row) => record(row) === null))) return null;
  const names = (raw: unknown, pattern: RegExp): string[] | null =>
    Array.isArray(raw) && raw.length <= 10 && raw.every((value) => typeof value === "string" && pattern.test(value))
      ? raw as string[] : null;
  const citations = names(data.citations, /^[a-z_][a-z0-9_.:-]{0,127}$/i);
  const tablesUsed = names(data.tablesUsed, /^[a-z_][a-z0-9_]{0,62}$/i);
  if (!citations || !tablesUsed || typeof data.resultTruncated !== "boolean") return null;
  return {
    citations,
    tablesUsed,
    resultPreview: (rawPreview ?? []) as Record<string, unknown>[],
    resultTruncated: data.resultTruncated,
    previewWithheld,
  };
}

export interface ChatState {
  phase: Phase;
  vizPhase: VizPhase;
  runId: string | null;
  threadId: string | null;
  checkpointId: string | null;
  events: SseProgressEvent[];
  thoughtSections: ThoughtSection[];
  streamingAnswer: string;
  clarification: Clarification | null;
  planReview: PlanReviewState | null;
  operationApproval: OperationApprovalState | null;
  rootCause: ChatRootCauseState | null;
  answer: string | null;
  answerDetail: SQLAnswer | null;
  viz: ChatVizState | null;
  error: string | null;
  errorRetryable: boolean;
  errorCode: string | null;
  conflictError: string | null;
}

export const initialChat: ChatState = {
  phase: "idle",
  vizPhase: "idle",
  runId: null,
  threadId: null,
  checkpointId: null,
  events: [],
  thoughtSections: [],
  streamingAnswer: "",
  clarification: null,
  planReview: null,
  operationApproval: null,
  rootCause: null,
  answer: null,
  answerDetail: null,
  viz: null,
  error: null,
  errorRetryable: false,
  errorCode: null,
  conflictError: null,
};

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

export function extractVizPayload(
  value: unknown,
  fallbackTitle = "Kết quả phân tích",
): ChatVizState | null {
  const data = record(value);
  if (!data) return null;
  const vizSpec = record(data.vizSpec);
  const rawReport =
    data.report ??
    vizSpec?.report ??
    (data.kind === "insight_report" ? data.data : undefined) ??
    data.insightReport ??
    data;
  const parsed = InsightReportSchema.safeParse(rawReport);
  if (!parsed.success) return null;

  const rawLang =
    data.openuiLang ?? data.lang ?? vizSpec?.openuiLang ?? vizSpec?.lang;
  const openuiLang = typeof rawLang === "string" ? rawLang : "";

  const titleCandidates = [
    data.title,
    vizSpec?.title,
    data.question,
    data.summary,
    fallbackTitle,
  ];
  const title =
    titleCandidates.find(
      (candidate): candidate is string =>
        typeof candidate === "string" && candidate.trim().length > 0,
    )?.trim() ?? fallbackTitle;

  const answerRecord = record(data.answer);
  const truncated = Boolean(
    data.truncated ??
      data.resultTruncated ??
      vizSpec?.truncated ??
      vizSpec?.resultTruncated ??
      answerRecord?.resultTruncated ??
      false,
  );

  const rawDowngraded =
    data.narrativeDowngraded ?? vizSpec?.narrativeDowngraded;
  const narrativeDowngraded =
    typeof rawDowngraded === "boolean" ? rawDowngraded : undefined;

  const rawPreview = Array.isArray(data.resultPreview)
    ? data.resultPreview
    : Array.isArray(answerRecord?.resultPreview)
      ? answerRecord.resultPreview
      : Array.isArray(vizSpec?.resultPreview)
        ? vizSpec.resultPreview
        : undefined;
  const resultPreview = rawPreview
    ?.filter((row): row is Record<string, unknown> => record(row) !== null)
    .slice(0, 50);

  return {
    title,
    report: parsed.data,
    openuiLang,
    truncated,
    ...(narrativeDowngraded !== undefined ? { narrativeDowngraded } : {}),
    ...(resultPreview ? { resultPreview } : {}),
  };
}

export function clarificationFrom(value: unknown): Clarification | null {
  const payload = record(value);
  const pending = payload?.pendingClarification;
  const structured = record(pending);
  const options = Array.isArray(pending) ? pending : structured?.options;
  if (!Array.isArray(options) || options.length < 2 || options.length > 4 ||
    !options.every((option): option is string => typeof option === "string" && option.trim().length > 0)) return null;
  const question = structured?.question ?? payload?.reason;
  const field =
    typeof structured?.field === "string" && structured.field.trim().length > 0
      ? structured.field.trim()
      : undefined;
  return {
    question: typeof question === "string" && question.trim() ? question : "Vui lòng chọn một phương án để tiếp tục.",
    options,
    ...(field ? { field } : {}),
  };
}

export function planReviewFrom(value: unknown): PlanReviewState | null {
  const payload = record(value);
  if (!payload) return null;
  if (typeof payload.action === "string" && payload.action !== "review_analysis_plan") {
    return null;
  }
  const rawPlan =
    payload.currentPlan ??
    payload.plan ??
    payload.analysisPlan ??
    (payload.kind === "analysis_plan" ? payload.data : undefined);
  if (payload.action !== "review_analysis_plan" && rawPlan === undefined) {
    return null;
  }
  const parsed = AnalysisPlanSchema.safeParse(rawPlan);
  if (!parsed.success) return null;

  const rawPlanRecord = record(rawPlan);
  const asOf =
    typeof payload.asOf === "string" && payload.asOf.trim().length > 0
      ? payload.asOf
      : typeof rawPlanRecord?.asOf === "string" && rawPlanRecord.asOf.trim().length > 0
        ? rawPlanRecord.asOf
        : undefined;
  const checkpointId =
    typeof payload.checkpointId === "string" && payload.checkpointId.trim().length > 0
      ? payload.checkpointId
      : typeof rawPlanRecord?.checkpointId === "string" && rawPlanRecord.checkpointId.trim().length > 0
        ? rawPlanRecord.checkpointId
        : undefined;
  const reason =
    typeof payload.reason === "string" && payload.reason.trim().length > 0
      ? payload.reason
      : undefined;

  return {
    action: "review_analysis_plan",
    plan: parsed.data,
    ...(asOf ? { asOf } : {}),
    ...(checkpointId ? { checkpointId } : {}),
    ...(reason ? { reason } : {}),
  };
}

export function operationApprovalFrom(value: unknown): OperationApprovalState | null {
  const payload = record(value);
  if (!payload) return null;
  const action =
    typeof payload.action === "string" && payload.action.trim().length > 0
      ? payload.action.trim()
      : null;
  if (!action || action === "review_analysis_plan" || action === "clarify_then_query") {
    return null;
  }
  const reason =
    typeof payload.reason === "string" && payload.reason.trim().length > 0
      ? payload.reason.trim()
      : undefined;
  const sql =
    typeof payload.sql === "string" && payload.sql.trim().length > 0
      ? payload.sql.trim()
      : undefined;
  const checkpointId =
    typeof payload.checkpointId === "string" && payload.checkpointId.trim().length > 0
      ? payload.checkpointId.trim()
      : undefined;
  return {
    action,
    ...(reason ? { reason } : {}),
    ...(sql ? { sql } : {}),
    ...(checkpointId ? { checkpointId } : {}),
  };
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function parseTimePeriod(value: unknown): TimePeriod | undefined {
  const parsed = TimePeriodSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export function extractRootCausePayload(
  value: unknown,
  fallbackPlan?: AnalysisPlan | null,
): ChatRootCauseState | null {
  const data = record(value);
  if (!data) return null;

  const answerRecord = record(data.answer);
  const rawPlan =
    data.analysisPlan ??
    data.plan ??
    data.currentPlan ??
    (data.kind === "analysis_plan" ? data.data : undefined) ??
    answerRecord?.analysisPlan ??
    answerRecord?.plan;
  const parsedPlan = AnalysisPlanSchema.safeParse(rawPlan);
  const plan = parsedPlan.success ? parsedPlan.data : (fallbackPlan ?? null);

  const rawRca =
    data.rootCauseAnswer ??
    data.rootCause ??
    (data.kind === "root_cause" ? data.data : undefined) ??
    (answerRecord?.kind === "root_cause" ? answerRecord.data : undefined) ??
    answerRecord?.rootCauseAnswer ??
    data;
  const parsedRca = RootCauseAnswerSchema.safeParse(rawRca);
  const rca = parsedRca.success ? parsedRca.data : null;

  const rcaRecord = record(rawRca);
  const rawSteps = Array.isArray(data.steps)
    ? data.steps
    : Array.isArray(rcaRecord?.steps)
      ? (rcaRecord.steps as unknown[])
      : Array.isArray(answerRecord?.steps)
        ? (answerRecord.steps as unknown[])
        : undefined;
  const steps = rawSteps
    ? rawSteps
        .map((item) => PlanStepSchema.safeParse(item))
        .filter((item): item is { success: true; data: PlanStep } => item.success)
        .map((item) => item.data)
    : (plan?.steps ?? []);

  const parsedStatus = SQLAnswerStatusSchema.safeParse(
    data.status ?? answerRecord?.status,
  );
  const preliminaryFalsePremise =
    (parsedStatus.success && parsedStatus.data === "false_premise") ||
    data.falsePremise === true ||
    (plan !== null && plan.isValidBaseline === false);

  const status: SQLAnswer["status"] = parsedStatus.success
    ? parsedStatus.data
    : preliminaryFalsePremise
      ? "false_premise"
      : "ok";

  const falsePremise = status === "false_premise" || preliminaryFalsePremise;

  if (!rca && !falsePremise) {
    return null;
  }

  const messageCandidates = [
    data.answerText,
    answerRecord?.answerText,
    data.summary,
    data.message,
    rca?.finalReportMarkdown,
  ];
  const message = messageCandidates.find(
    (candidate): candidate is string =>
      typeof candidate === "string" && candidate.trim().length > 0,
  );

  const metricNameCandidates = [
    rca?.metricName,
    typeof data.metricName === "string" ? data.metricName : undefined,
    typeof answerRecord?.metricName === "string" ? answerRecord.metricName : undefined,
    plan?.metricName,
  ];
  const metricName = metricNameCandidates.find(
    (candidate): candidate is string =>
      typeof candidate === "string" && candidate.trim().length > 0,
  );

  const baselineVal =
    rca?.baselineVal ?? finiteNumber(data.baselineVal) ?? plan?.baselineVal;
  const currentVal =
    rca?.currentVal ?? finiteNumber(data.currentVal) ?? plan?.currentVal;
  const absDelta =
    rca?.absDelta ?? finiteNumber(data.absDelta) ?? plan?.absDelta;
  const pctDelta =
    rca?.pctDelta ?? finiteNumber(data.pctDelta) ?? plan?.pctDelta;
  const relativeChangePct = baselineVal === 0 ? null
    : rca ? readRcaRelativeChange(rca)
    : data.relativeChangePct === null ? null
    : finiteNumber(data.relativeChangePct) ?? (plan ? readRcaRelativeChange(plan) : pctDelta);

  const baselinePeriod =
    rca?.baselinePeriod ??
    parseTimePeriod(data.baselinePeriod) ??
    plan?.baselinePeriod;
  const currentPeriod =
    rca?.currentPeriod ??
    parseTimePeriod(data.currentPeriod) ??
    plan?.currentPeriod;

  const sql =
    typeof data.sql === "string"
      ? data.sql
      : typeof answerRecord?.sql === "string"
        ? answerRecord.sql
        : rca?.primaryCauses.find((cause) => typeof cause.sql === "string" && cause.sql.length > 0)?.sql ?? null;

  return {
    answer: rca,
    plan,
    steps,
    status,
    falsePremise,
    ...(message !== undefined ? { message } : {}),
    ...(metricName !== undefined ? { metricName } : {}),
    ...(baselineVal !== undefined ? { baselineVal } : {}),
    ...(currentVal !== undefined ? { currentVal } : {}),
    ...(absDelta !== undefined ? { absDelta } : {}),
    ...(pctDelta !== undefined ? { pctDelta } : {}),
    ...(relativeChangePct !== undefined ? { relativeChangePct } : {}),
    ...(baselinePeriod !== undefined ? { baselinePeriod } : {}),
    ...(currentPeriod !== undefined ? { currentPeriod } : {}),
    ...(sql !== null ? { sql } : {}),
  };
}

export type ChatAction =
  | { type: "start" }
  | { type: "resume" }
  | { type: "viz_cancelling" }
  | { type: "conflict"; message: string }
  | { type: "invalid-plan"; message: string }
  | { type: "event"; event: SseProgressEvent }
  | { type: "error"; message: string; retryable?: boolean; code?: string | null }
  | { type: "restore"; state: ChatState }
  | { type: "reset" };

const MAX_THOUGHT_SECTIONS = 24;

export function finishThoughtSections(sections: ThoughtSection[]): ThoughtSection[] {
  let changed = false;
  const next = sections.map((section) => {
    if (section.phase === "streaming") {
      changed = true;
      return { ...section, phase: "done" as const };
    }
    return section;
  });
  return changed ? next : sections;
}

export function upsertThoughtSection(
  sections: ThoughtSection[],
  incoming: ThoughtSection,
): ThoughtSection[] {
  const existingIndex = sections.findIndex((item) => item.sectionId === incoming.sectionId);
  if (existingIndex >= 0) {
    const next = [...sections];
    next[existingIndex] = { ...next[existingIndex]!, ...incoming };
    return next;
  }
  const base = incoming.phase === "streaming" ? finishThoughtSections(sections) : sections;
  return [...base, incoming].slice(-MAX_THOUGHT_SECTIONS);
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case "restore": return action.state;
    case "start": return { ...initialChat, phase: "streaming" };
    case "resume":
      return {
        ...state,
        phase: "streaming",
        vizPhase: "idle",
        thoughtSections: finishThoughtSections(state.thoughtSections),
        streamingAnswer: "",
        error: null,
        errorRetryable: false,
        errorCode: null,
        conflictError: null,
      };
    case "viz_cancelling":
      return {
        ...state,
        vizPhase: state.vizPhase === "creating" ? "cancelling" : state.vizPhase,
      };
    case "conflict":
      return {
        ...state,
        phase: state.planReview || state.clarification || state.operationApproval ? "waiting" : "failed",
        vizPhase: "idle",
        conflictError: action.message,
        error: action.message,
        errorRetryable: false,
        errorCode: "CONFLICT",
      };
    case "invalid-plan":
      return {
        ...state,
        phase: "waiting",
        error: action.message,
        errorRetryable: false,
        errorCode: "INVALID_PARAMS",
      };
    case "reset": return initialChat;
    case "error":
      return {
        ...state,
        phase: "failed",
        vizPhase: "idle",
        thoughtSections: finishThoughtSections(state.thoughtSections),
        error: action.message,
        errorRetryable: action.retryable ?? false,
        errorCode: action.code ?? null,
      };
    case "event": {
      const event = action.event;
      if ((state.runId && state.runId !== event.runId) || (state.threadId && state.threadId !== event.threadId)) {
        return {
          ...state,
          phase: "failed",
          thoughtSections: finishThoughtSections(state.thoughtSections),
          error: "Mã phiên phản hồi không khớp.",
        };
      }
      const baseNext = { ...state, runId: event.runId, threadId: event.threadId };
      if (event.event === "thought_summary") {
        const parsed = SseThoughtSummaryDataSchema.safeParse(event.data);
        if (!parsed.success) return baseNext;
        return {
          ...baseNext,
          thoughtSections: upsertThoughtSection(state.thoughtSections, {
            ...parsed.data,
            ...(event.node ? { node: event.node } : {}),
          }),
        };
      }
      if (event.event === "answer_delta") {
        const parsed = SseAnswerDeltaDataSchema.safeParse(event.data);
        if (!parsed.success) return baseNext;
        return {
          ...baseNext,
          thoughtSections: finishThoughtSections(state.thoughtSections),
          streamingAnswer: parsed.data.reset
            ? parsed.data.delta
            : state.streamingAnswer + parsed.data.delta,
        };
      }
      const next = { ...baseNext, events: [...state.events, event] };
      const data = record(event.data);
      if (event.event === "interrupt_waiting") {
        const closedThoughts = finishThoughtSections(state.thoughtSections);
        const rawCheckpointId =
          typeof (event as { checkpointId?: unknown }).checkpointId === "string" &&
          (event as { checkpointId: string }).checkpointId.trim().length > 0
            ? (event as { checkpointId: string }).checkpointId
            : typeof data?.checkpointId === "string" && data.checkpointId.trim().length > 0
              ? data.checkpointId
              : null;
        const planReviewBase = planReviewFrom(event.data);
        const planReview = planReviewBase
          ? {
              ...planReviewBase,
              ...(rawCheckpointId && !planReviewBase.checkpointId
                ? { checkpointId: rawCheckpointId }
                : {}),
            }
          : null;
        if (planReview) {
          return {
            ...next,
            thoughtSections: closedThoughts,
            checkpointId: planReview.checkpointId ?? rawCheckpointId,
            phase: "waiting",
            vizPhase: "idle",
            planReview,
            clarification: null,
            operationApproval: null,
            error: null,
            conflictError: null,
          };
        }
        if (data?.action === "review_analysis_plan") {
          return {
            ...next,
            thoughtSections: closedThoughts,
            phase: "failed",
            vizPhase: "idle",
            error: "Không nhận được kế hoạch phân tích hợp lệ.",
          };
        }
        const clarification = clarificationFrom(event.data);
        if (clarification) {
          return {
            ...next,
            thoughtSections: closedThoughts,
            checkpointId: rawCheckpointId,
            phase: "waiting",
            vizPhase: "idle",
            clarification,
            planReview: null,
            operationApproval: null,
            error: null,
            conflictError: null,
          };
        }
        const operationApprovalBase = operationApprovalFrom(event.data);
        if (operationApprovalBase) {
          const operationApproval = {
            ...operationApprovalBase,
            ...(rawCheckpointId && !operationApprovalBase.checkpointId
              ? { checkpointId: rawCheckpointId }
              : {}),
          };
          return {
            ...next,
            thoughtSections: closedThoughts,
            checkpointId: operationApproval.checkpointId ?? rawCheckpointId,
            phase: "waiting",
            vizPhase: "idle",
            operationApproval,
            clarification: null,
            planReview: null,
            error: null,
            conflictError: null,
          };
        }
        return {
          ...next,
          thoughtSections: closedThoughts,
          phase: "failed",
          vizPhase: "idle",
          error: "Không nhận được lựa chọn làm rõ hợp lệ.",
        };
      }
      if (event.event === "failed") {
        return {
          ...next,
          thoughtSections: finishThoughtSections(state.thoughtSections),
          phase: "failed",
          vizPhase: "idle",
          error: typeof data?.message === "string" ? data.message : "Yêu cầu thất bại.",
          errorRetryable: data?.retryable === true,
          errorCode: typeof data?.code === "string" ? data.code : null,
        };
      }
      if (event.event === "viz") {
        if (data?.phase === "starting") {
          return {
            ...next,
            thoughtSections: finishThoughtSections(state.thoughtSections),
            vizPhase: "creating",
          };
        }
        const viz = extractVizPayload(event.data, state.viz?.title);
        return viz ? { ...next, viz, vizPhase: "idle" } : { ...next, vizPhase: "idle" };
      }
      if (event.event === "completed") {
        const answer = SQLAnswerSchema.safeParse(data?.answer ?? event.data);
        const rootCause = extractRootCausePayload(event.data, state.planReview?.plan);
        const extractedViz = extractVizPayload(event.data, state.viz?.title);
        let incomingViz = extractedViz ?? state.viz;
        if (
          incomingViz &&
          extractedViz &&
          !extractedViz.openuiLang &&
          state.viz?.openuiLang
        ) {
          incomingViz = { ...incomingViz, openuiLang: state.viz.openuiLang };
        }
        if (
          incomingViz &&
          !incomingViz.resultPreview &&
          state.viz?.resultPreview
        ) {
          incomingViz = { ...incomingViz, resultPreview: state.viz.resultPreview };
        }
        if (
          incomingViz &&
          answer.success &&
          (!incomingViz.resultPreview || incomingViz.resultPreview.length === 0) &&
          answer.data.resultPreview.length > 0
        ) {
          incomingViz = { ...incomingViz, resultPreview: answer.data.resultPreview };
        }
        return {
          ...next,
          phase: "completed",
          vizPhase: "idle",
          thoughtSections: finishThoughtSections(state.thoughtSections),
          streamingAnswer: "",
          checkpointId: null,
          clarification: null,
          planReview: null,
          operationApproval: null,
          conflictError: null,
          error: null,
          errorRetryable: false,
          errorCode: null,
          rootCause,
          answer: answer.success
            ? answer.data.answerText
            : typeof data?.answerText === "string"
              ? data.answerText
              : typeof data?.summary === "string"
                ? data.summary
                : rootCause?.answer?.finalReportMarkdown ??
                  rootCause?.message ??
                  "Không có nội dung trả lời.",
          answerDetail: answer.success ? answer.data : null,
          viz: incomingViz,
        };
      }
      return next;
    }
  }
}
