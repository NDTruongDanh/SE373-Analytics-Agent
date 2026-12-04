import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { SseThoughtSummaryData } from "@shared/contracts";
import {
  extractChunkThought,
  ThinkTagSplitter,
  ThoughtSummaryExtractor,
} from "../src/telemetry/thoughtSummary.js";
import { invokeJsonWithUsage } from "../src/telemetry/usage.js";

describe("thought summary extraction", () => {
  it("extracts bold and markdown section headings without emitting full thought bodies", () => {
    const emitted: SseThoughtSummaryData[] = [];
    const extractor = new ThoughtSummaryExtractor({
      prefix: "understand-1",
      onSummary: (item) => emitted.push(item),
    });

    const rawThought = [
      "**Analyzing the user question**",
      "The user asks for net revenue by region in Q4. Let me inspect tables.",
      "",
      "## Checking join cardinality",
      "orders joins order_items 1:N, so I must pre-aggregate payments first.",
      "",
      "**Drafting SQL proposal**: We will group by region and sum net_revenue.",
    ].join("\n");

    for (let i = 0; i < rawThought.length; i += 9) {
      extractor.push(rawThought.slice(i, i + 9));
    }
    extractor.flush();

    const titles = [...new Set(emitted.map((e) => e.title))];
    expect(titles).toEqual([
      "Analyzing the user question",
      "Checking join cardinality",
      "Drafting SQL proposal",
    ]);
    for (const item of emitted) {
      expect(item.title).not.toContain("pre-aggregate payments");
      expect(item.title).not.toContain("group by region");
    }
    expect(emitted[emitted.length - 1]?.phase).toBe("done");
  });

  it("falls back to concise first-sentence summaries for unheaded reasoning", () => {
    const emitted: SseThoughtSummaryData[] = [];
    const extractor = new ThoughtSummaryExtractor({
      prefix: "propose-1",
      onSummary: (item) => emitted.push(item),
    });

    extractor.push(
      "First I need to verify which tables contain revenue figures. Here is a long internal calculation that should never be shown to the user.\n\n",
    );
    extractor.push(
      "Next I will check the status filter for delivered orders. More hidden chain-of-thought details here.",
    );
    extractor.flush();

    const uniqueTitles = [...new Set(emitted.map((e) => e.title))];
    expect(uniqueTitles).toEqual([
      "First I need to verify which tables contain revenue figures.",
      "Next I will check the status filter for delivered orders.",
    ]);
  });

  it("redacts PII and caps total emitted sections", () => {
    const emitted: SseThoughtSummaryData[] = [];
    const extractor = new ThoughtSummaryExtractor({
      prefix: "test",
      maxSections: 2,
      onSummary: (item) => emitted.push(item),
    });

    extractor.push("**Checking contact 0901234567 and alice@example.com**\n");
    extractor.push("**Section two summary**\n");
    extractor.push("**Section three should be capped**\n");
    extractor.flush();

    const titles = [...new Set(emitted.map((e) => e.title))];
    expect(titles).toHaveLength(2);
    expect(titles[0]).not.toContain("0901234567");
    expect(titles[0]).not.toContain("alice@example.com");
    expect(titles[1]).toBe("Section two summary");
  });

  it("splits <think> tags cleanly across arbitrary chunk boundaries", () => {
    const splitter = new ThinkTagSplitter();
    const parts = ["<thi", "nk>**Planning**\nBody</th", "ink>{\"ok\":true}"];
    let content = "";
    let thought = "";
    for (const part of parts) {
      const res = splitter.push(part);
      content += res.content;
      thought += res.thought;
    }
    const tail = splitter.flush();
    content += tail.content;
    thought += tail.thought;

    expect(thought).toBe("**Planning**\nBody");
    expect(content).toBe('{"ok":true}');
  });

  it("extracts reasoning text from additional_kwargs and structured content blocks", () => {
    expect(
      extractChunkThought({
        additional_kwargs: { reasoning_content: "**Step 1**\n" },
      }),
    ).toBe("**Step 1**\n");
    expect(
      extractChunkThought({
        content: [
          { type: "thinking", thinking: "**Thinking block**" },
          { type: "text", text: '{"ok":true}' },
        ],
      }),
    ).toBe("**Thinking block**");
    expect(
      extractChunkThought({
        content: [
          { type: "reasoning", summary: [{ text: "Summarizing plan" }] },
        ],
      }),
    ).toBe("Summarizing plan");
  });

  it("streams thought summaries from invokeJsonWithUsage without polluting JSON parsing", async () => {
    const thoughts: SseThoughtSummaryData[] = [];
    const schema = z.object({ ok: z.boolean() });
    const fakeModel = {
      invoke: async () => ({ content: '{"ok":true}' }),
      async *stream() {
        yield {
          content: "",
          additional_kwargs: { reasoning_content: "**Inspecting schema**\nDetailed notes...\n" },
        };
        yield {
          content: [
            { type: "thinking", thinking: "\n**Validating SQL**\nMore internal notes\n" },
            { type: "text", text: '{"ok":' },
          ],
        };
        yield { content: "true}" };
      },
    };

    const out = await invokeJsonWithUsage(fakeModel, schema, "prompt", {
      node: "understand",
      onThoughtSummary: (data) => thoughts.push(data),
    });

    expect(out.parsed).toEqual({ ok: true });
    expect([...new Set(thoughts.map((t) => t.title))]).toEqual([
      "Inspecting schema",
      "Validating SQL",
    ]);
    expect(thoughts[thoughts.length - 1]?.phase).toBe("done");
  });
});
