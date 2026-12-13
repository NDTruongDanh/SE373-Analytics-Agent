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
  User,
} from "lucide-react";
import { useEffect, useId, useMemo, useState, type FormEvent } from "react";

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
      "Phát hiện metric:return_rate tăng đột biến vào ngày 2026-09-14 (z=+63.74, WoW=+340.5%). Vùng ảnh hưởng chính: regions.province = 'Đà Nẵng' AND categories.name_vi = 'Thực phẩm tươi sống'.",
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
      "Phát hiện metric:net_revenue giảm đột biến vào ngày 2026-09-21 (z=-10.00, WoW=-51.1%). Vùng ảnh hưởng chính: customers.region_group = 'Nam' AND orders.channel_id = 'shopee'.",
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
      "Phát hiện metric:review_score_avg giảm đột biến vào ngày 2026-09-25 (z=-2.54, WoW=-25.3%). Vùng ảnh hưởng chính: categories.name_vi = 'Mỹ phẩm' AND products.product_id = 'P_1089'.",
  },
];

const SEVERITY_LABELS: Record<AlertSeverity, string> = {
  critical: "Nghiêm trọng (critical)",
  warning: "Cảnh báo (warning)",
  info: "Thông tin (info)",
};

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
      className="alerts-view space-y-5 text-xs"
      aria-label="Bảng cảnh báo bất thường"
    >
      <div
        className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
        role="region"
        aria-label="Tổng quan cảnh báo"
      >
        <div className="flex items-baseline gap-2.5 rounded-xl border border-info/30 bg-info-surface/40 px-3.5 py-2.5">
          <span className="text-lg font-bold text-info tabular-nums">{counts.total}</span>
          <span className="text-xs font-medium text-foreground/85">Tổng cảnh báo</span>
        </div>
        <div className="flex items-baseline gap-2.5 rounded-xl border border-destructive/40 bg-destructive-surface/50 px-3.5 py-2.5">
          <span className="text-lg font-bold text-destructive tabular-nums">{counts.critical}</span>
          <span className="text-xs font-medium text-destructive">Nghiêm trọng (Critical)</span>
        </div>
        <div className="flex items-baseline gap-2.5 rounded-xl border border-warning/40 bg-warning-surface/50 px-3.5 py-2.5">
          <span className="text-lg font-bold text-warning tabular-nums">{counts.digest}</span>
          <span className="text-xs font-medium text-warning">Gom digest</span>
        </div>
        <div className="flex items-baseline gap-2.5 rounded-xl border border-success/35 bg-success-surface/40 px-3.5 py-2.5">
          <span className="text-lg font-bold text-success tabular-nums">{counts.deduplicated}</span>
          <span className="text-xs font-medium text-foreground/85">Khử trùng lặp 24h</span>
        </div>
      </div>

      <Card variant="card" width="full" className="space-y-4">
        <form
          className="flex flex-wrap items-end justify-between gap-4"
          onSubmit={handleManualTrigger}
          aria-label="Chạy kiểm tra bất thường thủ công"
        >
          <div className="flex flex-wrap items-end gap-4">
            <div className="space-y-1">
              <label htmlFor={dateId} className="block text-xs font-semibold text-foreground">
                Ngày kiểm tra
              </label>
              <input
                id={dateId}
                type="date"
                value={targetDate}
                onChange={(e) => setTargetDate(e.target.value)}
                disabled={running}
                className="flex h-9 rounded-lg border border-input bg-card px-2.5 py-1 text-xs font-medium text-foreground shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>

            <label
              htmlFor={flushId}
              className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 text-xs font-medium text-foreground"
            >
              <input
                id={flushId}
                type="checkbox"
                checked={flushDigest}
                onChange={(e) => setFlushDigest(e.target.checked)}
                disabled={running}
                className="size-3.5 accent-primary"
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
        aria-label="Bộ lọc cảnh báo"
        className="space-y-3"
      >
        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <Filter className="size-3.5 text-primary" aria-hidden="true" />
          <span>Lọc luồng cảnh báo</span>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1">
            <label htmlFor={severityId} className="block font-semibold text-foreground">
              Mức độ
            </label>
            <select
              id={severityId}
              value={severityFilter}
              onChange={(e) => setSeverityFilter(e.target.value as "all" | AlertSeverity)}
              className="flex h-9 w-full rounded-lg border border-input bg-card px-2.5 py-1 text-xs font-medium text-foreground shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="all">Tất cả mức độ</option>
              <option value="critical">critical</option>
              <option value="warning">warning</option>
              <option value="info">info</option>
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor={recipientId} className="block font-semibold text-foreground">
              Người nhận
            </label>
            <select
              id={recipientId}
              value={recipientFilter}
              onChange={(e) => setRecipientFilter(e.target.value)}
              className="flex h-9 w-full rounded-lg border border-input bg-card px-2.5 py-1 text-xs font-medium text-foreground shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="all">Tất cả người nhận</option>
              {recipients.map((rec) => (
                <option key={rec} value={rec}>
                  {rec}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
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
        <Card variant="card" width="full" className="py-10 text-center text-muted-foreground">
          Không có cảnh báo nào khớp bộ lọc hiện tại.
        </Card>
      ) : (
        <div className="space-y-3">
          {filteredAlerts.map((alert, idx) => {
            const key = alertCardKey(alert, idx);
            const sqlExpanded = Boolean(expandedSqlKeys[key]);
            const sqlRegionId = `evidence-sql-${idx}`;

            return (
              <article
                key={key}
                className={`alert-card alert-severity-${alert.severity}`}
                aria-label={`Cảnh báo ${alert.metric}`}
              >
                <Card variant="card" width="full" className="space-y-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Tag
                        variant={severityTagVariant(alert.severity)}
                        size="sm"
                        icon={<ShieldAlert className="size-3" aria-hidden="true" />}
                        text={alert.severity}
                      />
                      <span className="text-[11px] font-medium text-muted-foreground">
                        {SEVERITY_LABELS[alert.severity]}
                      </span>
                      {alert.direction && (
                        <Tag variant="neutral" size="sm" text={alert.direction} />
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
                      <strong className="text-foreground">{alert.recipientId}</strong>
                      {alert.recipientRole && <span>({alert.recipientRole})</span>}
                    </div>
                  </div>

                  <div className="space-y-1">
                    <h2 className="m-0 font-mono text-sm font-semibold text-foreground">
                      {alert.metric}
                    </h2>
                    {alert.message && (
                      <p className="m-0 text-xs leading-relaxed text-muted-foreground">
                        {alert.message}
                      </p>
                    )}
                  </div>

                  <dl className="m-0 grid gap-2.5 sm:grid-cols-3">
                    <div className="rounded-lg border border-border bg-muted/35 p-2.5">
                      <dt className="text-[11px] font-medium text-muted-foreground">
                        Giá trị hiện tại
                      </dt>
                      <dd className="m-0 mt-1 text-sm font-semibold tabular-nums text-foreground">
                        {formatMetricValue(alert.metric, alert.currentValue)}
                      </dd>
                    </div>
                    <div className="rounded-lg border border-border bg-muted/35 p-2.5">
                      <dt className="text-[11px] font-medium text-muted-foreground">
                        Giá trị kỳ vọng
                      </dt>
                      <dd className="m-0 mt-1 text-sm font-semibold tabular-nums text-foreground">
                        {formatMetricValue(alert.metric, alert.expectedValue)}
                      </dd>
                    </div>
                    <div className="rounded-lg border border-border bg-muted/35 p-2.5">
                      <dt className="text-[11px] font-medium text-muted-foreground">
                        Mức lệch (deviation)
                      </dt>
                      <dd className="m-0 mt-1 font-mono text-xs font-semibold tabular-nums text-foreground">
                        {alert.deviation}
                      </dd>
                    </div>
                    <div className="rounded-lg border border-border bg-muted/35 p-2.5 sm:col-span-3">
                      <dt className="text-[11px] font-medium text-muted-foreground">
                        Vùng khoanh được (drilldownSegment)
                      </dt>
                      <dd className="m-0 mt-1 overflow-x-auto font-mono text-xs text-foreground">
                        {alert.drilldownSegment}
                      </dd>
                    </div>
                  </dl>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                      <span>Dedup fingerprint (24h):</span>
                      <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                        {alert.fingerprint ?? "chưa cấp"}
                      </code>
                    </div>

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
                      {sqlExpanded ? "Ẩn SQL dẫn chứng" : "Xem SQL dẫn chứng"}
                    </Button>
                  </div>

                  {sqlExpanded && (
                    <div id={sqlRegionId} className="pt-1">
                      <CodeBlock language="sql" codeString={alert.evidenceSql} />
                      <span className="sr-only">{alert.evidenceSql}</span>
                    </div>
                  )}
                </Card>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
