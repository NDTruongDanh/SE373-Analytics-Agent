import { Tag } from "@openuidev/react-ui";
import type { ApprovalMode } from "@shared/contracts";
import { ArrowUp, GitCommitHorizontal, ShieldCheck, Square, Zap } from "lucide-react";
import { useEffect, useId, useState, type FormEvent, type KeyboardEvent, type RefObject } from "react";
import type { VizPhase } from "@/chat";
import { cn } from "@/lib/utils";

export interface ChatComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onStop?: () => void;
  vizPhase?: VizPhase;
  approvalMode?: ApprovalMode;
  onApprovalModeChange?: (mode: ApprovalMode) => void;
  threadId?: string | null;
  busy: boolean;
  waiting: boolean;
  docked?: boolean;
  textareaRef?: RefObject<HTMLTextAreaElement>;
  placeholder?: string;
}

export function ChatComposer({
  value,
  onChange,
  onSubmit,
  onStop,
  vizPhase = "idle",
  approvalMode = "default",
  onApprovalModeChange,
  threadId,
  busy,
  waiting,
  docked = false,
  textareaRef,
  placeholder = "Hỏi bất cứ điều gì về dữ liệu của bạn...",
}: ChatComposerProps) {
  const [focused, setFocused] = useState(false);
  const gradientId = useId();
  const disabled = busy || waiting;
  const canSubmit = value.trim().length > 0 && !disabled;

  useEffect(() => {
    const el = textareaRef?.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 176)}px`;
  }, [value, textareaRef]);

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    onSubmit();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }

  return (
    <div
      className={cn(
        "w-full",
        docked &&
          "sticky bottom-0 z-10 bg-gradient-to-t from-background via-background via-70% to-transparent px-4 pt-6 pb-3",
      )}
    >
      <div className="mx-auto w-full max-w-3xl">
        <form
          onSubmit={handleFormSubmit}
          className={cn(
            "relative rounded-2xl bg-card shadow-xs transition-all duration-200",
            focused ? "shadow-sm" : "",
          )}
        >
          <svg
            aria-hidden="true"
            className="pointer-events-none absolute -inset-px size-[calc(100%+2px)] overflow-visible rounded-2xl"
          >
            <defs>
              <linearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="100%">
                <stop
                  offset="0%"
                  stopColor={focused ? "#522bff" : "currentColor"}
                />
                <stop
                  offset="55%"
                  stopColor={focused ? "#7c5cff" : "currentColor"}
                />
                <stop
                  offset="100%"
                  stopColor={focused ? "#4f46e5" : "currentColor"}
                />
              </linearGradient>
            </defs>
            <rect
              x="0.5"
              y="0.5"
              width="calc(100% - 1px)"
              height="calc(100% - 1px)"
              rx="16"
              ry="16"
              fill="none"
              stroke={`url(#${gradientId})`}
              strokeWidth={focused ? 1.5 : 1}
              className={cn(
                "text-border transition-opacity duration-200",
                focused ? "opacity-100" : "opacity-60",
              )}
            />
          </svg>

          <label className="sr-only" htmlFor="question">
            Câu hỏi
          </label>
          <textarea
            id="question"
            ref={textareaRef}
            rows={docked ? 1 : 2}
            placeholder={placeholder}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={handleKeyDown}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            disabled={disabled}
            className="block max-h-44 min-h-[48px] w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-sm leading-relaxed text-foreground placeholder:text-muted-foreground/75 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
          />

          <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-1 pb-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {onApprovalModeChange && (
                <div
                  role="group"
                  aria-label="Chế độ phê duyệt"
                  className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5 text-[11px]"
                >
                  <button
                    type="button"
                    disabled={disabled}
                    aria-pressed={approvalMode === "default"}
                    onClick={() => onApprovalModeChange("default")}
                    title="Mặc định: luôn yêu cầu phê duyệt trong khung chat trước khi thực thi thao tác"
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors disabled:opacity-50",
                      approvalMode === "default"
                        ? "bg-card text-foreground shadow-2xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <ShieldCheck className="size-3" aria-hidden="true" />
                    <span>Mặc định</span>
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    aria-pressed={approvalMode === "yolo"}
                    onClick={() => onApprovalModeChange("yolo")}
                    title="YOLO: tự động thực thi thao tác không cần xin phép"
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors disabled:opacity-50",
                      approvalMode === "yolo"
                        ? "bg-amber-500/15 text-amber-700 shadow-2xs dark:text-amber-300"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Zap className="size-3" aria-hidden="true" />
                    <span>YOLO</span>
                  </button>
                </div>
              )}
              {threadId && (
                <Tag
                  size="sm"
                  variant="info"
                  icon={<GitCommitHorizontal className="size-3" aria-hidden="true" />}
                  text="Đa lượt"
                />
              )}
              {waiting && <Tag size="sm" variant="warning" text="Đang chờ xác nhận" />}
            </div>

            <div className="flex items-center gap-2">
              <span className="hidden text-[11px] text-muted-foreground sm:inline">
                Enter để gửi · Shift+Enter xuống dòng
              </span>
              {busy && onStop && (
                <button
                  type="button"
                  onClick={onStop}
                  disabled={vizPhase === "cancelling"}
                  aria-label={
                    vizPhase === "creating"
                      ? "Dừng tạo biểu đồ"
                      : vizPhase === "cancelling"
                        ? "Đang dừng tạo biểu đồ"
                        : "Dừng phân tích"
                  }
                  title={
                    vizPhase === "creating"
                      ? "Dừng tạo biểu đồ để xem bảng dữ liệu"
                      : undefined
                  }
                  className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-border bg-secondary px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:pointer-events-none disabled:opacity-50"
                >
                  <Square className="size-3 fill-current" aria-hidden="true" />
                  <span>
                    {vizPhase === "creating"
                      ? "Dừng biểu đồ"
                      : vizPhase === "cancelling"
                        ? "Đang dừng..."
                        : "Dừng"}
                  </span>
                </button>
              )}
              <button
                type="submit"
                disabled={!canSubmit}
                aria-label="Gửi câu hỏi"
                className={cn(
                  "nao-brand-gradient inline-flex h-8 items-center gap-1.5 rounded-xl px-3 text-xs font-medium text-white shadow-xs transition-all",
                  "hover:brightness-110",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                  "disabled:pointer-events-none disabled:opacity-40",
                )}
              >
                <ArrowUp className="size-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Gửi</span>
              </button>
            </div>
          </div>
        </form>
        {docked && (
          <p className="mt-2 text-center text-[11px] text-muted-foreground/80">
            Kết quả được kiểm chứng qua chính sách truy cập read-only và bảo vệ dữ liệu nhạy cảm.
          </p>
        )}
      </div>
    </div>
  );
}
