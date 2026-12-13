import {
  SQLAnswerSchema,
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
  extractRootCausePayload,
  extractVizPayload,
  finishThoughtSections,
  initialChat,
  upsertThoughtSection,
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
  handleStartNewChat: () => void;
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

  const [state, dispatch] = useReducer(chatReducer, initialChat);
  const [history, setHistory] = useState<ChatMessageItem[]>(
    () => readInitialRestoredThread(workspace).messages,
  );
  const [question, setQuestion] = useState("");
  const [activeEvidence, setActiveEvidence] = useState<EvidencePointer | null>(null);
  const [openingMessageMotion, setOpeningMessageMotion] = useState<OpeningMessageMotion | null>(null);

  const stateRef = useRef(state);
  stateRef.current = state;
  const historyRef = useRef(history);
  historyRef.current = history;

  const controllerRef = useRef<AbortController | null>(null);
  const lastQuestionRef = useRef<string | null>(null);
  const restoredThreadIdRef = useRef<string | null>(
    readInitialRestoredThread(workspace).threadId,
  );
  const runGenerationRef = useRef(0);

  const approvalMode = workspace?.approvalMode ?? "default";
  const syncActiveThread = workspace?.syncActiveThread;
  const activeThreadKey = workspace?.activeThreadKey;
  const setStreamingThreadKey = workspace?.setStreamingThreadKey;

  useEffect(() => () => controllerRef.current?.abort(), []);

  useEffect(() => {
    if (!setStreamingThreadKey) return;
    setStreamingThreadKey(
      state.phase === "streaming" && activeThreadKey ? activeThreadKey : null,
    );
    return () => setStreamingThreadKey(null);
  }, [state.phase, activeThreadKey, setStreamingThreadKey]);

  useEffect(() => {
    if (!syncActiveThread || history.length === 0) return;
    const firstUser = history.find((item) => item.role === "user");
    const lastThreadId =
      state.threadId ??
      restoredThreadIdRef.current ??
      [...history].reverse().find((item) => item.threadId)?.threadId ??
      undefined;
    syncActiveThread({
      ...(firstUser ? { title: firstUser.text.slice(0, 72) } : {}),
      messageCount: history.length,
      ...(lastThreadId ? { threadId: lastThreadId } : {}),
      history,
    });
  }, [syncActiveThread, history, state.threadId]);

  const handleSelectThread = useCallback((id: string, restored: unknown[] | null) => {
    runGenerationRef.current += 1;
    controllerRef.current?.abort();
    controllerRef.current = null;
    lastQuestionRef.current = null;
    setQuestion("");
    setActiveEvidence(null);
    setOpeningMessageMotion(null);

    const validMessages = Array.isArray(restored) ? restored.filter(isSavedChatMessage) : [];
    const activeSummary = workspaceRef.current?.threads.find((t) => t.id === id);
    const lastSavedThreadId = [...validMessages]
      .reverse()
      .find((item) => typeof item.threadId === "string" && item.threadId.length > 0)?.threadId;
    restoredThreadIdRef.current = activeSummary?.threadId ?? lastSavedThreadId ?? null;
    setHistory(validMessages);
    dispatch({ type: "reset" });
  }, []);

  const handleStartNewChat = useCallback(() => {
    runGenerationRef.current += 1;
    controllerRef.current?.abort();
    controllerRef.current = null;
    lastQuestionRef.current = null;
    restoredThreadIdRef.current = null;
    setQuestion("");
    setActiveEvidence(null);
    setOpeningMessageMotion(null);
    setHistory([]);
    dispatch({ type: "reset" });
  }, []);

  const finishOpeningMessageMotion = useCallback(() => setOpeningMessageMotion(null), []);

  const run = useCallback(
    async (
      path: string,
      body: Record<string, unknown>,
      identity?: { runId: string; threadId: string },
    ) => {
      const generation = ++runGenerationRef.current;
      const current = new AbortController();
      controllerRef.current = current;

      const currentState = stateRef.current;
      const currentHistory = historyRef.current;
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
        lastQuestionRef.current ||
        lastUserQuestion ||
        currentState.viz?.title ||
        "Kết quả phân tích";

      const pushTrace = (status: SessionTraceEntry["status"], errorCode?: string) => {
        const currentWorkspace = workspaceRef.current;
        if (!currentWorkspace || !runId || generation !== runGenerationRef.current) return;
        currentWorkspace.upsertSessionTrace({
          runId,
          ...(threadId ? { threadId } : {}),
          question: questionTitle,
          status,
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
          if (generation !== runGenerationRef.current) return;
          if (
            terminal ||
            (runId && runId !== event.runId) ||
            (threadId && threadId !== event.threadId)
          ) {
            throw new Error("Luồng phản hồi không hợp lệ hoặc không khớp phiên.");
          }
          runId = event.runId;
          threadId = event.threadId;
          restoredThreadIdRef.current = event.threadId;
          if (event.event === "thought_summary") {
            const parsed = SseThoughtSummaryDataSchema.safeParse(event.data);
            if (parsed.success) {
              capturedThoughts = upsertThoughtSection(capturedThoughts, {
                ...parsed.data,
                ...(event.node ? { node: event.node } : {}),
              });
            }
            dispatch({ type: "event", event });
            return;
          }
          if (event.event === "answer_delta") {
            capturedThoughts = finishThoughtSections(capturedThoughts);
            dispatch({ type: "event", event });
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
            if (controllerRef.current === current) controllerRef.current = null;
          }
          if (event.event === "viz") {
            const parsedViz = extractVizPayload(event.data, questionTitle);
            if (parsedViz) latestViz = parsedViz;
          }

          dispatch({ type: "event", event });

          if (event.event === "completed") {
            const data =
              event.data && typeof event.data === "object"
                ? (event.data as Record<string, unknown>)
                : null;
            const detail = SQLAnswerSchema.safeParse(data?.answer ?? event.data);
            const completedRootCause = extractRootCausePayload(
              event.data,
              stateRef.current.planReview?.plan,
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

            pushTrace("completed");
            setHistory((previous) => [
              ...previous,
              {
                id: makeMessageId("assistant"),
                role: "assistant",
                text: answerText,
                createdAt: new Date().toISOString(),
                events: [...capturedEvents],
                ...(capturedThoughts.length > 0
                  ? { thoughtSections: finishThoughtSections(capturedThoughts) }
                  : {}),
                answerDetail: detail.success ? detail.data : null,
                runId: event.runId,
                threadId: event.threadId,
                ...(completedViz ? { viz: completedViz } : {}),
                ...(completedRootCause ? { rootCause: completedRootCause } : {}),
                ...(previewRows ? { resultPreview: previewRows } : {}),
              },
            ]);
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
        if (!terminal && generation === runGenerationRef.current) {
          throw new Error("Kết nối đã đóng trước khi yêu cầu hoàn tất.");
        }
      } catch (error) {
        if (controllerRef.current === current) controllerRef.current = null;
        if (generation === runGenerationRef.current && !current.signal.aborted) {
          if (error instanceof StreamHttpError && error.status === 409) {
            dispatch({ type: "conflict", message: error.message });
            pushTrace("waiting", "CONFLICT");
          } else if (
            error instanceof StreamHttpError &&
            error.status === 400 &&
            error.code === "INVALID_PARAMS" &&
            identity &&
            stateRef.current.planReview
          ) {
            dispatch({ type: "invalid-plan", message: error.message });
            pushTrace("waiting", "INVALID_PARAMS");
          } else if (error instanceof StreamHttpError) {
            dispatch({
              type: "error",
              message: error.message,
              retryable: error.retryable === true || error.status >= 500 || error.status === 429,
              code: error.code ?? `HTTP_${error.status}`,
            });
            pushTrace("failed", error.code ?? `HTTP_${error.status}`);
          } else {
            dispatch({
              type: "error",
              message: error instanceof Error ? error.message : "Không thể kết nối máy chủ.",
              retryable: true,
            });
            pushTrace("failed", "NETWORK_ERROR");
          }
        }
      } finally {
        if (controllerRef.current === current) controllerRef.current = null;
      }
    },
    [],
  );

  const submitQuestion = useCallback(
    (rawText: string, origin?: DOMRectReadOnly | null) => {
      const text = rawText.trim();
      const currentState = stateRef.current;
      if (
        !text ||
        controllerRef.current ||
        currentState.phase === "streaming" ||
        currentState.phase === "waiting"
      ) {
        return;
      }
      const threadId = currentState.threadId ?? restoredThreadIdRef.current;
      const messageId = makeMessageId("user");
      if (
        historyRef.current.length === 0 &&
        currentState.phase === "idle" &&
        origin &&
        !window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ) {
        setOpeningMessageMotion({ messageId, origin });
      }
      lastQuestionRef.current = text;
      setQuestion("");
      setActiveEvidence(null);
      setHistory((previous) => [
        ...previous,
        {
          id: messageId,
          role: "user",
          text,
          createdAt: new Date().toISOString(),
          ...(threadId ? { threadId } : {}),
        },
      ]);
      dispatch({ type: "start" });
      void run("/api/ask", {
        question: text,
        approvalMode,
        ...(threadId ? { threadId } : {}),
      });
    },
    [approvalMode, run],
  );

  const handleCancelViz = useCallback(async () => {
    const currentState = stateRef.current;
    if (!currentState.runId || currentState.vizPhase !== "creating") return;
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
  }, []);

  const handleStop = useCallback(() => {
    const currentState = stateRef.current;
    if (currentState.vizPhase === "creating") {
      void handleCancelViz();
      return;
    }
    if (currentState.vizPhase === "cancelling") {
      return;
    }
    if (!controllerRef.current) return;
    controllerRef.current.abort();
    controllerRef.current = null;
    dispatch({
      type: "error",
      message: "Bạn đã dừng phiên phân tích.",
      retryable: true,
      code: "ABORTED",
    });
  }, [handleCancelViz]);

  const choose = useCallback(
    (value: string) => {
      const trimmed = value.trim();
      const currentState = stateRef.current;
      if (
        !trimmed ||
        !currentState.runId ||
        !currentState.threadId ||
        !currentState.clarification ||
        controllerRef.current ||
        currentState.phase === "streaming"
      ) {
        return;
      }
      const identity = { runId: currentState.runId, threadId: currentState.threadId };
      dispatch({ type: "resume" });
      void run(
        `/api/runs/${encodeURIComponent(identity.runId)}/resume`,
        {
          value: trimmed,
          ...(currentState.checkpointId ? { checkpointId: currentState.checkpointId } : {}),
        },
        identity,
      );
    },
    [run],
  );

  const resumePlan = useCallback(
    (submission: PlanResumeSubmission) => {
      const currentState = stateRef.current;
      if (
        !currentState.runId ||
        !currentState.threadId ||
        !currentState.planReview ||
        controllerRef.current ||
        currentState.phase === "streaming"
      ) {
        return;
      }
      const identity = { runId: currentState.runId, threadId: currentState.threadId };
      const checkpointId = submission.checkpointId ?? currentState.checkpointId;
      dispatch({ type: "resume" });
      void run(
        `/api/runs/${encodeURIComponent(identity.runId)}/resume`,
        {
          value: submission.value,
          ...(checkpointId ? { checkpointId } : {}),
        },
        identity,
      );
    },
    [run],
  );

  const resumeApproval = useCallback(
    (decision: "approve" | "reject") => {
      const currentState = stateRef.current;
      if (
        !currentState.runId ||
        !currentState.threadId ||
        !currentState.operationApproval ||
        controllerRef.current ||
        currentState.phase === "streaming"
      ) {
        return;
      }
      const identity = { runId: currentState.runId, threadId: currentState.threadId };
      const checkpointId = currentState.operationApproval.checkpointId ?? currentState.checkpointId;
      dispatch({ type: "resume" });
      void run(
        `/api/runs/${encodeURIComponent(identity.runId)}/resume`,
        {
          value: decision,
          ...(checkpointId ? { checkpointId } : {}),
        },
        identity,
      );
    },
    [run],
  );

  const handleRetryLast = useCallback(() => {
    const retryPrompt =
      lastQuestionRef.current ??
      [...historyRef.current].reverse().find((item) => item.role === "user")?.text;
    if (!retryPrompt) return;
    submitQuestion(retryPrompt);
  }, [submitQuestion]);

  return {
    state,
    history,
    question,
    setQuestion,
    activeEvidence,
    setActiveEvidence,
    openingMessageMotion,
    finishOpeningMessageMotion,
    activeThreadId: state.threadId ?? restoredThreadIdRef.current,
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
