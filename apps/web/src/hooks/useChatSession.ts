import {
  SQLAnswerSchema,
  SQLAnswerStatusSchema,
  SseThoughtSummaryDataSchema,
  type EvidencePointer,
  type SQLAnswer,
  type SseProgressEvent,
} from "@shared/contracts";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import {
  chatReducer,
  describeSseEvent,
  extractAnswerArtifacts,
  extractCitations,
  extractRootCausePayload,
  extractVizPayload,
  finishThoughtSections,
  initialChat,
  upsertThoughtSection,
  type ChatAction,
  type ChatRootCauseState,
  type ChatState,
  type ChatVizState,
  type ThoughtSection,
} from "@/chat";
import type { PlanResumeSubmission } from "@/components/PlanReviewPanel";
import type { OpeningMessageMotion } from "@/components/chat/MessageThread";
import {
  useOptionalWorkspace,
  type SessionTraceEntry,
} from "@/contexts/WorkspaceContext";
import { postStream, StreamHttpError } from "@/stream";

export interface ChatMessageItem {
  id?: string;
  role: "user" | "assistant";
  text: string;
  createdAt?: string;
  viz?: ChatVizState | null;
  rootCause?: ChatRootCauseState | null;
  resultPreview?: Record<string, unknown>[];
  events?: SseProgressEvent[];
  thoughtSections?: ThoughtSection[];
  answerDetail?: SQLAnswer | null;
  citations?: string[];
  runId?: string | null;
  threadId?: string | null;
}

export interface ChatSession {
  state: ChatState;
  history: ChatMessageItem[];
  question: string;
  setQuestion: React.Dispatch<React.SetStateAction<string>>;
  activeEvidence: EvidencePointer | null;
  setActiveEvidence: React.Dispatch<React.SetStateAction<EvidencePointer | null>>;
  openingMessageMotion: OpeningMessageMotion | null;
  finishOpeningMessageMotion: () => void;
  activeThreadId: string | null;
  submitQuestion: (rawText: string, origin?: DOMRectReadOnly | null) => void;
  handleStop: () => void;
  handleCancelViz: () => Promise<void>;
  choose: (value: string) => void;
  resumePlan: (submission: PlanResumeSubmission) => void;
  resumeApproval: (decision: "approve" | "reject") => void;
  handleRetryLast: () => void;
  handleSelectThread: (id: string, restored: unknown[] | null) => void;
  handleStartNewChat: (newThreadKey?: string) => void;
}

interface ThreadRuntime {
  state: ChatState;
  history: ChatMessageItem[];
  restoredThreadId: string | null;
  lastQuestion: string | null;
  controller: AbortController | null;
  generation: number;
}

function makeMessageId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function isSavedChatMessage(value: unknown): value is ChatMessageItem {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return (
    (candidate.role === "user" || candidate.role === "assistant") &&
    typeof candidate.text === "string"
  );
}

function readInitialRestoredThread(
  workspace: ReturnType<typeof useOptionalWorkspace>,
): { messages: ChatMessageItem[]; threadId: string | null } {
  if (!workspace?.activeThreadKey) return { messages: [], threadId: null };
  const saved = workspace.loadThreadHistory(workspace.activeThreadKey);
  if (!Array.isArray(saved)) return { messages: [], threadId: null };
  const validMessages = saved.filter(isSavedChatMessage);
  if (validMessages.length === 0) return { messages: [], threadId: null };
  const activeSummary = workspace.threads.find((t) => t.id === workspace.activeThreadKey);
  const lastSavedThreadId = [...validMessages]
    .reverse()
    .find((item) => typeof item.threadId === "string" && item.threadId.length > 0)?.threadId;
  return {
    messages: validMessages,
    threadId: activeSummary?.threadId ?? lastSavedThreadId ?? null,
  };
}

