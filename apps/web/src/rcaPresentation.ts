import type {
  AnalysisPlan,
  MetricType,
  PlanStep,
  RootCauseAnswer,
  RootCauseItem,
  TimePeriod,
} from "@shared/contracts";
import type { ChatRootCauseState } from "@/chat";

export interface InspectorExecution {
  steps: PlanStep[];
  unexploredBranches: RootCauseAnswer["unexploredBranches"];
  metricName: string;
  metricType: AnalysisPlan["metricType"];
  verifiedStepIds: string[];
  causeEvidence: Array<{ stepId: string; label: string; sql: string }>;
}

export interface RcaOffsettingSummary {
  positiveCount: number;
  negativeCount: number;
  grossMovement: number;
  isNearZeroNet: boolean;
  positiveSum: number;
  negativeSum: number;
}

function formatPeriodDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!match) return iso;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

export function formatPeriodRange(period: TimePeriod | null | undefined): string | undefined {
  if (!period) return undefined;
  return `${formatPeriodDate(period.start)} → ${formatPeriodDate(period.end)}`;
}

export function computeRcaOffsettingSummary(input: {
  answer?: RootCauseAnswer | null;
  steps: ReadonlyArray<PlanStep>;
  absDelta?: number;
  metricType: MetricType;
  mixedCauseAxes: boolean;
}): RcaOffsettingSummary | null {
  const { answer, steps, absDelta, metricType, mixedCauseAxes } = input;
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
      : metricType === "ratio"
        ? []
        : steps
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
  const netDelta = absDelta ?? items.reduce((sum, item) => sum + item.delta, 0);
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
}

export function formatMetricValue(
  value: number,
  metricName: string,
  metricType?: AnalysisPlan["metricType"],
): string {
  if (!Number.isFinite(value)) return "—";
  const lower = metricName.toLowerCase();
  if (lower.includes("rate") || lower.includes("ratio") || lower.includes("pct")) {
    const pct = Math.abs(value) <= 1 ? value * 100 : value;
    return `${pct.toFixed(2)}%`;
  }
  if (lower.includes("order") && !lower.includes("aov") && metricType === "additive") {
    return `${value.toLocaleString("vi-VN")} đơn`;
  }
  if (Math.abs(value) >= 1_000_000_000) {
    return `${(value / 1_000_000_000).toFixed(2)} tỷ VNĐ`;
  }
  if (Math.abs(value) >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")} triệu VNĐ`;
  }
  return `${value.toLocaleString("vi-VN")} VNĐ`;
}

export function formatSignedDelta(
  value: number,
  metricName: string,
  metricType?: AnalysisPlan["metricType"],
): string {
  if (!Number.isFinite(value)) return "—";
  const sign = value > 0 ? "+" : value < 0 ? "-" : "";
  if (metricName === "return_rate") return `${sign}${(Math.abs(value) * 100).toFixed(2)} điểm phần trăm`;
  return `${sign}${formatMetricValue(Math.abs(value), metricName, metricType)}`;
}

