import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { MemorySaver, interrupt } from "@langchain/langgraph";
import { afterEach, describe, expect, it } from "vitest";
import type { UcEntryHandler } from "@shared/agent";
import type { AnalysisPlan } from "@shared/contracts";
import { buildApp } from "../src/index.js";
import {
  hasRcaCrashProgress,
  readBaseCheckpointId,
  readCheckpointId,
} from "../src/runtime/execution.js";

const stubEnv = {
  MCP_TOKEN_APP: "stub-app",
} as unknown as NodeJS.ProcessEnv;

function parseSse(text: string): Array<{ event: string; data: Record<string, unknown> }> {
  const blocks: Array<{ event: string; data: Record<string, unknown> }> = [];
  for (const chunk of text.split("\n\n")) {
    const event = /event: ([^\n]+)/.exec(chunk)?.[1];
    const data = /data: ([\s\S]+)/.exec(chunk)?.[1];
    if (event && data) {
      blocks.push({ event, data: JSON.parse(data) as Record<string, unknown> });
    }
  }
  return blocks;
}

function makeSamplePlan(stepStatus: "todo" | "done" | "skipped" | "failed"): AnalysisPlan {
  return {
    question: "Vì sao doanh thu thuần tháng 9/2026 giảm so với tháng 8/2026?",
    metricName: "net_revenue",
    metricType: "additive",
    currentPeriod: { start: "2026-09-01", end: "2026-09-30" },
    baselinePeriod: { start: "2026-08-01", end: "2026-08-31" },
    baselineVal: 200,
    currentVal: 100,
    absDelta: -100,
    pctDelta: -50,
    isValidBaseline: true,
    steps: [
      {
        stepId: "s1",
        axis: "dimension",
        dimensionOrFactor: "channel",
        dimensionValue: "Shopee",
        dimensionPath: ["Shopee"],
        parentId: null,
        depth: 0,
        status: stepStatus,
        delta: stepStatus === "done" ? -100 : 0,
        contributionPct: stepStatus === "done" ? 100 : 0,
        sql: stepStatus === "done" ? "SELECT 1" : null,
        retryCount: 0,
      },
    ],
    totalQueriesCount: stepStatus === "todo" ? 0 : 2,
    maxQueriesLimit: 20,
    maxDepthLimit: 4,
    drilldownThreshold: 30,
    unexploredBranches: [],
    residualOtherAbs: 0,
  };
}

