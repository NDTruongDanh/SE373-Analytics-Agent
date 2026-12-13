import { Bookmark, BookmarkCheck } from "lucide-react";
import { useState } from "react";
import { matchesSavedChart, saveChart, useSavedCharts, type ChartSnapshot } from "../stores/savedChartStore.js";

export function SaveChartButton({ chart }: { chart: ChartSnapshot }) {
  const charts = useSavedCharts();
  const saved = charts.some((entry) => matchesSavedChart(entry, chart));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const Icon = saved ? BookmarkCheck : Bookmark;
  const label = saved ? "Đã lưu biểu đồ" : saving ? "Đang lưu…" : "Lưu biểu đồ";

  async function handleSave() {
    setSaving(true);
    setError(false);
    try {
      await saveChart(chart);
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      <button
        type="button"
        aria-label={label}
        title={label}
        aria-disabled={saved || saving}
        onClick={() => {
          if (!saved && !saving) void handleSave();
        }}
        className="keyboard-focus grid size-11 place-items-center rounded-lg border border-border text-primary hover:bg-accent aria-disabled:cursor-default aria-disabled:hover:bg-transparent"
      >
        <Icon className="size-4 shrink-0" aria-hidden="true" />
      </button>
      {error && <p role="alert" className="text-sm text-destructive">Không lưu được biểu đồ vào trình duyệt.</p>}
    </div>
  );
}
