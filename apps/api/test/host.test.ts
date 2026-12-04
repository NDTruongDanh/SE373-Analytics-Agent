// Full-host ask plus SSE sanitization legs (API-01/API-03, 01-14).
// DB-free per D-21: MemorySaver checkpointer plus a stub MCP gateway —
// no database, no network beyond loopback.

import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { MemorySaver } from "@langchain/langgraph";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { API_CSP_HEADER, buildApp } from "../src/index.js";
import { SSE_ALLOWLIST } from "../src/sse.js";
import { ModelRetryError } from "@shared/agent/telemetry";
import { createUc03Viz } from "@shared/agent/uc03";

const SEED_PHONES = ["0901111111", "0905555555"];
const SEED_EMAIL = "an.nguyen@example.vn";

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

describe("buildApp /api/ask", () => {
  let apiBase = "";
  let stub: Server | null = null;
  let tracesDir = "";
  let apiServer: { close: (cb?: () => void) => void } | null = null;

  const stubEnv = {
    MCP_TOKEN_APP: "stub-app",
  } as unknown as NodeJS.ProcessEnv;

  function readBody(req: IncomingMessage): Promise<unknown> {
    return new Promise((resolve) => {
      let data = "";
      req.on("data", (chunk) => (data += chunk));
      req.on("end", () => resolve(data ? JSON.parse(data) : {}));
    });
  }

  function sse(res: import("node:http").ServerResponse, id: number, result: unknown) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(`event: message\ndata: ${JSON.stringify({ result, jsonrpc: "2.0", id })}\n\n`);
  }

  beforeAll(async () => {
    tracesDir = mkdtempSync(path.join(tmpdir(), "fullhost-api-"));
    const mcp = createServer(async (req, res) => {
      if (req.method !== "POST") {
        res.writeHead(405);
        res.end();
        return;
      }
      if (req.url === "/reindex") {
        if (req.headers.authorization === "Bearer stub-app") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ added: 1, updated: 2, skipped: 15, deleted: 0 }));
        } else {
          res.writeHead(403, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "forbidden" }));
        }
        return;
      }
      const body = (await readBody(req!)) as {
        id?: number;
        method?: string;
        params?: { protocolVersion?: string; name?: string };
      };
      if (body.method === "initialize") {
        sse(res, body.id ?? 0, {
          protocolVersion: body.params?.protocolVersion ?? "2025-11-25",
          capabilities: { tools: {} },
          serverInfo: { name: "stub", version: "0" },
        });
        return;
      }
      if (body.method === "notifications/initialized") {
        res.writeHead(202);
        res.end();
        return;
      }
      if (body.method === "tools/call") {
        const payload =
          body.params?.name === "list_tables"
            ? { tables: [{ name: "orders", schema: "public", columns: [] }] }
            : {
                columns: ["status", "n", "phone"],
                rows: [
                  { status: "cancelled", n: 2, phone: SEED_PHONES[0] },
                  { status: "completed", n: 7, phone: SEED_EMAIL },
                  { status: "pending", n: 3, phone: SEED_PHONES[1] },
                ],
                rowCount: 3,
                truncated: false,
              };
        sse(res, body.id ?? 0, {
          content: [{ type: "text", text: JSON.stringify(payload) }],
        });
        return;
      }
      res.writeHead(400);
      res.end();
    });
    await new Promise<void>((resolve) => {
      stub = mcp.listen(0, "127.0.0.1", () => resolve());
    });
    const address = stub!.address() as AddressInfo;
    const app = buildApp({
      checkpointer: new MemorySaver(),
      mcpUrl: `http://127.0.0.1:${address.port}/mcp`,
      tracesDir,
      env: stubEnv,
      allowInMemoryLockForTests: true,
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
    await new Promise<void>((resolve) => {
      if (stub) stub.close(() => resolve());
      else resolve();
    });
  });

  async function ask(body: unknown): Promise<{ status: number; text: string; headers: Headers; json?: unknown }> {
    const res = await fetch(`${apiBase}/api/ask`, {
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
    return { status: res.status, text, headers: res.headers, json };
  }

  it("rejects a missing question with 400", async () => {
    const out = await ask({});
    expect(out.status).toBe(400);
    expect(out.json).toMatchObject({ code: "INVALID_PARAMS" });
    expect(out.headers.get("content-security-policy")).toBe(API_CSP_HEADER);
  });

  it("sends strict Content-Security-Policy header on /healthz and SSE /api/ask responses", async () => {
    const healthRes = await fetch(`${apiBase}/healthz`);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("content-security-policy")).toBe(
      "default-src 'self'; img-src 'self' data:; connect-src 'self'",
    );

    const askRes = await ask({
      question: "How many orders per status?",
    });
    expect(askRes.status).toBe(200);
    expect(askRes.headers.get("content-security-policy")).toBe(
      "default-src 'self'; img-src 'self' data:; connect-src 'self'",
    );
  });

  it("rejects malformed client threadIds", async () => {
    const out = await ask({ question: "q", threadId: "nope" });
    expect(out.status).toBe(400);
    expect(out.json).toMatchObject({ code: "INVALID_PARAMS" });
  });

  it("sends the initial progress event while the graph is still running", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const app = buildApp({
      checkpointer: new MemorySaver(), mcpUrl: "http://127.0.0.1:1/mcp", tracesDir, env: stubEnv, allowInMemoryLockForTests: true,
      routes: { "text-to-sql": async () => { await gate; return { status: "ok", answerText: "done" }; } },
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.on("listening", resolve));
    const address = server.address() as AddressInfo;
    try {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/ask`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "q" }), signal: AbortSignal.timeout(5000),
      });
      const reader = response.body!.getReader();
      const first = await reader.read();
      const text = new TextDecoder().decode(first.value);
      expect(text).toContain("intent_parsed");
      expect(text).not.toContain("completed");
      release();
      let remaining = "";
      for (;;) { const chunk = await reader.read(); if (chunk.done) break; remaining += new TextDecoder().decode(chunk.value); }
      expect(remaining).toContain("completed");
    } finally {
      release();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("starts a fresh run on a reused thread after cannot_answer", async () => {
    let calls = 0;
    const intentPayload = {
      metric: null,
      dimensions: [],
      filters: [],
      timeRange: null,
      requestedMetrics: [],
      schemaEntities: [],
      queryMode: "standard_query" as const,
    };
    const app = buildApp({
      checkpointer: new MemorySaver(), mcpUrl: "http://127.0.0.1:1/mcp", tracesDir, env: stubEnv, allowInMemoryLockForTests: true,
      textToSql: {
        listTables: async () => [
          { name: "orders", schema: "public", description: "Orders" },
        ],
        semanticSearch: async () => [],
        intentModel: {
          invoke: async () => ({ content: JSON.stringify(intentPayload) }),
          async *stream() {
            yield { content: JSON.stringify(intentPayload) };
          },
          withStructuredOutput: () => ({
            invoke: async () => intentPayload,
          }),
        } as never,
      },
      routes: { "text-to-sql": async (state, rt) => {
        calls++;
        expect(state.answerText).toBe("");
        expect(state.tablesUsed).toEqual([]);
        expect(state.budget.llmCalls).toBe(1);
        expect(state.telemetry.promptTokens).toBe(0);
        rt.emit({ node: "understand", type: "node_done", durationMs: 1, payload: { sql: "SELECT 1", tablesUsed: ["unauthorized_table"] } });
        return { status: "cannot_answer", answerText: "Stopped", tablesUsed: ["stale_table"], budget: { llmCalls: 20 }, telemetry: { promptTokens: 42 } };
      } },
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.on("listening", resolve));
    const address = server.address() as AddressInfo;
    const ask = async (threadId?: string) => {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/ask`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "q", ...(threadId ? { threadId } : {}) }),
      });
      return parseSse(await response.text());
    };
    try {
      const first = await ask();
      const proposal = first.find((block) => block.event === "sql_generated");
      expect(proposal?.data["data"]).toEqual({ statementType: "SELECT", tablesUsed: [] });
      const threadId = first[0]!.data["threadId"] as string;
      const second = await ask(threadId);
      expect(calls).toBe(2);
      expect(second[0]!.data["threadId"]).toBe(threadId);
      expect(second.some((block) => block.event === "completed")).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("ignores a stale ucId body field and routes a plain question to text-to-sql", async () => {
    let textToSqlCalls = 0;
    let rcaCalls = 0;
    const app = buildApp({
      checkpointer: new MemorySaver(), mcpUrl: "http://127.0.0.1:1/mcp", tracesDir, env: stubEnv, allowInMemoryLockForTests: true,
      routes: {
        "text-to-sql": async () => { textToSqlCalls += 1; return { status: "ok", answerText: "sql answer" }; },
        "root-cause-analysis": async () => { rcaCalls += 1; return { status: "ok", answerText: "rca answer" }; },
      },
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.on("listening", resolve));
    const address = server.address() as AddressInfo;
    try {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/ask`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "How many orders do we have per status?", ucId: "root-cause-analysis" }),
      });
      expect(response.status).toBe(200);
      const blocks = parseSse(await response.text());
      const completed = blocks.find((block) => block.event === "completed");
      expect((completed?.data["data"] as { answerText?: string }).answerText).toBe("sql answer");
      expect(textToSqlCalls).toBe(1);
      expect(rcaCalls).toBe(0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("withholds sensitive SQL even after a successful query", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const app = buildApp({
      checkpointer: new MemorySaver(), mcpUrl: "http://127.0.0.1:1/mcp", tracesDir, env: stubEnv, allowInMemoryLockForTests: true,
      routes: { "text-to-sql": async (_state, rt) => {
        rt.emit({ node: "understand", type: "node_done", durationMs: 1, payload: { sql: "SELECT secret FROM orders WHERE phone = '0901111111'", tablesUsed: ["orders"] } });
        rt.emit({ node: "describe", type: "tool_call", durationMs: 1, payload: { tool: "list_tables", tables: ["orders"] } });
        rt.emit({ node: "run", type: "tool_call", durationMs: 1, payload: { tool: "run_query", ok: true } });
        await gate;
        return { status: "ok", answerText: "done" };
      } },
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.on("listening", resolve));
    const address = server.address() as AddressInfo;
    try {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/ask`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "q" }), signal: AbortSignal.timeout(5000),
      });
      const reader = response.body!.getReader();
      let streamed = "";
      while (!streamed.includes("event: query_running")) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error("stream ended before query progress");
        streamed += new TextDecoder().decode(chunk.value);
      }
      expect(streamed).toContain("event: sql_generated");
      expect(streamed).toContain("event: schema_retrieved");
      expect(streamed).not.toContain("completed");
      expect(streamed).not.toContain("0901111111");
      expect(streamed).not.toContain("SELECT secret");
      while (!streamed.includes('"withheld":true')) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error("stream ended before SQL display verdict");
        streamed += new TextDecoder().decode(chunk.value);
      }
      expect(streamed).not.toContain("0901111111");
      release();
      await reader.cancel();
    } finally {
      release();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("streams allowlisted schema-validated SSE with minted chat ids", async () => {
    const proposalSql =
      "SELECT status, COUNT(*) AS n FROM public.orders GROUP BY status ORDER BY status";
    const app = buildApp({
      checkpointer: new MemorySaver(), mcpUrl: "http://127.0.0.1:1/mcp", tracesDir, env: stubEnv, allowInMemoryLockForTests: true,
      routes: { "text-to-sql": async (_state, rt) => {
        rt.emit({ node: "understand", type: "node_done", durationMs: 1, payload: { sql: proposalSql, tablesUsed: ["orders"] } });
        rt.emit({ node: "describe", type: "tool_call", durationMs: 1, payload: { tool: "list_tables", tables: ["orders"] } });
        rt.emit({ node: "run", type: "tool_call", durationMs: 1, payload: { tool: "run_query", ok: true } });
        return {
          status: "ok",
          answerText: "3 status groups, 12 orders: cancelled=2, completed=7, pending=3",
          toolsCalled: ["list_tables", "run_query"],
          columns: ["status", "n"],
          resultPreview: [
            { status: "cancelled", n: 2 },
            { status: "completed", n: 7 },
            { status: "pending", n: 3 },
          ],
        };
      } },
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.on("listening", resolve));
    const address = server.address() as AddressInfo;
    try {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/ask`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "How many orders do we have per status?" }),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("x-run-id")).toMatch(/^[0-9a-f-]{36}$/);
      const text = await response.text();
      const blocks = parseSse(text);
      const nonDeltaEvents = blocks
        .filter((b) => b.event !== "answer_delta")
        .map((b) => b.event);
      expect(nonDeltaEvents).toEqual([
        "intent_parsed",
        "sql_generated",
        "schema_retrieved",
        "query_running",
        "sql_generated",
        "viz",
        "completed",
      ]);
      const deltaBlocks = blocks.filter((b) => b.event === "answer_delta");
      expect(deltaBlocks.length).toBeGreaterThan(0);
      const streamedAnswerText = deltaBlocks
        .map((b) => (b.data["data"] as { delta: string }).delta)
        .join("");
      for (const block of blocks) {
        expect([...SSE_ALLOWLIST] as string[]).toContain(block.event);
      }
      const runIds = new Set(blocks.map((b) => b.data["runId"]));
      const threadIds = new Set(blocks.map((b) => b.data["threadId"]));
      expect(runIds.size).toBe(1);
      expect(threadIds.size).toBe(1);
      const runId = [...runIds][0] as string;
      expect(runId).toMatch(/^[0-9a-f-]{36}$/);
      expect(response.headers.get("x-run-id")).toBe(runId);
      const threadId = [...threadIds][0] as string;
      expect(threadId.startsWith(`chat:analytics_app:${runId}`)).toBe(true);
      const completed = blocks[blocks.length - 1].data["data"] as {
        status: string;
        answerText: string;
        toolsCalled: string[];
        total: number;
      };
      expect(completed.status).toBe("ok");
      expect(completed.toolsCalled).toEqual(["list_tables", "run_query"]);
      expect(completed.total).toBe(12);
      expect(completed.answerText).toContain("3 status groups");
      expect(streamedAnswerText).toBe(completed.answerText);
      expect((completed as typeof completed & { resultPreview: unknown[] }).resultPreview).toHaveLength(3);
      const viz = blocks.find((block) => block.event === "viz")?.data["data"] as { report?: unknown; resultPreview?: unknown[] };
      expect(viz.report).toBeTruthy();
      expect(viz.resultPreview).toHaveLength(3);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("streams thought_summary SSE events without leaking raw PII", async () => {
    const app = buildApp({
      checkpointer: new MemorySaver(),
      mcpUrl: "http://127.0.0.1:1/mcp",
      tracesDir,
      env: stubEnv,
      allowInMemoryLockForTests: true,
      routes: {
        "text-to-sql": async (_state, rt) => {
          rt.stream?.({
            type: "thought_summary",
            node: "understand",
            data: {
              sectionId: "understand-1-0",
              title: "Identifying metric and region filter",
              index: 0,
              phase: "streaming",
            },
          });
          rt.stream?.({
            type: "thought_summary",
            node: "understand",
            data: {
              sectionId: "understand-1-1",
              title: "Phone 0901234567 should be withheld",
              index: 1,
              phase: "streaming",
            },
          });
          rt.stream?.({
            type: "thought_summary",
            node: "understand",
            data: {
              sectionId: "understand-1-0",
              title: "Identifying metric and region filter",
              index: 0,
              phase: "done",
            },
          });
          return {
            status: "ok",
            answerText: "Doanh thu đạt 100.",
            toolsCalled: ["run_query"],
            columns: ["revenue"],
            resultPreview: [{ revenue: 100 }],
          };
        },
      },
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.on("listening", resolve));
    const address = server.address() as AddressInfo;
    try {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/ask`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "Doanh thu?" }),
      });
      expect(response.status).toBe(200);
      const text = await response.text();
      const blocks = parseSse(text);
      const thoughts = blocks.filter((b) => b.event === "thought_summary");
      expect(thoughts).toHaveLength(2);
      expect(thoughts.map((b) => b.data["data"])).toEqual([
        {
          sectionId: "understand-1-0",
          title: "Identifying metric and region filter",
          index: 0,
          phase: "streaming",
        },
        {
          sectionId: "understand-1-0",
          title: "Identifying metric and region filter",
          index: 0,
          phase: "done",
        },
      ]);
      expect(text).not.toContain("0901234567");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("honours a well-formed client threadId", async () => {
    const out = await ask({
      question: "How many orders do we have per status?",
      threadId: "chat:analytics_app:session-9",
    });
    expect(out.status).toBe(200);
    const blocks = parseSse(out.text);
    expect(new Set(blocks.map((b) => b.data["threadId"] as string))).toEqual(
      new Set(["chat:analytics_app:session-9"]),
    );
  });

  it("sends the literal-free SQL proposal only after the gateway succeeds, without row values or tokens", async () => {
    const proposalSql =
      "SELECT status, COUNT(*) AS n FROM public.orders GROUP BY status ORDER BY status";
    const app = buildApp({
      checkpointer: new MemorySaver(), mcpUrl: "http://127.0.0.1:1/mcp", tracesDir, env: stubEnv, allowInMemoryLockForTests: true,
      routes: { "text-to-sql": async (_state, rt) => {
        rt.emit({ node: "understand", type: "node_done", durationMs: 1, payload: { sql: proposalSql, tablesUsed: ["orders"] } });
        rt.emit({ node: "describe", type: "tool_call", durationMs: 1, payload: { tool: "list_tables", tables: ["orders"] } });
        rt.emit({ node: "run", type: "tool_call", durationMs: 1, payload: { tool: "run_query", ok: true } });
        return { status: "ok", answerText: "3 status groups, 12 orders" };
      } },
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.on("listening", resolve));
    const address = server.address() as AddressInfo;
    try {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/ask`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "How many orders do we have per status?" }),
      });
      expect(response.status).toBe(200);
      const text = await response.text();
      for (const phone of SEED_PHONES) {
        expect(text).not.toContain(phone);
      }
      expect(text).not.toContain(SEED_EMAIL);
      expect(text).not.toContain("MASKED_PHONE");
      const blocks = parseSse(text);
      const sqlEvent = blocks.find((block) => block.event === "sql_generated" && (block.data["data"] as Record<string, unknown>)?.["phase"] === "display");
      expect(sqlEvent?.data["data"]).toMatchObject({ sql: proposalSql });
      expect(blocks.findIndex((block) => block === sqlEvent)).toBeGreaterThan(blocks.findIndex((block) => block.event === "query_running"));
      expect(text).not.toContain("stub-app");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  async function reindexCall(
    body: unknown,
    headers?: Record<string, string>,
  ): Promise<{ status: number; json?: unknown }> {
    const res = await fetch(`${apiBase}/api/semantic/reindex`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(headers ?? {}) },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: res.status, json };
  }

  it("succeeds on reindex without persona and returns reindex counts", async () => {
    const out = await reindexCall({});
    expect(out.status).toBe(200);
    expect(out.json).toMatchObject({ added: 1, updated: 2, skipped: 15, deleted: 0 });
  });
  it("wires createRetrieveSemantic into buildApp by default and records search_semantic_layer spans", async () => {
    const localTraces = mkdtempSync(path.join(tmpdir(), "fullhost-semantic-"));
    const mcpCalls: string[] = [];
    let observedChunks: string[] = [];
    let localMcp: Server | null = null;
    const mcpServer = createServer(async (req, res) => {
      if (req.method !== "POST") {
        res.writeHead(405);
        res.end();
        return;
      }
      const body = (await readBody(req)) as {
        id?: number;
        method?: string;
        params?: { protocolVersion?: string; name?: string };
      };
      if (body.method === "initialize") {
        sse(res, body.id ?? 0, {
          protocolVersion: body.params?.protocolVersion ?? "2025-11-25",
          capabilities: { tools: {} },
          serverInfo: { name: "stub-semantic", version: "0" },
        });
        return;
      }
      if (body.method === "notifications/initialized") {
        res.writeHead(202);
        res.end();
        return;
      }
      if (body.method === "tools/call") {
        const toolName = body.params?.name ?? "";
        mcpCalls.push(toolName);
        const payload =
          toolName === "search_semantic_layer"
            ? {
                chunks: [
                  {
                    chunkId: "metric:net_revenue",
                    docType: "metric",
                    table: "order_items",
                    tables: ["orders", "order_items"],
                    metricName: "net_revenue",
                    content: "Metric net_revenue (Doanh thu thuần)",
                    score: 0.94,
                    aliasMatched: true,
                    denseScore: 0.92,
                  },
                ],
              }
            : toolName === "list_tables"
              ? { tables: [{ name: "orders", schema: "public", columns: [] }] }
              : {};
        sse(res, body.id ?? 0, {
          content: [{ type: "text", text: JSON.stringify(payload) }],
        });
        return;
      }
      res.writeHead(400);
      res.end();
    });

    await new Promise<void>((resolve) => {
      localMcp = mcpServer.listen(0, "127.0.0.1", () => resolve());
    });
    const mcpAddress = localMcp!.address() as AddressInfo;
    const intentPayload = {
      metric: null,
      dimensions: [],
      filters: [],
      timeRange: null,
      requestedMetrics: [],
      schemaEntities: [],
      queryMode: "standard_query" as const,
    };
    const app = buildApp({
      checkpointer: new MemorySaver(),
      mcpUrl: `http://127.0.0.1:${mcpAddress.port}/mcp`,
      tracesDir: localTraces,
      env: stubEnv,
      allowInMemoryLockForTests: true,
      textToSql: {
        intentModel: {
          invoke: async () => ({ content: JSON.stringify(intentPayload) }),
          async *stream() {
            yield { content: JSON.stringify(intentPayload) };
          },
          withStructuredOutput: () => ({
            invoke: async () => intentPayload,
          }),
        } as never,
      },
      routes: {
        "text-to-sql": async (state) => {
          observedChunks = state.semanticChunks.map((c) => c.chunkId);
          return { status: "ok", answerText: "probed" };
        },
      },
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.on("listening", resolve));
    const apiPort = (server.address() as AddressInfo).port;

    try {
      const res = await fetch(`http://127.0.0.1:${apiPort}/api/ask`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          question: "Doanh thu thuần tháng 8?",
        }),
      });
      expect(res.status).toBe(200);
      const blocks = parseSse(await res.text());
      const runId = blocks[0]!.data["runId"] as string;
      expect(mcpCalls).toContain("search_semantic_layer");
      expect(observedChunks).toEqual(["metric:net_revenue"]);
      const traceEvents = readFileSync(path.join(localTraces, `${runId}.jsonl`), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { type?: string; payload?: { tool?: string } });
      expect(
        traceEvents.some(
          (e) => e.type === "tool_call" && e.payload?.tool === "search_semantic_layer",
        ),
      ).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await new Promise<void>((resolve) => {
        if (localMcp) localMcp.close(() => resolve());
        else resolve();
      });
    }
  });

  it("fails if production or live-eval root graph builders omit the retrieve seam", () => {
    const apiSrc = readFileSync(new URL("../src/runtime/execution.ts", import.meta.url), "utf8");
    const evalSrc = readFileSync(new URL("../../../evals/run.ts", import.meta.url), "utf8");

    expect(apiSrc).toMatch(/createRetrieveSemantic/);
    expect(apiSrc).toMatch(/buildRootGraph\(\{[\s\S]*?\bretrieve\s*:/);

    expect(evalSrc).toMatch(/createRetrieveSemantic/);
    expect(evalSrc).toMatch(/buildRootGraph\(\{[\s\S]*?\bretrieve\s*:/);
    expect(evalSrc).toMatch(/buildEvalGraph\(/);
  });

  it("propagates RATE_LIMITED without downgrading to INTERNAL_ERROR on SSE failed events", async () => {
    const app = buildApp({
      checkpointer: new MemorySaver(),
      mcpUrl: "http://127.0.0.1:1/mcp",
      tracesDir,
      env: stubEnv,
      allowInMemoryLockForTests: true,
      routes: {
        "text-to-sql": async () => {
          throw new ModelRetryError({
            message: "RATE_LIMITED: model provider rate limit (HTTP 429) after 4 attempt(s)",
            status: 429,
            attempts: 4,
            reason: "max_retries_exhausted",
          });
        },
      },
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.on("listening", resolve));
    const address = server.address() as AddressInfo;
    try {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/ask`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "How many orders?" }),
      });
      const blocks = parseSse(await response.text());
      const failed = blocks.find((b) => b.event === "failed");
      expect(failed).toBeDefined();
      expect(failed?.data["data"]).toMatchObject({
        code: "RATE_LIMITED",
        retryable: true,
        repairable: false,
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
  it("routes a normal /api/ask question to textToSql by default with PII redaction", async () => {
    let searchCalls = 0;
    const intentPayload = {
      metric: null,
      dimensions: [],
      filters: [],
      timeRange: null,
      requestedMetrics: [],
      schemaEntities: ["customers"],
      queryMode: "standard_query" as const,
    };
    const app = buildApp({
      checkpointer: new MemorySaver(),
      mcpUrl: "http://127.0.0.1:1/mcp",
      tracesDir,
      env: stubEnv,
      allowInMemoryLockForTests: true,
      textToSql: {
        listTables: async () => [
          { name: "customers", schema: "public", description: "Customer directory" },
        ],
        semanticSearch: async () => {
          searchCalls += 1;
          return [
            {
              chunkId: "table:customers",
              docType: "table",
              table: "customers",
              tables: ["customers"],
              metricName: null,
              content: "Customer directory",
              score: 0.9,
              aliasMatched: true,
            },
          ];
        },
        intentModel: {
          invoke: async () => ({ content: JSON.stringify(intentPayload) }),
          async *stream() {
            yield { content: JSON.stringify(intentPayload) };
          },
          withStructuredOutput: () => ({
            invoke: async () => intentPayload,
          }),
        } as never,
        executor: {
          run: async (input) => ({
            status: "ok",
            sql: "SELECT name, contact FROM public.customers LIMIT 5",
            tablesUsed: input.candidateTables,
            columns: ["name", "contact"],
            rows: [{ name: "An Nguyen", contact: `${SEED_PHONES[0]} / ${SEED_EMAIL}` }],
            maskedColumns: [],
            attempts: 1,
          }),
        },
      },
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.on("listening", resolve));
    const address = server.address() as AddressInfo;
    try {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/ask`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          question: "List customer names",
        }),
      });
      const raw = await response.text();
      expect(raw).not.toContain(SEED_PHONES[0]);
      expect(raw).not.toContain(SEED_EMAIL);
      const blocks = parseSse(raw);
      const completed = blocks.find((b) => b.event === "completed");
      expect(completed).toBeDefined();
      expect(searchCalls).toBe(1);
      const answer = completed?.data["data"] as { status?: string; answerText?: string } | undefined;
      expect(answer?.status).toBe("ok");
      expect(answer?.answerText).toContain("An Nguyen");
      expect(answer?.answerText).not.toContain(SEED_PHONES[0]);
      expect(answer?.answerText).not.toContain(SEED_EMAIL);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("supports HITL interrupt_waiting and /api/runs/:runId/resume for unmapped table entities", async () => {
    const intentPayload = {
      metric: null,
      dimensions: [],
      filters: [],
      timeRange: null,
      requestedMetrics: [],
      schemaEntities: ["orders", "kênh bán"],
      queryMode: "standard_query" as const,
    };
    const app = buildApp({
      checkpointer: new MemorySaver(),
      mcpUrl: "http://127.0.0.1:1/mcp",
      tracesDir,
      env: stubEnv,
      allowInMemoryLockForTests: true,
      textToSql: {
        listTables: async () => [
          { name: "orders", schema: "public", description: "Orders" },
          { name: "channels", schema: "public", description: "Channels" },
        ],
        semanticSearch: async () => [],
        intentModel: {
          invoke: async () => ({ content: JSON.stringify(intentPayload) }),
          async *stream() {
            yield { content: JSON.stringify(intentPayload) };
          },
          withStructuredOutput: () => ({
            invoke: async () => intentPayload,
          }),
        } as never,
        executor: {
          run: async (input) => ({
            status: "ok",
            sql: "SELECT c.channel_name, COUNT(*) AS cnt FROM public.orders o JOIN public.channels c ON c.channel_id = o.channel_id GROUP BY c.channel_name",
            tablesUsed: input.candidateTables,
            columns: ["channel_name", "cnt"],
            rows: [{ channel_name: "Website", cnt: 4 }],
            maskedColumns: [],
            attempts: 1,
          }),
        },
      },
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.on("listening", resolve));
    const address = server.address() as AddressInfo;
    try {
      const askRes = await fetch(`http://127.0.0.1:${address.port}/api/ask`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          question: "Số đơn theo kênh bán",
        }),
      });
      const askBlocks = parseSse(await askRes.text());
      const waiting = askBlocks.find((b) => b.event === "interrupt_waiting");
      expect(waiting).toBeDefined();
      const pending = (waiting?.data["data"] as { pendingClarification?: { field?: string; options?: string[] } })?.pendingClarification;
      expect(pending?.field).toBe("table");
      expect(pending?.options).toContain("channels");

      const runId = waiting?.data["runId"] as string;
      const checkpointId = waiting?.data["checkpointId"] as string;
      const resumeRes = await fetch(`http://127.0.0.1:${address.port}/api/runs/${runId}/resume`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: "channels", checkpointId }),
      });
      expect(resumeRes.status).toBe(200);
      const resumeBlocks = parseSse(await resumeRes.text());
      const completed = resumeBlocks.find((b) => b.event === "completed");
      const answer = completed?.data["data"] as { status?: string; answerText?: string } | undefined;
      expect(answer?.status).toBe("ok");
      expect(answer?.answerText).toContain("Website");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("carries multi-turn AnalysisState across /api/ask calls while compacting checkpoints after SSE completion", async () => {
    const checkpointer = new MemorySaver();
    const seenContexts: unknown[] = [];
    const seenRecentTurns: unknown[] = [];
    const seenVizMeta: Array<{ rowCount: number | null; truncated: boolean }> = [];
    const proposals = [
      {
        metric: "net_revenue", dimensions: [], timeRange: "2026-09",
        filters: [{ field: "region", operator: "=", value: "Nam" }],
        requestedMetrics: ["net_revenue"], schemaEntities: ["orders"], queryMode: "standard_query",
        isFollowUp: false, topicChanged: false, ambiguousReference: false, clarificationCandidates: [], deltaOps: [],
      },
      {
        metric: null, dimensions: [], filters: [], timeRange: null,
        requestedMetrics: [], schemaEntities: [], queryMode: "standard_query",
        isFollowUp: true, topicChanged: false, ambiguousReference: false, clarificationCandidates: [],
        deltaOps: [{ op: "replace", field: "timeRange", value: "2026-Q2" }],
      },
    ];
    let turn = 0;
    const chunks = [
      { chunkId: "table:orders", docType: "table", table: "orders", tables: ["orders"],
        metricName: null, content: "Orders", score: 0.9, aliasMatched: true },
      { chunkId: "metric:net_revenue", docType: "metric", table: "orders", tables: ["orders"],
        metricName: "net_revenue", content: "Net revenue", score: 0.95, aliasMatched: true },
    ];
    const app = buildApp({
      checkpointer,
      mcpUrl: "http://127.0.0.1:1/mcp",
      tracesDir,
      env: stubEnv,
      allowInMemoryLockForTests: true,
      viz: async (state) => {
        seenVizMeta.push({ rowCount: state.rowCount, truncated: state.resultTruncated });
        return {};
      },
      textToSql: {
        listTables: async () => [{ name: "orders", schema: "public", description: "Orders" }],
        semanticSearch: async () => chunks as never,
        intentModel: {
          withStructuredOutput: () => ({
            invoke: async () => proposals[Math.min(turn++, proposals.length - 1)],
          }),
        } as never,
        executor: {
          run: async (input) => {
            seenContexts.push(input.analysisContext);
            seenRecentTurns.push(input.recentTurns);
            return {
              status: "ok",
              sql: "-- @citations: metric:net_revenue\nSELECT SUM(total) AS rev FROM public.orders",
              tablesUsed: ["orders"],
              columns: ["rev"],
              rows: [{ rev: 420 }],
              truncated: turn === 1,
              maskedColumns: [],
              attempts: 1,
            };
          },
        },
      },
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.on("listening", resolve));
    const address = server.address() as AddressInfo;
    try {
      const firstRes = await fetch(`http://127.0.0.1:${address.port}/api/ask`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "Doanh thu thuần tháng 9 miền Nam?" }),
      });
      expect(firstRes.status).toBe(200);
      const firstBlocks = parseSse(await firstRes.text());
      const firstCompleted = firstBlocks.find((b) => b.event === "completed");
      const firstData = firstCompleted?.data["data"] as {
        status?: string;
        citations?: string[];
        resultPreview?: Record<string, unknown>[];
      };
      expect(firstData.status).toBe("ok");
      expect(firstData.citations).toEqual(["metric:net_revenue"]);
      expect(firstData.resultPreview).toEqual([{ rev: 420 }]);

      const threadId = firstBlocks[0]!.data["threadId"] as string;
      const tuple1 = await checkpointer.getTuple({ configurable: { thread_id: threadId } });
      const values1 = tuple1?.checkpoint.channel_values as Record<string, unknown> | undefined;
      expect(values1?.["resultPreview"]).toEqual([]);
      expect(values1?.["semanticChunks"]).toEqual([]);
      expect(values1?.["analysisState"]).toMatchObject({
        metric: "net_revenue",
        timeRange: "2026-09",
        citations: ["metric:net_revenue"],
      });

      const secondRes = await fetch(`http://127.0.0.1:${address.port}/api/ask`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "Còn quý trước thì sao?", threadId }),
      });
      expect(secondRes.status).toBe(200);
      const secondBlocks = parseSse(await secondRes.text());
      expect(secondBlocks.some((b) => b.event === "completed")).toBe(true);
      expect(seenContexts[1]).toMatchObject({
        metric: "net_revenue",
        timeRange: "2026-Q2",
        filters: [{ field: "region", operator: "=", value: "Nam" }],
      });
      expect(seenRecentTurns[1]).toHaveLength(1);
      expect(seenVizMeta[0]?.truncated).toBe(true);
      expect(seenVizMeta[1]?.truncated).toBe(false);

      const tuple2 = await checkpointer.getTuple({ configurable: { thread_id: threadId } });
      const values2 = tuple2?.checkpoint.channel_values as Record<string, unknown> | undefined;
      expect(values2?.["resultPreview"]).toEqual([]);
      expect(values2?.["semanticChunks"]).toEqual([]);
      expect(values2?.["turnHistory"]).toHaveLength(2);

      const wrongThread = await fetch(`http://127.0.0.1:${address.port}/api/ask`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "Còn quý trước?", threadId: "chat:other:session-1" }),
      });
      expect(wrongThread.status).toBe(400);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("streams Phase 1 answer_delta then Phase 2 viz starting, and cancels Phase 2 via POST /api/runs/:runId/cancel-viz to fall back to a raw table", async () => {
    const hangingVizModel = {
      invoke: async () => ({ content: "" }),
      stream: (_prompt: string, cfg?: { signal?: AbortSignal }) =>
        ({
          async *[Symbol.asyncIterator]() {
            await new Promise<void>((_resolve, reject) => {
              cfg?.signal?.addEventListener("abort", () => {
                const err = new Error("Aborted");
                err.name = "AbortError";
                reject(err);
              });
            });
            yield { content: "" };
          },
        }) as AsyncIterable<unknown>,
    };

    const app = buildApp({
      checkpointer: new MemorySaver(),
      mcpUrl: "http://127.0.0.1:1/mcp",
      tracesDir,
      env: stubEnv,
      allowInMemoryLockForTests: true,
      routes: {
        "text-to-sql": async () => ({
          status: "ok",
          sql: "SELECT month, revenue FROM orders",
          columns: ["month", "revenue"],
          resultPreview: [
            { month: "2026-08", revenue: 1000 },
            { month: "2026-09", revenue: 1200 },
          ],
          rowCount: 2,
          tablesUsed: ["orders"],
          toolsCalled: ["run_query"],
          answerText: "Doanh thu tháng 2026-09 đạt 1.200.",
        }),
      },
      viz: createUc03Viz({ model: hangingVizModel as never }),
    });

    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.on("listening", resolve));
    const address = server.address() as AddressInfo;
    try {
      const unknownRes = await fetch(`http://127.0.0.1:${address.port}/api/runs/missing-run/cancel-viz`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(unknownRes.status).toBe(404);

      const response = await fetch(`http://127.0.0.1:${address.port}/api/ask`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "Doanh thu theo tháng?" }),
      });
      expect(response.status).toBe(200);
      const runId = response.headers.get("x-run-id")!;
      expect(runId).toBeTruthy();

      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let streamed = "";
      while (!streamed.includes('"phase":"starting"')) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error("stream ended before viz starting phase");
        streamed += decoder.decode(chunk.value, { stream: true });
      }
      expect(streamed).toContain("event: answer_delta");
      expect(streamed).toContain("Doanh thu tháng 2026-09 đạt 1.200.");

      const wrongUserRes = await fetch(
        `http://127.0.0.1:${address.port}/api/runs/${encodeURIComponent(runId)}/cancel-viz`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ userId: "other_user" }),
        },
      );
      expect(wrongUserRes.status).toBe(403);

      const cancelRes = await fetch(
        `http://127.0.0.1:${address.port}/api/runs/${encodeURIComponent(runId)}/cancel-viz`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        },
      );
      expect(cancelRes.status).toBe(200);
      expect(await cancelRes.json()).toEqual({ ok: true, runId, cancelled: true });

      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        streamed += decoder.decode(chunk.value, { stream: true });
      }
      const blocks = parseSse(streamed);
      const vizPayloads = blocks
        .filter((b) => b.event === "viz")
        .map((b) => b.data["data"] as Record<string, unknown>);
      expect(vizPayloads[0]).toEqual({ phase: "starting" });
      const finalViz = vizPayloads[vizPayloads.length - 1] as {
        report?: { chartType?: string; chartSpec?: { chart?: string }; caveats?: string[] };
      };
      expect(finalViz.report?.chartType).toBe("table");
      expect(finalViz.report?.chartSpec?.chart).toBe("Table");
      expect(finalViz.report?.caveats?.join(" ")).toContain("Đã dừng tạo biểu đồ");

      const completed = blocks.find((b) => b.event === "completed")?.data["data"] as {
        status?: string;
        answerText?: string;
        resultPreview?: unknown[];
      };
      expect(completed.status).toBe("ok");
      expect(completed.answerText).toBe("Doanh thu tháng 2026-09 đạt 1.200.");
      expect(completed.resultPreview).toHaveLength(2);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
