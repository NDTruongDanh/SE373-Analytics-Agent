import {
  Command,
  interrupt,
  isGraphInterrupt,
  type LangGraphRunnableConfig,
} from "@langchain/langgraph";
import type { ApprovalMode } from "@shared/contracts";
import {
  BUDGET_LIMITS,
  NO_MATCHING_TABLE_OPTION,
  THREAD_ID_MAX_LENGTH,
} from "./constants.js";
import type { BudgetState } from "./queryExecutor/budgets.js";
import type {
  ClarificationField,
  PendingClarification,
} from "./state.js";

export { isGraphInterrupt };
export { NO_MATCHING_TABLE_OPTION, THREAD_ID_MAX_LENGTH } from "./constants.js";

/** Fail closed on empty parts or over-length ids so threads are never silently truncated. */
export function makeThreadId(userId: string, sessionId: string): string {
  if (!userId || !sessionId) {
    throw new Error("makeThreadId requires non-empty userId and sessionId");
  }
  const threadId = `chat:${userId}:${sessionId}`;
  if (threadId.length >= THREAD_ID_MAX_LENGTH) {
    throw new Error(
      `thread id exceeds ${THREAD_ID_MAX_LENGTH} chars (${threadId.length})`,
    );
  }
  return threadId;
}

export function isSameThread(a: string, b: string): boolean {
  return a === b;
}

export interface ClarificationRequest {
  field: ClarificationField;
  question: string;
  options: string[];
  attempts: number;
  table?: string;
}

export interface ClarificationPayload {
  status: "needs_clarification";
  reason: string;
  table?: string;
  sql: null;
  pendingClarification: PendingClarification;
}

export function requestClarification(
  req: ClarificationRequest,
): ClarificationPayload {
  if (!req.question) {
    throw new Error("requestClarification requires a question");
  }
  if (req.options.length < 2 || req.options.length > 4) {
    throw new Error("requestClarification requires two to four options");
  }
  if (!Number.isInteger(req.attempts) || req.attempts < 0 || req.attempts > 2) {
    throw new Error("requestClarification attempts must be an integer from 0 to 2");
  }
  return {
    status: "needs_clarification",
    reason: req.question,
    ...(req.table ? { table: req.table } : {}),
    sql: null,
    pendingClarification: {
      field: req.field,
      question: req.question,
      options: [...req.options],
      attempts: req.attempts,
    },
  };
}

function withPauseMeta<T extends object>(
  payload: T,
  budget?: Pick<BudgetState, "deadlineMs">,
): T & { pausedAtMs: number; budgetRemainingMs?: number } {
  const pausedAtMs = Date.now();
  return {
    ...payload,
    pausedAtMs,
    ...(budget && budget.deadlineMs > 0
      ? { budgetRemainingMs: Math.max(0, budget.deadlineMs - pausedAtMs) }
      : {}),
  };
}

export function pauseForClarification(
  request: PendingClarification,
  options?: { budget?: Pick<BudgetState, "deadlineMs"> },
): unknown {
  return interrupt(
    withPauseMeta(
      { action: "clarify_then_query", pendingClarification: request },
      options?.budget,
    ),
  );
}

export function isClarificationOption(
  request: PendingClarification,
  value: unknown,
): value is string {
  return typeof value === "string" && request.options.includes(value);
}

export type TableClarificationVerdict =
  | { kind: "abort_rephrase" }
  | { kind: "table"; table: string }
  | { kind: "invalid" };

const ABORT_REPHRASE_ALIASES = new Set([
  "khong co bang phu hop",
  "khong co bang nao",
  "dat lai cau hoi",
  "none of the above",
  "no matching table",
  "reset",
  "cancel",
]);

function normalizeChoiceText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .trim();
}

export function isAbortClarificationChoice(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed === NO_MATCHING_TABLE_OPTION) return true;
  return ABORT_REPHRASE_ALIASES.has(normalizeChoiceText(trimmed));
}

export function classifyTableClarificationValue(
  request: PendingClarification,
  value: unknown,
  allowedTableNames: readonly string[],
): TableClarificationVerdict {
  if (typeof value !== "string") return { kind: "invalid" };
  const trimmed = value.trim();
  if (!trimmed) return { kind: "invalid" };
  if (isAbortClarificationChoice(trimmed)) {
    return { kind: "abort_rephrase" };
  }
  const catalogMatch = allowedTableNames.find(
    (name) => name.toLowerCase() === trimmed.toLowerCase(),
  );
  if (catalogMatch) {
    return { kind: "table", table: catalogMatch };
  }
  if (request.options.includes(trimmed)) {
    return { kind: "table", table: trimmed };
  }
  return { kind: "invalid" };
}

export interface ReviewPayload {
  action: string;
  sql?: string;
  reason?: string;
  plan?: unknown;
  currentPlan?: unknown;
  planId?: string;
}

export function getApprovalMode(config?: LangGraphRunnableConfig): ApprovalMode {
  const raw = (config?.configurable as Record<string, unknown> | undefined)?.["approvalMode"];
  return raw === "yolo" ? "yolo" : "default";
}

export type ApprovalDecision = "approve" | "reject" | "timeout";

const APPROVE_DECISION_TOKENS = new Set([
  "approve",
  "approved",
  "yes",
  "y",
  "ok",
  "confirm",
  "accept",
  "proceed",
  "dong y",
  "tiep tuc",
  "chay",
  "co",
]);

