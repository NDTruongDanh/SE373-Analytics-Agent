import {
  readRcaRelativeChange,
  type AnalysisPlan,
  type EvidencePointer,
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
  Code2,
  GitBranch,
} from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { InsightChart, buildChartView, isTrustedOpenuiLang } from "@/charts";
import { SaveChartButton } from "@/components/SaveChartButton";
import { InsightPreviewTable } from "@/components/InsightPanel";
import { cn } from "@/lib/utils";
import {
  buildRcaCausalNarrative,
  detectPremiseContradiction,
  formatContributionPct,
  formatFactorPeriodSummary,
  formatMetricValue,
  formatRcaPathLabel,
  formatRcaSummaryNatural,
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
  resultPreview?: Record<string, unknown>[];
  previewRequest?: number;
  activeEvidence?: EvidencePointer | null;
  onClearEvidence?: () => void;
  headerAction?: ReactNode;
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

type ContributionChartMode = "bar" | "horizontal" | "donut" | "table";
type RcaChartMode = ContributionChartMode | "harness" | "line";

const RCA_CHART_MODES: Record<RcaChartMode, { label: string }> = {
  harness: { label: "Biểu đồ phân tích" },
  bar: { label: "Biểu đồ cột" },
  horizontal: { label: "Thanh ngang" },
  donut: { label: "Vành khuyên" },
  line: { label: "Đường so sánh hai kỳ" },
  table: { label: "Bảng số liệu" },
};

function buildGeneratedOpenuiChart(
  title: string,
  items: ChartableEntry[],
  mode: ContributionChartMode,
): { report: InsightReport; lang: string } | null {
  if (items.length === 0) return null;
  const bounded = items.slice(0, 10);
  const labels = bounded.map((item) => item.label.slice(0, 80) || "Nhánh");
  const deltas = bounded.map((item) => Number(item.delta.toFixed(2)));
  const contributions = bounded.map((item) => Number(item.contributionPct.toFixed(2)));
  const safeTitle = title.slice(0, 200) || "Phân rã nguyên nhân gốc rễ";
  const titleLine = `title = TextContent(${JSON.stringify(safeTitle)}, "large-heavy")`;

  if (mode === "donut") {
    const values = bounded.map(({ delta }) => Math.abs(delta));
    return {
      report: {
        chartType: "pie",
        chartSpec: { chart: "PieChart", labels, values, variant: "donut" },
        chartReason: "Tỷ trọng theo độ lớn biến động của các nguyên nhân hiển thị.",
        insights: [],
        caveats: [],
      },
      lang: [
        "root = Card([title, chart, scope])",
        titleLine,
        'chart = PieChart(labels, values, "donut")',
        `labels = ${JSON.stringify(labels)}`,
        `values = ${JSON.stringify(values)}`,
        'scope = TextContent("Tỷ trọng tính trên các nguyên nhân hiển thị.", "default")',
      ].join("\n"),
    };
  }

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
      titleLine,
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
    titleLine,
    `chart = ${mode === "horizontal" ? "HorizontalBarChart" : "BarChart"}(labels, [s1], "grouped")`,
    `labels = ${JSON.stringify(labels)}`,
    `s1 = Series("Đóng góp (%)", ${JSON.stringify(contributions)})`,
  ].join("\n");
  return { report, lang };
}

function buildPeriodChart(title: string, baseline: number, current: number) {
  const labels = ["Kỳ mốc", "Kỳ phân tích"];
  const values = [baseline, current];
  const report: InsightReport = {
    chartType: "line",
    chartSpec: {
      chart: "LineChart",
      labels,
      series: [{ category: "Giá trị chỉ số", values }],
      variant: "linear",
    },
    chartReason: "So sánh giá trị tổng hợp giữa kỳ mốc và kỳ phân tích.",
    insights: [],
    caveats: [],
  };
  const lang = [
    "root = Card([title, chart, scope])",
    `title = TextContent(${JSON.stringify(title.slice(0, 200))}, "large-heavy")`,
    'chart = LineChart(labels, [s1], "linear")',
    `labels = ${JSON.stringify(labels)}`,
    `s1 = Series("Giá trị chỉ số", ${JSON.stringify(values)})`,
    'scope = TextContent("Mỗi điểm là một giá trị tổng hợp của cả kỳ.", "default")',
  ].join("\n");
  return { title, report, lang, streaming: false };
}

function formatPeriodDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!match) return iso;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

