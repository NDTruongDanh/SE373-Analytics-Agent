import { BellRing, ChevronRight, X } from "lucide-react";
import { useLocation, useNavigate } from "react-router";
import { useWorkspace } from "@/contexts/WorkspaceContext";

function formatDisplayDate(isoDate?: string): string {
  if (!isoDate) return "hôm nay";
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return isoDate;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

export function DailyAlertBanner() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const {
    dailyAlertSummary,
    dailyAlertCount,
    dailyAlertDismissed,
    dismissDailyAlert,
  } = useWorkspace();

  if (pathname === "/alerts" || dailyAlertCount <= 0 || dailyAlertDismissed) {
    return null;
  }

  const dateLabel = formatDisplayDate(dailyAlertSummary?.date);
  const firstAlert = dailyAlertSummary?.alerts?.[0];

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="daily-alert-banner"
      className="mx-4 mt-2 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/40 bg-warning/10 px-4 py-2.5 text-sm text-foreground shadow-xs"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-warning/20 text-warning">
          <BellRing className="size-4" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <p className="m-0 font-medium text-foreground">
            Ngày {dateLabel} có <strong className="tabular-nums">{dailyAlertCount}</strong> cảnh báo bất thường tự động phát hiện
          </p>
          {firstAlert?.message && (
            <p className="m-0 truncate text-xs text-muted-foreground">
              {firstAlert.message}
            </p>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={() => navigate("/alerts")}
          className="keyboard-focus inline-flex min-h-9 items-center gap-1 rounded-lg bg-warning px-3 py-1.5 text-xs font-semibold text-warning-foreground transition-opacity hover:opacity-90"
        >
          <span>Xem cảnh báo</span>
          <ChevronRight className="size-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={dismissDailyAlert}
          aria-label="Đóng thông báo cảnh báo hôm nay"
          title="Đóng thông báo hôm nay"
          className="keyboard-focus grid size-9 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
