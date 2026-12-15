import {
  AnomalyAlertSchema,
  type AlertSeverity,
  type AnomalyAlert,
} from "@shared/contracts";
import {
  Button,
  Callout,
  Card,
  CodeBlock,
  Input,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tag,
} from "@openuidev/react-ui";
import {
  AlertTriangle,
  BellRing,
  ChevronDown,
  ChevronRight,
  Code2,
  Filter,
  Info,
  Loader2,
  Play,
  ShieldAlert,
  Siren,
  TrendingDown,
  TrendingUp,
  User,
  X,
} from "lucide-react";
import { useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { DatePicker } from "@/components/DatePicker";
import { FilterPicker } from "@/components/FilterPicker";
import { SeverityPicker } from "@/components/SeverityPicker";
import { useOptionalWorkspace } from "@/contexts/WorkspaceContext";

const ALERT_MIN_DATE = new Date(2020, 0, 1);
const ALERT_MAX_DATE = new Date(2028, 11, 31);

export interface ManualAlertRunSummary {
  date?: string;
  totalSubscriptions?: number;
  evaluatedSubscriptions?: number;
  anomaliesDetected: number;
  alertsSent: number;
  alertsQueued: number;
  alertsSkippedDuplicate: number;
  alertsBlocked?: number;
  flushedDigestCount?: number;
  alerts?: AnomalyAlert[];
}

export interface AlertsViewProps {
  alerts?: AnomalyAlert[];
  onTriggerManualRun?: (options: {
    targetDate?: string;
    flushDigest: boolean;
  }) => Promise<ManualAlertRunSummary | void> | ManualAlertRunSummary | void;
  triggerEndpoint?: string;
  defaultTargetDate?: string;
}

const METRIC_LABELS: Record<string, string> = {
  "metric:return_rate": "Tỷ lệ hoàn trả",
  "metric:net_revenue": "Doanh thu thuần",
  "metric:review_score_avg": "Điểm đánh giá trung bình",
  "metric:order_count": "Số lượng đơn hàng",
  "metric:gmv": "Tổng giá trị giao dịch (GMV)",
  "metric:cancellation_rate": "Tỷ lệ hủy đơn",
  "metric:aov": "Giá trị đơn hàng trung bình",
};

function formatMetricLabel(metric: string): string {
  return METRIC_LABELS[metric] ?? metric.replace(/^metric:/, "").replaceAll("_", " ");
}

function formatSegmentNatural(segment: string): string {
  const parts = segment
    .split(/\s+AND\s+/i)
    .map((part) => {
      const eqMatch = /^\s*[\w.]+\s*=\s*'([^']*)'\s*$/.exec(part);
      return eqMatch ? eqMatch[1] : part.trim();
    })
    .filter((v): v is string => Boolean(v));
  return parts.join(", ");
}

function formatAlertMessage(alert: AnomalyAlert): string {
  const raw = alert.message ?? "";
  if (!raw) return "";
  if (!raw.includes("metric:") && !raw.includes("Vùng ảnh hưởng chính:")) {
    return raw;
  }

  let text = raw.replace(/metric:[a-z0-9_]+/gi, (m) => formatMetricLabel(m));
  text = text.replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, "$3/$2/$1");
  text = text.replace(/\s*\(z=[^,]+,\s*WoW=([+-]?\d+(?:\.\d+)?)%\)/gi, (_, wow: string) => {
    const num = Number(wow);
    if (!Number.isFinite(num)) return "";
    const abs = Math.abs(num).toFixed(1).replace(".", ",");
    return num >= 0 ? ` (tăng ${abs}% so với tuần trước)` : ` (giảm ${abs}% so với tuần trước)`;
  });
  text = text.replace(/\s*\(z=[^)]+\)/gi, "");
  text = text.replace(/Vùng ảnh hưởng chính:\s*(.+?)\.?$/i, (_, seg: string) => {
    const natural = formatSegmentNatural(seg);
    return natural ? `Tập trung tại ${natural}.` : "";
  });
  return text.replace(/^Phát hiện\s+/i, "").trim();
}

