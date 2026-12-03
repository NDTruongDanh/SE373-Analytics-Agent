import type { SavedThreadSummary } from "@/contexts/WorkspaceContext";

const THREADS_STORAGE_KEY = "se373:workspace:threads:v1";
const PANEL_WIDTH_STORAGE_KEY = "se373:workspace:side-panel-width:v1";
const MAX_THREADS = 40;
const MAX_MESSAGES_PER_THREAD = 50;

export const SIDE_PANEL_MIN_WIDTH = 288;
export const CHAT_MIN_WIDTH = 320;
export const SIDE_PANEL_DEFAULT_WIDTH = 520;

export interface StoredThreadRecord extends SavedThreadSummary {
  history: unknown[];
}

function safeLocalStorage(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function createThreadId(): string {
  const random = Math.random().toString(36).slice(2, 8);
  return `thread-${Date.now()}-${random}`;
}

export function clampSidePanelWidth(desiredWidth: number, viewportWidth?: number): number {
  const vw =
    viewportWidth ??
    (typeof window !== "undefined" && window.innerWidth > 0 ? window.innerWidth : 1280);
  const maxWidth = Math.max(SIDE_PANEL_MIN_WIDTH, vw - CHAT_MIN_WIDTH);
  return Math.round(Math.min(Math.max(desiredWidth, SIDE_PANEL_MIN_WIDTH), maxWidth));
}

export function loadPersistedSidePanelWidth(): number {
  const storage = safeLocalStorage();
  if (!storage) return SIDE_PANEL_DEFAULT_WIDTH;
  try {
    const raw = storage.getItem(PANEL_WIDTH_STORAGE_KEY);
    if (!raw) return SIDE_PANEL_DEFAULT_WIDTH;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < SIDE_PANEL_MIN_WIDTH) {
      return SIDE_PANEL_DEFAULT_WIDTH;
    }
    return clampSidePanelWidth(parsed);
  } catch {
    return SIDE_PANEL_DEFAULT_WIDTH;
  }
}

export function savePersistedSidePanelWidth(width: number): void {
  const storage = safeLocalStorage();
  if (!storage) return;
  try {
    storage.setItem(PANEL_WIDTH_STORAGE_KEY, String(Math.round(width)));
  } catch {
    return;
  }
}

function isValidRecord(value: unknown): value is StoredThreadRecord {
  if (!value || typeof value !== "object") return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.id === "string" &&
    typeof rec.persona === "string" &&
    typeof rec.title === "string" &&
    typeof rec.updatedAt === "string" &&
    typeof rec.messageCount === "number" &&
    Array.isArray(rec.history)
  );
}

export function loadStoredThreads(): StoredThreadRecord[] {
  const storage = safeLocalStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(THREADS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidRecord).slice(0, MAX_THREADS);
  } catch {
    return [];
  }
}

export function saveStoredThreads(records: StoredThreadRecord[]): void {
  const storage = safeLocalStorage();
  if (!storage) return;
  try {
    const bounded = records.slice(0, MAX_THREADS).map((rec) => ({
      ...rec,
      history: rec.history.slice(-MAX_MESSAGES_PER_THREAD),
    }));
    storage.setItem(THREADS_STORAGE_KEY, JSON.stringify(bounded));
  } catch {
    return;
  }
}

export function toThreadSummaries(
  records: StoredThreadRecord[],
  persona: string,
): SavedThreadSummary[] {
  return records
    .filter((rec) => rec.persona === persona && rec.messageCount > 0)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map(({ id, persona: recPersona, title, updatedAt, messageCount, threadId }) => ({
      id,
      persona: recPersona,
      title,
      updatedAt,
      messageCount,
      ...(threadId ? { threadId } : {}),
    }));
}

export function upsertStoredThread(
  records: StoredThreadRecord[],
  update: {
    id: string;
    persona: string;
    title?: string;
    messageCount: number;
    threadId?: string;
    history?: unknown[];
  },
): StoredThreadRecord[] {
  const existing = records.find((item) => item.id === update.id);
  const nextTitle =
    update.title?.trim() ||
    existing?.title ||
    "Cuộc hội thoại mới";
  const nextRecord: StoredThreadRecord = {
    id: update.id,
    persona: update.persona,
    title: nextTitle.slice(0, 96),
    updatedAt: new Date().toISOString(),
    messageCount: update.messageCount,
    ...(update.threadId ?? existing?.threadId
      ? { threadId: update.threadId ?? existing?.threadId }
      : {}),
    history: (update.history ?? existing?.history ?? []).slice(-MAX_MESSAGES_PER_THREAD),
  };
  const rest = records.filter((item) => item.id !== update.id);
  return [nextRecord, ...rest].slice(0, MAX_THREADS);
}

export function removeStoredThread(records: StoredThreadRecord[], id: string): StoredThreadRecord[] {
  return records.filter((item) => item.id !== id);
}

export function renameStoredThread(
  records: StoredThreadRecord[],
  id: string,
  title: string,
): StoredThreadRecord[] {
  const trimmed = title.trim();
  if (!trimmed) return records;
  return records.map((item) =>
    item.id === id ? { ...item, title: trimmed.slice(0, 96) } : item,
  );
}
