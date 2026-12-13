import { Router, type Request, type Response } from "express";
import { Command } from "@langchain/langgraph";
import {
  compactTurnCheckpoint,
  validateRcaPlanEdit,
  createVizCancelledError,
  RCA_ROUTE,
  TEXT_TO_SQL_ROUTE,
  type AgentState,
} from "@shared/agent";
import {
  buildLangSmithRunConfig,
  createLangSmithTracer,
  createSpanEmitter,
  flushLangSmith,
} from "@shared/agent/telemetry";
import { AnalysisPlanSchema, dbToolError } from "@shared/contracts";
import { SSE_HEADERS } from "../middleware/security.js";
import {
  approvalDecision,
  interruptedOf,
  readLastApprovalRequest,
} from "../runtime/approvals.js";
import {
  buildResumeInvokeOptions,
  buildRunGraph,
  configurableForRun,
  emitInterruptWaiting,
  hasRcaCrashProgress,
  isRecord,
  LANGSMITH_FLUSH_TIMEOUT_MS,
  readBaseCheckpointId,
  readCheckpointId,
  resolveYoloInterrupts,
  streamCompletion,
  toFailedSseData,
} from "../runtime/execution.js";
import { rehydrateRun } from "../runtime/rehydrate.js";
import { emitSseEvent } from "../sse.js";
import type { AppContext } from "../types.js";

