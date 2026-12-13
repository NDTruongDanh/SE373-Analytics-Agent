import { Bookmark, ChevronDown, RotateCcw, Search, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { InsightChart } from "@/charts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  removeSavedChart,
  restoreSavedChart,
  useSavedCharts,
  type SavedChart,
} from "@/stores/savedChartStore";

const dateFormat = new Intl.DateTimeFormat("vi-VN", { dateStyle: "medium", timeStyle: "short" });

const CHART_TYPE_LABELS: Record<string, string> = {
  bar: "Biểu đồ cột",
  line: "Biểu đồ đường",
  area: "Biểu đồ vùng",
  pie: "Biểu đồ tròn",
  table: "Bảng số liệu",
};

function formatChartTypeLabel(chartType: string): string {
  return CHART_TYPE_LABELS[chartType] ?? chartType;
}

export function SavedChartsPage() {
  const charts = useSavedCharts();
  const [openIds, setOpenIds] = useState<Set<string>>(() => new Set());
  const [searchQuery, setSearchQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [sortOrder, setSortOrder] = useState<"newest" | "oldest" | "title">("newest");
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteFailed, setDeleteFailed] = useState(false);
  const [lastDeleted, setLastDeleted] = useState<SavedChart | null>(null);

  useEffect(() => {
    if (!lastDeleted) return;
    const timer = window.setTimeout(() => setLastDeleted(null), 8000);
    return () => window.clearTimeout(timer);
  }, [lastDeleted]);

  const availableTypes = useMemo(() => {
    const seen = new Set<string>();
    for (const chart of charts) {
      seen.add(chart.report.chartType);
    }
    return [...seen].sort();
  }, [charts]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredCharts = useMemo(() => {
    const matched = charts.filter((chart) => {
      if (typeFilter !== "all" && chart.report.chartType !== typeFilter) {
        return false;
      }
      if (normalizedQuery && !chart.title.toLowerCase().includes(normalizedQuery)) {
        return false;
      }
      return true;
    });
    if (sortOrder === "oldest") {
      return [...matched].sort((a, b) => a.savedAt.localeCompare(b.savedAt));
    }
    if (sortOrder === "title") {
      return [...matched].sort((a, b) => a.title.localeCompare(b.title, "vi"));
    }
    return matched;
  }, [charts, normalizedQuery, sortOrder, typeFilter]);

  const allFilteredOpen =
    filteredCharts.length > 0 && filteredCharts.every((chart) => openIds.has(chart.id));

  function toggleChart(id: string) {
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  function toggleAllFiltered() {
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (allFilteredOpen) {
        for (const chart of filteredCharts) next.delete(chart.id);
      } else {
        for (const chart of filteredCharts) next.add(chart.id);
      }
      return next;
    });
  }

  async function handleRemove(chart: SavedChart) {
    setDeletingId(chart.id);
    setDeleteFailed(false);
    try {
      await removeSavedChart(chart.id);
      setOpenIds((prev) => {
        if (!prev.has(chart.id)) return prev;
        const next = new Set(prev);
        next.delete(chart.id);
        return next;
      });
      setLastDeleted(chart);
    } catch {
      setDeleteFailed(true);
    } finally {
      setDeletingId(null);
    }
  }

  async function handleUndoDelete() {
    if (!lastDeleted) return;
    const target = lastDeleted;
    setLastDeleted(null);
    setDeleteFailed(false);
    try {
      await restoreSavedChart(target);
    } catch {
      setDeleteFailed(true);
    }
  }

  return (
    <div className="workspace-page">
      <header className="workspace-page-header">
        <div className="flex flex-col gap-2">
          <h1 className="workspace-page-title">Biểu đồ đã lưu</h1>
          {charts.length > 0 && (
            <p className="m-0 text-sm text-muted-foreground">
              {filteredCharts.length === charts.length
                ? `${charts.length} biểu đồ`
                : `Hiển thị ${filteredCharts.length}/${charts.length} biểu đồ`}
            </p>
          )}
        </div>
        {filteredCharts.length > 1 && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={toggleAllFiltered}
          >
            {allFilteredOpen ? "Thu gọn tất cả" : "Mở tất cả"}
          </Button>
        )}
      </header>

      {lastDeleted && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 text-sm shadow-xs"
        >
          <span className="min-w-0 truncate text-foreground">
            Đã xóa biểu đồ “{lastDeleted.title}”.
          </span>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void handleUndoDelete()}
            >
              <RotateCcw className="size-3.5" aria-hidden="true" />
              Hoàn tác
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Đóng thông báo"
              onClick={() => setLastDeleted(null)}
            >
              <X className="size-4" aria-hidden="true" />
            </Button>
          </div>
        </div>
      )}

      {deleteFailed && (
        <p role="alert" className="text-sm text-destructive">
          Không xóa được biểu đồ. Vui lòng thử lại.
        </p>
      )}

      {charts.length > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-56 flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              type="search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              aria-label="Tìm biểu đồ đã lưu"
              placeholder="Tìm biểu đồ theo tiêu đề..."
              className="pl-9"
            />
          </div>
          {availableTypes.length > 1 && (
            <Select value={typeFilter} onValueChange={setTypeFilter}>
              <SelectTrigger aria-label="Lọc theo loại biểu đồ" className="min-h-11 w-48">
                <SelectValue placeholder="Loại biểu đồ" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Tất cả loại biểu đồ</SelectItem>
                {availableTypes.map((type) => (
                  <SelectItem key={type} value={type}>
                    {formatChartTypeLabel(type)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {charts.length > 1 && (
            <Select
              value={sortOrder}
              onValueChange={(value) => setSortOrder(value as "newest" | "oldest" | "title")}
            >
              <SelectTrigger aria-label="Sắp xếp biểu đồ" className="min-h-11 w-40">
                <SelectValue placeholder="Sắp xếp" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="newest">Mới nhất</SelectItem>
                <SelectItem value="oldest">Cũ nhất</SelectItem>
                <SelectItem value="title">Tên A–Z</SelectItem>
              </SelectContent>
            </Select>
          )}
        </div>
      )}

      {charts.length === 0 ? (
        <p className="flex items-center gap-2 rounded-xl border border-dashed border-border p-4 text-muted-foreground">
          <Bookmark className="size-4 shrink-0" aria-hidden="true" />
          Chưa có biểu đồ nào được lưu. Chọn “Lưu biểu đồ” trong kết quả chat để xem lại ở đây.
        </p>
      ) : filteredCharts.length === 0 ? (
        <p className="flex items-center gap-2 rounded-xl border border-dashed border-border p-4 text-muted-foreground">
          <Search className="size-4 shrink-0" aria-hidden="true" />
          Không tìm thấy biểu đồ phù hợp với bộ lọc hiện tại.
        </p>
      ) : (
        <ul className="grid min-w-0 list-none gap-3 @lg:gap-4 @3xl:grid-cols-2 @3xl:gap-6">
          {filteredCharts.map((chart) => {
            const expanded = openIds.has(chart.id);
            return (
              <li
                key={chart.id}
                onClick={() => toggleChart(chart.id)}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    toggleChart(chart.id);
                  }
                }}
                tabIndex={0}
                aria-expanded={expanded}
                aria-controls={`saved-chart-${chart.id}`}
                className={cn(
                  "workspace-card keyboard-focus group flex min-w-0 cursor-pointer flex-col gap-4 rounded-xl border border-border bg-card transition-all duration-200 ease-out motion-reduce:transition-none",
                  "hover:-translate-y-0.5 hover:border-primary/45 hover:bg-muted/30 hover:shadow-md dark:hover:shadow-[0_10px_28px_-10px_rgba(0,0,0,0.65)]",
                  expanded && "border-primary/35 @3xl:col-span-2",
                )}
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <h2 className="text-lg font-semibold wrap-anywhere transition-colors duration-200 group-hover:text-primary motion-reduce:transition-none">
                      {chart.title}
                    </h2>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <time dateTime={chart.savedAt}>
                        {dateFormat.format(new Date(chart.savedAt))}
                      </time>
                      <span aria-hidden="true">·</span>
                      <span>{formatChartTypeLabel(chart.report.chartType)}</span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <ChevronDown
                      className={cn(
                        "size-4 text-muted-foreground transition-transform duration-200 group-hover:text-primary motion-reduce:transition-none",
                        expanded && "rotate-180",
                      )}
                      aria-hidden="true"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`Xóa biểu đồ ${chart.title}`}
                      disabled={deletingId !== null}
                      onClick={(event) => {
                        event.stopPropagation();
                        void handleRemove(chart);
                      }}
                      className="transition-colors hover:bg-destructive/10 hover:text-destructive"
                    >
                      <Trash2 aria-hidden="true" />
                    </Button>
                  </div>
                </div>
                <div
                  id={`saved-chart-${chart.id}`}
                  hidden={!expanded}
                  onClick={(event) => event.stopPropagation()}
                  className="min-w-0 cursor-default"
                >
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
