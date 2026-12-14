import { z } from "zod";

export const StepStatusSchema = z.enum([
  "todo",
  "doing",
  "done",
  "skipped",
  "failed",
]);

export type StepStatus = z.infer<typeof StepStatusSchema>;

export const MetricTypeSchema = z.enum(["additive", "ratio"]);

export type MetricType = z.infer<typeof MetricTypeSchema>;

export const PlanStepAxisSchema = z.enum(["dimension", "formula"]);

export type PlanStepAxis = z.infer<typeof PlanStepAxisSchema>;

export const RCA_DIMENSIONS = ["region", "channel", "category", "product"] as const;
export type RcaDimension = (typeof RCA_DIMENSIONS)[number];

const RCA_FACTORS = {
  net_revenue: ["delivered_orders", "delivered_aov", "return_deductions"],
  aov: ["delivered_revenue", "delivered_orders"],
  return_rate: ["returned_orders", "total_orders"],
} as const;

export function rcaFormulaFactors(metricName: string): readonly string[] {
  return Object.hasOwn(RCA_FACTORS, metricName)
    ? RCA_FACTORS[metricName as keyof typeof RCA_FACTORS]
    : [];
}

export const UnexploredBranchReasonSchema = z.enum([
  "MAX_QUERIES_REACHED",
  "MAX_DEPTH_REACHED",
  "PRUNED_BELOW_THRESHOLD",
]);

export type UnexploredBranchReason = z.infer<typeof UnexploredBranchReasonSchema>;

export const UnexploredBranchSchema = z.object({
  axis: PlanStepAxisSchema.default("dimension"),
  dimensionOrFactor: z.string().min(1),
  dimensionValue: z.string().nullable().default(null),
  parentId: z.string().nullable(),
  reason: UnexploredBranchReasonSchema,
});

export type UnexploredBranch = z.infer<typeof UnexploredBranchSchema>;

export const TimePeriodSchema = z.object({
  start: z.string().min(1),
  end: z.string().min(1),
});

export type TimePeriod = z.infer<typeof TimePeriodSchema>;

export const FormulaComponentsSchema = z.object({
  numerator: z.string().min(1),
  denominator: z.string().min(1),
  formula: z.string().optional(),
});

export type FormulaComponents = z.infer<typeof FormulaComponentsSchema>;

export const ScopedFiltersSchema = z.object({
  region: z.string().min(1).optional(),
  province: z.string().min(1).optional(),
  channel: z.string().min(1).optional(),
  category: z.string().min(1).optional(),
  product: z.string().min(1).optional(),
});

export type ScopedFilters = z.infer<typeof ScopedFiltersSchema>;

export const SegmentAttributionStatusSchema = z.enum([
  "verified",
  "failed",
  "not_applicable",
]);

export type SegmentAttributionStatus = z.infer<
  typeof SegmentAttributionStatusSchema
>;

export const PlanStepSchema = z.object({
  stepId: z.string().min(1),
  axis: PlanStepAxisSchema.default("dimension"),
  dimensionOrFactor: z.string().min(1),
  dimensionValue: z.string().nullable().default(null),
  dimensionPath: z.array(z.string()).default([]),
  parentId: z.string().nullable(),
  depth: z.number().int().min(0).max(4),
  status: StepStatusSchema,
  delta: z.number(),
  contributionPct: z.number(),
  sql: z.string().nullable(),
  periodValues: z.object({ baseline: z.number(), current: z.number() }).optional(),
  errorMessage: z.string().optional(),
  retryCount: z.number().int().min(0).max(2).default(0),
  hypothesis: z.string().optional(),
});

export type PlanStep = z.infer<typeof PlanStepSchema>;

export const AnalysisPlanSchema = z.object({
  question: z.string().min(1),
  metricName: z.string().min(1),
  metricType: MetricTypeSchema,
  direction: z.enum(["increase", "decrease"]).optional(),
  formulaComponents: FormulaComponentsSchema.optional(),
  scopedFilters: ScopedFiltersSchema.optional(),
  currentPeriod: TimePeriodSchema,
  baselinePeriod: TimePeriodSchema,
  baselineVal: z.number(),
  currentVal: z.number(),
  absDelta: z.number(),
  pctDelta: z.number(),
  relativeChangePct: z.number().nullable().optional().describe("Relative change in percent. Null when the baseline is zero. Older payloads may omit this field."),
  isValidBaseline: z.boolean(),
  steps: z.array(PlanStepSchema),
  totalQueriesCount: z.number().int().nonnegative().default(0),
  maxQueriesLimit: z.number().int().positive().default(20),
  maxDepthLimit: z.number().int().positive().default(4),
  drilldownThreshold: z.number().positive().default(30.0),
  unexploredBranches: z.array(UnexploredBranchSchema).default([]),
  residualOtherAbs: z.number().default(0),
  segmentAttributionStatus: SegmentAttributionStatusSchema.optional(),
  segmentCompletenessNote: z.string().optional(),
  asOf: z.iso.datetime({ offset: true }).optional(),
});

export type AnalysisPlan = z.infer<typeof AnalysisPlanSchema>;

export const RootCauseItemSchema = z.object({
  stepId: z.string().min(1),
  axis: PlanStepAxisSchema.default("dimension"),
  dimensionOrFactor: z.string().min(1),
  dimensionValue: z.string().nullable().default(null),
  dimensionPath: z.array(z.string()).default([]),
  delta: z.number(),
  contributionPct: z.number(),
  sql: z.string().nullable(),
  periodValues: z.object({ baseline: z.number(), current: z.number() }).optional(),
  hypothesis: z.string().optional(),
  summaryVi: z.string().optional(),
});

export type RootCauseItem = z.infer<typeof RootCauseItemSchema>;

export const RootCauseAnswerSchema = z.object({
  question: z.string().min(1),
  metricName: z.string().min(1),
  metricType: MetricTypeSchema,
  currentPeriod: TimePeriodSchema,
  baselinePeriod: TimePeriodSchema,
  baselineVal: z.number(),
  currentVal: z.number(),
  absDelta: z.number(),
  pctDelta: z.number(),
  relativeChangePct: z.number().nullable().optional().describe("Relative change in percent. Null when the baseline is zero. Older payloads may omit this field."),
  mathVerified: z.boolean(),
  mathDiffRatio: z.number(),
  primaryCauses: z.array(RootCauseItemSchema),
  residualOtherAbs: z.number(),
  unexploredBranches: z.array(UnexploredBranchSchema),
  totalQueriesCount: z.number().int().nonnegative(),
  narrativeVi: z.string().min(1).optional(),
  finalReportMarkdown: z.string().min(1),
});

export type RootCauseAnswer = z.infer<typeof RootCauseAnswerSchema>;

export function readRcaRelativeChange(value: Pick<AnalysisPlan, "baselineVal" | "pctDelta" | "relativeChangePct">): number | null {
  if (value.baselineVal === 0) return null;
  return value.relativeChangePct === undefined ? value.pctDelta : value.relativeChangePct;
}
