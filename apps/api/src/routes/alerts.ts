import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { Router, type Request, type Response } from "express";
import {
  AlertDateSchema,
  createTracedAlertSynthesisModel,
  InMemoryAlertHistoryStore,
  JsonlDigestQueue,
  runAnomalyRunner,
} from "@shared/agent/alerts";
import {
  callMcpTool,
  ValidatedQueryExecutor,
  type McpToolCaller,
} from "@shared/agent/queryExecutor";
import {
  createLangSmithTracer,
  createSpanEmitter,
  flushLangSmith,
  type AgentSpanEmitter,
} from "@shared/agent/telemetry";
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

function todayDateString(): string {
  return new Date().toISOString().slice(0, 10);
}

const MAX_RECENT_ALERT_DAYS = 10;
const MAX_ACTIVE_DATES_TO_SCAN = 30;
const MAX_DAILY_CACHE_ENTRIES = 90;
const CACHE_TTL_MS = 30 * 60_000;

export interface RecentAlertDay {
  date: string;
  count: number;
  alerts: NonNullable<AlertRunResult["alerts"]>;
  updatedAt: string;
}

interface DailyCacheEntry {
  value: AlertRunResult;
  expiresAt: number;
}

interface RecentCacheEntry {
  days: RecentAlertDay[];
  checkedAt: string;
  expiresAt: number;
}

function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + deltaDays));
  return dt.toISOString().slice(0, 10);
}

