import { describe, expect, it } from "vitest";
import {
  AgentResponseSchema,
  AnalysisStateSchema,
  BenchmarkRowSchema,
  CONTRACTS_VERSION,
  DbToolErrorSchema,
  ErrorCodes,
  IntentFilterSchema,
  REPAIRABLE_CODES,
  RETRYABLE_CODES,
  RenderChartInputSchema,
  SchemaCatalogSchema,
  SearchSemanticLayerInputSchema,
  SearchSemanticLayerOutputSchema,
  SemanticChunkMetadataSchema,
  SendAlertInputSchema,
  SQLAnswerSchema,
  SQLAnswerStatusSchema,
  SseAnswerDeltaEventSchema,
  SseProgressEventSchema,
  SseThoughtSummaryEventSchema,
  SSE_EVENT_NAMES,
  dbToolError,
} from "../src/index.js";

// Contracts 1.0.0 acceptance matrix (CONT-01..09): every code with both
// flags computed, camelCase-only shapes, the AgentResponse discriminator
// with all five variants, and the per-event SSE schemas.

const RETRYABLE_EXPECTED = ["TIMEOUT", "RATE_LIMITED", "INTERNAL_ERROR"];
const REPAIRABLE_EXPECTED = ["INVALID_SQL", "UNKNOWN_TABLE", "SQL_EXECUTION_ERROR"];

function validAnswer(status = "ok") {
  return {
    intent: {
      metric: "net_revenue",
      dimensions: [],
      filters: [],
      timeRange: null,
    },
    sql: "SELECT 1",
    tablesUsed: ["orders"],
    attempts: [
      {
        attemptNo: 1,
        sql: "SELECT 1",
        schemaRefs: ["orders"],
        validation: "ok",
        durationMs: 12,
      },
    ],
    resultPreview: [],
    answerText: "Revenue is 100.",
    status,
    telemetry: {
      promptTokens: 100,
      completionTokens: 50,
      estimatedCostUsd: 0.001,
      latencyMs: 200,
    },
  };
}

