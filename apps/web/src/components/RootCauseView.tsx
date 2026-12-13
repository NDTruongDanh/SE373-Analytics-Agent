import {
  readRcaRelativeChange,
  type AnalysisPlan,
  type InsightReport,
  type PlanStep,
  type RootCauseAnswer,
  type SQLAnswer,
  type TimePeriod,
} from "@shared/contracts";
import {
  Button,
  Callout,
  Card,
  CardHeader,
  CodeBlock,
  MetricIndicatorInline,
  Tag,
} from "@openuidev/react-ui";
import {
  AlertOctagon,
  BarChart3,
  ChevronDown,
  ChevronRight,
  Code2,
  GitBranch,
} from "lucide-react";
import { useMemo, useState } from "react";
import { InsightChart, isTrustedOpenuiLang } from "@/charts";
import { cn } from "@/lib/utils";
import {
  detectPremiseContradiction,
  formatMetricValue,
  formatSignedDelta,
  formatSignedPct,
  resolveRcaSteps,
} from "@/rcaPresentation";

export interface RootCauseDecompositionFactor {
  id?: string;
  label: string;
  effectType: "additive" | "rate" | "mix" | "lmdi" | "shapley";
  delta: number;
  contributionPct: number;
  sql?: string | null;
  description?: string;
}

export interface RootCauseViewProps {
  answer?: RootCauseAnswer | null;
  rootCause?: RootCauseAnswer | null;
  plan?: AnalysisPlan | null;
  steps?: PlanStep[];
  status?: SQLAnswer["status"];
  falsePremise?: boolean;
  message?: string;
  sql?: string | null;
  metricName?: string;
  baselineVal?: number;
  currentVal?: number;
  absDelta?: number;
  pctDelta?: number;
  relativeChangePct?: number | null;
  baselinePeriod?: TimePeriod;
  currentPeriod?: TimePeriod;
  viz?: {
    title?: string;
    report: InsightReport;
    openuiLang: string;
    streaming?: boolean;
  } | null;
  decompositionFactors?: RootCauseDecompositionFactor[];
}

interface ChartableEntry {
  label: string;
  delta: number;
  contributionPct: number;
}

function buildGeneratedOpenuiChart(
  title: string,
  items: ChartableEntry[],
  mode: "bar" | "table",
): { report: InsightReport; lang: string } | null {
  if (items.length === 0) return null;
  const bounded = items.slice(0, 10);
  const labels = bounded.map((item) => item.label.slice(0, 80) || "Nhánh");
  const deltas = bounded.map((item) => Number(item.delta.toFixed(2)));
  const contributions = bounded.map((item) => Number(item.contributionPct.toFixed(2)));
  const safeTitle = title.slice(0, 200) || "Phân rã nguyên nhân gốc rễ";

  if (mode === "table") {
    const report: InsightReport = {
      chartType: "table",
      chartSpec: {
        chart: "Table",
        columns: [
          { label: "Nhánh / Nhân tử", data: labels, type: "string" },
          { label: "Biến động (Δ)", data: deltas, type: "number" },
          { label: "Đóng góp (%)", data: contributions, type: "number" },
        ],
      },
      chartReason: "Bảng phân rã đóng góp và biến động theo từng nguyên nhân được xác minh.",
      insights: [],
      caveats: [],
    };
    const lang = [
      "root = Card([title, chart])",
      `title = TextContent(${JSON.stringify(safeTitle)}, "large-heavy")`,
      "chart = Table([c1, c2, c3])",
      `c1 = Col("Nhánh / Nhân tử", ${JSON.stringify(labels)}, "string")`,
      `c2 = Col("Biến động (Δ)", ${JSON.stringify(deltas)}, "number")`,
      `c3 = Col("Đóng góp (%)", ${JSON.stringify(contributions)}, "number")`,
    ].join("\n");
    return { report, lang };
  }

  const report: InsightReport = {
    chartType: "bar",
    chartSpec: {
      chart: "BarChart",
      labels,
      series: [{ category: "Đóng góp (%)", values: contributions }],
      variant: "grouped",
    },
    chartReason: "So sánh tỷ trọng đóng góp (%) giữa các nguyên nhân và phân đoạn.",
    insights: [],
    caveats: [],
  };
  const lang = [
    "root = Card([title, chart])",
    `title = TextContent(${JSON.stringify(safeTitle)}, "large-heavy")`,
    'chart = BarChart(labels, [s1], "grouped")',
    `labels = ${JSON.stringify(labels)}`,
    `s1 = Series("Đóng góp (%)", ${JSON.stringify(contributions)})`,
  ].join("\n");
  return { report, lang };
}