export function createAlertsRouter(ctx: AppContext): Router {
  const router = Router();
  const fallbackHistoryStore = new InMemoryAlertHistoryStore();
  const dailyCache = new Map<string, DailyCacheEntry>();
  const inFlightDaily = new Map<string, Promise<AlertRunResult>>();
  let recentCache: RecentCacheEntry | null = null;
  let inFlightRecent: Promise<{ days: RecentAlertDay[]; checkedAt: string }> | null = null;

  function getCachedDaily(date: string): AlertRunResult | undefined {
    const entry = dailyCache.get(date);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      dailyCache.delete(date);
      return undefined;
    }
    dailyCache.delete(date);
    dailyCache.set(date, entry);
    return entry.value;
  }

  function setCachedDaily(date: string, value: AlertRunResult): void {
    if (dailyCache.has(date)) {
      dailyCache.delete(date);
    } else if (dailyCache.size >= MAX_DAILY_CACHE_ENTRIES) {
      const oldestKey = dailyCache.keys().next().value;
      if (oldestKey !== undefined) {
        dailyCache.delete(oldestKey);
      }
    }
    dailyCache.set(date, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  }

  function createScannableExecutor(
    token: string,
    runId: string,
    userId: string,
    emit?: AgentSpanEmitter,
  ): {
    mcpCaller: McpToolCaller;
    queryExecutor: ValidatedQueryExecutor;
  } {
    const mcpCaller: McpToolCaller = {
      call: async (tool, args) => {
        const toolArgs = { ...args };
        delete toolArgs["runId"];
        delete toolArgs["userId"];
        const result = await callMcpTool(
          { mcpUrl: ctx.options.mcpUrl, token, runId, userId },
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
      ...(emit
        ? {
            emitSpan: (event) =>
              emit({
                node: event.node,
                type: event.type,
                durationMs: event.durationMs ?? 0,
                payload: event.payload,
                attempt: event.attempt,
              }),
          }
        : {}),
    });
    return { mcpCaller, queryExecutor };
  }

  async function executeAlertRun(options: {
    targetDate?: string;
    flushDigest: boolean;
    subscriptionId?: string;
    manual: boolean;
  }): Promise<AlertRunResult> {
    const { principal, token } = resolveDefaultClient(ctx.registry, ctx.env);

    if (ctx.options.runAlerts) {
      const summary = await ctx.options.runAlerts({
        ...(options.targetDate ? { targetDate: options.targetDate } : {}),
        flushDigest: options.flushDigest,
        ...(options.subscriptionId ? { subscriptionId: options.subscriptionId } : {}),
      });
      return {
        ...summary,
        date: summary.date ?? options.targetDate ?? todayDateString(),
        checkedAt: summary.checkedAt ?? new Date().toISOString(),
      };
    }

    const runId = randomUUID();
    const threadId = `alert:${principal.userId}:${runId}`;
    mkdirSync(ctx.tracesDir, { recursive: true });
    const emit = createSpanEmitter({
      runId,
      threadId,
      userId: principal.userId,
      tracesDir: ctx.tracesDir,
    });
    const langsmithTracer = createLangSmithTracer({
      runId,
      threadId,
      userId: principal.userId,
    });
    const callbacks = langsmithTracer ? [langsmithTracer] : undefined;
    const synthesisModel = createTracedAlertSynthesisModel(emit, callbacks);
    const { queryExecutor } = createScannableExecutor(token, runId, principal.userId, emit);

    const digestQueue = new JsonlDigestQueue(
      path.join(ctx.tracesDir, "pending_alert_digests.jsonl"),
    );

    let runStatus: "ok" | "error" = "ok";
    try {
      const result = await runAnomalyRunner({
        ...(options.targetDate ? { targetDate: options.targetDate } : {}),
        manual: options.manual,
        flushDigest: options.flushDigest,
        ...(options.subscriptionId ? { subscriptionId: options.subscriptionId } : {}),
        queryExecutor,
        queryPrincipal: { runId, userId: principal.userId },
        historyStore: ctx.options.store ?? fallbackHistoryStore,
        digestQueue,
        ...(synthesisModel ? { model: synthesisModel } : {}),
      });

      if (result.failures.length > 0) {
        runStatus = "error";
      }

      return {
        date: result.date,
        checkedAt: new Date().toISOString(),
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
    } catch (err) {
      runStatus = "error";
      throw err;
    } finally {
      emit.emitRunDone(runStatus);
      await flushLangSmith().catch(() => {});
    }
  }

  async function fetchCandidateDates(anchorDate: string): Promise<string[]> {
    if (ctx.options.runAlerts) {
      const dates: string[] = [];
      for (let i = 0; i < 30; i += 1) {
        dates.push(shiftIsoDate(anchorDate, -i));
      }
      return dates;
    }

    try {
      const { principal, token } = resolveDefaultClient(ctx.registry, ctx.env);
      const runId = randomUUID();
      const { queryExecutor } = createScannableExecutor(token, runId, principal.userId);
      const execResult = await queryExecutor.run({
        question: "List recent active order dates",
        initialSql:
          `SELECT DISTINCT (purchase_date AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS d ` +
          `FROM orders WHERE purchase_date IS NOT NULL ORDER BY d DESC LIMIT ${MAX_ACTIVE_DATES_TO_SCAN}`,
        candidateTables: ["orders"],
        principal: { runId, userId: principal.userId },
      });
      if (execResult.status === "ok" && Array.isArray(execResult.rows)) {
        const dates = execResult.rows
          .map((row) => (typeof row["d"] === "string" ? row["d"].trim() : ""))
          .filter((d) => AlertDateSchema.safeParse(d).success);
        if (dates.length > 0) return dates;
      }
    } catch {
    }

    return [anchorDate];
  }

  async function getCachedOrRunDate(targetDate: string): Promise<AlertRunResult> {
    const cached = getCachedDaily(targetDate);
    if (cached) return cached;

    let pending = inFlightDaily.get(targetDate);
    if (!pending) {
      pending = executeAlertRun({
        targetDate,
        flushDigest: false,
        manual: false,
      }).finally(() => {
        inFlightDaily.delete(targetDate);
      });
      inFlightDaily.set(targetDate, pending);
    }
    const summary = await pending;
    setCachedDaily(targetDate, summary);
    return summary;
  }

  router.get("/alerts/recent", async (req: Request, res: Response) => {
    const rawAnchor = req.query["anchorDate"];
    let anchorDate = todayDateString();
    if (typeof rawAnchor === "string" && rawAnchor.trim().length > 0) {
      if (!AlertDateSchema.safeParse(rawAnchor.trim()).success) {
        res.status(400).json(dbToolError("INVALID_PARAMS", "anchorDate must be YYYY-MM-DD"));
        return;
      }
      anchorDate = rawAnchor.trim();
    }

    const forceRefresh = req.query["refresh"] === "1" || req.query["refresh"] === "true";
    if (!forceRefresh && recentCache && recentCache.expiresAt > Date.now()) {
      res.status(200).json({ days: recentCache.days, checkedAt: recentCache.checkedAt });
      return;
    }

    try {
      if (!inFlightRecent) {
        inFlightRecent = (async () => {
          const candidates = await fetchCandidateDates(anchorDate);
          const found: RecentAlertDay[] = [];
          for (const date of candidates) {
            const summary = await getCachedOrRunDate(date);
            const alerts = summary.alerts ?? [];
            const count = alerts.length > 0 ? alerts.length : summary.anomaliesDetected;
            if (count > 0) {
              found.push({
                date: summary.date ?? date,
                count,
                alerts,
                updatedAt: summary.checkedAt ?? new Date().toISOString(),
              });
              if (found.length >= MAX_RECENT_ALERT_DAYS) {
                break;
              }
            }
          }
          const checkedAt = new Date().toISOString();
          recentCache = {
            days: found,
            checkedAt,
            expiresAt: Date.now() + CACHE_TTL_MS,
          };
          return { days: found, checkedAt };
        })().finally(() => {
          inFlightRecent = null;
        });
      }

      const payload = await inFlightRecent;
      res.status(200).json(payload);
    } catch (error) {
      res
        .status(500)
        .json(
          dbToolError(
            "INTERNAL_ERROR",
            error instanceof Error ? error.message : "recent alerts check failed",
          ),
        );
    }
  });

  router.get("/alerts/daily", async (req: Request, res: Response) => {
    const rawDate = req.query["date"];
    let targetDate = todayDateString();
    if (typeof rawDate === "string" && rawDate.trim().length > 0) {
      if (!AlertDateSchema.safeParse(rawDate.trim()).success) {
        res.status(400).json(dbToolError("INVALID_PARAMS", "date must be YYYY-MM-DD"));
        return;
      }
      targetDate = rawDate.trim();
    }

    const forceRefresh = req.query["refresh"] === "1" || req.query["refresh"] === "true";
    if (!forceRefresh) {
      const cached = getCachedDaily(targetDate);
      if (cached) {
        res.status(200).json(cached);
        return;
      }
    }

    try {
      let pending = inFlightDaily.get(targetDate);
      if (!pending) {
        pending = executeAlertRun({
          targetDate,
          flushDigest: false,
          manual: false,
        }).finally(() => {
          inFlightDaily.delete(targetDate);
        });
        inFlightDaily.set(targetDate, pending);
      }

      const summary = await pending;
      setCachedDaily(targetDate, summary);
      res.status(200).json(summary);
    } catch (error) {
      res
        .status(500)
        .json(
          dbToolError(
            "INTERNAL_ERROR",
            error instanceof Error ? error.message : "daily alert check failed",
          ),
        );
    }
  });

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

    try {
      resolveDefaultClient(ctx.registry, ctx.env);
    } catch {
      res
        .status(500)
        .json(dbToolError("INTERNAL_ERROR", "client resolution failed at boot-checked config"));
      return;
    }

    try {
      const summary = await executeAlertRun({
        ...(targetDate ? { targetDate } : {}),
        flushDigest,
        ...(subscriptionId ? { subscriptionId } : {}),
        manual: true,
      });
      if (summary.date && !subscriptionId) {
        setCachedDaily(summary.date, summary);
        recentCache = null;
      }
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
