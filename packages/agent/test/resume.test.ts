// Resume tests (AGENT-08, 01-12): clarification payloads, stable thread ids,
// and a DB-free MemorySaver proof that interrupt plus Command-resume on the
// same thread_id completes without re-running completed nodes, while a fresh
// thread_id starts clean. No network, no database.

import { describe, expect, it } from "vitest";
import { MemorySaver, StateGraph, StateSchema, START, END } from "@langchain/langgraph";
import { z } from "zod";
import {
  classifyTableClarificationValue,
  getApprovalMode,
  isSameThread,
  makeThreadId,
  NO_MATCHING_TABLE_OPTION,
  pauseForApproval,
  requestClarification,
  resumeDecision,
} from "../src/hitl.js";
import { THREAD_ID_MAX_LENGTH } from "../src/constants.js";

const ResumeState = new StateSchema({
  hits: z.number().default(0),
  decision: z.string().nullable().default(null),
});

/** Minimal two-node graph: side-effecting node a, interrupting node b. */
function buildGraph(counts: { a: number }) {
  return new StateGraph(ResumeState)
    .addNode("a", async () => {
      counts.a += 1;
      return { hits: 1 };
    })
    .addNode("b", async () => {
      const verdict = pauseForApproval({
        action: "review_sql",
        sql: "SELECT 1",
      });
      return {
        decision: typeof verdict === "string" ? verdict : String(verdict),
      };
    })
    .addEdge(START, "a")
    .addEdge("a", "b")
    .addEdge("b", END)
    .compile({ checkpointer: new MemorySaver() });
}

function interruptedOf(output: unknown): unknown[] | undefined {
  return (output as { __interrupt__?: unknown[] }).__interrupt__;
}

describe("hitl helpers", () => {
  it("builds stable chat thread ids under the limit", () => {
    expect(makeThreadId("u1", "s1")).toBe("chat:u1:s1");
    expect(isSameThread(makeThreadId("u1", "s1"), "chat:u1:s1")).toBe(true);
    expect(isSameThread("chat:u1:s1", "chat:u1:s2")).toBe(false);
    expect(() => makeThreadId("", "s1")).toThrow(/non-empty/);
    expect(() => makeThreadId("u1", "x".repeat(THREAD_ID_MAX_LENGTH))).toThrow(
      /exceeds/,
    );
  });

  it("returns the structured needs_clarification payload", () => {
    expect(
      requestClarification({
        field: "metric",
        question: "pick a metric",
        options: ["a", "b"],
        attempts: 0,
      }),
    ).toEqual({
      status: "needs_clarification",
      reason: "pick a metric",
      sql: null,
      pendingClarification: {
        field: "metric",
        question: "pick a metric",
        options: ["a", "b"],
        attempts: 0,
      },
    });
    expect(
      requestClarification({
        field: "timeRange",
        question: "which time range",
        options: ["q1", "q2"],
        attempts: 1,
        table: "orders",
      }).table,
    ).toBe("orders");
    expect(() =>
      requestClarification({ field: "metric", question: "", options: ["a", "b"], attempts: 0 }),
    ).toThrow(
      /question/,
    );
    expect(() =>
      requestClarification({ field: "metric", question: "r", options: ["a"], attempts: 0 }),
    ).toThrow(/options/);
    expect(() =>
      requestClarification({ field: "metric", question: "r", options: ["a", "b"], attempts: 3 }),
    ).toThrow(/attempts/);
  });

  it("accepts NO_MATCHING_TABLE_OPTION, aliases, and valid catalog tables beyond top suggestions", () => {
    const req = requestClarification({
      field: "table",
      question: "Chọn bảng nào?",
      options: ["orders", "channels", NO_MATCHING_TABLE_OPTION],
      attempts: 0,
    }).pendingClarification;
    const catalog = ["orders", "channels", "sellers", "regions"];

    expect(classifyTableClarificationValue(req, NO_MATCHING_TABLE_OPTION, catalog)).toEqual({
      kind: "abort_rephrase",
    });
    expect(classifyTableClarificationValue(req, "Không có bảng phù hợp", catalog)).toEqual({
      kind: "abort_rephrase",
    });
    expect(classifyTableClarificationValue(req, "sellers", catalog)).toEqual({
      kind: "table",
      table: "sellers",
    });
    expect(classifyTableClarificationValue(req, "ORDERS", catalog)).toEqual({
      kind: "table",
      table: "orders",
    });
    expect(classifyTableClarificationValue(req, "nonexistent", catalog)).toEqual({
      kind: "invalid",
    });
  });
});

