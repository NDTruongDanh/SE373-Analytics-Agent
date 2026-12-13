import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import {
  InMemoryAlertHistoryStore,
  runAnomalyRunner,
  loadSubscriptionsConfigFile,
  type AlertHistoryStore,
  type SendAlertTransport,
} from "@shared/agent";
import {
  ValidatedQueryExecutor,
  type McpToolCaller,
} from "@shared/agent/queryExecutor";
import {
  createLangSmithTracer,
  createSpanEmitter,
  flushLangSmith,
  type AgentSpanEmitter,
} from "@shared/agent/telemetry";
import { callMcpTool, type TracerRunConfig } from "../packages/agent/src/mcpClient.js";
import { createChatModel } from "../packages/agent/src/models/factory.js";
import { loadSkill } from "../packages/agent/src/skills/loader.js";
import {
  estimateCostUsd,
  modelFromMessage,
  usageFromMessage,
} from "../packages/agent/src/telemetry/usage.js";
import type { ChatModelLike } from "../packages/agent/src/alerts/drillDown.js";
import { AppStateStore } from "../apps/api/src/store/alertStore.js";

try {
  if (existsSync(".env")) {
    process.loadEnvFile?.();
  }
} catch {
}

function parseArgs(): {
  manual: boolean;
  date?: string;
  flushDigest: boolean;
  subscriptionId?: string;
  webhookUrl?: string;
  tracesDir: string;
} {
  const args = process.argv.slice(2);
  let manual = true;
  let date: string | undefined;
  let flushDigest = false;
  let subscriptionId: string | undefined;
  let webhookUrl = process.env.ALERT_WEBHOOK_URL?.trim() || undefined;
  let tracesDir = process.env.TRACES_DIR?.trim() || "traces";

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--manual") {
      manual = true;
    } else if (arg === "--date" && i + 1 < args.length) {
      date = args[++i];
    } else if (arg === "--flush-digest") {
      flushDigest = true;
    } else if (arg === "--subscription" && i + 1 < args.length) {
      subscriptionId = args[++i];
    } else if (arg === "--webhook-url" && i + 1 < args.length) {
      webhookUrl = args[++i];
    } else if (arg === "--traces-dir" && i + 1 < args.length) {
      tracesDir = args[++i] ?? tracesDir;
    } else if (arg === "--help" || arg === "-h") {
      console.log(`
Usage: pnpm alert:run [options]

Options:
  --manual                Run the anomaly detection workflow manually (default)
  --date <YYYY-MM-DD>     Target evaluation date (defaults to today)
  --flush-digest          Flush queued warning/info digests immediately
  --subscription <id>     Filter by specific subscription ID
  --webhook-url <url>     Override ALERT_WEBHOOK_URL for live HTTP delivery
  --traces-dir <dir>      Directory for JSONL traces (default: traces)
  --help, -h              Show this help message
`);
      process.exit(0);
    }
  }

  return { manual, date, flushDigest, subscriptionId, webhookUrl, tracesDir };
}

function createWebhookTransport(webhookUrl: string): SendAlertTransport {
  return async (alert, signal) => {
    try {
      const response = await fetch(webhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(alert),
        signal,
      });
      if (response.ok) {
        return { ok: true, status: response.status };
      }
      const body = await response.text().catch(() => "");
      return {
        ok: false,
        status: response.status,
        error: body ? body.slice(0, 200) : `HTTP ${response.status}`,
      };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  };
}

function createTracedSynthesisModel(
  emit: AgentSpanEmitter,
  callbacks?: unknown[],
  metadata?: Record<string, string>,
): ChatModelLike | undefined {
  if (!process.env.AGENT_MODEL_API_KEY) {
    return undefined;
  }
  const baseModel = createChatModel("synthesis");
  const baseRecord = baseModel as unknown as { model?: string; modelName?: string };
  const defaultModelId =
    baseRecord.model ?? baseRecord.modelName ?? process.env.AGENT_MODEL_ID_SYNTHESIS;

  const wrap = (target: ChatModelLike): ChatModelLike => ({
    invoke: async (messages, options) => {
      const startedAt = Date.now();
      const invokeOpts =
        callbacks && callbacks.length > 0
          ? { ...(options ?? {}), callbacks, metadata }
          : options;
      const response = await target.invoke(messages, invokeOpts);
      const usage = usageFromMessage(response);
      const modelId = modelFromMessage(response) ?? defaultModelId;
      const priced = estimateCostUsd(modelId, usage.inputTokens, usage.outputTokens);
      emit.emitLlmCall("drilldown_synthesis", {
        model: modelId,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        estimatedCostUsd: priced.estimatedCostUsd,
        pricingKnown: priced.pricingKnown,
        durationMs: Date.now() - startedAt,
      });
      return response;
    },
    bindTools: (tools) => {
      if (typeof target.bindTools === "function") {
        return wrap(target.bindTools(tools) as unknown as ChatModelLike);
      }
      return wrap(target);
    },
  });

  return wrap(baseModel as unknown as ChatModelLike);
}

