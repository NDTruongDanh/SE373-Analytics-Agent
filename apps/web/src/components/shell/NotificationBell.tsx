import { Bell, CalendarDays, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { cn } from "@/lib/utils";

function formatDayLabel(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return isoDate;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

export function NotificationBell() {
  const navigate = useNavigate();
  const { alertNotificationDays, selectAlertNotificationDay } = useWorkspace();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    function handlePointerDown(event: MouseEvent) {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
      }
    }

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const dayCount = alertNotificationDays.length;

  function handleSelectDay(date: string) {
    setOpen(false);
    selectAlertNotificationDay(date);
    navigate("/alerts");
  }

  return (
    <div ref={containerRef} className="relative inline-flex">
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-label="Thông báo cảnh báo"
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid="notification-bell-button"
        className={cn(
          "keyboard-focus relative inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full border px-3 py-2 text-sm font-medium transition-colors",
          open
            ? "border-primary/40 bg-accent text-accent-foreground"
            : "border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground",
        )}
      >
        <Bell className="size-4 shrink-0" aria-hidden="true" />
        <span className="hidden sm:inline">Thông báo</span>
        {dayCount > 0 && (
          <span
            data-testid="notification-bell-badge"
            className="inline-flex min-w-5 items-center justify-center rounded-full bg-warning px-1.5 py-0.5 text-[11px] font-semibold text-warning-foreground tabular-nums"
          >
            {dayCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Danh sách ngày có cảnh báo"
          data-testid="notification-bell-popover"
          className="absolute top-full right-0 z-30 mt-2 w-80 rounded-xl border border-border bg-card p-3 shadow-lg"
        >
          <div className="mb-2 flex items-center justify-between border-b border-border/70 pb-2">
            <div>
              <h2 className="m-0 text-sm font-semibold text-foreground">Thông báo cảnh báo</h2>
              <p className="m-0 text-[11px] text-muted-foreground">
                10 ngày có cảnh báo gần nhất
              </p>
            </div>
            {dayCount > 0 && (
              <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">
                {dayCount} ngày
              </span>
            )}
          </div>

          {dayCount === 0 ? (
            <p className="m-0 py-4 text-center text-xs text-muted-foreground">
              Chưa có ngày nào phát sinh cảnh báo.
            </p>
          ) : (
            <ul className="m-0 flex max-h-80 list-none flex-col gap-1 overflow-y-auto p-0">
              {alertNotificationDays.map((day) => (
                <li key={day.date}>
                  <button
                    type="button"
                    onClick={() => handleSelectDay(day.date)}
                    className="keyboard-focus flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-muted"
                  >
                    <span className="flex items-center gap-2 font-medium text-foreground">
                      <CalendarDays className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                      <span className="tabular-nums">{formatDayLabel(day.date)}</span>
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span className="rounded-full bg-warning/15 px-2 py-0.5 font-semibold text-warning tabular-nums">
                        {day.count} cảnh báo
                      </span>
                      <ChevronRight className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
