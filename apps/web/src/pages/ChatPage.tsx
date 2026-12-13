import {
  SQLAnswerSchema,
  SseThoughtSummaryDataSchema,
  type EvidencePointer,
  type SQLAnswer,
  type SseProgressEvent,
} from "@shared/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  describeSseEvent,
  extractAnswerArtifacts,
  extractRootCausePayload,
  extractVizPayload,
  finishThoughtSections,
  upsertThoughtSection,
  type ChatAction,
  type ChatRootCauseState,
  type ChatState,
  type ChatVizState,
  type ThoughtSection,
} from "@/chat";
import type { PlanResumeSubmission } from "@/components/PlanReviewPanel";
import { ChatComposer } from "@/components/chat/ChatComposer";
import { EmptyChatHome } from "@/components/chat/EmptyChatHome";
import { MessageThread, type OpeningMessageMotion, type TurnInspectorInput } from "@/components/chat/MessageThread";
import {
  useOptionalWorkspace,
  type InspectorPayload,
  type InspectorTab,
  type SessionTraceEntry,
} from "@/contexts/WorkspaceContext";
import { buildInspectorExecution } from "@/rcaPresentation";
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

export interface ChatPageProps {
  state: ChatState;
  dispatch: (action: ChatAction) => void;
  history: ChatMessageItem[];
  setHistory: React.Dispatch<React.SetStateAction<ChatMessageItem[]>>;
}

function makeMessageId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function formatCitationEntry(raw: string): { source: string; title?: string } {
  const separator = raw.indexOf(":");
  if (separator > 0) {
    return {
      source: raw,
      title: raw.slice(separator + 1).replace(/_/g, " "),
    };
  }
  return { source: raw };
}

function isSavedChatMessage(value: unknown): value is ChatMessageItem {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return (
    (candidate.role === "user" || candidate.role === "assistant") &&
    typeof candidate.text === "string"
  );
}

