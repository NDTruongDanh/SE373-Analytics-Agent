/* Lucian UX/UI AI Prompt Box · MIT License (c) 2026 Seokwoooo */
import { Tag } from "@openuidev/react-ui";
import type { ApprovalMode } from "@shared/contracts";
import { ArrowUp, ShieldCheck, Square, Zap } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from "react";
import type { VizPhase } from "@/chat";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import "./ChatComposer.css";

export interface ChatComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onStop?: () => void;
  vizPhase?: VizPhase;
  approvalMode?: ApprovalMode;
  onApprovalModeChange?: (mode: ApprovalMode) => void;
  threadId?: string | null;
  promptHistory?: readonly string[];
  busy: boolean;
  waiting: boolean;
  docked?: boolean;
  textareaRef?: RefObject<HTMLTextAreaElement>;
  placeholder?: string;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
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
  promptHistory,
  busy,
  waiting,
  docked = false,
  textareaRef,
  placeholder = "Hỏi bất cứ điều gì về dữ liệu của bạn...",
}: ChatComposerProps) {
  const disabled = busy || waiting;
  const canSubmit = value.trim().length > 0 && !disabled;

  const rootRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const internalTaRef = useRef<HTMLTextAreaElement | null>(null);
  const sendBtnRef = useRef<HTMLButtonElement>(null);
  const wasReadyRef = useRef(false);
  const wasBusyRef = useRef(busy);
  const historyCursor = useRef<{ index: number; draft: string } | null>(null);

  useEffect(() => {
    historyCursor.current = null;
  }, [promptHistory, threadId]);

  const setTaRef = useCallback(
    (node: HTMLTextAreaElement | null) => {
      internalTaRef.current = node;
      if (textareaRef) {
        (textareaRef as { current: HTMLTextAreaElement | null }).current = node;
      }
    },
    [textareaRef],
  );

  const bumpSend = useCallback((scale: number) => {
    const btn = sendBtnRef.current;
    if (!btn || typeof btn.animate !== "function" || prefersReducedMotion()) return;
    btn.animate(
      [
        { transform: "scale(1)" },
        { transform: `scale(${scale})`, offset: 0.35 },
        { transform: "scale(1.06)", offset: 0.7 },
        { transform: "scale(1)" },
      ],
      { duration: 460, easing: "ease-out" },
    );
  }, []);

  const flyText = useCallback((text: string) => {
    const root = rootRef.current;
    const box = formRef.current;
    const ta = internalTaRef.current;
    if (!root || !box || !ta || typeof document === "undefined" || prefersReducedMotion()) return;
    const fly = document.createElement("div");
    fly.className = "u452-fly";
    fly.textContent = text;
    fly.style.left = `${box.offsetLeft + ta.offsetLeft + 20}px`;
    fly.style.top = `${box.offsetTop + ta.offsetTop + 16}px`;
    fly.style.width = `${Math.max(0, ta.clientWidth - 40)}px`;
    if (typeof fly.animate !== "function") return;
    root.appendChild(fly);
    const anim = fly.animate(
      [
        { opacity: 1, transform: "none", filter: "blur(0)" },
        { opacity: 0, transform: "translateY(-22px) scale(.97)", filter: "blur(3px)" },
      ],
      { duration: 420, easing: "cubic-bezier(.3,.6,.3,1)", fill: "forwards" },
    );
    anim.onfinish = () => fly.remove();
  }, []);

  useEffect(() => {
    const el = internalTaRef.current;
    if (!el) return;
    const prevHeight = el.offsetHeight;
    el.style.transition = "none";
    el.style.height = "auto";
    const nextHeight = Math.min(el.scrollHeight, 176);
    el.style.height = `${prevHeight}px`;
    void el.offsetHeight;
    el.style.transition = "";
    el.style.height = `${nextHeight}px`;
  }, [value]);

  useEffect(() => {
    const ready = value.trim().length > 0;
    if (ready && !wasReadyRef.current && !busy) {
      bumpSend(0.86);
    }
    wasReadyRef.current = ready;
  }, [value, busy, bumpSend]);

  useEffect(() => {
    if (wasBusyRef.current && !busy) {
      bumpSend(0.9);
    }
    wasBusyRef.current = busy;
  }, [busy, bumpSend]);

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    flyText(value);
    bumpSend(0.82);
    onSubmit();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    } else if (event.key === "Escape" && busy && onStop) {
      event.preventDefault();
      event.stopPropagation();
      onStop();
    } else if (
      !disabled &&
      (event.key === "ArrowUp" || event.key === "ArrowDown") &&
      !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
      promptHistory?.length
    ) {
      const { selectionStart, selectionEnd } = event.currentTarget;
      if (selectionStart !== selectionEnd) return;

      const cursor = historyCursor.current;
      const position = cursor && promptHistory[cursor.index] === value ? cursor : null;
      const up = event.key === "ArrowUp";
      const browsingAtEnd = position && selectionStart === value.length;
      if (!browsingAtEnd && (up ? value.slice(0, selectionStart) : value.slice(selectionStart)).includes("\n")) return;
      if (!position && !up) return;

      event.preventDefault();
      const index = (position?.index ?? promptHistory.length) + (up ? -1 : 1);
      if (index < 0) return;
      const draft = position?.draft ?? value;
      if (index >= promptHistory.length) {
        historyCursor.current = null;
        onChange(draft);
      } else {
        historyCursor.current = { index, draft };
        onChange(promptHistory[index]!);
      }
    }
  }

  function handleBoxMouseDown(event: MouseEvent<HTMLFormElement>) {
    if (event.target === formRef.current) {
      event.preventDefault();
      internalTaRef.current?.focus({ preventScroll: true });
    }
  }

  return (
    <div
      className={cn(
        "w-full",
        docked && "chat-gutter chat-dock shrink-0 pt-4",
      )}
    >
      <div
        ref={rootRef}
        className={cn("u452 mx-auto flex w-full max-w-chat flex-col gap-2", busy && "is-gen")}
      >
        <form
          ref={formRef}
          onSubmit={handleFormSubmit}
          onMouseDown={handleBoxMouseDown}
          className="u452-box flex flex-col rounded-3xl bg-card px-4"
        >
          <i className="u452-glow" aria-hidden="true" />
          <label className="sr-only" htmlFor="question">
            Câu hỏi
          </label>
          <textarea
            id="question"
            ref={setTaRef}
            rows={docked ? 1 : 2}
            placeholder={placeholder}
            value={value}
            onChange={(event) => {
              historyCursor.current = null;
              onChange(event.target.value);
            }}
            onKeyDown={handleKeyDown}
            disabled={disabled}
            className={cn(
              "u452-ta block max-h-44 w-full resize-none rounded-t-3xl bg-transparent py-3 text-base text-card-foreground placeholder:text-muted-foreground focus:outline-none disabled:cursor-not-allowed disabled:opacity-60",
              docked ? "min-h-12" : "min-h-20",
            )}
          />

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border py-2">
            <div className="flex flex-wrap items-center gap-2">
              {onApprovalModeChange && (
                <Select
                  value={approvalMode}
                  onValueChange={(next) => onApprovalModeChange(next as ApprovalMode)}
                  disabled={disabled}
                >
                  <SelectTrigger
                    aria-label="Chế độ phê duyệt"
                    title={
                      approvalMode === "yolo"
                        ? "YOLO: tự động thực thi thao tác không cần xin phép"
                        : "Mặc định: luôn yêu cầu phê duyệt trong khung chat trước khi thực thi thao tác"
                    }
                    className={cn(
                      "keyboard-focus min-h-11 w-auto min-w-0 cursor-pointer gap-2 rounded-full border border-border px-3 py-2 text-sm font-medium shadow-none transition-colors motion-reduce:transition-none",
                      approvalMode === "yolo"
                        ? "border-warning/30 bg-warning-surface text-warning hover:bg-warning-surface/80"
                        : "bg-muted/70 text-foreground hover:bg-muted",
                    )}
                  >
                    {approvalMode === "yolo" ? (
                      <Zap className="size-3.5 shrink-0" aria-hidden="true" />
                    ) : (
                      <ShieldCheck className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                    )}
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent side="top" align="start">
                    <SelectItem value="default">Mặc định</SelectItem>
                    <SelectItem value="yolo">YOLO</SelectItem>
                  </SelectContent>
                </Select>
              )}
              {waiting && <Tag size="sm" variant="warning" text="Đang chờ xác nhận" />}
            </div>

            <div className="ml-auto flex items-center gap-2">
              <span className="hidden text-xs text-muted-foreground @lg:inline">
                Enter để gửi · Shift+Enter xuống dòng
                {promptHistory?.length ? " · ↑/↓ xem lịch sử" : null}
              </span>
              {busy && onStop ? (
                <button
                  ref={sendBtnRef}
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
                  className={cn(
                    "u452-send keyboard-focus inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center gap-2 rounded-full bg-primary py-2 text-sm font-semibold text-primary-foreground",
                    vizPhase === "idle" ? "w-11 px-0" : "px-4",
                    "enabled:hover:bg-primary-hover enabled:active:bg-primary-active",
                    "disabled:pointer-events-none disabled:opacity-50",
                  )}
                >
                  {vizPhase === "creating" || vizPhase === "cancelling" ? (
                    <>
                      <Square className="size-3 fill-current" aria-hidden="true" />
                      <span>
                        {vizPhase === "cancelling" ? "Đang dừng..." : "Dừng biểu đồ"}
                      </span>
                    </>
                  ) : (
                    <>
                      <ArrowUp className="u452-send-arrow size-3.5" aria-hidden="true" />
                      <i className="u452-sq" aria-hidden="true" />
                    </>
                  )}
                </button>
              ) : (
                <button
                  ref={sendBtnRef}
                  type="submit"
                  disabled={!canSubmit}
                  aria-label="Gửi câu hỏi"
                  className={cn(
                    "u452-send keyboard-focus inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center gap-2 rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground",
                    "enabled:hover:bg-primary-hover enabled:active:bg-primary-active",
                    "disabled:cursor-default disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100",
                  )}
                >
                  <ArrowUp className="u452-send-arrow size-3.5" aria-hidden="true" />
                  <i className="u452-sq" aria-hidden="true" />
                  {!busy && <span className="hidden sm:inline">Gửi</span>}
                </button>
              )}
            </div>
          </div>
        </form>
        {docked && (
          <p className="text-center text-xs text-muted-foreground">
            Kết quả được kiểm chứng an toàn và bảo vệ dữ liệu nhạy cảm.
          </p>
        )}
      </div>
    </div>
  );
}
