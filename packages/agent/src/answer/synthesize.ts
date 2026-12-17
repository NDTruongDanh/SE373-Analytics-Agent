import { redactPII } from "@shared/access-policy";
import { InsightReportSchema } from "@shared/contracts";
import { BUDGET_LIMITS } from "../constants.js";
import { createChatModel } from "../models/factory.js";
import { isCompiledQuarterlyCategoryMom } from "../queryExecutor/quarterlyCategoryMom.js";
import { isCompiledQuarterlyTopProvince } from "../queryExecutor/quarterlyTopProvince.js";
import {
  budgetTripReasonFromError,
  checkBudget,
  estimateTokens,
  formatBudgetTripTemplate,
  recordLlmCall,
  type BudgetState,
  type BudgetTripReason,
} from "../queryExecutor/budgets.js";
import {
  invokeJsonWithUsage,
  promptText,
  unaccountedUsage,
  type PlainJsonModelLike,
} from "../telemetry/usage.js";
import { finalizeTurnMemory } from "../multiTurn.js";
import { deriveCitations, parseCitationHeader } from "../validators/citationValidator.js";
import { emitAnswerChunks, IncrementalClaimsExtractor } from "./stream.js";
import {
  buildColumnLabelMap,
  displayCellLabel,
  displayColumnLabel,
  formatVietnameseNumber,
  isRedundantIdColumn,
} from "../presentation/vietnameseLabels.js";
import {
  AnswerClaimSchema,
  AnswerDraftSchema,
  buildAnswerPromptMessages,
  buildAnswerRepairPromptMessages,
  prepareAnswerRows,
  verifyAnswerDraftDetailed,
  verifySingleAnswerClaim,
  type AnswerClaimFailure,
  type AnswerDraft,
  type AnswerDraftVerification,
} from "./grounding.js";
import { isCaveatClaim, isNegativeMovementClaim } from "../validators/claimValidator.js";
import type {
  AgentState,
  AgentStatus,
  AgentUpdate,
  RootRuntime,
  SynthesizeFn,
} from "../state.js";
import { cappedLimit } from "../subgraphs/uc03/limitCap.js";
import {
  buildDeterministicRcaNarrative,
  rewriteRcaNarrativeWithLlm,
} from "./rcaNarrative.js";
import {
  formatDeterministicDefinitionAnswer,
  selectDefinitionChunks,
  synthesizeDefinitionAnswerWithLlm,
} from "./definitionAnswer.js";

export const ANSWER_PREVIEW_ROWS = 5;

