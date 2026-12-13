import type { ApprovalMode } from "@shared/contracts";
import { ArrowUpRight, BarChart3, GitBranch, Layers3, ListChecks, MessageSquare, TrendingUp } from "lucide-react";
import type { RefObject } from "react";
import { ChatComposer } from "@/components/chat/ChatComposer";

export interface EmptyChatHomeProps {
  approvalMode?: ApprovalMode;
  onApprovalModeChange?: (mode: ApprovalMode) => void;
  question: string;
  onQuestionChange: (value: string) => void;
  onSubmit: () => void;
  onSelectSuggestion: (prompt: string, autoSubmit?: boolean) => void;
  busy: boolean;
  waiting: boolean;
  textareaRef?: RefObject<HTMLTextAreaElement>;
}

const DEFAULT_SUGGESTIONS = [
  { icon: ListChecks, prompt: "Số lượng đơn hàng theo trạng thái là bao nhiêu?" },
  { icon: TrendingUp, prompt: "So sánh tổng doanh thu thuần giữa các khu vực Bắc, Trung, Nam theo tháng?" },
  { icon: GitBranch, prompt: "Vì sao doanh thu thuần tháng 9/2026 giảm so với tháng 8/2026?" },
  { icon: Layers3, prompt: "Top 5 ngành hàng có giá trị đơn hàng cao nhất và tỷ lệ hoàn trả tương ứng?" },
];

const STARTERS = [
  {
    id: "average-order-value",
    icon: BarChart3,
    title: "Giá trị đơn hàng trung bình",
    starter: "Giá trị đơn hàng trung bình trong tháng gần nhất là bao nhiêu?",
  },
  {
    id: "multiturn",
    icon: MessageSquare,
    title: "So sánh kênh bán hàng",
    starter: "So sánh doanh thu và số đơn hàng theo kênh bán hàng trong tháng gần nhất?",
  },
];

export function EmptyChatHome({
  approvalMode,
  onApprovalModeChange,
  question,
  onQuestionChange,
  onSubmit,
  onSelectSuggestion,
  busy,
  waiting,
  textareaRef,
}: EmptyChatHomeProps) {
  return (
    <div className="nao-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto chat-gutter py-6 sm:py-8">
      <div className="mx-auto my-auto flex w-full max-w-chat flex-col gap-6">
        <h1 className="mx-auto max-w-[22ch] text-center font-display text-2xl font-semibold text-balance @lg:text-3xl">
          Bạn muốn phân tích dữ liệu gì?
        </h1>

        <ChatComposer
          value={question}
          onChange={onQuestionChange}
          onSubmit={onSubmit}
          approvalMode={approvalMode}
          onApprovalModeChange={onApprovalModeChange}
          busy={busy}
          waiting={waiting}
          docked={false}
          textareaRef={textareaRef}
        />

        <section className="flex flex-col gap-4 @lg:gap-6" aria-labelledby="chat-suggestions-heading">
          <h2 id="chat-suggestions-heading" className="text-xl font-semibold text-foreground">
            Gợi ý gửi ngay
          </h2>
          <div className="grid gap-3 @lg:grid-cols-2">
            {DEFAULT_SUGGESTIONS.map(({ icon: Icon, prompt }) => (
              <button
                key={prompt}
                type="button"
                disabled={busy || waiting}
                onClick={() => onSelectSuggestion(prompt, true)}
                className="keyboard-focus group flex min-w-0 items-center gap-3 rounded-3xl border border-border bg-card px-4 py-3 text-left text-sm font-medium text-card-foreground transition-colors enabled:hover:border-input enabled:hover:bg-muted motion-reduce:transition-none"
              >
                <span className="grid size-10 shrink-0 place-items-center rounded-full bg-accent text-primary">
                  <Icon className="size-4.5" aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1 wrap-anywhere">{prompt}</span>
                <ArrowUpRight
                  className="size-4 shrink-0 text-muted-foreground group-hover:text-primary"
                  aria-hidden="true"
                />
              </button>
            ))}
          </div>
        </section>

        <section className="flex flex-col gap-4 border-t border-border pt-4 @lg:gap-6" aria-labelledby="chat-starters-heading">
          <h2 id="chat-starters-heading" className="text-xl font-semibold text-foreground">
            Điền để chỉnh
          </h2>
          <div className="flex flex-wrap gap-2">
            {STARTERS.map(({ id, icon: Icon, title, starter }) => (
              <button
                key={id}
                type="button"
                disabled={busy || waiting}
                onClick={() => onSelectSuggestion(starter, false)}
                className="keyboard-focus inline-flex min-h-11 items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-medium text-card-foreground transition-colors enabled:hover:bg-muted motion-reduce:transition-none"
              >
                <Icon className="size-4 shrink-0 text-primary" aria-hidden="true" />
                {title}
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