const RECIPIENT_LABELS: Record<string, string> = {
  ops_lead: "Trưởng bộ phận Vận hành",
  finance_lead: "Trưởng bộ phận Tài chính",
  customer_experience: "Trưởng bộ phận Trải nghiệm khách hàng",
  sales_director: "Giám đốc Kinh doanh",
};

function formatRecipientLabel(recipientId: string): string {
  return RECIPIENT_LABELS[recipientId] ?? recipientId.replaceAll("_", " ");
}

function formatDeviationNatural(deviation: string): string {
  const wowMatch = /WoW=([+-]?\d+(?:\.\d+)?)%/i.exec(deviation);
  if (wowMatch?.[1]) {
    const num = Number(wowMatch[1]);
    if (Number.isFinite(num)) {
      const abs = Math.abs(num).toFixed(1).replace(".", ",");
      return num >= 0 ? `Tăng ${abs}% so với tuần trước` : `Giảm ${abs}% so với tuần trước`;
    }
  }
  return deviation;
}

function formatSqlForDisplay(sql: string): string {
  const trimmed = sql.trim();
  if (!trimmed || trimmed.includes("\n")) return trimmed;

  const tokens: string[] = [];
  let current = "";
  let depth = 0;
  let inSingleQuote = false;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (ch === "'" && trimmed[i - 1] !== "\\") {
      inSingleQuote = !inSingleQuote;
      current += ch;
      continue;
    }
    if (!inSingleQuote) {
      if (ch === "(") depth += 1;
      else if (ch === ")" && depth > 0) depth -= 1;

      if (depth === 0) {
        const rest = trimmed.slice(i);
        const clauseMatch = /^(?:LEFT\s+JOIN|RIGHT\s+JOIN|INNER\s+JOIN|FULL\s+JOIN|CROSS\s+JOIN|JOIN|FROM|WHERE|GROUP\s+BY|HAVING|ORDER\s+BY|LIMIT|OFFSET|UNION\s+ALL|UNION)\b/i.exec(
          rest,
        );
        if (clauseMatch && (i === 0 || /\s/.test(trimmed[i - 1]!))) {
          if (current.trim()) tokens.push(current.trim());
          current = clauseMatch[0].toUpperCase();
          i += clauseMatch[0].length - 1;
          continue;
        }
      }
    }
    current += ch;
  }
  if (current.trim()) tokens.push(current.trim());

  const splitTopLevelCommas = (text: string): string[] => {
    const parts: string[] = [];
    let buf = "";
    let d = 0;
    let sq = false;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i]!;
      if (ch === "'" && text[i - 1] !== "\\") sq = !sq;
      else if (!sq) {
        if (ch === "(") d += 1;
        else if (ch === ")" && d > 0) d -= 1;
        else if (ch === "," && d === 0) {
          parts.push(buf.trim());
          buf = "";
          continue;
        }
      }
      buf += ch;
    }
    if (buf.trim()) parts.push(buf.trim());
    return parts;
  };

  return tokens
    .map((line) => {
      const multiListMatch = /^(SELECT(?:\s+DISTINCT)?|GROUP\s+BY|ORDER\s+BY)\s+([\s\S]+)$/i.exec(
        line,
      );
      if (multiListMatch) {
        const keyword = multiListMatch[1]!.toUpperCase();
        const items = splitTopLevelCommas(multiListMatch[2]!);
        if (items.length > 1) {
          return `${keyword}\n  ${items.join(",\n  ")}`;
        }
      }
      if (/^(?:LEFT\s+|RIGHT\s+|INNER\s+|FULL\s+|CROSS\s+)?JOIN\b/i.test(line)) {
        return line.replace(/\s+ON\s+/i, "\n  ON ");
      }
      if (/^(WHERE|HAVING)\b/i.test(line)) {
        return line.replace(/\s+(AND|OR)\s+/gi, (_, op: string) => `\n  ${op.toUpperCase()} `);
      }
      return line;
    })
    .join("\n");
}