export function classifyApprovalDecision(value: unknown): ApprovalDecision {
  if (typeof value === "object" && value !== null) {
    const record = value as { action?: unknown; reason?: unknown; approved?: unknown };
    if (record.action === "timeout" || record.reason === "HITL_APPROVAL_TIMEOUT") {
      return "timeout";
    }
    if (record.approved === true) return "approve";
    if (typeof record.action === "string") {
      return APPROVE_DECISION_TOKENS.has(normalizeChoiceText(record.action))
        ? "approve"
        : "reject";
    }
    return "reject";
  }
  if (value === true) return "approve";
  if (typeof value === "string") {
    return APPROVE_DECISION_TOKENS.has(normalizeChoiceText(value)) ? "approve" : "reject";
  }
  return "reject";
}

export function pauseForApproval(
  review: ReviewPayload,
  options?: { approvalMode?: ApprovalMode; budget?: Pick<BudgetState, "deadlineMs"> },
): unknown {
  if (options?.approvalMode === "yolo") {
    return {
      action: "approve",
      autoApproved: true,
      mode: "yolo",
      ...(review.plan !== undefined
        ? { plan: review.plan, currentPlan: review.currentPlan ?? review.plan }
        : {}),
    };
  }
  return interrupt(withPauseMeta(review, options?.budget));
}

export function isResumingConfig(config?: LangGraphRunnableConfig): boolean {
  const conf = (config?.configurable ?? {}) as Record<string, unknown>;
  const scratch = conf["__pregel_scratchpad"] as
    | { nullResume?: unknown; resume?: unknown[] }
    | undefined;
  return (
    Boolean(conf["__pregel_resuming"]) ||
    scratch?.nullResume !== undefined ||
    (scratch?.resume?.length ?? 0) > 0
  );
}

interface CheckpointTupleLike {
  checkpoint?: { ts?: string };
  pendingWrites?: unknown[];
  parentConfig?: unknown;
}

interface CheckpointerLike {
  getTuple?: (cfg: unknown) => Promise<CheckpointTupleLike | undefined>;
}

function extractInterruptPayloads(pendingWrites: unknown[] | undefined): Record<string, unknown>[] {
  if (!Array.isArray(pendingWrites)) return [];
  const payloads: Record<string, unknown>[] = [];
  for (const write of pendingWrites) {
    if (!Array.isArray(write) || write[1] !== "__interrupt__") continue;
    const raw = write[2];
    const items = Array.isArray(raw) ? raw : [raw];
    for (const item of items) {
      if (typeof item !== "object" || item === null) continue;
      const val =
        "value" in item && typeof (item as { value?: unknown }).value === "object"
          ? (item as { value: unknown }).value
          : item;
      if (typeof val === "object" && val !== null) {
        payloads.push(val as Record<string, unknown>);
      }
    }
  }
  return payloads;
}

export async function resolveResumedDeadlineMs(
  currentDeadlineMs: number,
  config?: LangGraphRunnableConfig,
  nowMs: number = Date.now(),
  defaultWindowMs: number = BUDGET_LIMITS.runDeadlineMs,
): Promise<number> {
  if (!isResumingConfig(config)) {
    return currentDeadlineMs > 0 ? currentDeadlineMs : nowMs + defaultWindowMs;
  }

  const conf = (config?.configurable ?? {}) as Record<string, unknown>;
  const checkpointer = conf["__pregel_checkpointer"] as CheckpointerLike | undefined;
  const threadId = conf["thread_id"];

  if (typeof checkpointer?.getTuple === "function" && typeof threadId === "string" && threadId.length > 0) {
    try {
      let tuple = await checkpointer.getTuple({ configurable: { thread_id: threadId } });
      let payloads = extractInterruptPayloads(tuple?.pendingWrites);
      if (payloads.length === 0 && tuple?.parentConfig) {
        const parentTuple = await checkpointer.getTuple(tuple.parentConfig);
        const parentPayloads = extractInterruptPayloads(parentTuple?.pendingWrites);
        if (parentPayloads.length > 0) {
          tuple = parentTuple;
          payloads = parentPayloads;
        }
      }

      for (let i = payloads.length - 1; i >= 0; i -= 1) {
        const remaining = payloads[i]?.["budgetRemainingMs"];
        if (typeof remaining === "number" && Number.isFinite(remaining) && remaining >= 0) {
          return nowMs + Math.round(remaining);
        }
      }

      if (currentDeadlineMs <= 0) {
        return nowMs + defaultWindowMs;
      }

      for (let i = payloads.length - 1; i >= 0; i -= 1) {
        const pausedAtMs = payloads[i]?.["pausedAtMs"];
        if (typeof pausedAtMs === "number" && Number.isFinite(pausedAtMs) && pausedAtMs > 0) {
          return currentDeadlineMs + Math.max(0, nowMs - pausedAtMs);
        }
      }

      const checkpointTs = tuple?.checkpoint?.ts;
      if (typeof checkpointTs === "string") {
        const checkpointTsMs = Date.parse(checkpointTs);
        if (Number.isFinite(checkpointTsMs)) {
          return currentDeadlineMs + Math.max(0, nowMs - checkpointTsMs);
        }
      }
    } catch {
      // Fall back to existing deadline or default window if the checkpointer tuple is unreadable.
    }
  }

  return currentDeadlineMs > 0 ? currentDeadlineMs : nowMs + defaultWindowMs;
}

/** Resume on the same thread_id via Command; fresh inputs re-run generation and can double-execute side effects. */
export function resumeDecision(value: unknown): Command {
  return new Command({ resume: value });
}
