// Resume routing plus trace-rehydrate legs (API-02, 01-14). DB-free per
// D-21: MemorySaver checkpointer shared across app instances to simulate a
// host restart against the same durable store; the interrupt leg uses an
// injected UC handler (interrupt from @langchain/langgraph directly) so no
// agent internals beyond the registry contract are touched.

import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { Command, MemorySaver, interrupt } from "@langchain/langgraph";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  buildApp,
  buildResumeInvokeOptions,
  startApiCheckpointLifecycle,
} from "../src/index.js";
import {
  createThreadLockAcquirer,
  expirePendingCheckpoints,
  pruneCompletedCheckpoints,
  startCheckpointLifecycleScheduler,
  type AdvisoryLockClientLike,
  type AdvisoryLockPoolLike,
} from "../src/ports.js";
import {
  buildRootGraph,
  createAnswerSynthesizer,
  createPlan,
  createRcaRuntime,
  createRetrieveSemantic,
  parseRcaIntent,
  pauseForApproval,
  type UcEntryHandler,
} from "@shared/agent";
import { ValidatedQueryExecutor, type ChatModelLike, type McpToolCaller } from "@shared/agent/queryExecutor";
import type { AnalysisPlan, PlanStep } from "@shared/contracts";
import type { LangSmithRunConfig } from "@shared/agent/telemetry";

interface SseBlock {
  event: string;
  data: Record<string, unknown>;
}

function parseSse(text: string): SseBlock[] {
  const blocks: SseBlock[] = [];
  for (const chunk of text.split("\n\n")) {
    const event = /event: ([^\n]+)/.exec(chunk)?.[1];
    const data = /data: ([\s\S]+)/.exec(chunk)?.[1];
    if (event && data) {
      blocks.push({ event, data: JSON.parse(data) as Record<string, unknown> });
    }
  }
  return blocks;
}

