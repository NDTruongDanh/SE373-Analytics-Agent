import {
  Button,
  Callout,
  Card,
  FollowUpBlock,
  FollowUpItem,
  Input,
  Tag,
} from "@openuidev/react-ui";
import type { EvidencePointer, SQLAnswer, SseProgressEvent } from "@shared/contracts";
import {
  BarChart3,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  CornerDownRight,
  RotateCw,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  XCircle,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { InsightChart } from "@/charts";
import {
  describeSseEvent,
  extractCitations,
  type ChatRootCauseState,
  type ChatState,
  type ChatVizState,
  type ThoughtSection,
} from "@/chat";
import { CitationLink } from "@/components/CitationLink";
import { InsightPanel } from "@/components/InsightPanel";
import { PlanReviewPanel, type PlanResumeSubmission } from "@/components/PlanReviewPanel";
import { RootCauseView } from "@/components/RootCauseView";
import { ChatInsightResult } from "@/components/chat/ChatInsightResult";
import { ExportAnswerMenu } from "@/components/chat/ExportAnswerMenu";
import { OpenInspectorButton } from "@/components/chat/OpenInspectorButton";
import { SafeMarkdown } from "@/components/chat/SafeMarkdown";
import { ThoughtSummaryPanel } from "@/components/chat/ThoughtSummaryPanel";
import type { InspectorPayload, InspectorTab } from "@/contexts/WorkspaceContext";
import type { ChatMessageItem } from "@/hooks/useChatSession";
import { cn } from "@/lib/utils";
import {
  formatClarificationOption,
  formatClarificationQuestion,
  formatDisplayTitle,
} from "@/lib/vietnameseLabels";
import { hasFalseRcaPremise } from "@/rcaPresentation";

export interface TurnInspectorInput {
  turnId: string;
  title: string;
  events: SseProgressEvent[];
  answerDetail?: SQLAnswer | null;
  citations?: string[];
  rootCause?: ChatRootCauseState | null;
  viz?: ChatVizState | null;
  streaming?: boolean;
  resultPreview?: Record<string, unknown>[];
  runId?: string | null;
  threadId?: string | null;
}

export interface OpeningMessageMotion {
  messageId: string;
  origin: DOMRectReadOnly;
}

export interface MessageThreadProps {
  history: ChatMessageItem[];
  state: ChatState;
  openingMessageMotion?: OpeningMessageMotion | null;
  onOpeningMessageMotionEnd?: () => void;
  activeEvidence: EvidencePointer | null;
  onSelectEvidence: (pointer: EvidencePointer | null) => void;
  onChooseClarification: (value: string) => void;
  onResumePlan: (submission: PlanResumeSubmission) => void;
  onResumeApproval?: (decision: "approve" | "reject") => void;
  onCancelViz?: () => void;
  onResendPrompt: (prompt: string) => void;
  onSelectFollowUp: (prompt: string) => void;
  onRetryLast?: () => void;
  onOpenInspector?: (payload: InspectorPayload, tab?: InspectorTab) => void;
  buildInspectorForTurn: (input: TurnInspectorInput) => InspectorPayload;
}

function formatTime(iso?: string): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
}

function copyTextSafe(text: string, onCopied: () => void): void {
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) return;
  void navigator.clipboard.writeText(text).then(onCopied).catch(() => {});
}

