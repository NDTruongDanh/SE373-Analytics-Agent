import { Bookmark, Trash2 } from "lucide-react";
import { useState } from "react";
import { InsightChart } from "@/charts";
import { Button } from "@/components/ui/button";
import { removeSavedChart, useSavedCharts } from "@/stores/savedChartStore";

const dateFormat = new Intl.DateTimeFormat("vi-VN", { dateStyle: "medium", timeStyle: "short" });

export function SavedChartsPage() {
  const charts = useSavedCharts();
  const [openId, setOpenId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteFailed, setDeleteFailed] = useState(false);

  async function handleRemove(id: string) {
    setDeletingId(id);
    setDeleteFailed(false);
    try {
      await removeSavedChart(id);
      setOpenId((current) => (current === id ? null : current));
    } catch {
      setDeleteFailed(true);
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="workspace-page">
      <header className="workspace-page-header">
        <h1 className="workspace-page-title">Biểu đồ đã lưu</h1>
      </header>
      {deleteFailed && <p role="alert" className="text-sm text-destructive">Không xóa được biểu đồ. Vui lòng thử lại.</p>}
      {charts.length === 0 ? (
        <p className="flex items-center gap-2 rounded-xl border border-dashed border-border p-4 text-muted-foreground">
          <Bookmark className="size-4 shrink-0" aria-hidden="true" />
          Chưa có biểu đồ nào được lưu. Chọn “Lưu biểu đồ” trong kết quả chat để xem lại ở đây.
        </p>
      ) : (
        <ul className="flex min-w-0 list-none flex-col gap-4">
          {charts.map((chart) => {
            const expanded = chart.id === openId;
            return (
              <li key={chart.id} className="workspace-card flex min-w-0 flex-col gap-4 rounded-xl border border-border bg-card">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="flex min-w-0 flex-col gap-2">
                    <h2 className="text-lg font-semibold wrap-anywhere">{chart.title}</h2>
                    <time className="text-xs text-muted-foreground" dateTime={chart.savedAt}>
                      {dateFormat.format(new Date(chart.savedAt))}
                    </time>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-expanded={expanded}
                      aria-controls={`saved-chart-${chart.id}`}
                      onClick={() => setOpenId(expanded ? null : chart.id)}
                    >
                      {expanded ? "Ẩn biểu đồ" : "Xem biểu đồ"}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`Xóa biểu đồ ${chart.title}`}
                      disabled={deletingId !== null}
                      onClick={() => void handleRemove(chart.id)}
                    >
                      <Trash2 aria-hidden="true" />
                    </Button>
                  </div>
                </div>
                <div id={`saved-chart-${chart.id}`} hidden={!expanded} className="min-w-0">
                  {expanded && (
                    <InsightChart
                      title={chart.title}
                      report={chart.report}
                      lang={chart.lang.replace(/^(\s*root = Card\(\[)title,\s*/, "$1")}
                    />
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