async function startServer(app: ReturnType<typeof buildApp>) {
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.on("listening", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("UC-05 mid-plan crash recovery API handling", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps readCheckpointId stable across rca_step_progress writes and detects crash progress", async () => {
    const checkpointer = new MemorySaver();
    const threadId = "chat:analytics_app:unit-ckpt";
    const config = {
      configurable: {
        thread_id: threadId,
        checkpoint_ns: "",
        checkpoint_id: "1f000000-0000-0000-0000-000000000001",
      },
    };
    await checkpointer.put(
      config,
      {
        v: 1,
        id: "1f000000-0000-0000-0000-000000000001",
        ts: new Date().toISOString(),
        channel_values: {},
        channel_versions: {},
        versions_seen: {},
      },
      { source: "loop", step: 1, parents: {} },
      {},
    );
    await checkpointer.putWrites(
      config,
      [["__interrupt__", [{ id: "int-1", value: { action: "review_analysis_plan" } }]]],
      "task-root",
    );

    const baseBefore = await readBaseCheckpointId(checkpointer, threadId);
    const tokenBefore = await readCheckpointId(checkpointer, threadId);
    expect(baseBefore).toBe("1f000000-0000-0000-0000-000000000001");
    expect(tokenBefore).toMatch(/^1f000000-0000-0000-0000-000000000001:[0-9a-f]{12}$/);
    expect(await hasRcaCrashProgress(checkpointer, threadId)).toBe(false);

    const todoPlan = makeSamplePlan("todo");
    await checkpointer.putWrites(
      config,
      [
        [
          "rca_step_progress",
          {
            id: "step_s1",
            value: { action: "review_analysis_plan", currentPlan: todoPlan, plan: todoPlan },
          },
        ],
      ],
      "step_s1",
    );
    expect(await readCheckpointId(checkpointer, threadId)).toBe(tokenBefore);
    expect(await hasRcaCrashProgress(checkpointer, threadId)).toBe(false);

    const donePlan = makeSamplePlan("done");
    await checkpointer.putWrites(
      config,
      [
        [
          "rca_step_progress",
          {
            id: "step_s2",
            value: { action: "review_analysis_plan", currentPlan: donePlan, plan: donePlan },
          },
        ],
      ],
      "step_s2",
    );
    expect(await readCheckpointId(checkpointer, threadId)).toBe(tokenBefore);
    expect(await readBaseCheckpointId(checkpointer, threadId)).toBe(baseBefore);
    expect(await hasRcaCrashProgress(checkpointer, threadId)).toBe(true);
  });

  it("supports mid-plan crash recovery with <base_ckpt>:<digest> and enforces 400/409 guards", async () => {
    const tracesDir = mkdtempSync(path.join(tmpdir(), "crash-recovery-digest-"));
    tempDirs.push(tracesDir);
    const checkpointer = new MemorySaver();
    const initialPlan = makeSamplePlan("todo");
    const progressedPlan = makeSamplePlan("done");
    let resumeAttempts = 0;

    const rcaHandler: UcEntryHandler = async (state) => {
      interrupt({
        action: "review_analysis_plan",
        currentPlan: initialPlan,
        plan: initialPlan,
      });
      resumeAttempts += 1;
      if (resumeAttempts === 1) {
        const tuple = await checkpointer.getTuple({
          configurable: { thread_id: state.threadId },
        });
        await checkpointer.putWrites(
          tuple!.config,
          [
            [
              "rca_step_progress",
              {
                id: "step_s1",
                value: {
                  action: "review_analysis_plan",
                  currentPlan: progressedPlan,
                  plan: progressedPlan,
                },
              },
            ],
          ],
          "step_s1",
        );
        throw new Error("simulated container crash mid-plan");
      }
      return {
        status: "ok",
        answerText: "recovered with digest",
        analysisPlan: progressedPlan,
      };
    };

    const appBeforeCrash = buildApp({
      checkpointer,
      mcpUrl: "http://127.0.0.1:1/mcp",
      tracesDir,
      env: stubEnv,
      allowInMemoryLockForTests: true,
      router: async () => ({ route: "root-cause-analysis" }),
      routes: { "root-cause-analysis": rcaHandler },
    });
    const srv1 = await startServer(appBeforeCrash);
    let runId = "";
    let threadId = "";
    let fullCheckpointId = "";
    let baseCheckpointId = "";

    try {
      const askRes = await fetch(`${srv1.baseUrl}/api/ask`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          question: "Vì sao doanh thu thuần tháng 9/2026 giảm?",
        }),
      });
      expect(askRes.status).toBe(200);
      const waiting = parseSse(await askRes.text()).find(
        (b) => b.event === "interrupt_waiting",
      )!;
      runId = String(waiting.data["runId"]);
      threadId = String(waiting.data["threadId"]);
      fullCheckpointId = String(waiting.data["checkpointId"]);
      baseCheckpointId = (await readBaseCheckpointId(checkpointer, threadId))!;
      expect(fullCheckpointId).toContain(`${baseCheckpointId}:`);

      // Bare base checkpointId must be rejected before any mid-plan progress exists.
      const bareBeforeProgress = await fetch(
        `${srv1.baseUrl}/api/runs/${runId}/resume`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ value: "approve", checkpointId: baseCheckpointId }),
        },
      );
      expect(bareBeforeProgress.status).toBe(409);

      const crashRes = await fetch(`${srv1.baseUrl}/api/runs/${runId}/resume`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: "approve", checkpointId: fullCheckpointId }),
      });
      expect(crashRes.status).toBe(200);
      const crashEvents = parseSse(await crashRes.text());
      expect(crashEvents.some((b) => b.event === "failed")).toBe(true);
    } finally {
      await srv1.close();
    }

    const appAfterRestart = buildApp({
      checkpointer,
      mcpUrl: "http://127.0.0.1:1/mcp",
      tracesDir,
      env: stubEnv,
      allowInMemoryLockForTests: true,
      router: async () => ({ route: "root-cause-analysis" }),
      routes: { "root-cause-analysis": rcaHandler },
    });
    const srv2 = await startServer(appAfterRestart);

    try {
      expect(await hasRcaCrashProgress(checkpointer, threadId)).toBe(true);
      expect(await readCheckpointId(checkpointer, threadId)).toBe(fullCheckpointId);

      // UC05-HITL-400: missing checkpointId returns 400
      const missingRes = await fetch(`${srv2.baseUrl}/api/runs/${runId}/resume`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: "approve" }),
      });
      expect(missingRes.status).toBe(400);

      // UC05-HITL-409-STALE: bogus/stale checkpointId returns 409
      const staleRes = await fetch(`${srv2.baseUrl}/api/runs/${runId}/resume`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          value: "approve",
          checkpointId: `${baseCheckpointId}:deadbeef0000`,
        }),
      });
      expect(staleRes.status).toBe(409);

      const recoveredRes = await fetch(`${srv2.baseUrl}/api/runs/${runId}/resume`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: "approve", checkpointId: fullCheckpointId }),
      });
      expect(recoveredRes.status).toBe(200);
      const completed = parseSse(await recoveredRes.text()).find(
        (b) => b.event === "completed",
      );
      expect(completed?.data["data"]).toMatchObject({
        status: "ok",
        answerText: "recovered with digest",
      });

      // UC05-HITL-409-DUP: duplicate resume after completion returns 409
      const dupRes = await fetch(`${srv2.baseUrl}/api/runs/${runId}/resume`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: "approve", checkpointId: fullCheckpointId }),
      });
      expect(dupRes.status).toBe(409);
    } finally {
      await srv2.close();
    }
  });

  it("supports mid-plan crash recovery with bare <base_ckpt> when rca_step_progress writes exist", async () => {
    const tracesDir = mkdtempSync(path.join(tmpdir(), "crash-recovery-bare-"));
    tempDirs.push(tracesDir);
    const checkpointer = new MemorySaver();
    const initialPlan = makeSamplePlan("todo");
    const progressedPlan = makeSamplePlan("done");
    let resumeAttempts = 0;

    const rcaHandler: UcEntryHandler = async (state) => {
      interrupt({
        action: "review_analysis_plan",
        currentPlan: initialPlan,
        plan: initialPlan,
      });
      resumeAttempts += 1;
      if (resumeAttempts === 1) {
        const tuple = await checkpointer.getTuple({
          configurable: { thread_id: state.threadId },
        });
        await checkpointer.putWrites(
          tuple!.config,
          [
            [
              "rca_step_progress",
              {
                id: "step_s1",
                value: {
                  action: "review_analysis_plan",
                  currentPlan: progressedPlan,
                  plan: progressedPlan,
                },
              },
            ],
          ],
          "step_s1",
        );
        throw new Error("simulated container crash mid-plan");
      }
      return {
        status: "ok",
        answerText: "recovered with bare checkpoint",
        analysisPlan: progressedPlan,
      };
    };

    const appBeforeCrash = buildApp({
      checkpointer,
      mcpUrl: "http://127.0.0.1:1/mcp",
      tracesDir,
      env: stubEnv,
      allowInMemoryLockForTests: true,
      router: async () => ({ route: "root-cause-analysis" }),
      routes: { "root-cause-analysis": rcaHandler },
    });
    const srv1 = await startServer(appBeforeCrash);
    let runId = "";
    let threadId = "";
    let baseCheckpointId = "";

    try {
      const askRes = await fetch(`${srv1.baseUrl}/api/ask`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          question: "Vì sao doanh thu thuần tháng 9/2026 giảm?",
        }),
      });
      expect(askRes.status).toBe(200);
      const waiting = parseSse(await askRes.text()).find(
        (b) => b.event === "interrupt_waiting",
      )!;
      runId = String(waiting.data["runId"]);
      threadId = String(waiting.data["threadId"]);
      const fullCheckpointId = String(waiting.data["checkpointId"]);
      baseCheckpointId = (await readBaseCheckpointId(checkpointer, threadId))!;

      const crashRes = await fetch(`${srv1.baseUrl}/api/runs/${runId}/resume`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: "approve", checkpointId: fullCheckpointId }),
      });
      expect(crashRes.status).toBe(200);
      expect(parseSse(await crashRes.text()).some((b) => b.event === "failed")).toBe(
        true,
      );
    } finally {
      await srv1.close();
    }

    const appAfterRestart = buildApp({
      checkpointer,
      mcpUrl: "http://127.0.0.1:1/mcp",
      tracesDir,
      env: stubEnv,
      allowInMemoryLockForTests: true,
      router: async () => ({ route: "root-cause-analysis" }),
      routes: { "root-cause-analysis": rcaHandler },
    });
    const srv2 = await startServer(appAfterRestart);

    try {
      const recoveredRes = await fetch(`${srv2.baseUrl}/api/runs/${runId}/resume`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: "approve", checkpointId: baseCheckpointId }),
      });
      expect(recoveredRes.status).toBe(200);
      const completed = parseSse(await recoveredRes.text()).find(
        (b) => b.event === "completed",
      );
      expect(completed?.data["data"]).toMatchObject({
        status: "ok",
        answerText: "recovered with bare checkpoint",
      });

      const dupRes = await fetch(`${srv2.baseUrl}/api/runs/${runId}/resume`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: "approve", checkpointId: baseCheckpointId }),
      });
      expect(dupRes.status).toBe(409);
    } finally {
      await srv2.close();
    }
  });
});