const RAW_SQL_ERROR = /\b(?:SELECT\b[\s\S]{1,500}?\bFROM\b|INSERT\s+INTO\b|UPDATE\s+\S+\s+SET\b|DELETE\s+FROM\b|WITH\s+\w+\s+AS\b)|\bat\s+\S+\s+\(/i;

const STATUS_FALLBACK_MESSAGES: Record<AgentStatus, string> = {
  ok: "Không có kết quả đã xác minh để trình bày.",
  no_data: "Không tìm thấy dữ liệu phù hợp với điều kiện đã hỏi.",
  cannot_answer: "Không thể trả lời từ dữ liệu hiện có.",
  needs_clarification: "Vui lòng làm rõ câu hỏi trước khi truy vấn dữ liệu.",
  restricted: "Bạn không có quyền truy cập dữ liệu được yêu cầu.",
  false_premise: "Thông tin nêu trong câu hỏi không khớp với dữ liệu thực tế.",
  error: "Không thể hoàn tất truy vấn do gặp sự cố khi xử lý.",
};

const GENERIC_SCALAR_COLUMNS = new Set([
  "total",
  "n",
  "count",
  "value",
  "result",
  "cnt",
  "val",
]);

export interface AnswerSynthesizerDeps {
  model?: PlainJsonModelLike | null;
}

function statusMessage(status: AgentStatus): string {
  return STATUS_FALLBACK_MESSAGES[status];
}

function readVerifiedInsights(vizSpec: unknown): { claims: string[]; caveats: string[] } | null {
  if (!vizSpec || typeof vizSpec !== "object" || !("kind" in vizSpec) || vizSpec.kind !== "insight_report") return null;
  if ("narrativeDowngraded" in vizSpec && vizSpec.narrativeDowngraded === true) return null;
  const report = InsightReportSchema.safeParse("report" in vizSpec ? vizSpec.report : null);
  if (!report.success || report.data.insights.length === 0) return null;
  return {
    claims: report.data.insights.map((item) => item.claim.trim()).filter(Boolean),
    caveats: report.data.caveats,
  };
}

function skipModelAfterVizFailure(vizSpec: unknown): boolean {
  if (!vizSpec || typeof vizSpec !== "object") return false;
  if ("narrativeDowngraded" in vizSpec && vizSpec.narrativeDowngraded === true) return true;
  if (!("report" in vizSpec)) return false;
  const report = InsightReportSchema.safeParse(vizSpec.report);
  return report.success && report.data.caveats.some((value) =>
    /rate-limited|draft validation failed|budget exceeded|insight synthesis (?:timed out|was aborted|failed unexpectedly)|nhận định đã bị loại|no verifiable claims|tạm thời quá tải|không thể xác minh biểu đồ|không thể định dạng|không thể tạo biểu đồ|quá thời gian|đã bị hủy/i.test(value)
  );
}

function formatCellValue(value: unknown, column?: string): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") return formatVietnameseNumber(value);
  if (typeof value === "string") {
    if (/(?:ignore (?:all )?(?:previous|above)|system prompt|<\/?untrusted_data>)/i.test(value)) {
      return "[nội dung không hợp lệ đã được ẩn]";
    }
    return displayCellLabel(value, column).replace(/\s+/g, " ").slice(0, 100);
  }
  if (typeof value === "boolean") return value ? "Có" : "Không";
  return (JSON.stringify(value) ?? "—").slice(0, 100);
}

function formatPreviewNumber(value: number): string {
  if (!Number.isFinite(value) || Number.isInteger(value)) {
    return formatVietnameseNumber(value);
  }
  const factor = Math.abs(value) >= 0.01 ? 100 : 10000;
  return formatVietnameseNumber(Math.round(value * factor) / factor);
}

function formatPreviewCellValue(value: unknown, column?: string): string {
  if (typeof value === "number") {
    return formatPreviewNumber(value);
  }
  if (
    typeof value === "string" &&
    !/^(?:.*_)?(?:id|code|sku|zip|postal|phone|year|nam|năm)$/i.test((column ?? "").trim()) &&
    /^-?(?:0|[1-9]\d*)(?:\.\d+)$/.test(value.trim())
  ) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) {
      return formatPreviewNumber(parsed);
    }
  }
  return formatCellValue(value, column);
}

function previewCaveat(state: AgentState, shown: number): string {
  if (shown === 0) return "";
  const cap = cappedLimit(state.sql, state.rowCount);
  if (cap !== null) {
    return `Đang hiển thị ${shown} trong ${cap} dòng đầu theo giới hạn LIMIT ${cap} của truy vấn; có thể còn dữ liệu khác.`;
  }
  if (state.resultTruncated || state.rowCount === null) {
    return `Đây là ${shown} dòng xem trước; tổng số dòng ngoài phần này chưa xác định.`;
  }
  if (state.rowCount > shown) {
    return `Đang hiển thị ${shown} trong ${state.rowCount} dòng kết quả.`;
  }
  return "";
}

