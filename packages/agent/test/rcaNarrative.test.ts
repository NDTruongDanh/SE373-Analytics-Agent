import { describe, expect, it } from "vitest";
import type { AnalysisPlan, RootCauseAnswer } from "@shared/contracts";
import {
  buildDeterministicRcaNarrative,
  formatRootCauseSummaryVi,
  verifyRcaNarrative,
} from "../src/answer/rcaNarrative.js";
import { createAnswerSynthesizer } from "../src/answer/synthesize.js";
import { synthesizeReport } from "../src/subgraphs/rootCauseAnalysis.js";
import type { AgentState, RootRuntime, SpanEvent } from "../src/state.js";

function makeTracePlan(): AnalysisPlan {
  return {
    question: "Vì sao doanh thu thuần tháng 9/2026 giảm so với tháng 8/2026?",
    metricName: "net_revenue",
    metricType: "additive",
    direction: "decrease",
    currentPeriod: { start: "2026-09-01", end: "2026-09-30" },
    baselinePeriod: { start: "2026-08-01", end: "2026-08-31" },
    baselineVal: 10_088_170_000,
    currentVal: 8_475_650_000,
    absDelta: -1_612_520_000,
    pctDelta: -15.984266720326879,
    relativeChangePct: -15.984266720326879,
    isValidBaseline: true,
    totalQueriesCount: 18,
    maxQueriesLimit: 20,
    maxDepthLimit: 4,
    drilldownThreshold: 30,
    residualOtherAbs: 1_263_291_000,
    unexploredBranches: [
      {
        axis: "dimension",
        dimensionOrFactor: "region",
        dimensionValue: "Miền Bắc",
        parentId: null,
        reason: "PRUNED_BELOW_THRESHOLD",
      },
      {
        axis: "dimension",
        dimensionOrFactor: "category",
        dimensionValue: "Sức khỏe & Làm đẹp",
        parentId: "step_channel_lazada_step_region_central",
        reason: "PRUNED_BELOW_THRESHOLD",
      },
    ],
    steps: [
      {
        stepId: "step_region_north",
        axis: "dimension",
        dimensionOrFactor: "region",
        dimensionValue: "Miền Bắc",
        dimensionPath: ["Miền Bắc"],
        parentId: null,
        depth: 0,
        status: "skipped",
        delta: -201_624_000,
        contributionPct: 12.5,
        sql: "SELECT 1",
        retryCount: 0,
      },
      {
        stepId: "step_region_central",
        axis: "dimension",
        dimensionOrFactor: "region",
        dimensionValue: "Miền Trung",
        dimensionPath: ["Miền Trung"],
        parentId: null,
        depth: 0,
        status: "done",
        delta: -1_175_481_000,
        contributionPct: 72.9,
        sql: "SELECT 2",
        retryCount: 0,
      },
      {
        stepId: "step_region_south",
        axis: "dimension",
        dimensionOrFactor: "region",
        dimensionValue: "Miền Nam",
        dimensionPath: ["Miền Nam"],
        parentId: null,
        depth: 0,
        status: "skipped",
        delta: -235_415_000,
        contributionPct: 14.6,
        sql: "SELECT 3",
        retryCount: 0,
      },
      {
        stepId: "step_channel_lazada_step_region_central",
        axis: "dimension",
        dimensionOrFactor: "channel",
        dimensionValue: "Lazada",
        dimensionPath: ["Miền Trung", "Lazada"],
        parentId: "step_region_central",
        depth: 1,
        status: "done",
        delta: -339_171_000,
        contributionPct: 21.03,
        sql: "SELECT 4",
        retryCount: 0,
      },
      {
        stepId: "step_channel_cua_hang_step_region_central",
        axis: "dimension",
        dimensionOrFactor: "channel",
        dimensionValue: "Cửa hàng",
        dimensionPath: ["Miền Trung", "Cửa hàng"],
        parentId: "step_region_central",
        depth: 1,
        status: "done",
        delta: -245_369_000,
        contributionPct: 15.22,
        sql: "SELECT 5",
        retryCount: 0,
      },
      {
        stepId: "step_category_chan_ga_goi_nem",
        axis: "dimension",
        dimensionOrFactor: "category",
        dimensionValue: "Chăn ga gối nệm",
        dimensionPath: ["Miền Trung", "Lazada", "Chăn ga gối nệm"],
        parentId: "step_channel_lazada_step_region_central",
        depth: 2,
        status: "done",
        delta: -113_297_000,
        contributionPct: 7.03,
        sql: "SELECT 6",
        retryCount: 0,
      },
      {
        stepId: "step_product_24944",
        axis: "dimension",
        dimensionOrFactor: "product",
        dimensionValue: "Chăn ga gối nệm mẫu 24944",
        dimensionPath: ["Miền Trung", "Lazada", "Chăn ga gối nệm", "Chăn ga gối nệm mẫu 24944"],
        parentId: "step_category_chan_ga_goi_nem",
        depth: 3,
        status: "done",
        delta: -103_860_000,
        contributionPct: 6.44,
        sql: "SELECT 7",
        retryCount: 0,
      },
      {
        stepId: "step_product_31083",
        axis: "dimension",
        dimensionOrFactor: "product",
        dimensionValue: "Chăn ga gối nệm mẫu 31083",
        dimensionPath: ["Miền Trung", "Lazada", "Chăn ga gối nệm", "Chăn ga gối nệm mẫu 31083"],
        parentId: "step_category_chan_ga_goi_nem",
        depth: 3,
        status: "skipped",
        delta: -6_495_000,
        contributionPct: 0.4,
        sql: "SELECT 7",
        retryCount: 0,
      },
      {
        stepId: "step_factor_delivered_orders",
        axis: "formula",
        dimensionOrFactor: "delivered_orders",
        dimensionValue: null,
        dimensionPath: ["formula", "delivered_orders"],
        parentId: null,
        depth: 0,
        status: "done",
        delta: -689_248_718,
        contributionPct: 42.74,
        periodValues: { baseline: 16_519, current: 15_348 },
        sql: "-- Kỳ mốc — Đầu vào Formula\nSELECT COUNT(*) AS val;",
        retryCount: 0,
      },
      {
        stepId: "step_factor_delivered_aov",
        axis: "formula",
        dimensionOrFactor: "delivered_aov",
        dimensionValue: null,
        dimensionPath: ["formula", "delivered_aov"],
        parentId: null,
        depth: 0,
        status: "done",
        delta: -704_164_282,
        contributionPct: 43.67,
        periodValues: { baseline: 610_701, current: 566_507 },
        sql: "-- Kỳ mốc — Đầu vào Formula\nSELECT AVG(val) AS val;",
        retryCount: 0,
      },
      {
        stepId: "step_factor_return_deductions",
        axis: "formula",
        dimensionOrFactor: "return_deductions",
        dimensionValue: null,
        dimensionPath: ["formula", "return_deductions"],
        parentId: null,
        depth: 0,
        status: "done",
        delta: -219_107_000,
        contributionPct: 13.59,
        periodValues: { baseline: 0, current: 219_107_000 },
        sql: "-- Kỳ mốc — Đầu vào Formula\nSELECT SUM(ret) AS val;",
        retryCount: 0,
      },
    ],
  };
}

