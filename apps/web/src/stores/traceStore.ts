import { SQLAnswerStatusSchema } from "@shared/contracts";
import { z } from "zod";
import type { SessionTraceEntry } from "@/contexts/WorkspaceContext";

const TRACES_STORAGE_KEY = "se373:workspace:traces:v1";
export const MAX_SESSION_TRACES = 50;

const traceStepSchema = z.object({
  event: z.string(),
  label: z.string(),
  timestamp: z.string(),
});

const sessionTraceSchema = z.object({
  runId: z.string().min(1),
  threadId: z.string().optional(),
  question: z.string(),
  status: z.enum(["streaming", "waiting", "completed", "failed"]),
  outcome: SQLAnswerStatusSchema.optional(),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  tablesUsed: z.array(z.string()),
  toolsCalled: z.array(z.string()),
  steps: z.array(traceStepSchema),
  sql: z.string().optional(),
  errorCode: z.string().optional(),
});

function safeLocalStorage(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadStoredTraces(): SessionTraceEntry[] {
  const storage = safeLocalStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(TRACES_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: SessionTraceEntry[] = [];
    for (const item of parsed) {
      const result = sessionTraceSchema.safeParse(item);
      if (result.success) {
        valid.push(result.data);
      }
      if (valid.length >= MAX_SESSION_TRACES) break;
    }
    return valid;
  } catch {
    return [];
  }
}

export function saveStoredTraces(traces: SessionTraceEntry[]): void {
  const storage = safeLocalStorage();
  if (!storage) return;
  try {
    storage.setItem(TRACES_STORAGE_KEY, JSON.stringify(traces.slice(0, MAX_SESSION_TRACES)));
  } catch {
    return;
  }
}