function buildFollowUps(
  lastMessage: ChatMessageItem | undefined,
): string[] {
  if (lastMessage?.rootCause) {
    return [
      "So sánh diễn biến chỉ số này với cùng kỳ năm trước để kiểm tra yếu tố mùa vụ",
      "Phân rã chi tiết hơn theo phương thức thanh toán và tỷ lệ hoàn trả của phân khúc giảm mạnh nhất",
      "Đề xuất 3 hành động ưu tiên dựa trên các nguyên nhân chính vừa xác định",
    ];
  }
  if (lastMessage?.viz) {
    return [
      "Tách biểu đồ này theo từng tháng gần đây để xem xu hướng biến động",
      "Phân tích nguyên nhân gốc rễ của phân khúc có mức chênh lệch lớn nhất",
      "Hiển thị top 5 nhóm dẫn đầu cùng tỷ trọng đóng góp chi tiết",
    ];
  }
  return [
    "So sánh chỉ số này giữa ba khu vực Bắc, Trung, Nam",
    "Xem xu hướng biến động theo từng tháng trong quý gần nhất",
    "Phân tách kết quả này theo kênh bán hàng và ngành hàng",
  ];
}

function deriveFallbackThoughts(
  events: SseProgressEvent[],
  streaming: boolean,
): ThoughtSection[] {
  const seen = new Set<string>();
  const list: ThoughtSection[] = [];
  for (const event of events) {
    if (event.event === "completed" || event.event === "failed" || event.event === "viz") {
      continue;
    }
    const label = describeSseEvent(event).label;
    if (!label || seen.has(label)) continue;
    seen.add(label);
    list.push({
      sectionId: `event-${event.event}-${list.length}`,
      title: label,
      index: list.length,
      phase: "done",
    });
  }
  if (streaming && list.length > 0) {
    const last = list[list.length - 1]!;
    list[list.length - 1] = { ...last, phase: "streaming" };
  }
  return list;
}

function hasDisplayableViz(
  viz: ChatVizState | null | undefined,
  preview: Record<string, unknown>[] | undefined,
): viz is ChatVizState {
  if (!viz) return false;
  const rows = preview ?? viz.resultPreview ?? [];
  return !(
    viz.report.chartType === "none" &&
    viz.report.insights.length === 0 &&
    rows.length === 0
  );
}

