import { describe, expect, it } from "vitest";
import type { AnalysisPlan, PlanStep } from "@shared/contracts";
import {
  createPlan,
  executeAnalysis,
  getDisjointLeafNodes,
  parseRcaIntent,
  synthesizeReport,
  verifyWaterfallAttribution,
  validateBaseline,
  validateRcaPlanEdit,
} from "../src/subgraphs/rootCauseAnalysis.js";

function step(id: string, delta: number, overrides: Partial<PlanStep> = {}): PlanStep {
  return {
    stepId: id, axis: "dimension", dimensionOrFactor: "region", dimensionValue: id,
    dimensionPath: [id], parentId: null, depth: 0, status: "done", delta,
    contributionPct: -delta, sql: "SELECT 1", retryCount: 0, ...overrides,
  };
}

function plan(steps: PlanStep[], overrides: Partial<AnalysisPlan> = {}): AnalysisPlan {
  return {
    question: "Vì sao doanh thu thuần tháng 9/2026 giảm so với tháng 8/2026?",
    metricName: "net_revenue", metricType: "additive", direction: "decrease",
    baselinePeriod: { start: "2026-08-01", end: "2026-08-31" },
    currentPeriod: { start: "2026-09-01", end: "2026-09-30" },
    baselineVal: 200, currentVal: 100, absDelta: -100, pctDelta: -50,
    isValidBaseline: true, steps, totalQueriesCount: 8, maxQueriesLimit: 20,
    maxDepthLimit: 4, drilldownThreshold: 30, residualOtherAbs: 0, unexploredBranches: [],
    ...overrides,
  };
}

