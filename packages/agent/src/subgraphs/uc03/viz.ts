import {
  InsightReportSchema,
  type ChartType,
  type InsightReport,
  type OpenuiChartSpec,
  type SseThoughtSummaryData,
} from "@shared/contracts";
import {
  buildColumnLabelMap,
  buildVietnameseChartTitle,
  displayCellLabel,
  displayColumnLabel,
  looksTechnicalIdentifier,
} from "../../presentation/vietnameseLabels.js";
import {
  createChatModel,
  createSemanticCacheContext,
} from "../../models/factory.js";
import {
  budgetTripReasonFromError,
  checkBudget,
  estimateTokens,
  formatBudgetTripTemplate,
  type BudgetState,
  type BudgetTripReason,
} from "../../queryExecutor/budgets.js";
import { takeTransientQueryBuffer } from "../../queryExecutor/transientBuffer.js";
import { isCompiledQuarterlyCategoryMom } from "../../queryExecutor/quarterlyCategoryMom.js";
import { isCompiledQuarterlyTopProvince } from "../../queryExecutor/quarterlyTopProvince.js";
import {
  classifyModelError,
  classifyModelReaskFailure,
  isRateLimitFailure,
} from "../../telemetry/retry.js";
import { estimateCostUsd } from "../../telemetry/usage.js";
import type {
  AgentState,
  AgentUpdate,
  RootRuntime,
  VizFn,
} from "../../state.js";
import { BUDGET_LIMITS, RESULT_PREVIEW_MAX } from "../../constants.js";
import {
  buildTableSpec,
  validateChart,
} from "../../validators/renderChart.js";
import {
  analyzeColumns,
  effectiveCategoricalColumns,
  selectChartType,
  type SelectorBuffer,
} from "../../validators/chartSelector.js";
import {
  isCaveatClaim,
  isNegativeMovementClaim,
  verifyNumericClaims,
  type StrippedClaim,
} from "../../validators/claimValidator.js";
import { serializeOpenuiLang } from "./serialize.js";
import { cappedLimit, limitCapCaveat } from "./limitCap.js";
import { buildSpecForChart } from "./specBuilders.js";
import {
  VizDraftValidationError,
  buildInsightPrompt,
  runClaimRegeneration,
  runVizDraft,
  type ClaimRepairDiff,
  type VizModelLike,
} from "./synthesize.js";

export const UC03_VIZ_NODE = "viz";

export const TRUNCATION_CAVEAT =
  "Kết quả truy vấn đã bị cắt bớt giới hạn dòng; không thể suy diễn tổng toàn bộ hay tỷ trọng từ tập dữ liệu xem trước.";

export const NARRATIVE_DOWNGRADE_CAVEAT =
  "Toàn bộ nhận định đã bị ẩn để tránh báo cáo một chiều sau khi loại nhận định tiêu cực hoặc cảnh báo duy nhất.";

function contradictsRegionFilter(caveat: string, sql: string | null): boolean {
  if (!sql) return false;
  const normalized = caveat.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "d").toLowerCase();
  if (!/\b(?:khong the xac dinh|khong xac dinh duoc)\b/.test(normalized)) return false;
  const region = /\b(?:vung|khu vuc)\s+(bac|nam|trung|tay)\b/.exec(normalized)?.[1];
  if (!region) return false;
  const normalizedSql = sql.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "d").toLowerCase();
  const where = /\bwhere\b([\s\S]*)/.exec(normalizedSql)?.[1];
  return Boolean(where && !/\b(?:or|not)\b/.test(where) &&
    new RegExp(`\\b(?:[a-z_][a-z_0-9]*\\.)?region_group\\s*=\\s*'${region}'`).test(where));
}

const CHART_TYPE_VI_NAMES: Record<ChartType, string> = {
  line: "biểu đồ đường",
  bar: "biểu đồ cột",
  pie: "biểu đồ tròn",
  scatter: "biểu đồ phân tán",
  table: "bảng dữ liệu",
  none: "tóm tắt số liệu",
};