function readTraceEvents(dir: string, runId: string): Record<string, unknown>[] {
  const content = readFileSync(path.join(dir, `${runId}.jsonl`), "utf8");
  return content
    .trim()
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function eventsOf(events: Record<string, unknown>[], type: string): Record<string, unknown>[] {
  return events.filter((event) => event["type"] === type);
}

const stubEnv = {
  MCP_TOKEN_APP: "stub-app",
} as unknown as NodeJS.ProcessEnv;

/** UC handler that pauses for approval, then answers from the resume value. */
const pausingHandler: UcEntryHandler = async (state) => {
  const clarification = state.question === "please clarify";
  const verdict = interrupt(
    clarification
      ? {
          action: "clarify_then_query",
          pendingClarification: {
            field: "timeRange",
            question: "Select a time range",
            options: ["2026-01-01/2026-04-01", "2026-04-01/2026-07-01"],
            attempts: 0,
            table: "orders",
          },
        }
      : { action: "review_sql", sql: "SELECT 1" },
  ) as string;
  return {
    answerText: `decided:${String(verdict)}`,
    status: "ok",
    toolsCalled: [...state.toolsCalled, "review_tool"],
  };
};

describe("buildApp resume", () => {
  let apiBase = "";
  let tracesDir = "";
  let apiServer: { close: (cb?: () => void) => void } | null = null;
  let checkpointer: MemorySaver;
  const rcaSteps: PlanStep[] = [];

  beforeAll(async () => {
    tracesDir = mkdtempSync(path.join(tmpdir(), "fullhost-resume-"));
    checkpointer = new MemorySaver();
    const app = buildApp({
      checkpointer,
      mcpUrl: "http://127.0.0.1:1/mcp",
      tracesDir,
      env: stubEnv,
      allowInMemoryLockForTests: true,
      router: async (state) => ({
        route: state.question.includes("Vì sao") ? "root-cause-analysis" : "text-to-sql",
      }),
      routes: {
        "text-to-sql": pausingHandler,
        "root-cause-analysis": createRcaRuntime({
          intentModel: {
            withStructuredOutput: () => ({
              invoke: async () => parseRcaIntent("Vì sao doanh thu thuần tháng 9/2026 giảm so với tháng 8/2026?"),
            }),
          },
          fetchBaseline: async (_metric, _type, period) => period.start.startsWith("2026-08") ? 200 : 100,
          fetchStepMetrics: async (step) => {
            rcaSteps.push(step);
            return { baselineVal: 200, currentVal: 100 };
          },
          candidateCategories: [],
        }).entry,
      },
    });
    await new Promise<void>((resolve) => {
      apiServer = app.listen(0, "127.0.0.1", () => resolve());
    });
    const apiAddress = (apiServer as unknown as { address: () => AddressInfo }).address();
    apiBase = `http://127.0.0.1:${apiAddress.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      if (apiServer) apiServer.close(() => resolve());
      else resolve();
    });
  });

  async function post(pathname: string, body: unknown): Promise<{ status: number; text: string; json?: unknown }> {
    const res = await fetch(`${apiBase}${pathname}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: res.status, text, json };
  }

  it("returns 404 for unknown runIds", async () => {
    const out = await post("/api/runs/does-not-exist/resume", {
      value: "approve",
      checkpointId: "ckpt-1",
    });
    expect(out.status).toBe(404);
  });

  it("rejects invalid RCA edits before execution and accepts a corrected edit on the same checkpoint", async () => {
    const asked = await post("/api/ask", { question: "Vì sao doanh thu thuần tháng 9/2026 giảm so với tháng 8/2026?" });
    const waiting = parseSse(asked.text).find((block) => block.event === "interrupt_waiting")!;
    const { runId, checkpointId } = waiting.data;
    const { currentPlan } = waiting.data["data"] as { currentPlan: AnalysisPlan };
    const sample = currentPlan.steps[0]!;
    const forbidden: Array<Partial<PlanStep>> = [
      { dimensionOrFactor: "payment_type", dimensionValue: "COD" },
      { dimensionOrFactor: "channel", dimensionValue: null },
      { dimensionOrFactor: "channel", dimensionValue: "   " },
      { axis: "formula", dimensionOrFactor: "payment_value", dimensionValue: null },
      { dimensionOrFactor: "product", dimensionValue: null, stepId: "step_discover_products" },
    ];
    for (const edit of forbidden) {
      const result = await post(`/api/runs/${runId}/resume`, {
        checkpointId, value: { action: "modify", steps: [{ ...sample, ...edit }] },
      });
      expect(result.status).toBe(400);
      expect(result.json).toMatchObject({ code: "INVALID_PARAMS" });
    }
    expect(rcaSteps).toHaveLength(0);
    const resumed = await post(`/api/runs/${runId}/resume`, {
      checkpointId, value: { action: "modify", steps: [
        { ...sample, dimensionOrFactor: "channel", dimensionValue: "Shopee" },
      ] },
    });
    expect(resumed.status).toBe(200);
    expect(rcaSteps).toHaveLength(1);
    expect(rcaSteps[0]).toMatchObject({ dimensionOrFactor: "channel", dimensionValue: "Shopee", dimensionPath: ["Shopee"] });
    const completed = parseSse(resumed.text).find((block) => block.event === "completed");
    expect(completed?.data["data"]).toMatchObject({
      status: "ok", rootCauseAnswer: { relativeChangePct: -50 }, analysisPlan: { relativeChangePct: -50 },
    });
  });

  it("rejects a non-object resume body with 400", async () => {
    const res = await fetch(`${apiBase}/api/runs/x/resume`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "42",
    });
    expect(res.status).toBe(400);
  });

  it("rejects a resume body missing value, carrying null, or missing checkpointId with 400", async () => {
    const resEmpty = await fetch(`${apiBase}/api/runs/x/resume`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ checkpointId: "ckpt-1" }),
    });
    expect(resEmpty.status).toBe(400);

    const resNull = await fetch(`${apiBase}/api/runs/x/resume`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ value: null, checkpointId: "ckpt-1" }),
    });
    expect(resNull.status).toBe(400);

    const resMissingCheckpoint = await fetch(`${apiBase}/api/runs/x/resume`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ value: "approve" }),
    });
    expect(resMissingCheckpoint.status).toBe(400);
  });

  it("pauses on interrupt then resumes on the same thread without re-running", async () => {
    const asked = await post("/api/ask", { question: "please review" });
    expect(asked.status).toBe(200);
    const askBlocks = parseSse(asked.text);
    expect(askBlocks.map((b) => b.event)).toEqual(["intent_parsed", "interrupt_waiting"]);
    const runId = askBlocks[0].data["runId"] as string;
    const threadId = askBlocks[0].data["threadId"] as string;
    const checkpointId = askBlocks[1].data["checkpointId"] as string;
    expect(typeof checkpointId).toBe("string");
    expect(checkpointId.length).toBeGreaterThan(0);
    expect(threadId.startsWith("chat:analytics_app:")).toBe(true);

    // Stale checkpointId must fail 409 JSON before opening SSE stream
    const staleRes = await post(`/api/runs/${runId}/resume`, {
      value: "approve",
      checkpointId: "stale-checkpoint-id",
    });
    expect(staleRes.status).toBe(409);

    // Another user cannot approve or resume someone else's run
    const otherUserBodyRes = await post(`/api/runs/${runId}/resume`, {
      value: "approve",
      userId: "other_user",
      checkpointId,
    });
    expect(otherUserBodyRes.status).toBe(403);
    const otherUserHeaderRes = await fetch(`${apiBase}/api/runs/${runId}/resume`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-user-id": "other_user" },
      body: JSON.stringify({ value: "approve", checkpointId }),
    });
    expect(otherUserHeaderRes.status).toBe(403);

    const resumed = await post(`/api/runs/${runId}/resume`, {
      value: "approve",
      checkpointId,
    });
    expect(resumed.status).toBe(200);
    const resumeBlocks = parseSse(resumed.text);
    expect(
      resumeBlocks.filter((b) => b.event !== "answer_delta").map((b) => b.event),
    ).toEqual([
      "intent_parsed",
      "viz",
      "completed",
    ]);
    expect(
      resumeBlocks
        .filter((b) => b.event === "answer_delta")
        .map((b) => (b.data["data"] as { delta: string }).delta)
        .join(""),
    ).toBe("decided:approve");
    expect(new Set(resumeBlocks.map((b) => b.data["threadId"]))).toEqual(new Set([threadId]));
    const completed = resumeBlocks[resumeBlocks.length - 1].data["data"] as {
      status: string;
      answerText: string;
      toolsCalled: string[];
    };
    expect(completed.status).toBe("ok");
    expect(completed.answerText).toBe("decided:approve");
    expect(completed.toolsCalled).toEqual(["review_tool"]);

    // Resuming an already completed thread with no active interrupt returns 409
    const doubleResumed = await post(`/api/runs/${runId}/resume`, {
      value: "approve",
      checkpointId,
    });
    expect(doubleResumed.status).toBe(409);
  });

  it("rejects invalid approvalMode on /ask with 400", async () => {
    const bad = await post("/api/ask", {
      question: "please review",
      approvalMode: "auto_all",
    });
    expect(bad.status).toBe(400);
  });

  it("auto-approves operation interrupts in yolo mode while still pausing for clarifications", async () => {
    const yoloAsk = await post("/api/ask", {
      question: "please review",
      approvalMode: "yolo",
    });
    expect(yoloAsk.status).toBe(200);
    const yoloBlocks = parseSse(yoloAsk.text);
    expect(yoloBlocks.some((b) => b.event === "interrupt_waiting")).toBe(false);
    const completed = yoloBlocks.find((b) => b.event === "completed");
    expect((completed?.data["data"] as { answerText?: string })?.answerText).toBe("decided:approve");

    const yoloRunId = yoloBlocks[0].data["runId"] as string;
    const events = readTraceEvents(tracesDir, yoloRunId);
    const decided = eventsOf(events, "approval_decided");
    expect(decided).toHaveLength(1);
    expect(decided[0]["payload"]).toMatchObject({
      decision: "approve",
      mode: "yolo",
      autoApproved: true,
      reviewer: "analytics_app",
    });

    const clarifyAsk = await post("/api/ask", {
      question: "please clarify",
      approvalMode: "yolo",
    });
    expect(clarifyAsk.status).toBe(200);
    const clarifyBlocks = parseSse(clarifyAsk.text);
    expect(clarifyBlocks.map((b) => b.event)).toEqual(["intent_parsed", "interrupt_waiting"]);
  });

  it("labels a direct UC clarification interrupt in its SSE and trace metadata", async () => {
    const asked = await post("/api/ask", { question: "please clarify" });
    expect(asked.status).toBe(200);
    const blocks = parseSse(asked.text);
    expect(blocks.map((b) => b.event)).toEqual(["intent_parsed", "interrupt_waiting"]);
    const block = blocks.find((b) => b.event === "interrupt_waiting");
    expect(block?.data["data"]).toMatchObject({
      pendingClarification: {
        field: "timeRange",
        options: ["2026-01-01/2026-04-01", "2026-04-01/2026-07-01"],
      },
    });
    const runId = block?.data["runId"] as string;
    const requested = eventsOf(readTraceEvents(tracesDir, runId), "approval_requested")[0];
    expect((requested?.["payload"] as { kind?: unknown }).kind).toBe("clarification");
  });

  it("rehydrates the thread from the trace file after a host restart", async () => {
    const asked = await post("/api/ask", { question: "please review" });
    expect(asked.status).toBe(200);
    const askBlocks = parseSse(asked.text);
    const runId = askBlocks[0].data["runId"] as string;
    const threadId = askBlocks[0].data["threadId"] as string;
    const checkpointId = askBlocks[1].data["checkpointId"] as string;

    // Seed the trace header line the rehydrator consumes: the first event a
    // real run writes before pausing (runId, threadId, userId).
    mkdirSync(tracesDir, { recursive: true });
    writeFileSync(
      `${tracesDir}/${runId}.jsonl`,
      `${JSON.stringify({ runId, threadId, userId: "analytics_app", node: "understand", type: "node_done", durationMs: 1, spanId: "seed-span" })}\n`,
      "utf8",
    );

    // Simulate a restart: a fresh app with an empty in-memory registry over
    // the same checkpointer and the same trace directory.
    const restarted = buildApp({
      checkpointer,
      mcpUrl: "http://127.0.0.1:1/mcp",
      tracesDir,
      env: stubEnv,
      allowInMemoryLockForTests: true,
      routes: { "text-to-sql": pausingHandler },
    });
    let restartedServer: { close: (cb?: () => void) => void } | null = null;
    await new Promise<void>((resolve) => {
      restartedServer = restarted.listen(0, "127.0.0.1", () => resolve());
    });
    try {
      const address = (restartedServer as unknown as { address: () => AddressInfo }).address();
      const base = `http://127.0.0.1:${address.port}`;
      const res = await fetch(`${base}/api/runs/${runId}/resume`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: "approve", checkpointId }),
      });
      expect(res.status).toBe(200);
      const blocks = parseSse(await res.text());
      expect(blocks[blocks.length - 1].event).toBe("completed");
      expect(new Set(blocks.map((b) => b.data["threadId"]))).toEqual(new Set([threadId]));
      const completed = blocks[blocks.length - 1].data["data"] as { answerText: string };
      expect(completed.answerText).toBe("decided:approve");
    } finally {
      await new Promise<void>((resolve) => {
        if (restartedServer) restartedServer.close(() => resolve());
        else resolve();
      });
    }
  });

  it("falls through to 404 on malformed trace lines", async () => {
    mkdirSync(tracesDir, { recursive: true });
    writeFileSync(`${tracesDir}/bad-run.jsonl`, "not json at all\n", "utf8");
    const out = await post("/api/runs/bad-run/resume", {
      value: "approve",
      checkpointId: "ckpt-1",
    });
    expect(out.status).toBe(404);
  });

  it("forwards plan payload in interrupt_waiting SSE event for UC-05 plan review", async () => {
    const planReviewHandler: UcEntryHandler = async (state) => {
      const mockPlan = createPlan(state.question, parseRcaIntent(state.question), {
        isValidBaseline: true, baselineVal: 200, currentVal: 100, absDelta: -100,
        pctDelta: -50, queriesExecuted: 2,
      });
      const verdict = interrupt({
        action: "review_analysis_plan",
        plan: mockPlan,
        currentPlan: mockPlan,
      });
      return {
        answerText: `plan_reviewed:${JSON.stringify(verdict)}`,
        status: "ok",
      };
    };

    const localTraces = mkdtempSync(path.join(tmpdir(), "fullhost-plan-"));
    const localApp = buildApp({
      checkpointer: new MemorySaver(),
      mcpUrl: "http://127.0.0.1:9",
      tracesDir: localTraces,
      env: stubEnv,
      allowInMemoryLockForTests: true,
      router: async () => ({ route: "root-cause-analysis" }),
      routes: {
        "root-cause-analysis": planReviewHandler,
      },
    });

    const server = localApp.listen(0);
    const port = (server.address() as AddressInfo).port;
    try {
      const asked = await fetch(`http://127.0.0.1:${port}/api/ask`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          question: "Vì sao doanh thu tháng 9 giảm?",
        }),
      });
      const text = await asked.text();
      const blocks = parseSse(text);
      expect(blocks.map((b) => b.event)).toEqual(["intent_parsed", "interrupt_waiting"]);

      const interruptBlock = blocks.find((b) => b.event === "interrupt_waiting");
      expect(interruptBlock).toBeDefined();

      const eventData = interruptBlock!.data["data"] as Record<string, unknown>;
      expect(eventData.action).toBe("review_analysis_plan");
      expect(eventData.plan).toBeDefined();
      expect(eventData.currentPlan).toBeDefined();

      const runId = interruptBlock!.data["runId"] as string;
      const checkpointId = interruptBlock!.data["checkpointId"] as string;

      // Resuming with {} or { value: null } must be rejected with 400 and cannot execute plan
      const resEmpty = await fetch(`http://127.0.0.1:${port}/api/runs/${runId}/resume`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ checkpointId }),
      });
      expect(resEmpty.status).toBe(400);

      const resNull = await fetch(`http://127.0.0.1:${port}/api/runs/${runId}/resume`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: null, checkpointId }),
      });
      expect(resNull.status).toBe(400);

      const resumed = await fetch(`http://127.0.0.1:${port}/api/runs/${runId}/resume`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: { action: "APPROVE" }, checkpointId }),
      });
      const resText = await resumed.text();
      const resBlocks = parseSse(resText);
      expect(resBlocks.map((b) => b.event)).toContain("completed");
    } finally {
      server.close();
      rmSync(localTraces, { recursive: true, force: true });
    }
  });

  it("emits one approval_requested plus one approval_decided with metadata only", async () => {
    const asked = await post("/api/ask", { question: "please review" });
    expect(asked.status).toBe(200);
    const askBlocks = parseSse(asked.text);
    expect(askBlocks.map((b) => b.event)).toEqual(["intent_parsed", "interrupt_waiting"]);
    const runId = askBlocks[0].data["runId"] as string;
    const checkpointId = askBlocks[1].data["checkpointId"] as string;

    // Interrupt leaves exactly one request and no terminal spans: the run
    // is waiting, not finished.
    let events = readTraceEvents(tracesDir, runId);
    expect(eventsOf(events, "approval_requested")).toHaveLength(1);
    expect(eventsOf(events, "approval_decided")).toHaveLength(0);
    expect(eventsOf(events, "run_done")).toHaveLength(0);
    const requested = eventsOf(events, "approval_requested")[0];
    expect((requested["payload"] as { kind?: unknown }).kind).toBe("approval");

    // A non-allowlisted resume value is metadata-only: decision degrades to
    // "provided" with length, and the raw value reaches no span — nor any
    // hash of it (unsalted sha256 of a short value is brute-forceable).
    const secret = "s3cr3t-resume-canary-9zqx";
    const resumed = await post(`/api/runs/${runId}/resume`, {
      value: secret,
      checkpointId,
    });
    expect(resumed.status).toBe(200);
    const resumeBlocks = parseSse(resumed.text);
    expect(resumeBlocks[resumeBlocks.length - 1].event).toBe("completed");

    events = readTraceEvents(tracesDir, runId);
    expect(eventsOf(events, "approval_requested")).toHaveLength(1);
    const decided = eventsOf(events, "approval_decided");
    expect(decided).toHaveLength(1);
    const payload = decided[0]["payload"] as Record<string, unknown>;
    expect(payload["kind"]).toBe("approval");
    expect(payload["decision"]).toBe("provided");
    expect(payload["reviewer"]).toBe("analytics_app");
    expect(typeof payload["waitedMs"]).toBe("number");
    expect(payload["waitedMs"] as number).toBeGreaterThanOrEqual(0);
    expect(payload["valueLength"]).toBe(secret.length);
    expect(payload).not.toHaveProperty("valueHash");
    const raw = readFileSync(`${tracesDir}/${runId}.jsonl`, "utf8");
    expect(raw).not.toContain(secret);
    // The resumed run finishes exactly once.
    expect(eventsOf(events, "run_done")).toHaveLength(1);
  });

  it("records allowlisted resume verdicts verbatim", async () => {
    const asked = await post("/api/ask", { question: "please review" });
    expect(asked.status).toBe(200);
    const askBlocks = parseSse(asked.text);
    const runId = askBlocks[0].data["runId"] as string;
    const checkpointId = askBlocks[1].data["checkpointId"] as string;
    const resumed = await post(`/api/runs/${runId}/resume`, {
      value: "approve",
      checkpointId,
    });
    expect(resumed.status).toBe(200);
    const events = readTraceEvents(tracesDir, runId);
    const decided = eventsOf(events, "approval_decided");
    expect(decided).toHaveLength(1);
    expect((decided[0]["payload"] as { decision?: unknown }).decision).toBe(
      "approve",
    );
  });
});

