import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MemorySaver } from "@langchain/langgraph";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  RagDocumentDeleteResponseSchema,
  RagDocumentListResponseSchema,
  RagDocumentMutationResponseSchema,
  RagDocumentSchema,
} from "@shared/contracts";
import { buildApp } from "../src/index.js";

describe("/api/semantic/documents CRUD and reindex state", () => {
  let apiBase = "";
  let semanticDir = "";
  let tracesDir = "";
  let apiServer: Server | null = null;
  let reindexCalls = 0;

  beforeAll(async () => {
    const rootTmp = mkdtempSync(path.join(tmpdir(), "rag-docs-api-"));
    semanticDir = path.join(rootTmp, "semantic");
    tracesDir = path.join(rootTmp, "traces");
    const repoSemanticDir = fileURLToPath(new URL("../../../semantic", import.meta.url));
    cpSync(repoSemanticDir, semanticDir, { recursive: true });

    const app = buildApp({
      checkpointer: new MemorySaver(),
      mcpUrl: "http://127.0.0.1:18999/mcp",
      tracesDir,
      semanticDir,
      env: { MCP_TOKEN_APP: "stub-app" } as unknown as NodeJS.ProcessEnv,
      allowInMemoryLockForTests: true,
      reindex: async () => {
        reindexCalls += 1;
        return { added: 1, updated: 0, skipped: 81, deleted: 0 };
      },
    });

    apiServer = app.listen(0);
    await new Promise<void>((resolve) => apiServer!.on("listening", resolve));
    const addr = apiServer.address() as AddressInfo;
    apiBase = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    if (apiServer) {
      await new Promise<void>((resolve) => apiServer!.close(() => resolve()));
    }
    if (semanticDir) {
      rmSync(path.dirname(semanticDir), { recursive: true, force: true });
    }
  });

  it("lists all seeded semantic documents and retrieves a single URL-encoded document", async () => {
    const listRes = await fetch(`${apiBase}/api/semantic/documents`);
    expect(listRes.status).toBe(200);
    const listBody = RagDocumentListResponseSchema.parse(await listRes.json());
    expect(listBody.needsReindex).toBe(false);
    expect(listBody.documents.length).toBeGreaterThan(50);

    const getRes = await fetch(
      `${apiBase}/api/semantic/documents/${encodeURIComponent("metric:net_revenue")}`,
    );
    expect(getRes.status).toBe(200);
    const doc = RagDocumentSchema.parse(await getRes.json());
    expect(doc.chunkId).toBe("metric:net_revenue");
    expect(doc.docType).toBe("metric");
    expect(doc.sourceFile).toBe("metrics.yaml");
  });

  it("creates, updates, moves across files, deletes, and tracks needsReindex", async () => {
    const createRes = await fetch(`${apiBase}/api/semantic/documents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chunkId: "metric:test_margin",
        docType: "metric",
        table: "order_items",
        tables: ["orders", "order_items"],
        metricName: "test_margin",
        aliases: ["biên lợi nhuận", "test margin"],
        sensitivity: "public",
        content: "Metric test_margin measures net margin across delivered orders.",
        formula: "SUM(order_items.price_vnd) * 0.2",
        caveats: ["Sample caveat"],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = RagDocumentMutationResponseSchema.parse(await createRes.json());
    expect(created.needsReindex).toBe(true);
    expect(created.document.sourceFile).toBe("metrics.yaml");
    expect(readFileSync(path.join(semanticDir, "metrics.yaml"), "utf8")).toContain(
      "metric:test_margin",
    );

    const dupRes = await fetch(`${apiBase}/api/semantic/documents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chunkId: "metric:test_margin",
        docType: "metric",
        content: "Duplicate document",
      }),
    });
    expect(dupRes.status).toBe(409);

    const badRes = await fetch(`${apiBase}/api/semantic/documents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chunkId: "bad id!",
        docType: "metric",
        content: "",
      }),
    });
    expect(badRes.status).toBe(400);

    const updateRes = await fetch(
      `${apiBase}/api/semantic/documents/${encodeURIComponent("metric:test_margin")}`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          docType: "example",
          content: "Updated content moved to examples.",
          question: "How is test margin calculated?",
        }),
      },
    );
    expect(updateRes.status).toBe(200);
    const updated = RagDocumentMutationResponseSchema.parse(await updateRes.json());
    expect(updated.needsReindex).toBe(true);
    expect(updated.document.sourceFile).toBe("examples.yaml");
    expect(readFileSync(path.join(semanticDir, "metrics.yaml"), "utf8")).not.toContain(
      "metric:test_margin",
    );
    expect(readFileSync(path.join(semanticDir, "examples.yaml"), "utf8")).toContain(
      "metric:test_margin",
    );

    const reindexRes = await fetch(`${apiBase}/api/semantic/reindex`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(reindexRes.status).toBe(200);
    expect(reindexCalls).toBe(1);

    const afterReindexList = RagDocumentListResponseSchema.parse(
      await (await fetch(`${apiBase}/api/semantic/documents`)).json(),
    );
    expect(afterReindexList.needsReindex).toBe(false);

    const deleteRes = await fetch(
      `${apiBase}/api/semantic/documents/${encodeURIComponent("metric:test_margin")}`,
      { method: "DELETE" },
    );
    expect(deleteRes.status).toBe(200);
    const deleted = RagDocumentDeleteResponseSchema.parse(await deleteRes.json());
    expect(deleted.deleted).toBe(true);
    expect(deleted.needsReindex).toBe(true);

    const missingRes = await fetch(
      `${apiBase}/api/semantic/documents/${encodeURIComponent("metric:test_margin")}`,
    );
    expect(missingRes.status).toBe(404);
  });
});