function humanizeAxisLabel(
  raw: string | undefined,
  fallbackCol: string | undefined,
  bufferColumns: readonly string[],
): string | undefined {
  const trimmed = raw?.trim();
  if (trimmed) {
    const matched = bufferColumns.find((col) => col.toLowerCase() === trimmed.toLowerCase());
    if (matched) return displayColumnLabel(matched).slice(0, 128);
    if (looksTechnicalIdentifier(trimmed)) return displayColumnLabel(trimmed).slice(0, 128);
    return trimmed.slice(0, 128);
  }
  return fallbackCol ? displayColumnLabel(fallbackCol).slice(0, 128) : undefined;
}

export function humanizeChartSpec(
  spec: OpenuiChartSpec,
  buffer: SelectorBuffer,
): OpenuiChartSpec {
  const roles = analyzeColumns(buffer);
  const categoricalCols = effectiveCategoricalColumns(roles, buffer);
  const labelMap = buildColumnLabelMap(buffer.columns);

  switch (spec.chart) {
    case "LineChart":
    case "BarChart": {
      const xCol = spec.chart === "LineChart" ? roles.timeColumns[0] : categoricalCols[0];
      const numCols = roles.numericColumns;
      const labels = spec.labels.map(
        (label) => displayCellLabel(label, xCol).slice(0, 256) || label,
      );
      const series = spec.series.map((s, idx) => {
        const trimmed = s.category.trim();
        const matchedCol = buffer.columns.find((col) => col.toLowerCase() === trimmed.toLowerCase());
        const category = matchedCol
          ? (labelMap[matchedCol] ?? displayColumnLabel(matchedCol))
          : looksTechnicalIdentifier(trimmed)
            ? displayColumnLabel(trimmed)
            : s.category;
        return {
          ...s,
          category: (category || (numCols[idx] ? displayColumnLabel(numCols[idx]!) : s.category)).slice(0, 128),
        };
      });
      const xLabel = humanizeAxisLabel(spec.xLabel, xCol, buffer.columns);
      const fallbackYCol = numCols.length === 1 ? numCols[0] : undefined;
      const yLabel =
        humanizeAxisLabel(spec.yLabel, fallbackYCol, buffer.columns) ??
        (series.length === 1 ? series[0]!.category.slice(0, 128) : undefined);
      return {
        ...spec,
        labels,
        series,
        ...(xLabel ? { xLabel } : {}),
        ...(yLabel ? { yLabel } : {}),
      };
    }
    case "PieChart": {
      const catCol = categoricalCols[0];
      return {
        ...spec,
        labels: spec.labels.map(
          (label) => displayCellLabel(label, catCol).slice(0, 256) || label,
        ),
      };
    }
    case "ScatterChart": {
      const [xCol, yCol] = roles.numericColumns;
      const xLabel = humanizeAxisLabel(spec.xLabel, xCol, buffer.columns);
      const yLabel = humanizeAxisLabel(spec.yLabel, yCol, buffer.columns);
      const datasets = spec.datasets.map((ds) => {
        const trimmed = ds.name.trim();
        const matched = buffer.columns.find((col) => col.toLowerCase() === trimmed.toLowerCase());
        let name = ds.name;
        if (matched) {
          name = labelMap[matched] ?? displayColumnLabel(matched);
        } else if (looksTechnicalIdentifier(trimmed)) {
          name = xLabel && yLabel ? `${yLabel} theo ${xLabel}` : displayColumnLabel(trimmed);
        }
        return { ...ds, name: name.slice(0, 128) };
      });
      return {
        ...spec,
        datasets,
        ...(xLabel ? { xLabel } : {}),
        ...(yLabel ? { yLabel } : {}),
      };
    }
    case "Table": {
      const columns = spec.columns.map((col) => {
        const trimmed = col.label.trim();
        const matched = buffer.columns.find(
          (bufCol) =>
            bufCol.toLowerCase() === trimmed.toLowerCase() ||
            (labelMap[bufCol] ?? "").toLowerCase() === trimmed.toLowerCase(),
        );
        const label = matched
          ? (labelMap[matched] ?? displayColumnLabel(matched))
          : looksTechnicalIdentifier(trimmed)
            ? displayColumnLabel(trimmed)
            : col.label;
        const cellCol = matched ?? trimmed;
        return {
          ...col,
          label: label.slice(0, 128),
          data: col.data.map((cell) =>
            typeof cell === "string"
              ? displayCellLabel(cell, cellCol).slice(0, 1000) || cell
              : cell,
          ),
        };
      });
      return { ...spec, columns };
    }
    case "None":
      return spec;
  }
}

