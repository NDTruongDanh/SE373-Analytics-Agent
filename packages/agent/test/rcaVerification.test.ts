import { describe, expect, it } from "vitest";
import { MemorySaver, START, END, StateGraph } from "@langchain/langgraph";
import type { AnalysisPlan, PlanStep } from "@shared/contracts";
import { AgentStateSchema, type AgentState, type RootRuntime } from "../src/state.js";
import { RCA_ROUTE } from "../src/constants.js";
import { makeThreadId, resumeDecision } from "../src/hitl.js";
import {
  buildPeriodSqlBounds,
  createPlan,
  createRcaRuntime,
  executeAnalysis,
  extractExplicitScopeMentions,
  getDisjointLeafNodes,
  parseRcaIntent,
  synthesizeReport,
  verifySqlDateFilter,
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
          } else if (sql.includes("AS dim_val")) {
            const inMatch = /\bIN\s*\(([^)]+)\)/i.exec(sql);
            const labels = inMatch
              ? [...inMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1])
              : sql.includes("GROUP BY cat.name_vi")
                ? ["Đồ gia dụng", "Thời trang nữ"]
                : [];
            rows = labels.map((label) => ({
              dim_val: label,
              val: current ? 200 : 500,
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

  it("normalizes UTC ISO period bounds to +07:00 so verifySqlDateFilter accepts generated SQL", async () => {
    const period = { start: "2026-08-01T00:00:00Z", end: "2026-08-31T23:59:59Z" };
    const bounds = buildPeriodSqlBounds(period, "timestamptz");
    expect(bounds).toEqual({
      startBound: "2026-08-01T00:00:00+07:00",
      endExclusiveBound: "2026-09-01T00:00:00+07:00",
    });
    const sql = `SELECT SUM(i.price_vnd) AS val FROM public.order_items i JOIN public.orders o USING (order_id) WHERE o.purchase_date >= '${bounds.startBound}' AND o.purchase_date < '${bounds.endExclusiveBound}'`;
    expect(await verifySqlDateFilter(sql, period, ["purchase_date"], "orders", { columnType: "timestamptz" })).toBe(true);
  });

  it("canonicalizes ratio metricType/formulaComponents from intentModel and syncs legacy formula factors on resume", async () => {
    const aovRuntime = createRcaRuntime({
      intentModel: {
        withStructuredOutput: () => ({
          invoke: async () => ({
            metricName: "aov",
            metricType: "additive",
            direction: "decrease",
            isExplicitDirection: true,
            currentPeriod: { start: "2026-09-21", end: "2026-09-27" },
            baselinePeriod: { start: "2026-09-14", end: "2026-09-20" },
            candidateTables: ["orders", "order_items"],
          }),
        }),
      } as never,
      fetchBaseline: async (_m, metricType, period) => {
        expect(metricType).toBe("ratio");
        return period.start === "2026-09-14" ? 600_000 : 400_000;
      },
    });
    const aovOut = await aovRuntime.entry(
      { question: "Tại sao AOV tuần 39/2026 giảm so với tuần 38/2026?", route: RCA_ROUTE, toolsCalled: [] } as unknown as AgentState,
      { emit: () => "s1", config: { configurable: {} } } as unknown as RootRuntime,
    );
    expect(aovOut.analysisPlan?.metricType).toBe("ratio");
    expect(aovOut.analysisPlan?.formulaComponents).toEqual({
      numerator: "delivered_revenue",
      denominator: "delivered_orders",
      formula: "delivered_revenue / delivered_orders",
    });

    const rrRuntime = createRcaRuntime({
      intentModel: {
        withStructuredOutput: () => ({
          invoke: async () => ({
            metricName: "return_rate",
            metricType: "additive",
            direction: "increase",
            isExplicitDirection: true,
            currentPeriod: { start: "2026-09-01", end: "2026-09-30" },
            baselinePeriod: { start: "2026-08-01", end: "2026-08-31" },
            candidateTables: ["orders"],
          }),
        }),
      } as never,
      fetchBaseline: async (_m, metricType, period) => {
        expect(metricType).toBe("ratio");
        return period.start === "2026-08-01" ? 0.05 : 0.12;
      },
    });
    const rrOut = await rrRuntime.entry(
      { question: "Vì sao tỷ lệ hoàn đơn tháng 9/2026 tăng so với tháng 8/2026?", route: RCA_ROUTE, toolsCalled: [] } as unknown as AgentState,
      { emit: () => "s2", config: { configurable: {} } } as unknown as RootRuntime,
    );
    expect(rrOut.analysisPlan?.metricType).toBe("ratio");
    expect(rrOut.analysisPlan?.formulaComponents).toEqual({
      numerator: "returned_orders",
      denominator: "total_orders",
      formula: "returned_orders / total_orders",
    });

    const checkpointer = new MemorySaver();
    const resumeRuntime = createRcaRuntime({
      candidateChannels: [],
      fetchBaseline: async (_m, _t, period) => (period.start === "2026-09-14" ? 500_000 : 200_000),
      fetchStepMetrics: async (s) => {
        if (s.dimensionOrFactor === "delivered_revenue") return { baselineVal: 2_500_000, currentVal: 1_000_000 };
        if (s.dimensionOrFactor === "delivered_orders") return { baselineVal: 5, currentVal: 5 };
        return { baselineVal: 500_000, currentVal: 200_000 };
      },
      shiftShareSegments: [
        { id: "step_region_north", name: "Miền Bắc", n0: 1_000_000, d0: 2, n1: 400_000, d1: 2 },
        { id: "step_region_central", name: "Miền Trung", n0: 1_000_000, d0: 2, n1: 400_000, d1: 2 },
        { id: "step_region_south", name: "Miền Nam", n0: 500_000, d0: 1, n1: 200_000, d1: 1 },
      ],
    });
    const testGraph = new StateGraph(AgentStateSchema)
      .addNode("rca", resumeRuntime.entry)
      .addEdge(START, "rca")
      .addEdge("rca", END)
      .compile({ checkpointer });
    const threadId = makeThreadId("uc05", "legacy_factor_sync");
    await testGraph.invoke(
      { question: "Tại sao AOV tuần 39/2026 giảm so với tuần 38/2026?", route: RCA_ROUTE } as unknown as AgentState,
      { configurable: { thread_id: threadId } },
    );
    const tuple = await checkpointer.getTuple({ configurable: { thread_id: threadId } });
    const interruptWrite = tuple?.pendingWrites?.find((w) => w[1] === "__interrupt__")?.[2] as {
      value: { plan: AnalysisPlan; currentPlan: AnalysisPlan };
    };
    const legacyPlan = structuredClone(interruptWrite.value.plan);
    const numStep = legacyPlan.steps.find((s) => s.stepId === "step_factor_numerator")!;
    numStep.dimensionOrFactor = "sum(net_revenue)";
    numStep.dimensionPath = ["formula", "sum(net_revenue)"];
    await checkpointer.putWrites(
      tuple!.config,
      [["__interrupt__", { id: "legacy_patch", value: { action: "review_analysis_plan", plan: legacyPlan, currentPlan: legacyPlan } }]],
      "legacy_patch",
    );
    const resumed = (await testGraph.invoke(
      resumeDecision({ action: "APPROVE" }),
      { configurable: { thread_id: threadId } },
    )) as AgentState;
    expect(resumed.status).toBe("ok");
    expect(resumed.rootCauseAnswer?.mathVerified).toBe(true);
    expect(resumed.analysisPlan?.steps.find((s) => s.stepId === "step_factor_numerator")?.dimensionOrFactor).toBe("delivered_revenue");
  });

  it("clears MAX_QUERIES_REACHED when Shift-Share verifies a skipped root segment and surfaces budgetExceeded on cohort queries", async () => {
    const question = "Tại sao AOV tuần 39/2026 giảm so với tuần 38/2026?";
    const intent = parseRcaIntent(question);
    const basePlan = createPlan(question, intent, {
      isValidBaseline: true,
      baselineVal: 500_000,
      currentVal: 200_000,
      absDelta: -300_000,
      pctDelta: -60,
      queriesExecuted: 2,
    })!;
    const executed = await executeAnalysis(
      structuredClone(basePlan),
      intent,
      {
        maxQueriesLimit: 8,
        candidateChannels: [],
        fetchStepMetrics: async (s) => {
          if (s.dimensionOrFactor === "delivered_revenue") return { baselineVal: 2_500_000, currentVal: 1_000_000 };
          if (s.dimensionOrFactor === "delivered_orders") return { baselineVal: 5, currentVal: 5 };
          if (s.stepId === "step_region_north") return { baselineVal: 500_000, currentVal: 200_000 };
          return { baselineVal: 500_000, currentVal: 450_000 };
        },
        shiftShareSegments: [
          { id: "step_region_north", name: "Miền Bắc", n0: 1_000_000, d0: 2, n1: 400_000, d1: 2 },
          { id: "step_region_central", name: "Miền Trung", n0: 1_000_000, d0: 2, n1: 400_000, d1: 2 },
          { id: "step_region_south", name: "Miền Nam", n0: 500_000, d0: 1, n1: 200_000, d1: 1 },
        ],
      },
      { runId: "shift-share-clear", userId: "test" },
    );
    expect(executed.segmentAttributionStatus).toBe("verified");
    expect(executed.unexploredBranches.some((b) => b.reason === "MAX_QUERIES_REACHED")).toBe(false);
    expect(synthesizeReport(executed).finalReportMarkdown).not.toContain("Phân tích chưa đầy đủ");

    const budgetRuntime = createRcaRuntime({
      skipHitlReview: true,
      candidateChannels: [],
      fetchBaseline: async (_m, _t, period) => (period.start === "2026-09-14" ? 500_000 : 200_000),
      executor: {
        run: async (input) => {
          if (input.initialSql?.includes("AS segment_name")) {
            return {
              status: "error",
              budgetExceeded: true,
              tripReason: "max_llm_calls",
              reason: "Budget exceeded",
              error: { code: "TIMEOUT", message: "Budget exceeded", retryable: false, repairable: false },
              partials: { tablesDescribed: [], lastSql: input.initialSql ?? null, verifiedSql: null, rowsFetched: 0, rowCount: null },
              sql: input.initialSql ?? null,
              attempts: 1,
            };
          }
          if (input.initialSql?.includes("COUNT(DISTINCT o.order_id)::float AS val")) {
            return { status: "ok", sql: input.initialSql, tablesUsed: ["orders"], columns: ["val"], rows: [{ val: 5 }], maskedColumns: [], attempts: 1 };
          }
          const val = input.initialSql?.includes("2026-09-14") ? 2_500_000 : 1_000_000;
          return { status: "ok", sql: input.initialSql ?? "", tablesUsed: ["orders"], columns: ["val"], rows: [{ val }], maskedColumns: [], attempts: 1 };
        },
      },
    });
    const budgetOut = await budgetRuntime.entry(
      { question, route: RCA_ROUTE, toolsCalled: [] } as unknown as AgentState,
      { emit: () => "s_budget", config: { configurable: {} } } as unknown as RootRuntime,
    );
    expect(budgetOut.status).toBe("error");
    expect(budgetOut.budgetExceeded).toBe(true);
  });

  it("extracts Vietnamese scoped filters cleanly without truncating 'Thiết bị' or digits and handles catalog lookup errors", async () => {
    expect(
      extractExplicitScopeMentions(
        "Vì sao doanh thu ngành Điện gia dụng trên Lazada ở miền Nam tháng 09/2026 giảm so với tháng 08/2026?",
      ),
    ).toEqual({
      canonical: { region: "Miền Nam", channel: "Lazada" },
      unresolved: [{ dimension: "category", rawValue: "Điện gia dụng" }],
    });

    expect(
      extractExplicitScopeMentions(
        "Vì sao doanh thu ngành Laptop & Thiết bị IT khu vực mien nam bị giảm tháng 09/2026?",
      ),
    ).toEqual({
      canonical: { region: "Miền Nam" },
      unresolved: [{ dimension: "category", rawValue: "Laptop & Thiết bị IT" }],
    });

    expect(
      extractExplicitScopeMentions(
        "Vì sao doanh thu sản phẩm Nồi chiên 5L kênh Shopee 9/2026 giảm so với 8/2026?",
      ),
    ).toEqual({
      canonical: { channel: "Shopee" },
      unresolved: [{ dimension: "product", rawValue: "Nồi chiên 5L" }],
    });

    const failingLookupRuntime = createRcaRuntime({
      mcpCaller: {
        call: async () => {
          throw new Error("MCP catalog lookup timeout");
        },
      },
    });
    const errOut = await failingLookupRuntime.entry(
      { question: "Vì sao doanh thu ngành Điện gia dụng tháng 09/2026 giảm so với tháng 08/2026?", route: RCA_ROUTE, toolsCalled: [] } as unknown as AgentState,
      { emit: () => "s_err", config: { configurable: {} } } as unknown as RootRuntime,
    );
    expect(errOut.status).toBe("error");
    expect(errOut.answerText).toContain("MCP catalog lookup timeout");
  });

  it("rescues Lazada (~29.4% of Miền Trung) when quota runs out before final sibling and avoids double-counting residual", async () => {
    const question = "Vì sao doanh thu thuần tháng 09/2026 giảm so với tháng 08/2026?";
    const intent = parseRcaIntent(question);
    const s1Plan = createPlan(
      question,
      intent,
      {
        isValidBaseline: true,
        baselineVal: 9_670_000_000,
        currentVal: 8_560_000_000,
        absDelta: -1_110_000_000,
        pctDelta: -11.48,
        queriesExecuted: 2,
      },
      [
        { id: "step_region_north", name: "Miền Bắc" },
        { id: "step_region_central", name: "Miền Trung" },
        { id: "step_region_south", name: "Miền Nam" },
      ],
    )!;

    const executed = await executeAnalysis(
      s1Plan,
      intent,
      {
        maxQueriesLimit: 16,
        candidateChannels: ["Shopee", "TikTok Shop", "Website", "Lazada", "Cửa hàng"],
        candidateCategories: ["Đồ gia dụng", "Điện gia dụng"],
        fetchStepMetrics: async (s) => {
          if (s.stepId === "step_region_central") return { baselineVal: 2_000_000_000, currentVal: 946_000_000 };
          if (s.stepId === "step_region_north") return { baselineVal: 4_000_000_000, currentVal: 3_972_000_000 };
          if (s.stepId === "step_region_south") return { baselineVal: 3_670_000_000, currentVal: 3_642_000_000 };
          if (s.parentId === "step_region_central" && s.dimensionValue === "Lazada") {
            return { baselineVal: 600_000_000, currentVal: 290_000_000 };
          }
          if (s.parentId === "step_region_central" && s.dimensionValue === "Shopee") {
            return { baselineVal: 500_000_000, currentVal: 320_000_000 };
          }
          if (s.parentId === "step_region_central" && s.dimensionValue === "TikTok Shop") {
            return { baselineVal: 500_000_000, currentVal: 320_000_000 };
          }
          if (s.parentId === "step_region_central" && s.dimensionValue === "Website") {
            return { baselineVal: 400_000_000, currentVal: 228_000_000 };
          }
          return { baselineVal: 100_000_000, currentVal: 100_000_000 };
        },
      },
      { runId: "s1-quota-rescue", userId: "test" },
    );

    const lazada = executed.steps.find((s) => s.parentId === "step_region_central" && s.dimensionValue === "Lazada");
    expect(lazada?.status).toBe("done");
    expect(executed.steps.some((s) => s.status === "todo")).toBe(false);

    const answer = synthesizeReport(executed);
    expect(answer.primaryCauses.some((c) => c.dimensionValue === "Lazada")).toBe(true);

    const centralParent = step("step_central", -1_054_000_000, { dimensionValue: "Miền Trung", dimensionPath: ["Miền Trung"] });
    const skippedLazada = step("step_lazada", -310_000_000, {
      parentId: "step_central",
      dimensionOrFactor: "channel",
      dimensionValue: "Lazada",
      dimensionPath: ["Miền Trung", "Lazada"],
      depth: 1,
      status: "skipped",
    });
    const skippedNorth = step("step_north", -56_000_000, {
      dimensionValue: "Miền Bắc",
      dimensionPath: ["Miền Bắc"],
      status: "skipped",
    });
    const cleanResidualAnswer = synthesizeReport(
      plan([centralParent, skippedLazada, skippedNorth], {
        baselineVal: 9_670_000_000,
        currentVal: 8_560_000_000,
        absDelta: -1_110_000_000,
        pctDelta: -11.48,
        residualOtherAbs: 366_000_000,
      }),
    );
    expect(cleanResidualAnswer.mathVerified).toBe(true);
    expect(cleanResidualAnswer.residualOtherAbs).toBe(56_000_000);
  });
});