export function ChatPage({ state, dispatch, history, setHistory }: ChatPageProps) {
  const workspace = useOptionalWorkspace();
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const [question, setQuestion] = useState("");
  const [activeEvidence, setActiveEvidence] = useState<EvidencePointer | null>(null);
  const [openingMessageMotion, setOpeningMessageMotion] = useState<OpeningMessageMotion | null>(null);
  const controller = useRef<AbortController | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const lastQuestionRef = useRef<string | null>(null);
  const restoredThreadIdRef = useRef<string | null>(null);
  const prevThreadKeyRef = useRef<string | undefined>(workspace?.activeThreadKey);

  const activePromptDraft = workspace?.activePromptDraft ?? "";
  const setActivePromptDraft = workspace?.setActivePromptDraft;
  const activeThreadKey = workspace?.activeThreadKey;
  const syncActiveThread = workspace?.syncActiveThread;
  const prepareInspector = workspace?.prepareInspector;
  const approvalMode = workspace?.approvalMode ?? "default";
  const setApprovalMode = workspace?.setApprovalMode;

  useEffect(() => () => controller.current?.abort(), []);

  useEffect(() => {
    if (state.phase === "completed") input.current?.focus();
  }, [state.phase]);

  useEffect(() => {
    if (!activePromptDraft || !setActivePromptDraft) return;
    setQuestion(activePromptDraft);
    setActivePromptDraft("");
    input.current?.focus();
  }, [activePromptDraft, setActivePromptDraft]);

  useEffect(() => {
    const currentWorkspace = workspaceRef.current;
    if (!currentWorkspace || !activeThreadKey) return;
    if (
      prevThreadKeyRef.current !== undefined &&
      prevThreadKeyRef.current !== activeThreadKey
    ) {
      controller.current?.abort();
      controller.current = null;
      setActiveEvidence(null);
      setOpeningMessageMotion(null);
      const saved = currentWorkspace.loadThreadHistory(activeThreadKey);
      const validMessages = Array.isArray(saved) ? saved.filter(isSavedChatMessage) : [];
      const activeSummary = currentWorkspace.threads.find((t) => t.id === activeThreadKey);
      const lastSavedThreadId = [...validMessages]
        .reverse()
        .find((item) => typeof item.threadId === "string" && item.threadId.length > 0)?.threadId;
      restoredThreadIdRef.current = activeSummary?.threadId ?? lastSavedThreadId ?? null;
      setHistory(validMessages);
      dispatch({ type: "reset" });
    }
    prevThreadKeyRef.current = activeThreadKey;
  }, [activeThreadKey, dispatch, setHistory]);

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

  const buildInspectorForTurn = useCallback(
    ({
      turnId,
      title,
      events,
      answerDetail,
      rootCause,
      viz,
      resultPreview,
      runId,
      threadId,
    }: TurnInspectorInput): InspectorPayload => {
      const sqlDisplayEvent = [...events]
        .reverse()
        .find(
          (event) =>
            event.event === "sql_generated" &&
            event.data &&
            typeof event.data === "object" &&
            "sql" in event.data,
        );
      const sqlData =
        sqlDisplayEvent?.data && typeof sqlDisplayEvent.data === "object"
          ? (sqlDisplayEvent.data as Record<string, unknown>)
          : null;
      const sqlWithheld = events.some(
        (event) =>
          event.event === "sql_generated" &&
          event.data &&
          typeof event.data === "object" &&
          (event.data as Record<string, unknown>).withheld === true,
      );
      const completedEvent = [...events].reverse().find((event) => event.event === "completed");
      const completedData =
        completedEvent?.data && typeof completedEvent.data === "object"
          ? (completedEvent.data as Record<string, unknown>)
          : null;
      const artifacts = extractAnswerArtifacts(completedEvent?.data);
      const execution = rootCause ? buildInspectorExecution(rootCause) : undefined;

      const tableSet = new Set<string>();
      for (const table of answerDetail?.tablesUsed ?? []) tableSet.add(table);
      for (const table of artifacts?.tablesUsed ?? []) tableSet.add(table);
      for (const event of events) {
        const described = describeSseEvent(event);
        for (const table of described.tables) tableSet.add(table);
      }

      const rawCitations = answerDetail?.citations ?? artifacts?.citations ?? [];
      const sql =
        answerDetail?.sql ?? (typeof sqlData?.sql === "string" ? sqlData.sql : undefined);
      const sqlProposalNote =
        !answerDetail?.sql && typeof sqlData?.sql === "string"
          ? "SQL do model đề xuất; truy vấn thực tế có thể được chính sách truy cập điều chỉnh."
          : undefined;
      const preview =
        resultPreview ??
        answerDetail?.resultPreview ??
        viz?.resultPreview ??
        artifacts?.resultPreview;
      const toolsCalled = Array.isArray(completedData?.toolsCalled)
        ? completedData.toolsCalled.filter((item): item is string => typeof item === "string")
        : undefined;

      return {
        turnId,
        title,
        ...(sql ? { sql } : {}),
        ...(sqlWithheld ? { sqlWithheld: true } : {}),
        ...(sqlProposalNote ? { sqlProposalNote } : {}),
        ...(execution ? { execution } : {}),
        tablesUsed: [...tableSet],
        citations: rawCitations.map(formatCitationEntry),
        ...(preview ? { resultPreview: preview } : {}),
        ...(artifacts?.resultTruncated !== undefined
          ? { resultTruncated: artifacts.resultTruncated }
          : viz?.truncated !== undefined
            ? { resultTruncated: viz.truncated }
            : {}),
        ...(artifacts?.previewWithheld ? { previewWithheld: true } : {}),
        ...(runId ? { runId } : {}),
        ...(threadId ? { threadId } : {}),
        ...(toolsCalled && toolsCalled.length > 0 ? { toolsCalled } : {}),
        ...(viz
          ? {
              viz: {
                title: viz.title,
                report: viz.report,
                openuiLang: viz.openuiLang,
                resultPreview: viz.resultPreview ?? preview ?? [],
                resultTruncated: viz.truncated,
                ...(viz.narrativeDowngraded !== undefined
                  ? { narrativeDowngraded: viz.narrativeDowngraded }
                  : {}),
              },
            }
          : {}),
      };
    },
    [],
  );

  const latestAnswerIndex = history.map((message) => message.role).lastIndexOf("assistant");
  const latestAnswer = history[latestAnswerIndex];
  const latestQuestion = history.slice(0, latestAnswerIndex).reverse().find((message) => message.role === "user")?.text;

  useEffect(() => {
    if (!prepareInspector || !latestAnswer) return;
    const payload = buildInspectorForTurn({
      turnId: latestAnswer.id ?? latestAnswer.runId ?? `answer-${latestAnswerIndex}`,
      title: latestAnswer.viz?.title ?? latestQuestion ?? "Kết quả phân tích",
      events: latestAnswer.events ?? [],
      answerDetail: latestAnswer.answerDetail,
      rootCause: latestAnswer.rootCause,
      viz: latestAnswer.viz,
      resultPreview: latestAnswer.resultPreview,
      runId: latestAnswer.runId,
      threadId: latestAnswer.threadId,
    });
    const tab = payload.execution ? "execution" : payload.sql || payload.sqlWithheld ? "sql" : payload.viz ? "chart" : "data";
    prepareInspector(payload, tab);
  }, [prepareInspector, latestAnswer, latestAnswerIndex, latestQuestion, buildInspectorForTurn]);

  async function run(
    path: string,
    body: Record<string, unknown>,
    identity?: { runId: string; threadId: string },
  ) {
    const current = new AbortController();
    controller.current = current;
    let runId = identity?.runId;
    let threadId = identity?.threadId;
    let terminal = false;
    let latestViz: ChatVizState | null = null;
    const capturedEvents: SseProgressEvent[] = identity ? [...state.events] : [];
    let capturedThoughts: ThoughtSection[] = identity
      ? finishThoughtSections(state.thoughtSections)
      : [];
    const startedAt = new Date().toISOString();
    const traceSteps: SessionTraceEntry["steps"] = identity
      ? state.events.map((prior) => ({
          event: prior.event,
          label: describeSseEvent(prior).label,
          timestamp: startedAt,
        }))
      : [];
    const traceTables = new Set<string>();
    if (identity) {
      for (const prior of state.events) {
        for (const table of describeSseEvent(prior).tables) traceTables.add(table);
      }
    }
    const traceTools = new Set<string>();
    let traceSql: string | undefined;

    const lastUserQuestion = [...history].reverse().find((item) => item.role === "user")?.text;
    const questionTitle =
      (typeof body.question === "string" && body.question) ||
      lastQuestionRef.current ||
      lastUserQuestion ||
      state.viz?.title ||
      "Kết quả phân tích";

    const pushTrace = (status: SessionTraceEntry["status"], errorCode?: string) => {
      const currentWorkspace = workspaceRef.current;
      if (!currentWorkspace || !runId) return;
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
          if (controller.current === current) controller.current = null;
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
          const completedRootCause = extractRootCausePayload(event.data, state.planReview?.plan);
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
      if (!terminal) throw new Error("Kết nối đã đóng trước khi yêu cầu hoàn tất.");
    } catch (error) {
      if (controller.current === current) controller.current = null;
      if (!current.signal.aborted) {
        if (error instanceof StreamHttpError && error.status === 409) {
          dispatch({ type: "conflict", message: error.message });
          pushTrace("waiting", "CONFLICT");
        } else if (error instanceof StreamHttpError && error.status === 400 &&
          error.code === "INVALID_PARAMS" && identity && state.planReview) {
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
      if (controller.current === current) controller.current = null;
    }
  }

  const finishOpeningMessageMotion = useCallback(() => setOpeningMessageMotion(null), []);

  function submitQuestion(rawText: string) {
    const text = rawText.trim();
    if (!text || controller.current || state.phase === "streaming" || state.phase === "waiting") {
      return;
    }
    const threadId = state.threadId ?? restoredThreadIdRef.current;
    const messageId = makeMessageId("user");
    const composer = input.current;
    if (
      history.length === 0 &&
      state.phase === "idle" &&
      typeof composer?.animate === "function" &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      setOpeningMessageMotion({ messageId, origin: composer.getBoundingClientRect() });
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
  }

  async function handleCancelViz() {
    if (!state.runId || state.vizPhase !== "creating") return;
    dispatch({ type: "viz_cancelling" });
    try {
      await fetch(`/api/runs/${encodeURIComponent(state.runId)}/cancel-viz`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
    } catch {
      // Stream close/abort handles recovery if the cancel request itself fails.
    }
  }

  function handleStop() {
    if (state.vizPhase === "creating") {
      void handleCancelViz();
      return;
    }
    if (state.vizPhase === "cancelling") {
      return;
    }
    if (!controller.current) return;
    controller.current.abort();
    controller.current = null;
    dispatch({
      type: "error",
      message: "Bạn đã dừng phiên phân tích.",
      retryable: true,
      code: "ABORTED",
    });
  }

  function handleSelectSuggestion(prompt: string, autoSubmit = false) {
    if (autoSubmit) {
      submitQuestion(prompt);
      return;
    }
    setQuestion(prompt);
    input.current?.focus();
  }

  function choose(value: string) {
    const trimmed = value.trim();
    if (
      !trimmed ||
      !state.runId ||
      !state.threadId ||
      !state.clarification ||
      controller.current ||
      state.phase === "streaming"
    ) {
      return;
    }
    const identity = { runId: state.runId, threadId: state.threadId };
    dispatch({ type: "resume" });
    void run(
      `/api/runs/${encodeURIComponent(identity.runId)}/resume`,
      {
        value: trimmed,
        ...(state.checkpointId ? { checkpointId: state.checkpointId } : {}),
      },
      identity,
    );
  }

  function resumePlan(submission: PlanResumeSubmission) {
    if (
      !state.runId ||
      !state.threadId ||
      !state.planReview ||
      controller.current ||
      state.phase === "streaming"
    ) {
      return;
    }
    const identity = { runId: state.runId, threadId: state.threadId };
    const checkpointId = submission.checkpointId ?? state.checkpointId;
    dispatch({ type: "resume" });
    void run(
      `/api/runs/${encodeURIComponent(identity.runId)}/resume`,
      {
        value: submission.value,
        ...(checkpointId ? { checkpointId } : {}),
      },
      identity,
    );
  }

  function resumeApproval(decision: "approve" | "reject") {
    if (
      !state.runId ||
      !state.threadId ||
      !state.operationApproval ||
      controller.current ||
      state.phase === "streaming"
    ) {
      return;
    }
    const identity = { runId: state.runId, threadId: state.threadId };
    const checkpointId = state.operationApproval.checkpointId ?? state.checkpointId;
    dispatch({ type: "resume" });
    void run(
      `/api/runs/${encodeURIComponent(identity.runId)}/resume`,
      {
        value: decision,
        ...(checkpointId ? { checkpointId } : {}),
      },
      identity,
    );
  }

  function handleRetryLast() {
    const retryPrompt =
      lastQuestionRef.current ??
      [...history].reverse().find((item) => item.role === "user")?.text;
    if (!retryPrompt) return;
    submitQuestion(retryPrompt);
  }

  function handleOpenInspector(payload: InspectorPayload, tab?: InspectorTab) {
    workspace?.openInspector(payload, tab);
  }

  const busy = state.phase === "streaming";
  const waiting = state.phase === "waiting";
  const isEmpty = history.length === 0 && state.phase === "idle";
  const activeThreadId = state.threadId ?? restoredThreadIdRef.current;

  return (
    <section
      aria-label="Cuộc trò chuyện"
      className="chat-canvas flex h-full min-h-0 flex-1 flex-col"
    >
      {isEmpty ? (
        <EmptyChatHome
          approvalMode={approvalMode}
          onApprovalModeChange={setApprovalMode}
          question={question}
          onQuestionChange={setQuestion}
          onSubmit={() => submitQuestion(question)}
          onSelectSuggestion={handleSelectSuggestion}
          busy={busy}
          waiting={waiting}
          textareaRef={input}
        />
      ) : (
        <>
          <MessageThread
            history={history}
            state={state}
            openingMessageMotion={openingMessageMotion}
            onOpeningMessageMotionEnd={finishOpeningMessageMotion}
            activeEvidence={activeEvidence}
            onSelectEvidence={setActiveEvidence}
            onChooseClarification={choose}
            onResumePlan={resumePlan}
            onResumeApproval={resumeApproval}
            onCancelViz={handleCancelViz}
            onResendPrompt={(prompt) => submitQuestion(prompt)}
            onSelectFollowUp={(prompt) => submitQuestion(prompt)}
            onRetryLast={handleRetryLast}
            onOpenInspector={workspace ? handleOpenInspector : undefined}
            buildInspectorForTurn={buildInspectorForTurn}
          />
          <ChatComposer
            value={question}
            onChange={setQuestion}
            onSubmit={() => submitQuestion(question)}
            onStop={handleStop}
            vizPhase={state.vizPhase}
            approvalMode={approvalMode}
            onApprovalModeChange={setApprovalMode}
            threadId={activeThreadId}
            busy={busy}
            waiting={waiting}
            docked
            textareaRef={input}
          />
        </>
      )}
    </section>
  );
}