function severityTagVariant(severity: AlertSeverity): "danger" | "warning" | "info" {
  if (severity === "critical") return "danger";
  if (severity === "warning") return "warning";
  return "info";
}

function renderSeverityBadge(severity: AlertSeverity) {
  if (severity === "critical") {
    return (
      <span
        title="Nghiêm trọng (Critical)"
        aria-label="Nghiêm trọng (Critical)"
        className="inline-flex size-7 items-center justify-center rounded-md border border-destructive/40 bg-destructive-surface text-destructive"
      >
        <Siren className="size-4" aria-hidden="true" />
        <span className="sr-only">critical</span>
      </span>
    );
  }
  if (severity === "warning") {
    return (
      <span
        title="Cảnh báo (Warning)"
        aria-label="Cảnh báo (Warning)"
        className="inline-flex size-7 items-center justify-center rounded-md border border-warning/40 bg-warning-surface text-warning"
      >
        <AlertTriangle className="size-4" aria-hidden="true" />
        <span className="sr-only">warning</span>
      </span>
    );
  }
  return (
    <span
      title="Thông tin (Info)"
      aria-label="Thông tin (Info)"
      className="inline-flex size-7 items-center justify-center rounded-md border border-info/40 bg-info-surface text-info"
    >
      <Info className="size-4" aria-hidden="true" />
      <span className="sr-only">info</span>
    </span>
  );
}