function formatPeriodRange(period: TimePeriod | null | undefined): string | undefined {
  if (!period) return undefined;
  return `${formatPeriodDate(period.start)} → ${formatPeriodDate(period.end)}`;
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
  resultPreview,
  previewRequest,
  activeEvidence,
  onClearEvidence,
  headerAction,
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
        label: formatRcaPathLabel(
          cause.dimensionPath,
          cause.dimensionValue ?? cause.dimensionOrFactor,
          " > ",
        ),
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
        label: formatRcaPathLabel(
          step.dimensionPath,
          step.dimensionValue ?? step.dimensionOrFactor,
          " > ",
        ),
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

  const [chartMode, setChartMode] = useState<RcaChartMode | null>(null);
  useEffect(() => {
    if (previewRequest !== undefined) setChartMode("table");
  }, [previewRequest]);
  const hasPeriodValues = effectiveBaselineVal !== undefined && Number.isFinite(effectiveBaselineVal) &&
    effectiveCurrentVal !== undefined && Number.isFinite(effectiveCurrentVal);
  const hasDonutData = Boolean(
    answer?.mathVerified && !mixedCauseAxes && chartItems.length >= 2 && chartItems.length <= 6 &&
    chartItems.every(({ delta }) => delta !== 0 && Math.sign(delta) === Math.sign(chartItems[0]!.delta)),
  );
  const availableModes: RcaChartMode[] = [];
  if (hasTrustedExternalViz) availableModes.push("harness");
  if (chartItems.length > 0) availableModes.push("bar", "horizontal");
  if (hasDonutData) availableModes.push("donut");
  if (hasPeriodValues) availableModes.push("line");
  const previewRows = resultPreview ?? [];
  if (chartItems.length > 0 || previewRows.length > 0) availableModes.push("table");
  const selectedMode = chartMode !== null && availableModes.includes(chartMode) ? chartMode : availableModes[0];
  const showPreview = selectedMode === "table" && previewRows.length > 0;
  const [baselineSqlOpen, setBaselineSqlOpen] = useState(false);

  const activeChart = useMemo(() => {
    if (selectedMode === "harness" && viz) {
      return {
        title: viz.title ?? effectiveQuestion ?? "Biểu đồ phân rã nguyên nhân",
        report: viz.report,
        lang: viz.openuiLang,
        streaming: viz.streaming ?? false,
      };
    }
    if (!selectedMode || selectedMode === "harness") return null;
    if (selectedMode === "line") {
      return hasPeriodValues
        ? buildPeriodChart(`So sánh hai kỳ · ${effectiveQuestion ?? effectiveMetric}`, effectiveBaselineVal, effectiveCurrentVal)
        : null;
    }
    const question = effectiveQuestion ?? `Phân rã biến động ${effectiveMetric}`;
    const title = selectedMode === "horizontal" || selectedMode === "donut"
      ? `${RCA_CHART_MODES[selectedMode].label} · ${question}`
      : question;
    const generated = buildGeneratedOpenuiChart(title, chartItems, selectedMode);
    if (!generated) return null;
    return {
      title,
      report: generated.report,
      lang: generated.lang,
      streaming: false,
    };
  }, [selectedMode, viz, effectiveQuestion, effectiveMetric, chartItems, hasPeriodValues, effectiveBaselineVal, effectiveCurrentVal]);

  const offsettingSummary = useMemo(() => {
    if (mixedCauseAxes) return null;
    const items =
      answer && answer.primaryCauses.length > 0
        ? answer.primaryCauses.map((c) => ({
            label: formatRcaPathLabel(
              c.dimensionPath,
              c.dimensionValue ?? c.dimensionOrFactor,
              " > ",
            ),
            delta: c.delta,
            contributionPct: c.contributionPct,
          }))
        : effectiveMetricType === "ratio" ? [] : effectiveSteps
            .filter((s) => s.status === "done" && s.axis === "dimension")
            .map((s) => ({
              label: formatRcaPathLabel(
                s.dimensionPath,
                s.dimensionValue ?? s.dimensionOrFactor,
                " > ",
              ),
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
        className="@container flex min-w-0 flex-col gap-4 rounded-2xl border border-destructive/40 bg-card/85 p-4 text-sm shadow-sm"
        data-testid="root-cause-view"
        aria-label="Kết quả kiểm chứng tiền đề"
      >
        <div className="space-y-2 border-b border-border pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Tag
              variant="danger"
              size="sm"
              icon={<AlertOctagon className="size-3" aria-hidden="true" />}
              text="Tiền đề không khớp dữ liệu"
            />
            {headerAction}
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
          <div className="grid gap-3 @xl:grid-cols-3">
            <Card variant="sunk" width="full" className="gap-1 p-3">
              <span className="text-xs font-semibold text-muted-foreground">
                Kỳ cơ sở
              </span>
              <MetricIndicatorInline
                value={
                  effectiveBaselineVal !== undefined
                    ? formatMetricValue(effectiveBaselineVal, effectiveMetric, effectiveMetricType)
                    : "—"
                }
                subtext={formatPeriodRange(effectiveBaselinePeriod)}
              />
            </Card>
            <Card variant="sunk" width="full" className="gap-1 p-3">
              <span className="text-xs font-semibold text-muted-foreground">
                Kỳ phân tích
              </span>
              <MetricIndicatorInline
                value={
                  effectiveCurrentVal !== undefined
                    ? formatMetricValue(effectiveCurrentVal, effectiveMetric, effectiveMetricType)
                    : "—"
                }
                subtext={formatPeriodRange(effectiveCurrentPeriod)}
              />
            </Card>
            <Card variant="sunk" width="full" className="gap-1 p-3">
              <span className="text-xs font-semibold text-muted-foreground">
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
              aria-expanded={baselineSqlOpen}
              aria-controls="rca-sql-drawer-baseline"
              data-testid="rca-sql-toggle-baseline"
              iconLeft={<Code2 className="size-3.5" aria-hidden="true" />}
              onClick={() => setBaselineSqlOpen((open) => !open)}
            >
              {baselineSqlOpen
                ? "Ẩn cách kiểm chứng"
                : "Xem cách kiểm chứng"}
            </Button>
            {baselineSqlOpen && (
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
      className="@container flex min-w-0 flex-col gap-4 rounded-2xl border border-border/90 bg-card/85 p-4 text-sm shadow-sm"
      data-testid="root-cause-view"
      aria-label="Báo cáo phân tích nguyên nhân gốc rễ"
    >
      <div className="space-y-3 border-b border-border pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Tag
            variant="info"
            size="sm"
            icon={<GitBranch className="size-3" aria-hidden="true" />}
            text="Phân tích nguyên nhân"
          />
          {headerAction}
        </div>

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
          className="grid gap-3 @xl:grid-cols-3"
          data-testid="rca-baseline-summary"
        >
          <Card variant="sunk" width="full" className="gap-1 p-3">
            <span className="text-xs font-semibold text-muted-foreground">Kỳ mốc</span>
            <MetricIndicatorInline
              value={
                effectiveBaselineVal !== undefined
                  ? formatMetricValue(effectiveBaselineVal, effectiveMetric, effectiveMetricType)
                  : "—"
              }
              subtext={formatPeriodRange(effectiveBaselinePeriod)}
            />
          </Card>
          <Card variant="sunk" width="full" className="gap-1 p-3">
            <span className="text-xs font-semibold text-muted-foreground">
              Kỳ phân tích
            </span>
            <MetricIndicatorInline
              value={
                effectiveCurrentVal !== undefined
                  ? formatMetricValue(effectiveCurrentVal, effectiveMetric, effectiveMetricType)
                  : "—"
              }
              subtext={formatPeriodRange(effectiveCurrentPeriod)}
            />
          </Card>
          <Card variant="sunk" width="full" className="gap-1 p-3">
            <span className="text-xs font-semibold text-muted-foreground">
              Biến động tổng
            </span>
            <MetricIndicatorInline
              className={(effectiveAbsDelta ?? 0) < 0 ? "text-destructive" : "text-primary"}
              value={formattedDeltaSummary}
            />
          </Card>
        </div>
      )}

      {(() => {
        const narrative =
          answer?.narrativeVi?.trim() ||
          (answer &&
            buildRcaCausalNarrative({
              primaryCauses: answer.primaryCauses,
              metricName: effectiveMetric,
              metricType: effectiveMetricType,
              baselineVal: effectiveBaselineVal,
              currentVal: effectiveCurrentVal,
              absDelta: effectiveAbsDelta,
              pctDelta: effectivePctDelta,
              steps: effectiveSteps,
            }));
        if (!narrative) return null;
        const paragraphs = narrative
          .split(/\n{2,}/)
          .map((p) => p.trim())
          .filter(Boolean);
        return (
          <div
            data-testid="rca-causal-narrative"
            className="space-y-1.5 rounded-xl border border-primary/25 border-l-[3px] border-l-primary bg-background/80 px-4 py-3"
          >
            <div className="text-[20px] font-semibold text-primary">Giải thích nguyên nhân</div>
            <div className="space-y-2">
              {paragraphs.map((paragraph, idx) => (
                <p key={idx} className="m-0 text-[16px] leading-relaxed text-foreground">
                  {paragraph}
                </p>
              ))}
            </div>
          </div>
        );
      })()}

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

      {(activeChart || showPreview) && (
        <Card
          variant="sunk"
          width="full"
          className="space-y-3"
          data-testid="rca-openui-chart-section"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 font-semibold text-foreground">
              <BarChart3 className="size-4 text-primary" aria-hidden="true" />
              Biểu đồ đóng góp
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <div
                role="group"
                aria-label="Chọn loại biểu đồ"
                className="flex flex-wrap items-center gap-1 rounded-lg border border-border bg-muted/40 p-1"
              >
                {availableModes.map((mode) => {
                  const { label } = RCA_CHART_MODES[mode];
                  const active = selectedMode === mode;
                  return (
                    <button
                      key={mode}
                      type="button"
                      aria-label={label}
                      title={label}
                      aria-pressed={active}
                      onClick={() => setChartMode(mode)}
                      data-testid={`rca-chart-mode-${mode}`}
                      className={
                        active
                          ? "keyboard-focus rounded-md bg-background px-3 py-1 text-xs font-medium text-foreground shadow-xs"
                          : "keyboard-focus rounded-md px-3 py-1 text-xs text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground"
                      }
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
              {activeChart && !activeChart.streaming && buildChartView(activeChart.title, activeChart.report, activeChart.lang).renderable && (
                <SaveChartButton key={activeChart.lang} chart={activeChart} />
              )}
            </div>
          </div>
          {activeChart && (
            <InsightChart
              title={activeChart.title}
              report={activeChart.report}
              lang={activeChart.lang}
              streaming={activeChart.streaming}
            />
          )}
          {showPreview && (
            <InsightPreviewTable previewRows={previewRows} activeEvidence={activeEvidence} onClearEvidence={onClearEvidence} />
          )}
        </Card>
      )}

      {answer && (
        <div className="space-y-3" data-testid="rca-attribution-list">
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
            <ul className="stagger-children m-0 list-none space-y-3 p-0">
              {answer.primaryCauses.map((cause, index) => {
                const pathLabel = formatRcaPathLabel(
                  cause.dimensionPath,
                  cause.dimensionValue ?? cause.dimensionOrFactor,
                );
                const naturalSummary = cause.summaryVi
                  ? formatRcaSummaryNatural(cause.summaryVi)
                  : "";
                const factorMovement =
                  cause.axis === "formula" &&
                  cause.periodValues &&
                  !naturalSummary.includes("từ ")
                    ? formatFactorPeriodSummary(cause.dimensionOrFactor, cause.periodValues)
                    : null;
                const barWidth = Math.min(100, Math.max(4, Math.abs(cause.contributionPct)));
                const grossShare =
                  offsettingSummary && offsettingSummary.grossMovement > 0
                    ? (Math.abs(cause.delta) / offsettingSummary.grossMovement) * 100
                    : null;

                return (
                  <li
                    key={`${cause.stepId}-${index}`}
                    data-testid={`rca-cause-card-${cause.stepId}`}
                    className={cn(
                      "space-y-3 rounded-xl border border-border/80 border-l-[3px] bg-background/75 p-4 shadow-xs transition-all duration-200 hover:border-border hover:bg-card hover:shadow-sm motion-reduce:transition-none",
                      cause.delta < 0 ? "border-l-destructive" : "border-l-primary",
                    )}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-muted text-xs font-bold text-muted-foreground tabular-nums">
                            {index + 1}
                          </span>
                          <strong className="text-sm text-foreground">{pathLabel}</strong>
                          {mixedCauseAxes && (
                            <Tag
                              size="sm"
                              variant="neutral"
                              text={cause.axis === "formula" ? "Yếu tố cấu thành" : "Phân khúc"}
                            />
                          )}
                        </div>
                        {factorMovement && (
                          <p className="m-0 text-xs text-muted-foreground">{factorMovement}</p>
                        )}
                        {naturalSummary && (
                          <p className="m-0 leading-relaxed text-foreground">{naturalSummary}</p>
                        )}
                        {!naturalSummary && cause.hypothesis && (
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
                          {cause.axis === "formula" ? "Tác động: " : ""}
                          {formatSignedDelta(cause.delta, effectiveMetric, effectiveMetricType)}
                        </div>
                        <div className="font-semibold text-foreground">
                          Đóng góp: {formatContributionPct(cause.contributionPct)}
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
