import type { SavedThreadSummary } from "@/contexts/WorkspaceContext";

const THREADS_STORAGE_KEY = "se373:workspace:threads:v1";
const ACTIVE_THREAD_STORAGE_KEY = "se373:workspace:active-thread:v1";
const PANEL_WIDTH_STORAGE_KEY = "se373:workspace:side-panel-width:v2";
const MAX_THREADS = 40;
const MAX_MESSAGES_PER_THREAD = 50;

export const SIDE_PANEL_MIN_WIDTH = 288;
export const CHAT_MIN_WIDTH = 320;
export const SIDE_PANEL_DEFAULT_WIDTH = 640;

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

export function loadPersistedActiveThreadId(): string | null {
  const storage = safeLocalStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(ACTIVE_THREAD_STORAGE_KEY);
    return raw && raw.trim().length > 0 ? raw : null;
  } catch {
    return null;
  }
}

export function savePersistedActiveThreadId(id: string | null): void {
  const storage = safeLocalStorage();
  if (!storage) return;
  try {
    if (id && id.trim().length > 0) {
      storage.setItem(ACTIVE_THREAD_STORAGE_KEY, id);
    } else {
      storage.removeItem(ACTIVE_THREAD_STORAGE_KEY);
    }
  } catch {
    return;
  }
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
    typeof rec.title === "string" &&
    typeof rec.updatedAt === "string" &&
    typeof rec.messageCount === "number" &&
    Array.isArray(rec.history)
  );
}

function lastMessageTime(history: unknown[]): string | undefined {
  for (let index = history.length - 1; index >= 0; index--) {
    const message = history[index];
    if (
      !message ||
      typeof message !== "object" ||
      !("createdAt" in message) ||
      typeof message.createdAt !== "string"
    ) continue;

    const timestamp = Date.parse(message.createdAt);
    if (Number.isFinite(timestamp)) return new Date(timestamp).toISOString();
  }
  return undefined;
}

function newestFirst(a: SavedThreadSummary, b: SavedThreadSummary): number {
  return b.updatedAt.localeCompare(a.updatedAt);
}

export function loadStoredThreads(): StoredThreadRecord[] {
  const storage = safeLocalStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(THREADS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidRecord)
      .map((record) => ({ ...record, updatedAt: lastMessageTime(record.history) ?? record.updatedAt }))
      .sort(newestFirst)
      .slice(0, MAX_THREADS);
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

export function toThreadSummaries(records: StoredThreadRecord[]): SavedThreadSummary[] {
  return records
    .filter((rec) => rec.messageCount > 0)
    .sort(newestFirst)
    .map(({ id, title, updatedAt, messageCount, threadId }) => ({
      id,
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
  const history = (update.history ?? existing?.history ?? []).slice(-MAX_MESSAGES_PER_THREAD);
  const nextRecord: StoredThreadRecord = {
    id: update.id,
    title: nextTitle.slice(0, 96),
    updatedAt: lastMessageTime(history) ?? existing?.updatedAt ?? new Date().toISOString(),
    messageCount: update.messageCount,
    ...(update.threadId ?? existing?.threadId
      ? { threadId: update.threadId ?? existing?.threadId }
      : {}),
    history,
  };
  const next = existing
    ? records.map((item) => item === existing ? nextRecord : item)
    : [nextRecord, ...records];
  return next.sort(newestFirst).slice(0, MAX_THREADS);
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