describe("contracts 2.0.0", () => {
  it("supports bounded AnalysisState", () => {
    expect(CONTRACTS_VERSION).toBe("2.0.0");
    expect(IntentFilterSchema.parse({ field: "region", operator: "=", value: "Nam" }).value).toBe("Nam");
    const parsed = AnalysisStateSchema.parse({
      metric: "net_revenue", timeRange: null, lastSqlHash: "a".repeat(64),
    });
    expect(parsed).toMatchObject({ dimensions: [], filters: [], requestedMetrics: [], schemaEntities: [], citations: [] });
    expect(AnalysisStateSchema.safeParse({ ...parsed, lastSqlHash: "not-a-hash" }).success).toBe(false);
    expect(AnalysisStateSchema.safeParse({ ...parsed, dimensions: new Array(11).fill("channel") }).success).toBe(false);
  });
  it("freezes CONTRACTS_VERSION at 2.0.0 with 12 codes", () => {
    expect(CONTRACTS_VERSION).toBe("2.0.0");
    expect(ErrorCodes).toHaveLength(12);
    expect(ErrorCodes).toContain("SQL_EXECUTION_ERROR");
  });

  it("computes retryable and repairable for every code", () => {
    expect([...RETRYABLE_CODES].sort()).toEqual([...RETRYABLE_EXPECTED].sort());
    expect([...REPAIRABLE_CODES].sort()).toEqual([...REPAIRABLE_EXPECTED].sort());
    for (const code of ErrorCodes) {
      const err = dbToolError(code, "probe");
      expect(err.retryable).toBe(RETRYABLE_EXPECTED.includes(code));
      expect(err.repairable).toBe(REPAIRABLE_EXPECTED.includes(code));
      expect(DbToolErrorSchema.parse(err)).toEqual(err);
    }
  });

  it("treats SQL_EXECUTION_ERROR as repairable but not retryable", () => {
    const err = dbToolError("SQL_EXECUTION_ERROR", "division by zero");
    expect(err).toMatchObject({ retryable: false, repairable: true });
  });

  it("rejects unknown codes and malformed errors", () => {
    expect(() =>
      DbToolErrorSchema.parse({ code: "NOPE", message: "x", retryable: false, repairable: false }),
    ).toThrow();
    expect(() =>
      DbToolErrorSchema.parse({ code: "TIMEOUT", message: "x", retryable: true }),
    ).toThrow();
    expect(() =>
      DbToolErrorSchema.parse({ code: "TIMEOUT", message: "x".repeat(501), retryable: true, repairable: false }),
    ).toThrow();
  });

  it("keeps cursorPosition optional and non-negative-integer", () => {
    expect(dbToolError("INVALID_SQL", "bad", 7).cursorPosition).toBe(7);
    expect(dbToolError("INVALID_SQL", "bad").cursorPosition).toBeUndefined();
    expect(() =>
      DbToolErrorSchema.parse({ code: "INVALID_SQL", message: "bad", retryable: false, repairable: true, cursorPosition: -1 }),
    ).toThrow();
    expect(() =>
      DbToolErrorSchema.parse({ code: "INVALID_SQL", message: "bad", retryable: false, repairable: true, cursorPosition: 1.5 }),
    ).toThrow();
  });

  it("accepts camelCase semantic metadata and rejects legacy keys", () => {
    const parsed = SemanticChunkMetadataSchema.parse({
      chunkId: "metric:net_revenue",
      docType: "metric",
      table: "orders",
      tables: ["orders"],
      metricName: "net_revenue",
      sensitivity: "public",
      updatedAt: "2026-10-26T00:00:00Z",
    });
    expect(parsed.chunkId).toBe("metric:net_revenue");
    expect(parsed.updatedAt).toBe("2026-10-26T00:00:00Z");
    expect(() =>
      SemanticChunkMetadataSchema.parse({
        chunk_id: "metric:net_revenue",
        doc_type: "metric",
        table: "orders",
        tables: ["orders"],
        metric_name: "net_revenue",
        sensitivity: "public",
        updated_at: "2026-10-26T00:00:00Z",
      }),
    ).toThrow();
  });

  it("accepts camelCase benchmark rows with ordered and rejects legacy keys", () => {
    const parsed = BenchmarkRowSchema.parse({
      id: "q01",
      question: "Revenue?",
      difficulty: "easy",
      goldSql: "SELECT 1",
      goldResultPath: "results/q01.json",
      ordered: true,
    });
    expect(parsed.ordered).toBe(true);
    expect(BenchmarkRowSchema.parse({ ...parsed, ordered: undefined }).ordered).toBeUndefined();
    expect(() =>
      BenchmarkRowSchema.parse({
        id: "q01",
        question: "Revenue?",
        difficulty: "easy",
        gold_sql: "SELECT 1",
        gold_result_path: "results/q01.json",
      }),
    ).toThrow();
  });

  it("widens SQLAnswerStatus with needs_clarification and restricted", () => {
    for (const status of ["ok", "no_data", "cannot_answer", "needs_clarification", "restricted", "error", "false_premise"]) {
      expect(SQLAnswerStatusSchema.parse(status)).toBe(status);
      expect(SQLAnswerSchema.parse(validAnswer(status)).status).toBe(status);
    }
  });

  it("discriminates all five AgentResponse variants", () => {
    expect(AgentResponseSchema.parse({ kind: "sql_answer", ...validAnswer() }).kind).toBe("sql_answer");
    // anomaly_alert requires strict AnomalyAlertSchema data (UC-10)
    const validAlertData = {
      metric: "metric:return_rate",
      currentValue: 0.185,
      expectedValue: 0.042,
      deviation: "z=+17.8",
      drilldownSegment: "regions.province = 'Đà Nẵng'",
      evidenceSql: "SELECT 1",
      recipientId: "ops_lead",
      severity: "critical" as const,
    };
    expect(
      AgentResponseSchema.parse({
        kind: "anomaly_alert",
        status: "ok",
        summary: "Alert.",
        data: validAlertData,
      }).kind,
    ).toBe("anomaly_alert");
    expect(() =>
      AgentResponseSchema.parse({
        kind: "anomaly_alert",
        status: "ok",
        summary: "Noted.",
        data: { n: 1 },
      }),
    ).toThrow();

    // analysis_plan requires strict AnalysisPlanSchema data
    const validPlanData = {
      question: "Vì sao doanh thu quý 3 giảm?",
      metricName: "net_revenue",
      metricType: "additive" as const,
      currentPeriod: { start: "2026-07-01", end: "2026-09-30" },
      baselinePeriod: { start: "2026-04-01", end: "2026-06-30" },
      baselineVal: 10000000,
      currentVal: 8500000,
      absDelta: -1500000,
      pctDelta: -15.0,
      isValidBaseline: true,
      steps: [],
      totalQueriesCount: 0,
      maxQueriesLimit: 20,
      maxDepthLimit: 4,
      drilldownThreshold: 30,
      unexploredBranches: [],
      residualOtherAbs: 0,
    };
    expect(
      AgentResponseSchema.parse({ kind: "analysis_plan", status: "ok", summary: "Kế hoạch phân tích.", data: validPlanData }).kind,
    ).toBe("analysis_plan");

    // root_cause requires strict RootCauseAnswerSchema data
    const validRcaData = {
      question: "Vì sao doanh thu quý 3 giảm?",
      metricName: "net_revenue",
      metricType: "additive" as const,
      currentPeriod: { start: "2026-07-01", end: "2026-09-30" },
      baselinePeriod: { start: "2026-04-01", end: "2026-06-30" },
      baselineVal: 10000000,
      currentVal: 8500000,
      absDelta: -1500000,
      pctDelta: -15.0,
      mathVerified: true,
      mathDiffRatio: 0.0,
      primaryCauses: [],
      residualOtherAbs: 0,
      unexploredBranches: [],
      totalQueriesCount: 0,
      finalReportMarkdown: "# Báo cáo phân tích nguyên nhân",
    };
    expect(
      AgentResponseSchema.parse({ kind: "root_cause", status: "ok", summary: "Nguyên nhân gốc.", data: validRcaData }).kind,
    ).toBe("root_cause");

    // insight_report requires strict InsightReportSchema data (UC-03)
    const validInsightData = {
      chartType: "bar" as const,
      chartSpec: {
        chart: "BarChart" as const,
        labels: ["Nam", "Trung", "Bac"],
        series: [{ category: "revenue", values: [5200, 3100, 2800] }],
      },
      chartReason: "Comparing revenue across three regions.",
      insights: [
        {
          claim: "South revenue was 5,200M VND, up 8.0% vs August.",
          evidence: [{ column: "revenue", rowKey: "Nam|2026-09", value: 5200 }],
        },
      ],
      caveats: [],
    };
    expect(
      AgentResponseSchema.parse({ kind: "insight_report", status: "ok", summary: "Verified insights.", data: validInsightData }).kind,
    ).toBe("insight_report");
    expect(() =>
      AgentResponseSchema.parse({ kind: "insight_report", status: "ok", summary: "Noted.", data: { n: 1 } }),
    ).toThrow();
    expect(() => AgentResponseSchema.parse({ kind: "nope", status: "ok", summary: "x", data: null })).toThrow();
    expect(() => AgentResponseSchema.parse({ kind: "insight_report", status: "ok", data: null })).toThrow();
    expect(() => AgentResponseSchema.parse({ kind: "sql_answer", ...validAnswer("bogus") })).toThrow();
  });

  it("validates every SSE progress event against its schema", () => {
    expect([...SSE_EVENT_NAMES].sort()).toEqual(
      [
        "answer_delta",
        "completed",
        "failed",
        "intent_parsed",
        "interrupt_waiting",
        "query_running",
        "schema_retrieved",
        "sql_generated",
        "sql_repaired",
        "thought_summary",
        "viz",
      ].sort(),
    );
    for (const event of SSE_EVENT_NAMES) {
      const parsed = SseProgressEventSchema.parse({ event, runId: "r1", threadId: "t1" });
      expect(parsed.event).toBe(event);
    }
    expect(
      SseThoughtSummaryEventSchema.parse({
        event: "thought_summary",
        runId: "r1",
        threadId: "t1",
        node: "understand",
        data: { sectionId: "understand-1-0", title: "Analyzing metric", index: 0, phase: "streaming" },
      }).data?.phase,
    ).toBe("streaming");
    expect(
      SseAnswerDeltaEventSchema.parse({
        event: "answer_delta",
        runId: "r1",
        threadId: "t1",
        node: "answer",
        data: { delta: "Doanh thu đạt 100.", reset: false },
      }).data?.delta,
    ).toBe("Doanh thu đạt 100.");
    expect(() =>
      SseThoughtSummaryEventSchema.parse({
        event: "thought_summary",
        runId: "r1",
        threadId: "t1",
        data: { sectionId: "s1", title: "", index: 0 },
      }),
    ).toThrow();
    expect(() =>
      SseAnswerDeltaEventSchema.parse({
        event: "answer_delta",
        runId: "r1",
        threadId: "t1",
        data: { delta: "" },
      }),
    ).toThrow();
    expect(() =>
      SseProgressEventSchema.parse({ event: "started", runId: "r1", threadId: "t1" }),
    ).toThrow();
    expect(() =>
      SseProgressEventSchema.parse({ event: "completed", threadId: "t1" }),
    ).toThrow();
  });

  it("parses the catalog with sensitive and large flags", () => {
    const parsed = SchemaCatalogSchema.parse({
      tables: [
        {
          name: "orders",
          columns: [
            { name: "id", type: "integer", nullable: false, sensitive: false, large: true },
            { name: "phone", type: "text", nullable: true, sensitive: true, large: false },
          ],
        },
      ],
    });
    expect(parsed.tables[0].columns[1]).toMatchObject({ sensitive: true, large: false });
  });

  it("bounds the additive search, render, and alert surfaces", () => {
    expect(SearchSemanticLayerInputSchema.parse({ query: "revenue" }).topK).toBe(5);
    expect(() => SearchSemanticLayerInputSchema.parse({ query: "" })).toThrow();
    expect(() => SearchSemanticLayerInputSchema.parse({ query: "x", topK: 21 })).toThrow();
    const chunk = {
      chunkId: "metric:net_revenue",
      docType: "metric",
      table: "orders",
      tables: ["orders"],
      metricName: "net_revenue",
      content: "Net revenue definition",
      score: 0.9,
    };
    expect(SearchSemanticLayerOutputSchema.parse({ chunks: [chunk] }).chunks).toHaveLength(1);
    expect(
      RenderChartInputSchema.parse({
        chartType: "bar",
        spec: {
          chart: "BarChart",
          labels: ["Nam", "Trung", "Bac"],
          series: [{ category: "revenue", values: [5200, 3100, 2800] }],
        },
      }).chartType,
    ).toBe("bar");
    expect(() =>
      RenderChartInputSchema.parse({
        chartType: "3d",
        spec: {
          chart: "BarChart",
          labels: ["Nam"],
          series: [{ category: "revenue", values: [1] }],
        },
      }),
    ).toThrow();
    expect(() =>
      RenderChartInputSchema.parse({ chartType: "bar", spec: { chart: "None" } }),
    ).toThrow();
    const alert = {
      recipientId: "u1",
      severity: "critical",
      metric: "net_revenue",
      currentValue: 10,
      expectedValue: 100,
      deviation: "z=-3.1",
      drilldownSegment: "2026-09-14|Da Nang",
      evidenceSql: "SELECT 1",
      message: "Drop detected",
    };
    expect(SendAlertInputSchema.parse(alert).severity).toBe("critical");
    expect(() => SendAlertInputSchema.parse({ ...alert, severity: "urgent" })).toThrow();
  });
});