export const VIZ_CANCELLED_BY_USER_CODE = "VIZ_CANCELLED_BY_USER";

export function createVizCancelledError(): Error {
  const err = new Error(VIZ_CANCELLED_BY_USER_CODE);
  err.name = "VizCancelledError";
  return err;
}

function isVizCancelledError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) {
    return true;
  }
  return (
    error instanceof Error &&
    (error.name === "VizCancelledError" || error.message === VIZ_CANCELLED_BY_USER_CODE)
  );
}

export interface Uc03VizSpec {
  kind: "insight_report";
  report: InsightReport;
  openuiLang: string;
  chartTitle?: string;
  stripped: StrippedClaim[];
  repairs: number;
  deterministic: boolean;
  regeneratedClaims?: boolean;
  narrativeDowngraded?: boolean;
  cancelledByUser?: boolean;
}

export interface Uc03VizDeps {
  model?: VizModelLike | "auto" | null;
  buffer?: SelectorBuffer & { truncated?: boolean };
  truncated?: boolean;
}

function resolveModel(
  deps: Uc03VizDeps,
  state: AgentState,
): VizModelLike | null {
  if (deps.model === null) return null;
  if (deps.model !== undefined && deps.model !== "auto") return deps.model;
  if (!process.env.AGENT_MODEL_API_KEY) return null;
  return createChatModel("viz", {
    semanticCacheContext: createSemanticCacheContext({
      analysisState: {
        question: state.question,
        intent: state.intent,
        mergedIntent: state.intent,
        priorLastSqlHash: state.analysisState?.lastSqlHash,
        analysisPlan: state.analysisPlan,
        status: state.status,
        tablesUsed: state.tablesUsed,
      },
      semanticChunks: state.semanticChunks,
    }),
  }) as unknown as VizModelLike;
}

function hasTruncationCaveat(caveats: readonly string[]): boolean {
  return caveats.some((c) => /(truncat|bị cắt|partial result|giới hạn LIMIT|only the first \d+ rows per)/i.test(c));
}

function isScalarBuffer(buffer: SelectorBuffer): boolean {
  return buffer.rows.length === 1 && buffer.columns.length <= 1;
}

function tableFallbackReport(
  buffer: SelectorBuffer,
  reason: string,
  extraCaveats: string[],
): InsightReport {
  if (isScalarBuffer(buffer)) {
    return InsightReportSchema.parse({
      chartType: "none" as const,
      chartSpec: { chart: "None" as const },
      chartReason: reason,
      insights: [],
      caveats: extraCaveats,
    });
  }
  const built = buildTableSpec(buffer);
  const effective: ChartType = built.chart === "None" ? "none" : "table";
  const validated = validateChart(effective, built, buffer);
  if (!validated.ok) {
    return InsightReportSchema.parse({
      chartType: "none" as const,
      chartSpec: { chart: "None" as const },
      chartReason: reason,
      insights: [],
      caveats: extraCaveats,
    });
  }
  return InsightReportSchema.parse({
    chartType: effective,
    chartSpec: validated.spec,
    chartReason: reason,
    insights: [],
    caveats: extraCaveats,
  });
}