describe("buildResumeInvokeOptions", () => {
  const stored = {
    threadId: "chat:analytics_app:t1",
    userId: "analytics_app",
    approvalMode: "default" as const,
    token: "stub-token",
    mcpUrl: "http://127.0.0.1:1/mcp",
    tracesDir: "traces",
  };

  // Offline stand-in for buildLangSmithRunConfig output: the helper only
  // forwards callbacks/tags/metadata, so no client or network is needed.
  function fakeLangSmith(runId: string): LangSmithRunConfig {
    return {
      runId,
      callbacks: [],
      tags: ["se373", "route:text-to-sql"],
      metadata: {
        runId,
        threadId: stored.threadId,
        userId: stored.userId,
        route: "text-to-sql",
        maskedColumns: [],
      },
    };
  }

  it("mints a fresh root runId per resume while metadata keeps the API runId", () => {
    const first = buildResumeInvokeOptions({
      langsmith: fakeLangSmith("api-run-1"),
      run: stored,
      runId: "api-run-1",
    });
    const second = buildResumeInvokeOptions({
      langsmith: fakeLangSmith("api-run-1"),
      run: stored,
      runId: "api-run-1",
    });
    // Fresh LangSmith root on every resume, distinct from the ask's root —
    // the ask already owns a root run under the API runId.
    expect(first.runId).not.toBe("api-run-1");
    expect(second.runId).not.toBe("api-run-1");
    expect(first.runId).not.toBe(second.runId);
    // Correlation preserved: JSONL runId and LangSmith metadata agree.
    expect(first.metadata?.["runId"]).toBe("api-run-1");
    expect(first.metadata?.["threadId"]).toBe(stored.threadId);
    expect(first.configurable["runId"]).toBe("api-run-1");
    expect(first.configurable["thread_id"]).toBe(stored.threadId);
    expect(first.callbacks).toEqual([]);
    expect(first.tags).toEqual(["se373", "route:text-to-sql"]);
  });

  it("stays untraced when LangSmith is off", () => {
    const opts = buildResumeInvokeOptions({
      langsmith: undefined,
      run: stored,
      runId: "api-run-1",
    });
    expect(typeof opts.runId).toBe("string");
    expect(opts.runId).not.toBe("api-run-1");
    expect(opts.callbacks).toBeUndefined();
    expect(opts.metadata).toBeUndefined();
    expect(opts.configurable["runId"]).toBe("api-run-1");
  });

  it("keeps the JSONL runId stable across ask and resume", async () => {
    const localDir = mkdtempSync(path.join(tmpdir(), "fullhost-resume-meta-"));
    const localEnv = {
      MCP_TOKEN_APP: "stub-app",
    } as unknown as NodeJS.ProcessEnv;
    const seenConfigurable: Record<string, unknown>[] = [];
    const capturing: UcEntryHandler = async (state, rt) => {
      seenConfigurable.push({
        ...(rt.config.configurable as Record<string, unknown>),
      });
      const verdict = interrupt({ action: "review_sql", sql: "SELECT 1" }) as string;
      return {
        answerText: `decided:${String(verdict)}`,
        status: "ok",
        toolsCalled: [...state.toolsCalled, "review_tool"],
      };
    };
    const capturingApp = buildApp({
      checkpointer: new MemorySaver(),
      mcpUrl: "http://127.0.0.1:1/mcp",
      tracesDir: localDir,
      env: localEnv,
      allowInMemoryLockForTests: true,
      routes: { "text-to-sql": capturing },
    });
    let capturingServer: { close: (cb?: () => void) => void } | null = null;
    await new Promise<void>((resolve) => {
      capturingServer = capturingApp.listen(0, "127.0.0.1", () => resolve());
    });
    try {
      const address = (
        capturingServer as unknown as { address: () => AddressInfo }
      ).address();
      const base = `http://127.0.0.1:${address.port}`;
      const askRes = await fetch(`${base}/api/ask`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "please review" }),
      });
      expect(askRes.status).toBe(200);
      const askBlocks = parseSse(await askRes.text());
      expect(askBlocks.map((b) => b.event)).toEqual(["intent_parsed", "interrupt_waiting"]);
      const runId = askBlocks[0].data["runId"] as string;
      const checkpointId = askBlocks[1].data["checkpointId"] as string;
      const resumeRes = await fetch(`${base}/api/runs/${runId}/resume`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: "approve", checkpointId }),
      });
      expect(resumeRes.status).toBe(200);
      expect(parseSse(await resumeRes.text()).at(-1)?.event).toBe("completed");
      // The handler ran once per invoke on the same thread: both invokes
      // carry the JSONL runId, so traces and metadata keep correlating.
      expect(seenConfigurable).toHaveLength(2);
      expect(seenConfigurable[0]["runId"]).toBe(runId);
      expect(seenConfigurable[1]["runId"]).toBe(runId);
      expect(seenConfigurable[0]["thread_id"]).toBe(
        seenConfigurable[1]["thread_id"],
      );
    } finally {
      await new Promise<void>((resolve) => {
        if (capturingServer) capturingServer.close(() => resolve());
        else resolve();
      });
    }
  });
});