function createMcpToolCaller(transport: TracerRunConfig): McpToolCaller {
  return {
    call: async (tool, args) => {
      const toolArgs = { ...args };
      delete toolArgs["runId"];
      delete toolArgs["userId"];
      const result = await callMcpTool(transport, tool, toolArgs);
      if (result.isError) {
        throw new Error(`MCP tool ${tool} error: ${result.text}`);
      }
      return JSON.parse(result.text) as unknown;
    },
  };
}

async function main(): Promise<void> {
  const { manual, date, flushDigest, subscriptionId, webhookUrl, tracesDir } = parseArgs();
  const targetDate = date ?? new Date().toISOString().slice(0, 10);

  console.log("=================================================");
  console.log("  SE373 Analytics Agent - Anomaly & Alert Runner ");
  console.log("=================================================");
  console.log(`Target Date: ${targetDate}`);
  console.log(`Manual Mode: ${manual}`);
  console.log(`Flush Digest: ${flushDigest}`);
  if (subscriptionId) {
    console.log(`Subscription Filter: ${subscriptionId}`);
  }
  if (webhookUrl) {
    console.log(`Webhook URL: ${webhookUrl}`);
  }
  console.log("-------------------------------------------------");

  try {
    const config = loadSubscriptionsConfigFile();
    console.log(`Loaded ${config.subscriptions.length} subscription(s) from config/subscriptions.yaml`);
  } catch (err) {
    console.warn(`Could not load subscriptions file: ${err instanceof Error ? err.message : String(err)}`);
  }

  const mcpPort = process.env.MCP_PORT ?? "8081";
  const mcpUrl = process.env.MCP_URL ?? `http://127.0.0.1:${mcpPort}/mcp`;
  const mcpToken = process.env.MCP_TOKEN_APP ?? process.env.MCP_TRACER_TOKEN ?? "dev-app-token";

  const runId = randomUUID();
  const userId = "alert-runner-cron";
  const threadId = `alert:${userId}:${runId}`;

  const emit = createSpanEmitter({
    runId,
    threadId,
    userId,
    tracesDir,
  });

  loadSkill("anomaly-alert", {
    skillsDir: path.join(process.cwd(), "skills"),
    emit,
  });

  const langsmithTracer = createLangSmithTracer();
  const callbacks = langsmithTracer ? [langsmithTracer] : undefined;
  const synthesisModel = createTracedSynthesisModel(emit, callbacks, { runId, threadId, userId });

  const transport: TracerRunConfig = {
    mcpUrl,
    token: mcpToken,
    runId,
    userId,
  };

  const mcpCaller = createMcpToolCaller(transport);

  // Alert time-series and drill-down queries provide deterministic initialSql and must never invoke an LLM.
  const queryExecutor = new ValidatedQueryExecutor({
    model: {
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
    },
    mcp: mcpCaller,
    emitSpan: (event) =>
      emit({
        node: event.node,
        type: event.type,
        durationMs: event.durationMs ?? 0,
        payload: event.payload,
        attempt: event.attempt,
      }),
  });

  const harnessConn = process.env.HARNESS_STATE_DATABASE_URL;
  let durableStore: AppStateStore | undefined;
  let historyStore: AlertHistoryStore;

  if (harnessConn) {
    try {
      durableStore = new AppStateStore(harnessConn);
      historyStore = durableStore;
      console.log("Using durable AppStateStore (app_state.alert_history)");
    } catch (e) {
      console.warn("Could not instantiate AppStateStore, falling back to InMemoryAlertHistoryStore:", e);
      historyStore = new InMemoryAlertHistoryStore();
    }
  } else {
    console.log("HARNESS_STATE_DATABASE_URL not set; using InMemoryAlertHistoryStore");
    historyStore = new InMemoryAlertHistoryStore();
  }

  let runStatus: "ok" | "error" = "ok";
  try {
    const startedAt = Date.now();
    const result = await runAnomalyRunner({
      targetDate,
      manual,
      flushDigest,
      subscriptionId,
      queryExecutor,
      queryPrincipal: {
        runId,
        userId,
      },
      historyStore,
      model: synthesisModel,
      dispatcherOptions: webhookUrl
        ? { transport: createWebhookTransport(webhookUrl) }
        : undefined,
      logger: (msg, meta) => {
        console.log(`[ALERT] ${msg}`, meta ?? "");
        const isError =
          msg.includes("ALERT_QUEUED") ||
          msg.includes("PII_BLOCKED") ||
          msg.includes("failed");
        emit({
          node: "alert_dispatcher",
          type: isError ? "error" : "node_done",
          durationMs: 0,
          payload: {
            message: msg,
            ...(meta ?? {}),
          },
        });
      },
    });

    for (const slice of result.sliceResults) {
      emit({
        node: "anomaly_detector",
        type: "node_done",
        durationMs: 0,
        payload: {
          subscriptionId: slice.subscriptionId,
          metric: slice.metricId,
          ...(slice.sliceValue ? { sliceValue: slice.sliceValue } : {}),
          status: slice.status,
          isAnomaly: slice.isAnomaly,
          severity: slice.severity,
          zScore: slice.anomaly?.zScore ?? null,
          wowPercent: slice.anomaly?.wowPercent ?? null,
        },
      });
      if (slice.dispatchResult) {
        emit({
          node: "send_alert",
          type: slice.dispatchResult.reason === "RETRY_EXHAUSTED" ? "error" : "node_done",
          durationMs: 0,
          payload: {
            subscriptionId: slice.subscriptionId,
            sent: slice.dispatchResult.sent,
            queued: slice.dispatchResult.queued ?? false,
            skippedDuplicate: slice.dispatchResult.skippedDuplicate ?? false,
            blocked: slice.dispatchResult.blocked ?? false,
            attempts: slice.dispatchResult.attempts ?? 0,
            reason: slice.dispatchResult.reason,
            fingerprint: slice.dispatchResult.fingerprint,
          },
        });
      }
    }

    if (result.failures.length > 0) {
      runStatus = "error";
    }
    emit({
      node: "anomaly_runner",
      type: "node_done",
      durationMs: Date.now() - startedAt,
      payload: {
        targetDate: result.date,
        anomaliesDetected: result.anomaliesDetected,
        alertsSent: result.alertsSent,
        alertsQueued: result.alertsQueued,
        alertsSkippedDuplicate: result.alertsSkippedDuplicate,
        alertsBlocked: result.alertsBlocked,
        failures: result.failures.length,
      },
    });

    console.log("\n================ Run Summary ================");
    console.log(`Run ID:                 ${runId}`);
    console.log(`Trace File:             ${path.join(tracesDir, `${runId}.jsonl`)}`);
    console.log(`Total Subscriptions:    ${result.totalSubscriptions}`);
    console.log(`Evaluated:              ${result.evaluatedSubscriptions}`);
    console.log(`Anomalies Detected:     ${result.anomaliesDetected}`);
    console.log(`Alerts Sent:            ${result.alertsSent}`);
    console.log(`Alerts Queued:          ${result.alertsQueued}`);
    console.log(`Alerts Deduplicated:    ${result.alertsSkippedDuplicate}`);
    console.log(`Alerts Blocked (PII):   ${result.alertsBlocked}`);
    console.log(`Failures:               ${result.failures.length}`);

    if (flushDigest) {
      console.log(`Flushed Digest:         ${result.flushedDigestCount ?? 0}`);
    }

    if (result.sliceResults.length > 0) {
      console.log("\n---------------- Slices ----------------");
      for (const slice of result.sliceResults) {
        const icon = slice.isAnomaly ? "⚠️" : "✓";
        const label = slice.sliceValue
          ? `${slice.subscriptionId}:${slice.sliceValue}`
          : slice.subscriptionId;
        console.log(
          `${icon} [${label}] ${slice.metricId} -> ${slice.status} (Severity: ${slice.severity})`,
        );
        if (slice.alert) {
          console.log(`   Metric:        ${slice.alert.metric}`);
          console.log(`   CurrentValue:  ${slice.alert.currentValue}`);
          console.log(`   ExpectedValue: ${slice.alert.expectedValue}`);
          console.log(`   Deviation:     ${slice.alert.deviation}`);
          console.log(`   Segment:       ${slice.alert.drilldownSegment}`);
          console.log(`   SQL:           ${slice.alert.evidenceSql}`);
          if (slice.alert.message) {
            console.log(`   Message:       ${slice.alert.message}`);
          }
        } else if (slice.drillDown) {
          console.log(`   Segment: ${slice.drillDown.drilldownSegment}`);
          console.log(`   SQL:     ${slice.drillDown.evidenceSql}`);
        }
        if (slice.dispatchResult) {
          console.log(
            `   Dispatch:      sent=${slice.dispatchResult.sent} queued=${Boolean(slice.dispatchResult.queued)} skippedDuplicate=${Boolean(slice.dispatchResult.skippedDuplicate)} blocked=${Boolean(slice.dispatchResult.blocked)}`,
          );
        }
      }
    }

    console.log("=============================================\n");
  } catch (err) {
    runStatus = "error";
    emit({
      node: "anomaly_runner",
      type: "error",
      durationMs: 0,
      payload: {
        error: err instanceof Error ? err.message : String(err),
      },
    });
    throw err;
  } finally {
    emit.emitRunDone(runStatus);
    await flushLangSmith().catch(() => {});
    if (durableStore) {
      await durableStore.close().catch(() => {});
    }
  }
}

main().catch((err) => {
  console.error("Fatal runner error:", err);
  process.exit(1);
});
