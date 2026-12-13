import { describe, expect, it } from "vitest";
import type { AgentState, RootRuntime } from "../src/state.js";
import { synthesizeAnswer } from "../src/answer/synthesize.js";
import {
  cappedLimit,
  detectOuterLimit,
  limitCapCaveat,
} from "../src/subgraphs/uc03/limitCap.js";
import {
  createUc03Viz,
  type Uc03VizSpec,
} from "../src/subgraphs/uc03/viz.js";
import { VizDraftSchema, type VizModelLike } from "../src/subgraphs/uc03/synthesize.js";

function stateOf(partial: Record<string, unknown>): AgentState {
  return {
    question: "Liệt kê doanh thu thuần theo từng sản phẩm trong năm 2026",
    route: "text-to-sql",
    intent: {
      metric: null,
      dimensions: [],
      filters: [],
      timeRange: null,
      requestedMetrics: [],
      schemaEntities: [],
      queryMode: "standard_query",
    },
    semanticChunks: [],
    resultPreview: [],
    resultTruncated: false,
    rowCount: null,
    columns: [],
    sql: null,
    tablesUsed: [],
    toolsCalled: [],
    status: "ok",
    answerText: "",
    budgetExceeded: false,
    budget: { llmCalls: 0, tokensUsed: 0, maxLlmCalls: 20, maxTokens: 60000, deadlineMs: 0 },
    telemetry: { promptTokens: 0, completionTokens: 0, latencyMs: 0 },
    runId: "run-limit-cap",
    threadId: "thread-limit-cap",
    vizSpec: null,
    pendingClarification: null,
    analysisPlan: null,
    rootCauseAnswer: null,
    caveats: [],
    ...partial,
  } as unknown as AgentState;
}

function harness() {
  const spans: Array<{ node: string; type: string; payload?: unknown }> = [];
  const rt = {
    emit: (event: { node: string; type: string; payload?: unknown }) => {
      spans.push({ node: event.node, type: event.type, payload: event.payload });
      return `span-${spans.length}`;
    },
    config: { configurable: {} },
  } as unknown as RootRuntime;
  return { rt, spans };
}

function scriptedModel(draft: unknown): VizModelLike {
  return {
    withStructuredOutput: () => ({
      invoke: async () => VizDraftSchema.parse(draft),
    }),
  };
}

const BUFFER = {
  columns: ["region", "revenue"],
  rows: [
    { region: "Nam", revenue: 5200 },
    { region: "Trung", revenue: 3100 },
    { region: "Bac", revenue: 2800 },
  ],
};

const BAR_SPEC = {
  chart: "BarChart",
  labels: ["Nam", "Trung", "Bac"],
  series: [{ category: "revenue", values: [5200, 3100, 2800] }],
  variant: "grouped",
};

const SUM_DRAFT = {
  chartType: "bar",
  chartSpec: BAR_SPEC,
  chartReason: "Three regions compared, so a bar chart fits.",
  insights: [
    {
      claim: "Tổng doanh thu là 11,100.",
      derivation: "sum",
      evidence: [{ column: "revenue", rowKey: "Nam", value: 5200 }],
    },
  ],
  caveats: [],
};

