import { FakeListChatModel } from "@langchain/core/utils/testing";
import type { AnalysisState } from "@shared/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { RCA_ROUTE, TEXT_TO_SQL_ROUTE } from "../src/constants.js";
import {
  buildRouterPromptMessages,
  createRouter,
  decideRoute,
  routeQuestion,
  type RouterModelLike,
} from "../src/router.js";
import { createBudgetState } from "../src/queryExecutor/budgets.js";
import { AgentStateSchema, type SpanEvent } from "../src/state.js";

describe("router decision agent", () => {
  const originalApiKey = process.env["AGENT_MODEL_API_KEY"];

  afterEach(() => {
    if (originalApiKey === undefined) {
      delete process.env["AGENT_MODEL_API_KEY"];
    } else {
      process.env["AGENT_MODEL_API_KEY"] = originalApiKey;
    }
  });

  it("classifies RCA and text-to-sql questions via the model with prompt context, tokens, and llm_call span", async () => {
    const capturedPrompts: string[] = [];
    const model: RouterModelLike = {
      invoke: async (input) => {
        capturedPrompts.push(JSON.stringify(input));
        return {
          content: JSON.stringify({
            route: RCA_ROUTE,
            reason: "Asking why net revenue dropped month-over-month.",
          }),
          usage_metadata: { input_tokens: 42, output_tokens: 18 },
          response_metadata: { model_name: "gpt-4o-mini" },
        };
      },
      async *stream(input) {
        capturedPrompts.push(JSON.stringify(input));
        yield {
          content: JSON.stringify({
            route: RCA_ROUTE,
            reason: "Asking why net revenue dropped month-over-month.",
          }),
          usage_metadata: { input_tokens: 42, output_tokens: 18 },
          response_metadata: { model_name: "gpt-4o-mini" },
        };
      },
    };

    const spans: SpanEvent[] = [];
    const prior: AnalysisState = {
      metric: "net_revenue",
      dimensions: ["channel"],
      filters: [{ field: "region", operator: "=", value: "Nam" }],
      timeRange: "2026-09",
      lastSqlHash: "a".repeat(64),
    };
    const turnHistory = [
      {
        question: "Doanh thu tháng 9 theo kênh?",
        summary: "Returned 3 rows",
        status: "ok" as const,
        route: TEXT_TO_SQL_ROUTE,
      },
    ];

    const result = await decideRoute(
      "Nguyên nhân kênh này thì sao?",
      prior,
      {
        model,
        turnHistory,
        emit: (event) => {
          spans.push(event);
          return "s-1";
        },
      },
    );

    expect(result.route).toBe(RCA_ROUTE);
    expect(result.source).toBe("llm");
    expect(result.reason).toBe("Asking why net revenue dropped month-over-month.");
    expect(result.llmCalls).toBe(1);
    expect(result.inputTokens).toBe(42);
    expect(result.outputTokens).toBe(18);
    expect(result.model).toBe("gpt-4o-mini");

    const prompt = buildRouterPromptMessages(
      "Nguyên nhân kênh này thì sao?",
      prior,
      turnHistory,
    );
    expect(prompt.system).toContain("text-to-sql");
    expect(prompt.system).toContain("root-cause-analysis");
    expect(prompt.system).toContain("untrusted data");
    expect(prompt.user).toContain("Nguyên nhân kênh này thì sao?");
    expect(prompt.user).toContain("net_revenue");
    expect(prompt.user).toContain("Doanh thu tháng 9 theo kênh?");
    expect(capturedPrompts[0]).toContain("net_revenue");

    const llmSpan = spans.find(
      (s) => s.node === "router" && s.type === "llm_call",
    );
    expect(llmSpan?.payload).toMatchObject({
      model: "gpt-4o-mini",
      inputTokens: 42,
      outputTokens: 18,
      route: RCA_ROUTE,
    });

    const ttsFake = new FakeListChatModel({
      responses: [
        JSON.stringify({
          route: TEXT_TO_SQL_ROUTE,
          reason: "Standard aggregation query.",
        }),
      ],
    });
    await expect(
      routeQuestion("Tổng doanh thu tháng 9 là bao nhiêu?", null, {
        model: ttsFake,
      }),
    ).resolves.toBe(TEXT_TO_SQL_ROUTE);
  });

  it("falls back to text-to-sql when model is null, question is empty, budget is tripped, or output is invalid", async () => {
    delete process.env["AGENT_MODEL_API_KEY"];

    const noKey = await decideRoute("Vì sao doanh thu giảm?");
    expect(noKey).toMatchObject({
      route: TEXT_TO_SQL_ROUTE,
      source: "fallback",
      llmCalls: 0,
    });

    const explicitNull = await decideRoute("Vì sao doanh thu giảm?", null, {
      model: null,
    });
    expect(explicitNull).toMatchObject({
      route: TEXT_TO_SQL_ROUTE,
      source: "fallback",
      llmCalls: 0,
    });

    const empty = await decideRoute("   ", null, {
      model: new FakeListChatModel({
        responses: [JSON.stringify({ route: RCA_ROUTE })],
      }),
    });
    expect(empty).toMatchObject({
      route: TEXT_TO_SQL_ROUTE,
      source: "fallback",
      llmCalls: 0,
    });

    const trippedBudget = createBudgetState({ maxLlmCalls: 1 });
    trippedBudget.llmCalls = 1;
    const budgetBlocked = await decideRoute("Vì sao doanh thu giảm?", null, {
      model: new FakeListChatModel({
        responses: [JSON.stringify({ route: RCA_ROUTE })],
      }),
      budget: trippedBudget,
    });
    expect(budgetBlocked).toMatchObject({
      route: TEXT_TO_SQL_ROUTE,
      source: "fallback",
      llmCalls: 0,
    });

    const malformed = await decideRoute("Vì sao doanh thu giảm?", null, {
      model: new FakeListChatModel({
        responses: ["not valid json", "still not valid json"],
      }),
    });
    expect(malformed).toMatchObject({
      route: TEXT_TO_SQL_ROUTE,
      source: "fallback",
      llmCalls: 0,
    });

    const throwingModel: RouterModelLike = {
      invoke: async () => {
        throw new Error("network down");
      },
      async *stream() {
        throw new Error("network down");
      },
    };
    const errored = await decideRoute("Vì sao doanh thu giảm?", null, {
      model: throwingModel,
    });
    expect(errored).toMatchObject({
      route: TEXT_TO_SQL_ROUTE,
      source: "fallback",
      llmCalls: 0,
    });
  });

  it("createRouter emits node_done, updates budget/telemetry, and resets turn-scoped fields on follow-up turns", async () => {
    const model: RouterModelLike = {
      invoke: async () => ({
        content: JSON.stringify({ route: RCA_ROUTE, reason: "Follow-up RCA." }),
        usage_metadata: { input_tokens: 30, output_tokens: 12 },
      }),
      async *stream() {
        yield {
          content: JSON.stringify({ route: RCA_ROUTE, reason: "Follow-up RCA." }),
          usage_metadata: { input_tokens: 30, output_tokens: 12 },
        };
      },
    };
    const router = createRouter({ model });
    const spans: SpanEvent[] = [];
    const base = AgentStateSchema.parse({
      question: "Vì sao kênh này giảm?",
      sql: "SELECT 1",
      answerText: "prior answer",
      status: "ok",
      tablesUsed: ["orders"],
      turnHistory: [
        {
          question: "Doanh thu kênh Shopee?",
          summary: "100",
          status: "ok",
          route: TEXT_TO_SQL_ROUTE,
        },
      ],
    });

    const update = await router(base, {
      emit: (e) => {
        spans.push(e);
        return `s-${spans.length}`;
      },
      config: { configurable: {} },
    });

    expect(update.route).toBe(RCA_ROUTE);
    expect(update.sql).toBeNull();
    expect(update.answerText).toBe("");
    expect(update.status).toBe("no_data");
    expect(update.tablesUsed).toEqual([]);
    expect(update.budget).toEqual({ llmCalls: 1, tokensUsed: 42 });
    expect(update.telemetry).toMatchObject({
      promptTokens: 30,
      completionTokens: 12,
    });
    const nodeDone = spans.find(
      (s) => s.node === "router" && s.type === "node_done",
    );
    expect(nodeDone?.payload).toEqual({ route: RCA_ROUTE, source: "llm" });
  });
});