export function RootCauseView({
  answer: answerProp,
  rootCause: rootCauseProp,
  plan,
  steps: stepsProp,
  status,
  falsePremise: falsePremiseProp,
  message,
  sql: sqlProp,
  metricName: metricNameProp,
  baselineVal: baselineValProp,
  currentVal: currentValProp,
  absDelta: absDeltaProp,
  pctDelta: pctDeltaProp,
  relativeChangePct: relativeChangeProp,
  baselinePeriod: baselinePeriodProp,
  currentPeriod: currentPeriodProp,
  viz,
  decompositionFactors,
}: RootCauseViewProps) {
  const answer = answerProp ?? rootCauseProp ?? null;
  const effectiveMetric = metricNameProp ?? answer?.metricName ?? plan?.metricName ?? "net_revenue";
  const effectiveMetricType = answer?.metricType ?? plan?.metricType ?? "additive";
  const effectiveBaselineVal = baselineValProp ?? answer?.baselineVal ?? plan?.baselineVal;
  const effectiveCurrentVal = currentValProp ?? answer?.currentVal ?? plan?.currentVal;
  const effectiveAbsDelta = absDeltaProp ?? answer?.absDelta ?? plan?.absDelta;
  const effectivePctDelta = effectiveBaselineVal === 0 ? null
    : relativeChangeProp !== undefined ? relativeChangeProp
    : answer ? readRcaRelativeChange(answer)
    : plan ? readRcaRelativeChange(plan)
    : pctDeltaProp;
  const mixedCauseAxes = Boolean(answer?.primaryCauses.some((cause) => cause.axis === "formula") &&
    answer.primaryCauses.some((cause) => cause.axis === "dimension"));
  const effectiveBaselinePeriod =
    baselinePeriodProp ?? answer?.baselinePeriod ?? plan?.baselinePeriod;
  const effectiveCurrentPeriod = currentPeriodProp ?? answer?.currentPeriod ?? plan?.currentPeriod;
  const effectiveQuestion = answer?.question ?? plan?.question;

  const isFalsePremise = Boolean(
    status === "false_premise" ||
      falsePremiseProp ||
      (plan && plan.isValidBaseline === false) ||
      detectPremiseContradiction(effectiveQuestion, plan?.direction, effectiveAbsDelta),
  );

  const effectiveSteps = useMemo(
    () => resolveRcaSteps(stepsProp, plan, answer),
    [stepsProp, plan, answer],
  );

  const chartItems = useMemo<ChartableEntry[]>(() => {
    if (answer && answer.primaryCauses.length > 0) {
      const causes = mixedCauseAxes
        ? answer.primaryCauses.filter((cause) => cause.axis === "dimension")
        : answer.primaryCauses;
      return causes.map((cause) => ({
        label:
          cause.dimensionPath.length > 0
            ? cause.dimensionPath.join(" > ")
            : (cause.dimensionValue ?? cause.dimensionOrFactor),
        delta: cause.delta,
        contributionPct: cause.contributionPct,
      }));
    }
    if (effectiveMetricType === "ratio") return [];
    const doneSteps = effectiveSteps.filter((step) => step.status === "done");
    const chartSteps = doneSteps.some((step) => step.axis === "dimension")
      ? doneSteps.filter((step) => step.axis === "dimension")
      : doneSteps;
    if (chartSteps.length > 0) {
      return chartSteps.map((step) => ({
        label:
          step.dimensionPath.length > 0
            ? step.dimensionPath.join(" > ")
            : (step.dimensionValue ?? step.dimensionOrFactor),
        delta: step.delta,
        contributionPct: step.contributionPct,
      }));
    }
    if (decompositionFactors && decompositionFactors.length > 0) {
      return decompositionFactors.map((factor) => ({
        label: factor.label,
        delta: factor.delta,
        contributionPct: factor.contributionPct,
      }));
    }
    return [];
  }, [answer, effectiveSteps, decompositionFactors, effectiveMetricType, mixedCauseAxes]);

  const hasTrustedExternalViz = Boolean(
    viz && viz.openuiLang && isTrustedOpenuiLang(viz.openuiLang) && viz.report.chartType !== "none",
  );

  const [chartMode, setChartMode] = useState<"harness" | "bar" | "table">(
    hasTrustedExternalViz ? "harness" : "bar",
  );
  const [openSqlDrawers, setOpenSqlDrawers] = useState<Record<string, boolean>>({});

  const activeChart = useMemo(() => {
    if (chartMode === "harness" && hasTrustedExternalViz && viz) {
      return {
        title: viz.title ?? effectiveQuestion ?? "Biểu đồ phân rã nguyên nhân",
        report: viz.report,
        lang: viz.openuiLang,
        streaming: viz.streaming ?? false,
      };
    }
    const mode = chartMode === "table" ? "table" : "bar";
    const generated = buildGeneratedOpenuiChart(
      effectiveQuestion ?? `Phân rã biến động ${effectiveMetric}`,
      chartItems,
      mode,
    );
    if (!generated) return null;
    return {
      title: effectiveQuestion ?? `Phân rã biến động ${effectiveMetric}`,
      report: generated.report,
      lang: generated.lang,
      streaming: false,
    };
  }, [chartMode, hasTrustedExternalViz, viz, effectiveQuestion, effectiveMetric, chartItems]);

  const offsettingSummary = useMemo(() => {
    if (mixedCauseAxes) return null;
    const items =
      answer && answer.primaryCauses.length > 0
        ? answer.primaryCauses.map((c) => ({
            label:
              c.dimensionPath.length > 0
                ? c.dimensionPath.join(" > ")
                : (c.dimensionValue ?? c.dimensionOrFactor),
            delta: c.delta,
            contributionPct: c.contributionPct,
          }))
        : effectiveMetricType === "ratio" ? [] : effectiveSteps
            .filter((s) => s.status === "done" && s.axis === "dimension")
            .map((s) => ({
              label:
                s.dimensionPath.length > 0
                  ? s.dimensionPath.join(" > ")
                  : (s.dimensionValue ?? s.dimensionOrFactor),
              delta: s.delta,
              contributionPct: s.contributionPct,
            }));

    if (items.length === 0) return null;
    const positive = items.filter((item) => item.delta > 0);
    const negative = items.filter((item) => item.delta < 0);
    const grossMovement = items.reduce((sum, item) => sum + Math.abs(item.delta), 0);
    const netDelta = effectiveAbsDelta ?? items.reduce((sum, item) => sum + item.delta, 0);
    const hasOppositeSigns = positive.length > 0 && negative.length > 0;
    const isNearZeroNet = grossMovement > 0 && Math.abs(netDelta) < 0.1 * grossMovement;
    const hasOver100Pct = items.some((item) => Math.abs(item.contributionPct) > 100);

    if (!hasOppositeSigns && !isNearZeroNet && !hasOver100Pct) {
      return null;
    }

    return {
      positiveCount: positive.length,
      negativeCount: negative.length,
      grossMovement,
      isNearZeroNet,
      positiveSum: positive.reduce((sum, i) => sum + i.delta, 0),
      negativeSum: negative.reduce((sum, i) => sum + i.delta, 0),
    };
  }, [answer, effectiveSteps, effectiveAbsDelta, effectiveMetricType, mixedCauseAxes]);

  function toggleSqlDrawer(key: string) {
    setOpenSqlDrawers((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  }

  const baselineSql =
    sqlProp ?? answer?.primaryCauses.find((c) => Boolean(c.sql))?.sql ?? null;

  const formattedDeltaSummary =
    effectiveAbsDelta !== undefined
      ? `${formatSignedDelta(effectiveAbsDelta, effectiveMetric, effectiveMetricType)}${
          effectivePctDelta === null ? " (không xác định % tương đối)"
            : effectivePctDelta !== undefined ? ` (${formatSignedPct(effectivePctDelta)})` : ""
        }`
      : "—";

  if (isFalsePremise) {
    const actualDirection =
      effectiveAbsDelta !== undefined
        ? effectiveAbsDelta >= 0
          ? "tăng"
          : "giảm"
        : "biến động";
    return (
      <Card
        variant="card"
        width="full"
        className="my-3 space-y-4 rounded-2xl border border-destructive/40 bg-card/85 p-4 text-xs shadow-sm"
        data-testid="root-cause-view"
        aria-label="Kết quả kiểm chứng tiền đề"
      >
        <div className="space-y-2 border-b border-border pb-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <Tag
              variant="danger"
              size="sm"
              icon={<AlertOctagon className="size-3" aria-hidden="true" />}
              text="Tiền đề không khớp dữ liệu"
            />
          </div>
          <CardHeader
            title={
              <span className="text-base font-semibold text-destructive">
                Tiền đề câu hỏi không chính xác
              </span>
            }
            subtitle={effectiveQuestion}
          />
        </div>

        <Callout
          variant="danger"
          role="alert"
          data-testid="rca-false-premise-callout"
          title="Dừng phân rã để tránh suy diễn sai"
          description={
            message ??
            answer?.finalReportMarkdown ??
            `Dữ liệu thực tế cho thấy ${effectiveMetric} ${actualDirection} so với kỳ gốc, trái với tiền đề của câu hỏi nên hệ thống đã dừng phân rã để tránh bịa nguyên nhân.`
          }
        />

        {(effectiveBaselineVal !== undefined ||
          effectiveCurrentVal !== undefined ||
          effectiveAbsDelta !== undefined) && (
          <div className="grid gap-3 sm:grid-cols-3">
            <Card variant="sunk" width="full" className="space-y-1">
              <span className="text-[11px] font-semibold text-muted-foreground">
                Kỳ cơ sở
              </span>
              <MetricIndicatorInline
                value={
                  effectiveBaselineVal !== undefined
                    ? formatMetricValue(effectiveBaselineVal, effectiveMetric, effectiveMetricType)
                    : "—"
                }
                subtext={
                  effectiveBaselinePeriod
                    ? `${effectiveBaselinePeriod.start} → ${effectiveBaselinePeriod.end}`
                    : undefined
                }
              />
            </Card>
            <Card variant="sunk" width="full" className="space-y-1">
              <span className="text-[11px] font-semibold text-muted-foreground">
                Kỳ phân tích
              </span>
              <MetricIndicatorInline
                value={
                  effectiveCurrentVal !== undefined
                    ? formatMetricValue(effectiveCurrentVal, effectiveMetric, effectiveMetricType)
                    : "—"
                }
                subtext={
                  effectiveCurrentPeriod
                    ? `${effectiveCurrentPeriod.start} → ${effectiveCurrentPeriod.end}`
                    : undefined
                }
              />
            </Card>
            <Card variant="sunk" width="full" className="space-y-1">
              <span className="text-[11px] font-semibold text-muted-foreground">
                Biến động thực tế
              </span>
              <MetricIndicatorInline value={formattedDeltaSummary} />
            </Card>
          </div>
        )}

        {baselineSql && (
          <div className="space-y-2">
            <Button
              type="button"
              variant="secondary"
              size="extra-small"
              aria-expanded={Boolean(openSqlDrawers["baseline"])}
              aria-controls="rca-sql-drawer-baseline"
              data-testid="rca-sql-toggle-baseline"
              iconLeft={<Code2 className="size-3.5" aria-hidden="true" />}
              onClick={() => toggleSqlDrawer("baseline")}
            >
              {openSqlDrawers["baseline"]
                ? "Ẩn cách kiểm chứng"
                : "Xem cách kiểm chứng"}
            </Button>
            {openSqlDrawers["baseline"] && (
              <div id="rca-sql-drawer-baseline" data-testid="rca-sql-drawer-baseline">
                <CodeBlock language="sql" codeString={baselineSql} />
              </div>
            )}
          </div>
        )}
      </Card>
    );
  }

  return (
    <Card
      variant="card"
      width="full"
      className="my-3 space-y-4 rounded-2xl border border-border/90 bg-card/85 p-4 text-xs shadow-sm"
      data-testid="root-cause-view"
      aria-label="Báo cáo phân tích nguyên nhân gốc rễ"
    >
      <div className="space-y-2.5 border-b border-border pb-4">
        <Tag
          variant="info"
          size="sm"
          icon={<GitBranch className="size-3" aria-hidden="true" />}
          text="Phân tích nguyên nhân"
        />

        <CardHeader
          title={
            effectiveQuestion ? (
              <span className="text-base font-semibold text-foreground">{effectiveQuestion}</span>
            ) : undefined
          }
        />
      </div>

      {answer && !answer.mathVerified && (
        <Callout
          variant="warning"
          role="note"
          title="Tỷ lệ đóng góp cần được đọc thận trọng"
          description="Chưa xác minh được tỷ lệ đóng góp của các nguyên nhân so với biến động tổng."
        />
      )}

      {(effectiveBaselineVal !== undefined ||
        effectiveCurrentVal !== undefined ||
        effectiveAbsDelta !== undefined) && (
        <div
          className="grid gap-3 sm:grid-cols-3"
          data-testid="rca-baseline-summary"
        >
          <Card variant="sunk" width="full" className="space-y-1">
            <span className="text-[11px] font-semibold text-muted-foreground">Kỳ mốc</span>
            <MetricIndicatorInline
              value={
                effectiveBaselineVal !== undefined
                  ? formatMetricValue(effectiveBaselineVal, effectiveMetric, effectiveMetricType)
                  : "—"
              }
              subtext={
                effectiveBaselinePeriod
                  ? `${effectiveBaselinePeriod.start} → ${effectiveBaselinePeriod.end}`
                  : undefined
              }
            />
          </Card>
          <Card variant="sunk" width="full" className="space-y-1">
            <span className="text-[11px] font-semibold text-muted-foreground">
              Kỳ phân tích
            </span>
            <MetricIndicatorInline
              value={
                effectiveCurrentVal !== undefined
                  ? formatMetricValue(effectiveCurrentVal, effectiveMetric, effectiveMetricType)
                  : "—"
              }
              subtext={
                effectiveCurrentPeriod
                  ? `${effectiveCurrentPeriod.start} → ${effectiveCurrentPeriod.end}`
                  : undefined
              }
            />
          </Card>
          <Card variant="sunk" width="full" className="space-y-1">
            <span className="text-[11px] font-semibold text-muted-foreground">
              Biến động tổng
            </span>
            <MetricIndicatorInline
              className={(effectiveAbsDelta ?? 0) < 0 ? "text-destructive" : "text-primary"}
              value={formattedDeltaSummary}
            />
          </Card>
        </div>
      )}

      {offsettingSummary && (
        <Callout
          variant="warning"
          role="note"
          data-testid="rca-offsetting-warning"
          title="Các nhóm tăng và giảm bù trừ lẫn nhau"
          description={
            <>
              Có {offsettingSummary.positiveCount} nhánh tăng (tổng{" "}
              {formatSignedDelta(
                offsettingSummary.positiveSum,
                effectiveMetric,
                effectiveMetricType,
              )}
              ) và {offsettingSummary.negativeCount} nhánh giảm (tổng{" "}
              {formatSignedDelta(
                offsettingSummary.negativeSum,
                effectiveMetric,
                effectiveMetricType,
              )}
              ). Tổng mức tăng và giảm trước khi bù trừ là{" "}
              <strong>
                {formatMetricValue(
                  offsettingSummary.grossMovement,
                  effectiveMetric,
                  effectiveMetricType,
                )}
              </strong>
              {offsettingSummary.isNearZeroNet
                ? "; biến động ròng gần 0 nên tỷ trọng % theo biến động ròng có thể vượt 100%."
                : "."}
            </>
          }
        />
      )}

      {activeChart && (
        <Card
          variant="sunk"
          width="full"
          className="space-y-2.5"
          data-testid="rca-openui-chart-section"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
              <BarChart3 className="size-4 text-primary" aria-hidden="true" />
              Biểu đồ đóng góp
            </span>
            <div className="flex flex-wrap items-center gap-1">
              {hasTrustedExternalViz && (
                <Button
                  type="button"
                  size="extra-small"
                  variant={chartMode === "harness" ? "primary" : "secondary"}
                  onClick={() => setChartMode("harness")}
                >
                  Biểu đồ phân tích
                </Button>
              )}
              {chartItems.length > 0 && (
                <>
                  <Button
                    type="button"
                    size="extra-small"
                    variant={chartMode === "bar" ? "primary" : "secondary"}
                    onClick={() => setChartMode("bar")}
                    data-testid="rca-chart-mode-bar"
                  >
                    Biểu đồ cột
                  </Button>
                  <Button
                    type="button"
                    size="extra-small"
                    variant={chartMode === "table" ? "primary" : "secondary"}
                    onClick={() => setChartMode("table")}
                    data-testid="rca-chart-mode-table"
                  >
                    Bảng số liệu
                  </Button>
                </>
              )}
            </div>
          </div>
          <InsightChart
            title={activeChart.title}
            report={activeChart.report}
            lang={activeChart.lang}
            streaming={activeChart.streaming}
          />
        </Card>
      )}

      {answer && (
        <div className="space-y-2.5" data-testid="rca-attribution-list">
          <strong className="block text-foreground">
            Nguyên nhân chính và mức đóng góp ({answer.primaryCauses.length})
          </strong>

          {mixedCauseAxes && (
            <p className="m-0 text-muted-foreground">
              Các yếu tố cấu thành chỉ số và các phân khúc giải thích cùng một biến động. Không cộng tỷ lệ giữa hai nhóm.
            </p>
          )}
          {answer.primaryCauses.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border p-3 text-muted-foreground">
              Không xác định được nguyên nhân cốt lõi vượt ngưỡng ý nghĩa.
            </div>
          ) : (
            <ul className="stagger-children m-0 list-none space-y-2.5 p-0">
              {answer.primaryCauses.map((cause, index) => {
                const pathLabel =
                  cause.dimensionPath.length > 0
                    ? cause.dimensionPath.join(" → ")
                    : (cause.dimensionValue ?? cause.dimensionOrFactor);
                const barWidth = Math.min(100, Math.max(4, Math.abs(cause.contributionPct)));
                const drawerKey = `cause-${cause.stepId}-${index}`;
                const sqlOpen = Boolean(openSqlDrawers[drawerKey]);
                const grossShare =
                  offsettingSummary && offsettingSummary.grossMovement > 0
                    ? (Math.abs(cause.delta) / offsettingSummary.grossMovement) * 100
                    : null;

                return (
                  <li
                    key={`${cause.stepId}-${index}`}
                    data-testid={`rca-cause-card-${cause.stepId}`}
                    className={cn(
                      "space-y-2.5 rounded-xl border border-border/80 border-l-[3px] bg-background/75 p-3.5 shadow-xs transition-all duration-200 hover:border-border hover:bg-card hover:shadow-sm motion-reduce:transition-none",
                      cause.delta < 0 ? "border-l-destructive" : "border-l-primary",
                    )}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-muted text-[11px] font-bold text-muted-foreground tabular-nums">
                            {index + 1}
                          </span>
                          <strong className="text-sm text-foreground">{pathLabel}</strong>
                        </div>
                        {cause.summaryVi && (
                          <p className="m-0 leading-relaxed text-foreground">{cause.summaryVi}</p>
                        )}
                        {!cause.summaryVi && cause.hypothesis && (
                          <p className="m-0 text-muted-foreground">{cause.hypothesis}</p>
                        )}
                      </div>
                      <div className="text-right tabular-nums">
                        <div
                          className={cn(
                            "text-sm font-bold",
                            cause.delta < 0 ? "text-destructive" : "text-primary",
                          )}
                        >
                          {formatSignedDelta(cause.delta, effectiveMetric, effectiveMetricType)}
                        </div>
                        <div className="font-semibold text-foreground">
                          Đóng góp: {formatSignedPct(cause.contributionPct)}
                        </div>
                        {grossShare !== null && (
                          <div className="text-muted-foreground">
                            Tỷ trọng gộp: {grossShare.toFixed(1)}%
                          </div>
                        )}
                      </div>
                    </div>

                    <div
                      className="h-2.5 w-full overflow-hidden rounded-full bg-muted/80 ring-1 ring-inset ring-border/60"
                      role="progressbar"
                      aria-label={`Mức đóng góp của ${pathLabel}`}
                      aria-valuenow={Math.round(Math.abs(cause.contributionPct))}
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      <div
                        data-testid="rca-contribution-bar"
                        className={cn(
                          "h-full rounded-full transition-all",
                          cause.delta < 0 ? "bg-destructive" : "bg-primary",
                        )}
                        style={{ width: `${barWidth}%` }}
                      />
                    </div>

                    {cause.sql && (
                      <div className="space-y-1.5">
                        <Button
                          type="button"
                          variant="secondary"
                          size="extra-small"
                          aria-expanded={sqlOpen}
                          aria-controls={`rca-cause-sql-drawer-${cause.stepId}`}
                          data-testid={`rca-cause-sql-toggle-${cause.stepId}`}
                          iconLeft={
                            sqlOpen ? (
                              <ChevronDown className="size-3.5" aria-hidden="true" />
                            ) : (
                              <ChevronRight className="size-3.5" aria-hidden="true" />
                            )
                          }
                          onClick={() => toggleSqlDrawer(drawerKey)}
                        >
                          {sqlOpen
                            ? `Ẩn bằng chứng (${pathLabel})`
                            : `Xem bằng chứng (${pathLabel})`}
                        </Button>
                        {sqlOpen && (
                          <div
                            id={`rca-cause-sql-drawer-${cause.stepId}`}
                            data-testid={`rca-cause-sql-drawer-${cause.stepId}`}
                          >
                            <CodeBlock language="sql" codeString={cause.sql} />
                          </div>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </Card>
  );
}