describe("detectOuterLimit", () => {
  it("finds a plain outer LIMIT", () => {
    expect(detectOuterLimit("SELECT a, b FROM t ORDER BY b DESC LIMIT 200")).toBe(200);
    expect(detectOuterLimit("select a from t limit 200")).toBe(200);
  });

  it("handles trailing semicolons and OFFSET in either order", () => {
    expect(detectOuterLimit("SELECT a FROM t LIMIT 200;")).toBe(200);
    expect(detectOuterLimit("SELECT a FROM t LIMIT 200;;")).toBe(200);
    expect(detectOuterLimit("SELECT a FROM t LIMIT 200 OFFSET 10")).toBe(200);
    expect(detectOuterLimit("SELECT a FROM t OFFSET 10 LIMIT 200")).toBe(200);
  });

  it("ignores LIMIT inside comments, strings, and quoted identifiers", () => {
    expect(detectOuterLimit("SELECT a -- LIMIT 5\nFROM t LIMIT 200")).toBe(200);
    expect(detectOuterLimit("/* LIMIT 9 */ SELECT a FROM t LIMIT 200")).toBe(200);
    expect(detectOuterLimit("SELECT a FROM t LIMIT /* cap */ 200")).toBe(200);
    expect(detectOuterLimit("SELECT * FROM t WHERE name = 'LIMIT 5' LIMIT 200")).toBe(200);
    expect(detectOuterLimit("SELECT 'LIMIT 5'")).toBeNull();
    expect(detectOuterLimit('SELECT "LIMIT 5" FROM t')).toBeNull();
  });

  it("ignores LIMIT inside subqueries and CTEs", () => {
    expect(detectOuterLimit("WITH c AS (SELECT a FROM t LIMIT 5) SELECT * FROM c")).toBeNull();
    expect(detectOuterLimit("SELECT * FROM (SELECT a FROM t LIMIT 10) AS s")).toBeNull();
    expect(
      detectOuterLimit("SELECT * FROM (SELECT a FROM t LIMIT 10) AS s LIMIT 200"),
    ).toBe(200);
  });

  it("returns null for LIMIT ALL, missing LIMIT, and non-SQL input", () => {
    expect(detectOuterLimit("SELECT a FROM t LIMIT ALL")).toBeNull();
    expect(detectOuterLimit("SELECT a FROM t")).toBeNull();
    expect(detectOuterLimit("SELECT alimit FROM t")).toBeNull();
    expect(detectOuterLimit(null)).toBeNull();
    expect(detectOuterLimit(undefined)).toBeNull();
    expect(detectOuterLimit("")).toBeNull();
  });

  it("skips the citation header line comment", () => {
    expect(
      detectOuterLimit("-- @citations: metric:net_revenue\nSELECT a FROM t LIMIT 200"),
    ).toBe(200);
  });
});

describe("cappedLimit", () => {
  const sql = "SELECT a FROM t ORDER BY a LIMIT 200;";
  it("reports the cap only when the row count hits it", () => {
    expect(cappedLimit(sql, 200)).toBe(200);
    expect(cappedLimit(sql, 37)).toBeNull();
    expect(cappedLimit(sql, null)).toBeNull();
    expect(cappedLimit(sql, undefined)).toBeNull();
    expect(cappedLimit(null, 200)).toBeNull();
  });
});

