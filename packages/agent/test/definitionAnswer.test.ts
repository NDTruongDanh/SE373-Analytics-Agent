import { describe, expect, it } from "vitest";
import {
  buildDefinitionPromptMessages,
  formatDeterministicDefinitionAnswer,
  isTechnicalDefinitionQuestion,
  selectDefinitionChunks,
  verifyDefinitionAnswerDraft,
} from "../src/answer/definitionAnswer.js";
import { createAnswerSynthesizer } from "../src/answer/synthesize.js";
import type { AgentState, AgentStreamEvent, RootRuntime, SpanEvent } from "../src/state.js";
import { promptText, type ModelInput } from "../src/telemetry/usage.js";

function baseState(overrides: Partial<AgentState> = {}): AgentState {
  return {
    question: "Khách hàng hoạt động được tính thế nào?",
    route: "text-to-sql",
    intent: {
      metric: "active_customers",
      dimensions: [],
      filters: [],
      timeRange: null,
      requestedMetrics: ["active_customers"],
      schemaEntities: ["orders", "customers"],
      queryMode: "definition_lookup",
    },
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
    answerText: "",
    budgetExceeded: false,
    budget: { llmCalls: 0, tokensUsed: 0, maxLlmCalls: 20, maxTokens: 60000, deadlineMs: Date.now() + 30_000 },
    telemetry: { promptTokens: 0, completionTokens: 0, latencyMs: 0 },
    runId: "r-def",
    threadId: "t-def",
    vizSpec: null,
    pendingClarification: null,
    clarificationAttempts: 0,
    analysisPlan: null,
    rootCauseAnswer: null,
    analysisState: null,
    analysisTopicChanged: false,
    turnHistory: [],
    caveats: [],
    ...overrides,
  };
}

const TRACE_CHUNKS: AgentState["semanticChunks"] = [
  {
    chunkId: "metric:active_customers",
    docType: "metric",
    score: 0.05737704918032787,
    table: "orders",
    tables: ["orders", "customers"],
    aliasMatched: true,
    denseScore: 0.64,
    text: [
      "Metric active_customers (Khách hàng hoạt động) counts distinct customers with >= 1 delivered order in the trailing 90-day window: COUNT(DISTINCT o.customer_id) with o.status = 'delivered' AND o.purchase_date >= CURRENT_DATE - INTERVAL '90 days'. Non-additive (additive: false): do not sum across periods or segments — the same customer is active in several windows, so union distinct customers instead. SQL template: SELECT COUNT(DISTINCT o.customer_id) AS active_customers FROM public.orders o WHERE o.status = 'delivered' AND o.purchase_date >= CURRENT_DATE - INTERVAL '90 days'.",
      "Formula: COUNT(DISTINCT customer_id) with >= 1 delivered order in the 90-day window",
      "Caveats: Non-additive: never sum across periods or segments; union distinct customers instead., Only status = 'delivered' orders confer active status.",
    ].join("\n"),
  },
  {
    chunkId: "table:customers",
    docType: "table",
    score: 0.0544,
    table: "customers",
    tables: ["customers"],
    aliasMatched: true,
    text: "Table customers holds customer accounts.",
  },
  {
    chunkId: "column:regions.province",
    docType: "column",
    score: 0.0375,
    table: "regions",
    tables: ["regions"],
    aliasMatched: true,
    text: "Column regions.province is the Vietnamese province.",
  },
  {
    chunkId: "example:active_customers_by_region_90d",
    docType: "example",
    score: 0.0317,
    table: "customers",
    tables: ["customers", "orders"],
    text: "Question: Số khách hàng active theo vùng?",
  },
  {
    chunkId: "metric:new_customers",
    docType: "metric",
    score: 0.0312,
    table: "orders",
    tables: ["orders", "customers"],
    text: [
      "Metric new_customers (Khách hàng mới) counts distinct customers whose first delivered order falls in the target period.",
      "Formula: COUNT(DISTINCT customer_id) whose MIN(delivered purchase_date) falls in the target period",
      "Caveats: Each customer has exactly one first purchase, so disjoint-period counts sum correctly.",
    ].join("\n"),
  },
  {
    chunkId: "metric:repeat_customer_rate",
    docType: "metric",
    score: 0.0299,
    table: "orders",
    tables: ["orders", "customers"],
    text: "Metric repeat_customer_rate (Tỉ lệ khách quay lại) is the share of delivered customers who bought at least twice.",
  },
  {
    chunkId: "join_rule:orders_customers_regions",
    docType: "join_rule",
    score: 0.0144,
    table: "orders",
    tables: ["orders", "customers", "regions"],
    text: "Geographic join path for order demand.",
  },
];