export function formatSignedPct(value: number): string {
  if (!Number.isFinite(value)) return "0.0%";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(1)}%`;
}

export function formatContributionPct(value: number): string {
  if (!Number.isFinite(value)) return "0.0%";
  return `${value.toFixed(1)}%`;
}

export function unexploredReasonLabel(reason: string): string {
  switch (reason) {
    case "MAX_QUERIES_REACHED":
      return "Chạm giới hạn số truy vấn";
    case "MAX_DEPTH_REACHED":
      return "Chạm giới hạn độ sâu";
    case "PRUNED_BELOW_THRESHOLD":
      return "Cắt tỉa dưới ngưỡng đóng góp";
    default:
      return reason;
  }
}

const RCA_SEGMENT_LABELS: Record<string, string> = {
  formula: "Yếu tố cấu thành",
  delivered_aov: "Giá trị đơn hàng trung bình",
  aov: "Giá trị đơn hàng trung bình",
  delivered_orders: "Số lượng đơn giao thành công",
  returned_orders: "Số lượng đơn bị hoàn trả",
  total_orders: "Tổng số lượng đơn hàng",
  orders: "Số lượng đơn hàng",
  delivered_revenue: "Doanh thu từ đơn giao thành công",
  return_deductions: "Khoản khấu trừ do hoàn trả",
  returns: "Đơn hoàn trả",
  return_rate: "Tỷ lệ hoàn trả",
  cancellation_rate: "Tỷ lệ hủy đơn",
  net_revenue: "Doanh thu thuần",
  gmv: "Tổng giá trị giao dịch",
  review_score_avg: "Điểm đánh giá trung bình",
  region: "Khu vực",
  region_group: "Khu vực",
  channel: "Kênh bán",
  channel_id: "Kênh bán",
  category: "Ngành hàng",
  payment_method: "Phương thức thanh toán",
  province: "Tỉnh/Thành phố",
};

export function formatRcaSegmentLabel(segment: string): string {
  const trimmed = segment.trim();
  const mapped = RCA_SEGMENT_LABELS[trimmed.toLowerCase()];
  if (mapped) return mapped;
  if (/^[a-z0-9_]+$/i.test(trimmed)) {
    return trimmed.replaceAll("_", " ");
  }
  return trimmed;
}

export function formatRcaPathLabel(
  dimensionPath: readonly string[],
  fallback?: string,
  separator = " → ",
): string {
  const parts =
    dimensionPath.length > 0 && dimensionPath[0]?.toLowerCase() === "formula"
      ? dimensionPath.slice(1)
      : dimensionPath;
  if (parts.length > 0) {
    return parts.map(formatRcaSegmentLabel).join(separator);
  }
  return fallback ? formatRcaSegmentLabel(fallback) : "";
}

export function formatRcaSummaryNatural(summaryVi: string): string {
  const trimmed = summaryVi.trim();
  if (!trimmed) return "";
  let text = trimmed.replace(/^Tổ hợp\s*\[[^\]]+\]\s*:\s*/i, "");
  text = text.replace(/\b(giảm|tăng)\s+-(\d)/gi, "$1 $2");
  text = text.replace(/(\d+\.\d{3,})\s*(điểm phần trăm|%)/gi, (_, num: string, unit: string) => {
    const parsed = Number(num);
    return Number.isFinite(parsed) ? `${parsed.toFixed(2)} ${unit}` : `${num} ${unit}`;
  });
  text = text.replace(/\(([\d.,]+%)\s+tổng biến động\)\.?$/i, "— chiếm $1 tổng biến động.");
  if (text.length > 0) {
    text = text.charAt(0).toUpperCase() + text.slice(1);
  }
  return text;
}

const FACTOR_UNITS: Record<string, { label: string; kind: "count" | "vnd" }> = {
  delivered_orders: { label: "Số lượng đơn giao thành công", kind: "count" },
  delivered_aov: { label: "Giá trị đơn hàng trung bình", kind: "vnd" },
  return_deductions: { label: "Khoản khấu trừ do hoàn trả", kind: "vnd" },
  delivered_revenue: { label: "Doanh thu từ đơn giao thành công", kind: "vnd" },
  returned_orders: { label: "Số lượng đơn bị hoàn trả", kind: "count" },
  total_orders: { label: "Tổng số lượng đơn hàng", kind: "count" },
};

function formatFactorUnitValue(kind: "count" | "vnd", val: number): string {
  if (!Number.isFinite(val)) return "—";
  if (kind === "count") return `${Math.round(val).toLocaleString("vi-VN")} đơn`;
  return formatMetricValue(val, "net_revenue", "additive");
}

export function formatFactorPeriodSummary(
  factor: string,
  periodValues: { baseline: number; current: number },
): string | null {
  const meta = FACTOR_UNITS[factor.toLowerCase()];
  if (!meta) return null;
  const delta = periodValues.current - periodValues.baseline;
  const verb = delta > 0 ? "tăng" : delta < 0 ? "giảm" : "giữ nguyên";
  const baseStr = formatFactorUnitValue(meta.kind, periodValues.baseline);
  const currStr = formatFactorUnitValue(meta.kind, periodValues.current);
  if (delta === 0) return `${meta.label} giữ nguyên ở mức ${currStr}`;
  const moveVerb = delta > 0 ? "lên" : "xuống";
  const sign = delta > 0 ? "+" : "-";
  const deltaStr = `${sign}${formatFactorUnitValue(meta.kind, Math.abs(delta))}`;
  const pct = periodValues.baseline !== 0 ? (delta / Math.abs(periodValues.baseline)) * 100 : null;
  const pctStr = pct !== null && Number.isFinite(pct) ? `, ${pct > 0 ? "+" : ""}${pct.toFixed(1)}%` : "";
  return `${meta.label} ${verb} từ ${baseStr} ${moveVerb} ${currStr} (${deltaStr}${pctStr})`;
}

export function resolveRcaSteps(
  stepsProp: PlanStep[] | undefined,
  plan: AnalysisPlan | null | undefined,
  answer: RootCauseAnswer | null | undefined,
): PlanStep[] {
  if (stepsProp && stepsProp.length > 0) return stepsProp;
  if (plan?.steps && plan.steps.length > 0) return plan.steps;
  if (!answer) return [];
  const fromCauses: PlanStep[] = answer.primaryCauses.map((cause) => ({
    stepId: cause.stepId,
    axis: cause.axis,
    dimensionOrFactor: cause.dimensionOrFactor,
    dimensionValue: cause.dimensionValue,
    dimensionPath: cause.dimensionPath,
    parentId: null,
    depth: Math.max(0, cause.dimensionPath.length - 1),
    status: "done",
    delta: cause.delta,
    contributionPct: cause.contributionPct,
    sql: cause.sql,
    retryCount: 0,
    hypothesis: cause.hypothesis,
  }));
  const fromUnexplored: PlanStep[] = answer.unexploredBranches.map((ub, index) => ({
    stepId: `skipped_${ub.dimensionOrFactor}_${index}`,
    axis: ub.axis,
    dimensionOrFactor: ub.dimensionOrFactor,
    dimensionValue: ub.dimensionValue,
    dimensionPath: ub.dimensionValue ? [ub.dimensionValue] : [ub.dimensionOrFactor],
    parentId: ub.parentId,
    depth: 0,
    status: "skipped",
    delta: 0,
    contributionPct: 0,
    sql: null,
    retryCount: 0,
    hypothesis: unexploredReasonLabel(ub.reason),
  }));
  return [...fromCauses, ...fromUnexplored];
}

export function detectPremiseContradiction(
  question: string | undefined,
  explicitDirection: "increase" | "decrease" | undefined,
  absDelta: number | undefined,
): boolean {
  if (absDelta === undefined || !Number.isFinite(absDelta) || absDelta === 0) {
    return false;
  }
  if (explicitDirection === "decrease" && absDelta > 0) return true;
  if (explicitDirection === "increase" && absDelta < 0) return true;
  if (!question) return false;
  const q = question.toLowerCase();
  const hasInc = /(?:tăng|tăng vọt|tăng trưởng|đột biến|cao hơn|spike|surge|increase)/i.test(q);
  const hasDec = /(?:giảm|sụt giảm|tụt|rơi|thấp hơn|suy giảm|drop|decrease|plummet)/i.test(q);
  if (hasDec && !hasInc && absDelta > 0) return true;
  if (hasInc && !hasDec && absDelta < 0) return true;
  return false;
}

export function hasFalseRcaPremise(rootCause: ChatRootCauseState): boolean {
  const { answer, plan } = rootCause;
  return Boolean(
    rootCause.falsePremise ||
    rootCause.status === "false_premise" ||
    plan?.isValidBaseline === false ||
    detectPremiseContradiction(
      answer?.question ?? plan?.question,
      plan?.direction,
      rootCause.absDelta ?? answer?.absDelta ?? plan?.absDelta,
    )
  );
}

function joinVietnameseList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} và ${items[1]}`;
  return `${items.slice(0, -1).join(", ")} và ${items[items.length - 1]}`;
}