function baseRcaAgentState(plan: AnalysisPlan, rca: RootCauseAnswer): AgentState {
  return {
    question: plan.question,
    route: "root-cause-analysis",
    intent: {
      metric: null,
      dimensions: [],
      filters: [],
      timeRange: null,
      requestedMetrics: [],
      schemaEntities: [],
      queryMode: "standard_query",
    },
    analysisState: null,
    analysisTopicChanged: false,
    turnHistory: [],
    semanticChunks: [],
    catalogTables: [],
    catalogStatus: "unloaded",
    semanticQuery: null,
    semanticRetrieveStatus: "unloaded",
    semanticErrorCode: null,
    resultPreview: [],
    resultTruncated: false,
    rowCount: null,
    columns: [],
    sql: null,
    tablesUsed: [],
    toolsCalled: [],
    status: "ok",
    errorCode: null,
    answerText: rca.finalReportMarkdown,
    budgetExceeded: false,
    budget: { llmCalls: 1, tokensUsed: 500, maxLlmCalls: 20, maxTokens: 60000, deadlineMs: Date.now() + 30_000 },
    telemetry: { promptTokens: 0, completionTokens: 0, latencyMs: 0 },
    runId: "run-rca-narrative",
    threadId: "thread-rca-narrative",
    vizSpec: null,
    pendingClarification: null,
    clarificationAttempts: 0,
    analysisPlan: plan,
    rootCauseAnswer: rca,
    caveats: [],
  };
}

