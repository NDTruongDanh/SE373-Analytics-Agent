import type { ApprovalMode, InsightReport } from "@shared/contracts";
import { useQuery } from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  clampSidePanelWidth,
  createThreadId,
  loadPersistedActiveThreadId,
  loadPersistedSidePanelWidth,
  loadStoredThreads,
  removeStoredThread,
  renameStoredThread,
  savePersistedActiveThreadId,
  savePersistedSidePanelWidth,
  saveStoredThreads,
  toThreadSummaries,
  upsertStoredThread,
  type StoredThreadRecord,
} from "@/stores/threadStore";
import type { InspectorExecution } from "@/rcaPresentation";

export type InspectorTab = "sql" | "data" | "chart" | "sources" | "execution";

export interface InspectorPayload {
  turnId: string;
  title: string;
  sql?: string;
  sqlWithheld?: boolean;
  sqlProposalNote?: string;
  tablesUsed: string[];
  citations: Array<{ source: string; title?: string; snippet?: string }>;
  resultPreview?: Record<string, unknown>[];
  resultTruncated?: boolean;
  previewWithheld?: boolean;
  runId?: string;
  threadId?: string;
  toolsCalled?: string[];
  execution?: InspectorExecution;
  viz?: {
    title: string;
    report: InsightReport;
    openuiLang: string;
    resultPreview: Record<string, unknown>[];
    resultTruncated: boolean;
    narrativeDowngraded?: boolean;
    streaming?: boolean;
  };
}

export interface SessionTraceEntry {
  runId: string;
  threadId?: string;
  question: string;
  status: "streaming" | "waiting" | "completed" | "failed";
  startedAt: string;
  finishedAt?: string;
  tablesUsed: string[];
  toolsCalled: string[];
  steps: Array<{ event: string; label: string; timestamp: string }>;
  sql?: string;
  errorCode?: string;
}

export interface SavedThreadSummary {
  id: string;
  title: string;
  updatedAt: string;
  messageCount: number;
  threadId?: string;
}

export interface WorkspaceContextValue {
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
  mobileNavOpen: boolean;
  setMobileNavOpen: (open: boolean) => void;
  sidePanelOpen: boolean;
  sidePanelWidth: number;
  setSidePanelWidth: (width: number) => void;
  inspectorTab: InspectorTab;
  setInspectorTab: (tab: InspectorTab) => void;
  inspectorPayload: InspectorPayload | null;
  prepareInspector: (payload: InspectorPayload, tab?: InspectorTab) => void;
  openInspector: (payload: InspectorPayload, tab?: InspectorTab) => void;
  closeInspector: () => void;
  threads: SavedThreadSummary[];
  activeThreadKey: string;
  streamingThreadKey: string | null;
  setStreamingThreadKey: (key: string | null) => void;
  selectThread: (id: string) => void;
  startNewChat: () => void;
  deleteThread: (id: string) => void;
  renameThread: (id: string, title: string) => void;
  syncActiveThread: (meta: {
    title?: string;
    messageCount: number;
    threadId?: string;
    history?: unknown[];
  }) => void;
  loadThreadHistory: (id: string) => unknown[] | null;
  sessionTraces: SessionTraceEntry[];
  upsertSessionTrace: (entry: SessionTraceEntry) => void;
  approvalMode: ApprovalMode;
  setApprovalMode: (mode: ApprovalMode) => void;
  activePromptDraft: string;
  setActivePromptDraft: (draft: string) => void;
  apiHealthy: boolean | null;
}

const MAX_SESSION_TRACES = 50;
const APPROVAL_MODE_STORAGE_KEY = "se373.approvalMode";