export function useChatSession(): ChatSession {
  const workspace = useOptionalWorkspace();
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;

  const initialRestored = useRef(readInitialRestoredThread(workspace));
  const activeKeyRef = useRef<string>(workspace?.activeThreadKey ?? "default");
  const runtimesRef = useRef<Map<string, ThreadRuntime>>(
    new Map([
      [
        activeKeyRef.current,
        {
          state: initialChat,
          history: initialRestored.current.messages,
          restoredThreadId: initialRestored.current.threadId,
          lastQuestion: null,
          controller: null,
          generation: 0,
        },
      ],
    ]),
  );

  const [state, dispatch] = useReducer(chatReducer, initialChat);
  const [history, setHistory] = useState<ChatMessageItem[]>(initialRestored.current.messages);
  const [question, setQuestion] = useState("");
  const [activeEvidence, setActiveEvidence] = useState<EvidencePointer | null>(null);
  const [openingMessageMotion, setOpeningMessageMotion] = useState<OpeningMessageMotion | null>(null);

  const approvalMode = workspace?.approvalMode ?? "default";

  const getOrCreateRuntime = useCallback((key: string): ThreadRuntime => {
    const existing = runtimesRef.current.get(key);
    if (existing) return existing;
    const created: ThreadRuntime = {
      state: initialChat,
      history: [],
      restoredThreadId: null,
      lastQuestion: null,
      controller: null,
      generation: 0,
    };
    runtimesRef.current.set(key, created);
    return created;
  }, []);

  const syncRuntimeToStore = useCallback((key: string, runtime: ThreadRuntime) => {
    const syncThreadById = workspaceRef.current?.syncThreadById;
    if (!syncThreadById || runtime.history.length === 0) return;
    const firstUser = runtime.history.find((item) => item.role === "user");
    const lastThreadId =
      runtime.state.threadId ??
      runtime.restoredThreadId ??
      [...runtime.history].reverse().find((item) => item.threadId)?.threadId ??
      undefined;
    syncThreadById(key, {
      ...(firstUser ? { title: firstUser.text.slice(0, 72) } : {}),
      messageCount: runtime.history.length,
      ...(lastThreadId ? { threadId: lastThreadId } : {}),
      history: runtime.history,
    });
  }, []);

  useEffect(() => {
    const runtimes = runtimesRef.current;
    return () => {
      for (const runtime of runtimes.values()) {
        runtime.controller?.abort();
      }
    };
  }, []);

  const handleSelectThread = useCallback(
    (id: string, restored: unknown[] | null) => {
      activeKeyRef.current = id;
      setQuestion("");
      setActiveEvidence(null);
      setOpeningMessageMotion(null);

      const existing = runtimesRef.current.get(id);
      if (existing) {
        dispatch({ type: "restore", state: existing.state });
        setHistory(existing.history);
        return;
      }

      const validMessages = Array.isArray(restored) ? restored.filter(isSavedChatMessage) : [];
      const activeSummary = workspaceRef.current?.threads.find((t) => t.id === id);
      const lastSavedThreadId = [...validMessages]
        .reverse()
        .find((item) => typeof item.threadId === "string" && item.threadId.length > 0)?.threadId;
      const runtime: ThreadRuntime = {
        state: initialChat,
        history: validMessages,
        restoredThreadId: activeSummary?.threadId ?? lastSavedThreadId ?? null,
        lastQuestion: null,
        controller: null,
        generation: 0,
      };
      runtimesRef.current.set(id, runtime);
      dispatch({ type: "reset" });
      setHistory(validMessages);
    },
    [],
  );

  const handleStartNewChat = useCallback((newThreadKey?: string) => {
    const nextKey = newThreadKey ?? workspaceRef.current?.activeThreadKey ?? makeMessageId("thread");
    activeKeyRef.current = nextKey;
    setQuestion("");
    setActiveEvidence(null);
    setOpeningMessageMotion(null);

    const runtime: ThreadRuntime = {
      state: initialChat,
      history: [],
      restoredThreadId: null,
      lastQuestion: null,
      controller: null,
      generation: 0,
    };
    runtimesRef.current.set(nextKey, runtime);
    dispatch({ type: "reset" });
    setHistory([]);
  }, []);

  const finishOpeningMessageMotion = useCallback(() => setOpeningMessageMotion(null), []);

  const run = useCallback(
    async (
      targetKey: string,
      path: string,
      body: Record<string, unknown>,
      identity?: { runId: string; threadId: string },
    ) => {
      const runtime = getOrCreateRuntime(targetKey);
      const generation = ++runtime.generation;
      const current = new AbortController();
      runtime.controller = current;
      workspaceRef.current?.setThreadStreaming(targetKey, true);

      const applyAction = (action: ChatAction) => {
        runtime.state = chatReducer(runtime.state, action);
        if (activeKeyRef.current === targetKey) {
          dispatch(action);
        }
      };

      const appendMessage = (message: ChatMessageItem) => {
        runtime.history = [...runtime.history, message];
        syncRuntimeToStore(targetKey, runtime);
        if (activeKeyRef.current === targetKey) {
          setHistory(runtime.history);
        }
      };

      const currentState = runtime.state;
      const currentHistory = runtime.history;
      let runId = identity?.runId;
      let threadId = identity?.threadId;
      let terminal = false;
      let latestViz: ChatVizState | null = null;
      const capturedEvents: SseProgressEvent[] = identity ? [...currentState.events] : [];
      let capturedThoughts: ThoughtSection[] = identity
        ? finishThoughtSections(currentState.thoughtSections)
        : [];
      const startedAt = new Date().toISOString();
      const traceSteps: SessionTraceEntry["steps"] = identity
        ? currentState.events.map((prior) => ({
            event: prior.event,
            label: describeSseEvent(prior).label,
            timestamp: startedAt,
          }))
        : [];
      const traceTables = new Set<string>();
      if (identity) {
        for (const prior of currentState.events) {
          for (const table of describeSseEvent(prior).tables) traceTables.add(table);
        }
      }
      const traceTools = new Set<string>();
      let traceSql: string | undefined;

      const lastUserQuestion = [...currentHistory].reverse().find((item) => item.role === "user")?.text;
      const questionTitle =
        (typeof body.question === "string" && body.question) ||
        runtime.lastQuestion ||
        lastUserQuestion ||
        currentState.viz?.title ||
        "Kết quả phân tích";

      let traceOutcome: SessionTraceEntry["outcome"];

      const pushTrace = (status: SessionTraceEntry["status"], errorCode?: string) => {
        const currentWorkspace = workspaceRef.current;
        if (!currentWorkspace || !runId || generation !== runtime.generation) return;
        currentWorkspace.upsertSessionTrace({
          runId,
          ...(threadId ? { threadId } : {}),
          question: questionTitle,
          status,
          ...(traceOutcome ? { outcome: traceOutcome } : {}),
          startedAt,
          ...(status === "completed" || status === "failed"
            ? { finishedAt: new Date().toISOString() }
            : {}),
          tablesUsed: [...traceTables],
          toolsCalled: [...traceTools],
          steps: [...traceSteps],
          ...(traceSql ? { sql: traceSql } : {}),
          ...(errorCode ? { errorCode } : {}),
        });
      };

      try {
        await postStream(path, body, current.signal, (event: SseProgressEvent) => {
          if (generation !== runtime.generation) return;
          if (
            terminal ||
            (runId && runId !== event.runId) ||
            (threadId && threadId !== event.threadId)
          ) {
            throw new Error("Luồng phản hồi không hợp lệ hoặc không khớp phiên.");
          }
          runId = event.runId;
          threadId = event.threadId;
          runtime.restoredThreadId = event.threadId;
          if (event.event === "thought_summary") {
            const parsed = SseThoughtSummaryDataSchema.safeParse(event.data);
            if (parsed.success) {
              capturedThoughts = upsertThoughtSection(capturedThoughts, {
                ...parsed.data,
                ...(event.node ? { node: event.node } : {}),
              });
            }
            applyAction({ type: "event", event });
            return;
          }
          if (event.event === "answer_delta") {
            capturedThoughts = finishThoughtSections(capturedThoughts);
            applyAction({ type: "event", event });
            return;
          }
          capturedEvents.push(event);

          const described = describeSseEvent(event);
          for (const table of described.tables) traceTables.add(table);
          if (described.sql) traceSql = described.sql;
          traceSteps.push({
            event: event.event,
            label: described.label,
            timestamp: new Date().toISOString(),
          });

          terminal = ["completed", "failed", "interrupt_waiting"].includes(event.event);
          if (terminal) {
            current.abort();
            if (runtime.controller === current) runtime.controller = null;
          }
          if (event.event === "viz") {
            const parsedViz = extractVizPayload(event.data, questionTitle);
            if (parsedViz) latestViz = parsedViz;
          }

          applyAction({ type: "event", event });

          if (event.event === "completed") {
            const data =
              event.data && typeof event.data === "object"
                ? (event.data as Record<string, unknown>)
                : null;
            const detail = SQLAnswerSchema.safeParse(data?.answer ?? event.data);
            const completedRootCause = extractRootCausePayload(
              event.data,
              runtime.state.planReview?.plan,
            );
            const completedVizRaw = extractVizPayload(event.data, questionTitle);
            let completedViz = completedVizRaw ?? latestViz;
            if (
              completedViz &&
              completedVizRaw &&
              !completedVizRaw.openuiLang &&
              latestViz?.openuiLang
            ) {
              completedViz = { ...completedViz, openuiLang: latestViz.openuiLang };
            }
            if (completedViz && !completedViz.resultPreview && latestViz?.resultPreview) {
              completedViz = { ...completedViz, resultPreview: latestViz.resultPreview };
            }
            const artifacts = extractAnswerArtifacts(event.data);
            const completedCitations = extractCitations(event.data);
            const previewRows = detail.success
              ? detail.data.resultPreview
              : completedViz?.resultPreview ?? artifacts?.resultPreview;
            if (completedViz && previewRows && previewRows.length > 0 && !completedViz.resultPreview) {
              completedViz = { ...completedViz, resultPreview: previewRows };
            }
            if (detail.success) {
              for (const table of detail.data.tablesUsed) traceTables.add(table);
              if (detail.data.sql) traceSql = detail.data.sql;
            }
            if (artifacts) {
              for (const table of artifacts.tablesUsed) traceTables.add(table);
            }
            if (Array.isArray(data?.toolsCalled)) {
              for (const tool of data.toolsCalled) {
                if (typeof tool === "string") traceTools.add(tool);
              }
            }
            const answerText = detail.success
              ? detail.data.answerText
              : typeof data?.answerText === "string"
                ? data.answerText
                : typeof data?.summary === "string"
                  ? data.summary
                  : completedRootCause?.answer?.finalReportMarkdown ??
                    completedRootCause?.message ??
                    "Không có nội dung trả lời.";

            const rawOutcome = SQLAnswerStatusSchema.safeParse(
              detail.success ? detail.data.status : data?.["status"],
            );
            if (rawOutcome.success) traceOutcome = rawOutcome.data;
            pushTrace("completed");
            appendMessage({
              id: makeMessageId("assistant"),
              role: "assistant",
              text: answerText,
              createdAt: new Date().toISOString(),
              events: [...capturedEvents],
              ...(capturedThoughts.length > 0
                ? { thoughtSections: finishThoughtSections(capturedThoughts) }
                : {}),
              answerDetail: detail.success ? detail.data : null,
              ...(completedCitations.length > 0 ? { citations: completedCitations } : {}),
              runId: event.runId,
              threadId: event.threadId,
              ...(completedViz ? { viz: completedViz } : {}),
              ...(completedRootCause ? { rootCause: completedRootCause } : {}),
              ...(previewRows ? { resultPreview: previewRows } : {}),
            });
          } else if (event.event === "failed") {
            const data =
              event.data && typeof event.data === "object"
                ? (event.data as Record<string, unknown>)
                : null;
            pushTrace("failed", typeof data?.code === "string" ? data.code : undefined);
          } else if (event.event === "interrupt_waiting") {
            pushTrace("waiting");
          } else {
            pushTrace("streaming");
          }
        });
        if (!terminal && generation === runtime.generation) {
          throw new Error("Kết nối đã đóng trước khi yêu cầu hoàn tất.");
        }
      } catch (error) {
        if (runtime.controller === current) runtime.controller = null;
        if (generation === runtime.generation && !current.signal.aborted) {
          if (error instanceof StreamHttpError && error.status === 409) {
            applyAction({ type: "conflict", message: error.message });
            pushTrace("waiting", "CONFLICT");
          } else if (
            error instanceof StreamHttpError &&
            error.status === 400 &&
            error.code === "INVALID_PARAMS" &&
            identity &&
            runtime.state.planReview
          ) {
            applyAction({ type: "invalid-plan", message: error.message });
            pushTrace("waiting", "INVALID_PARAMS");
          } else if (error instanceof StreamHttpError) {
            applyAction({
              type: "error",
              message: error.message,
              retryable: error.retryable === true || error.status >= 500 || error.status === 429,
              code: error.code ?? `HTTP_${error.status}`,
            });
            pushTrace("failed", error.code ?? `HTTP_${error.status}`);
          } else {
            applyAction({
              type: "error",
              message: error instanceof Error ? error.message : "Không thể kết nối máy chủ.",
              retryable: true,
            });
            pushTrace("failed", "NETWORK_ERROR");
          }
        }
      } finally {
        if (runtime.controller === current) runtime.controller = null;
        workspaceRef.current?.setThreadStreaming(targetKey, false);
      }
    },
    [getOrCreateRuntime, syncRuntimeToStore],
  );

  const submitQuestion = useCallback(
    (rawText: string, origin?: DOMRectReadOnly | null) => {
      const text = rawText.trim();
      const targetKey = activeKeyRef.current;
      const runtime = getOrCreateRuntime(targetKey);
      const currentState = runtime.state;
      if (
        !text ||
        runtime.controller ||
        currentState.phase === "streaming" ||
        currentState.phase === "waiting"
      ) {
        return;
      }
      const threadId = currentState.threadId ?? runtime.restoredThreadId;
      const messageId = makeMessageId("user");
      if (
        runtime.history.length === 0 &&
        currentState.phase === "idle" &&
        origin &&
        !window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ) {
        setOpeningMessageMotion({ messageId, origin });
      }
      runtime.lastQuestion = text;
      setQuestion("");
      setActiveEvidence(null);
      runtime.history = [
        ...runtime.history,
        {
          id: messageId,
          role: "user",
          text,
          createdAt: new Date().toISOString(),
          ...(threadId ? { threadId } : {}),
        },
      ];
      syncRuntimeToStore(targetKey, runtime);
      setHistory(runtime.history);
      runtime.state = chatReducer(runtime.state, { type: "start" });
      dispatch({ type: "start" });
      void run(targetKey, "/api/ask", {
        question: text,
        approvalMode,
        ...(threadId ? { threadId } : {}),
      });
    },
    [approvalMode, getOrCreateRuntime, run, syncRuntimeToStore],
  );

  const handleCancelViz = useCallback(async () => {
    const targetKey = activeKeyRef.current;
    const runtime = getOrCreateRuntime(targetKey);
    const currentState = runtime.state;
    if (!currentState.runId || currentState.vizPhase !== "creating") return;
    runtime.state = chatReducer(runtime.state, { type: "viz_cancelling" });
    dispatch({ type: "viz_cancelling" });
    try {
      await fetch(`/api/runs/${encodeURIComponent(currentState.runId)}/cancel-viz`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
    } catch {
      // Stream close/abort handles recovery if the cancel request itself fails.
    }
  }, [getOrCreateRuntime]);

  const handleStop = useCallback(() => {
    const targetKey = activeKeyRef.current;
    const runtime = getOrCreateRuntime(targetKey);
    const currentState = runtime.state;
    if (currentState.vizPhase === "creating") {
      void handleCancelViz();
      return;
    }
    if (currentState.vizPhase === "cancelling") {
      return;
    }
    if (!runtime.controller) return;
    runtime.controller.abort();
    runtime.controller = null;
    workspaceRef.current?.setThreadStreaming(targetKey, false);
    const stopAction: ChatAction = {
      type: "error",
      message: "Bạn đã dừng phiên phân tích.",
      retryable: true,
      code: "ABORTED",
    };
    runtime.state = chatReducer(runtime.state, stopAction);
    dispatch(stopAction);
  }, [getOrCreateRuntime, handleCancelViz]);

  const choose = useCallback(
    (value: string) => {
      const trimmed = value.trim();
      const targetKey = activeKeyRef.current;
      const runtime = getOrCreateRuntime(targetKey);
      const currentState = runtime.state;
      if (
        !trimmed ||
        !currentState.runId ||
        !currentState.threadId ||
        !currentState.clarification ||
        runtime.controller ||
        currentState.phase === "streaming"
      ) {
        return;
      }
      const identity = { runId: currentState.runId, threadId: currentState.threadId };
      runtime.state = chatReducer(runtime.state, { type: "resume" });
      dispatch({ type: "resume" });
      void run(
        targetKey,
        `/api/runs/${encodeURIComponent(identity.runId)}/resume`,
        {
          value: trimmed,
          ...(currentState.checkpointId ? { checkpointId: currentState.checkpointId } : {}),
        },
        identity,
      );
    },
    [getOrCreateRuntime, run],
  );

  const resumePlan = useCallback(
    (submission: PlanResumeSubmission) => {
      const targetKey = activeKeyRef.current;
      const runtime = getOrCreateRuntime(targetKey);
      const currentState = runtime.state;
      if (
        !currentState.runId ||
        !currentState.threadId ||
        !currentState.planReview ||
        runtime.controller ||
        currentState.phase === "streaming"
      ) {
        return;
      }
      const identity = { runId: currentState.runId, threadId: currentState.threadId };
      const checkpointId = submission.checkpointId ?? currentState.checkpointId;
      runtime.state = chatReducer(runtime.state, { type: "resume" });
      dispatch({ type: "resume" });
      void run(
        targetKey,
        `/api/runs/${encodeURIComponent(identity.runId)}/resume`,
        {
          value: submission.value,
          ...(checkpointId ? { checkpointId } : {}),
        },
        identity,
      );
    },
    [getOrCreateRuntime, run],
  );

  const resumeApproval = useCallback(
    (decision: "approve" | "reject") => {
      const targetKey = activeKeyRef.current;
      const runtime = getOrCreateRuntime(targetKey);
      const currentState = runtime.state;
      if (
        !currentState.runId ||
        !currentState.threadId ||
        !currentState.operationApproval ||
        runtime.controller ||
        currentState.phase === "streaming"
      ) {
        return;
      }
      const identity = { runId: currentState.runId, threadId: currentState.threadId };
      const checkpointId = currentState.operationApproval.checkpointId ?? currentState.checkpointId;
      runtime.state = chatReducer(runtime.state, { type: "resume" });
      dispatch({ type: "resume" });
      void run(
        targetKey,
        `/api/runs/${encodeURIComponent(identity.runId)}/resume`,
        {
          value: decision,
          ...(checkpointId ? { checkpointId } : {}),
        },
        identity,
      );
    },
    [getOrCreateRuntime, run],
  );

  const handleRetryLast = useCallback(() => {
    const runtime = getOrCreateRuntime(activeKeyRef.current);
    const retryPrompt =
      runtime.lastQuestion ??
      [...runtime.history].reverse().find((item) => item.role === "user")?.text;
    if (!retryPrompt) return;
    submitQuestion(retryPrompt);
  }, [getOrCreateRuntime, submitQuestion]);

  const activeRuntime = runtimesRef.current.get(activeKeyRef.current);

  return {
    state,
    history,
    question,
    setQuestion,
    activeEvidence,
    setActiveEvidence,
    openingMessageMotion,
    finishOpeningMessageMotion,
    activeThreadId: state.threadId ?? activeRuntime?.restoredThreadId ?? null,
    submitQuestion,
    handleStop,
    handleCancelViz,
    choose,
    resumePlan,
    resumeApproval,
    handleRetryLast,
    handleSelectThread,
    handleStartNewChat,
  };
}