function fallbackReport(
  buffer: SelectorBuffer,
  chartType: ChartType,
  reason: string,
  extraCaveats: string[] | ((effective: ChartType) => string[]),
): InsightReport {
  let built = buildSpecForChart(chartType, buffer);
  let effective = chartType;
  if (built === null) {
    built = buildTableSpec(buffer);
    effective = "table";
  }
  if (built.chart === "None") {
    effective = "none";
  } else if (built.chart === "Table") {
    effective = "table";
  }
  const resolveCaveats = (effectiveType: ChartType) =>
    typeof extraCaveats === "function" ? extraCaveats(effectiveType) : extraCaveats;
  const validated = validateChart(effective, built, buffer);
  // Fail-closed guard: unreachable for code-built specs unless a validator regression rejects them.
  if (!validated.ok) {
    return InsightReportSchema.parse({
      chartType: "none" as const,
      chartSpec: { chart: "None" as const },
      chartReason: reason,
      insights: [],
      caveats: resolveCaveats("none"),
    });
  }
  return InsightReportSchema.parse({
    chartType: effective,
    chartSpec: validated.spec,
    chartReason:
      effective === chartType
        ? reason
        : `${reason} Đã chuyển sang ${CHART_TYPE_VI_NAMES[effective]} vì dữ liệu hiện tại chưa phù hợp để vẽ ${CHART_TYPE_VI_NAMES[chartType]}.`,
    insights: [],
    caveats: resolveCaveats(effective),
  });
}

function budgetExceededUpdate(
  state: AgentState,
  rt: RootRuntime,
  budget: BudgetState,
  startCalls: number,
  startTokens: number,
  reason: BudgetTripReason,
): AgentUpdate {
  rt.emit({
    node: UC03_VIZ_NODE,
    type: "node_done",
    durationMs: 0,
    payload: { budgetExceeded: true, tripReason: reason, caveat: "budget_exceeded" },
  });
  return {
    status: "error",
    budgetExceeded: true,
    vizSpec: null,
    answerText: formatBudgetTripTemplate({
      reason,
      budget,
      completed: [
        ...state.tablesUsed.map((table) => `Queried table ${table}`),
        ...(state.rowCount !== null ? [`Verified query returned ${state.rowCount} rows`] : []),
      ],
      verifiedSql: state.sql,
      rowCount: state.rowCount ?? undefined,
      remaining: ["Finish chart and numeric claim verification"],
    }),
    budget: {
      llmCalls: budget.llmCalls - startCalls,
      tokensUsed: budget.tokensUsed - startTokens,
    },
  };
}

