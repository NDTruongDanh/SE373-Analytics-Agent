import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { Router, type Request, type Response } from "express";
import { callMcpTool } from "@shared/agent";
import {
  AlertDateSchema,
  InMemoryAlertHistoryStore,
  JsonlDigestQueue,
  runAnomalyRunner,
} from "@shared/agent/alerts";
import { ValidatedQueryExecutor, type McpToolCaller } from "@shared/agent/queryExecutor";
import { dbToolError } from "@shared/contracts";
import { resolveDefaultClient } from "../principals.js";
import type { AlertRunResult, AppContext } from "../types.js";

function createDeterministicAlertModel(): ValidatedQueryExecutor["model"] {
  return {
    invoke: async () => {
      throw new Error("Unexpected LLM invocation in deterministic alert query execution");
    },
    async *stream() {
      throw new Error("Unexpected LLM invocation in deterministic alert query execution");
    },
    withStructuredOutput: () => ({
      invoke: async () => {
        throw new Error("Unexpected LLM invocation in deterministic alert query execution");
      },
    }),
  } as unknown as ValidatedQueryExecutor["model"];
}

export function createAlertsRouter(ctx: AppContext): Router {
  const router = Router();
  const fallbackHistoryStore = new InMemoryAlertHistoryStore();

  router.post("/alerts/run", async (req: Request, res: Response) => {
    const body = (req.body && typeof req.body === "object" && !Array.isArray(req.body)
      ? req.body
      : {}) as Record<string, unknown>;

    const rawDate = body["targetDate"];
    let targetDate: string | undefined;
    if (rawDate !== undefined && rawDate !== "") {
      if (typeof rawDate !== "string" || !AlertDateSchema.safeParse(rawDate.trim()).success) {
        res.status(400).json(dbToolError("INVALID_PARAMS", "targetDate must be YYYY-MM-DD"));
        return;
      }
      targetDate = rawDate.trim();
    }

    const rawFlush = body["flushDigest"];
    if (rawFlush !== undefined && typeof rawFlush !== "boolean") {
      res.status(400).json(dbToolError("INVALID_PARAMS", "flushDigest must be a boolean"));
      return;
    }
    const flushDigest = rawFlush === true;

    const rawSubscriptionId = body["subscriptionId"];
    let subscriptionId: string | undefined;
    if (rawSubscriptionId !== undefined && rawSubscriptionId !== "") {
      if (typeof rawSubscriptionId !== "string" || rawSubscriptionId.trim().length === 0) {
        res
          .status(400)
          .json(dbToolError("INVALID_PARAMS", "subscriptionId must be a non-empty string"));
        return;
      }
      subscriptionId = rawSubscriptionId.trim();
    }

    let principal: ReturnType<typeof resolveDefaultClient>["principal"];
    let token: string;
    try {
      ({ principal, token } = resolveDefaultClient(ctx.registry, ctx.env));
    } catch {
      res
        .status(500)
        .json(dbToolError("INTERNAL_ERROR", "client resolution failed at boot-checked config"));
      return;
    }

    try {
      if (ctx.options.runAlerts) {
        const summary = await ctx.options.runAlerts({
          ...(targetDate ? { targetDate } : {}),
          flushDigest,
          ...(subscriptionId ? { subscriptionId } : {}),
        });
        res.status(200).json(summary);
        return;
      }

      const runId = randomUUID();
      const mcpCaller: McpToolCaller = {
        call: async (tool, args) => {
          const toolArgs = { ...args };
          delete toolArgs["runId"];
          delete toolArgs["userId"];
          const result = await callMcpTool(
            { mcpUrl: ctx.options.mcpUrl, token, runId, userId: principal.userId },
            tool,
            toolArgs,
          );
          if (result.isError) {
            throw new Error(`MCP tool ${tool} error: ${result.text}`);
          }
          return JSON.parse(result.text) as unknown;
        },
      };

      const queryExecutor = new ValidatedQueryExecutor({
        model: createDeterministicAlertModel(),
        mcp: mcpCaller,
      });

      mkdirSync(ctx.tracesDir, { recursive: true });
      const digestQueue = new JsonlDigestQueue(
        path.join(ctx.tracesDir, "pending_alert_digests.jsonl"),
      );

      const result = await runAnomalyRunner({
        ...(targetDate ? { targetDate } : {}),
        manual: true,
        flushDigest,
        ...(subscriptionId ? { subscriptionId } : {}),
        queryExecutor,
        queryPrincipal: { runId, userId: principal.userId },
        historyStore: ctx.options.store ?? fallbackHistoryStore,
        digestQueue,
      });

      const summary: AlertRunResult = {
        date: result.date,
        totalSubscriptions: result.totalSubscriptions,
        evaluatedSubscriptions: result.evaluatedSubscriptions,
        anomaliesDetected: result.anomaliesDetected,
        alertsSent: result.alertsSent,
        alertsQueued: result.alertsQueued,
        alertsSkippedDuplicate: result.alertsSkippedDuplicate,
        alertsBlocked: result.alertsBlocked,
        ...(result.flushedDigestCount !== undefined
          ? { flushedDigestCount: result.flushedDigestCount }
          : {}),
        alerts: result.sliceResults.flatMap((slice) => (slice.alert ? [slice.alert] : [])),
      };

      res.status(200).json(summary);
    } catch (error) {
      res
        .status(500)
        .json(
          dbToolError(
            "INTERNAL_ERROR",
            error instanceof Error ? error.message : "alert run failed",
          ),
        );
    }
  });

  return router;
}