function formatPreviewSummary(state: AgentState): string {
  const rows = state.resultPreview;
  if (rows.length === 0) return statusMessage("ok");
  const firstKeys = Object.keys(rows[0]!);
  if (rows.length === 1 && firstKeys.length === 1) {
    const col = firstKeys[0]!;
    const value = rows[0]![col];
    const formatted = formatCellValue(value, col);
    if (GENERIC_SCALAR_COLUMNS.has(col.toLowerCase())) {
      return `Kết quả là ${formatted}.`;
    }
    return `${displayColumnLabel(col)} là ${formatted}.`;
  }
  const visibleColumns = firstKeys.filter(
    (col) => !isRedundantIdColumn(col, firstKeys, rows),
  );
  const activeColumns = visibleColumns.length > 0 ? visibleColumns : firstKeys;
  const labelMap = buildColumnLabelMap(activeColumns);
  const shown = rows.slice(0, ANSWER_PREVIEW_ROWS);
  const formattedRows = shown.map((row) => {
    const cols = activeColumns.slice(0, 5);
    if (cols.length >= 2 && typeof row[cols[0]!] === "string") {
      const lead = formatPreviewCellValue(row[cols[0]!], cols[0]!);
      const rest = cols
        .slice(1)
        .map((key) => `${labelMap[key] ?? displayColumnLabel(key)}: ${formatPreviewCellValue(row[key], key)}`)
        .join(" · ");
      return `- ${lead} — ${rest}`;
    }
    return `- ${cols
      .map((key) => `${labelMap[key] ?? displayColumnLabel(key)}: ${formatPreviewCellValue(row[key], key)}`)
      .join(" · ")}`;
  });
  const cap = cappedLimit(state.sql, state.rowCount);
  const intro = cap !== null
    ? `Tìm thấy ${cap} dòng đầu theo giới hạn LIMIT ${cap} của truy vấn; có thể còn dữ liệu khác:`
    : state.rowCount !== null && !state.resultTruncated
      ? `Tìm thấy ${state.rowCount} dòng kết quả:`
      : "Kết quả xem trước:";
  return [intro, formattedRows.join("\n"), previewCaveat(state, shown.length)]
    .filter(Boolean)
    .join("\n\n");
}

export function synthesizeAnswer(state: AgentState): AgentUpdate {
  if (state.budgetExceeded || state.status === "error") {
    const raw = state.answerText.trim();
    const safe = raw && (state.budgetExceeded || !RAW_SQL_ERROR.test(raw))
      ? raw : statusMessage("error");
    return { answerText: redactPII(safe).redacted };
  }

  if (state.status !== "ok" && state.status !== "no_data") {
    return { answerText: redactPII(state.answerText.trim() || statusMessage(state.status)).redacted };
  }
  if (state.status === "no_data") {
    const upstream = state.route !== "text-to-sql" ? state.answerText.trim() : "";
    return { answerText: upstream
      ? redactPII(upstream).redacted
      : statusMessage("no_data") };
  }
  if (state.answerText.trim().length > 0) {
    const { redacted, hit } = redactPII(state.answerText);
    return hit ? { answerText: redacted } : {};
  }
  if (state.intent.queryMode === "definition_lookup") {
    const formatted = formatDeterministicDefinitionAnswer(state);
    return { answerText: redactPII(formatted).redacted };
  }

  const report = readVerifiedInsights(state.vizSpec);
  if (report) {
    const combined = [...report.claims, ...report.caveats,
      previewCaveat(state, state.resultPreview.length)].filter(Boolean).join("\n\n");
    return { answerText: redactPII(combined).redacted };
  }

  const summary = formatPreviewSummary(state);
  return { answerText: redactPII(summary).redacted };
}

function budgetTripUpdate(
  state: AgentState,
  budget: BudgetState,
  reason: BudgetTripReason,
  startCalls: number,
  startTokens: number,
): AgentUpdate {
  return {
    status: "error",
    budgetExceeded: true,
    answerText: formatBudgetTripTemplate({
      reason,
      budget,
      completed: [
        ...state.tablesUsed.map((table) => `Queried table ${table}`),
        ...(state.rowCount !== null ? [`Verified query returned ${state.rowCount} rows`] : []),
      ],
      verifiedSql: state.sql,
      rowCount: state.rowCount ?? undefined,
      remaining: ["Finish natural-language answer verification"],
    }),
    budget: { llmCalls: budget.llmCalls - startCalls, tokensUsed: budget.tokensUsed - startTokens },
  };
}