export function MessageThread({
  history,
  state,
  openingMessageMotion,
  onOpeningMessageMotionEnd,
  activeEvidence,
  onSelectEvidence,
  onChooseClarification,
  onResumePlan,
  onResumeApproval,
  onCancelViz,
  onResendPrompt,
  onSelectFollowUp,
  onRetryLast,
  onOpenInspector,
  buildInspectorForTurn,
}: MessageThreadProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const openingBubbleRef = useRef<HTMLDivElement>(null);
  const [isNearBottom, setIsNearBottom] = useState(true);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [customClarification, setCustomClarification] = useState("");
  const [selectedClarification, setSelectedClarification] = useState<string | null>(null);
  const [previewRequest, setPreviewRequest] = useState<{ turnId: string; revision: number }>();

  const busy = state.phase === "streaming";
  const waiting = state.phase === "waiting";

  const lastAssistantIndex = useMemo(
    () =>
      history.reduce(
        (lastIdx, item, idx) => (item.role === "assistant" ? idx : lastIdx),
        -1,
      ),
    [history],
  );

  const lastUserTitle = useMemo(
    () => [...history].reverse().find((item) => item.role === "user")?.text ?? "Kết quả phân tích",
    [history],
  );

  useEffect(() => {
    if (!state.clarification) {
      setCustomClarification("");
      setSelectedClarification(null);
    }
  }, [state.clarification]);

  useLayoutEffect(() => {
    if (!openingMessageMotion) return;
    const bubble = openingBubbleRef.current;
    const viewport = scrollRef.current;
    if (!bubble || !viewport || typeof bubble.animate !== "function") {
      onOpeningMessageMotionEnd?.();
      return;
    }

    const { origin } = openingMessageMotion;
    const destination = bubble.getBoundingClientRect();
    const bounds = viewport.getBoundingClientRect();
    const latestVisibleStart = bounds.bottom - destination.height - 8;
    const startTop = origin.bottom <= bounds.top || origin.top >= bounds.bottom
      ? latestVisibleStart
      : Math.min(origin.top + 16, latestVisibleStart);
    const offsetX = origin.right - destination.right - 16;
    const offsetY = Math.max(0, startTop - destination.top);

    const animation = bubble.animate([
      { transform: `translate(${offsetX}px, ${offsetY}px)`, opacity: 0.75 },
      { transform: "translate(0, 0)", opacity: 1 },
    ], { duration: 420, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
    animation.onfinish = () => onOpeningMessageMotionEnd?.();
    return () => animation.cancel();
  }, [openingMessageMotion, onOpeningMessageMotionEnd]);

  useEffect(() => {
    const container = scrollRef.current;
    if (!container || !isNearBottom || openingMessageMotion) return;
    container.scrollTop = container.scrollHeight;
  }, [
    history.length,
    state.events.length,
    state.thoughtSections.length,
    state.streamingAnswer.length,
    state.phase,
    state.vizPhase,
    state.viz,
    isNearBottom,
    openingMessageMotion,
  ]);

  function handleScroll() {
    const container = scrollRef.current;
    if (!container) return;
    const distanceFromBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight;
    setIsNearBottom(distanceFromBottom < 80);
  }

  function scrollToBottom() {
    const container = scrollRef.current;
    if (!container) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    container.scrollTo({ top: container.scrollHeight, behavior: reduceMotion ? "instant" : "smooth" });
    setIsNearBottom(true);
  }

  function handleCopy(key: string, text: string) {
    copyTextSafe(text, () => {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
      }, 1500);
    });
  }

  function handleClarificationFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = customClarification.trim();
    if (!trimmed || busy) return;
    setSelectedClarification(trimmed);
    setCustomClarification("");
    onChooseClarification(trimmed);
  }

  const liveThoughtSections =
    state.thoughtSections.length > 0
      ? state.thoughtSections
      : deriveFallbackThoughts(state.events, busy && state.streamingAnswer.length === 0);
  const showLiveThought =
    (busy && state.streamingAnswer.length === 0) ||
    (liveThoughtSections.length > 0 &&
      (busy || state.phase === "waiting" || state.phase === "failed" || lastAssistantIndex < 0));
  const isThinking = busy && state.streamingAnswer.length === 0;

  const activeInspectorPayload = useMemo(
    () =>
      buildInspectorForTurn({
        turnId: state.runId ?? "active-run",
        title: formatDisplayTitle(state.viz?.title ?? lastUserTitle),
        events: state.events,
        answerDetail: state.answerDetail,
        rootCause: state.rootCause,
        viz: state.viz,
        streaming: true,
        resultPreview: state.viz?.resultPreview ?? state.answerDetail?.resultPreview,
        runId: state.runId,
        threadId: state.threadId,
      }),
    [buildInspectorForTurn, state, lastUserTitle],
  );

  const followUps = useMemo(
    () =>
      buildFollowUps(
        lastAssistantIndex >= 0 ? history[lastAssistantIndex] : undefined,
      ),
    [history, lastAssistantIndex],
  );

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="nao-scrollbar chat-gutter flex-1 overflow-y-auto"
        aria-live="polite"
      >
        <div className="chat-thread mx-auto flex w-full max-w-chat flex-col pt-6 pb-8">
          {history.map((message, index) => {
            const key = message.id ?? `${message.role}-${index}`;
            const timeLabel = formatTime(message.createdAt);

            if (message.role === "user") {
              return (
                <div key={key} data-message-role="user" className="group flex flex-col items-end gap-1">
                  <div
                    ref={openingMessageMotion?.messageId === key ? openingBubbleRef : undefined}
                    className="max-w-[85%] rounded-2xl rounded-br-md bg-muted/80 px-4 py-3 text-base wrap-anywhere whitespace-pre-wrap text-foreground"
                  >
                    {message.text}
                  </div>
                  <div className="flex items-center gap-1 text-xs text-muted-foreground transition-opacity pointer-fine:opacity-0 pointer-fine:focus-within:opacity-100 pointer-fine:group-hover:opacity-100">
                    {timeLabel && <span className="px-1 tabular-nums">{timeLabel}</span>}
                    <button
                      type="button"
                      onClick={() => handleCopy(key, message.text)}
                      aria-label="Sao chép câu hỏi"
                      className="keyboard-focus inline-flex min-h-11 items-center gap-1 rounded-md px-2 py-1 hover:bg-muted hover:text-foreground"
                    >
                      {copiedKey === key ? (
                        <Check className="size-3 text-success" aria-hidden="true" />
                      ) : (
                        <Copy className="size-3" aria-hidden="true" />
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={busy || waiting}
                      onClick={() => onResendPrompt(message.text)}
                      aria-label="Gửi lại câu hỏi"
                      className="keyboard-focus inline-flex min-h-11 items-center gap-1 rounded-md px-2 py-1 hover:bg-muted hover:text-foreground disabled:opacity-40"
                    >
                      <RotateCw className="size-3" aria-hidden="true" />
                      <span>Gửi lại</span>
                    </button>
                  </div>
                </div>
              );
            }

            const isLastAssistantMessage = index === lastAssistantIndex;
            const turnViz: ChatVizState | null =
              message.viz ?? (isLastAssistantMessage ? state.viz : null);
            const turnRootCause: ChatRootCauseState | null =
              message.rootCause ?? (isLastAssistantMessage ? state.rootCause : null);
            const turnPreview =
              message.resultPreview ??
              turnViz?.resultPreview ??
              (isLastAssistantMessage ? state.answerDetail?.resultPreview : undefined);
            const turnEvents =
              message.events && message.events.length > 0
                ? message.events
                : isLastAssistantMessage
                  ? state.events
                  : [];
            const turnAnswerDetail =
              message.answerDetail !== undefined
                ? message.answerDetail
                : isLastAssistantMessage
                  ? state.answerDetail
                  : null;
            const completedTurnEvent = [...turnEvents]
              .reverse()
              .find((event) => event.event === "completed");
            const turnCitations = Array.from(
              new Set([
                ...(message.citations ?? []),
                ...(turnAnswerDetail?.citations ?? []),
                ...(completedTurnEvent ? extractCitations(completedTurnEvent.data) : []),
              ]),
            );
            const precedingUser = history
              .slice(0, index)
              .reverse()
              .find((item) => item.role === "user");
            const turnPayload = buildInspectorForTurn({
              turnId: key,
              title: turnViz?.title ?? precedingUser?.text ?? "Kết quả phân tích",
              events: turnEvents,
              answerDetail: turnAnswerDetail,
              citations: turnCitations,
              rootCause: turnRootCause,
              viz: turnViz,
              resultPreview: turnPreview,
              runId: message.runId ?? (isLastAssistantMessage ? state.runId : null),
              threadId: message.threadId ?? (isLastAssistantMessage ? state.threadId : null),
            });
            const turnVisibleViz = hasDisplayableViz(turnViz, turnPreview) ? turnViz : null;
            const previewInContributionChart = Boolean(turnRootCause && !hasFalseRcaPremise(turnRootCause));
            const showPlainMarkdown =
              !turnRootCause ||
              (!turnRootCause.falsePremise &&
                message.text !== turnRootCause.answer?.finalReportMarkdown);
            const rawTurnThoughts =
              message.thoughtSections && message.thoughtSections.length > 0
                ? message.thoughtSections
                : isLastAssistantMessage
                  ? state.thoughtSections
                  : [];
            const turnThoughts =
              rawTurnThoughts.length > 0
                ? rawTurnThoughts
                : deriveFallbackThoughts(turnEvents, false);
            const renderTurnThought =
              turnThoughts.length > 0 && !(isLastAssistantMessage && showLiveThought);

            return (
              <article key={key} data-message-role="assistant" className="flex min-w-0 flex-col gap-3">
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="grid size-6 place-items-center rounded-lg bg-primary/10 text-primary">
                    <Sparkles className="size-3.5" aria-hidden="true" />
                  </span>
                  <strong className="font-semibold text-foreground">Trợ lý phân tích</strong>
                  {timeLabel && <span className="tabular-nums">{timeLabel}</span>}
                </div>

                {renderTurnThought && (
                  <ThoughtSummaryPanel
                    sections={turnThoughts}
                    thinking={false}
                  />
                )}

                {showPlainMarkdown && (
                  <div
                    className={cn(
                      "min-w-0 rounded-2xl border border-primary/20 border-l-[3px] border-l-primary bg-card/90 px-4 py-3 shadow-xs",
                      isLastAssistantMessage && "animate-rise",
                    )}
                  >
                    <SafeMarkdown
                      content={message.text}
                      className="text-base text-foreground"
                    />
                  </div>
                )}

                {turnRootCause ? (
                  <div className="space-y-3">
                    <RootCauseView
                      answer={turnRootCause.answer}
                      plan={turnRootCause.plan}
                      steps={turnRootCause.steps}
                      status={turnRootCause.status}
                      falsePremise={turnRootCause.falsePremise}
                      message={turnRootCause.message}
                      sql={turnRootCause.sql}
                      metricName={turnRootCause.metricName}
                      baselineVal={turnRootCause.baselineVal}
                      currentVal={turnRootCause.currentVal}
                      absDelta={turnRootCause.absDelta}
                      pctDelta={turnRootCause.pctDelta}
                      relativeChangePct={turnRootCause.relativeChangePct}
                      baselinePeriod={turnRootCause.baselinePeriod}
                      currentPeriod={turnRootCause.currentPeriod}
                      resultPreview={previewInContributionChart ? turnPreview : undefined}
                      previewRequest={previewRequest?.turnId === key ? previewRequest.revision : undefined}
                      activeEvidence={activeEvidence}
                      onClearEvidence={() => onSelectEvidence(null)}
                      headerAction={onOpenInspector && (
                        <OpenInspectorButton onClick={() => onOpenInspector(
                          turnPayload,
                          turnPayload.execution ? "execution" : turnPayload.viz ? "chart" : "sql",
                        )} />
                      )}
                      viz={
                        turnViz
                          ? {
                              title: turnViz.title,
                              report: turnViz.report,
                              openuiLang: turnViz.openuiLang,
                              streaming: false,
                            }
                          : null
                      }
                    />
                    {turnVisibleViz && (
                      <InsightPanel
                        report={turnVisibleViz.report}
                        resultPreview={turnPreview}
                        truncated={turnVisibleViz.truncated}
                        hidePreviewTable={previewInContributionChart}
                        activeEvidence={activeEvidence}
                        onSelectEvidence={(pointer) => {
                          if (pointer && previewInContributionChart && (turnPreview?.length ?? 0) > 0) {
                            setPreviewRequest((current) => ({ turnId: key, revision: (current?.revision ?? 0) + 1 }));
                          }
                          onSelectEvidence(pointer);
                        }}
                      />
                    )}
                  </div>
                ) : (
                  turnVisibleViz && (
                    <ChatInsightResult
                      viz={turnVisibleViz}
                      resultPreview={turnPreview}
                      activeEvidence={activeEvidence}
                      onSelectEvidence={onSelectEvidence}
                      onOpenInspector={onOpenInspector ? () => onOpenInspector(turnPayload, "chart") : undefined}
                    />
                  )
                )}

                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  {turnCitations.length > 0 && (
                    <div
                      className="flex w-full flex-wrap items-center gap-1.5 pb-1"
                      aria-label="Nguồn tham chiếu RAG"
                      data-testid="message-citations"
                    >
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
                        <BookOpen className="size-3.5 text-primary" aria-hidden="true" />
                        <span>Nguồn RAG:</span>
                      </span>
                      {turnCitations.map((citation) => (
                        <CitationLink
                          key={citation}
                          chunkId={citation}
                          className="keyboard-focus inline-flex items-center gap-1 rounded-full border border-border bg-card px-2.5 py-0.5 font-mono text-xs font-medium text-foreground transition-colors hover:border-primary/50 hover:bg-accent hover:text-accent-foreground"
                        >
                          {citation}
                        </CitationLink>
                      ))}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => handleCopy(key, message.text)}
                    aria-label="Sao chép câu trả lời"
                    className="keyboard-focus inline-flex min-h-11 items-center gap-2 rounded-lg px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    {copiedKey === key ? (
                      <>
                        <Check className="size-3.5 text-success" aria-hidden="true" />
                        <span>Đã sao chép</span>
                      </>
                    ) : (
                      <>
                        <Copy className="size-3.5" aria-hidden="true" />
                        <span>Sao chép</span>
                      </>
                    )}
                  </button>
                  <ExportAnswerMenu
                    answer={{
                      title: turnViz?.title ?? precedingUser?.text,
                      question: precedingUser?.text,
                      text: message.text,
                      createdAt: message.createdAt,
                      viz: turnViz,
                      rootCause: turnRootCause,
                      resultPreview: turnPreview,
                      answerDetail: turnAnswerDetail,
                    }}
                  />
                </div>
              </article>
            );
          })}

          {showLiveThought && (
            <ThoughtSummaryPanel
              sections={liveThoughtSections}
              thinking={isThinking}
            />
          )}

          {busy && (state.streamingAnswer.length > 0 || state.vizPhase !== "idle") && (
            <article
              className="flex min-w-0 flex-col gap-2"
              data-testid="streaming-answer"
            >
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span className="grid size-6 place-items-center rounded-lg bg-primary/10 text-primary">
                  <Sparkles className="size-3.5" aria-hidden="true" />
                </span>
                <strong className="font-semibold text-foreground">Trợ lý phân tích</strong>
              </div>
              {state.streamingAnswer.length > 0 && (
                <div className="min-w-0 rounded-2xl border border-primary/25 border-l-[3px] border-l-primary bg-card/90 px-4 py-3 shadow-xs">
                  <SafeMarkdown
                    content={state.streamingAnswer}
                    className="text-base text-foreground"
                  />
                  {state.vizPhase === "idle" && (
                    <span
                      aria-hidden="true"
                      className="ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 animate-pulse rounded-xs bg-primary/75"
                    />
                  )}
                </div>
              )}
              {(state.vizPhase === "creating" || state.vizPhase === "cancelling") && (
                <div
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/25 bg-card/80 px-4 py-3 text-xs"
                  data-testid="viz-creating-panel"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
                      <BarChart3 className="size-4 animate-pulse" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="m-0 font-medium text-foreground">
                        {state.vizPhase === "cancelling"
                          ? "Đang dừng tạo biểu đồ để hiển thị bảng dữ liệu..."
                          : "Đang tạo biểu đồ trực quan..."}
                      </p>
                      <p className="m-0 text-xs text-muted-foreground">
                        Bước dựng biểu đồ không giới hạn thời gian; bạn có thể dừng bất cứ lúc nào để xem bảng dữ liệu thô.
                      </p>
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="small"
                    disabled={state.vizPhase === "cancelling"}
                    data-testid="cancel-viz-btn"
                    iconLeft={<Square className="size-3 fill-current" aria-hidden="true" />}
                    onClick={() => onCancelViz?.()}
                  >
                    {state.vizPhase === "cancelling"
                      ? "Đang dừng..."
                      : "Dừng & xem bảng dữ liệu"}
                  </Button>
                </div>
              )}
            </article>
          )}

          {busy && hasDisplayableViz(state.viz, state.answerDetail?.resultPreview) && (
            <div
              className="flex min-w-0 flex-col gap-3 rounded-xl border border-primary/25 bg-card/70 p-3"
              data-testid="streaming-viz-turn"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs">
                  <span className="grid size-6 place-items-center rounded-lg bg-primary/10 text-primary">
                    <Sparkles className="size-3.5" aria-hidden="true" />
                  </span>
                  <strong className="font-semibold text-foreground">Trợ lý phân tích</strong>
                  <Tag size="sm" variant="info" text="Đang dựng biểu đồ" />
                </div>
                {onOpenInspector && (
                  <OpenInspectorButton onClick={() => onOpenInspector(activeInspectorPayload, "chart")} />
                )}
              </div>
              <InsightChart
                title={formatDisplayTitle(state.viz.title)}
                report={state.viz.report}
                lang={state.viz.openuiLang}
                streaming={true}
              />
              <InsightPanel
                report={state.viz.report}
                resultPreview={state.viz.resultPreview ?? state.answerDetail?.resultPreview}
                truncated={state.viz.truncated}
                activeEvidence={activeEvidence}
                onSelectEvidence={onSelectEvidence}
              />
            </div>
          )}

          {state.clarification && (waiting || state.phase === "failed" || busy) && (
            <Card variant="card" width="full" className="gap-3 border border-primary/30 p-4">
              <Callout
                variant="info"
                title="Cần làm rõ trước khi truy vấn"
                description={formatClarificationQuestion(state.clarification.question)}
              />
              <div className="flex flex-wrap gap-2">
                {state.clarification.options.map((option) => {
                  const isSelected = selectedClarification === option;
                  return (
                    <Button
                      key={option}
                      type="button"
                      variant="secondary"
                      size="small"
                      disabled={busy}
                      aria-pressed={isSelected}
                      iconLeft={isSelected ? <Check className="size-3.5" aria-hidden="true" /> : undefined}
                      className={cn(
                        isSelected &&
                          "border-primary! bg-primary/15! text-primary! font-semibold opacity-100!",
                      )}
                      onClick={() => {
                        setSelectedClarification(option);
                        onChooseClarification(option);
                      }}
                    >
                      {formatClarificationOption(option)}
                    </Button>
                  );
                })}
              </div>
              <form
                onSubmit={handleClarificationFormSubmit}
                className="flex flex-wrap items-center gap-2 border-t border-border/70 pt-3"
              >
                <Input
                  size="small"
                  value={customClarification}
                  disabled={busy}
                  onChange={(event) => setCustomClarification(event.target.value)}
                  placeholder={
                    state.clarification.field === "timeRange"
                      ? "Hoặc nhập khoảng thời gian khác (vd: cả năm 2026, tháng 8/2026, toàn bộ)..."
                      : "Hoặc nhập nội dung làm rõ khác..."
                  }
                  aria-label="Phản hồi làm rõ tùy chỉnh"
                  className="min-w-0 flex-[1_1_12rem]"
                />
                <Button
                  type="submit"
                  variant="primary"
                  size="small"
                  disabled={busy || !customClarification.trim()}
                  iconLeft={<Send className="size-3" aria-hidden="true" />}
                >
                  Gửi phản hồi
                </Button>
              </form>
            </Card>
          )}

          {state.planReview && (waiting || state.phase === "failed" || busy) && (
            <PlanReviewPanel
              plan={state.planReview.plan}
              runId={state.runId}
              threadId={state.threadId}
              checkpointId={state.planReview.checkpointId}
              asOf={state.planReview.asOf}
              busy={busy}
              conflictError={state.conflictError}
              error={state.errorCode === "INVALID_PARAMS" ? state.error : null}
              onResume={onResumePlan}
            />
          )}

          {state.operationApproval && (waiting || state.phase === "failed" || busy) && (
            <Card
              variant="card"
              width="full"
              className="gap-3 border border-primary/30 p-4 text-xs"
              data-testid="operation-approval-panel"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Tag
                  variant="warning"
                  size="sm"
                  icon={<ShieldCheck className="size-3" aria-hidden="true" />}
                  text={
                    state.operationApproval.action === "confirm_large_query"
                      ? "Cảnh báo truy vấn dữ liệu lớn"
                      : "Phê duyệt thao tác trong phiên"
                  }
                />
                <Tag
                  variant="neutral"
                  size="sm"
                  text={
                    state.operationApproval.action === "confirm_large_query"
                      ? "Có thể mất nhiều thời gian"
                      : state.operationApproval.action
                  }
                />
              </div>

              <Callout
                variant="warning"
                title={
                  state.operationApproval.action === "confirm_large_query"
                    ? "Truy vấn dữ liệu lớn — có thể mất nhiều thời gian"
                    : "Cần phê duyệt trước khi thực thi"
                }
                description={
                  state.operationApproval.reason ??
                  `Hệ thống yêu cầu bạn xác nhận trước khi thực thi thao tác '${state.operationApproval.action}'.`
                }
              />

              {state.operationApproval.sql && (
                <pre className="m-0 overflow-x-auto rounded-lg border border-border bg-muted/50 p-3 font-mono text-xs text-foreground">
                  <code>{state.operationApproval.sql}</code>
                </pre>
              )}

              {state.conflictError && (
                <Callout
                  variant="warning"
                  role="alert"
                  title="Xung đột trạng thái (409 Conflict)"
                  description={state.conflictError}
                />
              )}

              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/70 pt-3">
                <Button
                  type="button"
                  variant="tertiary"
                  buttonType="destructive"
                  size="small"
                  disabled={busy}
                  data-testid="operation-reject-btn"
                  iconLeft={<XCircle className="size-3.5" aria-hidden="true" />}
                  onClick={() => onResumeApproval?.("reject")}
                >
                  Từ chối
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="small"
                  disabled={busy}
                  data-testid="operation-approve-btn"
                  iconLeft={<Check className="size-3.5" aria-hidden="true" />}
                  onClick={() => onResumeApproval?.("approve")}
                >
                  Phê duyệt &amp; Thực thi
                </Button>
              </div>
            </Card>
          )}

          {state.error && !(state.conflictError && (state.planReview || state.operationApproval)) &&
            !(state.errorCode === "INVALID_PARAMS" && state.planReview) && (
            <Callout
              variant="danger"
              role="alert"
              title="Không thể hoàn tất yêu cầu"
              description={
                <div className="space-y-2">
                  <p className="m-0">{state.error}</p>
                  {state.errorRetryable && onRetryLast && (
                    <div>
                      <Button
                        type="button"
                        variant="secondary"
                        size="small"
                        onClick={onRetryLast}
                        iconLeft={<RotateCw className="size-3" aria-hidden="true" />}
                      >
                        Thử lại
                      </Button>
                    </div>
                  )}
                </div>
              }
            />
          )}

          {state.phase === "completed" && !busy && history.length > 0 && (
            <div>
              <FollowUpBlock className="stagger-children">
                {followUps.map((prompt) => (
                  <FollowUpItem
                    key={prompt}
                    type="button"
                    text={prompt}
                    icon={<CornerDownRight className="size-3.5" aria-hidden="true" />}
                    onClick={() => onSelectFollowUp(prompt)}
                  />
                ))}
              </FollowUpBlock>
            </div>
          )}
        </div>
      </div>

      {!isNearBottom && (
        <button
          type="button"
          onClick={scrollToBottom}
          aria-label="Cuộn xuống cuối cuộc trò chuyện"
          className="keyboard-focus absolute bottom-4 left-1/2 z-20 inline-flex min-h-11 -translate-x-1/2 items-center gap-2 rounded-full border border-border bg-card px-3 py-2 text-xs font-medium text-foreground shadow-md motion-safe:transition-transform motion-safe:hover:scale-105"
        >
          <ChevronDown className="size-3.5" aria-hidden="true" />
          <span>Xuống cuối</span>
        </button>
      )}
    </div>
  );
}
