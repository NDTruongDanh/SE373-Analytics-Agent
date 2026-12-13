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
  Tag,
} from "@openuidev/react-ui";
import {
  ChevronDown,
  ChevronRight,
  Code2,
  Filter,
  Play,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
  User,
} from "lucide-react";
import { useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { SeverityPicker } from "@/components/SeverityPicker";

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

const DEFAULT_SEEDED_ALERTS: AnomalyAlert[] = [
  {
    subscriptionId: "return-rate-daily",
    metric: "metric:return_rate",
    currentValue: 0.185,
    expectedValue: 0.042,
    deviation: "z=+63.74, WoW=+340.5%",
    drilldownSegment:
      "regions.province = 'Đà Nẵng' AND categories.name_vi = 'Thực phẩm tươi sống'",
    evidenceSql:
      "SELECT regions.province, categories.name_vi, COUNT(*) AS total_orders, AVG(CASE WHEN orders.status = 'returned' THEN 1.0 ELSE 0.0 END) AS return_rate FROM orders JOIN regions ON orders.province = regions.province JOIN order_items ON orders.order_id = order_items.order_id JOIN products ON order_items.product_id = products.product_id JOIN categories ON products.category_id = categories.category_id WHERE orders.purchase_date = '2026-09-14' GROUP BY regions.province, categories.name_vi HAVING COUNT(*) >= 5 ORDER BY return_rate DESC, total_orders DESC LIMIT 10",
    recipientId: "ops_lead",
    recipientRole: "operations",
    severity: "critical",
    direction: "spike",
    date: "2026-09-14",
    fingerprint: "24ecdc0049150ed6be8cc921dd642d36b56b433f94e8bb2c27c98a00a0979352",
    message:
      "Tỷ lệ hoàn trả tăng đột biến vào ngày 14/09/2026 (tăng 340,5% so với tuần trước), tập trung tại Đà Nẵng ở nhóm hàng Thực phẩm tươi sống.",
  },
  {
    subscriptionId: "net-revenue-daily",
    metric: "metric:net_revenue",
    currentValue: 89_000_000,
    expectedValue: 180_000_000,
    deviation: "z=-10.00, WoW=-51.1%",
    drilldownSegment: "customers.region_group = 'Nam' AND orders.channel_id = 'shopee'",
    evidenceSql:
      "SELECT customers.region_group, orders.channel_id, COUNT(*) AS total_orders, SUM(orders.total_amount) AS revenue FROM orders JOIN customers ON orders.customer_id = customers.customer_id WHERE orders.purchase_date = '2026-09-21' GROUP BY customers.region_group, orders.channel_id ORDER BY revenue DESC LIMIT 10",
    recipientId: "finance_lead",
    recipientRole: "finance",
    severity: "critical",
    direction: "drop",
    date: "2026-09-21",
    fingerprint: "9d81a4f7c2e13b0589c2e8a4f617093bc42d5a7f8e1c6b03d94a2e71f8c3a509",
    message:
      "Doanh thu thuần giảm mạnh vào ngày 21/09/2026 (giảm 51,1% so với tuần trước), tập trung ở khách hàng miền Nam trên kênh Shopee.",
  },
  {
    subscriptionId: "review-score-daily",
    metric: "metric:review_score_avg",
    currentValue: 3.45,
    expectedValue: 4.62,
    deviation: "z=-2.54, WoW=-25.3%",
    drilldownSegment: "categories.name_vi = 'Mỹ phẩm' AND products.product_id = 'P_1089'",
    evidenceSql:
      "SELECT categories.name_vi, products.product_id, COUNT(*) AS total_reviews, AVG(reviews.score) AS avg_score FROM reviews JOIN orders ON reviews.order_id = orders.order_id JOIN order_items ON orders.order_id = order_items.order_id JOIN products ON order_items.product_id = products.product_id JOIN categories ON products.category_id = categories.category_id WHERE reviews.created_at::date = '2026-09-25' GROUP BY categories.name_vi, products.product_id ORDER BY avg_score ASC LIMIT 10",
    recipientId: "customer_experience",
    recipientRole: "support_lead",
    severity: "warning",
    direction: "drop",
    date: "2026-09-25",
    fingerprint: "7b34c210f9d84b1a63e21c0748f5a9e1b3c7d2e4f8a9012b34c56d78e9f01a23",
    message:
      "Điểm đánh giá trung bình giảm mạnh vào ngày 25/09/2026 (giảm 25,3% so với tuần trước), tập trung ở nhóm Mỹ phẩm (mã sản phẩm P_1089).",
  },
];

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
  text = text.replace(/Vùng ảnh hưởng chính:\s*([^.]+)\.?/i, (_, seg: string) => {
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
  const [items, setItems] = useState<AnomalyAlert[]>(() =>
    alerts ? [...alerts] : [...DEFAULT_SEEDED_ALERTS],
  );
  const [severityFilter, setSeverityFilter] = useState<"all" | AlertSeverity>("all");
  const [recipientFilter, setRecipientFilter] = useState<string>("all");
  const [metricQuery, setMetricQuery] = useState<string>("");
  const [targetDate, setTargetDate] = useState<string>(defaultTargetDate);
  const [flushDigest, setFlushDigest] = useState<boolean>(false);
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
    if (alerts) {
      setItems([...alerts]);
    }
  }, [alerts]);

  const recipients = useMemo(() => {
    const seen = new Set<string>();
    for (const item of items) {
      seen.add(item.recipientId);
    }
    return [...seen].sort();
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
        const response = await fetch(triggerEndpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            manual: true,
            ...(targetDate.trim() ? { targetDate: targetDate.trim() } : {}),
            flushDigest,
          }),
        });
        if (!response.ok) {
          throw new Error(`Không thể chạy kiểm tra bất thường (HTTP ${response.status}).`);
        }
        summary = (await response.json()) as ManualAlertRunSummary;
      }

      if (summary) {
        setLastRunSummary(summary);
        if (Array.isArray(summary.alerts) && summary.alerts.length > 0) {
          const validIncoming = summary.alerts
            .map((raw) => AnomalyAlertSchema.safeParse(raw))
            .filter((parsed): parsed is { success: true; data: AnomalyAlert } => parsed.success)
            .map((parsed) => parsed.data);
          if (validIncoming.length > 0) {
            setItems((prev) => {
              const seenFp = new Set(prev.map((a) => a.fingerprint).filter(Boolean));
              const merged = [...prev];
              for (const next of validIncoming) {
                if (next.fingerprint && seenFp.has(next.fingerprint)) continue;
                if (next.fingerprint) seenFp.add(next.fingerprint);
                merged.unshift(next);
              }
              return merged;
            });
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
              <input
                id={dateId}
                type="date"
                value={targetDate}
                onChange={(e) => setTargetDate(e.target.value)}
                disabled={running}
                className="min-h-11 w-full min-w-0 rounded-lg border border-input bg-card px-2 py-3 text-base @md:px-4 font-normal text-foreground shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>

            <label
              htmlFor={flushId}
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
              <span>Gửi ngay hàng đợi digest (--flush-digest)</span>
            </label>
          </div>

          <Button
            type="submit"
            variant="primary"
            size="small"
            disabled={running}
            iconLeft={<Play className="size-3.5" aria-hidden="true" />}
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

        {lastRunSummary && (
          <Callout
            variant="success"
            role="status"
            aria-live="polite"
            title={`Kết quả quét thủ công${lastRunSummary.date ? ` (${lastRunSummary.date})` : ""}`}
            description={
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 tabular-nums">
                <span>Phát hiện {lastRunSummary.anomaliesDetected} bất thường</span>
                <span>·</span>
                <span>Đã gửi {lastRunSummary.alertsSent}</span>
                <span>·</span>
                <span>Hàng đợi {lastRunSummary.alertsQueued}</span>
                <span>·</span>
                <span>Bỏ qua trùng lặp 24h: {lastRunSummary.alertsSkippedDuplicate}</span>
              </div>
            }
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
            <select
              id={recipientId}
              value={recipientFilter}
              onChange={(e) => setRecipientFilter(e.target.value)}
              className="min-h-11 w-full min-w-0 rounded-lg border border-input bg-card px-4 py-3 text-base font-normal text-foreground shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="all">Tất cả người nhận</option>
              {recipients.map((rec) => (
                <option key={rec} value={rec}>
                  {formatRecipientLabel(rec)}
                </option>
              ))}
            </select>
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

      {filteredAlerts.length === 0 ? (
        <Card variant="card" width="full" className="px-4 py-8 text-center text-muted-foreground">
          Không có cảnh báo nào khớp bộ lọc hiện tại.
        </Card>
      ) : (
        <div className="flex flex-col gap-4">
          {filteredAlerts.map((alert, idx) => {
            const key = alertCardKey(alert, idx);
            const sqlExpanded = Boolean(expandedSqlKeys[key]);
            const sqlRegionId = `evidence-sql-${idx}`;

            return (
              <article
                key={key}
                className={`alert-card alert-severity-${alert.severity} workspace-card flex min-w-0 flex-col gap-4 rounded-2xl border border-border bg-card/70 shadow-sm`}
                aria-label={`Cảnh báo ${alert.metric}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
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
                  <div className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                    <User className="size-3.5" aria-hidden="true" />
                    <span>Người nhận:</span>
                    <strong className="text-foreground">
                      {formatRecipientLabel(alert.recipientId)}
                    </strong>
                  </div>
                </div>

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
                </div>

                <dl className="m-0 grid gap-3 @lg:grid-cols-3">
                  <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-border bg-muted/35 p-3">
                    <dt className="text-xs font-medium text-muted-foreground">
                      Giá trị hiện tại
                    </dt>
                    <dd className="m-0 text-sm font-semibold tabular-nums text-foreground">
                      {formatMetricValue(alert.metric, alert.currentValue)}
                    </dd>
                  </div>
                  <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-border bg-muted/35 p-3">
                    <dt className="text-xs font-medium text-muted-foreground">
                      Giá trị kỳ vọng
                    </dt>
                    <dd className="m-0 text-sm font-semibold tabular-nums text-foreground">
                      {formatMetricValue(alert.metric, alert.expectedValue)}
                    </dd>
                  </div>
                  <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-border bg-muted/35 p-3">
                    <dt className="text-xs font-medium text-muted-foreground">
                      Mức biến động
                    </dt>
                    <dd className="m-0 text-sm font-semibold tabular-nums text-foreground">
                      {formatDeviationNatural(alert.deviation)}
                      <span className="sr-only">{alert.deviation}</span>
                    </dd>
                  </div>
                  <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-border bg-muted/35 p-3 @lg:col-span-3">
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
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