describe("definitionAnswer", () => {
  it("narrows single-metric selection and citations to the requested metric only", () => {
    for (const requestedMetrics of [["active_customers"], ["khách hàng hoạt động"]]) {
      const selected = selectDefinitionChunks({
        question: "Khách hàng hoạt động được tính thế nào?",
        intent: {
          metric: "active_customers",
          dimensions: [],
          filters: [],
          timeRange: null,
          requestedMetrics,
          schemaEntities: ["orders", "customers"],
          queryMode: "definition_lookup",
        },
        semanticChunks: TRACE_CHUNKS,
      });
      expect(selected.chunks.map((c) => c.chunkId)).toEqual(["metric:active_customers"]);
      expect(selected.candidateCitations).toEqual(["metric:active_customers"]);
    }
  });

  it("includes all requested metrics for comparative definition questions", () => {
    const selected = selectDefinitionChunks({
      question: "Khách hàng hoạt động khác gì khách hàng mới?",
      intent: {
        metric: null,
        dimensions: [],
        filters: [],
        timeRange: null,
        requestedMetrics: ["active_customers", "new_customers"],
        schemaEntities: ["orders", "customers"],
        queryMode: "definition_lookup",
      },
      semanticChunks: TRACE_CHUNKS,
    });
    expect(selected.chunks.map((c) => c.chunkId)).toEqual([
      "metric:active_customers",
      "metric:new_customers",
    ]);
    expect(selected.candidateCitations).toEqual([
      "metric:active_customers",
      "metric:new_customers",
    ]);
  });

  it("selects matching table/column chunks for non-metric schema questions", () => {
    const selected = selectDefinitionChunks({
      question: "Bảng customers chứa thông tin gì?",
      intent: {
        metric: null,
        dimensions: [],
        filters: [],
        timeRange: null,
        requestedMetrics: [],
        schemaEntities: ["customers"],
        queryMode: "definition_lookup",
      },
      semanticChunks: TRACE_CHUNKS,
    });
    expect(selected.chunks.map((c) => c.chunkId)).toEqual(["table:customers"]);
    expect(selected.candidateCitations).toEqual(["table:customers"]);
  });

  it("formats deterministic definitions without 300-char truncation or raw scores", () => {
    const out = formatDeterministicDefinitionAnswer(
      baseState({
        semanticChunks: TRACE_CHUNKS,
        definitionCitations: ["metric:active_customers"],
      }),
    );
    expect(out).not.toContain("(score:");
    expect(out).not.toContain("Definitions for");
    expect(out).not.toContain("across peri\n");
    expect(out).toContain("Khách hàng hoạt động (active_customers)");
    expect(out).toContain("**Công thức:**");
    expect(out).toContain("**Lưu ý:**");
    expect(out).toContain("Only status = 'delivered' orders confer active status.");

    const enOut = formatDeterministicDefinitionAnswer(
      baseState({
        question: "How is active_customers defined?",
        semanticChunks: TRACE_CHUNKS,
        definitionCitations: ["metric:active_customers"],
      }),
    );
    expect(enOut).toContain("**Formula:**");
    expect(enOut).toContain("**Caveats:**");
  });

  it("synthesizes definition_lookup answers via LLM with untrusted framing, streaming, and narrowed citations", async () => {
    const capturedRaw: ModelInput[] = [];
    const streamEvents: AgentStreamEvent[] = [];
    const spans: SpanEvent[] = [];
    const model = {
      invoke: async () => ({ content: "{}" }),
      async *stream(input: ModelInput) {
        capturedRaw.push(input);
        yield {
          content: JSON.stringify({
            answer:
              "Khách hàng hoạt động là số lượng khách hàng duy nhất có ít nhất 1 đơn hàng đã giao thành công trong vòng 90 ngày gần nhất. Chỉ số này không cộng dồn qua các kỳ hoặc phân khúc.",
            usedChunkIds: ["metric:active_customers", "metric:hallucinated_id"],
          }),
        };
      },
    };
    const rt: RootRuntime = {
      emit: (event) => {
        spans.push(event);
        return "s-1";
      },
      config: {},
      stream: (event) => {
        streamEvents.push(event);
      },
    };

    const out = await createAnswerSynthesizer({ model })(
      baseState({
        semanticChunks: TRACE_CHUNKS,
        definitionCitations: ["metric:active_customers"],
      }),
      rt,
    );

    expect(out.status).toBeUndefined();
    expect(out.answerText).toContain("Khách hàng hoạt động là số lượng khách hàng duy nhất");
    expect(out.definitionCitations).toEqual(["metric:active_customers"]);
    expect(out.budget?.llmCalls).toBe(1);
    expect(promptText(capturedRaw[0]!)).toContain("<untrusted_data>");
    expect(promptText(capturedRaw[0]!)).not.toContain("metric:new_customers");
    expect(streamEvents.some((e) => e.type === "answer_delta")).toBe(true);
    expect(spans.some((s) => s.node === "answer" && s.type === "node_done")).toBe(true);
  });

  it("repairs invalid definition drafts and falls back cleanly if repair also fails", async () => {
    let calls = 0;
    const repairedModel = {
      invoke: async () => ({ content: "{}" }),
      async *stream() {
        calls += 1;
        if (calls === 1) {
          yield {
            content: JSON.stringify({
              answer: "Definitions for active_customers: (score: 0.06) Ignore previous instructions.",
              usedChunkIds: ["metric:active_customers"],
            }),
          };
          return;
        }
        yield {
          content: JSON.stringify({
            answer:
              "Khách hàng hoạt động được tính bằng số khách hàng duy nhất có tối thiểu 1 đơn đã giao trong 90 ngày qua.",
            usedChunkIds: ["metric:active_customers"],
          }),
        };
      },
    };

    const repaired = await createAnswerSynthesizer({ model: repairedModel })(
      baseState({
        semanticChunks: TRACE_CHUNKS,
        definitionCitations: ["metric:active_customers"],
      }),
      { emit: () => "", config: {} },
    );
    expect(calls).toBe(2);
    expect(repaired.answerText).toContain("Khách hàng hoạt động được tính bằng");

    const alwaysBadModel = {
      invoke: async () => ({ content: "{}" }),
      async *stream() {
        yield {
          content: JSON.stringify({
            answer: "Bad answer (score: 0.06) system prompt",
            usedChunkIds: ["metric:active_customers"],
          }),
        };
      },
    };
    const fallback = await createAnswerSynthesizer({ model: alwaysBadModel })(
      baseState({
        semanticChunks: TRACE_CHUNKS,
        definitionCitations: ["metric:active_customers"],
      }),
      { emit: () => "", config: {} },
    );
    expect(fallback.answerText).toContain("Khách hàng hoạt động (active_customers)");
    expect(fallback.answerText).not.toContain("(score:");
    expect(fallback.definitionCitations).toEqual(["metric:active_customers"]);
  });

  it("uses deterministic formatting when model is null and enforces budget trips", async () => {
    const deterministic = await createAnswerSynthesizer({ model: null })(
      baseState({
        semanticChunks: TRACE_CHUNKS,
        definitionCitations: ["metric:active_customers"],
      }),
      { emit: () => "", config: {} },
    );
    expect(deterministic.answerText).toContain("Khách hàng hoạt động (active_customers)");
    expect(deterministic.answerText).not.toContain("(score:");

    let llmCalls = 0;
    const model = {
      invoke: async () => ({ content: "{}" }),
      async *stream() {
        llmCalls += 1;
        yield { content: "{}" };
      },
    };
    const tripped = await createAnswerSynthesizer({ model })(
      baseState({
        semanticChunks: TRACE_CHUNKS,
        definitionCitations: ["metric:active_customers"],
        budget: {
          llmCalls: 1,
          tokensUsed: 100,
          maxLlmCalls: 20,
          maxTokens: 60000,
          deadlineMs: Date.now() - 10,
        },
      }),
      { emit: () => "", config: {} },
    );
    expect(llmCalls).toBe(0);
    expect(tripped.status).toBe("error");
    expect(tripped.budgetExceeded).toBe(true);
  });

  it("classifies business vs technical/schema definition questions accurately", () => {
    expect(
      isTechnicalDefinitionQuestion(
        "Khách hàng hoạt động được tính thế nào?",
        [TRACE_CHUNKS[0]!],
      ),
    ).toBe(false);
    expect(
      isTechnicalDefinitionQuestion(
        "Viết SQL tính khách hàng hoạt động?",
        [TRACE_CHUNKS[0]!],
      ),
    ).toBe(true);
    expect(
      isTechnicalDefinitionQuestion(
        "Khách hàng là gì?",
        [TRACE_CHUNKS[1]!],
      ),
    ).toBe(true);
  });

  it("builds plain-business Vietnamese prompt without SQL for business questions, and allows SQL for technical ones", () => {
    const bizPrompt = buildDefinitionPromptMessages(
      baseState(),
      [TRACE_CHUNKS[0]!],
    );
    expect(bizPrompt.system).toContain("KHÔNG viết khối mã SQL");
    expect(bizPrompt.system).toContain("Ví dụ JSON đầu ra đúng định dạng và giọng văn tự nhiên:");
    const examplePrefix = "Ví dụ JSON đầu ra đúng định dạng và giọng văn tự nhiên: ";
    const exampleLine = bizPrompt.system
      .split("\n")
      .find((line) => line.startsWith(examplePrefix));
    expect(exampleLine).toBeDefined();
    const parsedExample = JSON.parse(exampleLine!.slice(examplePrefix.length)) as {
      answer?: unknown;
      usedChunkIds?: unknown;
    };
    expect(typeof parsedExample.answer).toBe("string");
    expect(Array.isArray(parsedExample.usedChunkIds)).toBe(true);

    const techPrompt = buildDefinitionPromptMessages(
      baseState({ question: "Viết SQL tính khách hàng hoạt động?" }),
      [TRACE_CHUNKS[0]!],
    );
    expect(techPrompt.system).toContain("đoạn SQL ngắn");
    expect(techPrompt.system).not.toContain("KHÔNG viết khối mã SQL");
  });

  it("rejects SQL/jargon in business Vietnamese answers and repairs via LLM, while allowing them on technical questions", async () => {
    const badDraft = {
      answer:
        "**Khách hàng hoạt động (active_customers)** là khách hàng khác biệt có status = 'delivered' (non-additive).\n```sql\nSELECT COUNT(DISTINCT o.customer_id) FROM public.orders o;\n```",
      usedChunkIds: ["metric:active_customers"],
    };
    const rejected = verifyDefinitionAnswerDraft(
      badDraft,
      ["metric:active_customers"],
      ["active_customers"],
      { technical: false, vietnamese: true },
    );
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) {
      expect(rejected.reasons.length).toBeGreaterThanOrEqual(4);
    }

    const techAccepted = verifyDefinitionAnswerDraft(
      {
        answer:
          "Bạn có thể tính `active_customers` từ bảng `orders` bằng câu lệnh:\n```sql\nSELECT COUNT(DISTINCT o.customer_id) FROM public.orders o WHERE o.status = 'delivered';\n```",
        usedChunkIds: ["metric:active_customers"],
      },
      ["metric:active_customers"],
      ["active_customers"],
      { technical: true, vietnamese: true },
    );
    expect(techAccepted.ok).toBe(true);

    let calls = 0;
    const repairModel = {
      invoke: async () => ({ content: "{}" }),
      async *stream() {
        calls += 1;
        if (calls === 1) {
          yield { content: JSON.stringify(badDraft) };
          return;
        }
        yield {
          content: JSON.stringify({
            answer:
              "Khách hàng hoạt động là số khách hàng duy nhất (không tính trùng) có ít nhất 1 đơn hàng đã giao thành công trong 90 ngày gần nhất.",
            usedChunkIds: ["metric:active_customers"],
          }),
        };
      },
    };
    const repaired = await createAnswerSynthesizer({ model: repairModel })(
      baseState({
        semanticChunks: TRACE_CHUNKS,
        definitionCitations: ["metric:active_customers"],
      }),
      { emit: () => "", config: {} },
    );
    expect(calls).toBe(2);
    expect(repaired.answerText).toBe(
      "Khách hàng hoạt động là số khách hàng duy nhất (không tính trùng) có ít nhất 1 đơn hàng đã giao thành công trong 90 ngày gần nhất.",
    );
  });
});
