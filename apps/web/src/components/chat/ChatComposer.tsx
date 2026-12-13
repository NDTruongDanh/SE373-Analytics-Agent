import { Tag } from "@openuidev/react-ui";
import type { ApprovalMode } from "@shared/contracts";
import { ArrowUp, GitCommitHorizontal, ShieldCheck, Square, Zap } from "lucide-react";
import { useEffect, type FormEvent, type KeyboardEvent, type RefObject } from "react";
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
          "shrink-0 px-4 pt-4 pb-3",
      )}
    >
      <div className="mx-auto w-full max-w-3xl">
        <form
          onSubmit={handleFormSubmit}
          className="rounded-3xl border border-input bg-card focus-within:border-primary"
        >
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
            disabled={disabled}
            className={cn(
              "keyboard-focus block max-h-44 w-full resize-none rounded-t-3xl bg-card px-5 pt-4 pb-2 text-base leading-relaxed text-card-foreground placeholder:text-muted-foreground focus-visible:-outline-offset-2 disabled:cursor-not-allowed disabled:opacity-60",
              docked ? "min-h-12" : "min-h-22",
            )}
          />

          <div className="mx-4 flex flex-wrap items-center justify-between gap-2 border-t border-border py-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {onApprovalModeChange && (
                <div
                  role="group"
                  aria-label="Chế độ phê duyệt"
                  className="inline-flex items-center rounded-full border border-border bg-muted p-0.5 text-xs"
                >
                  <button
                    type="button"
                    disabled={disabled}
                    aria-pressed={approvalMode === "default"}
                    onClick={() => onApprovalModeChange("default")}
                    title="Mặc định: luôn yêu cầu phê duyệt trong khung chat trước khi thực thi thao tác"
                    className={cn(
                      "keyboard-focus inline-flex min-h-8 items-center gap-1 rounded-full px-2.5 font-medium transition-colors disabled:opacity-50 motion-reduce:transition-none",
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
                      "keyboard-focus inline-flex min-h-8 items-center gap-1 rounded-full px-2.5 font-medium transition-colors disabled:opacity-50 motion-reduce:transition-none",
                      approvalMode === "yolo"
                        ? "bg-warning-surface text-warning shadow-2xs"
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

            <div className="ml-auto flex items-center gap-2">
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
                  className="keyboard-focus inline-flex h-10 items-center gap-1.5 rounded-full border border-input bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none"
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
                  "keyboard-focus inline-flex h-10 min-w-10 items-center justify-center gap-1.5 rounded-full bg-primary px-3.5 text-xs font-semibold text-primary-foreground transition-colors motion-reduce:transition-none",
                  "enabled:hover:bg-primary-hover enabled:active:bg-primary-active",
                  "disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100",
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
