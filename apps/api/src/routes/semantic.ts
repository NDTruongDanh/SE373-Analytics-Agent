import { Router, type Request, type Response } from "express";
import { dbToolError } from "@shared/contracts";
import { resolveDefaultClient } from "../principals.js";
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
