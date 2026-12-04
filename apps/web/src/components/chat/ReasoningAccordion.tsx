import {
  DotMatrixLoader,
  ErrorGlyph,
  Tag,
  TerminalGlyph,
  ThinkingGlyph,
} from "@openuidev/react-ui";
import type { SseEventName, SseProgressEvent } from "@shared/contracts";
import { ChevronRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { describeSseEvent } from "@/chat";
import { cn } from "@/lib/utils";

const SHORT_LIVE_LABELS: Record<SseEventName, string> = {
  intent_parsed: "Đang phân tích câu hỏi…",
  schema_retrieved: "Đang tra cứu nguồn dữ liệu…",
  sql_generated: "Đang chuẩn bị truy vấn SQL…",
  sql_repaired: "Đang tối ưu truy vấn SQL…",
  query_running: "Đang thực thi truy vấn…",
  viz: "Đang dựng biểu đồ…",
  thought_summary: "Đang suy luận…",
  answer_delta: "Đang viết câu trả lời…",
  interrupt_waiting: "Đang chờ xác nhận…",
  completed: "Đã hoàn tất",
  failed: "Gặp sự cố khi xử lý",
};

export interface ReasoningAccordionProps {
  events: SseProgressEvent[];
  streaming: boolean;
  failed?: boolean;
  isLatest?: boolean;
}

export function ReasoningAccordion({
  events,
  streaming,
  failed = false,
  isLatest = true,
}: ReasoningAccordionProps) {
  const [isOpen, setIsOpen] = useState<boolean>(streaming || failed);
  const prevStreamingRef = useRef<boolean>(streaming);
  const prevFailedRef = useRef<boolean>(failed);

  useEffect(() => {
    const wasStreaming = prevStreamingRef.current;
    const wasFailed = prevFailedRef.current;
    prevStreamingRef.current = streaming;
    prevFailedRef.current = failed;

    if ((!wasStreaming && streaming) || (!wasFailed && failed)) {
      setIsOpen(true);
    } else if (wasStreaming && !streaming && !failed) {
      setIsOpen(false);
    }
  }, [streaming, failed]);

  const described = useMemo(() => events.map((event) => ({ event, ...describeSseEvent(event) })), [events]);

  const summaryMeta = useMemo(() => {
    const tableSet = new Set<string>();
    let statementType: string | undefined;
    for (const item of described) {
      for (const table of item.tables) tableSet.add(table);
      if (item.statementType) statementType = item.statementType;
    }
    return { tableCount: tableSet.size, statementType };
  }, [described]);

  const latestItem = described[described.length - 1];
  const liveLabel = streaming
    ? latestItem
      ? SHORT_LIVE_LABELS[latestItem.event.event]
      : "Đang khởi tạo phiên phân tích…"
    : failed
      ? "Quá trình phân tích gặp sự cố"
      : `${events.length} bước đã thực thi`;

  return (
    <details
      open={isOpen}
      onToggle={(event) => setIsOpen(event.currentTarget.open)}
      className="group my-1 rounded-xl border border-border/70 bg-muted/25 px-3 py-2 text-xs transition-colors open:bg-muted/35"
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 select-none [&::-webkit-details-marker]:hidden">
        <div className="flex min-w-0 items-center gap-2">
          <ChevronRight
            className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-open:rotate-90"
            strokeWidth={2.5}
            aria-hidden="true"
          />
          <span className="flex shrink-0 items-center text-primary">
            {streaming ? (
              <ThinkingGlyph size={15} animate strokeWidth={1.8} />
            ) : failed ? (
              <ErrorGlyph size={15} animate={false} strokeWidth={1.8} />
            ) : (
              <TerminalGlyph size={15} animate={false} strokeWidth={1.8} />
            )}
          </span>
          <span className="shrink-0 text-[11px] font-semibold tracking-wider text-muted-foreground">
            {isLatest ? "TIẾN TRÌNH PHÂN TÍCH" : "TIẾN TRÌNH LƯỢT NÀY"}
          </span>
          <span className="text-muted-foreground/50" aria-hidden="true">
            ·
          </span>
          <span
            className={cn(
              "truncate text-xs",
              streaming ? "text-shimmer font-medium text-foreground" : "text-muted-foreground tabular-nums",
            )}
          >
            {liveLabel}
          </span>
          {streaming && (
            <span className="shrink-0">
              <DotMatrixLoader variant="compact" size={14} />
            </span>
          )}
        </div>

        <div className="hidden shrink-0 items-center gap-1.5 sm:flex">
          {summaryMeta.tableCount > 0 && (
            <Tag size="sm" variant="neutral" text={`${summaryMeta.tableCount} bảng`} />
          )}
          {summaryMeta.statementType && (
            <Tag size="sm" variant="info" text={summaryMeta.statementType} />
          )}
        </div>
      </summary>

      <div className="mt-2.5 ml-1.5 border-l border-border pl-4">
        {streaming && events.length === 0 && (
          <p className="m-0 py-1 text-xs text-muted-foreground">Đang kết nối máy chủ…</p>
        )}
        <ol className="m-0 list-none space-y-2 p-0">
          {described.map(({ event, label, tables, statementType, attempt }, index) => {
            const isLastStep = index === described.length - 1;
            const dotClass =
              event.event === "failed"
                ? "bg-destructive"
                : event.event === "completed"
                  ? "bg-emerald-500"
                  : event.event === "interrupt_waiting"
                    ? "bg-amber-500"
                    : streaming && isLastStep
                      ? "bg-primary animate-pulse"
                      : "bg-muted-foreground/45";

            return (
              <li key={`${event.event}-${index}`} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                <span className={cn("size-1.5 shrink-0 rounded-full", dotClass)} aria-hidden="true" />
                <span className="text-foreground/90">{label}</span>
                {tables.length > 0 && (
                  <Tag size="sm" variant="neutral" text={`Bảng: ${tables.join(", ")}`} />
                )}
                {statementType && <Tag size="sm" variant="info" text={statementType} />}
                {attempt !== undefined && (
                  <Tag size="sm" variant="warning" text={`Sửa lần ${attempt}`} />
                )}
              </li>
            );
          })}
        </ol>
      </div>
    </details>
  );
}