describe("limit cap caveat (DoD O7)", () => {
  const sql = "SELECT product_id, name FROM sales GROUP BY product_id, name LIMIT 200;";

  it("adds a Vietnamese LIMIT caveat in viz when the cap is hit", async () => {
    const { rt } = harness();
    const out = await createUc03Viz({ model: null })(
      stateOf({
        status: "ok",
        columns: BUFFER.columns,
        resultPreview: BUFFER.rows,
        rowCount: 200,
        sql,
      }),
      rt,
    );
    const spec = out.vizSpec as Uc03VizSpec;
    expect(spec.report.caveats).toContain(limitCapCaveat(200, true));
    expect(spec.report.caveats.join(" ")).not.toContain("were truncated");
  });

  it("adds no caveat when the row count stays under the LIMIT", async () => {
    const { rt } = harness();
    const out = await createUc03Viz({ model: null })(
      stateOf({
        status: "ok",
        columns: BUFFER.columns,
        resultPreview: BUFFER.rows,
        rowCount: 37,
        sql,
      }),
      rt,
    );
    const spec = out.vizSpec as Uc03VizSpec;
    expect(spec.report.caveats.join(" ")).not.toContain("LIMIT 200");
  });

  it("adds no caveat when only a subquery LIMIT equals the row count", async () => {
    const { rt } = harness();
    const out = await createUc03Viz({ model: null })(
      stateOf({
        status: "ok",
        columns: BUFFER.columns,
        resultPreview: BUFFER.rows,
        rowCount: 3,
        sql: "SELECT region, revenue FROM (SELECT region, revenue FROM sales LIMIT 3) AS s",
      }),
      rt,
    );
    const spec = out.vizSpec as Uc03VizSpec;
    expect(spec.report.caveats.join(" ")).not.toMatch(/LIMIT 3|dòng đầu/);
  });

  it("keeps the truncated=true path unchanged", async () => {
    const { rt } = harness();
    const out = await createUc03Viz({ model: null })(
      stateOf({
        status: "ok",
        columns: BUFFER.columns,
        resultPreview: BUFFER.rows,
        resultTruncated: true,
        rowCount: null,
        sql: null,
      }),
      rt,
    );
    const spec = out.vizSpec as Uc03VizSpec;
    expect(spec.report.caveats.join(" ")).toMatch(/bị cắt bớt/i);
  });

  it("applies truncation claim guards to capped results without a code change", async () => {
    const { rt } = harness();
    const capped = await createUc03Viz({ model: scriptedModel(SUM_DRAFT) })(
      stateOf({
        status: "ok",
        columns: BUFFER.columns,
        resultPreview: BUFFER.rows,
        rowCount: 3,
        sql: "SELECT region, revenue FROM sales LIMIT 3",
      }),
      rt,
    );
    const cappedSpec = capped.vizSpec as Uc03VizSpec;
    expect(cappedSpec.stripped).toHaveLength(1);
    expect(cappedSpec.report.caveats.join(" ")).toMatch(/LIMIT 3/);

    const { rt: rtFree } = harness();
    const free = await createUc03Viz({ model: scriptedModel(SUM_DRAFT) })(
      stateOf({
        status: "ok",
        columns: BUFFER.columns,
        resultPreview: BUFFER.rows,
        rowCount: 3,
        sql: "SELECT region, revenue FROM sales",
      }),
      rtFree,
    );
    const freeSpec = free.vizSpec as Uc03VizSpec;
    expect(freeSpec.stripped).toHaveLength(0);
    expect(freeSpec.report.insights).toHaveLength(1);
  });
});

describe("capped deterministic answer text", () => {
  const preview = [
    { product: "A", revenue: 900 },
    { product: "B", revenue: 800 },
    { product: "C", revenue: 700 },
  ];
  const sql = "SELECT product, revenue FROM sales GROUP BY product LIMIT 200;";

  it("states the first-n rows instead of the full set", () => {
    const out = synthesizeAnswer(
      stateOf({ resultPreview: preview, rowCount: 200, sql }),
    );
    expect(out.answerText).toContain("Tìm thấy 200 dòng đầu theo giới hạn LIMIT 200");
    expect(out.answerText).not.toContain("Tìm thấy 200 dòng kết quả");
    expect(out.answerText).toContain("Đang hiển thị 3 trong 200 dòng đầu");
  });

  it("states the first-n rows for English questions too", () => {
    const out = synthesizeAnswer(
      stateOf({
        question: "Total net revenue per product in 2026",
        resultPreview: preview,
        rowCount: 200,
        sql,
      }),
    );
    expect(out.answerText).toContain("Tìm thấy 200 dòng đầu theo giới hạn LIMIT 200");
    expect(out.answerText).toContain("Đang hiển thị 3 trong 200 dòng đầu");
  });

  it("keeps the full-set wording when under the LIMIT", () => {
    const out = synthesizeAnswer(
      stateOf({ resultPreview: preview, rowCount: 37, sql }),
    );
    expect(out.answerText).toContain("Tìm thấy 37 dòng kết quả:");
    expect(out.answerText).toContain("Đang hiển thị 3 trong 37 dòng kết quả.");
  });
});