function loadPersistedApprovalMode(): ApprovalMode {
  try {
    const raw = window.localStorage.getItem(APPROVAL_MODE_STORAGE_KEY);
    return raw === "yolo" ? "yolo" : "default";
  } catch {
    return "default";
  }
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export interface WorkspaceProviderProps {
  onSelectThread?: (id: string, history: unknown[] | null) => void;
  onStartNewChat?: () => void;
  children: ReactNode;
}

export function WorkspaceProvider({
  onSelectThread,
  onStartNewChat,
  children,
}: WorkspaceProviderProps) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [sidePanelOpen, setSidePanelOpen] = useState(false);
  const [sidePanelWidth, setSidePanelWidthState] = useState<number>(() =>
    loadPersistedSidePanelWidth(),
  );
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("sql");
  const [inspectorPayload, setInspectorPayload] = useState<InspectorPayload | null>(null);
  const [storedThreads, setStoredThreads] = useState<StoredThreadRecord[]>(() =>
    loadStoredThreads(),
  );
  const [activeThreadKey, setActiveThreadKey] = useState<string>(() => {
    const persisted = loadPersistedActiveThreadId();
    if (persisted && loadStoredThreads().some((item) => item.id === persisted)) {
      return persisted;
    }
    return createThreadId();
  });
  const [streamingThreadKey, setStreamingThreadKey] = useState<string | null>(null);
  const [sessionTraces, setSessionTraces] = useState<SessionTraceEntry[]>([]);
  const [approvalMode, setApprovalModeState] = useState<ApprovalMode>(() =>
    loadPersistedApprovalMode(),
  );
  const [activePromptDraft, setActivePromptDraft] = useState("");

  const setApprovalMode = useCallback((mode: ApprovalMode) => {
    setApprovalModeState(mode);
    try {
      window.localStorage.setItem(APPROVAL_MODE_STORAGE_KEY, mode);
    } catch {
      /* ignore storage failures */
    }
  }, []);

  // Skip automatic /healthz polling under Vitest so fetch mocks in unit tests stay deterministic.
  const isTestEnv = import.meta.env.MODE === "test";
  const healthQuery = useQuery({
    queryKey: ["workspace", "healthz"],
    enabled: !isTestEnv,
    refetchInterval: 30_000,
    refetchOnWindowFocus: "always",
    queryFn: async () => {
      const response = await fetch("/healthz", { cache: "no-store" });
      if (!response.ok) throw new Error(`API health check returned HTTP ${response.status}`);
      const body = (await response.json()) as { ok?: unknown } | null;
      if (body?.ok !== true) throw new Error("Invalid API health check response");
      return true;
    },
  });

  const apiHealthy: boolean | null = isTestEnv
    ? null
    : healthQuery.isError
      ? false
      : (healthQuery.data ?? null);

  const setSidePanelWidth = useCallback((width: number) => {
    const clamped = clampSidePanelWidth(width);
    setSidePanelWidthState(clamped);
    savePersistedSidePanelWidth(clamped);
  }, []);

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => !prev);
  }, []);

  const prepareInspector = useCallback((payload: InspectorPayload, tab?: InspectorTab) => {
    setInspectorPayload(payload);
    setInspectorTab((current) => {
      const next = tab ?? current;
      return next === "execution" && !payload.execution ? "sources" : next;
    });
  }, []);

  const openInspector = useCallback((payload: InspectorPayload, tab?: InspectorTab) => {
    prepareInspector(payload, tab);
    setSidePanelOpen(true);
  }, [prepareInspector]);

  const closeInspector = useCallback(() => {
    setSidePanelOpen(false);
  }, []);

  const loadThreadHistory = useCallback(
    (id: string): unknown[] | null => {
      const record = storedThreads.find((item) => item.id === id);
      return record ? record.history : null;
    },
    [storedThreads],
  );

  const selectThread = useCallback(
    (id: string) => {
      const record = storedThreads.find((item) => item.id === id);
      setActiveThreadKey(id);
      savePersistedActiveThreadId(id);
      setSidePanelOpen(false);
      if (id !== activeThreadKey) setInspectorPayload(null);
      setMobileNavOpen(false);
      onSelectThread?.(id, record ? record.history : null);
    },
    [activeThreadKey, onSelectThread, storedThreads],
  );

  const startNewChat = useCallback(() => {
    setActiveThreadKey(createThreadId());
    savePersistedActiveThreadId(null);
    setSidePanelOpen(false);
    setInspectorPayload(null);
    setMobileNavOpen(false);
    onStartNewChat?.();
  }, [onStartNewChat]);

  const deleteThread = useCallback(
    (id: string) => {
      setStoredThreads((prev) => {
        const next = removeStoredThread(prev, id);
        saveStoredThreads(next);
        return next;
      });
      if (id === activeThreadKey) {
        setActiveThreadKey(createThreadId());
        savePersistedActiveThreadId(null);
        setSidePanelOpen(false);
        setInspectorPayload(null);
        onStartNewChat?.();
      }
    },
    [activeThreadKey, onStartNewChat],
  );

  const renameThread = useCallback((id: string, title: string) => {
    setStoredThreads((prev) => {
      const next = renameStoredThread(prev, id, title);
      saveStoredThreads(next);
      return next;
    });
  }, []);

  const syncActiveThread = useCallback(
    (meta: { title?: string; messageCount: number; threadId?: string; history?: unknown[] }) => {
      if (meta.messageCount <= 0) return;
      savePersistedActiveThreadId(activeThreadKey);
      setStoredThreads((prev) => {
        const next = upsertStoredThread(prev, {
          id: activeThreadKey,
          ...meta,
        });
        saveStoredThreads(next);
        return next;
      });
    },
    [activeThreadKey],
  );

  const upsertSessionTrace = useCallback((entry: SessionTraceEntry) => {
    setSessionTraces((prev) => {
      const idx = prev.findIndex((item) => item.runId === entry.runId);
      if (idx === -1) {
        return [entry, ...prev].slice(0, MAX_SESSION_TRACES);
      }
      const copy = [...prev];
      copy[idx] = entry;
      return copy;
    });
  }, []);

  const threads = useMemo(
    () => toThreadSummaries(storedThreads),
    [storedThreads],
  );

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      sidebarCollapsed,
      toggleSidebar,
      mobileNavOpen,
      setMobileNavOpen,
      sidePanelOpen,
      sidePanelWidth,
      setSidePanelWidth,
      inspectorTab,
      setInspectorTab,
      inspectorPayload,
      prepareInspector,
      openInspector,
      closeInspector,
      threads,
      activeThreadKey,
      streamingThreadKey,
      setStreamingThreadKey,
      selectThread,
      startNewChat,
      deleteThread,
      renameThread,
      syncActiveThread,
      loadThreadHistory,
      sessionTraces,
      upsertSessionTrace,
      approvalMode,
      setApprovalMode,
      activePromptDraft,
      setActivePromptDraft,
      apiHealthy,
    }),
    [
      sidebarCollapsed,
      toggleSidebar,
      mobileNavOpen,
      sidePanelOpen,
      sidePanelWidth,
      setSidePanelWidth,
      inspectorTab,
      inspectorPayload,
      prepareInspector,
      openInspector,
      closeInspector,
      threads,
      activeThreadKey,
      streamingThreadKey,
      setStreamingThreadKey,
      selectThread,
      startNewChat,
      deleteThread,
      renameThread,
      syncActiveThread,
      loadThreadHistory,
      sessionTraces,
      upsertSessionTrace,
      approvalMode,
      setApprovalMode,
      activePromptDraft,
      apiHealthy,
    ],
  );

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useOptionalWorkspace(): WorkspaceContextValue | null {
  return useContext(WorkspaceContext);
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) {
    throw new Error("useWorkspace must be used within a WorkspaceProvider.");
  }
  return ctx;
}