function formatMetricValue(metric: string, value: number): string {
  if (!Number.isFinite(value)) return "—";
  if (metric.includes("rate")) {
    return `${(value * 100).toFixed(2)}%`;
  }
  return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function alertCardKey(alert: AnomalyAlert, index: number): string {
  if (alert.fingerprint) return alert.fingerprint;
  return `${alert.recipientId}:${alert.metric}:${alert.date ?? ""}:${alert.drilldownSegment}:${index}`;
}

export function AlertsView({
  alerts,
  onTriggerManualRun,
  triggerEndpoint = "/api/alerts/run",
  defaultTargetDate = "2026-09-14",
}: AlertsViewProps) {
  const workspace = useOptionalWorkspace();
  const initialDailyAlerts = !alerts ? workspace?.dailyAlertSummary?.alerts : undefined;
  const [items, setItems] = useState<AnomalyAlert[]>(() =>
    alerts ? [...alerts] : initialDailyAlerts ? [...initialDailyAlerts] : [],
  );
  const [severityFilter, setSeverityFilter] = useState<"all" | AlertSeverity>("all");
  const [recipientFilter, setRecipientFilter] = useState<string>("all");
  const [metricQuery, setMetricQuery] = useState<string>("");
  const [targetDate, setTargetDate] = useState<string>(defaultTargetDate);
  const [flushDigest, setFlushDigest] = useState<boolean>(false);
  const [selectedAlertKey, setSelectedAlertKey] = useState<string | null>(null);
  const [expandedSqlKeys, setExpandedSqlKeys] = useState<Record<string, boolean>>({});
  const [running, setRunning] = useState<boolean>(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [lastRunSummary, setLastRunSummary] = useState<ManualAlertRunSummary | null>(null);

  const severityId = useId();
  const recipientId = useId();
  const metricId = useId();
  const dateId = useId();
  const flushId = useId();
  const filtersHeadingId = useId();

  useEffect(() => {
    if (!selectedAlertKey) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setSelectedAlertKey(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedAlertKey]);

  useEffect(() => {
    if (alerts) {
      setItems([...alerts]);
    } else if (!lastRunSummary && workspace?.dailyAlertSummary?.alerts) {
      setItems([...workspace.dailyAlertSummary.alerts]);
    }
  }, [alerts, lastRunSummary, workspace?.dailyAlertSummary]);

  useEffect(() => {
    if (workspace?.selectedAlertDate) {
      setTargetDate(workspace.selectedAlertDate);
      setLastRunSummary(null);
    }
  }, [workspace?.selectedAlertDate]);

  const recipientOptions = useMemo(() => {
    const seen = new Set<string>();
    for (const item of items) {
      seen.add(item.recipientId);
    }
    return [
      { value: "all", label: "Tất cả người nhận" },
      ...[...seen].sort().map((rec) => ({
        value: rec,
        label: formatRecipientLabel(rec),
      })),
    ];
  }, [items]);

  const filteredAlerts = useMemo(() => {
    const query = metricQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (severityFilter !== "all" && item.severity !== severityFilter) {
        return false;
      }
      if (recipientFilter !== "all" && item.recipientId !== recipientFilter) {
        return false;
      }
      if (query.length > 0) {
        const haystack = `${item.metric} ${item.drilldownSegment} ${item.recipientId}`.toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });
  }, [items, severityFilter, recipientFilter, metricQuery]);

  const counts = useMemo(() => {
    let critical = 0;
    let digest = 0;
    for (const item of items) {
      if (item.severity === "critical") critical += 1;
      else digest += 1;
    }
    return {
      total: items.length,
      critical,
      digest,
      deduplicated: lastRunSummary?.alertsSkippedDuplicate ?? 0,
    };
  }, [items, lastRunSummary]);

  function toggleEvidenceSql(key: string) {
    setExpandedSqlKeys((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  }

  async function handleManualTrigger(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (running) return;
    setRunning(true);
    setRunError(null);

    try {
      let summary: ManualAlertRunSummary | void;
      if (onTriggerManualRun) {
        summary = await onTriggerManualRun({
          ...(targetDate.trim() ? { targetDate: targetDate.trim() } : {}),
          flushDigest,
        });
      } else {
        const controller = new AbortController();
        const timeoutId = window.setTimeout(() => controller.abort(), 90_000);
        try {
          const response = await fetch(triggerEndpoint, {
            method: "POST",
            headers: { "content-type": "application/json" },
            signal: controller.signal,
            body: JSON.stringify({
              manual: true,
              ...(targetDate.trim() ? { targetDate: targetDate.trim() } : {}),
              flushDigest,
            }),
          });
          if (!response.ok) {
            let detail = "";
            try {
              const errBody = (await response.json()) as { message?: unknown };
              if (typeof errBody?.message === "string" && errBody.message.trim()) {
                detail = ` ${errBody.message.trim()}`;
              }
            } catch {
            }
            throw new Error(`Không thể chạy kiểm tra bất thường (HTTP ${response.status}).${detail}`);
          }
          summary = (await response.json()) as ManualAlertRunSummary;
        } finally {
          window.clearTimeout(timeoutId);
        }
      }

      if (summary) {
        setLastRunSummary(summary);
        workspace?.updateDailyAlertSummary(summary);
        if (Array.isArray(summary.alerts) && summary.alerts.length > 0) {
          const validIncoming = summary.alerts
            .map((raw) => AnomalyAlertSchema.safeParse(raw))
            .filter((parsed): parsed is { success: true; data: AnomalyAlert } => parsed.success)
            .map((parsed) => parsed.data);
          if (validIncoming.length > 0) {
            setItems(validIncoming);
            setSelectedAlertKey(null);
          }
        }
      }
    } catch (err) {
      setRunError(
        err instanceof Error ? err.message : "Đã xảy ra lỗi khi kích hoạt kiểm tra bất thường.",
      );
    } finally {
      setRunning(false);
    }
  }

  return (
    <section
      className="alerts-view @container flex min-w-0 flex-col gap-6 text-sm"
      aria-label="Bảng cảnh báo bất thường"
    >
      <div
        className="alerts-summary grid gap-3 @md:grid-cols-2 @3xl:grid-cols-4 @3xl:gap-4"
        role="region"
        aria-label="Tổng quan cảnh báo"
      >
        <div className="flex min-w-0 items-center gap-3 rounded-xl border border-info/30 bg-info-surface/40 px-4 py-3">
          <span className="text-lg font-bold text-info tabular-nums">{counts.total}</span>
          <span className="text-xs font-medium text-foreground/85">Tổng cảnh báo</span>
        </div>
        <div className="flex min-w-0 items-center gap-3 rounded-xl border border-destructive/40 bg-destructive-surface/50 px-4 py-3">
          <span className="text-lg font-bold text-destructive tabular-nums">{counts.critical}</span>
          <span className="text-xs font-medium text-destructive">Nghiêm trọng (Critical)</span>
        </div>
        <div className="flex min-w-0 items-center gap-3 rounded-xl border border-warning/40 bg-warning-surface/50 px-4 py-3">
          <span className="text-lg font-bold text-warning tabular-nums">{counts.digest}</span>
          <span className="text-xs font-medium text-warning">Gom digest</span>
        </div>
        <div className="flex min-w-0 items-center gap-3 rounded-xl border border-success/35 bg-success-surface/40 px-4 py-3">
          <span className="text-lg font-bold text-success tabular-nums">{counts.deduplicated}</span>
          <span className="text-xs font-medium text-foreground/85">Khử trùng lặp 24h</span>
        </div>
      </div>

      <Card variant="card" width="full" className="workspace-card gap-4">
        <form
          className="flex min-w-0 flex-wrap items-end justify-between gap-4"
          onSubmit={handleManualTrigger}
          aria-label="Chạy kiểm tra bất thường thủ công"
        >
          <div className="flex min-w-0 max-w-full flex-wrap items-end gap-4">
            <div className="flex w-48 min-w-0 max-w-full flex-col gap-2">
              <label htmlFor={dateId} className="block text-xs font-semibold text-foreground">
                Ngày kiểm tra
              </label>
              <DatePicker
                id={dateId}
                value={targetDate}
                onChange={setTargetDate}
                disabled={running}
                minDate={ALERT_MIN_DATE}
                maxDate={ALERT_MAX_DATE}
              />
            </div>

            <label
              htmlFor={flushId}
              title="Xả và gửi ngay các cảnh báo nhẹ/thông tin đang được gom chờ cuối ngày"
              className="inline-flex min-h-11 min-w-0 max-w-full cursor-pointer items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm font-medium text-foreground"
            >
              <input
                id={flushId}
                type="checkbox"
                checked={flushDigest}
                onChange={(e) => setFlushDigest(e.target.checked)}
                disabled={running}
                className="size-4 shrink-0 accent-primary"
              />
              <span>Gửi ngay cảnh báo đang chờ gom</span>
            </label>
          </div>

          <Button
            type="submit"
            variant="primary"
            size="small"
            disabled={running}
            iconLeft={
              running ? (
                <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : (
                <Play className="size-3.5" aria-hidden="true" />
              )
            }
          >
            {running ? "Đang quét bất thường..." : "Chạy kiểm tra bất thường"}
          </Button>
        </form>

        {runError && (
          <Callout
            variant="danger"
            role="alert"
            title="Lỗi kích hoạt quét bất thường"
            description={runError}
          />
        )}
      </Card>

      <Card
        variant="sunk"
        width="full"
        role="region"
        aria-labelledby={filtersHeadingId}
        className="workspace-card gap-4"
      >
        <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
          <Filter className="size-3.5 text-primary" aria-hidden="true" />
          <h2 id={filtersHeadingId} className="text-base font-semibold">Bộ lọc cảnh báo</h2>
        </div>
        <div className="grid gap-4 @2xl:grid-cols-3">
          <div className="flex min-w-0 flex-col gap-2">
            <label htmlFor={severityId} className="block font-semibold text-foreground">
              Mức độ
            </label>
            <SeverityPicker id={severityId} value={severityFilter} onValueChange={setSeverityFilter} />
          </div>

          <div className="flex min-w-0 flex-col gap-2">
            <label htmlFor={recipientId} className="block font-semibold text-foreground">
              Người nhận
            </label>
            <FilterPicker
              id={recipientId}
              ariaLabel="Người nhận"
              value={recipientFilter}
              options={recipientOptions}
              onValueChange={setRecipientFilter}
            />
          </div>

          <div className="flex min-w-0 flex-col gap-2">
            <label htmlFor={metricId} className="block font-semibold text-foreground">
              Tìm chỉ số / phân đoạn
            </label>
            <Input
              id={metricId}
              type="search"
              size="small"
              placeholder="Ví dụ: return_rate, Đà Nẵng..."
              value={metricQuery}
              onChange={(e) => setMetricQuery(e.target.value)}
            />
          </div>
        </div>
      </Card>

      {running ? (
        <div
          className="flex flex-col gap-4"
          aria-busy="true"
          aria-label="Đang tải kết quả kiểm tra bất thường"
        >
          {[0, 1, 2].map((skeletonIdx) => (
            <div
              key={skeletonIdx}
              className="workspace-card flex min-w-0 animate-pulse flex-col gap-4 rounded-2xl border border-border bg-card/70 motion-reduce:animate-none"
            >
              <div className="flex items-center justify-between gap-2 border-b border-border pb-3">
                <div className="flex items-center gap-2">
                  <div className="h-6 w-20 rounded-md bg-muted/80" />
                  <div className="h-6 w-36 rounded-md bg-muted/80" />
                </div>
                <div className="h-5 w-24 rounded-md bg-muted/60" />
              </div>
              <div className="space-y-2">
                <div className="h-4 w-5/6 rounded-md bg-muted/80" />
                <div className="h-4 w-2/3 rounded-md bg-muted/60" />
              </div>
              <div className="grid gap-3 @md:grid-cols-3">
                <div className="h-14 rounded-lg bg-muted/60" />
                <div className="h-14 rounded-lg bg-muted/60" />
                <div className="h-14 rounded-lg bg-muted/60" />
              </div>
            </div>
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="flex items-center gap-2 rounded-xl border border-dashed border-border p-4 text-muted-foreground">
          <BellRing className="size-4 shrink-0" aria-hidden="true" />
          <span>
            Chưa có kết quả kiểm tra bất thường. Chọn ngày và nhấn “Chạy kiểm tra bất thường” để
            quét dữ liệu.
          </span>
        </div>
      ) : filteredAlerts.length === 0 ? (
        <Card variant="card" width="full" className="px-4 py-8 text-center text-muted-foreground">
          Không có cảnh báo nào khớp bộ lọc hiện tại.
        </Card>
      ) : (
        <div className="flex flex-col gap-6">
          <Card variant="card" width="full" className="workspace-card">
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="whitespace-nowrap">Mức độ</TableHead>
                    <TableHead>Chỉ số</TableHead>
                    <TableHead>Vùng ảnh hưởng</TableHead>
                    <TableHead align="right" className="whitespace-nowrap">
                      Hiện tại
                    </TableHead>
                    <TableHead align="right" className="whitespace-nowrap">
                      Kỳ vọng
                    </TableHead>
                    <TableHead className="whitespace-nowrap">Biến động</TableHead>
                    <TableHead className="whitespace-nowrap">Người nhận</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredAlerts.map((alert, idx) => {
                    const key = alertCardKey(alert, idx);
                    const isSelected = selectedAlertKey === key;
                    return (
                      <TableRow
                        key={key}
                        onClick={() => setSelectedAlertKey(isSelected ? null : key)}
                        aria-selected={isSelected}
                        className={`cursor-pointer transition-colors hover:bg-muted/50 ${
                          isSelected ? "bg-accent/50" : ""
                        }`}
                      >
                        <TableCell className="whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            {renderSeverityBadge(alert.severity)}
                            {alert.direction &&
                              (alert.direction === "spike" ? (
                                <TrendingUp
                                  className="size-3.5 text-destructive"
                                  aria-label="Tăng đột biến"
                                />
                              ) : (
                                <TrendingDown
                                  className="size-3.5 text-info"
                                  aria-label="Giảm đột biến"
                                />
                              ))}
                          </div>
                        </TableCell>
                        <TableCell className="font-medium text-foreground">
                          {formatMetricLabel(alert.metric)}
                          <span className="sr-only">{alert.metric}</span>
                        </TableCell>
                        <TableCell
                          title={formatSegmentNatural(alert.drilldownSegment)}
                          className="max-w-xs truncate text-muted-foreground"
                        >
                          {formatSegmentNatural(alert.drilldownSegment)}
                        </TableCell>
                        <TableCell align="right" className="whitespace-nowrap tabular-nums">
                          {formatMetricValue(alert.metric, alert.currentValue)}
                        </TableCell>
                        <TableCell align="right" className="whitespace-nowrap tabular-nums">
                          {formatMetricValue(alert.metric, alert.expectedValue)}
                        </TableCell>
                        <TableCell className="whitespace-nowrap tabular-nums">
                          {formatDeviationNatural(alert.deviation)}
                          <span className="sr-only">{alert.deviation}</span>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-muted-foreground">
                          {formatRecipientLabel(alert.recipientId)}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </Card>

          {(() => {
            const selectedIdx = filteredAlerts.findIndex(
              (alert, idx) => alertCardKey(alert, idx) === selectedAlertKey,
            );
            const alert = selectedIdx >= 0 ? filteredAlerts[selectedIdx] : undefined;
            if (!alert) return null;
            const key = alertCardKey(alert, selectedIdx);
            const sqlExpanded = Boolean(expandedSqlKeys[key]);
            const sqlRegionId = `evidence-sql-${selectedIdx}`;

            return (
              <div
                className="fixed inset-0 z-40 flex justify-end bg-background/60 backdrop-blur-[1px]"
                onClick={() => setSelectedAlertKey(null)}
              >
                <aside
                  key={key}
                  onClick={(event) => event.stopPropagation()}
                  className={`alert-card alert-severity-${alert.severity} flex h-full w-full max-w-xl flex-col border-l border-border bg-panel shadow-2xl animate-in slide-in-from-right duration-200 motion-reduce:animate-none`}
                  aria-label={`Chi tiết cảnh báo ${alert.metric}`}
                >
                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-6 py-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <Tag
                        variant={severityTagVariant(alert.severity)}
                        size="sm"
                        icon={<ShieldAlert className="size-3" aria-hidden="true" />}
                        text={alert.severity}
                      />
                      {alert.direction && (
                        <span
                          title={alert.direction === "spike" ? "Tăng đột biến" : "Giảm đột biến"}
                          aria-label={alert.direction === "spike" ? "Tăng đột biến" : "Giảm đột biến"}
                          className="inline-flex items-center justify-center rounded-md border border-border bg-muted/60 px-2 py-1"
                        >
                          {alert.direction === "spike" ? (
                            <TrendingUp
                              className="size-3.5 text-destructive"
                              strokeWidth={2.75}
                              aria-hidden="true"
                            />
                          ) : (
                            <TrendingDown
                              className="size-3.5 text-info"
                              strokeWidth={2.75}
                              aria-hidden="true"
                            />
                          )}
                        </span>
                      )}
                      {alert.date && (
                        <Tag
                          variant="neutral"
                          size="sm"
                          text={alert.date}
                          styles={{ fontFamily: "var(--openui-font-code, monospace)" }}
                        />
                      )}
                    </div>
                    <Button
                      type="button"
                      variant="tertiary"
                      size="extra-small"
                      aria-label="Đóng chi tiết cảnh báo"
                      iconLeft={<X className="size-3.5" aria-hidden="true" />}
                      onClick={() => setSelectedAlertKey(null)}
                    >
                      Đóng
                    </Button>
                  </div>

                  <div className="nao-scrollbar flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-6">
                    <div className="flex min-w-0 flex-col gap-2">
                      <h2 className="m-0 text-lg font-semibold wrap-anywhere text-foreground">
                        {formatMetricLabel(alert.metric)}
                        <span className="sr-only">{alert.metric}</span>
                      </h2>
                      {alert.message && (
                        <p className="m-0 text-sm wrap-anywhere text-muted-foreground">
                          {formatAlertMessage(alert)}
                        </p>
                      )}
                      <div className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                        <User className="size-3.5" aria-hidden="true" />
                        <span>Người nhận:</span>
                        <strong className="text-foreground">
                          {formatRecipientLabel(alert.recipientId)}
                        </strong>
                      </div>
                    </div>

                    <dl className="m-0 grid gap-3 @sm:grid-cols-2">
                      <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-border bg-card p-3">
                        <dt className="text-xs font-medium text-muted-foreground">
                          Giá trị hiện tại
                        </dt>
                        <dd className="m-0 text-sm font-semibold tabular-nums text-foreground">
                          {formatMetricValue(alert.metric, alert.currentValue)}
                        </dd>
                      </div>
                      <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-border bg-card p-3">
                        <dt className="text-xs font-medium text-muted-foreground">
                          Giá trị kỳ vọng
                        </dt>
                        <dd className="m-0 text-sm font-semibold tabular-nums text-foreground">
                          {formatMetricValue(alert.metric, alert.expectedValue)}
                        </dd>
                      </div>
                      <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-border bg-card p-3 @sm:col-span-2">
                        <dt className="text-xs font-medium text-muted-foreground">
                          Mức biến động
                        </dt>
                        <dd className="m-0 text-sm font-semibold tabular-nums text-foreground">
                          {formatDeviationNatural(alert.deviation)}
                          <span className="sr-only">{alert.deviation}</span>
                        </dd>
                      </div>
                      <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-border bg-card p-3 @sm:col-span-2">
                        <dt className="text-xs font-medium text-muted-foreground">
                          Vùng khoanh được (drilldownSegment)
                        </dt>
                        <dd className="m-0 overflow-x-auto font-mono text-xs text-foreground">
                          {alert.drilldownSegment}
                        </dd>
                      </div>
                    </dl>

                    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
                      <Button
                        type="button"
                        variant="secondary"
                        size="extra-small"
                        className="keyboard-focus"
                        aria-expanded={sqlExpanded}
                        aria-controls={sqlRegionId}
                        iconLeft={
                          sqlExpanded ? (
                            <ChevronDown className="size-3.5" aria-hidden="true" />
                          ) : (
                            <ChevronRight className="size-3.5" aria-hidden="true" />
                          )
                        }
                        iconRight={<Code2 className="size-3.5" aria-hidden="true" />}
                        onClick={() => toggleEvidenceSql(key)}
                      >
                        {sqlExpanded ? "Ẩn chi tiết kỹ thuật" : "Xem chi tiết kỹ thuật"}
                      </Button>
                    </div>

                    {sqlExpanded && (
                      <div id={sqlRegionId} className="flex min-w-0 flex-col gap-3">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <span>Dedup fingerprint (24h):</span>
                          <code className="min-w-0 rounded bg-muted px-2 py-1 font-mono text-xs wrap-anywhere text-foreground">
                            {alert.fingerprint ?? "chưa cấp"}
                          </code>
                        </div>
                        <div className="[&_pre]:whitespace-pre-wrap [&_pre]:break-words">
                          <CodeBlock language="sql" codeString={formatSqlForDisplay(alert.evidenceSql)} />
                        </div>
                        <span className="sr-only">{alert.evidenceSql}</span>
                      </div>
                    )}
                  </div>
                </aside>
              </div>
            );
          })()}
        </div>
      )}
    </section>
  );
}
