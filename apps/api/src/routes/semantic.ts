import { Router, type Request, type Response } from "express";
import {
  CreateRagDocumentInputSchema,
  RAG_CHUNK_ID_RE,
  UpdateRagDocumentInputSchema,
  dbToolError,
} from "@shared/contracts";
import { resolveDefaultClient } from "../principals.js";
import {
  SemanticConflictError,
  SemanticNotFoundError,
} from "../store/semanticStore.js";
import type { AppContext, ReindexResult } from "../types.js";

export async function defaultReindex(ctx: {
  token: string;
  mcpUrl: string;
}): Promise<ReindexResult> {
  const url = new URL("/reindex", ctx.mcpUrl).toString();
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${ctx.token}`,
    },
  });
  if (!res.ok) {
    let message = `semantic re-index failed with status ${res.status}`;
    try {
      const text = await res.text();
      if (text) message = text;
    } catch {
    }
    throw new Error(message);
  }
  const body = (await res.json()) as Record<string, unknown>;
  return {
    added: Number(body["added"] ?? 0),
    updated: Number(body["updated"] ?? 0),
    skipped: Number(body["skipped"] ?? 0),
    deleted: Number(body["deleted"] ?? 0),
  };
}

export function createSemanticRouter(ctx: AppContext): Router {
  const router = Router();

  router.get("/semantic/documents", (_req: Request, res: Response) => {
    try {
      res.status(200).json(ctx.semanticStore.list());
    } catch (error) {
      res
        .status(500)
        .json(
          dbToolError(
            "INTERNAL_ERROR",
            error instanceof Error ? error.message : "failed to list semantic documents",
          ),
        );
    }
  });

  router.get("/semantic/documents/:chunkId", (req: Request, res: Response) => {
    const chunkId = String(req.params["chunkId"] ?? "");
    if (!RAG_CHUNK_ID_RE.test(chunkId)) {
      res.status(400).json(dbToolError("INVALID_PARAMS", "invalid chunkId"));
      return;
    }
    const doc = ctx.semanticStore.get(chunkId);
    if (!doc) {
      res.status(404).json(dbToolError("INVALID_PARAMS", `document "${chunkId}" not found`));
      return;
    }
    res.status(200).json(doc);
  });

  router.post("/semantic/documents", (req: Request, res: Response) => {
    const parsed = CreateRagDocumentInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res
        .status(400)
        .json(dbToolError("INVALID_PARAMS", parsed.error.issues[0]?.message ?? "invalid payload"));
      return;
    }
    try {
      const created = ctx.semanticStore.create(parsed.data);
      res.status(201).json(created);
    } catch (error) {
      if (error instanceof SemanticConflictError) {
        res.status(409).json(dbToolError("INVALID_PARAMS", error.message));
        return;
      }
      res
        .status(500)
        .json(
          dbToolError(
            "INTERNAL_ERROR",
            error instanceof Error ? error.message : "failed to create semantic document",
          ),
        );
    }
  });

  router.put("/semantic/documents/:chunkId", (req: Request, res: Response) => {
    const chunkId = String(req.params["chunkId"] ?? "");
    if (!RAG_CHUNK_ID_RE.test(chunkId)) {
      res.status(400).json(dbToolError("INVALID_PARAMS", "invalid chunkId"));
      return;
    }
    const parsed = UpdateRagDocumentInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res
        .status(400)
        .json(dbToolError("INVALID_PARAMS", parsed.error.issues[0]?.message ?? "invalid payload"));
      return;
    }
    try {
      const updated = ctx.semanticStore.update(chunkId, parsed.data);
      res.status(200).json(updated);
    } catch (error) {
      if (error instanceof SemanticNotFoundError) {
        res.status(404).json(dbToolError("INVALID_PARAMS", error.message));
        return;
      }
      res
        .status(500)
        .json(
          dbToolError(
            "INTERNAL_ERROR",
            error instanceof Error ? error.message : "failed to update semantic document",
          ),
        );
    }
  });

  router.delete("/semantic/documents/:chunkId", (req: Request, res: Response) => {
    const chunkId = String(req.params["chunkId"] ?? "");
    if (!RAG_CHUNK_ID_RE.test(chunkId)) {
      res.status(400).json(dbToolError("INVALID_PARAMS", "invalid chunkId"));
      return;
    }
    try {
      const deleted = ctx.semanticStore.remove(chunkId);
      res.status(200).json(deleted);
    } catch (error) {
      if (error instanceof SemanticNotFoundError) {
        res.status(404).json(dbToolError("INVALID_PARAMS", error.message));
        return;
      }
      res
        .status(500)
        .json(
          dbToolError(
            "INTERNAL_ERROR",
            error instanceof Error ? error.message : "failed to delete semantic document",
          ),
        );
    }
  });

  router.post("/semantic/reindex", async (_req: Request, res: Response) => {
    let token: string;
    try {
      ({ token } = resolveDefaultClient(ctx.registry, ctx.env));
    } catch {
      res
        .status(500)
        .json(dbToolError("INTERNAL_ERROR", "client resolution failed at boot-checked config"));
      return;
    }
    try {
      const reindex = ctx.options.reindex ?? defaultReindex;
      const counts = await reindex({ token, mcpUrl: ctx.options.mcpUrl });
      ctx.semanticStore.markIndexed();
      res.status(200).json(counts);
    } catch (error) {
      res
        .status(500)
        .json(
          dbToolError(
            "INTERNAL_ERROR",
            error instanceof Error ? error.message : "semantic re-index failed",
          ),
        );
    }
  });

  return router;
}
