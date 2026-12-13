import { describe, expect, it } from "vitest";
import { createAnswerSynthesizer } from "../src/answer/synthesize.js";
import { emitAnswerChunks, IncrementalClaimsExtractor } from "../src/answer/stream.js";
import type { AgentState, AgentStreamEvent, RootRuntime } from "../src/state.js";

function makeState(overrides: Partial<AgentState> = {}): AgentState {
  return {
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
    tablesUsed: [],
    toolsCalled: [],
    errorCode: null,
    answerText: "",
    budgetExceeded: false,
    budget: { llmCalls: 0, tokensUsed: 0, maxLlmCalls: 20, maxTokens: 60000, deadlineMs: 0 },
    telemetry: { promptTokens: 0, completionTokens: 0, latencyMs: 0 },
    runId: "r",
    threadId: "t",
    vizSpec: null,
    pendingClarification: null,
    clarificationAttempts: 0,
    analysisPlan: null,
    rootCauseAnswer: null,
    caveats: [],
    question: "Doanh thu theo khu vực là bao nhiêu?",
    route: "text-to-sql",
    status: "ok",
    sql: "-- @citations: metric:net_revenue\nSELECT region, revenue FROM orders",
    columns: ["region", "revenue"],
    resultPreview: [
      { region: "Nam", revenue: 5200 },
      { region: "Bac", revenue: 2800 },
    ],
    rowCount: 2,
    resultTruncated: false,
    ...overrides,
  };
}

function makeRuntime(events: AgentStreamEvent[]): RootRuntime {
  return {
    emit: () => "",
    config: {},
    stream: (event) => events.push(event),
  };
}