describe("interrupt plus resume on MemorySaver", () => {
  it("pauses at the interrupt and resumes on the same thread without re-run", async () => {
    const counts = { a: 0 };
    const resume = buildGraph(counts);
    const threadId = makeThreadId("u1", "s1");

    const paused = await resume.invoke({}, { configurable: { thread_id: threadId } });
    expect(interruptedOf(paused)).toHaveLength(1);
    expect(counts.a).toBe(1);
    const state = await resume.getState({ configurable: { thread_id: threadId } });
    expect(state.next).toContain("b");

    const done = (await resume.invoke(resumeDecision("approve"), {
      configurable: { thread_id: threadId },
    })) as { hits: number; decision: string | null };
    expect(done.decision).toBe("approve");
    expect(done.hits).toBe(1);
    // Completed node a did not re-run on resume.
    expect(counts.a).toBe(1);
  });

  it("starts clean on a fresh thread_id (no inherited pause)", async () => {
    const counts = { a: 0 };
    const graph = buildGraph(counts);
    const first = makeThreadId("u1", "s1");
    await graph.invoke({}, { configurable: { thread_id: first } });
    expect(counts.a).toBe(1);

    const second = makeThreadId("u1", "s2");
    const paused = await graph.invoke({}, { configurable: { thread_id: second } });
    // Fresh thread runs node a again and pauses at its own interrupt —
    // it does not inherit the first thread's resumed decision.
    expect(counts.a).toBe(2);
    expect(interruptedOf(paused)).toHaveLength(1);
    const state = await graph.getState({ configurable: { thread_id: second } });
    expect(state.next).toContain("b");
    const values = state.values as { decision: string | null };
    expect(values.decision).toBeNull();
  });

  it("auto-approves pauseForApproval when approvalMode is yolo and interrupts when default", async () => {
    expect(getApprovalMode(undefined)).toBe("default");
    expect(getApprovalMode({ configurable: { approvalMode: "yolo" } })).toBe("yolo");
    expect(getApprovalMode({ configurable: { approvalMode: "other" } })).toBe("default");

    const yoloResult = pauseForApproval(
      { action: "review_sql", sql: "SELECT 1" },
      { approvalMode: "yolo" },
    );
    expect(yoloResult).toEqual({
      action: "approve",
      autoApproved: true,
      mode: "yolo",
    });

    const graph = new StateGraph(ResumeState)
      .addNode("a", async (_state, config) => {
        const verdict = pauseForApproval(
          { action: "review_sql", sql: "SELECT 1" },
          { approvalMode: getApprovalMode(config) },
        );
        return {
          decision:
            typeof verdict === "object" && verdict !== null
              ? String((verdict as { action?: unknown }).action)
              : String(verdict),
        };
      })
      .addEdge(START, "a")
      .addEdge("a", END)
      .compile({ checkpointer: new MemorySaver() });

    const yoloOut = (await graph.invoke(
      {},
      { configurable: { thread_id: "chat:u1:yolo-1", approvalMode: "yolo" } },
    )) as { decision: string | null };
    expect(interruptedOf(yoloOut)).toBeUndefined();
    expect(yoloOut.decision).toBe("approve");

    const defaultOut = await graph.invoke(
      {},
      { configurable: { thread_id: "chat:u1:default-1", approvalMode: "default" } },
    );
    expect(interruptedOf(defaultOut)).toHaveLength(1);
  });
});
