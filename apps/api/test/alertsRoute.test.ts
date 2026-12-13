import type { AddressInfo } from "node:net";
import { MemorySaver } from "@langchain/langgraph";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/index.js";

const stubEnv = {
  MCP_TOKEN_APP: "stub-app",
} as unknown as NodeJS.ProcessEnv;

describe("POST /api/alerts/run", () => {
  let server: { close: (cb?: () => void) => void } | null = null;

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
  });

  async function startTestServer(
    runAlerts?: NonNullable<Parameters<typeof buildApp>[0]["runAlerts"]>,
  ): Promise<string> {
    const app = buildApp({
      checkpointer: new MemorySaver(),
      mcpUrl: "http://127.0.0.1:8081/mcp",
      env: stubEnv,
      allowInMemoryLockForTests: true,
      ...(runAlerts ? { runAlerts } : {}),
    });
    server = app.listen(0);
    const { port } = server.address() as AddressInfo;
    return `http://127.0.0.1:${port}`;
  }

  it("validates targetDate and flushDigest parameters", async () => {
    const baseUrl = await startTestServer(vi.fn());

    const badDateRes = await fetch(`${baseUrl}/api/alerts/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ targetDate: "14-09-2026" }),
    });
    expect(badDateRes.status).toBe(400);
    const badDateJson = (await badDateRes.json()) as { code?: string };
    expect(badDateJson.code).toBe("INVALID_PARAMS");

    const badFlushRes = await fetch(`${baseUrl}/api/alerts/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ flushDigest: "yes" }),
    });
    expect(badFlushRes.status).toBe(400);
    const badFlushJson = (await badFlushRes.json()) as { code?: string };
    expect(badFlushJson.code).toBe("INVALID_PARAMS");
  });

  it("runs anomaly check and returns summary JSON", async () => {
    const runAlerts = vi.fn(async (opts) => ({
      date: opts.targetDate ?? "2026-09-14",
      totalSubscriptions: 3,
      evaluatedSubscriptions: 3,
      anomaliesDetected: 1,
      alertsSent: 1,
      alertsQueued: 0,
      alertsSkippedDuplicate: 0,
      alertsBlocked: 0,
      alerts: [],
    }));
    const baseUrl = await startTestServer(runAlerts);

    const res = await fetch(`${baseUrl}/api/alerts/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ targetDate: "2026-09-14", flushDigest: true }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body["date"]).toBe("2026-09-14");
    expect(body["anomaliesDetected"]).toBe(1);
    expect(runAlerts).toHaveBeenCalledWith({
      targetDate: "2026-09-14",
      flushDigest: true,
    });
  });

  it("returns 500 INTERNAL_ERROR when runner throws", async () => {
    const baseUrl = await startTestServer(async () => {
      throw new Error("MCP unreachable");
    });

    const res = await fetch(`${baseUrl}/api/alerts/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ targetDate: "2026-09-14" }),
    });

    expect(res.status).toBe(500);
    const body = (await res.json()) as { code?: string; message?: string };
    expect(body.code).toBe("INTERNAL_ERROR");
    expect(body.message).toContain("MCP unreachable");
  });
});