export function buildRcaCausalNarrative(input: {
  primaryCauses: ReadonlyArray<RootCauseItem>;
  metricName: string;
  metricType: MetricType;
  baselineVal?: number;
  currentVal?: number;
  absDelta?: number;
  pctDelta?: number | null;
  steps?: ReadonlyArray<PlanStep>;
}): string | null {
  if (input.primaryCauses.length === 0 || input.absDelta === undefined) return null;

  const sortByImpact = (a: RootCauseItem, b: RootCauseItem) =>
    Math.abs(b.delta) - Math.abs(a.delta);

  const formulaCauses = input.primaryCauses
    .filter((c) => c.axis === "formula")
    .sort(sortByImpact);
  const dimensionCauses = input.primaryCauses
    .filter((c) => c.axis !== "formula")
    .sort(sortByImpact)
    .slice(0, 3);

  if (formulaCauses.length === 0 && dimensionCauses.length === 0) return null;

  const metricLabel = formatRcaSegmentLabel(input.metricName);
  const directionWord = input.absDelta < 0 ? "giảm" : "tăng";
  const absAmount = formatMetricValue(Math.abs(input.absDelta), input.metricName, input.metricType);
  const relPct =
    input.pctDelta !== undefined
      ? input.pctDelta
      : input.baselineVal !== undefined && input.baselineVal !== 0
        ? (input.absDelta / Math.abs(input.baselineVal)) * 100
        : null;
  const pctPart =
    relPct !== null && Number.isFinite(relPct) ? `${formatSignedPct(relPct)}, ` : "";

  let rangeDetail = "";
  if (input.baselineVal !== undefined && input.currentVal !== undefined) {
    const baseStr = formatMetricValue(input.baselineVal, input.metricName, input.metricType);
    const currStr = formatMetricValue(input.currentVal, input.metricName, input.metricType);
    const moveVerb = input.absDelta < 0 ? "xuống" : "lên";
    rangeDetail = ` (${pctPart}từ ${baseStr} ${moveVerb} ${currStr})`;
  } else if (pctPart) {
    rangeDetail = ` (${pctPart.replace(/, $/, "")})`;
  }

  const sentences: string[] = [
    `${metricLabel} ${directionWord} ${absAmount}${rangeDetail}.`,
  ];

  if (formulaCauses.length > 0) {
    const formulaTexts = formulaCauses.map((cause) => {
      const impactVerb = cause.delta < 0 ? "làm giảm" : "làm tăng";
      const impactAmt = formatMetricValue(Math.abs(cause.delta), input.metricName, input.metricType);
      const share = formatContributionPct(Math.abs(cause.contributionPct));
      if (cause.periodValues) {
        const mv = formatFactorPeriodSummary(cause.dimensionOrFactor, cause.periodValues);
        if (mv) return `${mv} (${impactVerb} ${impactAmt}, chiếm ${share})`;
      }
      const label = formatRcaPathLabel(
        cause.dimensionPath,
        cause.dimensionValue ?? cause.dimensionOrFactor,
      );
      return `${label} ${impactVerb} ${impactAmt} (chiếm ${share})`;
    });
    sentences.push(`Theo cấu thành chỉ số, ${joinVietnameseList(formulaTexts)}.`);
  }

  if (dimensionCauses.length > 0) {
    const causeIds = new Set(input.primaryCauses.map((c) => c.stepId));
    const leadParent = (input.steps ?? [])
      .filter(
        (s) =>
          s.axis === "dimension" &&
          s.parentId === null &&
          s.status === "done" &&
          !causeIds.has(s.stepId) &&
          Math.abs(s.contributionPct) >= 30,
      )
      .sort((a, b) => Math.abs(b.contributionPct) - Math.abs(a.contributionPct))[0];

    const dimTexts = dimensionCauses.map((cause) => {
      const label = formatRcaPathLabel(
        cause.dimensionPath,
        cause.dimensionValue ?? cause.dimensionOrFactor,
      );
      const verb = cause.delta < 0 ? "giảm" : "tăng";
      const amt = formatMetricValue(Math.abs(cause.delta), input.metricName, input.metricType);
      const share = formatContributionPct(Math.abs(cause.contributionPct));
      return `${label} (${verb} ${amt}, chiếm ${share})`;
    });

    if (leadParent) {
      const pLabel = formatRcaSegmentLabel(leadParent.dimensionValue ?? leadParent.dimensionOrFactor);
      const pVerb = leadParent.delta < 0 ? "giảm" : "tăng";
      const pAmt = formatMetricValue(Math.abs(leadParent.delta), input.metricName, input.metricType);
      const pShare = formatContributionPct(Math.abs(leadParent.contributionPct));
      sentences.push(
        `Xét theo phân khúc, biến động tập trung tại ${pLabel} (${pVerb} ${pAmt}, chiếm ${pShare}), nổi bật ở ${joinVietnameseList(dimTexts)}.`,
      );
    } else {
      sentences.push(`Xét theo phân khúc, biến động chủ yếu đến từ ${joinVietnameseList(dimTexts)}.`);
    }
  }

  return sentences.join(" ");
}