describe("K7-safe answer streaming", () => {
  it("extracts completed claim objects incrementally across JSON chunks", () => {
    const extractor = new IncrementalClaimsExtractor();
    const json =
      '{"claims":[{"claim":"A","derivation":"cell","evidence":[{"column":"c","rowKey":"k","value":1}]},{"claim":"B","derivation":"cell","evidence":[{"column":"c","rowKey":"k2","value":2}]}]}';
    const found: string[] = [];
    for (let i = 0; i < json.length; i += 7) {
      found.push(...extractor.push(json.slice(i, i + 7)));
    }
    expect(found).toHaveLength(2);
    expect(JSON.parse(found[0]!).claim).toBe("A");
    expect(JSON.parse(found[1]!).claim).toBe("B");
  });

  it("chunks answer text on whitespace boundaries preserving byte-for-byte fidelity", () => {
    const events: AgentStreamEvent[] = [];
    const text = "Khu vực Nam đạt 5200 và khu vực Bắc đạt 2800 trong kỳ phân tích.";
    emitAnswerChunks((ev) => events.push(ev), "answer", text, { chunkSize: 20 });
    expect(events.length).toBeGreaterThan(2);
    const rebuilt = events
      .filter((e) => e.type === "answer_delta")
      .map((e) => e.data.delta)
      .join("");
    expect(rebuilt).toBe(text);
  });

  it("streams verified claims incrementally and emits thought summaries during model synthesis", async () => {
    const events: AgentStreamEvent[] = [];
    const draft = {
      claims: [
        {
          claim: "Khu vực Nam ghi nhận 5200.",
          derivation: "cell",
          evidence: [{ column: "revenue", rowKey: "Nam", value: 5200 }],
        },
        {
          claim: "Khu vực Bac ghi nhận 2800.",
          derivation: "cell",
          evidence: [{ column: "revenue", rowKey: "Bac", value: 2800 }],
        },
      ],
    };
    const serialized = JSON.stringify(draft);
    const mid = serialized.indexOf('},{"claim":"Khu vực Bac') + 1;

    const fakeModel = {
      invoke: async () => ({ content: serialized }),
      async *stream() {
        yield {
          content: "",
          additional_kwargs: { reasoning_content: "**Reviewing verified rows**\nChecking numbers.\n" },
        };
        yield { content: serialized.slice(0, mid) };
        yield { content: serialized.slice(mid) };
      },
    };

    const synth = createAnswerSynthesizer({ model: fakeModel });
    const update = await synth(makeState(), makeRuntime(events));

    const thoughtEvents = events.filter((e) => e.type === "thought_summary");
    expect(thoughtEvents.some((e) => e.data.title === "Reviewing verified rows")).toBe(true);

    const deltaEvents = events.filter((e) => e.type === "answer_delta");
    expect(deltaEvents.length).toBeGreaterThan(0);
    expect(deltaEvents.some((e) => e.data.reset === true)).toBe(false);
    const streamed = deltaEvents.map((e) => e.data.delta).join("");
    expect(streamed).toBe(update.answerText);
  });

  it("withholds unverified claims during streaming and falls back cleanly", async () => {
    const events: AgentStreamEvent[] = [];
    const badDraft = {
      claims: [
        {
          claim: "Khu vực Nam đạt 999999.",
          derivation: "cell",
          evidence: [{ column: "revenue", rowKey: "Nam", value: 999999 }],
        },
      ],
    };
    const serialized = JSON.stringify(badDraft);
    const fakeModel = {
      invoke: async () => ({ content: serialized }),
      async *stream() {
        yield { content: serialized };
      },
    };

    const synth = createAnswerSynthesizer({ model: fakeModel });
    const update = await synth(makeState(), makeRuntime(events));

    const streamed = events
      .filter((e) => e.type === "answer_delta")
      .map((e) => e.data.delta)
      .join("");
    expect(streamed).not.toContain("999999");
    expect(streamed).toBe(update.answerText);
  });

  it("streams deterministic answers when no model draft runs", async () => {
    const events: AgentStreamEvent[] = [];
    const synth = createAnswerSynthesizer({ model: null });
    const update = await synth(makeState(), makeRuntime(events));

    const deltaEvents = events.filter((e) => e.type === "answer_delta");
    expect(deltaEvents.length).toBeGreaterThan(0);
    expect(deltaEvents.map((e) => e.data.delta).join("")).toBe(update.answerText);
  });

  it("resets claim extractor across format-reask retries when attempt 1 truncates before a full claim", async () => {
    const events: AgentStreamEvent[] = [];
    const validDraft = {
      claims: [
        {
          claim: "Khu vực Nam ghi nhận 5200.",
          derivation: "cell",
          evidence: [{ column: "revenue", rowKey: "Nam", value: 5200 }],
        },
        {
          claim: "Khu vực Bac ghi nhận 2800.",
          derivation: "cell",
          evidence: [{ column: "revenue", rowKey: "Bac", value: 2800 }],
        },
      ],
    };
    const serialized = JSON.stringify(validDraft);
    let call = 0;
    const fakeModel = {
      invoke: async () => ({ content: serialized }),
      async *stream() {
        call += 1;
        if (call === 1) {
          yield { content: '{"claims":[{"claim":"Khu vực Nam' };
          return;
        }
        yield { content: serialized };
      },
    };

    const synth = createAnswerSynthesizer({ model: fakeModel });
    const update = await synth(makeState(), makeRuntime(events));

    expect(call).toBe(2);
    const deltaEvents = events.filter((e) => e.type === "answer_delta");
    expect(deltaEvents.length).toBeGreaterThan(0);
    expect(deltaEvents.some((e) => e.data.reset === true)).toBe(false);
    expect(deltaEvents.map((e) => e.data.delta).join("")).toBe(update.answerText);
  });

  it("reconciles without duplication when attempt 1 streams a partial draft before failing mid-claim-2", async () => {
    const events: AgentStreamEvent[] = [];
    const validDraft = {
      claims: [
        {
          claim: "Khu vực Nam ghi nhận 5200.",
          derivation: "cell",
          evidence: [{ column: "revenue", rowKey: "Nam", value: 5200 }],
        },
        {
          claim: "Khu vực Bac ghi nhận 2800.",
          derivation: "cell",
          evidence: [{ column: "revenue", rowKey: "Bac", value: 2800 }],
        },
      ],
    };
    const serialized = JSON.stringify(validDraft);
    const partialAttempt1 =
      '{"claims":[{"claim":"Khu vực Nam ghi nhận 5200.","derivation":"cell","evidence":[{"column":"revenue","rowKey":"Nam","value":5200}]},{"claim":"Khu vực Bac';
    let call = 0;
    const fakeModel = {
      invoke: async () => ({ content: serialized }),
      async *stream() {
        call += 1;
        if (call === 1) {
          yield { content: partialAttempt1 };
          return;
        }
        yield { content: serialized };
      },
    };

    const synth = createAnswerSynthesizer({ model: fakeModel });
    const update = await synth(makeState(), makeRuntime(events));

    expect(call).toBe(2);
    let rendered = "";
    for (const event of events) {
      if (event.type !== "answer_delta") continue;
      rendered = event.data.reset ? event.data.delta : rendered + event.data.delta;
    }
    expect(rendered).toBe(update.answerText);
  });

  it("reconciles streamed text cleanly when grounding repair replaces or completes a partial draft", async () => {
    const events: AgentStreamEvent[] = [];
    const attempt1 = JSON.stringify({
      claims: [
        {
          claim: "Khu vực Nam ghi nhận 5200.",
          derivation: "cell",
          evidence: [{ column: "revenue", rowKey: "Nam", value: 5200 }],
        },
        {
          claim: "Khu vực Bac dẫn đầu với 2800.",
          derivation: "cell",
          evidence: [{ column: "revenue", rowKey: "Bac", value: 2800 }],
        },
      ],
    });
    const repaired = JSON.stringify({
      claims: [
        {
          claim: "Khu vực Nam ghi nhận 5200.",
          derivation: "cell",
          evidence: [{ column: "revenue", rowKey: "Nam", value: 5200 }],
        },
        {
          claim: "Khu vực Bac ghi nhận 2800.",
          derivation: "cell",
          evidence: [{ column: "revenue", rowKey: "Bac", value: 2800 }],
        },
      ],
    });
    let call = 0;
    const fakeModel = {
      invoke: async () => ({ content: repaired }),
      async *stream() {
        call += 1;
        yield { content: call === 1 ? attempt1 : repaired };
      },
    };

    const synth = createAnswerSynthesizer({ model: fakeModel });
    const update = await synth(makeState(), makeRuntime(events));

    expect(call).toBe(2);
    expect(update.answerText).toBe("Khu vực Nam ghi nhận 5200.\n\nKhu vực Bac ghi nhận 2800.");
    let rendered = "";
    for (const event of events) {
      if (event.type !== "answer_delta") continue;
      rendered = event.data.reset ? event.data.delta : rendered + event.data.delta;
    }
    expect(rendered).toBe(update.answerText);
  });
});