describe("RCA deterministic & grounded LLM narrative", () => {
  it("formats factor-aware summaries and natural deterministic narrative without double negatives or inverted returns", () => {
    const plan = makeTracePlan();
    const rca = synthesizeReport(plan);

    const ordersCause = rca.primaryCauses.find((c) => c.dimensionOrFactor === "delivered_orders");
    const returnCause = rca.primaryCauses.find((c) => c.dimensionOrFactor === "return_deductions");
    expect(ordersCause?.summaryVi).toContain("16.519 đơn");
    expect(ordersCause?.summaryVi).toContain("15.348 đơn");
    expect(ordersCause?.summaryVi).toContain("làm giảm 689.2 triệu VNĐ");
    expect(returnCause?.summaryVi).toContain("tăng từ 0 VNĐ lên 219.1 triệu VNĐ");
    expect(returnCause?.summaryVi).toContain("làm giảm 219.1 triệu VNĐ");

    // 0.4% SKU must not be promoted into primaryCauses
    expect(rca.primaryCauses.some((c) => c.stepId === "step_product_31083")).toBe(false);

    const narrative = rca.narrativeVi ?? buildDeterministicRcaNarrative(plan, rca);
    expect(narrative).toContain("Doanh thu thuần giảm 1.61 tỷ VNĐ (-16.0%, từ 10.09 tỷ VNĐ xuống 8.48 tỷ VNĐ)");
    expect(narrative).not.toContain("giảm -");
    expect(narrative).not.toContain("+43.7%");
    expect(narrative).not.toContain("Doanh thu thuần (VNĐ)");
    expect(narrative).toContain("Miền Trung");
    expect(narrative).toContain("72.9%");
    expect(narrative).toContain("Khoản khấu trừ do hoàn trả tăng");

    // Markdown cleans up duplicate SQL blocks, signed residual, and parent paths
    expect(rca.finalReportMarkdown).toContain("Dùng chung truy vấn ở mục");
    expect(rca.finalReportMarkdown).toContain("-1.26 tỷ VNĐ");
    expect(rca.finalReportMarkdown).toContain("Miền Trung ➔ Lazada ➔ category=Sức khỏe & Làm đẹp");
  });

  it("verifies grounded LLM narrative rewrites and rejects hallucinations, inverted returns, or raw identifiers", () => {
    const plan = makeTracePlan();
    const rca = synthesizeReport(plan);

    const valid =
      "Trong tháng 9/2026, doanh thu thuần giảm 1.61 tỷ VNĐ (-16.0%), từ 10.09 tỷ VNĐ xuống 8.48 tỷ VNĐ. " +
      "Xét theo yếu tố cấu thành, giá trị đơn trung bình giảm từ 610.701 VNĐ xuống 566.507 VNĐ (làm giảm 704.2 triệu VNĐ, chiếm 43.7%), " +
      "số đơn giao thành công giảm từ 16.519 đơn xuống 15.348 đơn (làm giảm 689.2 triệu VNĐ, chiếm 42.7%), " +
      "cùng khoản khấu trừ do hoàn trả tăng từ 0 VNĐ lên 219.1 triệu VNĐ (làm giảm 219.1 triệu VNĐ, chiếm 13.6%). " +
      "Về phân khúc, mức giảm tập trung tại Miền Trung (giảm 1.18 tỷ VNĐ, chiếm 72.9%), nổi bật ở Cửa hàng (giảm 245.4 triệu VNĐ) và sản phẩm Chăn ga gối nệm mẫu 24944 trên Lazada (giảm 103.9 triệu VNĐ).";

    const okRes = verifyRcaNarrative(valid, plan, rca);
    expect(okRes.ok).toBe(true);

    const badNumber = verifyRcaNarrative(
      "Doanh thu thuần giảm 999 triệu VNĐ do đơn hàng giảm mạnh trong tháng 9/2026.",
      plan,
      rca,
    );
    expect(badNumber.ok).toBe(false);

    const badReturn = verifyRcaNarrative(
      "Doanh thu thuần giảm 1.61 tỷ VNĐ vì khoản khấu trừ do hoàn trả giảm 219.1 triệu VNĐ.",
      plan,
      rca,
    );
    expect(badReturn.ok).toBe(false);

    const badIdentifier = verifyRcaNarrative(
      "Chỉ số net_revenue giảm 1.61 tỷ VNĐ do delivered_aov giảm.",
      plan,
      rca,
    );
    expect(badIdentifier.ok).toBe(false);

    expect(formatRootCauseSummaryVi(plan.steps[0]!, "net_revenue")).toContain("giảm 201.6 triệu VNĐ");
  });

  it("rewrites RCA narrative via synthesis LLM in createAnswerSynthesizer and falls back cleanly on invalid output", async () => {
    const plan = makeTracePlan();
    const rca = synthesizeReport(plan);
    const state = baseRcaAgentState(plan, rca);
    const events: SpanEvent[] = [];
    const rt = {
      emit: (e: SpanEvent) => { events.push(e); return ""; },
      config: {},
    } as RootRuntime;

    const validJson = JSON.stringify({
      narrative:
        "Doanh thu thuần tháng 9/2026 giảm 1.61 tỷ VNĐ (-16.0%), từ 10.09 tỷ VNĐ xuống 8.48 tỷ VNĐ. " +
        "Nguyên nhân cấu thành gồm giá trị đơn trung bình giảm xuống 566.507 VNĐ (tác động 704.2 triệu VNĐ, chiếm 43.7%) " +
        "và số đơn giao thành công giảm xuống 15.348 đơn (tác động 689.2 triệu VNĐ, chiếm 42.7%), cùng khoản khấu trừ hoàn trả tăng lên 219.1 triệu VNĐ (chiếm 13.6%). " +
        "Theo phân khúc, Miền Trung chiếm 72.9% tổng mức giảm (-1.18 tỷ VNĐ).",
    });
    const goodModel = {
      invoke: async () => ({ content: validJson }),
      stream: async function* () { yield { content: validJson }; },
    };

    const res = await createAnswerSynthesizer({ model: goodModel })(state, rt);
    expect(res.rootCauseAnswer?.narrativeVi).toContain("Doanh thu thuần tháng 9/2026 giảm 1.61 tỷ VNĐ");
    // Must keep answerText aligned with finalReportMarkdown so MessageThread doesn't duplicate markdown.
    expect(res.answerText).toBeUndefined();
    expect(res.budget?.llmCalls).toBe(1);
    expect(events.some((e) => e.node === "answer" && (e.payload as { mode?: string })?.mode === "rca_narrative_llm")).toBe(true);

    // Hallucinated draft + failed repair falls back cleanly to deterministic narrativeVi
    const badJson = JSON.stringify({
      narrative: "Doanh thu thuần giảm 555 triệu VNĐ do khuyến mãi hết hạn.",
    });
    const badModel = {
      invoke: async () => ({ content: badJson }),
      stream: async function* () { yield { content: badJson }; },
    };
    const fallbackRes = await createAnswerSynthesizer({ model: badModel })(state, rt);
    expect(fallbackRes.rootCauseAnswer?.narrativeVi).toBe(rca.narrativeVi);
    expect(fallbackRes.status).toBeUndefined();
  });
});
