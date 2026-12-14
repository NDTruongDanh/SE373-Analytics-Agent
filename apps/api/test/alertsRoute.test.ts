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

  it("GET /api/alerts/daily validates date and caches daily scan results", async () => {
    const runAlerts = vi.fn(async (opts) => ({
      date: opts.targetDate ?? "2026-12-14",
      totalSubscriptions: 2,
      evaluatedSubscriptions: 2,
      anomaliesDetected: 2,
      alertsSent: 1,
      alertsQueued: 1,
      alertsSkippedDuplicate: 0,
      alertsBlocked: 0,
      alerts: [],
    }));
    const baseUrl = await startTestServer(runAlerts);

    const badRes = await fetch(`${baseUrl}/api/alerts/daily?date=invalid`);
    expect(badRes.status).toBe(400);

    const firstRes = await fetch(`${baseUrl}/api/alerts/daily?date=2026-12-14`);
    expect(firstRes.status).toBe(200);
    const firstBody = (await firstRes.json()) as { date?: string; checkedAt?: string; anomaliesDetected?: number };
    expect(firstBody.date).toBe("2026-12-14");
    expect(firstBody.anomaliesDetected).toBe(2);
    expect(typeof firstBody.checkedAt).toBe("string");
    expect(runAlerts).toHaveBeenCalledTimes(1);

    const secondRes = await fetch(`${baseUrl}/api/alerts/daily?date=2026-12-14`);
    expect(secondRes.status).toBe(200);
    expect(runAlerts).toHaveBeenCalledTimes(1);

    const refreshRes = await fetch(`${baseUrl}/api/alerts/daily?date=2026-12-14&refresh=1`);
    expect(refreshRes.status).toBe(200);
    expect(runAlerts).toHaveBeenCalledTimes(2);
  });

  it("GET /api/alerts/recent skips empty days and returns up to 10 most recent days with alerts", async () => {
    const alertDates = new Set([
      "2026-12-14",
      "2026-12-12",
      "2026-12-10",
      "2026-12-08",
      "2026-12-06",
      "2026-12-04",
      "2026-12-02",
      "2026-11-30",
      "2026-11-28",
      "2026-11-26",
      "2026-11-24",
    ]);
    const runAlerts = vi.fn(async (opts) => {
      const date = opts.targetDate ?? "2026-12-14";
      const hasAlerts = alertDates.has(date);
      return {
        date,
        totalSubscriptions: 1,
        evaluatedSubscriptions: 1,
        anomaliesDetected: hasAlerts ? 2 : 0,
        alertsSent: hasAlerts ? 2 : 0,
        alertsQueued: 0,
        alertsSkippedDuplicate: 0,
        alertsBlocked: 0,
        alerts: [],
      };
    });
    const baseUrl = await startTestServer(runAlerts);

    const res = await fetch(`${baseUrl}/api/alerts/recent?anchorDate=2026-12-14`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { days: Array<{ date: string; count: number }> };
    expect(body.days).toHaveLength(10);
    expect(body.days.map((d) => d.date)).toEqual([
      "2026-12-14",
      "2026-12-12",
      "2026-12-10",
      "2026-12-08",
      "2026-12-06",
      "2026-12-04",
      "2026-12-02",
      "2026-11-30",
      "2026-11-28",
      "2026-11-26",
    ]);
    expect(body.days.every((d) => d.count === 2)).toBe(true);
  });
});
