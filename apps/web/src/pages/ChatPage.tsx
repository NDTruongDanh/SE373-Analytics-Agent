import type { EvidencePointer } from "@shared/contracts";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { describeSseEvent, extractAnswerArtifacts } from "@/chat";
import { ChatComposer } from "@/components/chat/ChatComposer";
import { EmptyChatHome } from "@/components/chat/EmptyChatHome";
import { MessageThread, type TurnInspectorInput } from "@/components/chat/MessageThread";
import {
  useOptionalWorkspace,
  type InspectorPayload,
  type InspectorTab,
} from "@/contexts/WorkspaceContext";
import type { ChatMessageItem, ChatSession } from "@/hooks/useChatSession";
import { buildInspectorExecution } from "@/rcaPresentation";

export type { ChatMessageItem };

export interface ChatPageProps {
  session: ChatSession;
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

export function ChatPage({ session }: ChatPageProps) {
  const workspace = useOptionalWorkspace();
  const input = useRef<HTMLTextAreaElement>(null);

  const {
    state,
    history,
    question,
    setQuestion,
    activeEvidence,
    setActiveEvidence,
    openingMessageMotion,
    finishOpeningMessageMotion,
    activeThreadId,
    submitQuestion,
    handleStop,
    handleCancelViz,
    choose,
    resumePlan,
    resumeApproval,
    handleRetryLast,
  } = session;

  const promptHistory = useMemo(
    () => history.flatMap((message) => message.role === "user" ? [message.text] : []),
    [history],
  );

  const activePromptDraft = workspace?.activePromptDraft ?? "";
  const setActivePromptDraft = workspace?.setActivePromptDraft;
  const prepareInspector = workspace?.prepareInspector;
  const approvalMode = workspace?.approvalMode ?? "default";
  const setApprovalMode = workspace?.setApprovalMode;

  useEffect(() => {
    if (state.phase === "completed") input.current?.focus();
  }, [state.phase]);

  useEffect(() => {
    if (!activePromptDraft || !setActivePromptDraft) return;
    setQuestion(activePromptDraft);
    setActivePromptDraft("");
    input.current?.focus();
  }, [activePromptDraft, setActivePromptDraft, setQuestion]);

  const buildInspectorForTurn = useCallback(
    ({
      turnId,
      title,
      events,
      answerDetail,
      citations,
      rootCause,
      viz,
      streaming,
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

      const rawCitations =
        citations && citations.length > 0
          ? citations
          : answerDetail?.citations ?? artifacts?.citations ?? [];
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
                ...(streaming ? { streaming: true } : {}),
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
  const latestQuestion = history
    .slice(0, latestAnswerIndex)
    .reverse()
    .find((message) => message.role === "user")?.text;

  const latestUserQuestion = [...history].reverse().find((message) => message.role === "user")?.text;

  useEffect(() => {
    if (!prepareInspector) return;
    if (state.phase === "streaming" && state.events.length > 0) {
      const payload = buildInspectorForTurn({
        turnId: state.runId ?? "active-stream",
        title: state.viz?.title ?? latestUserQuestion ?? "Kết quả phân tích",
        events: state.events,
        answerDetail: state.answerDetail,
        rootCause: state.rootCause,
        viz: state.viz,
        streaming: true,
        runId: state.runId,
        threadId: state.threadId,
      });
      const tab = payload.execution
        ? "execution"
        : payload.sql || payload.sqlWithheld
          ? "sql"
          : payload.viz
            ? "chart"
            : "data";
      prepareInspector(payload, tab);
      return;
    }
    if (!latestAnswer) return;
    const payload = buildInspectorForTurn({
      turnId: latestAnswer.id ?? latestAnswer.runId ?? `answer-${latestAnswerIndex}`,
      title: latestAnswer.viz?.title ?? latestQuestion ?? "Kết quả phân tích",
      events: latestAnswer.events ?? [],
      answerDetail: latestAnswer.answerDetail,
      citations: latestAnswer.citations,
      rootCause: latestAnswer.rootCause,
      viz: latestAnswer.viz,
      resultPreview: latestAnswer.resultPreview,
      runId: latestAnswer.runId,
      threadId: latestAnswer.threadId,
    });
    const tab = payload.execution
      ? "execution"
      : payload.sql || payload.sqlWithheld
        ? "sql"
        : payload.viz
          ? "chart"
          : "data";
    prepareInspector(payload, tab);
  }, [
    prepareInspector,
    state.phase,
    state.events,
    state.runId,
    state.threadId,
    state.viz,
    state.answerDetail,
    state.rootCause,
    latestUserQuestion,
    latestAnswer,
    latestAnswerIndex,
    latestQuestion,
    buildInspectorForTurn,
  ]);

  function handleSubmit(rawText: string) {
    const composer = input.current;
    const origin =
      typeof composer?.animate === "function" ? composer.getBoundingClientRect() : null;
    submitQuestion(rawText, origin);
  }

  function handleSelectSuggestion(prompt: string, autoSubmit = false) {
    if (autoSubmit) {
      handleSubmit(prompt);
      return;
    }
    setQuestion(prompt);
    input.current?.focus();
  }

  function handleOpenInspector(payload: InspectorPayload, tab?: InspectorTab) {
    workspace?.openInspector(payload, tab);
  }

  function handleSelectEvidence(pointer: EvidencePointer | null) {
    setActiveEvidence(pointer);
  }

  const busy = state.phase === "streaming";
  const waiting = state.phase === "waiting";
  const isEmpty = history.length === 0 && state.phase === "idle";

  return (
    <section
      aria-label="Cuộc trò chuyện"
      className="@container flex h-full min-h-0 flex-1 flex-col"
    >
      {isEmpty ? (
        <EmptyChatHome
          approvalMode={approvalMode}
          onApprovalModeChange={setApprovalMode}
          question={question}
          onQuestionChange={setQuestion}
          onSubmit={() => handleSubmit(question)}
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
            onSelectEvidence={handleSelectEvidence}
            onChooseClarification={choose}
            onResumePlan={resumePlan}
            onResumeApproval={resumeApproval}
            onCancelViz={handleCancelViz}
            onResendPrompt={(prompt) => handleSubmit(prompt)}
            onSelectFollowUp={(prompt) => handleSubmit(prompt)}
            onRetryLast={handleRetryLast}
            onOpenInspector={workspace ? handleOpenInspector : undefined}
            buildInspectorForTurn={buildInspectorForTurn}
          />
          <ChatComposer
            value={question}
            onChange={setQuestion}
            onSubmit={() => handleSubmit(question)}
            onStop={handleStop}
            vizPhase={state.vizPhase}
            approvalMode={approvalMode}
            onApprovalModeChange={setApprovalMode}
            threadId={activeThreadId}
            promptHistory={promptHistory}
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