describe("RCA verification regressions", () => {
  it("analyzes return-rate growth from zero and renders percentage points instead of currency", async () => {
    const question = "Vì sao return_rate tháng 9/2026 tăng so với tháng 8/2026?";
    const baseline = await validateBaseline(question, parseRcaIntent(question), {
      fetchBaseline: async (_metric, _type, period) => period.start.includes("08") ? 0 : 0.015,
    }, {runId: "zero-baseline", userId: "test"});
    expect(baseline).toMatchObject({ isValidBaseline: true, isSignificant: true, absDelta: 0.015 });
    const answer = synthesizeReport(plan([step("numerator", 0.015, {axis: "formula", contributionPct: 100})], {
      metricName: "return_rate", metricType: "ratio", baselineVal: 0, currentVal: 0.015,
      absDelta: 0.015, pctDelta: 0, direction: "increase",
    }));
    expect(answer.finalReportMarkdown).toContain("1.5000 điểm phần trăm");
    expect(answer.finalReportMarkdown).toContain("không xác định % thay đổi tương đối");
    expect(answer.finalReportMarkdown).not.toContain("VNĐ");
    expect(JSON.parse(JSON.stringify(answer))).toMatchObject({ pctDelta: 0, relativeChangePct: null });
    const approvedPlan = createPlan(question, parseRcaIntent(question), baseline);
    expect(approvedPlan?.relativeChangePct).toBeNull();
  });

  it("rejects overlapping siblings and normalizes a valid edited dimension path", () => {
    const active = plan([]);
    const region = step("central", 0, { dimensionValue: "Miền Trung", status: "todo" });
    const channel = step("shopee", 0, {
      dimensionOrFactor: "channel", dimensionValue: " Shopee ", parentId: "central", status: "todo",
      dimensionPath: ["Sai"], depth: 4,
    });
    expect(validateRcaPlanEdit(active, { action: "modify", steps: [region, { ...channel, parentId: null }] }))
      .toMatchObject({ ok: false });
    expect(validateRcaPlanEdit(active, { action: "modify", steps: [region, channel] })).toMatchObject({
      ok: true, steps: [expect.anything(), { dimensionPath: ["Miền Trung", "Shopee"], depth: 1, dimensionValue: "Shopee" }],
    });
    expect(validateRcaPlanEdit(active, { action: "modify", steps: [
      region, { ...region, stepId: "central-alias", dimensionValue: "Trung" },
    ] })).toMatchObject({ ok: false });
  });
  it.each(["failed", undefined] as const)("withholds unverified ratio dimensions when Shift-Share is %s", (status) => {
    const answer = synthesizeReport(plan([
      step("numerator", -120, { axis: "formula" }),
      step("denominator", 20, { axis: "formula" }),
      step("unverified-region", -700),
    ], { metricType: "ratio", metricName: "aov", segmentAttributionStatus: status }));
    expect(answer.mathVerified).toBe(false);
    expect(answer.primaryCauses.length).toBeGreaterThan(0);
    expect(answer.primaryCauses.every((cause) => cause.axis === "formula")).toBe(true);
    expect(answer.finalReportMarkdown).not.toContain("Cả hai trục");
    expect(answer.finalReportMarkdown).toContain("Chưa kiểm chứng được đóng góp theo phân khúc");
  });

  it("withholds dimension-only ratio causes when there is no verified partition", () => {
    const answer = synthesizeReport(plan([step("region", -100)], {
      metricType: "ratio", metricName: "aov", segmentAttributionStatus: "failed",
    }));
    expect(answer.mathVerified).toBe(false);
    expect(answer.primaryCauses).toEqual([]);
  });

  it("only claims both axes verified when both reconcile", () => {
    const steps = [step("formula", -100, { axis: "formula" }), step("region", -100)];
    const verified = synthesizeReport(plan(steps, {
      metricType: "ratio", metricName: "aov", segmentAttributionStatus: "verified",
    }));
    expect(verified.mathVerified).toBe(true);
    expect(verified.finalReportMarkdown).toContain("Cả hai trục");
    expect(verified.primaryCauses.map((cause) => cause.axis)).toEqual(["formula", "dimension"]);
    const invalid = synthesizeReport(plan([steps[0]!, step("region", -200)], {
      metricType: "ratio", metricName: "aov", segmentAttributionStatus: "verified",
    }));
    expect(invalid.mathVerified).toBe(false);
    expect(invalid.finalReportMarkdown).not.toContain("Cả hai trục");
  });

  it("renders interleaved steps under their actual parent instead of the previous array item", () => {
    const answer = synthesizeReport(plan([
      step("north-child", -40, { parentId: "north", dimensionOrFactor: "channel", depth: 4 }),
      step("north", -60), step("south", -40),
      step("south-child", -40, { parentId: "south", dimensionOrFactor: "channel", depth: 0 }),
      step("north-grandchild", -40, { parentId: "north-child", dimensionOrFactor: "category", depth: 0 }),
    ]));
    const tree = answer.finalReportMarkdown.split("## 2.")[1]!.split("## 3.")[0]!;
    expect(tree.indexOf("region=north")).toBeLessThan(tree.indexOf("channel=north-child"));
    expect(tree.indexOf("category=north-grandchild")).toBeLessThan(tree.indexOf("region=south"));
    expect(tree).toContain("  - ✅ **channel=north-child** (depth 1, done)");
    expect(tree).toContain("    - ✅ **category=north-grandchild** (depth 2, done)");
  });

  it.each(["skipped", "failed"] as const)("retains a measured parent when all children are %s", (status) => {
    const steps = [step("parent", -100), step("child", -40, { parentId: "parent", status })];
    const leaves = getDisjointLeafNodes(steps);
    expect(leaves.map((s) => s.stepId)).toEqual(["parent"]);
    expect(verifyWaterfallAttribution(leaves, 40, -100, steps)).toMatchObject({
      deltaExplained: -100, mathVerified: true,
    });
  });

  it("reconciles mixed done, skipped and failed descendants once across multiple levels", () => {
    const steps = [step("root", -100), step("done", -60, { parentId: "root" }),
      step("skipped", -30, { parentId: "root", status: "skipped" }),
      step("failed", 0, { parentId: "root", status: "failed" }),
      step("grandchild", -20, { parentId: "done" }),
      step("grandchild-skipped", -40, { parentId: "done", status: "skipped" })];
    const leaves = getDisjointLeafNodes(steps);
    expect(leaves.map((s) => s.stepId)).toEqual(["grandchild"]);
    expect(verifyWaterfallAttribution(leaves, 70, -100, steps)).toMatchObject({
      deltaExplained: -100, mathVerified: true,
    });
  });

  it("shows failed branches and labels attempt counts without claiming full exploration", () => {
    const answer = synthesizeReport(plan([step("product", 0, {
      status: "failed", errorMessage: "Sensitive column referenced: customers.name",
    })]));
    expect(answer.finalReportMarkdown).toContain("Phân tích chưa đầy đủ");
    expect(answer.finalReportMarkdown).toContain("**failed** — Sensitive column referenced");
    expect(answer.finalReportMarkdown).not.toContain("Tất cả các nhánh ứng viên");
    expect(answer.finalReportMarkdown).toContain("bao gồm retry hoặc bị chặn");
  });

  it("reserves cohort queries before drill-down consumes the ratio query budget", async () => {
    const question = "Vì sao AOV tuần 39/2026 giảm so với tuần 38/2026?";
    const intent = parseRcaIntent(question);
    const inputPlan = createPlan(question, intent, {
      isValidBaseline: true, baselineVal: 500, currentVal: 200,
      absDelta: -300, pctDelta: -60, queriesExecuted: 2,
    })!;
    const sqls: string[] = [];
    const executed = await executeAnalysis(inputPlan, intent, {
      executor: {
        run: async (input) => {
          const sql = input.initialSql!;
          sqls.push(sql);
          const current = sql.includes(">= '2026-09-21");
          let rows: Record<string, unknown>[];
          if (sql.includes("AS segment_name")) {
            rows = ["Bắc", "Trung", "Nam"].map((name, i) => ({
              segment_name: name, num_val: (i === 2 ? 1 : 2) * (current ? 200 : 500),
              denom_val: i === 2 ? 1 : 2,
            }));
          } else {
            const val = input.question.includes("step_factor_numerator") ? (current ? 1000 : 2500)
              : input.question.includes("step_factor_denominator") ? 5 : current ? 200 : 500;
            rows = [{ val }];
          }
          return { status: "ok", sql, tablesUsed: ["orders"], columns: Object.keys(rows[0]!), rows,
            maskedColumns: [], attempts: 1 };
        },
      },
    }, { runId: "quota-regression", userId: "test" });
    expect(executed.totalQueriesCount).toBe(20);
    expect(sqls).toHaveLength(18);
    expect(sqls.slice(-2).every((sql) => sql.includes("AS segment_name"))).toBe(true);
    expect(executed.segmentAttributionStatus).toBe("verified");
    const answer = synthesizeReport(executed);
    expect(answer.mathVerified).toBe(true);
    const dimension = answer.primaryCauses.find((cause) => cause.axis === "dimension");
    expect(dimension?.sql).toContain(sqls.at(-2));
    expect(dimension?.sql).toContain(sqls.at(-1));
    expect(answer.finalReportMarkdown).toContain("Không cộng tỷ lệ đóng góp giữa hai trục");
    const formula = answer.primaryCauses.find((cause) => cause.axis === "formula");
    for (const sql of sqls.slice(0, 4)) expect(formula?.sql).toContain(sql);
    expect(answer.finalReportMarkdown).toContain("Δ chỉ số trong nhánh");
  });

  it("resumes Formula from measured checkpoint inputs and keeps evidence from both factors", async () => {
    const question = "Vì sao AOV tuần 39/2026 giảm so với tuần 38/2026?";
    const intent = parseRcaIntent(question);
    const inputPlan = createPlan(question, intent, {
      isValidBaseline: true, baselineVal: 500, currentVal: 200,
      absDelta: -300, pctDelta: -60, queriesExecuted: 4,
    })!;
    inputPlan.steps = inputPlan.steps.filter((item) => item.axis === "formula");
    const numerator = inputPlan.steps.find((item) => item.stepId === "step_factor_numerator")!;
    Object.assign(numerator, {
      status: "done", periodValues: { baseline: 2500, current: 1000 },
      sql: "-- Kỳ mốc — Đầu vào Formula\nSELECT 2500 AS val;\n\n-- Kỳ phân tích\nSELECT 1000 AS val;",
    });
    const observedSqls: string[] = [];
    const executed = await executeAnalysis(inputPlan, intent, {
      executor: {
        run: async ({ initialSql }) => {
          const sql = initialSql!;
          observedSqls.push(sql);
          return { status: "ok", sql, tablesUsed: ["orders"], columns: ["val"],
            rows: [{ val: 5 }], maskedColumns: [], attempts: 1 };
        },
      },
    }, { runId: "resume-formula-regression", userId: "test" });
    const answer = synthesizeReport(executed);
    expect(executed.totalQueriesCount).toBe(6);
    expect(observedSqls).toHaveLength(2);
    expect(answer.mathVerified).toBe(true);
    const cause = answer.primaryCauses.find((item) => item.stepId === numerator.stepId);
    expect(cause?.delta).toBe(-300);
    expect(cause?.sql).toContain("SELECT 2500 AS val");
    for (const sql of observedSqls) expect(cause?.sql).toContain(sql);
  });

  it("does not publish Formula effects from legacy checkpoints with missing period values", async () => {
    const question = "Vì sao AOV tuần 39/2026 giảm so với tuần 38/2026?";
    const intent = parseRcaIntent(question);
    const inputPlan = createPlan(question, intent, {
      isValidBaseline: true, baselineVal: 500, currentVal: 200,
      absDelta: -300, pctDelta: -60, queriesExecuted: 6,
    })!;
    inputPlan.steps = inputPlan.steps.filter((item) => item.axis === "formula");
    for (const item of inputPlan.steps) item.status = "done";
    const executed = await executeAnalysis(inputPlan, intent, {}, { runId: "legacy-formula", userId: "test" });
    expect(executed.steps.every((item) => item.status === "failed")).toBe(true);
    expect(synthesizeReport(executed)).toMatchObject({ mathVerified: false, primaryCauses: [] });
  });

  it("discovers product changes in both periods under the fixed scope without overrunning quota", async () => {
    const question = "Vì sao doanh thu thuần tháng 9/2026 giảm so với tháng 8/2026?";
    const scopedFilters = { region: "Miền Nam", channel: "Lazada", category: "Điện gia dụng" };
    const intent = { ...parseRcaIntent(question), scopedFilters };
    const inputPlan = createPlan(question, intent, {
      isValidBaseline: true, baselineVal: 200, currentVal: 100,
      absDelta: -100, pctDelta: -50, queriesExecuted: 2,
    }, undefined, { asOf: "2026-10-02T10:00:00Z" })!;
    const sqls: string[] = [];
    const executed = await executeAnalysis(inputPlan, intent, {
      maxQueriesLimit: 4,
      executor: {
        run: async ({ initialSql }) => {
          const sql = initialSql!;
          sqls.push(sql);
          const rows = sql.includes(">= '2026-08-01")
            ? [{ product_name: "Mẫu A", val: 140 }, { product_name: "Mẫu B", val: 50 }, { product_name: "Chỉ hiện kỳ mốc", val: 10 }]
            : [{ product_name: "Mẫu A", val: 70 }, { product_name: "Mẫu B", val: 20 }, { product_name: "Chỉ hiện kỳ mới", val: 10 }];
          return { status: "ok", sql, tablesUsed: ["orders", "products"],
            columns: ["product_name", "val"], rows, maskedColumns: [], attempts: 1 };
        },
      },
    }, { runId: "product-regression", userId: "test" });
    expect(executed.totalQueriesCount).toBe(4);
    for (const sql of sqls) {
      expect(sql).toContain("GROUP BY p.name");
      expect(sql).toContain("c.region_group = 'Nam'");
      expect(sql).toContain("ch.channel_name = 'Lazada'");
      expect(sql).toContain("cat.name_vi = 'Điện gia dụng'");
      expect(sql).toContain("Asia/Ho_Chi_Minh");
    }
    expect(executed.steps.map((step) => [step.dimensionValue, step.delta])).toEqual([
      ["Mẫu A", -70], ["Mẫu B", -30], ["Sản phẩm thiếu một kỳ", 0],
    ]);
    const answer = synthesizeReport(executed);
    expect(answer.mathVerified).toBe(true);
    expect(answer.finalReportMarkdown).toContain("2 nhóm chỉ hiển thị ở một kỳ");
    expect(answer.primaryCauses[0]?.sql).toContain(sqls[0]);
    expect(answer.primaryCauses[0]?.sql).toContain(sqls[1]);
  });

  it("does not claim completed analysis when all measured candidates explain none of the change", () => {
    const answer = synthesizeReport(plan([step("unmatched-product", 0, { status: "skipped" })]));
    expect(answer.mathVerified).toBe(false);
    expect(answer.finalReportMarkdown).toContain("Phân tích chưa đầy đủ");
    expect(answer.finalReportMarkdown).toContain("các nhánh ứng viên hiện tại chưa đủ");
    expect(answer.finalReportMarkdown).not.toContain("Tất cả các nhánh ứng viên");
  });
});