export function createUc03Viz(deps: Uc03VizDeps = {}): VizFn {
  return async (state: AgentState, rt: RootRuntime): Promise<AgentUpdate> => {
    if (
      (state.status !== "ok" && state.status !== "no_data") ||
      state.intent?.queryMode === "definition_lookup"
    ) {
      return {};
    }
    const started = Date.now();
    const transient = deps.buffer ? undefined : takeTransientQueryBuffer(state.runId);
    const buffer: SelectorBuffer = deps.buffer
      ? { columns: deps.buffer.columns, rows: deps.buffer.rows }
      : transient
        ? { columns: transient.columns, rows: transient.rows }
        : { columns: state.columns, rows: state.resultPreview };
    const truncated = Boolean(
      deps.truncated ??
        deps.buffer?.truncated ??
        transient?.truncated ??
        state.resultTruncated,
    );
    const limitCap = cappedLimit(state.sql, state.rowCount);
    const limitCapCaveats =
      state.status === "ok" && limitCap !== null
        ? [limitCapCaveat(limitCap, true)]
        : [];
    const effectiveTruncated = truncated || limitCapCaveats.length > 0;

    const deterministicTop = !truncated && isCompiledQuarterlyTopProvince(state.question, state.sql);
    const selected = selectChartType(buffer, state.status);
    const selection = deterministicTop && buffer.rows.length >= 2 ? {
      chartType: "bar" as const, reason: "So sánh doanh thu thuần giữa các tỉnh trong kết quả xếp hạng."
    } : selected;
    rt.emit({
      node: UC03_VIZ_NODE,
      type: "chart_selected",
      durationMs: 0,
      payload: {
        chartType: selection.chartType,
        columns: buffer.columns,
        truncated: effectiveTruncated,
      },
    });

    const hasRcaReportWithoutRows = Boolean(state.rootCauseAnswer && buffer.rows.length === 0);
    const deterministicReconciliation = truncated && selection.chartType === "table" &&
      state.columns.includes("net_revenue_vnd") && state.columns.includes("payments_total_vnd") &&
      (state.sql?.split("\n")[0]?.includes("join_rule:orders_items_payments") ?? false) &&
      !/\b(?:chart|graph)\b|biểu\s*đồ|đồ\s*thị/i.test(state.question);
    const simpleQuestion = !/tại sao|vì sao|giải thích|phân tích|nhận định|insight|why|explain|\b(?:chart|graph)\b|biểu\s*đồ|đồ\s*thị/i.test(state.question);
    const scalarSql = (state.sql ?? "").replace(/^(?:\s*--[^\n]*\n)*/, "").trim();
    const deterministicScalar = !truncated && selection.chartType === "none" &&
      buffer.columns.length === 1 && buffer.rows.length === 1 && state.answerText.trim().length > 0 &&
      /^select\s+(?:coalesce\s*\(\s*)?(?:count|sum|avg|min|max)\s*\(/i.test(scalarSql) && simpleQuestion;
    const deterministicMom = !truncated && isCompiledQuarterlyCategoryMom(state.question, state.sql);
    const model = hasRcaReportWithoutRows || deterministicReconciliation || deterministicScalar || deterministicMom || deterministicTop
      ? null : resolveModel(deps, state);
    const stateCaveats = state.caveats ?? [];
    const baseCaveats = [
      ...(state.status === "no_data"
        ? ["Không tìm thấy dòng dữ liệu phù hợp với điều kiện đã hỏi; không vẽ biểu đồ."]
        : effectiveTruncated && limitCapCaveats.length === 0
          ? [TRUNCATION_CAVEAT]
          : []),
      ...limitCapCaveats,
      ...stateCaveats,
    ];

    let report: InsightReport;
    let stripped: StrippedClaim[] = [];
    let repairs = 0;
    let llmCalls = 0;
    let promptTokens = 0;
    let completionTokens = 0;
    let modelId: string | undefined;
    let estimatedCostUsd = 0;
    let regeneratedClaims = false;
    let narrativeDowngraded = false;
    let cancelledByUser = false;
    let budgetTokensUsed = 0;

    if (model === null || state.status === "no_data") {
      const caveats =
        model === null && state.status === "ok" && !hasRcaReportWithoutRows && !deterministicReconciliation && !deterministicScalar && !deterministicMom && !deterministicTop
          ? [...baseCaveats, "Chưa cấu hình mô hình tổng hợp nhận định; đang hiển thị biểu đồ từ dữ liệu thực tế."]
          : baseCaveats;
      report = fallbackReport(buffer, selection.chartType, selection.reason, caveats);
    } else if (rt.vizSignal?.aborted) {
      cancelledByUser = true;
      report = tableFallbackReport(
        buffer,
        "Hiển thị dữ liệu thô dạng bảng theo yêu cầu của bạn.",
        [
          ...baseCaveats,
          "Đã dừng tạo biểu đồ; hiển thị bảng dữ liệu thô.",
        ],
      );
    } else {
      const startCalls = state.budget?.llmCalls ?? 0;
      const startTokens = state.budget?.tokensUsed ?? 0;
      const budget: BudgetState = {
        llmCalls: startCalls,
        tokensUsed: startTokens,
        maxLlmCalls: state.budget?.maxLlmCalls ?? BUDGET_LIMITS.maxLlmCalls,
        maxTokens: state.budget?.maxTokens ?? BUDGET_LIMITS.maxTokens,
        deadlineMs: Number.MAX_SAFE_INTEGER,
      };
      const preCheck = checkBudget(budget);
      if (preCheck.tripped) {
        return budgetExceededUpdate(state, rt, budget, startCalls, startTokens, preCheck.reason);
      } else {
        const previewRows =
          state.resultPreview.length > 0
            ? state.resultPreview
            : buffer.rows.slice(0, RESULT_PREVIEW_MAX);
        const promptInput = {
          question: state.question,
          chartType: selection.chartType,
          chartReasonHint: selection.reason,
          columns: buffer.columns.length > 0 ? buffer.columns : state.columns,
          preview: previewRows,
          truncated: effectiveTruncated,
        };
        const promptText = buildInsightPrompt(promptInput);
        let rateLimitedFallback = false;
        let attemptedRepairs = 0;
        try {
          rt.stream?.({
            type: "viz_phase",
            node: UC03_VIZ_NODE,
            data: { phase: "starting" },
          });
          const onThoughtSummary = rt.stream
            ? (data: SseThoughtSummaryData) =>
                rt.stream?.({ type: "thought_summary", node: UC03_VIZ_NODE, data })
            : undefined;
          const outcome = await runVizDraft(model, promptInput, buffer, {
            budget,
            disableTimeout: true,
            ...(rt.vizSignal ? { signal: rt.vizSignal } : {}),
            emit: rt.emit,
            node: UC03_VIZ_NODE,
            onRepair: (count) => {
              attemptedRepairs = count;
            },
            ...(onThoughtSummary ? { onThoughtSummary } : {}),
          });
          repairs = outcome.repairs;
          llmCalls = budget.llmCalls - startCalls;
          promptTokens = outcome.usage.inputTokens;
          completionTokens = outcome.usage.outputTokens;
          modelId = outcome.usage.model;

          const eventIds = state.semanticChunks.map((chunk) => chunk.chunkId);
          let activeDraft = outcome.draft;
          let checked = verifyNumericClaims(activeDraft.insights, buffer, {
            eventIds,
            truncated: effectiveTruncated,
            question: state.question,
            sql: state.sql,
          });

          if (checked.stripped.length > 0) {
            const diffs: ClaimRepairDiff[] = checked.stripped.map((item) => ({
              claimIndex: item.claimIndex,
              ...(item.expected !== undefined ? { expected: item.expected } : {}),
              ...(item.found !== undefined ? { found: item.found } : {}),
              reason: item.reason,
            }));
            const regenStarted = Date.now();
            const regen = await runClaimRegeneration(
              model,
              promptInput,
              buffer,
              diffs,
              {
                budget,
                disableTimeout: true,
                ...(rt.vizSignal ? { signal: rt.vizSignal } : {}),
                emit: rt.emit,
                node: UC03_VIZ_NODE,
                ...(onThoughtSummary ? { onThoughtSummary } : {}),
              },
            );
            llmCalls = budget.llmCalls - startCalls;
            if (regen !== null) {
              regeneratedClaims = true;
              promptTokens += regen.usage.inputTokens;
              completionTokens += regen.usage.outputTokens;
              modelId = regen.usage.model ?? modelId;
              activeDraft = regen.draft;
              checked = verifyNumericClaims(activeDraft.insights, buffer, {
                eventIds,
                truncated: effectiveTruncated,
                question: state.question,
                sql: state.sql,
              });
              rt.emit({
                node: UC03_VIZ_NODE,
                type: "claim_regenerated",
                durationMs: Date.now() - regenStarted,
                payload: { diffs, remainingStripped: checked.stripped.length },
              });
            }
          }

          const priced = estimateCostUsd(modelId, promptTokens, completionTokens);
          estimatedCostUsd = priced.estimatedCostUsd;
          stripped = checked.stripped;

          const caveats = activeDraft.caveats.filter((c) => !contradictsRegionFilter(c, state.sql));
          for (const c of baseCaveats) {
            if (!caveats.includes(c)) {
              caveats.push(c);
            }
          }
          if (checked.truncationCaveatRequired && !hasTruncationCaveat(caveats)) {
            caveats.push(TRUNCATION_CAVEAT);
          }

          let finalInsights = checked.verified;
          if (stripped.length > 0) {
            caveats.push(
              `${stripped.length} nhận định đã bị loại vì không khớp dữ liệu.`,
            );
            const strippedSoleNegative =
              stripped.some(
                (item) =>
                  isNegativeMovementClaim(item.claim) ||
                  item.expected === "decrease/lower",
              ) &&
              !checked.verified.some((item) => isNegativeMovementClaim(item.claim));
            const strippedSoleCaveat =
              stripped.some((item) => isCaveatClaim(item.claim)) &&
              !checked.verified.some((item) => isCaveatClaim(item.claim)) &&
              activeDraft.caveats.length === 0;
            if (strippedSoleNegative || strippedSoleCaveat) {
              finalInsights = [];
              narrativeDowngraded = true;
              caveats.push(NARRATIVE_DOWNGRADE_CAVEAT);
            }
          }
          if (finalInsights.length === 0 && stripped.length === 0) {
            caveats.push("Chưa có nhận định nào đủ căn cứ số liệu để hiển thị.");
          }
          const humanizedCandidate = humanizeChartSpec(activeDraft.chartSpec, buffer);
          const revalidated = validateChart(activeDraft.chartType, humanizedCandidate, buffer);
          const finalChartSpec = revalidated.ok ? revalidated.spec : activeDraft.chartSpec;
          report = InsightReportSchema.parse({
            ...activeDraft,
            chartSpec: finalChartSpec,
            insights: finalInsights,
            caveats,
          });
        } catch (error) {
          llmCalls = budget.llmCalls - startCalls;
          if (isVizCancelledError(error, rt.vizSignal)) {
            cancelledByUser = true;
            repairs = attemptedRepairs;
            promptTokens = 0;
            completionTokens = 0;
            report = tableFallbackReport(
              buffer,
              "Hiển thị dữ liệu thô dạng bảng theo yêu cầu của bạn.",
              [
                ...baseCaveats,
                "Đã dừng tạo biểu đồ; hiển thị bảng dữ liệu thô.",
              ],
            );
          } else {
            const budgetCheck = checkBudget(budget);
            const rawTripReason =
              budgetTripReasonFromError(error) ??
              (budgetCheck.tripped ? budgetCheck.reason : undefined);
            const tripReason = rawTripReason !== "deadline" ? rawTripReason : undefined;
            if (tripReason) {
              return budgetExceededUpdate(state, rt, budget, startCalls, startTokens, tripReason);
            }
            if (isRateLimitFailure(error)) {
              rateLimitedFallback = true;
              repairs = attemptedRepairs;
              promptTokens = 0;
              completionTokens = 0;
              report = tableFallbackReport(buffer, selection.reason, [
                ...baseCaveats,
                "Hệ thống mô hình tạm thời quá tải; đang hiển thị bảng dữ liệu kết quả.",
              ]);
            } else {
              const cls = classifyModelError(error);
              if (cls.reason === "timeout" || cls.reason === "aborted") {
                repairs = attemptedRepairs;
                promptTokens = estimateTokens(promptText, "fallback");
                report = tableFallbackReport(buffer, selection.reason, [
                  ...baseCaveats,
                  cls.reason === "timeout"
                    ? "Quá trình tạo nhận định vượt quá thời gian chờ; đang hiển thị bảng dữ liệu kết quả."
                    : "Quá trình tạo nhận định đã bị hủy; đang hiển thị bảng dữ liệu kết quả.",
                ]);
              } else if (classifyModelReaskFailure(error)?.formatFailure === true) {
                repairs = attemptedRepairs;
                promptTokens = estimateTokens(promptText, "fallback");
                report = tableFallbackReport(buffer, selection.reason, [
                  ...baseCaveats,
                  "Không thể định dạng báo cáo nhận định sau khi thử lại; đang hiển thị bảng dữ liệu kết quả.",
                ]);
              } else if (error instanceof VizDraftValidationError) {
                repairs = error.repairs;
                promptTokens = estimateTokens(promptText, "fallback");
                report = tableFallbackReport(buffer, selection.reason, [
                  ...baseCaveats,
                  `Không thể xác minh biểu đồ sau ${error.repairs} lần chỉnh sửa; đang hiển thị bảng dữ liệu kết quả.`,
                ]);
              } else {
                repairs = attemptedRepairs;
                promptTokens = estimateTokens(promptText, "fallback");
                report = tableFallbackReport(buffer, selection.reason, [
                  ...baseCaveats,
                  "Không thể tạo nhận định do gặp sự cố bất ngờ; đang hiển thị bảng dữ liệu kết quả.",
                ]);
              }
            }
          }
        }
        if (
          !rateLimitedFallback &&
          !cancelledByUser &&
          promptTokens === 0 &&
          completionTokens === 0
        ) {
          const estimate = estimateTokens(promptText, JSON.stringify(report));
          promptTokens = estimate;
        }
      }
      budgetTokensUsed = budget.tokensUsed - startTokens;
    }

    rt.emit({
      node: UC03_VIZ_NODE,
      type: "chart_validated",
      durationMs: 0,
      payload: {
        chartType: report.chartType,
        repairs,
        strippedClaims: stripped.length,
        regeneratedClaims,
        narrativeDowngraded,
      },
    });
    for (const item of stripped) {
      rt.emit({
        node: UC03_VIZ_NODE,
        type: "claim_stripped",
        durationMs: 0,
        payload: {
          claimIndex: item.claimIndex,
          ...(item.expected !== undefined ? { expected: item.expected } : {}),
          ...(item.found !== undefined ? { found: item.found } : {}),
          reason: item.reason,
        },
      });
    }

    const chartTitle = buildVietnameseChartTitle(
      state.question,
      report.chartSpec,
      buffer.columns,
    );
    const openuiLang = serializeOpenuiLang({
      title: chartTitle,
      spec: report.chartSpec,
      notes: report.insights.slice(0, 2).map((insight) => insight.claim),
    });
    const durationMs = Date.now() - started;
    rt.emit({
      node: UC03_VIZ_NODE,
      type: "node_done",
      durationMs,
      payload: {
        model: modelId ?? (model === null ? "deterministic" : "unmetered"),
        inputTokens: promptTokens,
        outputTokens: completionTokens,
        estimatedCostUsd,
        strippedClaims: stripped.length,
        regeneratedClaims,
        narrativeDowngraded,
      },
    });

    const spec: Uc03VizSpec = {
      kind: "insight_report",
      report,
      openuiLang,
      chartTitle,
      stripped,
      repairs,
      deterministic: model === null,
      ...(regeneratedClaims ? { regeneratedClaims: true } : {}),
      ...(narrativeDowngraded ? { narrativeDowngraded: true } : {}),
      ...(cancelledByUser ? { cancelledByUser: true } : {}),
    };
    return {
      vizSpec: spec,
      budget: { llmCalls, tokensUsed: budgetTokensUsed },
      telemetry: { promptTokens, completionTokens, latencyMs: durationMs },
    };
  };
}