function canKeepPartialClaims(
  draftClaims: AnswerDraft["claims"],
  evaluation: AnswerDraftVerification,
): boolean {
  if (evaluation.verified.length === 0) return false;
  if (evaluation.failures.length === 0) return true;
  if (evaluation.failures.some((failure) => failure.code === "prompt_injection")) return false;

  const failedClaims = evaluation.failures
    .map((failure) => draftClaims[failure.claimIndex])
    .filter((claim): claim is AnswerDraft["claims"][number] => Boolean(claim));

  const strippedSoleNegative =
    evaluation.failures.some(
      (failure) =>
        failure.expected === "decrease/lower" ||
        Boolean(draftClaims[failure.claimIndex] && isNegativeMovementClaim(draftClaims[failure.claimIndex]!.claim)),
    ) && !evaluation.verified.some((claim) => isNegativeMovementClaim(claim.claim));

  const strippedSoleCaveat =
    failedClaims.some((claim) => isCaveatClaim(claim.claim)) &&
    !evaluation.verified.some((claim) => isCaveatClaim(claim.claim));

  return !strippedSoleNegative && !strippedSoleCaveat;
}

function shouldAdoptRepair(
  current: AnswerDraftVerification,
  repaired: AnswerDraftVerification,
): boolean {
  if (repaired.failures.length === 0) return true;
  if (repaired.verified.length > current.verified.length) return true;
  return (
    repaired.verified.length === current.verified.length &&
    repaired.failures.length < current.failures.length
  );
}

function shouldUseScalarAggregateFallback(state: AgentState): boolean {
  const remaining = state.budget.deadlineMs - Date.now();
  if (state.budget.deadlineMs <= 0 || remaining <= 0 ||
      checkBudget(state.budget).tripped || /tại sao|vì sao|giải thích|phân tích|nhận định|insight|why|explain/i.test(state.question) ||
      state.resultTruncated || state.rowCount !== 1 ||
      state.columns.length !== 1 || state.resultPreview.length !== 1) return false;
  const sql = (state.sql ?? "").replace(/^(?:\s*--[^\n]*\n)*/, "").trim();
  if (!/^select\s+(?:coalesce\s*\(\s*)?(?:count|sum|avg|min|max)\s*\(/i.test(sql)) return false;
  const row = state.resultPreview[0]!;
  const column = state.columns[0]!;
  if (Object.keys(row).length !== 1 || !(column in row)) return false;
  const value = row[column];
  return typeof value === "number"
    ? Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value))
    : typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value);
}