export function createRunsRouter(ctx: AppContext): Router {
  const router = Router();

  router.post("/runs/:runId/resume", async (req: Request, res: Response) => {
    const runId = req.params["runId"];
    if (typeof runId !== "string" || runId.length === 0) {
      res.status(404).json(dbToolError("INVALID_PARAMS", "unknown runId ''"));
      return;
    }
    if (
      !isRecord(req.body) ||
      !("value" in req.body) ||
      req.body["value"] === undefined ||
      req.body["value"] === null
    ) {
      res.status(400).json(dbToolError("INVALID_PARAMS", "resume body must carry a value"));
      return;
    }
    const checkpointId = req.body["checkpointId"];
    if (typeof checkpointId !== "string" || checkpointId.length === 0) {
      res.status(400).json(dbToolError("INVALID_PARAMS", "resume body must carry a non-empty checkpointId"));
      return;
    }
    const stored =
      ctx.runs.get(runId) ??
      rehydrateRun(runId, ctx.registry, ctx.env, ctx.options.mcpUrl, ctx.tracesDir);
    if (!stored) {
      res.status(404).json(dbToolError("INVALID_PARAMS", `unknown runId '${runId}'`));
      return;
    }
    if (!ctx.runs.has(runId)) ctx.runs.set(runId, stored);

    const claimedUserId =
      typeof req.body["userId"] === "string" && req.body["userId"].trim().length > 0
        ? req.body["userId"].trim()
        : typeof req.header("x-user-id") === "string" && req.header("x-user-id")!.trim().length > 0
          ? req.header("x-user-id")!.trim()
          : undefined;
    if (claimedUserId !== undefined && claimedUserId !== stored.userId) {
      res.status(403).json(
        dbToolError(
          "SCOPE_DENIED",
          "only the user who initiated this run may approve or resume it",
        ),
      );
      return;
    }

    let lock: Awaited<ReturnType<AppContext["acquireThreadLock"]>>;
    try {
      lock = await ctx.acquireThreadLock(stored.threadId);
    } catch {
      res.status(500).json(dbToolError("INTERNAL_ERROR", "failed to acquire thread lock"));
      return;
    }
    if (!lock.acquired) {
      res.status(409).json({
        code: "CONFLICT",
        message: `thread '${stored.threadId}' is already locked by an active operation`,
      });
      return;
    }

    let emit: ReturnType<typeof createSpanEmitter> | undefined;
    const vizAbort = new AbortController();
    ctx.vizAbortControllers.set(runId, vizAbort);
    const onClose = () => {
      if (!res.writableEnded) {
        vizAbort.abort(createVizCancelledError());
      }
    };
    res.on("close", onClose);
    try {
      const built = buildRunGraph(ctx.options, stored, runId, res, vizAbort.signal);
      emit = built.emit;
      const graph = built.graph;
      const saved = await graph.getState({ configurable: configurableForRun(stored, runId) });
      const activeInterrupts = Array.isArray(saved.tasks)
        ? saved.tasks.flatMap((task) => Array.isArray(task.interrupts) ? task.interrupts : [])
        : [];
      if (activeInterrupts.length === 0) {
        res.status(409).json({
          code: "CONFLICT",
          message: "thread has no active interrupt to resume",
        });
        return;
      }
      const activeCheckpointId = await readCheckpointId(ctx.options.checkpointer, stored.threadId);
      if (activeCheckpointId !== checkpointId) {
        const baseCheckpointId = await readBaseCheckpointId(ctx.options.checkpointer, stored.threadId);
        const crashRecoveryAllowed =
          baseCheckpointId !== undefined &&
          checkpointId === baseCheckpointId &&
          (await hasRcaCrashProgress(ctx.options.checkpointer, stored.threadId));
        if (!crashRecoveryAllowed) {
          res.status(409).json({
            code: "CONFLICT",
            message: "stale checkpointId: checkpoint does not match active interrupt",
          });
          return;
        }
      }
      const rcaInterrupt = activeInterrupts.map((entry) => entry.value).find(
        (value) => isRecord(value) && value["action"] === "review_analysis_plan",
      );
      if (isRecord(rcaInterrupt)) {
        const plan = AnalysisPlanSchema.safeParse(rcaInterrupt["currentPlan"] ?? rcaInterrupt["plan"]);
        if (!plan.success) {
          res.status(409).json({ code: "CONFLICT", message: "Kế hoạch UC-05 đang chờ duyệt không hợp lệ." });
          return;
        }
        const edit = validateRcaPlanEdit(plan.data, req.body["value"]);
        if (!edit.ok) {
          res.status(400).json(dbToolError("INVALID_PARAMS", edit.message));
          return;
        }
      }

      res.writeHead(200, { ...SSE_HEADERS, "x-run-id": runId });
      emitSseEvent(res, "intent_parsed", { runId, threadId: stored.threadId, node: "understand", data: { phase: "resuming" } });

      const savedRoute = (saved.values as Partial<AgentState> | undefined)?.route;
      const tracer = createLangSmithTracer(ctx.env);
      const ls = tracer
        ? buildLangSmithRunConfig(tracer, {
            runId,
            threadId: stored.threadId,
            userId: stored.userId,
            route: savedRoute === RCA_ROUTE ? RCA_ROUTE : TEXT_TO_SQL_ROUTE,
            maskedColumns: [],
          })
        : undefined;
      const lastApproval = readLastApprovalRequest(stored.tracesDir, runId);
      const verdict = approvalDecision(req.body["value"]);
      emit({
        node: "answer",
        type: "approval_decided",
        durationMs: 0,
        attempt: 0,
        payload: {
          kind: lastApproval?.kind ?? "approval",
          checkpointId,
          decision: verdict.decision,
          mode: stored.approvalMode,
          reviewer: stored.userId,
          waitedMs: lastApproval
            ? Math.max(0, Date.now() - lastApproval.tsMs)
            : 0,
          valueLength: verdict.valueLength,
        },
      });
      const invokeConfig = buildResumeInvokeOptions({ langsmith: ls, run: stored, runId });
      let out = (await graph.invoke(new Command({ resume: req.body["value"] }), invokeConfig)) as AgentState;
      out = await resolveYoloInterrupts({
        graph,
        checkpointer: ctx.options.checkpointer,
        emit,
        langsmith: ls,
        run: stored,
        runId,
        out,
      });
      const resumeInterrupts = interruptedOf(out);
      if (resumeInterrupts?.length) {
        await emitInterruptWaiting({
          checkpointer: ctx.options.checkpointer,
          res,
          emit,
          runId,
          threadId: stored.threadId,
          interrupts: resumeInterrupts,
          out,
        });
        return;
      }
      streamCompletion(res, runId, stored.threadId, out);
      try {
        await compactTurnCheckpoint(graph, invokeConfig);
      } catch {
        emit({ node: "answer", type: "checkpoint_compaction_failed", durationMs: 0 });
      }
      emit.emitRunDone(out.status);
    } catch (error) {
      emit?.emitRunDone("error");
      if (!res.headersSent) {
        res.status(500).json(dbToolError("INTERNAL_ERROR", "failed to resume run"));
      } else {
        emitSseEvent(res, "failed", {
          runId,
          threadId: stored.threadId,
          node: "answer",
          data: toFailedSseData(error, "unknown resume failure"),
        });
      }
    } finally {
      res.off("close", onClose);
      if (ctx.vizAbortControllers.get(runId) === vizAbort) {
        ctx.vizAbortControllers.delete(runId);
      }
      await lock.release();
      if (res.headersSent) {
        res.end();
      }
      void flushLangSmith({ timeoutMs: LANGSMITH_FLUSH_TIMEOUT_MS });
    }
  });

  router.post("/runs/:runId/cancel-viz", (req: Request, res: Response) => {
    const runId = req.params["runId"];
    if (typeof runId !== "string" || runId.length === 0) {
      res.status(404).json(dbToolError("INVALID_PARAMS", "unknown runId ''"));
      return;
    }
    const stored =
      ctx.runs.get(runId) ??
      rehydrateRun(runId, ctx.registry, ctx.env, ctx.options.mcpUrl, ctx.tracesDir);
    if (!stored) {
      res.status(404).json(dbToolError("INVALID_PARAMS", `unknown runId '${runId}'`));
      return;
    }
    if (!ctx.runs.has(runId)) ctx.runs.set(runId, stored);

    const claimedUserId =
      typeof req.body?.["userId"] === "string" && req.body["userId"].trim().length > 0
        ? req.body["userId"].trim()
        : typeof req.header("x-user-id") === "string" && req.header("x-user-id")!.trim().length > 0
          ? req.header("x-user-id")!.trim()
          : undefined;
    if (claimedUserId !== undefined && claimedUserId !== stored.userId) {
      res.status(403).json(
        dbToolError(
          "SCOPE_DENIED",
          "only the user who initiated this run may cancel its visualization",
        ),
      );
      return;
    }

    const controller = ctx.vizAbortControllers.get(runId);
    const active = controller !== undefined && !controller.signal.aborted;
    if (active) {
      controller.abort(createVizCancelledError());
    }
    res.status(200).json({ ok: true, runId, cancelled: active });
  });

  return router;
}