export function buildInspectorExecution(rootCause: ChatRootCauseState): InspectorExecution | undefined {
  if (hasFalseRcaPremise(rootCause)) return undefined;
  const { answer, plan } = rootCause;
  const steps = resolveRcaSteps(rootCause.steps, plan, answer);
  const unexploredBranches = answer?.unexploredBranches ?? plan?.unexploredBranches ?? [];
  if (steps.length === 0 && unexploredBranches.length === 0) return undefined;
  const causeEvidence = (answer?.primaryCauses ?? []).flatMap((cause) => {
    if (!cause.sql || steps.some((step) => step.stepId === cause.stepId && step.sql === cause.sql)) {
      return [];
    }
    const label = cause.dimensionPath.length > 0
      ? cause.dimensionPath.join(" → ")
      : (cause.dimensionValue ?? cause.dimensionOrFactor);
    return [{ stepId: cause.stepId, label, sql: cause.sql }];
  });

  const verifiedStepIds = plan
    ? (plan.segmentAttributionStatus === "verified" ? steps.map((step) => step.stepId) : [])
    : (answer?.primaryCauses.map((cause) => cause.stepId) ?? []);

  return {
    steps,
    unexploredBranches,
    verifiedStepIds,
    causeEvidence,
    metricName: rootCause.metricName ?? answer?.metricName ?? plan?.metricName ?? "net_revenue",
    metricType: answer?.metricType ?? plan?.metricType ?? "additive",
  };
}