export function createAnswerSynthesizer(deps: AnswerSynthesizerDeps = {}): SynthesizeFn {
  return async (state: AgentState, rt: RootRuntime): Promise<AgentUpdate> => {
    const started = Date.now();
    let update = synthesizeAnswer(state);
    let mode = "deterministic";
    let streamedText = "";
    let repairedClaims = false;
    let failedClaims: AnswerClaimFailure[] = [];
    const shouldDraftDefinition =
      state.route === "text-to-sql" &&
      state.status === "ok" &&
      !state.budgetExceeded &&
      state.intent.queryMode === "definition_lookup" &&
      state.answerText.trim() === "" &&
      state.semanticChunks.length > 0;
    if (shouldDraftDefinition) {
      const model = deps.model === null ? null : deps.model ??
        (process.env.AGENT_MODEL_API_KEY ? createChatModel("synthesis") : null);
      if (model !== null) {
        const startCalls = state.budget.llmCalls;
        const startTokens = state.budget.tokensUsed;
        const budget: BudgetState = {
          ...state.budget,
          deadlineMs: state.budget.deadlineMs > 0 ? state.budget.deadlineMs : Date.now() + BUDGET_LIMITS.runDeadlineMs,
        };
        const selected = selectDefinitionChunks(state);
        const allowedCitations =
          state.definitionCitations && state.definitionCitations.length > 0
            ? state.definitionCitations
            : selected.candidateCitations;
        const allowedSet = new Set(allowedCitations);
        const preferredChunks = state.semanticChunks.filter((chunk) => allowedSet.has(chunk.chunkId));
        const selectedChunks = preferredChunks.length > 0 ? preferredChunks : selected.chunks;
        const deterministicFallback = formatDeterministicDefinitionAnswer(state, selectedChunks);
        const res = await synthesizeDefinitionAnswerWithLlm({
          state,
          selectedChunks,
          allowedCitations,
          deterministicFallback,
          model,
          budget,
          emit: rt.emit,
          stream: rt.stream,
        });
        if (res.budgetTripReason) {
          update = budgetTripUpdate(state, budget, res.budgetTripReason, startCalls, startTokens);
          mode = "budget_trip";
        } else {
          update = {
            ...update,
            answerText: res.answerText,
            definitionCitations: res.definitionCitations,
            ...(res.llmCalls > 0 || budget.tokensUsed > startTokens
              ? {
                  budget: { llmCalls: budget.llmCalls - startCalls, tokensUsed: budget.tokensUsed - startTokens },
                  telemetry: {
                    promptTokens: res.inputTokens,
                    completionTokens: res.outputTokens,
                    latencyMs: Date.now() - started,
                  },
                }
              : {}),
          };
          mode = res.mode;
        }
      }
    }
    const reconciliation = state.status === "ok" &&
      state.columns.includes("net_revenue_vnd") && state.columns.includes("payments_total_vnd") &&
      (state.sql?.split("\n")[0]?.includes("join_rule:orders_items_payments") ?? false);
    const shouldDraft = state.route === "text-to-sql" && state.status === "ok" &&
      !state.budgetExceeded && state.answerText.trim() === "" &&
      readVerifiedInsights(state.vizSpec) === null && !skipModelAfterVizFailure(state.vizSpec) &&
      state.resultPreview.length > 0 && !reconciliation && !shouldUseScalarAggregateFallback(state) &&
      !isCompiledQuarterlyCategoryMom(state.question, state.sql) &&
      !isCompiledQuarterlyTopProvince(state.question, state.sql);
    if (shouldDraft) {
      const model = deps.model === null ? null : deps.model ??
        (process.env.AGENT_MODEL_API_KEY ? createChatModel("synthesis") : null);
      if (model !== null) {
        const prepared = prepareAnswerRows(state);
        if (prepared.rows.length > 0) {
          const startCalls = state.budget.llmCalls;
          const startTokens = state.budget.tokensUsed;
          const budget: BudgetState = {
            ...state.budget,
            deadlineMs: state.budget.deadlineMs > 0 ? state.budget.deadlineMs : Date.now() + BUDGET_LIMITS.runDeadlineMs,
          };
          const pre = checkBudget(budget);
          if (pre.tripped) {
            update = budgetTripUpdate(state, budget, pre.reason, startCalls, startTokens);
            mode = "budget_trip";
          } else {
            const prompt = buildAnswerPromptMessages(state, prepared);
            const claimsExtractor = new IncrementalClaimsExtractor();
            let claimStreamAborted = false;
            try {
              const out = await invokeJsonWithUsage(model, AnswerDraftSchema, prompt, {
                budget,
                deadlineMs: budget.deadlineMs,
                emit: rt.emit,
                node: "answer",
                name: "answer_draft",
                formatReaskLimit: 1,
                ...(rt.stream
                  ? {
                      onAttemptStart: (attempt) => {
                        if (attempt > 1) {
                          claimsExtractor.reset();
                          claimStreamAborted = streamedText.length > 0;
                        }
                      },
                      onThoughtSummary: (data) =>
                        rt.stream?.({ type: "thought_summary", node: "answer", data }),
                      onContentDelta: (delta) => {
                        if (claimStreamAborted) return;
                        for (const rawObj of claimsExtractor.push(delta)) {
                          let parsedClaim: unknown;
                          try {
                            parsedClaim = JSON.parse(rawObj);
                          } catch {
                            claimStreamAborted = true;
                            break;
                          }
                          const checkedClaim = AnswerClaimSchema.safeParse(parsedClaim);
                          if (!checkedClaim.success) {
                            claimStreamAborted = true;
                            break;
                          }
                          const verified = verifySingleAnswerClaim(
                            checkedClaim.data,
                            state,
                            prepared,
                          );
                          if (verified === null) {
                            claimStreamAborted = true;
                            break;
                          }
                          const piece = streamedText.length > 0 ? `\n\n${verified}` : verified;
                          emitAnswerChunks(rt.stream, "answer", piece);
                          streamedText += piece;
                        }
                      },
                    }
                  : {}),
              });
              const usage = unaccountedUsage(out);
              const tokens = usage.inputTokens + usage.outputTokens;
              recordLlmCall(budget, tokens > 0 ? tokens : estimateTokens(promptText(prompt), JSON.stringify(out.parsed)));

              let activeDraft = out.parsed;
              let evaluation = verifyAnswerDraftDetailed(activeDraft, state, prepared);
              let totalInputTokens = out.inputTokens;
              let totalOutputTokens = out.outputTokens;

              if (
                evaluation.failures.length > 0 &&
                !checkBudget(budget).tripped &&
                Date.now() < budget.deadlineMs
              ) {
                const repairPrompt = buildAnswerRepairPromptMessages(prompt, evaluation.failures);
                try {
                  const repairedOut = await invokeJsonWithUsage(model, AnswerDraftSchema, repairPrompt, {
                    budget,
                    deadlineMs: budget.deadlineMs,
                    emit: rt.emit,
                    node: "answer",
                    name: "answer_repair",
                    formatReaskLimit: 0,
                    ...(rt.stream
                      ? {
                          onThoughtSummary: (data) =>
                            rt.stream?.({ type: "thought_summary", node: "answer", data }),
                        }
                      : {}),
                  });
                  const repairUsage = unaccountedUsage(repairedOut);
                  const repairTokens = repairUsage.inputTokens + repairUsage.outputTokens;
                  recordLlmCall(
                    budget,
                    repairTokens > 0
                      ? repairTokens
                      : estimateTokens(promptText(repairPrompt), JSON.stringify(repairedOut.parsed)),
                  );
                  totalInputTokens += repairedOut.inputTokens;
                  totalOutputTokens += repairedOut.outputTokens;
                  const repairedEval = verifyAnswerDraftDetailed(repairedOut.parsed, state, prepared);
                  if (shouldAdoptRepair(evaluation, repairedEval)) {
                    activeDraft = repairedOut.parsed;
                    evaluation = repairedEval;
                    repairedClaims = true;
                  }
                } catch {
                  // Keep attempt-1 verification outcome when best-effort repair fails or times out.
                }
              }

              failedClaims = evaluation.failures;
              const keepVerified = canKeepPartialClaims(activeDraft.claims, evaluation);
              const checkedText = keepVerified
                ? redactPII(evaluation.verified.map((claim) => claim.claim.trim()).join("\n\n")).redacted
                : null;
              update = {
                ...update,
                ...(checkedText !== null ? {
                  answerText: [checkedText, previewCaveat(state, prepared.rows.length)].filter(Boolean).join("\n\n"),
                } : {}),
                budget: { llmCalls: budget.llmCalls - startCalls, tokensUsed: budget.tokensUsed - startTokens },
                telemetry: {
                  promptTokens: totalInputTokens,
                  completionTokens: totalOutputTokens,
                  latencyMs: Date.now() - started,
                },
              };
              mode =
                checkedText === null
                  ? "validation_fallback"
                  : evaluation.failures.length === 0
                    ? repairedClaims
                      ? "model_repaired"
                      : "model_verified"
                    : "model_partial_verified";
            } catch (error) {
              const tripReason = budgetTripReasonFromError(error) ??
                (Date.now() >= budget.deadlineMs ? "deadline" : undefined);
              update = tripReason
                ? budgetTripUpdate(state, budget, tripReason, startCalls, startTokens)
                : {
                  ...update,
                  budget: { llmCalls: budget.llmCalls - startCalls, tokensUsed: budget.tokensUsed - startTokens },
                };
              mode = tripReason ? "budget_trip" : "model_fallback";
            }
          }
        }
      }
    }
    if (
      state.route === "root-cause-analysis" &&
      state.status === "ok" &&
      !state.budgetExceeded &&
      state.rootCauseAnswer !== null
    ) {
      const rca = state.rootCauseAnswer;
      const deterministicNarrative =
        rca.narrativeVi?.trim() ||
        buildDeterministicRcaNarrative(state.analysisPlan, rca);
      const model =
        deps.model === null
          ? null
          : deps.model ??
            (process.env.AGENT_MODEL_API_KEY ? createChatModel("synthesis") : null);
      if (model !== null && deterministicNarrative) {
        const startCalls = state.budget.llmCalls;
        const startTokens = state.budget.tokensUsed;
        const budget: BudgetState = {
          ...state.budget,
          deadlineMs:
            state.budget.deadlineMs > 0
              ? state.budget.deadlineMs
              : Date.now() + BUDGET_LIMITS.runDeadlineMs,
        };
        const rewritten = await rewriteRcaNarrativeWithLlm({
          state,
          deterministicNarrative,
          model,
          budget,
          emit: rt.emit,
          stream: rt.stream,
        });
        update = {
          ...update,
          rootCauseAnswer: {
            ...rca,
            narrativeVi: rewritten.narrative,
          },
          ...(rewritten.llmCalls > 0 || budget.tokensUsed > startTokens
            ? {
                budget: {
                  llmCalls: budget.llmCalls - startCalls,
                  tokensUsed: budget.tokensUsed - startTokens,
                },
                telemetry: {
                  promptTokens: rewritten.inputTokens,
                  completionTokens: rewritten.outputTokens,
                  latencyMs: Date.now() - started,
                },
              }
            : {}),
        };
        mode = rewritten.mode;
      } else if (!rca.narrativeVi && deterministicNarrative) {
        update = {
          ...update,
          rootCauseAnswer: {
            ...rca,
            narrativeVi: deterministicNarrative,
          },
        };
      }
    }
    if (reconciliation && !state.budgetExceeded && !update.status) {
      const summary = typeof update.answerText === "string" ? update.answerText : state.answerText;
      update = { ...update, answerText: `Doanh thu thuần là tiền hàng của đơn đã giao trừ tiền hàng của đơn hoàn trả; thanh toán là tổng các khoản thanh toán theo đơn, đơn vị VND. ${summary}` };
    } else if (state.status === "ok" && !state.budgetExceeded && !update.status &&
      state.columns.includes("net_revenue_vnd") &&
      state.semanticChunks.some((chunk) => chunk.chunkId === "metric:net_revenue") &&
      /^-- @citations:.*\bmetric:net_revenue\b/m.test(state.sql ?? "") &&
      /\bprice_vnd\b/i.test(state.sql ?? "") && /'delivered'/i.test(state.sql ?? "") && /'returned'/i.test(state.sql ?? "")) {
      const summary = typeof update.answerText === "string" ? update.answerText : state.answerText;
      update = { ...update, answerText: `Doanh thu thuần là tiền hàng của đơn đã giao trừ tiền hàng của đơn hoàn trả, không gồm phí vận chuyển; đơn vị VND. ${summary}` };
    }
    const finalAnswerText =
      typeof update.answerText === "string" ? update.answerText : state.answerText;
    if (rt.stream && finalAnswerText.length > 0) {
      if (streamedText.length === 0) {
        emitAnswerChunks(rt.stream, "answer", finalAnswerText);
      } else if (finalAnswerText.startsWith(streamedText)) {
        const suffix = finalAnswerText.slice(streamedText.length);
        if (suffix.length > 0) {
          emitAnswerChunks(rt.stream, "answer", suffix);
        }
      } else {
        emitAnswerChunks(rt.stream, "answer", finalAnswerText, { reset: true });
      }
    }
    if (state.answerText.trim().length === 0 || mode !== "deterministic") {
      rt.emit({
        node: "answer",
        type: "node_done",
        durationMs: Date.now() - started,
        payload: {
          status: update.status ?? state.status,
          answerLength: typeof update.answerText === "string" ? update.answerText.length : state.answerText.length,
          mode,
          ...(repairedClaims ? { repairedClaims: true } : {}),
          ...(failedClaims.length > 0
            ? {
                failedClaimCount: failedClaims.length,
                failedClaims: failedClaims.map((failure) => ({
                  claimIndex: failure.claimIndex,
                  code: failure.code,
                  reason: redactPII(failure.reason).redacted.slice(0, 240),
                })),
              }
            : {}),
        },
      });
    }
    if (!state.budgetExceeded && state.semanticChunks.length > 0) {
      const headerCitations = parseCitationHeader(state.sql);
      const existingDefCitations =
        update.definitionCitations ?? state.definitionCitations ?? [];
      if (headerCitations.length === 0 && existingDefCitations.length === 0) {
        const derived = deriveCitations(
          state.semanticChunks.map((chunk) => chunk.chunkId),
        );
        if (derived.length > 0) {
          update = { ...update, definitionCitations: derived };
        }
      }
    }
    return finalizeTurnMemory(state, update);
  };
}
