import type { AnalysisPlan, PlanStep, RootCauseAnswer } from "@shared/contracts";
import type { ChatRootCauseState } from "@/chat";

export interface InspectorExecution {
  steps: PlanStep[];
  unexploredBranches: RootCauseAnswer["unexploredBranches"];
  metricName: string;
  metricType: AnalysisPlan["metricType"];
  verifiedStepIds: string[];
  causeEvidence: Array<{ stepId: string; label: string; sql: string }>;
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
