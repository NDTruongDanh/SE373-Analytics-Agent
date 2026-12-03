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
  loadPersistedSidePanelWidth,
  loadStoredThreads,
  removeStoredThread,
  renameStoredThread,
  savePersistedSidePanelWidth,
  saveStoredThreads,
  toThreadSummaries,
  upsertStoredThread,
  type StoredThreadRecord,
} from "@/stores/threadStore";

export type InspectorTab = "sql" | "data" | "chart" | "sources";

export interface PersonaOption {
  value: "sales_south" | "marketing" | "hr" | "data_admin";
  label: string;
  shortLabel: string;
  scopeNote: string;
}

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
  viz?: {
    title: string;
    report: InsightReport;
    openuiLang: string;
    resultPreview: Record<string, unknown>[];
    resultTruncated: boolean;
    narrativeDowngraded?: boolean;
  };
}

export interface SessionTraceEntry {
  runId: string;
  threadId?: string;
  persona: string;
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
  persona: string;
  title: string;
  updatedAt: string;
  messageCount: number;
  threadId?: string;
}

export interface WorkspaceContextValue {
  persona: string;
  setPersona: (next: string) => void;
  personas: readonly PersonaOption[];
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
  mobileNavOpen: boolean;
  setMobileNavOpen: (open: boolean) => void;
  commandMenuOpen: boolean;
  setCommandMenuOpen: (open: boolean) => void;
  sidePanelOpen: boolean;
  sidePanelWidth: number;
  setSidePanelWidth: (width: number) => void;
  inspectorTab: InspectorTab;
  setInspectorTab: (tab: InspectorTab) => void;
  inspectorPayload: InspectorPayload | null;
  openInspector: (payload: InspectorPayload, tab?: InspectorTab) => void;
  closeInspector: () => void;
  threads: SavedThreadSummary[];
  activeThreadKey: string;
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

export const PERSONA_OPTIONS: readonly PersonaOption[] = [
  {
    value: "sales_south",
    label: "Kinh doanh miền Nam",
    shortLabel: "Miền Nam",
    scopeNote: "Phạm vi dữ liệu: khu vực Miền Nam",
  },
  {
    value: "marketing",
    label: "Marketing",
    shortLabel: "Marketing",
    scopeNote: "Chiến dịch, kênh bán hàng và tỷ lệ chuyển đổi",
  },
  {
    value: "hr",
    label: "Nhân sự",
    shortLabel: "Nhân sự",
    scopeNote: "Báo cáo nhân sự đã ẩn thông tin cá nhân",
  },
  {
    value: "data_admin",
    label: "Quản trị dữ liệu",
    shortLabel: "Quản trị",
    scopeNote: "Toàn quyền truy vấn và đồng bộ semantic layer",
  },
];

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
  persona: string;
  onPersonaChange: (next: string) => void;
  onSelectThread?: (id: string, history: unknown[] | null) => void;
  onStartNewChat?: () => void;
  children: ReactNode;
}

export function WorkspaceProvider({
  persona,
  onPersonaChange,
  onSelectThread,
  onStartNewChat,
  children,
}: WorkspaceProviderProps) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [commandMenuOpen, setCommandMenuOpen] = useState(false);
  const [sidePanelOpen, setSidePanelOpen] = useState(false);
  const [sidePanelWidth, setSidePanelWidthState] = useState<number>(() =>
    loadPersistedSidePanelWidth(),
  );
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("sql");
  const [inspectorPayload, setInspectorPayload] = useState<InspectorPayload | null>(null);
  const [storedThreads, setStoredThreads] = useState<StoredThreadRecord[]>(() =>
    loadStoredThreads(),
  );
  const [activeThreadKey, setActiveThreadKey] = useState<string>(() => createThreadId());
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
    retry: false,
    refetchInterval: 30_000,
    queryFn: async () => {
      try {
        const response = await fetch("/healthz");
        if (!response.ok) return false;
        const body = (await response.json()) as { ok?: unknown };
        return body.ok === true;
      } catch {
        return false;
      }
    },
  });

  const apiHealthy: boolean | null = isTestEnv
    ? null
    : (healthQuery.data ?? (healthQuery.isError ? false : null));

  const setSidePanelWidth = useCallback((width: number) => {
    const clamped = clampSidePanelWidth(width);
    setSidePanelWidthState(clamped);
    savePersistedSidePanelWidth(clamped);
  }, []);

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => !prev);
  }, []);

  const openInspector = useCallback((payload: InspectorPayload, tab?: InspectorTab) => {
    setInspectorPayload(payload);
    if (tab) {
      setInspectorTab(tab);
    }
    setSidePanelOpen(true);
  }, []);

  const closeInspector = useCallback(() => {
    setSidePanelOpen(false);
  }, []);

  const setPersona = useCallback(
    (next: string) => {
      if (next === persona) return;
      onPersonaChange(next);
      setActiveThreadKey(createThreadId());
      setSidePanelOpen(false);
      setInspectorPayload(null);
    },
    [onPersonaChange, persona],
  );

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
      setSidePanelOpen(false);
      setInspectorPayload(null);
      setMobileNavOpen(false);
      onSelectThread?.(id, record ? record.history : null);
    },
    [onSelectThread, storedThreads],
  );

  const startNewChat = useCallback(() => {
    setActiveThreadKey(createThreadId());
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
      setStoredThreads((prev) => {
        const next = upsertStoredThread(prev, {
          id: activeThreadKey,
          persona,
          ...meta,
        });
        saveStoredThreads(next);
        return next;
      });
    },
    [activeThreadKey, persona],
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
    () => toThreadSummaries(storedThreads, persona),
    [storedThreads, persona],
  );

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      persona,
      setPersona,
      personas: PERSONA_OPTIONS,
      sidebarCollapsed,
      toggleSidebar,
      mobileNavOpen,
      setMobileNavOpen,
      commandMenuOpen,
      setCommandMenuOpen,
      sidePanelOpen,
      sidePanelWidth,
      setSidePanelWidth,
      inspectorTab,
      setInspectorTab,
      inspectorPayload,
      openInspector,
      closeInspector,
      threads,
      activeThreadKey,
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
      persona,
      setPersona,
      sidebarCollapsed,
      toggleSidebar,
      mobileNavOpen,
      commandMenuOpen,
      sidePanelOpen,
      sidePanelWidth,
      setSidePanelWidth,
      inspectorTab,
      inspectorPayload,
      openInspector,
      closeInspector,
      threads,
      activeThreadKey,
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