describe("API Host Concurrency & Checkpoint Lifecycle (Issue #135)", () => {
  it("TC-135-01 & TC-135-02: acquires 64-bit native advisory lock (hashtextextended) and discards client on error", async () => {
    const releaseCalls: Array<boolean | Error | undefined> = [];
    const queries: Array<{ text: string; params: unknown[] }> = [];
    const fakeClient: AdvisoryLockClientLike = {
      query: async (text, params) => {
        queries.push({ text, params });
        if (text.includes("pg_advisory_unlock")) {
          throw new Error("simulated network drop on unlock");
        }
        return { rows: [{ acquired: true }] };
      },
      release: (destroy) => {
        releaseCalls.push(destroy);
      },
    };
    const fakePool: AdvisoryLockPoolLike = {
      connect: async () => fakeClient,
      query: async () => ({ rows: [] }),
      end: async () => {},
    };

    const acquire = createThreadLockAcquirer(fakePool);
    const lock = await acquire("chat:sales_south:t-lock");
    expect(lock.acquired).toBe(true);
    expect(queries[0]?.text).toContain("pg_try_advisory_lock(hashtextextended($1, 0))");
    expect(queries[0]?.params).toEqual(["thread:chat:sales_south:t-lock"]);

    await lock.release();
    expect(queries[1]?.text).toContain("pg_advisory_unlock(hashtextextended($1, 0))");
    expect(releaseCalls).toEqual([true]);
  });

  it("TC-135-01: returns 409 Conflict for concurrent /api/ask and /api/runs/:runId/resume on same threadId", async () => {
    let releaseFirstAsk!: () => void;
    const blockFirstAsk = new Promise<void>((resolve) => {
      releaseFirstAsk = resolve;
    });

    const slowHandler: UcEntryHandler = async () => {
      await blockFirstAsk;
      return { answerText: "done", status: "ok" };
    };

    const localTraces = mkdtempSync(path.join(tmpdir(), "fullhost-lock-"));
    const localApp = buildApp({
      checkpointer: new MemorySaver(),
      mcpUrl: "http://127.0.0.1:1/mcp",
      tracesDir: localTraces,
      env: stubEnv,
      allowInMemoryLockForTests: true,
      routes: { "text-to-sql": slowHandler },
    });
    const server = localApp.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.on("listening", resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const threadId = "chat:analytics_app:locked-thread";
      const firstReq = fetch(`http://127.0.0.1:${port}/api/ask`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "first", threadId }),
      });

      // Wait briefly for first request to acquire lock
      await new Promise((r) => setTimeout(r, 30));

      const secondRes = await fetch(`http://127.0.0.1:${port}/api/ask`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "second", threadId }),
      });
      expect(secondRes.status).toBe(409);

      releaseFirstAsk();
      const firstRes = await firstReq;
      expect(firstRes.status).toBe(200);
    } finally {
      server.close();
      rmSync(localTraces, { recursive: true, force: true });
    }
  });

  it("TC-135-04: expires pending interrupts >7d with timeout Command and prunes completed >30d under lock", async () => {
    const lockedSet = new Set<string>(["thread-busy"]);
    const acquireThreadLock = async (tid: string) => {
      if (lockedSet.has(tid)) return { acquired: false, release: async () => {} };
      lockedSet.add(tid);
      return { acquired: true, release: async () => { lockedSet.delete(tid); } };
    };

    const invoked: Array<{ input: unknown; threadId: string }> = [];
    const txQueries: Array<{ sql: string; threadId?: string }> = [];
    let clientReleased = 0;
    const pool = {
      connect: async () => ({
        query: async (sql: string, params: unknown[] = []) => {
          txQueries.push({
            sql,
            ...(params[0] !== undefined ? { threadId: String(params[0]) } : {}),
          });
          return { rows: [] };
        },
        release: () => {
          clientReleased += 1;
        },
      }),
      query: async (sql: string) => {
        if (sql.includes("NOT EXISTS")) {
          return { rows: [{ thread_id: "thread-old-done" }, { thread_id: "thread-busy" }] };
        }
        if (sql.includes("JOIN langgraph.checkpoint_writes")) {
          return { rows: [{ thread_id: "thread-expired" }, { thread_id: "thread-busy" }] };
        }
        return { rows: [] };
      },
    };
    const graph = {
      getState: async (cfg: { configurable: { thread_id: string } }) => {
        if (cfg.configurable.thread_id === "thread-expired") {
          return { next: ["entry"], tasks: [{ interrupts: [{ value: {} }] }] };
        }
        return { next: [], tasks: [] };
      },
      invoke: async (input: unknown, cfg: { configurable: { thread_id: string } }) => {
        invoked.push({ input, threadId: cfg.configurable.thread_id });
        return {};
      },
    };

    const expiredRes = await expirePendingCheckpoints({
      pool,
      graph,
      acquireThreadLock,
      maxAgeDays: 7,
    });
    expect(expiredRes.expired).toEqual(["thread-expired"]);
    expect(expiredRes.skippedLocked).toEqual(["thread-busy"]);
    expect(invoked).toHaveLength(1);
    expect(invoked[0]?.input).toBeInstanceOf(Command);
    expect((invoked[0]?.input as Command).resume).toEqual({
      action: "timeout",
      reason: "HITL_APPROVAL_TIMEOUT",
    });

    const prunedRes = await pruneCompletedCheckpoints({
      pool,
      graph,
      acquireThreadLock,
      retentionDays: 30,
    });
    expect(prunedRes.pruned).toEqual(["thread-old-done"]);
    expect(prunedRes.skippedLocked).toEqual(["thread-busy"]);
    expect(clientReleased).toBe(1);
    expect(txQueries.map((d) => d.sql)).toEqual([
      "BEGIN",
      "DELETE FROM langgraph.checkpoint_writes WHERE thread_id = $1",
      "DELETE FROM langgraph.checkpoint_blobs WHERE thread_id = $1",
      "DELETE FROM langgraph.checkpoints WHERE thread_id = $1",
      "COMMIT",
    ]);

    const rollbackQueries: string[] = [];
    let rollbackRelease = 0;
    await expect(
      pruneCompletedCheckpoints({
        pool: {
          connect: async () => ({
            query: async (sql: string) => {
              rollbackQueries.push(sql);
              if (sql.includes("checkpoint_blobs")) throw new Error("blob delete failed");
              return { rows: [] };
            },
            release: () => {
              rollbackRelease += 1;
            },
          }),
          query: async () => ({ rows: [{ thread_id: "thread-err" }] }),
        },
        acquireThreadLock,
        retentionDays: 30,
      }),
    ).rejects.toThrow("blob delete failed");
    expect(rollbackQueries).toEqual([
      "BEGIN",
      "DELETE FROM langgraph.checkpoint_writes WHERE thread_id = $1",
      "DELETE FROM langgraph.checkpoint_blobs WHERE thread_id = $1",
      "ROLLBACK",
    ]);
    expect(rollbackRelease).toBe(1);
  });

  it("buildApp rejects omitting acquireThreadLock unless allowInMemoryLockForTests is explicitly set", () => {
    expect(() =>
      buildApp({
        checkpointer: new MemorySaver(),
        mcpUrl: "http://127.0.0.1:1/mcp",
        env: stubEnv,
      }),
    ).toThrow(/acquireThreadLock is required/);
  });

  it("wires checkpoint lifecycle scheduler from API startup helper and cleans up on stop", async () => {
    let expireQueries = 0;
    let pruneQueries = 0;
    const pool = {
      connect: async () => ({
        query: async () => ({ rows: [{ acquired: true }] }),
        release: () => {},
      }),
      query: async (sql: string) => {
        if (sql.includes("NOT EXISTS")) {
          pruneQueries += 1;
          return { rows: [] };
        }
        if (sql.includes("JOIN langgraph.checkpoint_writes")) {
          expireQueries += 1;
          return { rows: [] };
        }
        return { rows: [] };
      },
      end: async () => {},
    };
    const scheduler = startApiCheckpointLifecycle({
      ports: {
        checkpointer: new MemorySaver(),
        lockPool: pool,
        acquireThreadLock: createThreadLockAcquirer(pool),
      },
      intervalMs: 25,
    });
    await new Promise((resolve) => setTimeout(resolve, 90));
    scheduler.stop();
    const afterStopExpire = expireQueries;
    const afterStopPrune = pruneQueries;
    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(afterStopExpire).toBeGreaterThanOrEqual(2);
    expect(afterStopPrune).toBeGreaterThanOrEqual(2);
    expect(expireQueries).toBe(afterStopExpire);
    expect(pruneQueries).toBe(afterStopPrune);

    const direct = startCheckpointLifecycleScheduler({
      pool,
      graph: { getState: async () => ({ next: [], tasks: [] }), invoke: async () => ({}) },
      acquireThreadLock: createThreadLockAcquirer(pool),
      intervalMs: 60_000,
    });
    const manual = await direct.runOnce();
    expect(manual).toEqual({ expired: [], pruned: [], skippedLocked: [] });
    direct.stop();
  });

  it("rotates checkpointId across sequential interrupts inside a single node superstep and rejects stale token with 409", async () => {
    const localTraces = mkdtempSync(path.join(tmpdir(), "fullhost-double-int-"));
    const doubleInterruptApp = buildApp({
      checkpointer: new MemorySaver(),
      mcpUrl: "http://127.0.0.1:1/mcp",
      tracesDir: localTraces,
      env: stubEnv,
      allowInMemoryLockForTests: true,
      routes: {
        "text-to-sql": async () => {
          const d1 = interrupt({ action: "review_plan", step: 1 });
          const d2 = interrupt({
            action: "review_plan",
            reason: "STALE_PLAN_RECHECK",
            step: 2,
            prev: d1,
          });
          return { status: "ok", answerText: `ok:${String(d2)}` };
        },
      },
    });
    const localServer = doubleInterruptApp.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => localServer.on("listening", resolve));
    const localBase = `http://127.0.0.1:${(localServer.address() as AddressInfo).port}`;
    try {
      const r1 = await fetch(`${localBase}/api/ask`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "double interrupt" }),
      });
      const b1 = parseSse(await r1.text());
      const i1 = b1.find((b) => b.event === "interrupt_waiting");
      const runId = String(i1!.data["runId"]);
      const ckpt1 = String(i1!.data["checkpointId"]);

      const r2 = await fetch(`${localBase}/api/runs/${runId}/resume`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: "approve", checkpointId: ckpt1 }),
      });
      expect(r2.status).toBe(200);
      const b2 = parseSse(await r2.text());
      const i2 = b2.find((b) => b.event === "interrupt_waiting");
      const ckpt2 = String(i2!.data["checkpointId"]);
      expect(ckpt2).not.toBe(ckpt1);

      const stale = await fetch(`${localBase}/api/runs/${runId}/resume`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: "approve", checkpointId: ckpt1 }),
      });
      expect(stale.status).toBe(409);

      const r3 = await fetch(`${localBase}/api/runs/${runId}/resume`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: "approve", checkpointId: ckpt2 }),
      });
      expect(r3.status).toBe(200);
      const b3 = parseSse(await r3.text());
      expect(b3.at(-1)?.event).toBe("completed");
    } finally {
      await new Promise<void>((resolve) => localServer.close(() => resolve()));
      rmSync(localTraces, { recursive: true, force: true });
    }
  });

  it("expires a real UC-01 clarification interrupt via lifecycleGraph without MCP credentials", async () => {
    const checkpointer = new MemorySaver();
    const askGraph = buildRootGraph({
      checkpointer,
      emitSpan: () => "",
      textToSql: {
        listTables: async () => [{ name: "orders", schema: "public", description: "Orders" }],
        intentModel: {
          withStructuredOutput: () => ({
            invoke: async () => ({
              metric: null,
              dimensions: [],
              filters: [],
              timeRange: null,
              requestedMetrics: ["net_revenue", "gross_merchandise_value"],
              schemaEntities: ["orders"],
              queryMode: "standard_query",
            }),
          }),
        } as never,
      },
      retrieve: async () => ({
        semanticChunks: [
          {
            chunkId: "metric:net_revenue",
            docType: "metric" as const,
            table: "orders",
            tables: ["orders"],
            metricName: "net_revenue",
            content: "net_revenue metric",
            score: 1,
            aliasMatched: true,
          },
          {
            chunkId: "metric:gross_merchandise_value",
            docType: "metric" as const,
            table: "orders",
            tables: ["orders"],
            metricName: "gross_merchandise_value",
            content: "gross_merchandise_value metric",
            score: 1,
            aliasMatched: true,
          },
        ],
        semanticRetrieveStatus: "ok" as const,
      }),
      viz: async () => ({}),
      synthesize: async () => ({}),
    });

    const threadId = "chat:sales_south:clarify-timeout";
    const initial = await askGraph.invoke(
      { question: "Cho tôi xem doanh thu" },
      { configurable: { thread_id: threadId } },
    );
    expect((initial as { __interrupt__?: unknown[] }).__interrupt__).toHaveLength(1);

    const lifecycleGraph = buildRootGraph({
      checkpointer,
      emitSpan: () => "",
      retrieve: async () => ({ semanticChunks: [], semanticRetrieveStatus: "ok" as const }),
      viz: async () => ({}),
      synthesize: async () => ({}),
    });
    const pool = {
      connect: async () => ({ query: async () => ({ rows: [] }), release: () => {} }),
      query: async () => ({ rows: [{ thread_id: threadId }] }),
      end: async () => {},
    };
    const expired = await expirePendingCheckpoints({
      pool,
      graph: lifecycleGraph,
      acquireThreadLock: async () => ({ acquired: true, release: async () => {} }),
    });
    expect(expired.expired).toEqual([threadId]);

    const after = await lifecycleGraph.getState({ configurable: { thread_id: threadId } });
    expect(after.values["status"]).toBe("error");
    expect(after.values["errorCode"]).toBe("HITL_APPROVAL_TIMEOUT");
  });

  it("extends budget.deadlineMs across >120s HITL wait on /api/runs/:runId/resume so downstream viz runs cleanly", async () => {
    let currentNow = 1_700_000_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => currentNow);
    const localTracesDir = mkdtempSync(path.join(tmpdir(), "fullhost-deadline-resume-"));
    const localCheckpointer = new MemorySaver();
    let vizSeenDeadlineMs = 0;

    const approvalHandler: UcEntryHandler = async (state) => {
      const verdict = pauseForApproval({
        action: "review_sql",
        sql: "SELECT month, revenue FROM orders",
      });
      if (verdict !== "approve") {
        return { status: "restricted", answerText: "rejected" };
      }
      return {
        status: "ok",
        sql: "SELECT month, revenue FROM orders",
        columns: ["month", "revenue"],
        resultPreview: [
          { month: "2026-08", revenue: 1000 },
          { month: "2026-09", revenue: 1200 },
        ],
        rowCount: 2,
        tablesUsed: ["orders"],
        toolsCalled: [...state.toolsCalled, "run_query"],
        budget: { llmCalls: 1, tokensUsed: 100 },
      };
    };

    const app = buildApp({
      checkpointer: localCheckpointer,
      mcpUrl: "http://127.0.0.1:1/mcp",
      tracesDir: localTracesDir,
      env: stubEnv,
      allowInMemoryLockForTests: true,
      routes: { "text-to-sql": approvalHandler },
      viz: async (state) => {
        vizSeenDeadlineMs = state.budget.deadlineMs;
        if (Date.now() >= state.budget.deadlineMs) {
          return { status: "error", budgetExceeded: true, answerText: "budget_exceeded" };
        }
        return {
          vizSpec: {
            kind: "insight_report",
            report: {
              chartType: "line",
              chartSpec: {
                chart: "LineChart",
                labels: ["2026-08", "2026-09"],
                series: [{ category: "revenue", values: [1000, 1200] }],
              },
              chartReason: "Monthly trend.",
              insights: [
                {
                  claim: "Revenue reached 1,200 in 2026-09.",
                  derivation: "cell",
                  evidence: [{ column: "revenue", rowKey: "2026-09", value: 1200 }],
                },
              ],
              caveats: [],
            },
            openuiLang: "chart = LineChart(labels, [s1])",
            stripped: [],
            repairs: 0,
            deterministic: false,
          },
        };
      },
    });

    let server: { close: (cb?: () => void) => void } | null = null;
    try {
      await new Promise<void>((resolve) => {
        server = app.listen(0, "127.0.0.1", () => resolve());
      });
      const address = (server as unknown as { address: () => AddressInfo }).address();
      const base = `http://127.0.0.1:${address.port}`;

      const askRes = await fetch(`${base}/api/ask`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "doanh thu theo tháng", approvalMode: "default" }),
      });
      expect(askRes.status).toBe(200);
      const runId = askRes.headers.get("x-run-id");
      expect(runId).toBeTruthy();
      const askBlocks = parseSse(await askRes.text());
      const waiting = askBlocks.find((b) => b.event === "interrupt_waiting");
      expect(waiting).toBeDefined();
      const checkpointId = waiting?.data["checkpointId"] as string;
      expect(typeof checkpointId).toBe("string");

      // Advance clock past the original 120s runDeadlineMs while awaiting human approval.
      currentNow += 150_000;

      const resumeRes = await fetch(`${base}/api/runs/${runId}/resume`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ checkpointId, value: "approve" }),
      });
      expect(resumeRes.status).toBe(200);
      const resumeBlocks = parseSse(await resumeRes.text());
      const completed = resumeBlocks.find((b) => b.event === "completed");
      const completedData = completed?.data["data"] as Record<string, unknown> | undefined;
      expect(completedData?.["status"]).toBe("ok");
      expect(vizSeenDeadlineMs).toBeGreaterThan(currentNow);
    } finally {
      nowSpy.mockRestore();
      await new Promise<void>((resolve) => {
        if (server) server.close(() => resolve());
        else resolve();
      });
      rmSync(localTracesDir, { recursive: true, force: true });
    }
  });

  it("chains timeRange clarification ('cả năm 2026') into confirm_large_query and completes on approve over SSE", async () => {
    const localTracesDir = mkdtempSync(path.join(tmpdir(), "fullhost-chained-large-"));
    const localCheckpointer = new MemorySaver();
    const runQueryCalls: string[] = [];
    const searchFn = async () => [
      {
        chunkId: "metric:net_revenue",
        docType: "metric" as const,
        table: "order_items",
        tables: ["order_items", "orders"],
        metricName: "net_revenue",
        content: "Metric net_revenue",
        score: 0.95,
        aliasMatched: true,
      },
      {
        chunkId: "table:regions",
        docType: "table" as const,
        table: "regions",
        tables: ["regions"],
        metricName: null,
        content: "Table regions",
        score: 0.9,
        aliasMatched: true,
      },
      {
        chunkId: "table:customers",
        docType: "table" as const,
        table: "customers",
        tables: ["customers"],
        metricName: null,
        content: "Table customers",
        score: 0.85,
        aliasMatched: true,
      },
    ];
    const unboundedSql =
      "SELECT c.region_group, DATE_TRUNC('month', o.purchase_date) AS month, SUM(CASE WHEN o.status = 'delivered' THEN oi.price_vnd WHEN o.status = 'returned' THEN -oi.price_vnd ELSE 0 END) AS net_revenue_vnd FROM public.order_items oi JOIN public.orders o USING (order_id) JOIN public.customers c USING (customer_id) WHERE o.status IN ('delivered', 'returned') GROUP BY c.region_group, DATE_TRUNC('month', o.purchase_date)";
    const wideSql =
      "SELECT c.region_group, DATE_TRUNC('month', o.purchase_date) AS month, SUM(CASE WHEN o.status = 'delivered' THEN oi.price_vnd WHEN o.status = 'returned' THEN -oi.price_vnd ELSE 0 END) AS net_revenue_vnd FROM public.order_items oi JOIN public.orders o USING (order_id) JOIN public.customers c USING (customer_id) WHERE o.status IN ('delivered', 'returned') AND o.purchase_date >= '2026-01-01' AND o.purchase_date < '2027-01-01' GROUP BY c.region_group, DATE_TRUNC('month', o.purchase_date)";
    const mcp: McpToolCaller = {
      call: async (tool, args) => {
        if (tool === "describe_table") {
          const table = String(args["table"]);
          const isLarge = table === "orders" || table === "order_items";
          const columns =
            table === "orders"
              ? [
                  { name: "order_id", type: "text", nullable: false, sensitive: false, large: isLarge },
                  { name: "customer_id", type: "text", nullable: false, sensitive: false, large: isLarge },
                  { name: "status", type: "text", nullable: false, sensitive: false, large: isLarge },
                  { name: "purchase_date", type: "timestamptz", nullable: false, sensitive: false, large: isLarge },
                ]
              : table === "order_items"
                ? [
                    { name: "order_item_id", type: "bigint", nullable: false, sensitive: false, large: isLarge },
                    { name: "order_id", type: "text", nullable: false, sensitive: false, large: isLarge },
                    { name: "price_vnd", type: "integer", nullable: false, sensitive: false, large: isLarge },
                  ]
                : [
                    { name: "customer_id", type: "text", nullable: false, sensitive: false, large: false },
                    { name: "province", type: "text", nullable: true, sensitive: false, large: false },
                    { name: "region_group", type: "text", nullable: false, sensitive: false, large: false },
                  ];
          return { table, columns, primaryKey: [], foreignKeys: [] };
        }
        if (tool === "explain_query") return { estimatedCost: 300, estimatedRows: 100 };
        if (tool === "run_query") {
          runQueryCalls.push(String(args["sql"] ?? ""));
          return {
            columns: ["region_group", "month", "net_revenue_vnd"],
            rows: [{ region_group: "Bắc", month: "2026-01-01", net_revenue_vnd: 1000 }],
            rowCount: 1,
            truncated: false,
            maskedColumns: [],
            durationMs: 4,
          };
        }
        throw new Error(`unexpected MCP tool: ${tool}`);
      },
    };
    const pickPayload = (input: unknown) => {
      const text = JSON.stringify(input);
      const sql = text.includes("<user-selected-time-range>") ? wideSql : unboundedSql;
      return JSON.stringify({ sql, tablesUsed: ["order_items", "orders", "customers"] });
    };
    const sqlModel: ChatModelLike = {
      invoke: async (input) => ({ content: pickPayload(input) }),
      async *stream(input) {
        yield { content: pickPayload(input) };
      },
      withStructuredOutput: () => ({
        invoke: async (input) => JSON.parse(pickPayload(input)) as { sql: string; tablesUsed: string[] },
      }),
    };
    const realExecutor = new ValidatedQueryExecutor({ model: sqlModel, mcp });

    const app = buildApp({
      checkpointer: localCheckpointer,
      mcpUrl: "http://127.0.0.1:1/mcp",
      tracesDir: localTracesDir,
      env: stubEnv,
      allowInMemoryLockForTests: true,
      retrieve: createRetrieveSemantic({ search: searchFn }),
      synthesize: createAnswerSynthesizer(),
      viz: async () => ({ vizSpec: null }),
      textToSql: {
        listTables: async () => [
          { name: "orders", schema: "public" },
          { name: "order_items", schema: "public" },
          { name: "customers", schema: "public" },
          { name: "regions", schema: "public" },
        ],
        semanticSearch: searchFn,
        intentModel: {
          withStructuredOutput: () => ({
            invoke: async () => ({
              metric: "net_revenue",
              dimensions: ["region_group", "month"],
              filters: [],
              timeRange: null,
              requestedMetrics: ["net_revenue"],
              schemaEntities: ["order_items", "orders", "regions"],
              queryMode: "standard_query" as const,
              isFollowUp: false,
              topicChanged: false,
              ambiguousReference: false,
              clarificationCandidates: [],
              deltaOps: [],
            }),
          }),
        },
        executor: {
          run: (input) => realExecutor.run(input),
          timeRangeOptions: async () => ["2026-04-01/2026-07-01", "2026-07-01/2026-10-01"],
        },
      },
    });

    let server: { close: (cb?: () => void) => void } | null = null;
    try {
      await new Promise<void>((resolve) => {
        server = app.listen(0, "127.0.0.1", () => resolve());
      });
      const address = (server as unknown as { address: () => AddressInfo }).address();
      const base = `http://127.0.0.1:${address.port}`;

      const askRes = await fetch(`${base}/api/ask`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          question: "So sánh tổng doanh thu thuần giữa các khu vực Bắc, Trung, Nam theo tháng?",
          approvalMode: "default",
        }),
      });
      expect(askRes.status).toBe(200);
      const runId = askRes.headers.get("x-run-id")!;
      const askBlocks = parseSse(await askRes.text());
      const wait1 = askBlocks.find((b) => b.event === "interrupt_waiting");
      expect((wait1?.data["data"] as Record<string, unknown>)?.["action"]).toBe("clarify_then_query");
      const ckpt1 = wait1?.data["checkpointId"] as string;
      expect(typeof ckpt1).toBe("string");

      const resume1Res = await fetch(`${base}/api/runs/${runId}/resume`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ checkpointId: ckpt1, value: "cả năm 2026" }),
      });
      expect(resume1Res.status).toBe(200);
      const resume1Blocks = parseSse(await resume1Res.text());
      const wait2 = resume1Blocks.find((b) => b.event === "interrupt_waiting");
      expect((wait2?.data["data"] as Record<string, unknown>)?.["action"]).toBe("confirm_large_query");
      const ckpt2 = wait2?.data["checkpointId"] as string;
      expect(typeof ckpt2).toBe("string");
      expect(ckpt2).not.toBe(ckpt1);
      expect(runQueryCalls).toHaveLength(0);

      const resume2Res = await fetch(`${base}/api/runs/${runId}/resume`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ checkpointId: ckpt2, value: "approve" }),
      });
      expect(resume2Res.status).toBe(200);
      const resume2Blocks = parseSse(await resume2Res.text());
      const completed = resume2Blocks.find((b) => b.event === "completed");
      expect((completed?.data["data"] as Record<string, unknown>)?.["status"]).toBe("ok");
      expect(runQueryCalls).toHaveLength(1);
    } finally {
      await new Promise<void>((resolve) => {
        if (server) server.close(() => resolve());
        else resolve();
      });
      rmSync(localTracesDir, { recursive: true, force: true });
    }
  });
});
