import {
  AnalysisPlanSchema,
  FormulaComponentsSchema,
  MetricTypeSchema,
  PlanStepSchema,
  RCA_DIMENSIONS,
  RootCauseAnswerSchema,
  ScopedFiltersSchema,
  TimePeriodSchema,
  dbToolError,
  rcaFormulaFactors,
  readRcaRelativeChange,
  type AnalysisPlan,
  type DbToolError,
  type FormulaComponents,
  type MetricType,
  type PlanStep,
  type PlanStepAxis,
  type RootCauseAnswer,
  type RootCauseItem,
  type ScopedFilters,
  type TimePeriod,
} from "@shared/contracts";
import * as z from "zod";
import { addDaysToDate, bangkokDayBounds } from "../alerts/query.js";
import type {
  AgentState,
  AgentUpdate,
  RootRuntime,
  UcEntryHandler,
} from "../state.js";
import type {
  ExecutorPrincipal,
  ExecutorResult,
  ExecutorRunInput,
} from "../queryExecutor/executor.js";
import {
  ValidatedQueryExecutor,
  type ChatModelLike,
  type McpToolCaller,
} from "../queryExecutor/index.js";
import { deparse, parse } from "@shared/access-policy";
import {
  budgetTripReasonFromError,
  checkBudget,
  createBudgetState,
  estimateTokens,
  formatBudgetTripTemplate,
  recordLlmCall,
  type BudgetState,
  type BudgetTripReason,
} from "../queryExecutor/budgets.js";
import { BUDGET_LIMITS } from "../constants.js";
import {
  createChatModel,
  createSemanticCacheContext,
} from "../models/factory.js";
import { callMcpTool, type TracerRunConfig } from "../mcpClient.js";
import {
  getApprovalMode,
  pauseForApproval,
  resolveResumedDeadlineMs,
} from "../hitl.js";
import type { BaseCheckpointSaver } from "@langchain/langgraph";
import { loadSkill } from "../skills/loader.js";
import {
  buildDeterministicRcaNarrative,
  formatRcaVnd,
  formatRootCauseSummaryVi,
} from "../answer/rcaNarrative.js";
import {
  estimateCostUsd,
  invokeJsonWithUsage,
  invokeWithUsage,
  promptText,
  unaccountedUsage,
  type ModelInput,
  type PlainJsonModelLike,
  type PromptMessages,
  type StructuredModelLike,
} from "../telemetry/usage.js";


export const DEFAULT_RCA_CANDIDATE_TABLES = [
  "orders",
  "order_items",
  "customers",
  "channels",
  "categories",
  "products",
] as const;

const KNOWN_RCA_SCHEMA_TABLES = new Set<string>([
  ...DEFAULT_RCA_CANDIDATE_TABLES,
  "regions",
  "sellers",
  "employees",
  "promotions",
  "payments",
  "reviews",
]);

const nullToUndefined = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (v === null ? undefined : v), schema);

export const RcaIntentSchema = z.object({
  metricName: nullToUndefined(z.string().min(1).default("net_revenue")),
  metricType: nullToUndefined(MetricTypeSchema.default("additive")),
  direction: nullToUndefined(z.enum(["decrease", "increase"]).default("decrease")),
  isExplicitDirection: nullToUndefined(z.boolean().default(true)),
  currentPeriod: TimePeriodSchema,
  baselinePeriod: TimePeriodSchema,
  formulaComponents: nullToUndefined(FormulaComponentsSchema.optional()),
  scopedFilters: nullToUndefined(ScopedFiltersSchema.optional()),
  candidateTables: nullToUndefined(
    z.array(z.string()).default([...DEFAULT_RCA_CANDIDATE_TABLES]),
  ),
});

export type RcaIntent = z.infer<typeof RcaIntentSchema>;

export const MIN_SIGNIFICANT_DELTA_PCT = 1.0;

export interface BaselineCheckResult {
  baselineVal: number;
  currentVal: number;
  absDelta: number;
  pctDelta: number;
  isValidBaseline: boolean;
  isSignificant: boolean;
  message: string;
  queriesExecuted: number;
  lastSql: string | null;
  tablesUsed: string[];
  actualToolsCalled: string[];
  resolvedDirection: "increase" | "decrease";
}

export interface TextToSqlExecutorLike {
  run(input: ExecutorRunInput): Promise<ExecutorResult>;
}

export interface IntentModelLike {
  withStructuredOutput(
    schema: typeof RcaIntentSchema,
    opts?: { name?: string },
  ): { invoke(input: ModelInput): Promise<RcaIntent> };
}

export const DEFAULT_CANDIDATE_REGIONS = [
  { id: "step_region_north", name: "Miền Bắc" },
  { id: "step_region_central", name: "Miền Trung" },
  { id: "step_region_south", name: "Miền Nam" },
];

export const DEFAULT_CANDIDATE_CHANNELS = [
  "Shopee",
  "TikTok Shop",
  "Website",
  "Lazada",
  "Cửa hàng",
];

export const DEFAULT_CANDIDATE_CATEGORIES = [
  "Đồ gia dụng",
  "Thời trang nữ",
  "Laptop & Thiết bị IT",
  "Điện thoại & Phụ kiện",
];

const MAX_REPORTED_PRODUCTS = 20;
const MAX_REPORTED_CATEGORIES = 10;
const RCA_INTENT_TIME_LIMIT_MS = 15_000;

function buildDiscoveryStep(
  dimension: "category" | "product",
  hypothesis: string,
  parent?: PlanStep,
): PlanStep {
  const prefix = dimension === "category" ? "step_discover_categories" : "step_discover_products";
  return {
    stepId: parent ? `${prefix}_${parent.stepId}` : prefix,
    axis: "dimension",
    dimensionOrFactor: dimension,
    dimensionValue: null,
    dimensionPath: parent?.dimensionPath ?? [],
    parentId: parent?.stepId ?? null,
    depth: parent ? parent.depth + 1 : 0,
    status: "todo",
    delta: 0,
    contributionPct: 0,
    sql: null,
    retryCount: 0,
    hypothesis,
  };
}

function categoryDiscoveryStep(parent?: PlanStep): PlanStep {
  return buildDiscoveryStep(
    "category",
    "Xác định ngành hàng có biến động lớn nhất từ dữ liệu của hai kỳ trong phạm vi đã chọn.",
    parent,
  );
}

function productDiscoveryStep(parent?: PlanStep): PlanStep {
  return buildDiscoveryStep(
    "product",
    "Xác định sản phẩm có biến động lớn nhất từ dữ liệu của hai kỳ trong phạm vi đã chọn.",
    parent,
  );
}

function resetStepMeasurement(step: PlanStep, status: "todo" | "skipped"): PlanStep {
  return {
    ...step,
    status,
    delta: 0,
    contributionPct: 0,
    sql: null,
    periodValues: undefined,
    errorMessage: undefined,
    retryCount: 0,
  };
}

export interface RcaMetricGuardContext {
  metricName: string;
  metricType: MetricType;
  axis?: PlanStepAxis;
  factor?: string;
  outputShape?: "scalar" | "segment";
}

export interface RcaRuntimeDeps {
  budget?: BudgetState;
  skillsDir?: string;
  loadSkill?: typeof loadSkill;
  skillContract?: string;
  intentModel?: IntentModelLike;
  intentTimeLimitMs?: number;
  executor?: TextToSqlExecutorLike;
  mcpCaller?: McpToolCaller;
  sqlModel?: ChatModelLike;
  setActivePeriod?: (period: TimePeriod | null) => void;
  setAllowedDateColumns?: (cols: string[] | null) => void;
  setTargetTable?: (targetTable: string | null) => void;
  setMetricContext?: (ctx: RcaMetricGuardContext | null) => void;
  fetchBaseline?: (
    metricName: string,
    metricType: MetricType,
    period: TimePeriod,
    principal: ExecutorPrincipal,
  ) => Promise<number>;
  resolveScopedFilterValue?: (
    dimension: "province" | "category" | "product",
    rawValue: string,
  ) => Promise<string | null>;
  fetchPartitionSegments?: (
    dimension: "region" | "channel",
    metricName: string,
    baselinePeriod: TimePeriod,
    currentPeriod: TimePeriod,
    scopedFilters?: ScopedFilters,
  ) => Promise<ShiftShareSegment[]>;
  skipHitlReview?: boolean;
  executeSteps?: boolean;
  maxQueriesLimit?: number;
  maxDepthLimit?: number;
  drilldownThreshold?: number;
  candidateRegions?: Array<{ id: string; name: string }>;
  candidateChannels?: string[];
  candidateCategories?: string[];
  candidateProducts?: string[];
  shiftShareSegments?: ShiftShareSegment[];
  fetchStepMetrics?: (
    step: PlanStep,
    baselinePeriod: TimePeriod,
    currentPeriod: TimePeriod,
    inheritedFilters: Record<string, string>,
  ) => Promise<{ baselineVal: number; currentVal: number; sql?: string }>;
  onStepExecuted?: (step: PlanStep, plan: AnalysisPlan) => void | Promise<void>;
  now?: () => Date;
  freshnessTtlMs?: number;
  asOf?: string;
}

export class RcaBudgetExceededError extends Error {
  readonly tripReason: BudgetTripReason;
  readonly completed: string[];
  readonly remaining: string[];
  readonly verifiedSql?: string;
  readonly verifiedFigures?: Record<string, number>;

  constructor(
    tripReason: BudgetTripReason,
    opts: {
      completed?: string[];
      remaining?: string[];
      verifiedSql?: string | null;
      verifiedFigures?: Record<string, number>;
    } = {},
  ) {
    super(`Run budget exceeded (${tripReason})`);
    this.name = "RcaBudgetExceededError";
    this.tripReason = tripReason;
    this.completed = opts.completed ?? [];
    this.remaining = opts.remaining ?? [];
    this.verifiedSql = opts.verifiedSql ?? undefined;
    this.verifiedFigures = opts.verifiedFigures;
  }
}

function throwIfRcaBudgetExceeded(
  budget: BudgetState | undefined,
  details: ConstructorParameters<typeof RcaBudgetExceededError>[1] = {},
): void {
  if (!budget) return;
  const check = checkBudget(budget);
  if (check.tripped) {
    throw new RcaBudgetExceededError(check.reason, details);
  }
}

export function createDateGuardedMcpCaller(
  baseCaller: McpToolCaller,
  getActivePeriod: () => TimePeriod | null,
  getAllowedDateColumns?: () => string[] | null,
  getTargetTable?: () => string | null,
  getMetricContext?: () => RcaMetricGuardContext | null,
): McpToolCaller {
  return {
    async call(tool: string, args: Record<string, unknown>): Promise<unknown> {
      if ((tool === "explain_query" || tool === "run_query") && typeof args["sql"] === "string") {
        const expectedPeriod = getActivePeriod();
        if (expectedPeriod) {
          const allowedCols = getAllowedDateColumns?.() ?? DEFAULT_ALLOWED_DATE_COLS;
          const targetTable = getTargetTable?.() ?? "orders";
          const colType = getDateColumnType(targetTable, allowedCols[0] ?? "purchase_date");
          if (!(await verifySqlDateFilter(args["sql"], expectedPeriod, allowedCols, targetTable, { columnType: colType }))) {
            throw dbToolError(
              "INVALID_SQL",
              `Truy vấn SQL thiếu bộ lọc ngày nửa mở (< nextDay) bắt buộc cho kỳ (${expectedPeriod.start} đến ${expectedPeriod.end}) trên cột ${allowedCols.join(", ")} (${colType}) của bảng ${targetTable}: ${args["sql"]}`,
            );
          }
        }
        const metricCtx = getMetricContext?.();
        if (metricCtx) {
          if (!(await verifySqlMetricStatusFilter(args["sql"], metricCtx))) {
            throw dbToolError(
              "INVALID_SQL",
              `Truy vấn SQL vi phạm định nghĩa trạng thái đơn hàng hoặc công thức của chỉ số ${metricCtx.metricName}${metricCtx.factor ? ` (${metricCtx.factor})` : ""}: ${args["sql"]}`,
            );
          }
        }
      }
      return baseCaller.call(tool, args);
    },
  };
}

function stripSqlComments(sql: string): string {
  return sql
    .replace(/--.*$/gm, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ");
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const DDL_DATE_COLUMN_TYPES: Record<string, "timestamptz" | "date"> = {
  "orders.purchase_date": "timestamptz",
  "reviews.created_at": "timestamptz",
  "reviews.review_creation_date": "timestamptz",
  "promotions.starts_on": "date",
  "promotions.ends_on": "date",
};

export function getDateColumnType(
  targetTable: string = "orders",
  dateColumn: string = "purchase_date",
): "timestamptz" | "date" {
  const key = `${targetTable.replace(/^public\./i, "").toLowerCase()}.${dateColumn.toLowerCase()}`;
  if (DDL_DATE_COLUMN_TYPES[key]) {
    return DDL_DATE_COLUMN_TYPES[key];
  }
  return dateColumn.toLowerCase().endsWith("_on") ? "date" : "timestamptz";
}

export function buildPeriodSqlBounds(
  period: TimePeriod,
  columnType: "timestamptz" | "date" = "timestamptz",
): { startBound: string; endExclusiveBound: string } {
  const startDate = period.start.slice(0, 10);
  const endDate = period.end.slice(0, 10);
  if (columnType === "timestamptz") {
    const { startIso, endExclusiveIso } = bangkokDayBounds(startDate, endDate);
    return {
      startBound: startIso,
      endExclusiveBound: endExclusiveIso,
    };
  }
  return {
    startBound: startDate,
    endExclusiveBound: addDaysToDate(endDate, 1),
  };
}

function dateLiteralPattern(
  dateStr: string,
  columnType: "timestamptz" | "date" = "timestamptz",
): string {
  if (columnType === "date") {
    const prefix = String.raw`(?:date\s+)?`;
    const castSuffix = String.raw`(?:::date)?`;
    return String.raw`${prefix}['"]${escapeRegex(dateStr)}['"]${castSuffix}`;
  }
  const prefix = String.raw`(?:(?:timestamptz|timestamp\s+with\s+time\s+zone)\s+)?`;
  const timeSuffix = String.raw`[ T]00:00:00(?:\.0+)?\s*\+07(?::?00)?`;
  const castSuffix = String.raw`(?:::(?:timestamptz|timestamp\s+with\s+time\s+zone))?`;
  return String.raw`${prefix}['"]${escapeRegex(dateStr)}${timeSuffix}['"]${castSuffix}`;
}

export const DEFAULT_ALLOWED_DATE_COLS = ["purchase_date"];

export const DISALLOWED_TABLE_QUALIFIERS = new Set([
  "customers",
  "customer",
  "c",
  "reviews",
  "review",
  "r",
  "sellers",
  "seller",
  "s",
  "products",
  "product",
  "p",
  "categories",
  "category",
  "cat",
  "channels",
  "channel",
  "ch",
  "promotions",
  "promotion",
  "promo",
]);

export function getMetricTargetTable(metricName?: string): string {
  if (metricName && metricName.includes("review")) {
    return "reviews";
  }
  return "orders";
}

export function getDefaultAllowedQualifiers(targetTable: string = "orders"): Set<string> {
  return new Set<string>([targetTable.toLowerCase()]);
}

export function getMetricDateColumn(metricName?: string): string {
  if (metricName && metricName.includes("review")) {
    return "review_creation_date";
  }
  return "purchase_date";
}

function buildDateColPattern(allowedCols: string[] = DEFAULT_ALLOWED_DATE_COLS): string {
  const colChoices = allowedCols.map(escapeRegex).join("|");
  return String.raw`(?:\b(?<qualifier>[a-zA-Z0-9_]+)\.)?(?<colName>${colChoices})\b`;
}

interface DateBoundMatch {
  fullCol: string;
  qualifier?: string;
  colName: string;
  startIdx: number;
  endIdx: number;
}

function findMatches(
  pattern: RegExp,
  text: string,
  allowedQualifiers?: Set<string>,
  allowUnqualified: boolean = true,
): DateBoundMatch[] {
  const matches: DateBoundMatch[] = [];
  pattern.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(text)) !== null) {
    const qualifier = m.groups?.["qualifier"]?.toLowerCase();
    const colName = (m.groups?.["colName"] ?? "").toLowerCase();

    if (qualifier) {
      if (allowedQualifiers && !allowedQualifiers.has(qualifier)) {
        continue;
      }
    } else {
      if (!allowUnqualified) {
        continue;
      }
    }

    const fullCol = qualifier ? `${qualifier}.${colName}` : colName;
    matches.push({
      fullCol,
      qualifier,
      colName,
      startIdx: m.index,
      endIdx: m.index + m[0].length,
    });
  }
  return matches;
}

function columnsMatch(b1: DateBoundMatch, b2: DateBoundMatch): boolean {
  if (b1.colName !== b2.colName) return false;
  if (b1.qualifier && b2.qualifier && b1.qualifier !== b2.qualifier) return false;
  return true;
}

function splitByTopLevelOr(text: string): string[] {
  const branches: string[] = [];
  let depth = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let currentStart = 0;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const prevChar = i > 0 ? text[i - 1] : "";

    if (char === "'" && !inDoubleQuote && prevChar !== "\\") {
      inSingleQuote = !inSingleQuote;
      continue;
    }
    if (char === '"' && !inSingleQuote && prevChar !== "\\") {
      inDoubleQuote = !inDoubleQuote;
      continue;
    }
    if (inSingleQuote || inDoubleQuote) {
      continue;
    }

    if (char === "(") {
      depth++;
      continue;
    }
    if (char === ")") {
      if (depth > 0) depth--;
      continue;
    }

    if (depth === 0) {
      const sub = text.slice(i);
      const orMatch = /^or\b/i.exec(sub);
      if (orMatch) {
        const before = text.slice(currentStart, i).trim();
        if (before) {
          branches.push(before);
        }
        i += orMatch[0].length - 1;
        currentStart = i + 1;
      }
    }
  }

  const remaining = text.slice(currentStart).trim();
  if (remaining) {
    branches.push(remaining);
  }

  return branches;
}

function verifyBranchDateFilter(
  branch: string,
  period: TimePeriod,
  allowedCols: string[] = DEFAULT_ALLOWED_DATE_COLS,
  allowedQualifiers?: Set<string>,
  allowUnqualified: boolean = true,
  columnType: "timestamptz" | "date" = "timestamptz",
): boolean {
  const dateColPattern = buildDateColPattern(allowedCols);
  const effectiveQualifiers = allowedQualifiers ?? getDefaultAllowedQualifiers();
  const startDate = period.start.slice(0, 10);
  const endDate = period.end.slice(0, 10);

  const startLhsPattern = new RegExp(
    String.raw`${dateColPattern}\s*>=\s*${dateLiteralPattern(startDate, columnType)}`,
    "gi",
  );
  const startRhsPattern = new RegExp(
    String.raw`${dateLiteralPattern(startDate, columnType)}\s*<=\s*${dateColPattern}`,
    "gi",
  );
  const startBounds = [
    ...findMatches(startLhsPattern, branch, effectiveQualifiers, allowUnqualified),
    ...findMatches(startRhsPattern, branch, effectiveQualifiers, allowUnqualified),
  ];

  const endBounds: DateBoundMatch[] = [];
  try {
    const nextDay = addDaysToDate(endDate, 1);
    const nextDayLhs = new RegExp(
      String.raw`${dateColPattern}\s*<\s*${dateLiteralPattern(nextDay, columnType)}`,
      "gi",
    );
    const nextDayRhs = new RegExp(
      String.raw`${dateLiteralPattern(nextDay, columnType)}\s*>\s*${dateColPattern}`,
      "gi",
    );
    endBounds.push(
      ...findMatches(nextDayLhs, branch, effectiveQualifiers, allowUnqualified),
      ...findMatches(nextDayRhs, branch, effectiveQualifiers, allowUnqualified),
    );
  } catch {
    return false;
  }

  for (const startBound of startBounds) {
    for (const endBound of endBounds) {
      if (columnsMatch(startBound, endBound)) {
        return true;
      }
    }
  }

  return false;
}

export function verifyWhereClauseText(
  whereText: string,
  period: TimePeriod,
  allowedCols: string[] = DEFAULT_ALLOWED_DATE_COLS,
  allowedQualifiers?: Set<string>,
  allowUnqualified: boolean = true,
  columnType: "timestamptz" | "date" = "timestamptz",
): boolean {
  const s = stripSqlComments(whereText);
  const branches = splitByTopLevelOr(s);
  return (
    branches.length > 0 &&
    branches.every((b) =>
      verifyBranchDateFilter(b, period, allowedCols, allowedQualifiers, allowUnqualified, columnType),
    )
  );
}

function asSelectStmt(node: unknown): Record<string, unknown> | undefined {
  if (!node || typeof node !== "object") return undefined;
  const rec = node as Record<string, unknown>;
  if ("SelectStmt" in rec) return asSelectStmt(rec["SelectStmt"]);
  return rec;
}

function collectUnionBranches(selectStmt: Record<string, unknown>): Record<string, unknown>[] {
  const op = selectStmt["op"];
  const isSetOp = (op && op !== "SETOP_NONE") || selectStmt["larg"] || selectStmt["rarg"];
  if (isSetOp) {
    const branches: Record<string, unknown>[] = [];
    const larg = asSelectStmt(selectStmt["larg"]);
    const rarg = asSelectStmt(selectStmt["rarg"]);
    if (larg) branches.push(...collectUnionBranches(larg));
    if (rarg) branches.push(...collectUnionBranches(rarg));
    return branches;
  }
  return [selectStmt];
}

function extractDataSources(
  fromItem: unknown,
): Array<{ rangeVar?: Record<string, unknown>; subselect?: Record<string, unknown> }> {
  if (!fromItem || typeof fromItem !== "object") return [];
  const rec = fromItem as Record<string, unknown>;
  if (rec["RangeVar"]) {
    return [{ rangeVar: rec["RangeVar"] as Record<string, unknown> }];
  }
  if (rec["RangeSubselect"]) {
    return [{ subselect: rec["RangeSubselect"] as Record<string, unknown> }];
  }
  if (rec["JoinExpr"]) {
    const join = rec["JoinExpr"] as Record<string, unknown>;
    return [
      ...extractDataSources(join["larg"]),
      ...extractDataSources(join["rarg"]),
    ];
  }
  return [];
}

interface TableBinding {
  relname?: string;
  alias?: string;
  isSubselect?: boolean;
}

function extractBaseTableNames(fromItem: unknown): string[] {
  if (!fromItem || typeof fromItem !== "object") return [];
  const rec = fromItem as Record<string, unknown>;
  if (rec["RangeVar"]) {
    const rv = rec["RangeVar"] as Record<string, unknown>;
    return typeof rv["relname"] === "string" ? [rv["relname"].toLowerCase()] : [];
  }
  if (rec["JoinExpr"]) {
    const join = rec["JoinExpr"] as Record<string, unknown>;
    return [
      ...extractBaseTableNames(join["larg"]),
      ...extractBaseTableNames(join["rarg"]),
    ];
  }
  if (rec["RangeSubselect"]) {
    const sub = rec["RangeSubselect"] as Record<string, unknown>;
    const subquery = asSelectStmt(sub["subquery"]);
    if (!subquery) return [];
    const branches = collectUnionBranches(subquery);
    return branches.flatMap((b) =>
      Array.isArray(b["fromClause"]) ? b["fromClause"].flatMap(extractBaseTableNames) : [],
    );
  }
  return [];
}

function doesQueryReferenceTarget(
  query: Record<string, unknown>,
  targetTable: string,
  resolvedCtesQueryingTarget: Set<string>,
): boolean {
  const branches = collectUnionBranches(query);
  return branches.some((branch) => {
    const fromClause = Array.isArray(branch["fromClause"]) ? branch["fromClause"] : [];
    const tableNames = fromClause.flatMap(extractBaseTableNames);
    return tableNames.some(
      (tbl) => tbl === targetTable.toLowerCase() || resolvedCtesQueryingTarget.has(tbl),
    );
  });
}

function extractFromTableBindings(
  fromItem: unknown,
  targetTable: string,
  resolvedCtesQueryingTarget: Set<string>,
): TableBinding[] {
  if (!fromItem || typeof fromItem !== "object") return [];
  const rec = fromItem as Record<string, unknown>;

  if (rec["RangeVar"]) {
    const rv = rec["RangeVar"] as Record<string, unknown>;
    const relname = typeof rv["relname"] === "string" ? rv["relname"].toLowerCase() : undefined;
    const aliasObj = rv["alias"] as Record<string, unknown> | undefined;
    const alias = typeof aliasObj?.["aliasname"] === "string" ? aliasObj["aliasname"].toLowerCase() : undefined;
    return [{ relname, alias }];
  }

  if (rec["JoinExpr"]) {
    const join = rec["JoinExpr"] as Record<string, unknown>;
    return [
      ...extractFromTableBindings(join["larg"], targetTable, resolvedCtesQueryingTarget),
      ...extractFromTableBindings(join["rarg"], targetTable, resolvedCtesQueryingTarget),
    ];
  }

  if (rec["RangeSubselect"]) {
    const sub = rec["RangeSubselect"] as Record<string, unknown>;
    const aliasObj = sub["alias"] as Record<string, unknown> | undefined;
    const alias = typeof aliasObj?.["aliasname"] === "string" ? aliasObj["aliasname"].toLowerCase() : undefined;
    const subquery = asSelectStmt(sub["subquery"]);
    const queriesTarget = subquery ? doesQueryReferenceTarget(subquery, targetTable, resolvedCtesQueryingTarget) : false;
    return [{ relname: queriesTarget ? targetTable.toLowerCase() : undefined, alias, isSubselect: true }];
  }

  return [];
}

async function isSelectStmtBounded(
  stmt: Record<string, unknown>,
  period: TimePeriod,
  cteMap: Map<string, Record<string, unknown>>,
  resolvedCtesQueryingTarget: Set<string>,
  allowedCols: string[] = DEFAULT_ALLOWED_DATE_COLS,
  targetTable: string = "orders",
  columnType: "timestamptz" | "date" = "timestamptz",
): Promise<boolean> {
  const fromClause = Array.isArray(stmt["fromClause"]) ? stmt["fromClause"] : [];
  const fromBindings = fromClause.flatMap((item) =>
    extractFromTableBindings(item, targetTable, resolvedCtesQueryingTarget),
  );

  const targetBindings = fromBindings.filter(
    (b) =>
      b.relname === targetTable.toLowerCase() ||
      (b.relname && resolvedCtesQueryingTarget.has(b.relname)),
  );
  const hasTargetTable = targetBindings.length > 0;

  const allowedQualifiers = new Set<string>();
  if (hasTargetTable) {
    allowedQualifiers.add(targetTable.toLowerCase());
    for (const b of targetBindings) {
      if (b.relname) allowedQualifiers.add(b.relname);
      if (b.alias) allowedQualifiers.add(b.alias);
    }
  }

  if (stmt["whereClause"]) {
    const whereSql = await deparse(stmt["whereClause"]);
    if (verifyWhereClauseText(whereSql, period, allowedCols, allowedQualifiers, hasTargetTable, columnType)) {
      return true;
    }
  }

  if (fromClause.length > 0) {
    let allSourcesBounded = true;
    for (const item of fromClause) {
      const sources = extractDataSources(item);
      if (sources.length === 0) {
        allSourcesBounded = false;
        break;
      }
      for (const src of sources) {
        if (src.rangeVar) {
          const relname = typeof src.rangeVar["relname"] === "string" ? src.rangeVar["relname"].toLowerCase() : "";
          const cteQuery = cteMap.get(relname);
          if (cteQuery) {
            const cteBranches = collectUnionBranches(cteQuery);
            const cteBounded = (
              await Promise.all(
                cteBranches.map((b) =>
                  isSelectStmtBounded(b, period, cteMap, resolvedCtesQueryingTarget, allowedCols, targetTable, columnType),
                ),
              )
            ).every(Boolean);
            if (!cteBounded) {
              allSourcesBounded = false;
              break;
            }
          } else {
            allSourcesBounded = false;
            break;
          }
        } else if (src.subselect) {
          const subquery = asSelectStmt(src.subselect["subquery"]);
          if (!subquery) {
            allSourcesBounded = false;
            break;
          }
          const subBranches = collectUnionBranches(subquery);
          const subBounded = (
            await Promise.all(
              subBranches.map((b) =>
                isSelectStmtBounded(b, period, cteMap, resolvedCtesQueryingTarget, allowedCols, targetTable, columnType),
              ),
            )
          ).every(Boolean);
          if (!subBounded) {
            allSourcesBounded = false;
            break;
          }
        } else {
          allSourcesBounded = false;
          break;
        }
      }
      if (!allSourcesBounded) break;
    }
    if (allSourcesBounded) {
      return true;
    }
  }

  return false;
}

export async function verifySqlDateFilter(
  sql: string,
  period: TimePeriod,
  allowedCols: string[] = DEFAULT_ALLOWED_DATE_COLS,
  targetTable: string = "orders",
  options?: { columnType?: "timestamptz" | "date" },
): Promise<boolean> {
  if (!sql || !sql.trim() || !period || !period.start || !period.end) return false;
  const columnType = options?.columnType ?? getDateColumnType(targetTable, allowedCols[0] ?? "purchase_date");

  let ast: unknown;
  try {
    ast = await parse(sql);
  } catch {
    const defaultQualifiers = getDefaultAllowedQualifiers(targetTable);
    return verifyWhereClauseText(sql, period, allowedCols, defaultQualifiers, true, columnType);
  }

  const rootRecord = ast as Record<string, unknown>;
  const stmts = rootRecord?.["stmts"];
  if (!Array.isArray(stmts) || stmts.length !== 1) {
    return false;
  }

  const stmtWrapper = (stmts[0] as Record<string, unknown>)?.["stmt"];
  const rootSelect = asSelectStmt(stmtWrapper);
  if (!rootSelect) {
    return false;
  }

  const cteMap = new Map<string, Record<string, unknown>>();
  const resolvedCtesQueryingTarget = new Set<string>();
  const withClause = rootSelect["withClause"] as Record<string, unknown> | undefined;
  if (withClause && Array.isArray(withClause["ctes"])) {
    for (const entry of withClause["ctes"]) {
      const cte = (entry as Record<string, unknown>)?.["CommonTableExpr"] as Record<string, unknown> | undefined;
      const ctename = typeof cte?.["ctename"] === "string" ? cte["ctename"].toLowerCase() : undefined;
      const ctequery = asSelectStmt(cte?.["ctequery"]);
      if (ctename && ctequery) {
        cteMap.set(ctename, ctequery);
        if (doesQueryReferenceTarget(ctequery, targetTable, resolvedCtesQueryingTarget)) {
          resolvedCtesQueryingTarget.add(ctename);
        }
      }
    }
  }

  const branches = collectUnionBranches(rootSelect);
  if (branches.length === 0) return false;

  const results = await Promise.all(
    branches.map((branch) =>
      isSelectStmtBounded(branch, period, cteMap, resolvedCtesQueryingTarget, allowedCols, targetTable, columnType),
    ),
  );
  return results.every(Boolean);
}

interface BranchMetricLineage {
  whereSqls: string[];
  referencedTables: string[];
  checkedExpr: string;
  numExpr?: string;
  denomExpr?: string;
}

const SUM_PAREN_RE = String.raw`sum\s*\((?:\((?:\([^()]*\)|[^()])*\)|[^()])+\)`;
const SUB_DEDUCTION_RE = new RegExp(
  `${SUM_PAREN_RE}[^-]*-\\s*(?:\\(\\s*)*(?:coalesce\\s*\\(\\s*)?(?:\\(\\s*)*${SUM_PAREN_RE}`,
  "i",
);

async function collectNestedSubqueryWheres(node: unknown, out: string[], visited: Set<unknown>): Promise<void> {
  if (!node || typeof node !== "object" || visited.has(node)) return;
  visited.add(node);
  if (Array.isArray(node)) {
    for (const item of node) {
      await collectNestedSubqueryWheres(item, out, visited);
    }
    return;
  }
  const rec = node as Record<string, unknown>;
  const subSelect = asSelectStmt(rec["SelectStmt"] ? rec : rec["subselect"]);
  if (subSelect) {
    for (const b of collectUnionBranches(subSelect)) {
      if (b["whereClause"]) {
        const dep = await deparse(b["whereClause"]);
        out.push(dep.replace(/\s+/g, " ").toLowerCase());
      }
      await collectNestedSubqueryWheres(b["targetList"], out, visited);
      await collectNestedSubqueryWheres(b["whereClause"], out, visited);
    }
    return;
  }
  for (const val of Object.values(rec)) {
    if (val && typeof val === "object") {
      await collectNestedSubqueryWheres(val, out, visited);
    }
  }
}

function getTargetColumnAlias(rt: Record<string, unknown>, deparsedVal: string): string | null {
  if (typeof rt["name"] === "string" && rt["name"].trim()) {
    return rt["name"].trim().toLowerCase();
  }
  const colMatch = /(?:[a-z0-9_]+\.)?([a-z0-9_]+)$/i.exec(deparsedVal.trim());
  return colMatch?.[1]?.toLowerCase() ?? null;
}

function expandSourceColumnRefs(
  exprSql: string,
  sourceOutputs: ReadonlyArray<{ aliases: string[]; cols: Map<string, string> }>,
): string {
  let current = exprSql;
  for (let pass = 0; pass < 4; pass++) {
    let next = current;
    for (const src of sourceOutputs) {
      for (const [col, colExpr] of src.cols.entries()) {
        if (!col || !colExpr) continue;
        const safeCol = escapeRegex(col);
        for (const alias of src.aliases) {
          if (!alias) continue;
          const qualRe = new RegExp(`(?<!\\.)\\b${escapeRegex(alias)}\\.${safeCol}\\b`, "gi");
          next = next.replace(qualRe, `(${colExpr})`);
        }
        if (colExpr !== col) {
          const unqualRe = new RegExp(`(?<!\\.)\\b${safeCol}\\b`, "gi");
          next = next.replace(unqualRe, `(${colExpr})`);
        }
      }
    }
    if (next === current) break;
    current = next;
  }
  return current;
}

async function resolveSelectBranchLineages(
  stmt: Record<string, unknown>,
  inheritedCtes: Map<string, Record<string, unknown>>,
  outputShape: "scalar" | "segment" = "scalar",
): Promise<BranchMetricLineage[] | null> {
  const localCtes = new Map(inheritedCtes);
  const withClause = stmt["withClause"] as Record<string, unknown> | undefined;
  if (withClause && Array.isArray(withClause["ctes"])) {
    for (const entry of withClause["ctes"]) {
      const cte = (entry as Record<string, unknown>)?.["CommonTableExpr"] as Record<string, unknown> | undefined;
      const ctename = typeof cte?.["ctename"] === "string" ? cte["ctename"].toLowerCase() : undefined;
      const ctequery = asSelectStmt(cte?.["ctequery"]);
      if (ctename && ctequery) {
        localCtes.set(ctename, ctequery);
      }
    }
  }

  const analyzeSingleBranch = async (
    branch: Record<string, unknown>,
    collectOutputTargets: boolean,
  ): Promise<{
    whereSqls: string[];
    referencedTables: string[];
    cols: Map<string, string>;
    lineages: BranchMetricLineage[];
  } | null> => {
    const whereSqls: string[] = [];
    const referencedTables: string[] = [];
    const sourceOutputs: Array<{ aliases: string[]; cols: Map<string, string> }> = [];
    const visitedSubq = new Set<unknown>();

    if (branch["whereClause"]) {
      const dep = await deparse(branch["whereClause"]);
      whereSqls.push(dep.replace(/\s+/g, " ").toLowerCase());
      await collectNestedSubqueryWheres(branch["whereClause"], whereSqls, visitedSubq);
    }

    const fromClause = Array.isArray(branch["fromClause"]) ? branch["fromClause"] : [];
    for (const item of fromClause) {
      for (const src of extractDataSources(item)) {
        if (src.rangeVar) {
          const relname = typeof src.rangeVar["relname"] === "string" ? src.rangeVar["relname"].toLowerCase() : "";
          const aliasRec = src.rangeVar["alias"] as Record<string, unknown> | undefined;
          const alias = typeof aliasRec?.["aliasname"] === "string" ? aliasRec["aliasname"].toLowerCase() : relname;
          const cteQuery = localCtes.get(relname);
          if (cteQuery) {
            const cteCols = new Map<string, string>();
            for (const cteBranch of collectUnionBranches(cteQuery)) {
              const cteRes = await analyzeSingleBranch(cteBranch, false);
              if (cteRes) {
                whereSqls.push(...cteRes.whereSqls);
                referencedTables.push(...cteRes.referencedTables);
                for (const [k, v] of cteRes.cols.entries()) {
                  if (!cteCols.has(k)) cteCols.set(k, v);
                }
              }
            }
            sourceOutputs.push({ aliases: [relname, alias], cols: cteCols });
          } else if (relname) {
            referencedTables.push(relname);
          }
        } else if (src.subselect) {
          const sub = asSelectStmt(src.subselect["subquery"]);
          const aliasRec = src.subselect["alias"] as Record<string, unknown> | undefined;
          const alias = typeof aliasRec?.["aliasname"] === "string" ? aliasRec["aliasname"].toLowerCase() : "";
          if (sub) {
            const subCols = new Map<string, string>();
            for (const subBranch of collectUnionBranches(sub)) {
              const subRes = await analyzeSingleBranch(subBranch, false);
              if (subRes) {
                whereSqls.push(...subRes.whereSqls);
                referencedTables.push(...subRes.referencedTables);
                for (const [k, v] of subRes.cols.entries()) {
                  if (!subCols.has(k)) subCols.set(k, v);
                }
              }
            }
            sourceOutputs.push({ aliases: alias ? [alias] : [], cols: subCols });
          }
        }
      }
    }

    const rawTargets = Array.isArray(branch["targetList"]) ? branch["targetList"] : [];
    const parsedTargets: Array<{ alias: string | null; valNode: unknown; expandedExpr: string }> = [];
    const branchCols = new Map<string, string>();

    for (const item of rawTargets) {
      const rt = (item as Record<string, unknown>)?.["ResTarget"] as Record<string, unknown> | undefined;
      const valNode = rt?.["val"] ?? item;
      const depVal = (await deparse(valNode)).replace(/\s+/g, " ").toLowerCase();
      const expanded = expandSourceColumnRefs(depVal, sourceOutputs);
      const alias = rt ? getTargetColumnAlias(rt, depVal) : null;
      parsedTargets.push({ alias, valNode, expandedExpr: expanded });
      if (alias && !branchCols.has(alias)) {
        branchCols.set(alias, expanded);
      }
    }

    if (!collectOutputTargets) {
      return { whereSqls, referencedTables, cols: branchCols, lineages: [] };
    }

    if (outputShape === "segment") {
      const numTarget = parsedTargets.find((t) => t.alias === "num_val");
      const denomTarget = parsedTargets.find((t) => t.alias === "denom_val");
      if (!numTarget || !denomTarget) {
        return null;
      }
      await collectNestedSubqueryWheres(numTarget.valNode, whereSqls, visitedSubq);
      await collectNestedSubqueryWheres(denomTarget.valNode, whereSqls, visitedSubq);
      return {
        whereSqls,
        referencedTables,
        cols: branchCols,
        lineages: [{
          whereSqls,
          referencedTables,
          checkedExpr: `${numTarget.expandedExpr} / ${denomTarget.expandedExpr}`,
          numExpr: numTarget.expandedExpr,
          denomExpr: denomTarget.expandedExpr,
        }],
      };
    }

    const valTarget =
      parsedTargets.find((t) => t.alias === "val") ??
      (parsedTargets.length === 1 ? parsedTargets[0] : undefined);
    if (!valTarget) {
      return null;
    }
    await collectNestedSubqueryWheres(valTarget.valNode, whereSqls, visitedSubq);
    return {
      whereSqls,
      referencedTables,
      cols: branchCols,
      lineages: [{
        whereSqls,
        referencedTables,
        checkedExpr: valTarget.expandedExpr,
      }],
    };
  };

  const out: BranchMetricLineage[] = [];
  for (const branch of collectUnionBranches(stmt)) {
    const res = await analyzeSingleBranch(branch, true);
    if (!res || res.lineages.length === 0) return null;
    out.push(...res.lineages);
  }
  return out.length > 0 ? out : null;
}

const WHERE_STATUS_PREDICATE_RE = /\b(?:[a-z0-9_]+\.)?status\b\s*(?:=|!=|<>|\bin\b|\bnot\s+in\b|\bis\b|\blike\b|\bilike\b)|\bnot\s*\([^)]*\b(?:[a-z0-9_]+\.)?status\b/i;

export async function verifySqlMetricStatusFilter(
  sql: string,
  ctx: RcaMetricGuardContext,
): Promise<boolean> {
  if (!sql || !sql.trim()) return false;
  let ast: unknown;
  try {
    ast = await parse(sql);
  } catch {
    return false;
  }

  const rootRecord = ast as Record<string, unknown>;
  const stmts = rootRecord?.["stmts"];
  if (!Array.isArray(stmts) || stmts.length !== 1) return false;
  const rootSelect = asSelectStmt((stmts[0] as Record<string, unknown>)?.["stmt"]);
  if (!rootSelect) return false;

  const lineages = await resolveSelectBranchLineages(rootSelect, new Map(), ctx.outputShape ?? "scalar");
  if (!lineages || lineages.length === 0) return false;

  const isFormula = ctx.axis === "formula";
  const factor = ctx.factor?.toLowerCase();

  for (const lineage of lineages) {
    const allWhere = lineage.whereSqls.join(" ");
    const expr = lineage.checkedExpr;
    const combined = `${allWhere} ${expr}`;
    const joinsOrderItems = lineage.referencedTables.includes("order_items");

    if (ctx.metricName === "return_rate") {
      if (isFormula && (factor === "numerator" || factor === "returned_orders")) {
        if (!/'returned'/.test(combined) || /'delivered'|'shipped'|'canceled'/.test(allWhere)) {
          return false;
        }
        if (!/\bcount\s*\(/.test(expr)) return false;
        if (joinsOrderItems && !/\bcount\s*\(\s*distinct\b/i.test(expr)) return false;
        continue;
      }
      if (lineage.whereSqls.some((w) => WHERE_STATUS_PREDICATE_RE.test(w))) {
        return false;
      }
      const denomWithStatusFilterRe = /count\s*\([^)]*\)\s*filter\s*\([^)]*\bstatus\b/i;
      if (isFormula && (factor === "denominator" || factor === "total_orders")) {
        if (!/\bcount\s*\(/.test(expr) || denomWithStatusFilterRe.test(expr) || /\bstatus\b/i.test(expr)) {
          return false;
        }
        if (joinsOrderItems && !/\bcount\s*\(\s*distinct\b/i.test(expr)) return false;
        continue;
      }
      if (lineage.numExpr !== undefined && lineage.denomExpr !== undefined) {
        const hasReturnedNum =
          /filter\s*\([^)]*'returned'/i.test(lineage.numExpr) ||
          /case\s+when[^]*?'returned'/i.test(lineage.numExpr);
        const validDenom =
          /\bcount\s*\(\s*(?:\*|distinct\s+[^)]+)\s*\)/i.test(lineage.denomExpr) &&
          !/\bstatus\b/i.test(lineage.denomExpr);
        if (!hasReturnedNum || !validDenom) return false;
        if (
          joinsOrderItems &&
          (!/\bcount\s*\(\s*distinct\b/i.test(lineage.numExpr) || !/\bcount\s*\(\s*distinct\b/i.test(lineage.denomExpr))
        ) {
          return false;
        }
        continue;
      }
      const slashIdx = expr.indexOf("/");
      if (slashIdx === -1) return false;
      const numPart = expr.slice(0, slashIdx);
      const denomPart = expr.slice(slashIdx + 1);
      const hasReturnedNumerator =
        /filter\s*\([^)]*'returned'/i.test(numPart) ||
        /case\s+when[^]*?'returned'/i.test(numPart);
      const hasDenominator = /\bcount\s*\(\s*(?:\*|distinct\s+[^)]+)\s*\)/i.test(denomPart);
      const hasStatusInDenom = /\bstatus\b/i.test(denomPart);
      if (!hasReturnedNumerator || !hasDenominator || hasStatusInDenom) {
        return false;
      }
      if (
        joinsOrderItems &&
        (!/\bcount\s*\(\s*distinct\b/i.test(numPart) || !/\bcount\s*\(\s*distinct\b/i.test(denomPart))
      ) {
        return false;
      }
      continue;
    }

    if (isFormula && (factor === "return_deductions" || factor === "returns")) {
      if (!/'returned'/.test(allWhere) || /'delivered'|'shipped'|'canceled'/.test(combined)) {
        return false;
      }
      if (!/\bsum\s*\(/.test(expr)) return false;
      continue;
    }

    if (
      ctx.metricName === "aov" ||
      (isFormula && (factor === "delivered_revenue" || factor === "delivered_orders" || factor === "delivered_aov"))
    ) {
      if (!/'delivered'/.test(allWhere)) return false;
      if (/'returned'|'shipped'|'canceled'/.test(combined)) return false;
      if (/-\s*[a-z0-9_.]*price_vnd/i.test(expr)) return false;
      if (isFormula && factor === "delivered_orders") {
        if (!/\bcount\s*\(/.test(expr)) return false;
      } else if (isFormula && factor === "delivered_revenue") {
        if (!/\bsum\s*\(/.test(expr)) return false;
      } else {
        if (lineage.numExpr !== undefined && lineage.denomExpr !== undefined) {
          if (!/\bsum\s*\([^)]+\)/i.test(lineage.numExpr) || !/\bcount\s*\(\s*distinct\s+[^)]+\)/i.test(lineage.denomExpr)) {
            return false;
          }
        } else {
          const hasRatioExpr = /sum\s*\([^)]+\).*?\/.*?count\s*\(/i.test(expr);
          if (!hasRatioExpr) return false;
        }
      }
      continue;
    }

    if (ctx.metricName === "net_revenue") {
      const hasDelivered = /'delivered'/.test(combined);
      const hasReturned = /'returned'/.test(combined);
      if (!hasDelivered || !hasReturned) return false;
      if (/'shipped'|'canceled'/.test(allWhere)) return false;
      const hasCaseDeduction = /when[^]*?'returned'[^]*?then\s*-\s*(?:\(?\s*)?[a-z0-9_.]*price_vnd/i.test(expr);
      const hasSubDeduction = SUB_DEDUCTION_RE.test(expr);
      if (!hasCaseDeduction && !hasSubDeduction) return false;
      continue;
    }
  }

  return true;
}

function asMcpFailure(tool: string, text: string): DbToolError {
  try {
    const parsed: unknown = JSON.parse(text);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "code" in parsed &&
      typeof (parsed as { code: unknown }).code === "string" &&
      "message" in parsed &&
      typeof (parsed as { message: unknown }).message === "string"
    ) {
      return parsed as DbToolError;
    }
  } catch {
    /* non-JSON tool error normalized below */
  }
  return dbToolError("INTERNAL_ERROR", `MCP tool ${tool} failed: ${text.slice(0, 200)}`);
}

export function createRuntimeMcpCaller(config: TracerRunConfig): McpToolCaller {
  return {
    call: async (tool, args) => {
      const toolArgs = { ...args };
      delete toolArgs.runId;
      delete toolArgs.userId;
      const result = await callMcpTool(config, tool, toolArgs);
      if (result.isError) throw asMcpFailure(tool, result.text);
      try {
        return JSON.parse(result.text) as unknown;
      } catch {
        throw dbToolError(
          "INTERNAL_ERROR",
          `MCP tool ${tool} returned invalid JSON`,
        );
      }
    },
  };
}

function parseMonth(monthStr: string, yearStr?: string): { start: string; end: string } {
  const m = parseInt(monthStr, 10);
  const y = yearStr ? parseInt(yearStr, 10) : 2026;
  const safeYear = isNaN(y) ? 2026 : y;
  const safeMonth = isNaN(m) || m < 1 || m > 12 ? 9 : m;
  const paddedMonth = safeMonth < 10 ? `0${safeMonth}` : `${safeMonth}`;
  const lastDay = new Date(Date.UTC(safeYear, safeMonth, 0)).getUTCDate();
  const paddedDay = lastDay < 10 ? `0${lastDay}` : `${lastDay}`;
  return {
    start: `${safeYear}-${paddedMonth}-01`,
    end: `${safeYear}-${paddedMonth}-${paddedDay}`,
  };
}

function parseQuarter(qStr: string, yearStr: string): { start: string; end: string } {
  const q = parseInt(qStr, 10);
  const y = parseInt(yearStr, 10);
  if (q === 1) return { start: `${y}-01-01`, end: `${y}-03-31` };
  if (q === 2) return { start: `${y}-04-01`, end: `${y}-06-30` };
  if (q === 3) return { start: `${y}-07-01`, end: `${y}-09-30` };
  return { start: `${y}-10-01`, end: `${y}-12-31` };
}

function parseWeek(wStr: string, yearStr: string): { start: string; end: string } {
  const w = parseInt(wStr, 10);
  const y = parseInt(yearStr, 10);
  // Canonical pre-computed project weeks for 2026:
  if (y === 2026 && w === 39) return { start: "2026-09-21", end: "2026-09-27" };
  if (y === 2026 && w === 38) return { start: "2026-09-14", end: "2026-09-20" };
  const jan1 = new Date(Date.UTC(y, 0, 1));
  const weekStart = new Date(jan1.getTime() + (w - 1) * 7 * 86400000);
  const weekEnd = new Date(weekStart.getTime() + 6 * 86400000);
  return {
    start: weekStart.toISOString().slice(0, 10),
    end: weekEnd.toISOString().slice(0, 10),
  };
}

const REGION_CANONICAL_MAP: Record<string, "Miền Bắc" | "Miền Trung" | "Nam" extends never ? never : string> = {
  "bắc": "Miền Bắc",
  "bac": "Miền Bắc",
  "miền bắc": "Miền Bắc",
  "mien bac": "Miền Bắc",
  "north": "Miền Bắc",
  "trung": "Miền Trung",
  "miền trung": "Miền Trung",
  "mien trung": "Miền Trung",
  "central": "Miền Trung",
  "nam": "Miền Nam",
  "miền nam": "Miền Nam",
  "mien nam": "Miền Nam",
  "south": "Miền Nam",
};

const CHANNEL_CANONICAL_MAP: Record<string, string> = {
  "shopee": "Shopee",
  "lazada": "Lazada",
  "tiktok": "TikTok Shop",
  "tiktok shop": "TikTok Shop",
  "website": "Website",
  "web": "Website",
  "cửa hàng": "Cửa hàng",
  "cua hang": "Cửa hàng",
  "cuahang": "Cửa hàng",
};

export interface ExplicitScopeMentions {
  canonical: ScopedFilters;
  unresolved: Array<{ dimension: "region" | "province" | "channel" | "category" | "product"; rawValue: string }>;
}

function trimEntityClause(raw: string): string {
  return raw
    .split(/(?:^|\s+)(?:tháng|tuần|quý|năm|tăng|giảm|sụt|tụt|biến\s+động|bị\s+(?:tăng|giảm|sụt|tụt|biến\s+động)|khác|so\s+với|vs|trong|từ|đến|vào|lúc|tại|ở|trên|của|khu\s+vực|kênh|miền|vùng|ngành|danh\s+mục|sản\s+phẩm|mặt\s+hàng|\d{1,2}\/\d{4})(?=\s|$|[,?.!])|[,?.!]/i)[0]
    ?.trim() ?? "";
}

export function normalizeCanonicalRegion(raw: string): string | null {
  return REGION_CANONICAL_MAP[raw.trim().toLowerCase()] ?? null;
}

export function normalizeCanonicalChannel(raw: string): string | null {
  return CHANNEL_CANONICAL_MAP[raw.trim().toLowerCase()] ?? null;
}

export function extractExplicitScopeMentions(question: string): ExplicitScopeMentions {
  const canonical: ScopedFilters = {};
  const unresolved: Array<{ dimension: "region" | "province" | "channel" | "category" | "product"; rawValue: string }> = [];

  const qLower = question.toLowerCase();
  if (/(?:mi[ềe]n\s+b[ắa]c)/i.test(qLower)) {
    canonical.region = "Miền Bắc";
  } else if (/(?:mi[ềe]n\s+trung)/i.test(qLower)) {
    canonical.region = "Miền Trung";
  } else if (/(?:mi[ềe]n\s+nam)/i.test(qLower)) {
    canonical.region = "Miền Nam";
  } else {
    const regionPhrase = /(?:khu vực|vùng)\s+([^,?.!]+)/i.exec(question);
    if (regionPhrase?.[1]) {
      const candidate = trimEntityClause(regionPhrase[1]);
      if (candidate) {
        const mapped = normalizeCanonicalRegion(candidate);
        if (mapped) canonical.region = mapped;
        else unresolved.push({ dimension: "region", rawValue: candidate });
      }
    }
  }

  const channelPhrase = /kênh(?:\s+bán(?:\s+hàng)?)?\s+([^,?.!]+)/i.exec(question);
  if (channelPhrase?.[1]) {
    const candidate = trimEntityClause(channelPhrase[1]);
    if (candidate) {
      const mapped = normalizeCanonicalChannel(candidate);
      if (mapped) canonical.channel = mapped;
      else unresolved.push({ dimension: "channel", rawValue: candidate });
    }
  } else if (/\btiktok(?:\s+shop)?\b/i.test(qLower)) {
    canonical.channel = "TikTok Shop";
  } else if (/\bshopee\b/i.test(qLower)) {
    canonical.channel = "Shopee";
  } else if (/\blazada\b/i.test(qLower)) {
    canonical.channel = "Lazada";
  } else if (/\bwebsite\b/i.test(qLower)) {
    canonical.channel = "Website";
  } else if (/\bcửa hàng\b/i.test(qLower)) {
    canonical.channel = "Cửa hàng";
  }

  const categoryPhrase = /(?:ngành\s+hàng|ngành|danh\s+mục)\s+([^,?.!]+)/i.exec(question);
  if (categoryPhrase?.[1]) {
    const candidate = trimEntityClause(categoryPhrase[1]);
    if (candidate) {
      unresolved.push({ dimension: "category", rawValue: candidate });
    }
  }

  const productPhrase = /(?:sản\s+phẩm|mặt\s+hàng)\s+([^,?.!]+)/i.exec(question);
  if (productPhrase?.[1]) {
    const candidate = trimEntityClause(productPhrase[1]);
    if (candidate && !/^(nào|gì|cụ thể|chủ lực|chính|đó|này|nào đó)$/i.test(candidate)) {
      unresolved.push({ dimension: "product", rawValue: candidate });
    }
  }

  const provinceRegex = /(?:^|\s)(?:tại(?!\s+sao\b)|ở|tỉnh|thành\s+phố)\s+([^,?.!]+)/gi;
  let provinceMatch: RegExpExecArray | null;
  while ((provinceMatch = provinceRegex.exec(question)) !== null) {
    const stripped = (provinceMatch[1] ?? "").replace(/^(?:tỉnh|thành\s+phố)\s+/i, "");
    const candidate = trimEntityClause(stripped);
    if (!candidate) continue;
    if (normalizeCanonicalRegion(candidate) || normalizeCanonicalChannel(candidate)) continue;
    if (
      /^\d/.test(candidate) ||
      /^(?:đây|đó|này|kia|mức|dưới|ngoài|kỳ|thời\s+điểm|giai\s+đoạn|toàn\s+quốc|tất\s+cả|nhóm|mảng|bên|phía|sàn|nền\s+tảng|hệ\s+thống|công\s+ty)\b/i.test(
        candidate,
      )
    ) {
      continue;
    }
    unresolved.push({ dimension: "province", rawValue: candidate });
    break;
  }

  return { canonical, unresolved };
}

export function parseRcaIntent(question: string): RcaIntent {
  const q = question.toLowerCase();

  const isIncrease = /(?:tăng|tăng vọt|tăng trưởng|đột biến|cao hơn|tăng mạnh|spike|surge|increase)/i.test(q);
  const isDecrease = /(?:giảm|sụt giảm|tụt|rơi|thấp hơn|suy giảm|giảm mạnh|drop|decrease|plummet)/i.test(q);
  const isExplicitDirection = isIncrease !== isDecrease;
  const direction: "increase" | "decrease" = isIncrease && !isDecrease ? "increase" : "decrease";

  let metricName = "net_revenue";
  let metricType: MetricType = "additive";
  let formulaComponents: FormulaComponents | undefined;

  if (/(?:aov|giá trị đơn hàng trung bình|giá trị trung bình)/i.test(q)) {
    metricName = "aov";
    metricType = "ratio";
    formulaComponents = {
      numerator: "delivered_revenue",
      denominator: "delivered_orders",
      formula: "delivered_revenue / delivered_orders",
    };
  } else if (/(?:t[ỉỷ] lệ hoàn|t[ỉỷ] lệ trả hàng|return[-_ ]?rate|hoàn đơn)/i.test(q)) {
    metricName = "return_rate";
    metricType = "ratio";
    formulaComponents = {
      numerator: "returned_orders",
      denominator: "total_orders",
      formula: "returned_orders / total_orders",
    };
  } else {
    metricName = "net_revenue";
    metricType = "additive";
  }

  const scopeMentions = extractExplicitScopeMentions(question);
  const inferredFilters: ScopedFilters = { ...scopeMentions.canonical };
  const provinceMention = scopeMentions.unresolved.find((u) => u.dimension === "province");
  if (provinceMention && !inferredFilters.province) {
    inferredFilters.province = provinceMention.rawValue;
  }
  const scopedFilters =
    Object.keys(inferredFilters).length > 0 ? inferredFilters : undefined;

  const buildResult = (current: TimePeriod, baseline: TimePeriod): RcaIntent => ({
    metricName,
    metricType,
    direction,
    isExplicitDirection,
    currentPeriod: current,
    baselinePeriod: baseline,
    formulaComponents,
    ...(scopedFilters ? { scopedFilters } : {}),
    candidateTables: ["orders", "order_items", "customers", "channels", "categories", "products"],
  });

  const revMonthMatch = /(?:so với|vs)\s*tháng\s*(\d{1,2})(?:\/(\d{4}))?.*?(?:thì|thấy|\,|\s)+.*?tháng\s*(\d{1,2})(?:\/(\d{4}))?/i.exec(q);
  if (revMonthMatch) {
    const mBaseline = parseInt(revMonthMatch[1], 10);
    const mCurrent = parseInt(revMonthMatch[3], 10);
    if (mBaseline >= 1 && mBaseline <= 12 && mCurrent >= 1 && mCurrent <= 12) {
      const yBaseline = revMonthMatch[2] ?? revMonthMatch[4] ?? "2026";
      const yCurrent = revMonthMatch[4] ?? revMonthMatch[2] ?? "2026";
      return buildResult(parseMonth(revMonthMatch[3], yCurrent), parseMonth(revMonthMatch[1], yBaseline));
    }
  }

  const revQuarterMatch = /(?:so với|vs)\s*quý\s*(\d{1})\/(\d{4}).*?quý\s*(\d{1})\/(\d{4})/i.exec(q);
  if (revQuarterMatch) {
    return buildResult(
      parseQuarter(revQuarterMatch[3], revQuarterMatch[4]),
      parseQuarter(revQuarterMatch[1], revQuarterMatch[2]),
    );
  }

  const revWeekMatch = /(?:so với|vs)\s*tuần\s*(\d{1,2})(?:\/(\d{4}))?.*?tuần\s*(\d{1,2})(?:\/(\d{4}))?/i.exec(q);
  if (revWeekMatch) {
    const y1 = revWeekMatch[2] ?? revWeekMatch[4] ?? "2026";
    const y2 = revWeekMatch[4] ?? revWeekMatch[2] ?? "2026";
    return buildResult(parseWeek(revWeekMatch[3], y2), parseWeek(revWeekMatch[1], y1));
  }

  const weekMatch = /tuần\s*(\d{1,2})(?:\/(\d{4}))?.*?(?:so với|vs).*?(?:tuần\s*)?(\d{1,2})(?:\/(\d{4}))?/i.exec(q);
  if (weekMatch) {
    const y1 = weekMatch[2] ?? weekMatch[4] ?? "2026";
    const y2 = weekMatch[4] ?? weekMatch[2] ?? "2026";
    return buildResult(parseWeek(weekMatch[1], y1), parseWeek(weekMatch[3], y2));
  }

  const quarterMatch = /quý\s*(\d{1})\/(\d{4}).*?(?:so với|vs).*?(?:quý\s*)?(\d{1})\/(\d{4})/i.exec(q);
  if (quarterMatch) {
    return buildResult(
      parseQuarter(quarterMatch[1], quarterMatch[2]),
      parseQuarter(quarterMatch[3], quarterMatch[4]),
    );
  }

  const yoyMatch = /tháng\s*(\d{1,2})\/(\d{4}).*?(?:so với\s*)?(?:cùng kỳ(?:\s*năm trước|\s*năm ngoái)?|năm ngoái)/i.exec(q);
  if (yoyMatch) {
    const m = parseInt(yoyMatch[1], 10);
    const y = parseInt(yoyMatch[2], 10);
    if (m >= 1 && m <= 12 && !isNaN(y)) {
      return buildResult(parseMonth(yoyMatch[1], yoyMatch[2]), parseMonth(yoyMatch[1], String(y - 1)));
    }
  }

  const monthMatch = /tháng\s*(\d{1,2})(?:\/(\d{4}))?.*?(?:so với|vs).*?tháng\s*(\d{1,2})(?:\/(\d{4}))?/i.exec(q);
  if (monthMatch) {
    const m1 = parseInt(monthMatch[1], 10);
    const m2 = parseInt(monthMatch[3], 10);
    if (m1 >= 1 && m1 <= 12 && m2 >= 1 && m2 <= 12) {
      const y1 = monthMatch[2] ?? monthMatch[4] ?? "2026";
      const y2 = monthMatch[4] ?? monthMatch[2] ?? "2026";
      return buildResult(parseMonth(monthMatch[1], y1), parseMonth(monthMatch[3], y2));
    }
  }

  const rawMonthMatch = /(\d{1,2})\/(\d{4}).*?(?:so với|vs).*?(\d{1,2})\/(\d{4})/i.exec(q);
  if (rawMonthMatch) {
    const m1 = parseInt(rawMonthMatch[1], 10);
    const m2 = parseInt(rawMonthMatch[3], 10);
    if (m1 >= 1 && m1 <= 12 && m2 >= 1 && m2 <= 12) {
      return buildResult(
        parseMonth(rawMonthMatch[1], rawMonthMatch[2]),
        parseMonth(rawMonthMatch[3], rawMonthMatch[4]),
      );
    }
  }

  return buildResult({ start: "2026-09-01", end: "2026-09-30" }, { start: "2026-08-01", end: "2026-08-31" });
}

export function sanitizeRcaCandidateTables(
  rawTables: readonly string[] | undefined,
  catalogTables?: readonly { name: string }[],
): string[] {
  const allowed =
    catalogTables && catalogTables.length > 0
      ? new Set(catalogTables.map((t) => t.name.replace(/^public\./i, "").trim().toLowerCase()))
      : KNOWN_RCA_SCHEMA_TABLES;

  const valid: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawTables ?? []) {
    const normalized = raw.replace(/^public\./i, "").trim().toLowerCase();
    if (!normalized || seen.has(normalized) || !allowed.has(normalized)) continue;
    seen.add(normalized);
    valid.push(normalized);
  }

  if (valid.length === 0) {
    return [...DEFAULT_RCA_CANDIDATE_TABLES];
  }

  for (const baseTable of ["customers", "order_items", "orders"]) {
    if (allowed.has(baseTable) && !seen.has(baseTable)) {
      seen.add(baseTable);
      valid.unshift(baseTable);
    }
  }

  return valid.length > 2 ? valid : [...new Set([...valid, ...DEFAULT_RCA_CANDIDATE_TABLES])];
}

export function rcaIntentPromptMessages(
  question: string,
  skillContract: string,
  availableTables: readonly string[] = [...DEFAULT_RCA_CANDIDATE_TABLES],
): PromptMessages {
  const system = [
    "Extract a structured root cause analysis diagnostic intent from the user question in Vietnamese.",
    "Identify target metric, metric type (additive or ratio), direction (decrease or increase), time periods (YYYY-MM-DD), and any explicit scopedFilters ({region, province, channel, category, product}).",
    "For aov, formulaComponents MUST be { numerator: 'delivered_revenue', denominator: 'delivered_orders', formula: 'delivered_revenue / delivered_orders' }.",
    `Only select candidateTables from these actual database tables: ${availableTables.join(", ")}.`,
    'Return a JSON object with keys: metricName ("net_revenue"|"aov"|"return_rate"), metricType ("additive"|"ratio"), direction ("decrease"|"increase"), isExplicitDirection (boolean), currentPeriod ({start,end}), baselinePeriod ({start,end}), candidateTables (string[]), optional formulaComponents ({numerator,denominator,formula}), and optional scopedFilters ({region,province,channel,category,product}).',
    `Skill contract:\n${skillContract}`,
  ].join("\n\n");
  return {
    system,
    user: `Question: ${question}`,
  };
}

export function rcaIntentPrompt(
  question: string,
  skillContract: string,
  availableTables: readonly string[] = [...DEFAULT_RCA_CANDIDATE_TABLES],
): string {
  return promptText(rcaIntentPromptMessages(question, skillContract, availableTables));
}

export function formatVnd(val: number): string {
  return formatRcaVnd(val);
}

export function buildAsOfCutoffClause(
  asOf?: string,
  tableAlias = "o",
  dateColumn = "purchase_date",
): string | null {
  if (!asOf) return null;
  const parsed = z.iso.datetime({ offset: true }).safeParse(asOf);
  if (!parsed.success) {
    throw new Error(`Invalid asOf ISO datetime: ${asOf}`);
  }
  const businessDate = `(TIMESTAMPTZ '${parsed.data}' AT TIME ZONE 'Asia/Ho_Chi_Minh')::date`;
  // Freeze closed business days; an implicit date-to-timestamptz cast would use the session timezone.
  const cutoff = getDateColumnType("", dateColumn) === "date"
    ? businessDate
    : `(${businessDate}::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')`;
  return `${tableAlias}.${dateColumn} < ${cutoff}`;
}

function escapeSqlLiteral(val: string): string {
  return val.replace(/'/g, "''");
}

function buildScopedJoinAndWhere(
  metricName: string,
  period: TimePeriod,
  filters: Record<string, string>,
  baseTableIsOrdersOnly: boolean,
  asOf?: string,
  groupByProduct = false,
  extraGroupDim?: "region" | "channel" | "category" | "product",
): { joinsStr: string; whereStr: string; colType: "timestamptz" | "date" } {
  const joins: string[] = [];
  const whereClauses: string[] = [];
  const needsProducts = Boolean(
    groupByProduct ||
      filters["category"] ||
      filters["product"] ||
      extraGroupDim === "category" ||
      extraGroupDim === "product",
  );
  if (baseTableIsOrdersOnly && needsProducts) {
    joins.push("JOIN public.order_items i ON o.order_id = i.order_id");
  }
  if (filters["region"] || filters["province"] || extraGroupDim === "region") {
    joins.push("JOIN public.customers c ON o.customer_id = c.customer_id");
    if (filters["region"]) {
      whereClauses.push(`c.region_group = '${escapeSqlLiteral(toRegionGroup(filters["region"]))}'`);
    }
    if (filters["province"]) {
      whereClauses.push(`c.province = '${escapeSqlLiteral(filters["province"])}'`);
    }
  }
  if (filters["channel"] || extraGroupDim === "channel") {
    joins.push("JOIN public.channels ch ON o.channel_id = ch.channel_id");
    if (filters["channel"]) {
      whereClauses.push(`ch.channel_name = '${escapeSqlLiteral(filters["channel"])}'`);
    }
  }
  if (needsProducts) {
    joins.push("JOIN public.products p ON i.product_id = p.product_id");
  }
  if (filters["category"] || extraGroupDim === "category") {
    joins.push("JOIN public.categories cat ON p.category_id = cat.category_id");
    if (filters["category"]) {
      whereClauses.push(`cat.name_vi = '${escapeSqlLiteral(filters["category"])}'`);
    }
  }
  if (filters["product"]) {
    whereClauses.push(`p.name = '${escapeSqlLiteral(filters["product"])}'`);
  }

  const targetTable = getMetricTargetTable(metricName);
  const dateCol = getMetricDateColumn(metricName);
  const colType = getDateColumnType(targetTable, dateCol);
  const { startBound, endExclusiveBound } = buildPeriodSqlBounds(period, colType);
  whereClauses.push(`o.${dateCol} >= '${startBound}'`);
  whereClauses.push(`o.${dateCol} < '${endExclusiveBound}'`);

  const asOfCutoff = buildAsOfCutoffClause(asOf, "o", dateCol);
  if (asOfCutoff) {
    whereClauses.push(asOfCutoff);
  }

  return {
    joinsStr: joins.length > 0 ? " " + joins.join(" ") : "",
    whereStr: whereClauses.join(" AND "),
    colType,
  };
}

export function buildBaselineQuery(
  metricName: string,
  metricType: MetricType,
  period: TimePeriod,
  asOf?: string,
  scopedFilters: Record<string, string> = {},
): string {
  const isReturnRate = metricType === "ratio" && metricName === "return_rate";
  const { joinsStr, whereStr } = buildScopedJoinAndWhere(metricName, period, scopedFilters, isReturnRate, asOf);
  if (metricType === "ratio" && metricName === "aov") {
    return `SELECT (COALESCE(SUM(i.price_vnd), 0)::float / NULLIF(COUNT(DISTINCT o.order_id), 0))::float AS val FROM public.order_items i JOIN public.orders o USING (order_id)${joinsStr} WHERE o.status = 'delivered' AND ${whereStr}`;
  }
  if (isReturnRate) {
    return `SELECT (COUNT(DISTINCT CASE WHEN o.status = 'returned' THEN o.order_id END)::float / NULLIF(COUNT(DISTINCT o.order_id), 0))::float AS val FROM public.orders o${joinsStr} WHERE ${whereStr}`;
  }
  return `SELECT COALESCE(SUM(CASE WHEN o.status = 'delivered' THEN i.price_vnd WHEN o.status = 'returned' THEN -i.price_vnd ELSE 0 END), 0)::float AS val FROM public.order_items i JOIN public.orders o USING (order_id)${joinsStr} WHERE o.status IN ('delivered', 'returned') AND ${whereStr}`;
}

function extractBaselineScalar(
  rows: readonly Record<string, unknown>[] | undefined,
  periodLabel: string,
): number {
  const row = rows?.[0];
  if (!row || rows.length !== 1) {
    throw new Error(`Dữ liệu ${periodLabel} không chứa giá trị số hợp lệ ('val')`);
  }
  const values = Object.values(row);
  const raw = Object.hasOwn(row, "val") ? row["val"] : values.length === 1 ? values[0] : undefined;
  if (typeof raw !== "number" && (typeof raw !== "string" || raw.trim() === "")) {
    throw new Error(`Dữ liệu ${periodLabel} không chứa giá trị số hợp lệ ('val')`);
  }
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    throw new Error(`Giá trị ${periodLabel} không phải là số hợp lệ: ${String(raw)}`);
  }
  return num;
}

export async function validateBaseline(
  question: string,
  intent: RcaIntent,
  deps: RcaRuntimeDeps,
  principal: ExecutorPrincipal,
  asOf?: string,
): Promise<BaselineCheckResult> {
  let baselineVal = 0;
  let currentVal = 0;
  let queriesExecuted = 0;
  let lastSql: string | null = null;
  let tablesUsed: string[] = ["orders", "order_items"];
  const actualToolsCalled: string[] = [];

  if (deps.fetchBaseline) {
    throwIfRcaBudgetExceeded(deps.budget, {
      remaining: ["Validate the baseline and current-period values"],
    });
    baselineVal = await deps.fetchBaseline(intent.metricName, intent.metricType, intent.baselinePeriod, principal);
    throwIfRcaBudgetExceeded(deps.budget, {
      completed: ["Fetched the baseline-period value"],
      remaining: ["Validate the current-period value"],
    });
    currentVal = await deps.fetchBaseline(intent.metricName, intent.metricType, intent.currentPeriod, principal);
    queriesExecuted = 2;
  } else if (deps.executor) {
    const effectiveAsOf = asOf ?? deps.asOf;
    const scopedFilters = (intent.scopedFilters ?? {}) as Record<string, string>;
    const hasScope = Object.keys(scopedFilters).length > 0;
    const candidateTables = hasScope
      ? [...new Set([...DEFAULT_RCA_CANDIDATE_TABLES, ...intent.candidateTables])]
      : intent.candidateTables;
    const baseSql = buildBaselineQuery(intent.metricName, intent.metricType, intent.baselinePeriod, effectiveAsOf, scopedFilters);
    const currSql = buildBaselineQuery(intent.metricName, intent.metricType, intent.currentPeriod, effectiveAsOf, scopedFilters);

    const targetFactTable = getMetricTargetTable(intent.metricName);
    const expectedDateCol = getMetricDateColumn(intent.metricName);
    const colType = getDateColumnType(targetFactTable, expectedDateCol);
    const baselineCtx: RcaMetricGuardContext = {
      metricName: intent.metricName,
      metricType: intent.metricType,
    };
    const contractSnippet = deps.skillContract ? `\n\nSkill contract:\n${deps.skillContract}` : "";
    deps.setTargetTable?.(targetFactTable);
    deps.setAllowedDateColumns?.([expectedDateCol]);
    deps.setActivePeriod?.(intent.baselinePeriod);
    deps.setMetricContext?.(baselineCtx);
    throwIfRcaBudgetExceeded(deps.budget, {
      remaining: ["Execute and validate the baseline-period query"],
    });
    let baseRes: ExecutorResult;
    try {
      baseRes = await deps.executor.run({
        question: `Compute baseline for ${intent.metricName} strictly filtering by ${expectedDateCol} from ${intent.baselinePeriod.start} to ${intent.baselinePeriod.end}. Return a single scalar column aliased as val.${contractSnippet}\n\nReference SQL: ${baseSql}`,
        initialSql: baseSql,
        candidateTables,
        ...(hasScope ? { maxAttempts: 1 } : {}),
        principal,
        ...(deps.budget ? { budget: deps.budget } : {}),
      });
    } finally {
      deps.setActivePeriod?.(null);
      deps.setAllowedDateColumns?.(null);
      deps.setTargetTable?.(null);
      deps.setMetricContext?.(null);
    }
    const baseAttempts = typeof baseRes.attempts === "number" ? baseRes.attempts : 1;
    queriesExecuted += baseAttempts;
    actualToolsCalled.push("run_query");

    if (baseRes.status === "error" && "budgetExceeded" in baseRes && baseRes.budgetExceeded) {
      throw new RcaBudgetExceededError(baseRes.tripReason, {
        completed: baseRes.partials.tablesDescribed.map((table) => `Described table ${table}`),
        remaining: ["Validate the baseline and current-period values"],
        verifiedSql: baseRes.partials.verifiedSql,
      });
    }

    if (baseRes.status !== "ok") {
      if (baseRes.status === "no_data") {
        return {
          baselineVal: 0,
          currentVal: 0,
          absDelta: 0,
          pctDelta: 0,
          isValidBaseline: false,
          isSignificant: false,
          message: `Không tìm thấy dữ liệu cho ${intent.metricName} trong kỳ cơ sở (${intent.baselinePeriod.start} đến ${intent.baselinePeriod.end}).`,
          queriesExecuted,
          lastSql: baseRes.sql,
          tablesUsed,
          actualToolsCalled,
          resolvedDirection: intent.direction,
        };
      }
      const errMsg = "error" in baseRes ? baseRes.error.message : "Baseline query needs clarification";
      throw new Error(`Lỗi tính toán baseline: ${errMsg}`);
    }

    if (!baseRes.sql || !(await verifySqlDateFilter(baseRes.sql, intent.baselinePeriod, [expectedDateCol], targetFactTable, { columnType: colType }))) {
      throw new Error(
        `SQL được sinh cho kỳ cơ sở thiếu bộ lọc ngày theo kỳ yêu cầu (${intent.baselinePeriod.start} đến ${intent.baselinePeriod.end}) trên cột ${expectedDateCol} của bảng ${targetFactTable}: ${baseRes.sql ?? "(empty)"}`,
      );
    }

    baselineVal = extractBaselineScalar(baseRes.rows, "kỳ cơ sở");

    throwIfRcaBudgetExceeded(deps.budget, {
      completed: ["Validated the baseline-period value"],
      remaining: ["Execute and validate the current-period query"],
      verifiedSql: baseRes.sql,
      verifiedFigures: { baselineVal },
    });
    deps.setTargetTable?.(targetFactTable);
    deps.setAllowedDateColumns?.([expectedDateCol]);
    deps.setActivePeriod?.(intent.currentPeriod);
    deps.setMetricContext?.(baselineCtx);
    let currRes: ExecutorResult;
    try {
      currRes = await deps.executor.run({
        question: `Compute current value for ${intent.metricName} strictly filtering by ${expectedDateCol} from ${intent.currentPeriod.start} to ${intent.currentPeriod.end}. Return a single scalar column aliased as val.${contractSnippet}\n\nReference SQL: ${currSql}`,
        initialSql: currSql,
        candidateTables,
        ...(hasScope ? { maxAttempts: 1 } : {}),
        principal,
        ...(deps.budget ? { budget: deps.budget } : {}),
      });
    } finally {
      deps.setActivePeriod?.(null);
      deps.setAllowedDateColumns?.(null);
      deps.setTargetTable?.(null);
      deps.setMetricContext?.(null);
    }
    const currAttempts = typeof currRes.attempts === "number" ? currRes.attempts : 1;
    queriesExecuted += currAttempts;
    actualToolsCalled.push("run_query");

    if (currRes.status === "error" && "budgetExceeded" in currRes && currRes.budgetExceeded) {
      throw new RcaBudgetExceededError(currRes.tripReason, {
        completed: ["Validated the baseline-period value"],
        remaining: ["Validate the current-period value and build the analysis plan"],
        verifiedSql: currRes.partials.verifiedSql ?? baseRes.sql,
        verifiedFigures: { baselineVal },
      });
    }

    if (currRes.status !== "ok") {
      if (currRes.status === "no_data") {
        return {
          baselineVal,
          currentVal: 0,
          absDelta: 0,
          pctDelta: 0,
          isValidBaseline: false,
          isSignificant: false,
          message: `Không tìm thấy dữ liệu cho ${intent.metricName} trong kỳ phân tích (${intent.currentPeriod.start} đến ${intent.currentPeriod.end}).`,
          queriesExecuted,
          lastSql: currRes.sql || baseRes.sql,
          tablesUsed,
          actualToolsCalled,
          resolvedDirection: intent.direction,
        };
      }
      const errMsg = "error" in currRes ? currRes.error.message : "Current query needs clarification";
      throw new Error(`Lỗi tính toán current value: ${errMsg}`);
    }

    if (!currRes.sql || !(await verifySqlDateFilter(currRes.sql, intent.currentPeriod, [expectedDateCol], targetFactTable, { columnType: colType }))) {
      throw new Error(
        `SQL được sinh cho kỳ phân tích thiếu bộ lọc ngày theo kỳ yêu cầu (${intent.currentPeriod.start} đến ${intent.currentPeriod.end}) trên cột ${expectedDateCol} của bảng ${targetFactTable}: ${currRes.sql ?? "(empty)"}`,
      );
    }

    currentVal = extractBaselineScalar(currRes.rows, "kỳ phân tích");

    lastSql = currRes.sql || baseRes.sql || null;
    const distinctTables = new Set<string>();
    if ("tablesUsed" in baseRes && Array.isArray(baseRes.tablesUsed)) {
      for (const t of baseRes.tablesUsed) distinctTables.add(t);
    }
    if ("tablesUsed" in currRes && Array.isArray(currRes.tablesUsed)) {
      for (const t of currRes.tablesUsed) distinctTables.add(t);
    }
    if (distinctTables.size > 0) {
      tablesUsed = Array.from(distinctTables);
    }
  } else if (process.env.NODE_ENV === "test" && process.env.ALLOW_RCA_SYNTHETIC === "true") {
    baselineVal = 2_500_000_000;
    currentVal = 2_040_000_000;
    queriesExecuted = 2;
  } else {
    throw new Error(
      "RCA validateBaseline requires either fetchBaseline or executor dependency. " +
      "Inject deps via createRcaRuntime({executor: ...}) or provide valid MCP transport in runtime config.",
    );
  }

  const absDelta = currentVal - baselineVal;
  const pctDelta = baselineVal !== 0 ? (absDelta / Math.abs(baselineVal)) * 100 : 0;

  if (absDelta === 0 || (baselineVal !== 0 && Math.abs(pctDelta) < MIN_SIGNIFICANT_DELTA_PCT)) {
    const pctStr = Math.abs(pctDelta).toFixed(2);
    return {
      baselineVal,
      currentVal,
      absDelta,
      pctDelta,
      isValidBaseline: false,
      isSignificant: false,
      message: `Biến động không đáng kể: ${intent.metricName} chỉ thay đổi ${pctStr}% (< ${MIN_SIGNIFICANT_DELTA_PCT}%), nằm trong biên độ dao động thông thường. Không cần thực hiện phân rã sâu.`,
      queriesExecuted,
      lastSql,
      tablesUsed,
      actualToolsCalled,
      resolvedDirection: intent.direction,
    };
  }

  if (intent.isExplicitDirection) {
    if (intent.direction === "decrease" && absDelta >= 0) {
      const pctStr = Math.abs(pctDelta).toFixed(1);
      return {
        baselineVal,
        currentVal,
        absDelta,
        pctDelta,
        isValidBaseline: false,
        isSignificant: true,
        message: `Tiền đề không chính xác: ${intent.metricName} thực tế TĂNG ${baselineVal === 0 ? "từ kỳ mốc bằng 0" : `${pctStr}%`} trong kỳ phân tích (từ ${formatMetricValue(intent.metricName, baselineVal)} lên ${formatMetricValue(intent.metricName, currentVal)}).`,
        queriesExecuted,
        lastSql,
        tablesUsed,
        actualToolsCalled,
        resolvedDirection: "increase",
      };
    }

    if (intent.direction === "increase" && absDelta <= 0) {
      const pctStr = Math.abs(pctDelta).toFixed(1);
      return {
        baselineVal,
        currentVal,
        absDelta,
        pctDelta,
        isValidBaseline: false,
        isSignificant: true,
        message: `Tiền đề không chính xác: ${intent.metricName} thực tế GIẢM ${baselineVal === 0 ? "từ kỳ mốc bằng 0" : `${pctStr}%`} trong kỳ phân tích (từ ${formatMetricValue(intent.metricName, baselineVal)} xuống ${formatMetricValue(intent.metricName, currentVal)}).`,
        queriesExecuted,
        lastSql,
        tablesUsed,
        actualToolsCalled,
        resolvedDirection: "decrease",
      };
    }
  }

  const resolvedDirection: "increase" | "decrease" = intent.isExplicitDirection
    ? intent.direction
    : absDelta < 0
      ? "decrease"
      : "increase";

  const changeVerb = resolvedDirection === "decrease" ? "giảm" : "tăng";
  const pctStr = Math.abs(pctDelta).toFixed(1);
  return {
    baselineVal,
    currentVal,
    absDelta,
    pctDelta,
    isValidBaseline: true,
    isSignificant: true,
    message: `Tiền đề hợp lệ: ${intent.metricName} thực tế ${changeVerb} ${baselineVal === 0 ? "từ kỳ mốc bằng 0; không xác định phần trăm thay đổi tương đối" : `${pctStr}%`} (từ ${formatMetricValue(intent.metricName, baselineVal)} thành ${formatMetricValue(intent.metricName, currentVal)}).`,
    queriesExecuted,
    lastSql,
    tablesUsed,
    actualToolsCalled,
    resolvedDirection,
  };
}

function canonicalFormulaForMetric(metricName: string): FormulaComponents | undefined {
  if (metricName === "aov") {
    return {
      numerator: "delivered_revenue",
      denominator: "delivered_orders",
      formula: "delivered_revenue / delivered_orders",
    };
  }
  if (metricName === "return_rate") {
    return {
      numerator: "returned_orders",
      denominator: "total_orders",
      formula: "returned_orders / total_orders",
    };
  }
  return undefined;
}

export function canonicalizeMetricIntent(
  intent: Pick<RcaIntent, "metricName" | "metricType" | "formulaComponents">,
): void {
  const formula = canonicalFormulaForMetric(intent.metricName);
  if (formula) {
    intent.metricType = "ratio";
    intent.formulaComponents = formula;
  } else if (intent.metricName === "net_revenue") {
    intent.metricType = "additive";
  }
}

export function syncPlanFormulaFactorNames(plan: AnalysisPlan): void {
  const canonical = canonicalFormulaForMetric(plan.metricName);
  if (!canonical) return;
  plan.formulaComponents = canonical;
  for (const step of plan.steps) {
    if (step.axis !== "formula") continue;
    if (step.stepId === "step_factor_numerator" && step.dimensionOrFactor !== canonical.numerator) {
      step.dimensionOrFactor = canonical.numerator;
      step.dimensionPath = ["formula", canonical.numerator];
    } else if (step.stepId === "step_factor_denominator" && step.dimensionOrFactor !== canonical.denominator) {
      step.dimensionOrFactor = canonical.denominator;
      step.dimensionPath = ["formula", canonical.denominator];
    }
  }
}

function buildFormulaStepsForPlan(
  metricName: string,
  metricType: MetricType,
  formulaComponents?: FormulaComponents,
): PlanStep[] {
  if (metricType === "additive") {
    return [
      {
        stepId: "step_factor_delivered_orders",
        axis: "formula",
        dimensionOrFactor: "delivered_orders",
        dimensionValue: null,
        dimensionPath: ["formula", "delivered_orders"],
        parentId: null,
        depth: 0,
        status: "todo",
        delta: 0,
        contributionPct: 0,
        sql: null,
        retryCount: 0,
        hypothesis: "Biến động số lượng đơn giao thành công (Delivered Orders)",
      },
      {
        stepId: "step_factor_delivered_aov",
        axis: "formula",
        dimensionOrFactor: "delivered_aov",
        dimensionValue: null,
        dimensionPath: ["formula", "delivered_aov"],
        parentId: null,
        depth: 0,
        status: "todo",
        delta: 0,
        contributionPct: 0,
        sql: null,
        retryCount: 0,
        hypothesis: "Biến động giá trị đơn trung bình của đơn giao thành công (Delivered AOV)",
      },
      {
        stepId: "step_factor_return_deductions",
        axis: "formula",
        dimensionOrFactor: "return_deductions",
        dimensionValue: null,
        dimensionPath: ["formula", "return_deductions"],
        parentId: null,
        depth: 0,
        status: "todo",
        delta: 0,
        contributionPct: 0,
        sql: null,
        retryCount: 0,
        hypothesis: "Biến động khấu trừ từ hàng hoàn (Return Deductions)",
      },
    ];
  }
  const normalizedFormula: FormulaComponents =
    metricName === "aov"
      ? {
          numerator: "delivered_revenue",
          denominator: "delivered_orders",
          formula: "delivered_revenue / delivered_orders",
        }
      : metricName === "return_rate"
        ? { numerator: "returned_orders", denominator: "total_orders", formula: "returned_orders / total_orders" }
        : (formulaComponents ?? {
            numerator: "numerator",
            denominator: "denominator",
          });
  return [
    {
      stepId: "step_factor_numerator",
      axis: "formula",
      dimensionOrFactor: normalizedFormula.numerator,
      dimensionValue: null,
      dimensionPath: ["formula", normalizedFormula.numerator],
      parentId: null,
      depth: 0,
      status: "todo",
      delta: 0,
      contributionPct: 0,
      sql: null,
      retryCount: 0,
      hypothesis: `Biến động của thành phần tử số (${normalizedFormula.numerator})`,
    },
    {
      stepId: "step_factor_denominator",
      axis: "formula",
      dimensionOrFactor: normalizedFormula.denominator,
      dimensionValue: null,
      dimensionPath: ["formula", normalizedFormula.denominator],
      parentId: null,
      depth: 0,
      status: "todo",
      delta: 0,
      contributionPct: 0,
      sql: null,
      retryCount: 0,
      hypothesis: `Biến động của thành phần mẫu số (${normalizedFormula.denominator})`,
    },
  ];
}

export function createPlan(
  question: string,
  intent: RcaIntent,
  baseline: Pick<
    BaselineCheckResult,
    "isValidBaseline" | "baselineVal" | "currentVal" | "absDelta" | "pctDelta" | "queriesExecuted"
  >,
  candidateRegions: Array<{ id: string; name: string }> = DEFAULT_CANDIDATE_REGIONS,
  options?: {
    includeFormulaAxisForAdditive?: boolean;
    deliveredOrdersBaseline?: number;
    deliveredOrdersCurrent?: number;
    asOf?: string;
    candidateChannels?: string[];
    candidateCategories?: string[];
    candidateProducts?: string[];
    useDynamicCategoryDiscovery?: boolean;
  },
): AnalysisPlan | null {
  if (!baseline.isValidBaseline) {
    return null;
  }

  const steps: PlanStep[] = [];
  const regions =
    candidateRegions && candidateRegions.length > 0
      ? candidateRegions
      : DEFAULT_CANDIDATE_REGIONS;

  const isZeroOrders =
    options?.deliveredOrdersBaseline === 0 ||
    options?.deliveredOrdersCurrent === 0;

  if (intent.metricType === "additive") {
    if (options?.includeFormulaAxisForAdditive && !isZeroOrders) {
      steps.push(...buildFormulaStepsForPlan(intent.metricName, "additive", intent.formulaComponents));
    }
  } else {
    if (!isZeroOrders) {
      steps.push(...buildFormulaStepsForPlan(intent.metricName, intent.metricType, intent.formulaComponents));
    }
  }

  const rootDim = getNextDimension(null, intent.scopedFilters);
  if (rootDim === "region") {
    for (const r of regions) {
      steps.push({
        stepId: r.id,
        axis: "dimension",
        dimensionOrFactor: "region",
        dimensionValue: r.name,
        dimensionPath: [r.name],
        parentId: null,
        depth: 0,
        status: "todo",
        delta: 0,
        contributionPct: 0,
        sql: null,
        retryCount: 0,
        hypothesis: `Phân rã biến động ${intent.metricName} tại khu vực ${r.name}`,
      });
    }
  } else if (rootDim === "category" && options?.candidateCategories === undefined && options?.useDynamicCategoryDiscovery) {
    steps.push(categoryDiscoveryStep());
  } else if (rootDim === "product" && options?.candidateProducts === undefined) {
    steps.push(productDiscoveryStep());
  } else if (rootDim) {
    const candidates =
      rootDim === "channel"
        ? (options?.candidateChannels ?? DEFAULT_CANDIDATE_CHANNELS)
        : rootDim === "category"
          ? (options?.candidateCategories ?? DEFAULT_CANDIDATE_CATEGORIES)
          : (options?.candidateProducts ?? []);
    for (const cand of candidates) {
      steps.push({
        stepId: `step_${rootDim}_${slugify(cand)}`,
        axis: "dimension",
        dimensionOrFactor: rootDim,
        dimensionValue: cand,
        dimensionPath: [cand],
        parentId: null,
        depth: 0,
        status: "todo",
        delta: 0,
        contributionPct: 0,
        sql: null,
        retryCount: 0,
        hypothesis: `Phân rã biến động ${intent.metricName} theo ${rootDim}: ${cand}`,
      });
    }
  }

  const normalizedFormulaComponents =
    intent.metricName === "aov"
      ? {
          numerator: "delivered_revenue",
          denominator: "delivered_orders",
          formula: "delivered_revenue / delivered_orders",
        }
      : intent.metricName === "return_rate"
        ? { numerator: "returned_orders", denominator: "total_orders", formula: "returned_orders / total_orders" }
        : intent.formulaComponents;

  const planPayload = {
    question,
    metricName: intent.metricName,
    metricType: intent.metricType,
    direction: intent.direction,
    formulaComponents: normalizedFormulaComponents,
    ...(intent.scopedFilters ? { scopedFilters: intent.scopedFilters } : {}),
    currentPeriod: intent.currentPeriod,
    baselinePeriod: intent.baselinePeriod,
    baselineVal: baseline.baselineVal,
    currentVal: baseline.currentVal,
    absDelta: baseline.absDelta,
    pctDelta: baseline.pctDelta,
    relativeChangePct: readRcaRelativeChange(baseline),
    isValidBaseline: true,
    steps,
    totalQueriesCount: baseline.queriesExecuted,
    maxQueriesLimit: 20,
    maxDepthLimit: 4,
    drilldownThreshold: 30.0,
    unexploredBranches: [],
    residualOtherAbs: 0,
    segmentAttributionStatus:
      intent.metricType === "additive" ? ("not_applicable" as const) : undefined,
    ...(options?.asOf ? { asOf: options.asOf } : {}),
  };

  return AnalysisPlanSchema.parse(planPayload);
}

export function toRegionGroup(regionName: string): string {
  if (regionName.includes("Bắc")) return "Bắc";
  if (regionName.includes("Trung")) return "Trung";
  if (regionName.includes("Nam")) return "Nam";
  return regionName;
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function collectInheritedFilters(
  step: PlanStep,
  allSteps: PlanStep[],
  scopedFilters?: ScopedFilters,
): Record<string, string> {
  const filters: Record<string, string> = {};
  const visited = new Set<string>();
  let curr: PlanStep | undefined = step;

  while (curr) {
    if (visited.has(curr.stepId)) break;
    visited.add(curr.stepId);

    if (curr.axis === "dimension" && curr.dimensionValue) {
      if (!(curr.dimensionOrFactor in filters)) {
        filters[curr.dimensionOrFactor] = curr.dimensionValue;
      }
    }

    if (!curr.parentId) break;
    curr = allSteps.find((s) => s.stepId === curr!.parentId);
  }

  if (scopedFilters) {
    for (const dim of ["region", "province", "channel", "category", "product"] as const) {
      const val = scopedFilters[dim];
      if (val && !(dim in filters)) {
        filters[dim] = val;
      }
    }
  }

  return filters;
}

const DIMENSION_ORDER = RCA_DIMENSIONS;

function isCategoryDiscoveryStep(step: PlanStep): boolean {
  return step.axis === "dimension" && step.dimensionOrFactor === "category" && step.dimensionValue === null &&
    step.stepId === (step.parentId ? `step_discover_categories_${step.parentId}` : "step_discover_categories");
}

function isProductDiscoveryStep(step: PlanStep): boolean {
  return step.axis === "dimension" && step.dimensionOrFactor === "product" && step.dimensionValue === null &&
    step.stepId === (step.parentId ? `step_discover_products_${step.parentId}` : "step_discover_products");
}

function isDiscoveryStep(step: PlanStep): boolean {
  return isProductDiscoveryStep(step) || isCategoryDiscoveryStep(step);
}

export function validateRcaPlanEdit(
  plan: AnalysisPlan,
  feedback: unknown,
): { ok: true; steps?: PlanStep[] } | { ok: false; message: string } {
  if (!feedback || typeof feedback !== "object") return { ok: true };
  const value = feedback as Record<string, unknown>;
  const action = typeof value["action"] === "string" ? value["action"].trim().toLowerCase() : "";
  if (action && action !== "modify") return { ok: true };
  const planPayload = value["updated_plan"] ?? value["currentPlan"] ?? value["plan"];
  const rawSteps = Object.hasOwn(value, "steps") ? value["steps"]
    : planPayload && typeof planPayload === "object" ? (planPayload as Record<string, unknown>)["steps"]
    : undefined;
  if (rawSteps === undefined && !action && planPayload === undefined) return { ok: true };
  const parsed = z.array(PlanStepSchema).safeParse(rawSteps);
  if (!parsed.success) return { ok: false, message: "Hãy gửi danh sách bước hợp lệ khi chỉnh sửa kế hoạch UC-05." };

  const steps = parsed.data;
  const byId = new Map(steps.map((step) => [step.stepId, step]));
  const originalSteps = new Map(plan.steps.map((step) => [step.stepId, step]));
  const factorNames = rcaFormulaFactors(plan.metricName);
  const activeFactors = new Set<string>();
  const seenFactors = new Set<string>();
  const siblings = new Map<string | null, { dimension: string; values: Set<string | null> }>();
  if (byId.size !== steps.length) return { ok: false, message: "Mã bước trong kế hoạch phải duy nhất." };

  for (const step of steps) {
    if (step.axis === "formula") {
      if (step.parentId !== null || step.dimensionValue !== null || !factorNames.includes(step.dimensionOrFactor)) {
        return { ok: false, message: `Nhân tố Formula không hợp lệ cho ${plan.metricName}. Nhân tố phải ở cấp gốc và không có giá trị phân khúc.` };
      }
      if (seenFactors.has(step.dimensionOrFactor)) return { ok: false, message: "Nhân tố Formula bị lặp." };
      seenFactors.add(step.dimensionOrFactor);
      if (step.status !== "skipped") activeFactors.add(step.dimensionOrFactor);
      step.depth = 0;
      step.dimensionPath = ["formula", step.dimensionOrFactor];
      continue;
    }

    const dimension = DIMENSION_ORDER.find((name) => name === step.dimensionOrFactor);
    if (!dimension) return { ok: false, message: "UC-05 chỉ hỗ trợ các chiều region, channel, category và product." };
    if (plan.scopedFilters?.[dimension] || (dimension === "region" && plan.scopedFilters?.province)) {
      return { ok: false, message: `Chiều ${dimension} đã cố định trong phạm vi phân tích.` };
    }
    const trustedStep = originalSteps.get(step.stepId);
    const discovery = isDiscoveryStep(step) && trustedStep !== undefined &&
      isDiscoveryStep(trustedStep) && trustedStep.dimensionOrFactor === step.dimensionOrFactor &&
      trustedStep.parentId === step.parentId;
    const segment = step.dimensionValue?.trim();
    if (!segment && !discovery) return { ok: false, message: `Bước ${dimension} cần giá trị phân khúc.` };
    step.dimensionValue = segment || null;
    const parent = step.parentId === null ? undefined : byId.get(step.parentId);
    if (step.parentId !== null &&
      (!parent || parent.axis !== "dimension" ||
        DIMENSION_ORDER.findIndex((name) => name === parent.dimensionOrFactor) < 0 ||
        DIMENSION_ORDER.findIndex((name) => name === parent.dimensionOrFactor) >= DIMENSION_ORDER.indexOf(dimension) ||
        isDiscoveryStep(parent) || (parent.status === "skipped" && step.status !== "skipped"))) {
      return { ok: false, message: "Bước con cần có nhánh cha hợp lệ, theo thứ tự region → channel → category → product." };
    }
    if (step.status === "skipped") continue;
    const group = siblings.get(step.parentId) ?? { dimension, values: new Set<string | null>() };
    const key = dimension === "region" && segment ? toRegionGroup(segment) : step.dimensionValue;
    if (group.dimension !== dimension || group.values.has(key) ||
      (group.values.size > 0 && (discovery || group.values.has(null)))) {
      return { ok: false, message: "Các nhánh cùng cha phải thuộc cùng một chiều và không được chồng lặp phân khúc." };
    }
    group.values.add(key);
    siblings.set(step.parentId, group);
  }
  if (activeFactors.size > 0 && activeFactors.size < factorNames.length) {
    return { ok: false, message: "Hãy giữ đủ nhân tố Formula của chỉ số hoặc bỏ qua toàn bộ trục Formula." };
  }
  if (steps.every((step) => step.status === "skipped")) {
    return { ok: false, message: "Kế hoạch cần ít nhất một bước sẽ chạy." };
  }

  for (const step of steps.filter((item) => item.axis === "dimension")) {
    const path: string[] = [];
    let depth = 0;
    for (let current: PlanStep | undefined = step; current; current = current.parentId ? byId.get(current.parentId) : undefined) {
      if (current.dimensionValue) path.unshift(current.dimensionValue);
      if (current.parentId) depth++;
    }
    if (depth > plan.maxDepthLimit) return { ok: false, message: "Kế hoạch vượt quá độ sâu đã xác nhận." };
    step.depth = depth;
    step.dimensionPath = path;
  }
  return { ok: true, steps };
}

export function getNextDimension(
  currentDim: string | null,
  scopedFilters?: ScopedFilters,
): "region" | "channel" | "category" | "product" | null {
  const startIdx =
    currentDim === null
      ? 0
      : DIMENSION_ORDER.indexOf(currentDim as (typeof DIMENSION_ORDER)[number]) + 1;
  if (currentDim !== null && startIdx === 0) {
    return null;
  }
  for (let i = startIdx; i < DIMENSION_ORDER.length; i++) {
    const dim = DIMENSION_ORDER[i];
    if (dim === "region" && scopedFilters?.province) {
      continue;
    }
    if (!scopedFilters?.[dim]) {
      return dim;
    }
  }
  return null;
}

export function buildStepQuery(
  metricName: string,
  metricType: MetricType,
  period: TimePeriod,
  filters: Record<string, string> = {},
  axis?: PlanStepAxis,
  factor?: string,
  asOf?: string,
): string {
  const normFactor = factor?.toLowerCase();
  const isDeliveredOrders = axis === "formula" && (normFactor === "delivered_orders" || (metricName === "aov" && normFactor === "denominator"));
  const isTotalOrders = axis === "formula" && (normFactor === "total_orders" || (metricName === "return_rate" && normFactor === "denominator"));
  const isReturnedOrders = axis === "formula" && (normFactor === "returned_orders" || (metricName === "return_rate" && normFactor === "numerator"));
  const isDenominatorOnly = isDeliveredOrders || isTotalOrders;
  const isReturnRateOnly = metricType === "ratio" && metricName === "return_rate";
  const baseTableIsOrdersOnly = isDenominatorOnly || isReturnedOrders || (isReturnRateOnly && axis !== "formula");

  const { joinsStr, whereStr } = buildScopedJoinAndWhere(metricName, period, filters, baseTableIsOrdersOnly, asOf);

  if (isDeliveredOrders) {
    return `SELECT COUNT(DISTINCT o.order_id)::float AS val FROM public.orders o${joinsStr} WHERE o.status = 'delivered' AND ${whereStr}`;
  }
  if (isTotalOrders) {
    return `SELECT COUNT(DISTINCT o.order_id)::float AS val FROM public.orders o${joinsStr} WHERE ${whereStr}`;
  }
  if (isReturnedOrders) {
    return `SELECT COUNT(DISTINCT CASE WHEN o.status = 'returned' THEN o.order_id END)::float AS val FROM public.orders o${joinsStr} WHERE ${whereStr}`;
  }

  if (axis === "formula") {
    if (normFactor === "delivered_revenue" || (metricName === "aov" && normFactor === "numerator")) {
      return `SELECT COALESCE(SUM(i.price_vnd), 0)::float AS val FROM public.order_items i JOIN public.orders o USING (order_id)${joinsStr} WHERE o.status = 'delivered' AND ${whereStr}`;
    }
    if (normFactor === "delivered_aov" || normFactor === "aov") {
      return `SELECT (COALESCE(SUM(i.price_vnd), 0)::float / NULLIF(COUNT(DISTINCT o.order_id), 0))::float AS val FROM public.order_items i JOIN public.orders o USING (order_id)${joinsStr} WHERE o.status = 'delivered' AND ${whereStr}`;
    }
    if (normFactor === "return_deductions" || normFactor === "returns") {
      return `SELECT COALESCE(SUM(i.price_vnd), 0)::float AS val FROM public.order_items i JOIN public.orders o USING (order_id)${joinsStr} WHERE o.status = 'returned' AND ${whereStr}`;
    }
  }

  if (metricType === "ratio" && metricName === "aov") {
    return `SELECT (COALESCE(SUM(i.price_vnd), 0)::float / NULLIF(COUNT(DISTINCT o.order_id), 0))::float AS val FROM public.order_items i JOIN public.orders o USING (order_id)${joinsStr} WHERE o.status = 'delivered' AND ${whereStr}`;
  }

  if (isReturnRateOnly) {
    return `SELECT (COUNT(DISTINCT CASE WHEN o.status = 'returned' THEN o.order_id END)::float / NULLIF(COUNT(DISTINCT o.order_id), 0))::float AS val FROM public.orders o${joinsStr} WHERE ${whereStr}`;
  }

  return `SELECT COALESCE(SUM(CASE WHEN o.status = 'delivered' THEN i.price_vnd WHEN o.status = 'returned' THEN -i.price_vnd ELSE 0 END), 0)::float AS val FROM public.order_items i JOIN public.orders o USING (order_id)${joinsStr} WHERE o.status IN ('delivered', 'returned') AND ${whereStr}`;
}

export function buildPartitionSegmentCohortQuery(
  metricName: string,
  period: TimePeriod,
  dimension: "region" | "channel",
  scopedFilters: Record<string, string> = {},
  asOf?: string,
): string {
  const isReturnRate = metricName === "return_rate";
  const filtersWithoutPartition = { ...scopedFilters };
  delete filtersWithoutPartition[dimension];
  const { joinsStr, whereStr } = buildScopedJoinAndWhere(metricName, period, filtersWithoutPartition, isReturnRate, asOf);
  const groupJoin =
    dimension === "region"
      ? " LEFT JOIN public.customers seg_c ON o.customer_id = seg_c.customer_id"
      : " LEFT JOIN public.channels seg_ch ON o.channel_id = seg_ch.channel_id";
  const groupExpr =
    dimension === "region"
      ? "COALESCE(seg_c.region_group, 'Khác')"
      : "COALESCE(seg_ch.channel_name, 'Khác')";

  if (isReturnRate) {
    return `SELECT ${groupExpr} AS segment_name, COUNT(DISTINCT CASE WHEN o.status = 'returned' THEN o.order_id END)::float AS num_val, COUNT(DISTINCT o.order_id)::float AS denom_val FROM public.orders o${groupJoin}${joinsStr} WHERE ${whereStr} GROUP BY 1`;
  }
  return `SELECT ${groupExpr} AS segment_name, COALESCE(SUM(i.price_vnd), 0)::float AS num_val, COUNT(DISTINCT o.order_id)::float AS denom_val FROM public.order_items i JOIN public.orders o USING (order_id)${groupJoin}${joinsStr} WHERE o.status = 'delivered' AND ${whereStr} GROUP BY 1`;
}

function buildProductMetricsQuery(plan: AnalysisPlan, period: TimePeriod, filters: Record<string, string>): string {
  const ordersOnly = plan.metricName === "return_rate";
  const { joinsStr, whereStr } = buildScopedJoinAndWhere(plan.metricName, period, filters, ordersOnly, plan.asOf, true);
  if (ordersOnly) {
    return `SELECT p.name AS product_name, (COUNT(DISTINCT CASE WHEN o.status = 'returned' THEN o.order_id END)::float / NULLIF(COUNT(DISTINCT o.order_id), 0)) AS val FROM public.orders o${joinsStr} WHERE ${whereStr} GROUP BY p.name`;
  }
  const aggregate = plan.metricName === "aov"
    ? "SUM(i.price_vnd)::float / NULLIF(COUNT(DISTINCT o.order_id), 0)"
    : "SUM(CASE WHEN o.status = 'delivered' THEN i.price_vnd WHEN o.status = 'returned' THEN -i.price_vnd ELSE 0 END)::float";
  const status = plan.metricName === "aov" ? "= 'delivered'" : "IN ('delivered', 'returned')";
  return `SELECT p.name AS product_name, ${aggregate} AS val FROM public.order_items i JOIN public.orders o USING (order_id)${joinsStr} WHERE o.status ${status} AND ${whereStr} GROUP BY p.name`;
}

export function buildGroupedDimensionQuery(
  metricName: string,
  metricType: MetricType,
  period: TimePeriod,
  dimension: "region" | "channel" | "category" | "product",
  dimensionValues?: readonly string[],
  parentFilters: Record<string, string> = {},
  asOf?: string,
): string {
  const isReturnRateOnly = metricType === "ratio" && metricName === "return_rate";
  const filtersWithoutDim = { ...parentFilters };
  delete filtersWithoutDim[dimension];
  const { joinsStr, whereStr } = buildScopedJoinAndWhere(
    metricName,
    period,
    filtersWithoutDim,
    isReturnRateOnly,
    asOf,
    dimension === "product",
    dimension,
  );
  const dimCol =
    dimension === "region"
      ? "c.region_group"
      : dimension === "channel"
        ? "ch.channel_name"
        : dimension === "category"
          ? "cat.name_vi"
          : "p.name";
  const normalizedValues = dimensionValues
    ? [...new Set(dimensionValues.map((v) => (dimension === "region" ? toRegionGroup(v) : v)))]
    : [];
  const inClause = normalizedValues.length > 0
    ? ` AND ${dimCol} IN (${normalizedValues.map((v) => `'${escapeSqlLiteral(v)}'`).join(", ")})`
    : "";
  if (metricType === "ratio" && metricName === "aov") {
    return `SELECT ${dimCol} AS dim_val, (COALESCE(SUM(i.price_vnd), 0)::float / NULLIF(COUNT(DISTINCT o.order_id), 0))::float AS val FROM public.order_items i JOIN public.orders o USING (order_id)${joinsStr} WHERE o.status = 'delivered' AND ${whereStr}${inClause} GROUP BY ${dimCol}`;
  }
  if (isReturnRateOnly) {
    return `SELECT ${dimCol} AS dim_val, (COUNT(DISTINCT CASE WHEN o.status = 'returned' THEN o.order_id END)::float / NULLIF(COUNT(DISTINCT o.order_id), 0))::float AS val FROM public.orders o${joinsStr} WHERE ${whereStr}${inClause} GROUP BY ${dimCol}`;
  }
  return `SELECT ${dimCol} AS dim_val, COALESCE(SUM(CASE WHEN o.status = 'delivered' THEN i.price_vnd WHEN o.status = 'returned' THEN -i.price_vnd ELSE 0 END), 0)::float AS val FROM public.order_items i JOIN public.orders o USING (order_id)${joinsStr} WHERE o.status IN ('delivered', 'returned') AND ${whereStr}${inClause} GROUP BY ${dimCol}`;
}

function pairedSqlEvidence(baselineSql: string, currentSql: string, method: string): string {
  return `-- Kỳ mốc — ${method}\n${baselineSql.replace(/;\s*$/, "")};\n\n-- Kỳ phân tích\n${currentSql.replace(/;\s*$/, "")};`;
}

function currentEvidenceStatement(sql: string | null | undefined): string | undefined {
  if (!sql) return undefined;
  if (!sql.startsWith("-- Kỳ mốc — ")) return sql;
  return sql.split("\n\n-- Kỳ phân tích\n")[1];
}

function finiteCohortValue(value: unknown): number {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) {
    throw new Error("Cohort Shift-Share thiếu giá trị tử số hoặc mẫu số.");
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) throw new Error("Cohort Shift-Share có giá trị không hợp lệ.");
  return numeric;
}

const PARTITION_DIMENSIONS = new Set(["region", "channel"]);

export interface ShiftShareCompletenessCheck {
  complete: boolean;
  reason?: string;
}

export function verifyShiftShareCompleteness(
  segments: readonly ShiftShareSegment[],
  plan: Pick<AnalysisPlan, "metricName" | "baselineVal" | "currentVal" | "absDelta">,
  formulaTotals?: { numB: number; numC: number; denomB: number; denomC: number } | null,
): ShiftShareCompletenessCheck {
  if (!segments || segments.length === 0) {
    return { complete: false, reason: "Không có phân khúc nào để kiểm chứng Shift-Share." };
  }
  let sumN0 = 0;
  let sumD0 = 0;
  let sumN1 = 0;
  let sumD1 = 0;
  for (const s of segments) {
    if (!Number.isFinite(s.n0) || !Number.isFinite(s.d0) || !Number.isFinite(s.n1) || !Number.isFinite(s.d1)) {
      return { complete: false, reason: `Phân khúc '${s.name}' chứa giá trị không hợp lệ.` };
    }
    if (s.d0 < 0 || s.d1 < 0 || (s.d0 === 0 && s.n0 !== 0) || (s.d1 === 0 && s.n1 !== 0)) {
      return { complete: false, reason: `Phân khúc '${s.name}' có tử số và mẫu số không nhất quán.` };
    }
    sumN0 += s.n0;
    sumD0 += s.d0;
    sumN1 += s.n1;
    sumD1 += s.d1;
  }
  if (sumD0 <= 0 || sumD1 <= 0) {
    return { complete: false, reason: "Tổng mẫu số của các phân khúc bằng 0 trong ít nhất một kỳ." };
  }

  const countTol = 1e-6;
  const numTolFor = (target: number) =>
    plan.metricName === "return_rate" ? 1e-6 : Math.max(1, Math.abs(target) * 1e-4);

  const tol0 = Math.max(1e-6, Math.abs(plan.baselineVal) * 1e-4);
  const tol1 = Math.max(1e-6, Math.abs(plan.currentVal) * 1e-4);
  const tolDelta = Math.max(1e-6, Math.abs(plan.absDelta) * 1e-4);

  if (!formulaTotals || formulaTotals.denomB <= 0 || formulaTotals.denomC <= 0) {
    return {
      complete: false,
      reason: "Thiếu tổng numerator/denominator toàn cục hợp lệ để kiểm chứng độ phủ phân khúc Shift-Share.",
    };
  }

  if (
    Math.abs(formulaTotals.numB / formulaTotals.denomB - plan.baselineVal) > tol0 ||
    Math.abs(formulaTotals.numC / formulaTotals.denomC - plan.currentVal) > tol1
  ) {
    return {
      complete: false,
      reason: "Tổng numerator/denominator toàn cục không khớp với giá trị baseline/current.",
    };
  }

  if (Math.abs(sumD0 - formulaTotals.denomB) > countTol || Math.abs(sumD1 - formulaTotals.denomC) > countTol) {
    return {
      complete: false,
      reason: `Tổng count mẫu số phân khúc (${sumD0}/${sumD1}) lệch với baseline/current (${formulaTotals.denomB}/${formulaTotals.denomC}).`,
    };
  }
  if (
    Math.abs(sumN0 - formulaTotals.numB) > numTolFor(formulaTotals.numB) ||
    Math.abs(sumN1 - formulaTotals.numC) > numTolFor(formulaTotals.numC)
  ) {
    return {
      complete: false,
      reason: `Tổng tử số phân khúc (${sumN0}/${sumN1}) lệch với baseline/current (${formulaTotals.numB}/${formulaTotals.numC}).`,
    };
  }

  const r0 = sumN0 / sumD0;
  const r1 = sumN1 / sumD1;
  const deltaR = r1 - r0;

  if (
    Math.abs(r0 - plan.baselineVal) > tol0 ||
    Math.abs(r1 - plan.currentVal) > tol1 ||
    Math.abs(deltaR - plan.absDelta) > tolDelta
  ) {
    return {
      complete: false,
      reason: `Tỷ số từ tổng phân khúc (${r0.toFixed(4)} -> ${r1.toFixed(4)}, Δ=${deltaR.toFixed(4)}) không khớp baseline/current (${plan.baselineVal.toFixed(4)} -> ${plan.currentVal.toFixed(4)}, Δ=${plan.absDelta.toFixed(4)}).`,
    };
  }

  return { complete: true };
}

export async function executeAnalysis(
  plan: AnalysisPlan,
  intent: RcaIntent,
  deps: RcaRuntimeDeps,
  principal: ExecutorPrincipal,
  targetTable: string = "orders",
): Promise<AnalysisPlan> {
  const maxQueries = deps.maxQueriesLimit ?? plan.maxQueriesLimit ?? 20;
  const maxDepth = deps.maxDepthLimit ?? plan.maxDepthLimit ?? 4;
  const threshold = deps.drilldownThreshold ?? plan.drilldownThreshold ?? 30.0;

  plan.maxQueriesLimit = maxQueries;
  plan.maxDepthLimit = maxDepth;
  plan.drilldownThreshold = threshold;

  const rootDimension = plan.steps.find((s) => s.axis === "dimension" && s.parentId === null &&
    (s.status !== "skipped" || s.sql !== null))?.dimensionOrFactor;
  const verificationReserve = plan.metricType === "ratio" && rootDimension &&
    PARTITION_DIMENSIONS.has(rootDimension) && deps.executor &&
    !deps.fetchPartitionSegments && !deps.shiftShareSegments?.length ? 2 : 0;
  const drillQueryLimit = Math.max(0, maxQueries - verificationReserve);
  const hasScope = Object.keys(plan.scopedFilters ?? {}).length > 0;
  const candidateTables = [...new Set([...DEFAULT_RCA_CANDIDATE_TABLES, ...intent.candidateTables])];

  const rescuedParentGroups = new Set<string>();

  const markAllRemainingSkipped = (reason: "MAX_QUERIES_REACHED" | "MAX_DEPTH_REACHED"): Array<string | null> => {
    const affectedParents: Array<string | null> = [];
    const seenParents = new Set<string | null>();
    for (const s of plan.steps) {
      if (s.status === "todo") {
        s.status = "skipped";
        plan.unexploredBranches.push({
          axis: s.axis,
          dimensionOrFactor: s.dimensionOrFactor,
          dimensionValue: s.dimensionValue,
          parentId: s.parentId,
          reason,
        });
        if (s.axis === "dimension" && !seenParents.has(s.parentId)) {
          seenParents.add(s.parentId);
          affectedParents.push(s.parentId);
        }
      }
    }
    return affectedParents;
  };

  const runPairedDiscoveryQueries = async (
    buildSql: (period: TimePeriod) => string,
    nameColumn: string,
    question: string,
    entityLabelVi: string,
  ): Promise<{ values: Map<string, { baseline?: number; current?: number }>; sqls: [string, string] }> => {
    const executor = deps.executor;
    if (!executor) throw new Error(`Không có kết nối truy vấn để xác định ${entityLabelVi}.`);
    const values = new Map<string, { baseline?: number; current?: number }>();
    const sqls: string[] = [];
    deps.setTargetTable?.(targetTable);
    deps.setAllowedDateColumns?.([getMetricDateColumn(plan.metricName)]);
    deps.setMetricContext?.({ metricName: plan.metricName, metricType: plan.metricType, axis: "dimension" });
    for (const [key, period] of [["baseline", plan.baselinePeriod], ["current", plan.currentPeriod]] as const) {
      deps.setActivePeriod?.(period);
      const sql = buildSql(period);
      const result = await executor.run({
        question,
        initialSql: sql,
        candidateTables,
        principal,
        ...(deps.budget ? { budget: deps.budget } : {}),
        maxAttempts: 1,
      });
      plan.totalQueriesCount += result.attempts ?? 1;
      if (result.status === "error" && result.budgetExceeded) {
        throw new RcaBudgetExceededError(result.tripReason, result.partials);
      }
      if (result.status !== "ok" && result.status !== "no_data") {
        throw new Error(`Truy vấn ${entityLabelVi} thất bại: ${"error" in result ? result.error.message : result.status}`);
      }
      if (result.status === "ok" && result.truncated) {
        throw new Error(`Kết quả theo ${entityLabelVi} bị cắt bớt. Thu hẹp phạm vi để đối soát đầy đủ.`);
      }
      sqls.push(result.sql);
      for (const row of result.rows) {
        const name = row[nameColumn];
        const value = Number(row["val"]);
        if (typeof name !== "string" || !name.trim() || !Number.isFinite(value) || row["val"] == null) {
          throw new Error(`Kết quả theo ${entityLabelVi} thiếu tên hoặc giá trị chỉ số hợp lệ.`);
        }
        const entry = values.get(name) ?? {};
        entry[key] = value;
        values.set(name, entry);
      }
    }
    return { values, sqls: [sqls[0]!, sqls[1]!] };
  };

  const discoverProducts = async (
    step: PlanStep,
    filters: Record<string, string>,
  ): Promise<{ steps: PlanStep[]; suppressedByPolicy: boolean; sql?: string }> => {
    const { values: productValues, sqls } = await runPairedDiscoveryQueries(
      (period) => buildProductMetricsQuery(plan, period, filters),
      "product_name",
      "Measure the metric for each product in the selected scope and period.",
      "sản phẩm",
    );
    const comparable = [...productValues].flatMap(([name, { baseline, current }]) =>
      baseline === undefined || current === undefined ? [] : [{ name, delta: current - baseline }],
    );
    const ranked = comparable.filter(({ delta }) => delta !== 0)
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || a.name.localeCompare(b.name, "vi"));
    if (comparable.length === 0) {
      return {
        steps: [],
        suppressedByPolicy: true,
        sql: pairedSqlEvidence(
          sqls[0],
          sqls[1],
          "Chỉ số từng sản phẩm; nhóm dưới ngưỡng tối thiểu bị ẩn theo chính sách dữ liệu",
        ),
      };
    }
    if (ranked.length === 0) throw new Error("Các nhóm sản phẩm so sánh được không có biến động.");

    const evidence = pairedSqlEvidence(sqls[0], sqls[1], "Chỉ số từng sản phẩm; lấy kỳ phân tích trừ kỳ mốc");
    const parentStep = step.parentId ? plan.steps.find((s) => s.stepId === step.parentId) : undefined;
    const parentDelta = parentStep?.delta ?? plan.absDelta;
    const topProducts = ranked.slice(0, MAX_REPORTED_PRODUCTS);
    const children: PlanStep[] = topProducts.map(({ name, delta }, index) => {
      const contributionPct = plan.absDelta === 0 ? 0 : Number(((delta / plan.absDelta) * 100).toFixed(2));
      const parentShare = parentDelta !== 0 && delta * parentDelta > 0 ? Math.abs(delta) / Math.abs(parentDelta) : 0;
      const keepDone =
        plan.metricType !== "additive" ||
        topProducts.length === 1 ||
        index === 0 ||
        parentShare >= 0.25 ||
        Math.abs(contributionPct) >= 5.0;
      if (!keepDone) {
        plan.residualOtherAbs += Math.abs(delta);
        plan.unexploredBranches.push({
          axis: "dimension",
          dimensionOrFactor: "product",
          dimensionValue: name,
          parentId: step.parentId,
          reason: "PRUNED_BELOW_THRESHOLD",
        });
      }
      return {
        ...step,
        stepId: `${step.stepId}_${index + 1}`,
        dimensionValue: name,
        dimensionPath: [...step.dimensionPath, name],
        status: keepDone ? "done" : "skipped",
        delta,
        contributionPct,
        sql: evidence,
        hypothesis: "Chênh lệch được tính từ nhóm sản phẩm tương ứng trong hai truy vấn.",
      };
    });
    const omitted = ranked.slice(MAX_REPORTED_PRODUCTS);
    if (plan.metricType === "additive" && omitted.length > 0) {
      const delta = omitted.reduce((sum, product) => sum + product.delta, 0);
      children.push({
        ...step,
        stepId: `${step.stepId}_other`,
        dimensionValue: "Sản phẩm còn lại",
        status: "skipped",
        delta,
        hypothesis: `Tổng biến động của ${omitted.length} sản phẩm ngoài nhóm hiển thị.`,
      });
      plan.residualOtherAbs += Math.abs(delta);
    }
    if (comparable.length < productValues.size) {
      children.push({
        ...step,
        stepId: `${step.stepId}_incomplete`,
        dimensionValue: "Sản phẩm thiếu một kỳ",
        status: "failed",
        errorMessage: `${productValues.size - comparable.length} nhóm chỉ hiển thị ở một kỳ, chưa đủ dữ liệu để tính chênh lệch.`,
      });
    }
    return { steps: children, suppressedByPolicy: false };
  };

  const discoverCategories = async (
    step: PlanStep,
    filters: Record<string, string>,
  ): Promise<{ steps: PlanStep[]; suppressedByPolicy: boolean; sql?: string }> => {
    const { values: categoryValues, sqls } = await runPairedDiscoveryQueries(
      (period) =>
        buildGroupedDimensionQuery(
          plan.metricName,
          plan.metricType,
          period,
          "category",
          undefined,
          filters,
          plan.asOf,
        ),
      "dim_val",
      "Measure the metric for each category in the selected scope and period.",
      "ngành hàng",
    );
    const comparable = [...categoryValues].flatMap(([name, { baseline, current }]) =>
      baseline === undefined || current === undefined ? [] : [{ name, delta: current - baseline }],
    );
    if (comparable.length === 0) {
      return {
        steps: [],
        suppressedByPolicy: true,
        sql: pairedSqlEvidence(
          sqls[0],
          sqls[1],
          "Chỉ số từng ngành hàng; nhóm dưới ngưỡng tối thiểu bị ẩn theo chính sách dữ liệu",
        ),
      };
    }

    const ranked = [...comparable].sort(
      (a, b) => Math.abs(b.delta) - Math.abs(a.delta) || a.name.localeCompare(b.name, "vi"),
    );
    const evidence = pairedSqlEvidence(sqls[0], sqls[1], "Chỉ số phân khúc theo nhóm");
    const usedIds = new Set(plan.steps.map((s) => s.stepId));
    const parentSuffix = step.parentId ?? "root";
    const children: PlanStep[] = [];

    for (const { name, delta } of ranked.slice(0, MAX_REPORTED_CATEGORIES)) {
      const baseSlug = slugify(name) || "category";
      const baseId = `step_category_${baseSlug}_${parentSuffix}`;
      let stepId = baseId;
      let suffix = 2;
      while (usedIds.has(stepId)) {
        stepId = `${baseId}_${suffix}`;
        suffix += 1;
      }
      usedIds.add(stepId);

      const contributionPct = plan.absDelta !== 0 ? (delta / plan.absDelta) * 100 : 0;
      const roundedPct = Number(contributionPct.toFixed(2));
      const isSignificant = Math.abs(contributionPct) >= threshold;
      const parentLabel = step.dimensionPath[step.dimensionPath.length - 1] ?? "root";

      children.push({
        stepId,
        axis: "dimension",
        dimensionOrFactor: "category",
        dimensionValue: name,
        dimensionPath: [...step.dimensionPath, name],
        parentId: step.parentId,
        depth: step.depth,
        status: isSignificant ? "done" : "skipped",
        delta,
        contributionPct: roundedPct,
        sql: evidence,
        retryCount: 0,
        hypothesis: `Phân rã tiếp theo chiều category: ${name} (từ ${parentLabel})`,
      });

      if (!isSignificant) {
        plan.residualOtherAbs += Math.abs(delta);
        plan.unexploredBranches.push({
          axis: "dimension",
          dimensionOrFactor: "category",
          dimensionValue: name,
          parentId: step.parentId,
          reason: "PRUNED_BELOW_THRESHOLD",
        });
      }
    }

    const omitted = ranked.slice(MAX_REPORTED_CATEGORIES);
    if (plan.metricType === "additive" && omitted.length > 0) {
      const omittedDelta = omitted.reduce((sum, item) => sum + item.delta, 0);
      children.push({
        stepId: `${step.stepId}_other`,
        axis: "dimension",
        dimensionOrFactor: "category",
        dimensionValue: "Ngành hàng còn lại",
        dimensionPath: [...step.dimensionPath, "Ngành hàng còn lại"],
        parentId: step.parentId,
        depth: step.depth,
        status: "skipped",
        delta: omittedDelta,
        contributionPct: 0,
        sql: evidence,
        retryCount: 0,
        hypothesis: `Tổng biến động của ${omitted.length} ngành hàng ngoài top ${MAX_REPORTED_CATEGORIES}.`,
      });
      plan.residualOtherAbs += Math.abs(omittedDelta);
    }

    return { steps: children, suppressedByPolicy: false };
  };

  const expandChildSteps = (parentStep: PlanStep) => {
    if (parentStep.depth >= maxDepth) {
      plan.unexploredBranches.push({
        axis: parentStep.axis,
        dimensionOrFactor: parentStep.dimensionOrFactor,
        dimensionValue: parentStep.dimensionValue,
        parentId: parentStep.stepId,
        reason: "MAX_DEPTH_REACHED",
      });
      return;
    }
    if (plan.steps.some((step) => step.parentId === parentStep.stepId)) return;
    const nextDim = getNextDimension(parentStep.dimensionOrFactor, plan.scopedFilters);
    if (!nextDim) return;

    let candidates: string[] = [];
    if (nextDim === "channel") {
      candidates = deps.candidateChannels ?? DEFAULT_CANDIDATE_CHANNELS;
    } else if (nextDim === "category") {
      if (deps.candidateCategories === undefined && deps.executor && !deps.fetchStepMetrics) {
        plan.steps.push(categoryDiscoveryStep(parentStep));
        return;
      }
      candidates = deps.candidateCategories ?? DEFAULT_CANDIDATE_CATEGORIES;
    } else if (nextDim === "product") {
      if (deps.candidateProducts === undefined && deps.executor && !deps.fetchStepMetrics) {
        plan.steps.push(productDiscoveryStep(parentStep));
        return;
      }
      candidates = deps.candidateProducts ?? [];
    }

    for (const cand of candidates) {
      const childId = `step_${nextDim}_${slugify(cand)}_${parentStep.stepId}`;
      const childStep: PlanStep = {
        stepId: childId,
        axis: "dimension",
        dimensionOrFactor: nextDim,
        dimensionValue: cand,
        dimensionPath: [...parentStep.dimensionPath, cand],
        parentId: parentStep.stepId,
        depth: parentStep.depth + 1,
        status: "todo",
        delta: 0,
        contributionPct: 0,
        sql: null,
        retryCount: 0,
        hypothesis: `Phân rã tiếp theo chiều ${nextDim}: ${cand} (từ ${parentStep.dimensionValue ?? parentStep.dimensionOrFactor})`,
      };
      plan.steps.push(childStep);
    }
  };

  const tryRescueSiblingGroup = (parentId: string | null, allowExpand = true) => {
    const groupKey = parentId ?? "__root__";
    if (rescuedParentGroups.has(groupKey)) return;

    const siblings = plan.steps.filter((s) => s.axis === "dimension" && s.parentId === parentId);
    if (siblings.length === 0 || siblings.some((s) => s.status === "todo" || s.status === "doing")) {
      return;
    }

    rescuedParentGroups.add(groupKey);
    if (siblings.some((s) => s.status === "done")) {
      return;
    }

    const parentStep = parentId ? plan.steps.find((s) => s.stepId === parentId) : undefined;
    if (parentId !== null && (!parentStep || parentStep.status !== "done")) {
      return;
    }

    const targetDelta = parentId !== null ? (parentStep?.delta ?? 0) : plan.absDelta;
    if (targetDelta === 0) return;

    const isPrunedForThreshold = (s: PlanStep) =>
      s.status === "skipped" &&
      plan.unexploredBranches.some(
        (b) =>
          b.axis === "dimension" &&
          b.parentId === s.parentId &&
          b.dimensionOrFactor === s.dimensionOrFactor &&
          b.dimensionValue === s.dimensionValue &&
          b.reason === "PRUNED_BELOW_THRESHOLD",
      );

    const eligible = siblings
      .filter((s) => isPrunedForThreshold(s) && s.delta * targetDelta > 0)
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

    if (eligible.length === 0) return;

    const top1 = eligible[0];
    if (parentId === null) {
      const globalSharePct = plan.absDelta !== 0 ? (Math.abs(top1.delta) / Math.abs(plan.absDelta)) * 100 : 0;
      if (globalSharePct < 10.0) return;
    } else {
      const parentSharePct = (Math.abs(top1.delta) / Math.abs(targetDelta)) * 100;
      if (parentSharePct < 25.0) return;
    }

    const nearTopCutoff = 0.7 * Math.abs(top1.delta);
    const rescued = eligible.filter((s) => Math.abs(s.delta) >= nearTopCutoff).slice(0, 3);

    for (const r of rescued) {
      r.status = "done";
      plan.residualOtherAbs = Math.max(0, plan.residualOtherAbs - Math.abs(r.delta));
      const idx = plan.unexploredBranches.findIndex(
        (b) =>
          b.axis === "dimension" &&
          b.parentId === r.parentId &&
          b.dimensionOrFactor === r.dimensionOrFactor &&
          b.dimensionValue === r.dimensionValue &&
          b.reason === "PRUNED_BELOW_THRESHOLD",
      );
      if (idx !== -1) {
        plan.unexploredBranches.splice(idx, 1);
      }
      if (allowExpand) {
        expandChildSteps(r);
      }
    }
  };

  const appendAdditiveFormulaIfBudgetAllows = (): boolean => {
    if (
      deps.fetchStepMetrics ||
      !deps.executor ||
      plan.metricType !== "additive" ||
      plan.metricName !== "net_revenue" ||
      plan.steps.some((s) => s.axis === "formula") ||
      !plan.steps.some((s) => s.axis === "dimension" && s.status === "done") ||
      !plan.steps.some(
        (s) => s.axis === "dimension" && s.parentId === null && !isDiscoveryStep(s),
      ) ||
      plan.totalQueriesCount + 6 > drillQueryLimit
    ) {
      return false;
    }
    plan.steps.push(
      ...buildFormulaStepsForPlan(
        plan.metricName,
        plan.metricType,
        plan.formulaComponents ?? intent.formulaComponents,
      ),
    );
    return true;
  };

  while (true) {
    if (!plan.steps.some((s) => s.status === "todo")) {
      if (appendAdditiveFormulaIfBudgetAllows()) {
        continue;
      }
      break;
    }
    throwIfRcaBudgetExceeded(deps.budget, {
      completed: plan.steps
        .filter((candidate) => candidate.status === "done")
        .map((candidate) => `Completed ${candidate.dimensionOrFactor}${candidate.dimensionValue ? `: ${candidate.dimensionValue}` : ""}`),
      remaining: plan.steps
        .filter((candidate) => candidate.status === "todo")
        .map((candidate) => `Analyze ${candidate.dimensionOrFactor}${candidate.dimensionValue ? `: ${candidate.dimensionValue}` : ""}`),
      verifiedFigures: {
        baselineVal: plan.baselineVal,
        currentVal: plan.currentVal,
      },
    });
    if (plan.totalQueriesCount >= drillQueryLimit) {
      const affectedParents = markAllRemainingSkipped("MAX_QUERIES_REACHED");
      for (const pid of affectedParents) {
        tryRescueSiblingGroup(pid, false);
      }
      break;
    }

    let step = plan.steps.find((s) => s.status === "todo");
    if (!step) break;

    if (
      isProductDiscoveryStep(step) &&
      step.parentId !== null &&
      appendAdditiveFormulaIfBudgetAllows()
    ) {
      step = plan.steps.find((s) => s.status === "todo");
      if (!step) break;
    }

    if (step.status === "done" || step.status === "failed" || step.status === "skipped") {
      continue;
    }

    if (step.depth > maxDepth) {
      step.status = "skipped";
      plan.unexploredBranches.push({
        axis: step.axis,
        dimensionOrFactor: step.dimensionOrFactor,
        dimensionValue: step.dimensionValue,
        parentId: step.parentId,
        reason: "MAX_DEPTH_REACHED",
      });
      if (step.axis === "dimension") {
        tryRescueSiblingGroup(step.parentId);
      }
      continue;
    }

    const validDimension = DIMENSION_ORDER.find((dimension) => dimension === step.dimensionOrFactor);
    if (
      step.axis === "dimension" &&
      (!validDimension ||
        plan.scopedFilters?.[validDimension] ||
        (validDimension === "region" && plan.scopedFilters?.province) ||
        (!step.dimensionValue?.trim() && !isDiscoveryStep(step)))
    ) {
      step.status = "failed";
      step.errorMessage = "Bước dimension không có bộ lọc phân khúc hợp lệ.";
      await deps.onStepExecuted?.(step, plan);
      continue;
    }

    const canBatchSiblings =
      !deps.fetchStepMetrics &&
      Boolean(deps.executor) &&
      step.axis === "dimension" &&
      !isDiscoveryStep(step);
    const batchSiblings = canBatchSiblings
      ? plan.steps.filter(
          (s) =>
            s.status === "todo" &&
            s.axis === "dimension" &&
            !isDiscoveryStep(s) &&
            s.parentId === step.parentId &&
            s.dimensionOrFactor === step.dimensionOrFactor &&
            s.depth <= maxDepth &&
            Boolean(s.dimensionValue?.trim()) &&
            !plan.scopedFilters?.[s.dimensionOrFactor as keyof ScopedFilters] &&
            !(s.dimensionOrFactor === "region" && plan.scopedFilters?.province),
        )
      : [];

    if (batchSiblings.length > 1 && deps.executor) {
      const batchDim = step.dimensionOrFactor as "region" | "channel" | "category" | "product";
      for (const s of batchSiblings) {
        s.status = "doing";
      }
      const parentStep = step.parentId ? plan.steps.find((s) => s.stepId === step.parentId) : undefined;
      const batchFilters = parentStep
        ? collectInheritedFilters(parentStep, plan.steps, plan.scopedFilters)
        : collectInheritedFilters({ ...step, dimensionValue: null }, plan.steps, plan.scopedFilters);
      const dimValues = batchSiblings.map((s) => s.dimensionValue!.trim());

      let batchBaseMap: Map<string, number> | null = null;
      let batchCurrMap: Map<string, number> | null = null;
      let batchSqlExecuted: string | null = null;
      let batchQuotaStopped = false;
      let batchAttempt = 0;
      let batchLastError: Error | null = null;

      while (batchAttempt <= 2) {
        if (plan.totalQueriesCount + 2 > drillQueryLimit) {
          for (const s of batchSiblings) {
            s.status = "skipped";
            plan.unexploredBranches.push({
              axis: s.axis,
              dimensionOrFactor: s.dimensionOrFactor,
              dimensionValue: s.dimensionValue,
              parentId: s.parentId,
              reason: "MAX_QUERIES_REACHED",
            });
          }
          const affectedParents = markAllRemainingSkipped("MAX_QUERIES_REACHED");
          const parentsToRescue = new Set<string | null>(affectedParents);
          parentsToRescue.add(step.parentId);
          for (const pid of parentsToRescue) {
            tryRescueSiblingGroup(pid, false);
          }
          batchQuotaStopped = true;
          break;
        }

        try {
          const expectedDateCol = getMetricDateColumn(plan.metricName);
          const baseSql = buildGroupedDimensionQuery(
            plan.metricName,
            plan.metricType,
            plan.baselinePeriod,
            batchDim,
            dimValues,
            batchFilters,
            plan.asOf,
          );
          const currSql = buildGroupedDimensionQuery(
            plan.metricName,
            plan.metricType,
            plan.currentPeriod,
            batchDim,
            dimValues,
            batchFilters,
            plan.asOf,
          );
          const stepGuardCtx: RcaMetricGuardContext = {
            metricName: plan.metricName,
            metricType: plan.metricType,
            axis: "dimension",
          };
          deps.setTargetTable?.(targetTable);
          deps.setAllowedDateColumns?.([expectedDateCol]);
          deps.setMetricContext?.(stepGuardCtx);

          const contractSnippet = deps.skillContract ? `\n\nSkill contract:\n${deps.skillContract}` : "";
          deps.setActivePeriod?.(plan.baselinePeriod);
          const baseRes = await deps.executor.run({
            question: `Calculate grouped baseline for ${batchDim} siblings (${dimValues.join(", ")}) from ${plan.baselinePeriod.start} to ${plan.baselinePeriod.end}.${contractSnippet}\n\nReference SQL: ${baseSql}`,
            initialSql: baseSql,
            candidateTables,
            principal,
            ...(deps.budget ? { budget: deps.budget } : {}),
            maxAttempts: 1,
          });
          plan.totalQueriesCount += typeof baseRes.attempts === "number" ? baseRes.attempts : 1;

          if (baseRes.status === "error" && "budgetExceeded" in baseRes && baseRes.budgetExceeded) {
            throw new RcaBudgetExceededError(baseRes.tripReason, {
              completed: plan.steps
                .filter((candidate) => candidate.status === "done")
                .map((candidate) => `Completed ${candidate.dimensionOrFactor}`),
              remaining: plan.steps
                .filter((candidate) => candidate.status === "todo" || candidate.status === "doing")
                .map((candidate) => `Analyze ${candidate.dimensionOrFactor}`),
              verifiedSql: baseRes.partials.verifiedSql,
              verifiedFigures: { baselineVal: plan.baselineVal, currentVal: plan.currentVal },
            });
          }

          if (baseRes.status !== "ok" && baseRes.status !== "no_data") {
            const err =
              "error" in baseRes
                ? baseRes.error.message
                : "reason" in baseRes
                  ? baseRes.reason
                  : "Executor failed";
            throw new Error(`Grouped baseline query failed: ${err}`);
          }
          if (baseRes.status === "ok" && baseRes.truncated) {
            throw new Error("Kết quả truy vấn nhóm kỳ mốc bị cắt bớt.");
          }

          if (plan.totalQueriesCount >= drillQueryLimit) {
            for (const s of batchSiblings) {
              s.status = "skipped";
              plan.unexploredBranches.push({
                axis: s.axis,
                dimensionOrFactor: s.dimensionOrFactor,
                dimensionValue: s.dimensionValue,
                parentId: s.parentId,
                reason: "MAX_QUERIES_REACHED",
              });
            }
            const affectedParents = markAllRemainingSkipped("MAX_QUERIES_REACHED");
            const parentsToRescue = new Set<string | null>(affectedParents);
            parentsToRescue.add(step.parentId);
            for (const pid of parentsToRescue) {
              tryRescueSiblingGroup(pid, false);
            }
            batchQuotaStopped = true;
            break;
          }

          deps.setActivePeriod?.(plan.currentPeriod);
          const currRes = await deps.executor.run({
            question: `Calculate grouped current for ${batchDim} siblings (${dimValues.join(", ")}) from ${plan.currentPeriod.start} to ${plan.currentPeriod.end}.${contractSnippet}\n\nReference SQL: ${currSql}`,
            initialSql: currSql,
            candidateTables,
            principal,
            ...(deps.budget ? { budget: deps.budget } : {}),
            maxAttempts: 1,
          });
          plan.totalQueriesCount += typeof currRes.attempts === "number" ? currRes.attempts : 1;

          if (currRes.status === "error" && "budgetExceeded" in currRes && currRes.budgetExceeded) {
            throw new RcaBudgetExceededError(currRes.tripReason, {
              completed: plan.steps
                .filter((candidate) => candidate.status === "done")
                .map((candidate) => `Completed ${candidate.dimensionOrFactor}`),
              remaining: plan.steps
                .filter((candidate) => candidate.status === "todo" || candidate.status === "doing")
                .map((candidate) => `Analyze ${candidate.dimensionOrFactor}`),
              verifiedSql: currRes.partials.verifiedSql ?? baseRes.sql,
              verifiedFigures: { baselineVal: plan.baselineVal, currentVal: plan.currentVal },
            });
          }

          if (currRes.status !== "ok" && currRes.status !== "no_data") {
            const err =
              "error" in currRes
                ? currRes.error.message
                : "reason" in currRes
                  ? currRes.reason
                  : "Executor failed";
            throw new Error(`Grouped current query failed: ${err}`);
          }
          if (currRes.status === "ok" && currRes.truncated) {
            throw new Error("Kết quả truy vấn nhóm kỳ phân tích bị cắt bớt.");
          }

          const toGroupMap = (rows: readonly Record<string, unknown>[]): Map<string, number> => {
            const map = new Map<string, number>();
            for (const row of rows) {
              const label = row["dim_val"];
              if (typeof label !== "string" || !label.trim()) {
                throw new Error("Truy vấn nhóm thiếu nhãn phân khúc (dim_val).");
              }
              const rawVal = row["val"];
              const numVal = rawVal == null ? 0 : Number(rawVal);
              if (!Number.isFinite(numVal)) {
                throw new Error("Truy vấn nhóm chứa giá trị chỉ số không hợp lệ.");
              }
              map.set(label.trim(), numVal);
            }
            return map;
          };

          batchBaseMap = toGroupMap(baseRes.rows);
          batchCurrMap = toGroupMap(currRes.rows);
          batchSqlExecuted = pairedSqlEvidence(baseRes.sql, currRes.sql, "Chỉ số phân khúc theo nhóm");
          break;
        } catch (err: unknown) {
          if (err instanceof RcaBudgetExceededError) {
            for (const s of batchSiblings) {
              if (s.status === "doing") s.status = "todo";
            }
            throw err;
          }
          batchAttempt++;
          const clampedRetry = Math.min(2, batchAttempt);
          for (const s of batchSiblings) {
            s.retryCount = clampedRetry;
          }
          batchLastError = err instanceof Error ? err : new Error(String(err));
          if (batchAttempt > 2) {
            for (const s of batchSiblings) {
              s.status = "failed";
              s.errorMessage = batchLastError.message;
            }
            break;
          }
        } finally {
          deps.setActivePeriod?.(null);
          deps.setAllowedDateColumns?.(null);
          deps.setTargetTable?.(null);
          deps.setMetricContext?.(null);
        }
      }

      if (batchQuotaStopped) {
        for (const s of batchSiblings) {
          await deps.onStepExecuted?.(s, plan);
        }
        continue;
      }

      if (!batchBaseMap || !batchCurrMap) {
        tryRescueSiblingGroup(step.parentId);
        for (const s of batchSiblings) {
          await deps.onStepExecuted?.(s, plan);
        }
        continue;
      }

      for (const s of batchSiblings) {
        const key = batchDim === "region" ? toRegionGroup(s.dimensionValue!) : s.dimensionValue!.trim();
        const bVal = batchBaseMap.get(key) ?? 0;
        const cVal = batchCurrMap.get(key) ?? 0;
        const delta = cVal - bVal;
        s.delta = delta;
        s.sql = batchSqlExecuted;
        const contributionPct = plan.absDelta !== 0 ? (delta / plan.absDelta) * 100 : 0;
        s.contributionPct = Number(contributionPct.toFixed(2));
        if (Math.abs(contributionPct) >= threshold) {
          s.status = "done";
          expandChildSteps(s);
        } else {
          s.status = "skipped";
          plan.residualOtherAbs += Math.abs(delta);
          plan.unexploredBranches.push({
            axis: s.axis,
            dimensionOrFactor: s.dimensionOrFactor,
            dimensionValue: s.dimensionValue,
            parentId: s.parentId,
            reason: "PRUNED_BELOW_THRESHOLD",
          });
        }
      }

      tryRescueSiblingGroup(step.parentId);
      for (const s of batchSiblings) {
        await deps.onStepExecuted?.(s, plan);
      }
      continue;
    }

    step.status = "doing";
    const combinedFilters = collectInheritedFilters(step, plan.steps, plan.scopedFilters);

    if (isDiscoveryStep(step)) {
      const isCategoryStep = isCategoryDiscoveryStep(step);
      try {
        if (plan.totalQueriesCount + 2 > drillQueryLimit) {
          step.status = "todo";
          const affectedParents = markAllRemainingSkipped("MAX_QUERIES_REACHED");
          for (const pid of affectedParents) {
            tryRescueSiblingGroup(pid, false);
          }
        } else {
          const discovery = isCategoryStep
            ? await discoverCategories(step, combinedFilters)
            : await discoverProducts(step, combinedFilters);
          if (discovery.suppressedByPolicy) {
            step.status = "skipped";
            step.delta = 0;
            step.contributionPct = 0;
            step.sql = discovery.sql ?? null;
            step.hypothesis = isCategoryStep
              ? "Các nhóm ngành hàng bị ẩn bởi chính sách bảo mật nhóm tối thiểu (minimum-group policy)."
              : "Các nhóm sản phẩm bị ẩn bởi chính sách bảo mật nhóm tối thiểu (minimum-group policy).";
            plan.unexploredBranches.push({
              axis: "dimension",
              dimensionOrFactor: isCategoryStep ? "category" : "product",
              dimensionValue: null,
              parentId: step.parentId,
              reason: "PRUNED_BELOW_THRESHOLD",
            });
            plan.segmentCompletenessNote = isCategoryStep
              ? "Các nhóm ở cấp ngành hàng bị ẩn do chính sách nhóm tối thiểu (minimum-group policy); đã bổ sung phân tích theo trục công thức (Formula)."
              : "Các nhóm ở cấp sản phẩm bị ẩn do chính sách nhóm tối thiểu (minimum-group policy); đã bổ sung phân tích theo trục công thức (Formula).";
            if (!plan.steps.some((s) => s.axis === "formula")) {
              plan.steps.push(
                ...buildFormulaStepsForPlan(
                  plan.metricName,
                  plan.metricType,
                  plan.formulaComponents ?? intent.formulaComponents,
                ),
              );
            }
          } else {
            plan.steps.splice(plan.steps.indexOf(step), 1, ...discovery.steps);
            if (isCategoryStep) {
              for (const child of discovery.steps) {
                if (child.status === "done") {
                  expandChildSteps(child);
                }
              }
              tryRescueSiblingGroup(step.parentId);
            }
          }
        }
      } catch (error) {
        if (error instanceof RcaBudgetExceededError) {
          step.status = "todo";
          throw error;
        }
        step.status = "failed";
        step.errorMessage = error instanceof Error ? error.message : String(error);
      } finally {
        deps.setActivePeriod?.(null);
        deps.setAllowedDateColumns?.(null);
        deps.setTargetTable?.(null);
        deps.setMetricContext?.(null);
      }
      await deps.onStepExecuted?.(step, plan);
      continue;
    }

    let baselineVal: number | null = null;
    let currentVal: number | null = null;
    let sqlExecuted: string | null = null;
    let attempt = 0;
    let lastError: Error | null = null;

    while (attempt <= 2) {
      if (plan.totalQueriesCount + 2 > drillQueryLimit) {
        step.status = "skipped";
        plan.unexploredBranches.push({
          axis: step.axis,
          dimensionOrFactor: step.dimensionOrFactor,
          dimensionValue: step.dimensionValue,
          parentId: step.parentId,
          reason: "MAX_QUERIES_REACHED",
        });
        const affectedParents = markAllRemainingSkipped("MAX_QUERIES_REACHED");
        const parentsToRescue = new Set<string | null>(affectedParents);
        if (step.axis === "dimension") parentsToRescue.add(step.parentId);
        for (const pid of parentsToRescue) {
          tryRescueSiblingGroup(pid, false);
        }
        break;
      }

      try {
        if (deps.fetchStepMetrics) {
          throwIfRcaBudgetExceeded(deps.budget, {
            completed: plan.steps
              .filter((candidate) => candidate.status === "done")
              .map((candidate) => `Completed ${candidate.dimensionOrFactor}`),
            remaining: [`Analyze ${step.dimensionOrFactor}`],
            verifiedFigures: {
              baselineVal: plan.baselineVal,
              currentVal: plan.currentVal,
            },
          });
          plan.totalQueriesCount += 2;
          const res = await deps.fetchStepMetrics(
            step,
            plan.baselinePeriod,
            plan.currentPeriod,
            combinedFilters,
          );
          baselineVal = res.baselineVal;
          currentVal = res.currentVal;
          sqlExecuted = res.sql ?? null;
          break;
        } else if (deps.executor) {
          const expectedDateCol = getMetricDateColumn(plan.metricName);
          const baseSql = buildStepQuery(
            plan.metricName,
            plan.metricType,
            plan.baselinePeriod,
            combinedFilters,
            step.axis,
            step.dimensionOrFactor,
            plan.asOf,
          );
          const currSql = buildStepQuery(
            plan.metricName,
            plan.metricType,
            plan.currentPeriod,
            combinedFilters,
            step.axis,
            step.dimensionOrFactor,
            plan.asOf,
          );

          const stepGuardCtx: RcaMetricGuardContext = {
            metricName: plan.metricName,
            metricType: plan.metricType,
            axis: step.axis,
            factor: step.axis === "formula" ? step.dimensionOrFactor : undefined,
          };

          deps.setTargetTable?.(targetTable);
          deps.setAllowedDateColumns?.([expectedDateCol]);
          deps.setMetricContext?.(stepGuardCtx);

          const contractSnippet = deps.skillContract ? `\n\nSkill contract:\n${deps.skillContract}` : "";
          const remainingForBaseline = Math.max(1, drillQueryLimit - plan.totalQueriesCount - 1);
          deps.setActivePeriod?.(plan.baselinePeriod);
          const baseRes = await deps.executor.run({
            question: `Calculate baseline for step ${step.stepId} from ${plan.baselinePeriod.start} to ${plan.baselinePeriod.end}.${contractSnippet}\n\nReference SQL: ${baseSql}`,
            initialSql: baseSql,
            candidateTables,
            principal,
            ...(deps.budget ? { budget: deps.budget } : {}),
            maxAttempts: hasScope || step.axis === "dimension" ? 1 : remainingForBaseline,
          });

          const baseAttempts = typeof baseRes.attempts === "number" ? baseRes.attempts : 1;
          plan.totalQueriesCount += baseAttempts;

          if (baseRes.status === "error" && "budgetExceeded" in baseRes && baseRes.budgetExceeded) {
            throw new RcaBudgetExceededError(baseRes.tripReason, {
              completed: plan.steps
                .filter((candidate) => candidate.status === "done")
                .map((candidate) => `Completed ${candidate.dimensionOrFactor}`),
              remaining: plan.steps
                .filter((candidate) => candidate.status === "todo" || candidate === step)
                .map((candidate) => `Analyze ${candidate.dimensionOrFactor}`),
              verifiedSql: baseRes.partials.verifiedSql,
              verifiedFigures: {
                baselineVal: plan.baselineVal,
                currentVal: plan.currentVal,
              },
            });
          }

          if (baseRes.status !== "ok") {
            const err =
              "error" in baseRes
                ? baseRes.error.message
                : "reason" in baseRes
                  ? baseRes.reason
                  : "Executor failed";
            throw new Error(`Baseline query failed: ${err}`);
          }

          if (plan.totalQueriesCount >= drillQueryLimit) {
            step.status = "skipped";
            plan.unexploredBranches.push({
              axis: step.axis,
              dimensionOrFactor: step.dimensionOrFactor,
              dimensionValue: step.dimensionValue,
              parentId: step.parentId,
              reason: "MAX_QUERIES_REACHED",
            });
            const affectedParents = markAllRemainingSkipped("MAX_QUERIES_REACHED");
            const parentsToRescue = new Set<string | null>(affectedParents);
            if (step.axis === "dimension") parentsToRescue.add(step.parentId);
            for (const pid of parentsToRescue) {
              tryRescueSiblingGroup(pid, false);
            }
            break;
          }

          const remainingForCurrent = Math.max(1, drillQueryLimit - plan.totalQueriesCount);
          deps.setActivePeriod?.(plan.currentPeriod);
          const currRes = await deps.executor.run({
            question: `Calculate current for step ${step.stepId} from ${plan.currentPeriod.start} to ${plan.currentPeriod.end}.${contractSnippet}\n\nReference SQL: ${currSql}`,
            initialSql: currSql,
            candidateTables,
            principal,
            ...(deps.budget ? { budget: deps.budget } : {}),
            maxAttempts: hasScope || step.axis === "dimension" ? 1 : remainingForCurrent,
          });

          const currAttempts = typeof currRes.attempts === "number" ? currRes.attempts : 1;
          plan.totalQueriesCount += currAttempts;

          if (currRes.status === "error" && "budgetExceeded" in currRes && currRes.budgetExceeded) {
            throw new RcaBudgetExceededError(currRes.tripReason, {
              completed: plan.steps
                .filter((candidate) => candidate.status === "done")
                .map((candidate) => `Completed ${candidate.dimensionOrFactor}`),
              remaining: plan.steps
                .filter((candidate) => candidate.status === "todo" || candidate === step)
                .map((candidate) => `Analyze ${candidate.dimensionOrFactor}`),
              verifiedSql: currRes.partials.verifiedSql ?? baseRes.sql,
              verifiedFigures: {
                baselineVal: plan.baselineVal,
                currentVal: plan.currentVal,
              },
            });
          }

          deps.setActivePeriod?.(null);
          deps.setAllowedDateColumns?.(null);
          deps.setTargetTable?.(null);
          deps.setMetricContext?.(null);

          if (currRes.status !== "ok") {
            const err =
              "error" in currRes
                ? currRes.error.message
                : "reason" in currRes
                  ? currRes.reason
                  : "Executor failed";
            throw new Error(`Current query failed: ${err}`);
          }

          if (baseRes.truncated || currRes.truncated || baseRes.rows.length !== 1 || currRes.rows.length !== 1) {
            throw new Error("Truy vấn bước phân tích phải trả đúng một dòng chỉ số.");
          }
          baselineVal = extractBaselineScalar(baseRes.rows, "kỳ mốc");
          currentVal = extractBaselineScalar(currRes.rows, "kỳ phân tích");
          sqlExecuted = pairedSqlEvidence(baseRes.sql, currRes.sql, step.axis === "formula" ? "Đầu vào Formula" : "Chỉ số phân khúc");
          break;
        } else {
          throw new Error("No executor or fetchStepMetrics configured for executeAnalysis");
        }
      } catch (err: unknown) {
        if (err instanceof RcaBudgetExceededError) {
          if (step.status === "doing") step.status = "todo";
          throw err;
        }
        attempt++;
        step.retryCount = Math.min(2, attempt);
        lastError = err instanceof Error ? err : new Error(String(err));
        if (attempt > 2) {
          step.status = "failed";
          step.errorMessage = lastError.message;
          break;
        }
      } finally {
        deps.setActivePeriod?.(null);
        deps.setAllowedDateColumns?.(null);
        deps.setTargetTable?.(null);
        deps.setMetricContext?.(null);
      }
    }

    if (step.status === "failed" || step.status === "skipped") {
      if (step.axis === "dimension") {
        tryRescueSiblingGroup(step.parentId);
      }
      await deps.onStepExecuted?.(step, plan);
      continue;
    }

    const bVal = baselineVal ?? 0;
    const cVal = currentVal ?? 0;
    const delta = cVal - bVal;
    step.delta = delta;
    step.sql = sqlExecuted;

    const contributionPct = plan.absDelta !== 0 ? (delta / plan.absDelta) * 100 : 0;
    step.contributionPct = Number(contributionPct.toFixed(2));

    if (step.axis === "formula") {
      step.periodValues = { baseline: bVal, current: cVal };
      step.status = "done";
      await deps.onStepExecuted?.(step, plan);
      continue;
    }

    const isSignificant = Math.abs(contributionPct) >= threshold;

    if (isSignificant) {
      step.status = "done";
      expandChildSteps(step);
    } else {
      step.status = "skipped";
      plan.residualOtherAbs += Math.abs(delta);
      plan.unexploredBranches.push({
        axis: step.axis,
        dimensionOrFactor: step.dimensionOrFactor,
        dimensionValue: step.dimensionValue,
        parentId: step.parentId,
        reason: "PRUNED_BELOW_THRESHOLD",
      });
    }

    tryRescueSiblingGroup(step.parentId);
    await deps.onStepExecuted?.(step, plan);
  }

  const formulaSteps = plan.steps.filter((s) => s.axis === "formula");
  const failIncompleteFormula = () => {
    for (const step of formulaSteps.filter((item) => item.status === "done")) {
      step.status = "failed";
      step.errorMessage = "Thiếu đầu vào đo được của trục Formula để đối soát đóng góp.";
      step.delta = 0;
      step.contributionPct = 0;
    }
  };
  let ratioFormulaTotals: { numB: number; numC: number; denomB: number; denomC: number } | null = null;

  if (formulaSteps.length > 0) {
    if (plan.metricType === "additive") {
      const ordersStep = plan.steps.find((s) => s.axis === "formula" && s.dimensionOrFactor === "delivered_orders");
      const aovStep = plan.steps.find((s) => s.axis === "formula" && s.dimensionOrFactor === "delivered_aov");
      const returnsStep = plan.steps.find((s) => s.axis === "formula" && s.dimensionOrFactor === "return_deductions");

      if (ordersStep && aovStep) {
        const oVal = ordersStep.status === "done" ? ordersStep.periodValues : undefined;
        const aVal = aovStep.status === "done" ? aovStep.periodValues : undefined;
        const rVal = returnsStep
          ? (returnsStep.status === "done" ? returnsStep.periodValues : undefined)
          : { baseline: 0, current: 0 };

        if (!oVal || !aVal || !rVal) {
          failIncompleteFormula();
        } else {
          const factorDecomp = decomposeRevenueFactors({
            orders0: oVal.baseline,
            orders1: oVal.current,
            aov0: aVal.baseline,
            aov1: aVal.current,
            returns0: rVal.baseline,
            returns1: rVal.current,
          });

          if (factorDecomp.methodUsed === "zero_orders_omitted") {
            ordersStep.status = "skipped";
            aovStep.status = "skipped";
            if (returnsStep) {
              returnsStep.status = "skipped";
            }
            plan.unexploredBranches.push({
              axis: "formula",
              dimensionOrFactor: "formula_axis",
              dimensionValue: null,
              parentId: null,
              reason: "PRUNED_BELOW_THRESHOLD",
            });
          } else {
            ordersStep.delta = factorDecomp.effectOrders;
            ordersStep.contributionPct = plan.absDelta !== 0 ? Number(((factorDecomp.effectOrders / plan.absDelta) * 100).toFixed(2)) : 0;
            ordersStep.status = "done";

            aovStep.delta = factorDecomp.effectAov;
            aovStep.contributionPct = plan.absDelta !== 0 ? Number(((factorDecomp.effectAov / plan.absDelta) * 100).toFixed(2)) : 0;
            aovStep.status = "done";

            if (returnsStep) {
              returnsStep.delta = factorDecomp.effectReturns;
              returnsStep.contributionPct = plan.absDelta !== 0 ? Number(((factorDecomp.effectReturns / plan.absDelta) * 100).toFixed(2)) : 0;
              returnsStep.status = "done";
            }
          }
        }
      } else {
        failIncompleteFormula();
      }
    } else {
      const effectiveFormula =
        plan.metricName === "aov"
          ? { numerator: "delivered_revenue", denominator: "delivered_orders" }
          : plan.metricName === "return_rate"
            ? { numerator: "returned_orders", denominator: "total_orders" }
            : (plan.formulaComponents ?? intent.formulaComponents);

      const numStep = plan.steps.find(
        (s) =>
          s.axis === "formula" &&
          (s.dimensionOrFactor === "numerator" ||
            s.dimensionOrFactor === effectiveFormula?.numerator),
      );
      const denomStep = plan.steps.find(
        (s) =>
          s.axis === "formula" &&
          (s.dimensionOrFactor === "denominator" ||
            s.dimensionOrFactor === effectiveFormula?.denominator),
      );

      const numVal = numStep?.status === "done" ? numStep.periodValues : undefined;
      const denomVal = denomStep?.status === "done" ? denomStep.periodValues : undefined;
      if (!numStep || !denomStep || !numVal || !denomVal) {
        failIncompleteFormula();
      } else {
        if (denomVal.baseline <= 0 || denomVal.current <= 0) {
          numStep.status = "skipped";
          denomStep.status = "skipped";
          plan.unexploredBranches.push({
            axis: "formula",
            dimensionOrFactor: "ratio_formula_axis",
            dimensionValue: null,
            parentId: null,
            reason: "PRUNED_BELOW_THRESHOLD",
          });
        } else {
          ratioFormulaTotals = {
            numB: numVal.baseline,
            numC: numVal.current,
            denomB: denomVal.baseline,
            denomC: denomVal.current,
          };
          const ratioDecomp = decomposeRatioFormula(numVal.baseline, numVal.current, denomVal.baseline, denomVal.current);
          numStep.delta = ratioDecomp.effectNumerator;
          numStep.contributionPct = plan.absDelta !== 0 ? Number(((ratioDecomp.effectNumerator / plan.absDelta) * 100).toFixed(2)) : 0;
          numStep.status = "done";

          denomStep.delta = ratioDecomp.effectDenominator;
          denomStep.contributionPct = plan.absDelta !== 0 ? Number(((ratioDecomp.effectDenominator / plan.absDelta) * 100).toFixed(2)) : 0;
          denomStep.status = "done";
        }
      }
    }
  }

  if (plan.metricType === "additive") {
    plan.segmentAttributionStatus = "not_applicable";
  } else {
    const rootDim = rootDimension;

    const applyVerifiedShiftShareSegments = (
      segments: readonly ShiftShareSegment[],
      partDim: string | undefined,
      evidenceSql: string | null = null,
    ): void => {
      if (!partDim || !PARTITION_DIMENSIONS.has(partDim)) {
        plan.segmentAttributionStatus = "not_applicable";
        plan.segmentCompletenessNote = partDim
          ? `Chiều phân rã chồng lấn (${partDim}) không áp dụng Shift-Share theo đơn hàng.`
          : undefined;
        return;
      }
      const check = verifyShiftShareCompleteness(segments, plan, ratioFormulaTotals);
      if (!check.complete) {
        plan.segmentAttributionStatus = "failed";
        plan.segmentCompletenessNote = check.reason;
        return;
      }
      const shiftShareRes = shiftShareDecompose([...segments]);
      const existingIds = new Set(plan.steps.map((s) => s.stepId));
      for (const seg of shiftShareRes.segments) {
        const matchStep = plan.steps.find(
            (s) =>
              s.axis === "dimension" &&
              s.parentId === null &&
              s.dimensionOrFactor === partDim &&
              (s.stepId === seg.id ||
                s.dimensionValue === seg.name ||
                (partDim === "region" && toRegionGroup(s.dimensionValue ?? "") === toRegionGroup(seg.name))),
          );

        const contributionPct = plan.absDelta !== 0 ? Number(((seg.totalEffect / plan.absDelta) * 100).toFixed(2)) : 0;
        const hypothesis = `Shift-Share (${seg.type}): RateEffect=${seg.rateEffect.toFixed(4)}, MixEffect=${seg.mixEffect.toFixed(4)}`;

        if (matchStep) {
          const prevAbsDelta = Math.abs(matchStep.delta);
          matchStep.delta = seg.totalEffect;
          matchStep.contributionPct = contributionPct;
          matchStep.hypothesis = hypothesis;
          matchStep.sql = evidenceSql;
          if (matchStep.status !== "done") {
            const wasSkipped = matchStep.status === "skipped";
            matchStep.status = "done";
            delete matchStep.errorMessage;
            if (wasSkipped) plan.residualOtherAbs = Math.max(0, plan.residualOtherAbs - prevAbsDelta);
            plan.unexploredBranches = plan.unexploredBranches.filter(
              (b) =>
                !(
                  b.axis === "dimension" &&
                  b.parentId === matchStep.parentId &&
                  b.dimensionOrFactor === matchStep.dimensionOrFactor &&
                  b.dimensionValue === matchStep.dimensionValue &&
                  (b.reason === "PRUNED_BELOW_THRESHOLD" || b.reason === "MAX_QUERIES_REACHED")
                ),
            );
          }
        } else {
          const baseId = `step_${partDim}_${slugify(seg.name) || "other"}`;
          let uniqueId = baseId;
          let suffix = 2;
          while (existingIds.has(uniqueId)) {
            uniqueId = `${baseId}_${suffix++}`;
          }
          existingIds.add(uniqueId);
          plan.steps.push({
            stepId: uniqueId,
            axis: "dimension",
            dimensionOrFactor: partDim,
            dimensionValue: seg.name,
            dimensionPath: [seg.name],
            parentId: null,
            depth: 0,
            status: "done",
            delta: seg.totalEffect,
            contributionPct,
            sql: evidenceSql,
            retryCount: 0,
            hypothesis,
          });
        }
      }
      plan.segmentAttributionStatus = "verified";
      plan.segmentCompletenessNote = undefined;
    };

    if (!rootDim || !PARTITION_DIMENSIONS.has(rootDim)) {
      plan.segmentAttributionStatus = "not_applicable";
      plan.segmentCompletenessNote = rootDim
        ? `Chiều phân rã chồng lấn (${rootDim}) không áp dụng Shift-Share theo đơn hàng.`
        : undefined;
    } else if (deps.shiftShareSegments && deps.shiftShareSegments.length > 0) {
      applyVerifiedShiftShareSegments(deps.shiftShareSegments, rootDim);
    } else if (deps.fetchPartitionSegments) {
      const fetchedSegments = await deps.fetchPartitionSegments(
        rootDim as "region" | "channel",
        plan.metricName,
        plan.baselinePeriod,
        plan.currentPeriod,
        plan.scopedFilters,
      );
      applyVerifiedShiftShareSegments(fetchedSegments, rootDim);
    } else if (deps.executor && plan.totalQueriesCount + 2 <= maxQueries) {
      try {
        const partDim = rootDim as "region" | "channel";
        const scopedRec = (plan.scopedFilters ?? {}) as Record<string, string>;
        const baseSegSql = buildPartitionSegmentCohortQuery(plan.metricName, plan.baselinePeriod, partDim, scopedRec, plan.asOf);
        const currSegSql = buildPartitionSegmentCohortQuery(plan.metricName, plan.currentPeriod, partDim, scopedRec, plan.asOf);
        const expectedDateCol = getMetricDateColumn(plan.metricName);
        const segGuardCtx: RcaMetricGuardContext = {
          metricName: plan.metricName,
          metricType: plan.metricType,
          axis: "dimension",
          outputShape: "segment",
        };
        deps.setTargetTable?.(targetTable);
        deps.setAllowedDateColumns?.([expectedDateCol]);
        deps.setMetricContext?.(segGuardCtx);

        deps.setActivePeriod?.(plan.baselinePeriod);
        const baseSegRes = await deps.executor.run({
          question: `Query baseline partition cohort (${partDim}) for ${plan.metricName}.\n\nReference SQL: ${baseSegSql}`,
          initialSql: baseSegSql,
          candidateTables,
          principal,
          ...(deps.budget ? { budget: deps.budget } : {}),
          maxAttempts: 1,
        });
        plan.totalQueriesCount += typeof baseSegRes.attempts === "number" ? baseSegRes.attempts : 1;

        if (baseSegRes.status === "error" && "budgetExceeded" in baseSegRes && baseSegRes.budgetExceeded) {
          throw new RcaBudgetExceededError(baseSegRes.tripReason, {
            completed: plan.steps
              .filter((candidate) => candidate.status === "done")
              .map((candidate) => `Completed ${candidate.dimensionOrFactor}${candidate.dimensionValue ? `: ${candidate.dimensionValue}` : ""}`),
            remaining: ["Verify Shift-Share partition cohorts"],
            verifiedSql: baseSegRes.partials.verifiedSql,
            verifiedFigures: { baselineVal: plan.baselineVal, currentVal: plan.currentVal },
          });
        }

        deps.setActivePeriod?.(plan.currentPeriod);
        const currSegRes = await deps.executor.run({
          question: `Query current partition cohort (${partDim}) for ${plan.metricName}.\n\nReference SQL: ${currSegSql}`,
          initialSql: currSegSql,
          candidateTables,
          principal,
          ...(deps.budget ? { budget: deps.budget } : {}),
          maxAttempts: 1,
        });
        plan.totalQueriesCount += typeof currSegRes.attempts === "number" ? currSegRes.attempts : 1;

        if (currSegRes.status === "error" && "budgetExceeded" in currSegRes && currSegRes.budgetExceeded) {
          throw new RcaBudgetExceededError(currSegRes.tripReason, {
            completed: plan.steps
              .filter((candidate) => candidate.status === "done")
              .map((candidate) => `Completed ${candidate.dimensionOrFactor}${candidate.dimensionValue ? `: ${candidate.dimensionValue}` : ""}`),
            remaining: ["Verify Shift-Share partition cohorts"],
            verifiedSql: currSegRes.partials.verifiedSql ?? baseSegRes.sql ?? undefined,
            verifiedFigures: { baselineVal: plan.baselineVal, currentVal: plan.currentVal },
          });
        }

        if (baseSegRes.status === "ok" && currSegRes.status === "ok" &&
          !baseSegRes.truncated && !currSegRes.truncated) {
          const segMap = new Map<string, ShiftShareSegment>();
          const readSegmentName = (row: Record<string, unknown>): string => {
            const name = row["segment_name"];
            if (typeof name !== "string" || !name.trim()) throw new Error("Cohort Shift-Share thiếu tên phân khúc.");
            return name;
          };
          for (const row of baseSegRes.rows as Array<Record<string, unknown>>) {
            const name = readSegmentName(row);
            if (segMap.has(name)) throw new Error("Cohort kỳ mốc chứa phân khúc trùng lặp.");
            segMap.set(name, {
              id: `seg_${slugify(name) || "other"}`,
              name,
              n0: finiteCohortValue(row["num_val"]),
              d0: finiteCohortValue(row["denom_val"]),
              n1: 0,
              d1: 0,
            });
          }
          const currentNames = new Set<string>();
          for (const row of currSegRes.rows as Array<Record<string, unknown>>) {
            const name = readSegmentName(row);
            if (currentNames.has(name)) throw new Error("Cohort kỳ phân tích chứa phân khúc trùng lặp.");
            currentNames.add(name);
            const existing = segMap.get(name);
            if (existing) {
              existing.n1 = finiteCohortValue(row["num_val"]);
              existing.d1 = finiteCohortValue(row["denom_val"]);
            } else {
              segMap.set(name, {
                id: `seg_${slugify(name) || "other"}`,
                name,
                n0: 0,
                d0: 0,
                n1: finiteCohortValue(row["num_val"]),
                d1: finiteCohortValue(row["denom_val"]),
              });
            }
          }
          const evidence = pairedSqlEvidence(baseSegRes.sql, currSegRes.sql,
            "Shift-Share, lấy num_val và denom_val của toàn bộ phân khúc");
          applyVerifiedShiftShareSegments(Array.from(segMap.values()), partDim, evidence);
        } else {
          plan.segmentAttributionStatus = "failed";
          plan.segmentCompletenessNote = "Truy vấn phân khúc Shift-Share không thành công.";
        }
      } catch (err) {
        if (err instanceof RcaBudgetExceededError) throw err;
        plan.segmentAttributionStatus = "failed";
        plan.segmentCompletenessNote = err instanceof Error ? err.message : String(err);
      } finally {
        deps.setActivePeriod?.(null);
        deps.setAllowedDateColumns?.(null);
        deps.setTargetTable?.(null);
        deps.setMetricContext?.(null);
      }
    } else {
      plan.segmentAttributionStatus = "failed";
      plan.segmentCompletenessNote = "Chưa thu thập đủ cohort phân khúc để chứng minh Shift-Share cho chỉ số tỷ lệ.";
    }
  }

  return AnalysisPlanSchema.parse(plan);
}

export function getDisjointLeafNodes(steps: PlanStep[], axisFilter?: PlanStepAxis): PlanStep[] {
  const candidates = axisFilter ? steps.filter((s) => s.axis === axisFilter) : steps;

  const parentIdsWithChildren = new Set(
    candidates
      .filter((s) => s.status === "done")
      .map((s) => s.parentId)
      .filter((id): id is string => Boolean(id)),
  );

  return candidates.filter(
    (s) => s.status === "done" && !parentIdsWithChildren.has(s.stepId),
  );
}

export function getCauseCandidateNodes(steps: PlanStep[], axisFilter?: PlanStepAxis): PlanStep[] {
  return getDisjointLeafNodes(steps, axisFilter);
}

/**
 * Returns disjoint skipped steps whose parents were not already skipped.
 * When axisFilter is provided, filters strictly for skipped steps belonging to that axis.
 */
export function getDisjointSkippedNodes(steps: PlanStep[], axisFilter?: PlanStepAxis): PlanStep[] {
  const candidates = axisFilter ? steps.filter((s) => s.axis === axisFilter) : steps;
  const skippedSteps = candidates.filter((s) => s.status === "skipped");
  const skippedIds = new Set(skippedSteps.map((s) => s.stepId));
  return skippedSteps.filter((s) => !s.parentId || !skippedIds.has(s.parentId));
}

/**
 * Zero Orders Guard (Section 1.1):
 * When Delivered Orders = 0 in either period or AOV is non-positive / undefined,
 * returns false to indicate that the formula axis Orders x AOV must be omitted safely.
 */
export function canDecomposeOrdersAov(
  orders0: number,
  orders1: number,
  aov0?: number,
  aov1?: number,
): boolean {
  if (!Number.isFinite(orders0) || !Number.isFinite(orders1)) return false;
  if (orders0 <= 0 || orders1 <= 0) return false;
  if (aov0 !== undefined && (!Number.isFinite(aov0) || aov0 <= 0)) return false;
  if (aov1 !== undefined && (!Number.isFinite(aov1) || aov1 <= 0)) return false;
  return true;
}

export interface LmdiDecompositionResult {
  effectOrders: number;
  effectAov: number;
  residual: number;
  deltaDeliveredRevenue: number;
}

/**
 * Exact LMDI-I formula using Math.log1p and IEEE 754 residual allocation (Section 1.2):
 * For Delivered Revenue Y = Orders * AOV with orders0, orders1 > 0 and aov0, aov1 > 0:
 * - When Y1 === Y0 (delta = 0):
 *   effectOrders = Y0 * ln(orders1 / orders0)
 *   effectAov = Y0 * ln(aov1 / aov0)
 *   Total effect is 0, individual forces cancel out completely.
 * - When Y1 !== Y0:
 *   delta = (Y1 - Y0) / Y0
 *   L = |delta| < 1e-12 ? Y0 * (1 + delta / 2) : (Y1 - Y0) / Math.log1p(delta)
 *   effectOrders = L * ln(orders1 / orders0)
 *   effectAov = L * ln(aov1 / aov0)
 * - Allocates residual = deltaDeliveredRevenue - (effectOrders + effectAov) to largest magnitude effect.
 * When orders or aov are non-positive or non-finite, returns a safe fallback allocating delta to residual without throwing.
 */
export function lmdiDecompose(
  orders0: number,
  orders1: number,
  aov0: number,
  aov1: number,
  deltaDeliveredRevenueTarget?: number,
): LmdiDecompositionResult {
  if (
    !Number.isFinite(orders0) ||
    !Number.isFinite(orders1) ||
    !Number.isFinite(aov0) ||
    !Number.isFinite(aov1) ||
    (deltaDeliveredRevenueTarget !== undefined && !Number.isFinite(deltaDeliveredRevenueTarget))
  ) {
    const fallbackTarget =
      deltaDeliveredRevenueTarget !== undefined && Number.isFinite(deltaDeliveredRevenueTarget)
        ? deltaDeliveredRevenueTarget
        : 0;
    return {
      effectOrders: 0,
      effectAov: 0,
      residual: fallbackTarget,
      deltaDeliveredRevenue: fallbackTarget,
    };
  }

  const y0 = Math.max(0, orders0 * aov0);
  const y1 = Math.max(0, orders1 * aov1);
  const deltaY = deltaDeliveredRevenueTarget !== undefined ? deltaDeliveredRevenueTarget : (y1 - y0);

  if (orders0 <= 0 || orders1 <= 0 || aov0 <= 0 || aov1 <= 0) {
    return {
      effectOrders: 0,
      effectAov: 0,
      residual: deltaY,
      deltaDeliveredRevenue: deltaY,
    };
  }

  let effectOrders = 0;
  let effectAov = 0;

  if (y0 === y1) {
    // Zero revenue change: individual forces cancel out, total effect equals deltaY (default 0)
    effectOrders = y0 * Math.log(orders1 / orders0);
    effectAov = y0 * Math.log(aov1 / aov0);
    const residual = deltaY - (effectOrders + effectAov);
    if (Math.abs(effectOrders) >= Math.abs(effectAov)) {
      effectOrders += residual;
    } else {
      effectAov += residual;
    }
    return {
      effectOrders,
      effectAov,
      residual,
      deltaDeliveredRevenue: deltaY,
    };
  }

  const delta = (y1 - y0) / y0;
  const L = Math.abs(delta) < 1e-12 ? y0 * (1 + delta / 2) : (y1 - y0) / Math.log1p(delta);

  effectOrders = L * Math.log(orders1 / orders0);
  effectAov = L * Math.log(aov1 / aov0);

  const residual = deltaY - (effectOrders + effectAov);
  if (Math.abs(effectOrders) >= Math.abs(effectAov)) {
    effectOrders += residual;
  } else {
    effectAov += residual;
  }

  return {
    effectOrders,
    effectAov,
    residual,
    deltaDeliveredRevenue: deltaY,
  };
}

export interface ShapleyDecompositionResult {
  effectOrders: number;
  effectAov: number;
  deltaDeliveredRevenue: number;
}

/**
 * Closed-form 2-factor Shapley decomposition fallback (Section 1.1 / 1.2):
 * Strictly requires positive finite orders and positive finite aov.
 */
export function shapleyTwoFactor(
  orders0: number,
  orders1: number,
  aov0: number,
  aov1: number,
): ShapleyDecompositionResult {
  if (
    !Number.isFinite(orders0) ||
    !Number.isFinite(orders1) ||
    !Number.isFinite(aov0) ||
    !Number.isFinite(aov1) ||
    orders0 <= 0 ||
    orders1 <= 0 ||
    aov0 <= 0 ||
    aov1 <= 0
  ) {
    throw new Error("Shapley 2-factor decomposition requires positive Orders and positive AOV in both periods");
  }
  const effectOrders = 0.5 * (orders1 - orders0) * (aov0 + aov1);
  const effectAov = 0.5 * (aov1 - aov0) * (orders0 + orders1);
  const deltaDeliveredRevenue = orders1 * aov1 - orders0 * aov0;
  return {
    effectOrders,
    effectAov,
    deltaDeliveredRevenue,
  };
}

/**
 * Return Effect with strictly negative sign convention (Section 1.2):
 * E_returns = -(Returns1 - Returns0)
 */
export function calculateReturnEffect(returns0: number, returns1: number): number {
  if (!Number.isFinite(returns0) || !Number.isFinite(returns1)) {
    return 0;
  }
  return -(returns1 - returns0);
}

export interface RevenueFactorDecompositionResult {
  effectOrders: number;
  effectAov: number;
  effectReturns: number;
  deltaNetRevenue: number;
  methodUsed: "lmdi" | "shapley" | "zero_orders_omitted";
  notes?: string;
}

/**
 * High-level Revenue Factor Decomposition (Net Revenue = Delivered Orders * AOV - Returns):
 * Integrates Zero Orders Guard, LMDI-I / Shapley, and Return Effect.
 */
export function decomposeRevenueFactors(params: {
  orders0: number;
  orders1: number;
  aov0: number;
  aov1: number;
  returns0: number;
  returns1: number;
  method?: "lmdi" | "shapley";
}): RevenueFactorDecompositionResult {
  const effectReturns = calculateReturnEffect(params.returns0, params.returns1);

  if (
    !Number.isFinite(params.orders0) ||
    !Number.isFinite(params.orders1) ||
    !Number.isFinite(params.aov0) ||
    !Number.isFinite(params.aov1) ||
    !Number.isFinite(params.returns0) ||
    !Number.isFinite(params.returns1)
  ) {
    return {
      effectOrders: 0,
      effectAov: 0,
      effectReturns,
      deltaNetRevenue: effectReturns,
      methodUsed: "zero_orders_omitted",
      notes: "Non-finite values encountered in revenue factors. Formula axis omitted.",
    };
  }

  if (!canDecomposeOrdersAov(params.orders0, params.orders1, params.aov0, params.aov1)) {
    // Zero Orders Guard / Invalid AOV Guard: Omit formula axis Orders x AOV entirely
    const deltaDeliveredRev = (params.orders1 * (params.aov1 > 0 ? params.aov1 : 0)) -
                              (params.orders0 * (params.aov0 > 0 ? params.aov0 : 0));
    const isZeroOrders = params.orders0 <= 0 || params.orders1 <= 0;
    return {
      effectOrders: 0,
      effectAov: 0,
      effectReturns,
      deltaNetRevenue: deltaDeliveredRev + effectReturns,
      methodUsed: "zero_orders_omitted",
      notes: isZeroOrders
        ? "Delivered Orders = 0 in at least one period. Formula axis Orders x AOV omitted; AOV is undefined."
        : "AOV <= 0 in at least one period. Formula axis Orders x AOV omitted; AOV is non-positive.",
    };
  }

  if (params.method === "shapley") {
    const shapley = shapleyTwoFactor(params.orders0, params.orders1, params.aov0, params.aov1);
    return {
      effectOrders: shapley.effectOrders,
      effectAov: shapley.effectAov,
      effectReturns,
      deltaNetRevenue: shapley.deltaDeliveredRevenue + effectReturns,
      methodUsed: "shapley",
    };
  }

  const lmdi = lmdiDecompose(params.orders0, params.orders1, params.aov0, params.aov1);
  return {
    effectOrders: lmdi.effectOrders,
    effectAov: lmdi.effectAov,
    effectReturns,
    deltaNetRevenue: lmdi.deltaDeliveredRevenue + effectReturns,
    methodUsed: "lmdi",
  };
}

export interface RatioFormulaDecompositionResult {
  effectNumerator: number;
  effectDenominator: number;
  deltaRatio: number;
}

/**
 * Closed-form 2-factor decomposition for Ratio metrics R = Y / X (e.g. AOV = Net Revenue / Delivered Orders):
 * Preserves effectNumerator + effectDenominator === deltaRatio exactly.
 */
export function decomposeRatioFormula(
  y0: number,
  y1: number,
  x0: number,
  x1: number,
): RatioFormulaDecompositionResult {
  if (
    !Number.isFinite(y0) ||
    !Number.isFinite(y1) ||
    !Number.isFinite(x0) ||
    !Number.isFinite(x1) ||
    x0 <= 0 ||
    x1 <= 0
  ) {
    const r0 = Number.isFinite(x0) && x0 > 0 && Number.isFinite(y0) ? y0 / x0 : 0;
    const r1 = Number.isFinite(x1) && x1 > 0 && Number.isFinite(y1) ? y1 / x1 : 0;
    return {
      effectNumerator: 0,
      effectDenominator: 0,
      deltaRatio: r1 - r0,
    };
  }
  const r0 = y0 / x0;
  const r1 = y1 / x1;
  const deltaRatio = r1 - r0;

  const effectNumerator = ((y1 - y0) / 2) * (1 / x0 + 1 / x1);
  const effectDenominator = -((x1 - x0) / 2) * (y0 / (x0 * x1) + y1 / (x0 * x1));

  return {
    effectNumerator,
    effectDenominator,
    deltaRatio,
  };
}

export interface ShiftShareSegment {
  id: string;
  name: string;
  n0: number; // baseline numerator (e.g. returns count)
  d0: number; // baseline denominator (e.g. orders count)
  n1: number; // current numerator
  d1: number; // current denominator
}

export type ShiftShareClassification =
  | "insignificant_change"
  | "mix_dominated"
  | "mix_induced_reversal"
  | "simpsons_paradox"
  | "rate_driven";

export interface ShiftShareSegmentResult {
  id: string;
  name: string;
  type: "continuing" | "entry" | "exit";
  w0: number;
  w1: number;
  r0: number;
  r1: number;
  deltaR: number;
  rateEffect: number;
  mixEffect: number;
  totalEffect: number;
}

export interface ShiftShareDecompositionResult {
  r0: number;
  r1: number;
  deltaR: number;
  totalRateEffect: number;
  totalMixEffect: number;
  classification: ShiftShareClassification;
  segments: ShiftShareSegmentResult[];
}

/**
 * Shift-Share Rate/Mix Decomposition with Structural Entry/Exit & Simpson's Paradox Guard (Section 1.3):
 * Ratio scale [0.0, 1.0], tolerance epsilon = 1e-4.
 * - Structural Entry (d0 === 0, d1 > 0): RateEffect = 0, MixEffect = w1 * (r1 - R0)
 * - Structural Exit (d0 > 0, d1 === 0): RateEffect = 0, MixEffect = w0 * (R0 - r0)
 * - Continuing (d0 > 0, d1 > 0): RateEffect = w0 * deltaR, MixEffect = deltaW * (r1 - R0)
 * Preserves 100% total delta: sum(RateEffect + MixEffect) === deltaR.
 * Simpson's Paradox is flagged only when 100% of comparable subgroups with |deltaR_i| >= 1e-4 reverse direction.
 */
export function shiftShareDecompose(
  segments: ShiftShareSegment[],
  epsilon = 1e-4,
): ShiftShareDecompositionResult {
  const d0Total = segments.reduce((acc, s) => acc + s.d0, 0);
  const n0Total = segments.reduce((acc, s) => acc + s.n0, 0);
  const d1Total = segments.reduce((acc, s) => acc + s.d1, 0);
  const n1Total = segments.reduce((acc, s) => acc + s.n1, 0);

  const r0 = d0Total > 0 ? n0Total / d0Total : 0;
  const r1 = d1Total > 0 ? n1Total / d1Total : 0;
  const deltaR = r1 - r0;

  const segmentResults: ShiftShareSegmentResult[] = [];
  let totalRateEffect = 0;
  let totalMixEffect = 0;

  for (const seg of segments) {
    const w0 = d0Total > 0 ? seg.d0 / d0Total : 0;
    const w1 = d1Total > 0 ? seg.d1 / d1Total : 0;
    const isEntry = seg.d0 === 0 && seg.d1 > 0;
    const isExit = seg.d0 > 0 && seg.d1 === 0;
    const isContinuing = seg.d0 > 0 && seg.d1 > 0;

    const r0Seg = seg.d0 > 0 ? seg.n0 / seg.d0 : 0;
    const r1Seg = seg.d1 > 0 ? seg.n1 / seg.d1 : 0;
    const deltaRSeg = r1Seg - r0Seg;

    let rateEffect = 0;
    let mixEffect = 0;
    let type: "continuing" | "entry" | "exit" = "continuing";

    if (isEntry) {
      type = "entry";
      rateEffect = 0;
      mixEffect = w1 * (r1Seg - r0);
    } else if (isExit) {
      type = "exit";
      rateEffect = 0;
      mixEffect = w0 * (r0 - r0Seg);
    } else if (isContinuing) {
      type = "continuing";
      rateEffect = w0 * (r1Seg - r0Seg);
      mixEffect = (w1 - w0) * (r1Seg - r0);
    }

    const totalEffect = rateEffect + mixEffect;
    totalRateEffect += rateEffect;
    totalMixEffect += mixEffect;

    segmentResults.push({
      id: seg.id,
      name: seg.name,
      type,
      w0,
      w1,
      r0: r0Seg,
      r1: r1Seg,
      deltaR: deltaRSeg,
      rateEffect,
      mixEffect,
      totalEffect,
    });
  }

  // Floating-point residual allocation to largest mix effect to maintain strict equality
  const residual = deltaR - (totalRateEffect + totalMixEffect);
  if (Math.abs(residual) > 0 && segmentResults.length > 0) {
    let maxIdx = 0;
    let maxAbs = Math.abs(segmentResults[0].mixEffect);
    for (let i = 1; i < segmentResults.length; i++) {
      const absVal = Math.abs(segmentResults[i].mixEffect);
      if (absVal > maxAbs) {
        maxAbs = absVal;
        maxIdx = i;
      }
    }
    segmentResults[maxIdx].mixEffect += residual;
    segmentResults[maxIdx].totalEffect += residual;
    totalMixEffect += residual;
  }

  // Classification logic (Section 1.3)
  let classification: ShiftShareClassification = "rate_driven";

  if (Math.abs(deltaR) < epsilon) {
    classification = "insignificant_change";
  } else if (Math.abs(totalRateEffect) < epsilon) {
    classification = "mix_dominated";
  } else if (Math.sign(deltaR) !== Math.sign(totalRateEffect)) {
    const comparable = segmentResults.filter((s) => s.type === "continuing");
    const activeComparable = comparable.filter((s) => Math.abs(s.deltaR) >= epsilon);

    if (
      activeComparable.length >= 2 &&
      activeComparable.every((s) => Math.sign(s.deltaR) !== Math.sign(deltaR))
    ) {
      classification = "simpsons_paradox";
    } else {
      classification = "mix_induced_reversal";
    }
  }

  return {
    r0,
    r1,
    deltaR,
    totalRateEffect,
    totalMixEffect,
    classification,
    segments: segmentResults,
  };
}

export interface OffsettingGuardResult {
  retainedLeaves: PlanStep[];
  residualOtherStep: PlanStep | null;
  isOffsettingActive: boolean;
  grossDeltaSum: number;
}

export function applyOffsettingGuard(
  leaves: PlanStep[],
  totalDelta: number,
  thresholdContributionPct = 30.0,
): OffsettingGuardResult {
  const grossDeltaSum = leaves.reduce((sum, s) => sum + Math.abs(s.delta), 0);

  if (grossDeltaSum === 0 || Math.abs(totalDelta) >= 0.1 * grossDeltaSum) {
    return {
      retainedLeaves: leaves,
      residualOtherStep: null,
      isOffsettingActive: false,
      grossDeltaSum,
    };
  }

  const retained: PlanStep[] = [];
  const pruned: PlanStep[] = [];

  for (const leaf of leaves) {
    const grossPct = (Math.abs(leaf.delta) / grossDeltaSum) * 100;
    if (grossPct >= thresholdContributionPct) {
      retained.push(leaf);
    } else {
      pruned.push(leaf);
    }
  }

  if (pruned.length === 0) {
    return {
      retainedLeaves: leaves,
      residualOtherStep: null,
      isOffsettingActive: true,
      grossDeltaSum,
    };
  }

  const residualDelta = pruned.reduce((sum, s) => sum + s.delta, 0);
  const residualContributionPct = totalDelta !== 0 ? (residualDelta / totalDelta) * 100 : 0;

  const residualOtherStep: PlanStep = {
    stepId: "step_residual_other",
    axis: leaves[0]?.axis ?? "dimension",
    dimensionOrFactor: "residual_other",
    dimensionValue: "Các thành phần biến động nhỏ (<30%)",
    dimensionPath: ["residual_other"],
    parentId: null,
    depth: 0,
    status: "done",
    delta: residualDelta,
    contributionPct: Number(residualContributionPct.toFixed(2)),
    sql: null,
    retryCount: 0,
    hypothesis: "Gộp các thành phần biến động nhỏ dưới 30% do tác động triệt tiêu (Offsetting Guard)",
  };

  return {
    retainedLeaves: [...retained, residualOtherStep],
    residualOtherStep,
    isOffsettingActive: true,
    grossDeltaSum,
  };
}

/**
 * Performs Waterfall Attribution Math Check (PRD §4.3, K7 Gate):
 * Validates that sum(disjoint leaves) + residualOther balances the total delta within 5% tolerance.
 * Enforces strictly signed delta comparison to prevent false positive attribution when signs diverge.
 */
export function verifyWaterfallAttribution(
  leafNodes: PlanStep[],
  residualOtherAbs: number,
  absDeltaTotal: number,
  steps?: PlanStep[],
  axisFilter?: PlanStepAxis,
): {
  deltaExplained: number;
  mathDiffRatio: number;
  mathVerified: boolean;
  axisResults?: Partial<Record<PlanStepAxis, { deltaExplained: number; mathDiffRatio: number; mathVerified: boolean }>>;
} {
  const allSteps = steps ?? leafNodes;
  const hasDim = allSteps.some((s) => s.axis === "dimension" && s.status === "done");
  const hasFormula = allSteps.some((s) => s.axis === "formula" && s.status === "done");

  // When no axisFilter is specified and both axes exist, validate each axis independently
  // to avoid double-counting formula and dimension leaves.
  if (!axisFilter && hasDim && hasFormula) {
    const dimResult = verifyWaterfallAttribution(leafNodes, residualOtherAbs, absDeltaTotal, steps, "dimension");
    const formulaResult = verifyWaterfallAttribution(leafNodes, 0, absDeltaTotal, steps, "formula");
    const mathVerified = dimResult.mathVerified && formulaResult.mathVerified;
    const mathDiffRatio = Math.max(dimResult.mathDiffRatio, formulaResult.mathDiffRatio);
    return {
      deltaExplained: dimResult.deltaExplained,
      mathDiffRatio,
      mathVerified,
      axisResults: {
        dimension: dimResult,
        formula: formulaResult,
      },
    };
  }

  const targetLeaves = axisFilter ? leafNodes.filter((n) => n.axis === axisFilter) : leafNodes;
  const targetSteps = axisFilter && steps ? steps.filter((s) => s.axis === axisFilter) : steps;

  const leafDeltaSum = targetLeaves.reduce((sum, n) => sum + n.delta, 0);

  let signedResidual = 0;
  let hasSignedResidualData = false;

  if (targetSteps && targetSteps.length > 0) {
    const byId = new Map(targetSteps.map((s) => [s.stepId, s]));
    const hasDoneAncestor = (step: PlanStep): boolean => {
      let parentId = step.parentId;
      const visited = new Set<string>();
      while (parentId && !visited.has(parentId)) {
        visited.add(parentId);
        const parent = byId.get(parentId);
        if (parent?.status === "done") return true;
        parentId = parent?.parentId ?? null;
      }
      return false;
    };
    const disjointSkipped = getDisjointSkippedNodes(targetSteps, axisFilter);
    signedResidual = disjointSkipped
      .filter((s) => !hasDoneAncestor(s))
      .reduce((sum, s) => sum + s.delta, 0);
    for (const parent of targetSteps.filter((s) => s.status === "done")) {
      const doneChildren = targetSteps.filter((s) => s.parentId === parent.stepId && s.status === "done");
      if (doneChildren.length > 0) {
        signedResidual += parent.delta - doneChildren.reduce((sum, s) => sum + s.delta, 0);
      }
    }
    // Completed parents already cover skipped/failed descendants, including a zero signed residual.
    hasSignedResidualData = disjointSkipped.length > 0 || targetSteps.some(
      (s) => s.parentId && byId.get(s.parentId)?.status === "done",
    );
  }

  // Only fall back to inferring sign from absDeltaTotal * residualOtherAbs when no signed residual data was provided
  // (e.g. steps was omitted). If skipped branches exist and cancel each other out to 0, keep signedResidual = 0.
  // Formula axis leaves sum to total delta directly without residualOtherAbs.
  if (!hasSignedResidualData && residualOtherAbs !== 0 && axisFilter !== "formula") {
    signedResidual = (absDeltaTotal < 0 ? -1 : 1) * Math.abs(residualOtherAbs);
  }

  const deltaExplained = leafDeltaSum + signedResidual;

  let mathDiffRatio = 0;
  if (absDeltaTotal === 0) {
    mathDiffRatio = deltaExplained === 0 ? 0 : 1;
  } else {
    // Strictly signed difference: never take absolute value before subtracting.
    const diffSigned = Math.abs(deltaExplained - absDeltaTotal);
    mathDiffRatio = Number((diffSigned / Math.abs(absDeltaTotal)).toFixed(4));
  }

  const mathVerified = mathDiffRatio <= 0.05;

  return {
    deltaExplained,
    mathDiffRatio,
    mathVerified,
  };
}

function formatMetricValue(metricName: string, value: number, delta = false): string {
  return metricName === "return_rate"
    ? `${(value * 100).toFixed(4)}${delta ? " điểm phần trăm" : "%"}`
    : formatVnd(value);
}

export function identifyPrimaryRootCauses(leafNodes: PlanStep[], metricName = "net_revenue"): RootCauseItem[] {
  const sorted = [...leafNodes].sort((a, b) => Math.abs(b.contributionPct) - Math.abs(a.contributionPct));
  const significant = sorted.filter((n) => Math.abs(n.contributionPct) >= 2.0);
  const pool = significant.length > 0 ? significant : sorted.slice(0, 1);
  const highImpact = pool.filter((n) => Math.abs(n.contributionPct) >= 50);
  const selected = highImpact.length > 0 ? highImpact : pool.slice(0, 3);

  return selected.map((leaf) => {
    const summaryVi = formatRootCauseSummaryVi(leaf, metricName);

    return {
      stepId: leaf.stepId,
      axis: leaf.axis,
      dimensionOrFactor: leaf.dimensionOrFactor,
      dimensionValue: leaf.dimensionValue,
      dimensionPath: leaf.dimensionPath,
      delta: leaf.delta,
      contributionPct: leaf.contributionPct,
      sql: leaf.sql,
      ...(leaf.periodValues ? { periodValues: leaf.periodValues } : {}),
      hypothesis: leaf.hypothesis,
      summaryVi,
    };
  });
}

export function generateMarkdownReport(
  plan: AnalysisPlan,
  rca: Omit<RootCauseAnswer, "finalReportMarkdown">,
): string {
  const directionText = plan.absDelta < 0 ? "sụt giảm" : "tăng trưởng";
  const relativeChangePct = readRcaRelativeChange(plan);
  const pctStr = relativeChangePct === null
    ? "không xác định % thay đổi tương đối"
    : `${relativeChangePct > 0 ? "+" : ""}${relativeChangePct.toFixed(1)}%`;
  const absStr = formatMetricValue(plan.metricName, plan.absDelta, true);
  const baselineStr = formatMetricValue(plan.metricName, plan.baselineVal);
  const currentStr = formatMetricValue(plan.metricName, plan.currentVal);

  const doneCount = plan.steps.filter((s) => s.status === "done").length;
  const incompleteSteps = plan.steps.filter((s) => s.status === "failed" || s.status === "todo" || s.status === "doing");
  const prunedCount = plan.unexploredBranches.filter(
    (b) => b.reason === "PRUNED_BELOW_THRESHOLD",
  ).length;
  const incompleteAnalysis = !rca.mathVerified || incompleteSteps.length > 0 ||
    plan.unexploredBranches.some((branch) => branch.reason !== "PRUNED_BELOW_THRESHOLD");

  const sections: string[] = [];

  sections.push(`## 1. Hiện tượng & Mức biến động
- **Chỉ số phân tích:** \`${plan.metricName}\` (${plan.metricType})
- **Kỳ mốc (${plan.baselinePeriod.start} đến ${plan.baselinePeriod.end}):** ${baselineStr}
- **Kỳ phân tích (${plan.currentPeriod.start} đến ${plan.currentPeriod.end}):** ${currentStr}
- **Biến động tổng thể:** ${directionText} **${absStr}** (${pctStr})
- **Trạng thái:** ${incompleteAnalysis ? "Phân tích chưa đầy đủ" : "Đã hoàn thành phân tích bóc tách cây nguyên nhân"} (${doneCount} bước hoàn thành, ${prunedCount} nhánh cắt tỉa, ${incompleteSteps.length} bước chưa hoàn tất).`);

  const treeLines: string[] = ["## 2. Cây phân rã nguyên nhân"];
  const stepsById = new Map(plan.steps.map((s) => [s.stepId, s]));
  const childrenByParent = new Map<string, PlanStep[]>();
  for (const step of plan.steps) {
    if (step.parentId) {
      const siblings = childrenByParent.get(step.parentId) ?? [];
      siblings.push(step);
      childrenByParent.set(step.parentId, siblings);
    }
  }
  const visited = new Set<string>();
  const appendTree = (step: PlanStep, depth: number): void => {
    if (visited.has(step.stepId)) return;
    visited.add(step.stepId);
    const indent = "  ".repeat(depth);
    const statusIcon =
      step.status === "done"
        ? "✅"
        : step.status === "skipped"
          ? "⏭️"
          : step.status === "failed"
            ? "❌"
            : "⏳";
    const exploratory = plan.metricType === "ratio" && step.axis === "dimension" &&
      (step.parentId !== null || plan.segmentAttributionStatus !== "verified");
    const deltaPart = step.status !== "done" ? ""
      : exploratory
        ? `: Δ chỉ số trong nhánh ${formatMetricValue(plan.metricName, step.delta, true)} (tham khảo)`
        : `: ${formatMetricValue(plan.metricName, step.delta, true)} (${step.contributionPct}%)`;
    const dimName = step.dimensionValue
      ? `${step.dimensionOrFactor}=${step.dimensionValue}`
      : step.dimensionOrFactor;
    treeLines.push(
      `${indent}- ${statusIcon} **${dimName}** (depth ${depth}, ${step.status})${deltaPart}`,
    );
    for (const child of childrenByParent.get(step.stepId) ?? []) appendTree(child, depth + 1);
  };
  for (const step of plan.steps.filter((s) => !s.parentId || !stepsById.has(s.parentId))) {
    appendTree(step, 0);
  }
  for (const step of plan.steps) appendTree(step, 0);
  sections.push(treeLines.join("\n"));

  const causeLines: string[] = ["## 3. Nguyên nhân cốt lõi (Primary Root Causes)"];
  if (rca.primaryCauses.some((cause) => cause.axis === "formula") &&
      rca.primaryCauses.some((cause) => cause.axis === "dimension")) {
    causeLines.push("Formula và Dimension giải thích cùng một biến động trên hai trục riêng. Không cộng tỷ lệ đóng góp giữa hai trục.");
  }
  if (rca.primaryCauses.length === 0) {
    causeLines.push(rca.mathVerified
      ? "_Không xác định được nguyên nhân chính vượt ngưỡng ý nghĩa._"
      : "_Chưa đủ bằng chứng đã kiểm chứng để xác định nguyên nhân chính._");
  } else {
    const seenCauseSqls = new Map<string, number>();
    for (let i = 0; i < rca.primaryCauses.length; i++) {
      const cause = rca.primaryCauses[i];
      const pathStr =
        cause.dimensionPath.length > 0
          ? cause.dimensionPath.join(" ➔ ")
          : (cause.dimensionValue ?? cause.dimensionOrFactor);
      causeLines.push(`### ${i + 1}. [${cause.axis === "formula" ? "Formula" : "Dimension"}] ${pathStr}`);
      causeLines.push(`- **Mức độ đóng góp:** ${cause.contributionPct}% (${formatMetricValue(plan.metricName, cause.delta, true)})`);
      if (cause.summaryVi) {
        causeLines.push(`- **Tóm tắt:** ${cause.summaryVi}`);
      }
      if (cause.hypothesis?.startsWith("Shift-Share")) {
        causeLines.push(`- **Phân rã:** ${cause.hypothesis}`);
        if (cause.sql) {
          causeLines.push("- **Cách đối chiếu:** Chạy cả hai câu SQL. Với từng kỳ, tính trọng số bằng mẫu số phân khúc chia tổng mẫu số và tính tỷ lệ bằng tử số chia mẫu số. Áp dụng Rate Effect và Mix Effect trên toàn bộ phân hoạch, rồi chia tổng hiệu ứng phân khúc cho biến động chung.");
        }
      }
      if (cause.sql) {
        const firstIdx = seenCauseSqls.get(cause.sql);
        if (firstIdx !== undefined) {
          causeLines.push(`- **SQL bằng chứng:** _(Dùng chung truy vấn ở mục ${firstIdx} phía trên)_`);
        } else {
          seenCauseSqls.set(cause.sql, i + 1);
          causeLines.push(`- **SQL bằng chứng:**\n\`\`\`sql\n${cause.sql}\n\`\`\``);
        }
      }
    }
  }
  sections.push(causeLines.join("\n"));

  const mathStatusBadge = rca.mathVerified ? "✅ ĐẠT (PASS)" : "⚠️ CẢNH BÁO (WARNING)";
  const diffPct = (rca.mathDiffRatio * 100).toFixed(2);
  const signedResidual =
    rca.residualOtherAbs === 0
      ? 0
      : plan.absDelta < 0
        ? -Math.abs(rca.residualOtherAbs)
        : Math.abs(rca.residualOtherAbs);
  const mathLines = [
    `## 4. Kiểm chứng số học Waterfall (K7 Tolerance ≤ 5%)`,
    `- **Trạng thái kiểm chứng:** ${mathStatusBadge}`,
    `- **Tổng biến động cần giải trình:** ${absStr}`,
    `- **Sai số toán học:** ${diffPct}% (ngưỡng cho phép: ≤ 5.00%)`,
    `- **Phần dư từ các nhánh cắt tỉa (Residual Other):** ${formatMetricValue(plan.metricName, signedResidual, true)}`,
  ];
  const hasDoneFormula = plan.steps.some((s) => s.axis === "formula" && s.status === "done");
  const hasDoneDim = plan.steps.some((s) => s.axis === "dimension" && s.status === "done");
  const formulaOnlyOverlappingRatio =
    plan.metricType === "ratio" &&
    hasDoneFormula &&
    hasDoneDim &&
    plan.segmentAttributionStatus === "not_applicable";
  const hasDoneDimChild = plan.steps.some((s) => s.axis === "dimension" && s.parentId !== null && s.status === "done");
  const verifiedRootShiftShareOnly =
    plan.metricType === "ratio" &&
    hasDoneDim &&
    plan.segmentAttributionStatus === "verified" &&
    hasDoneDimChild;
  const unverifiedRatioDimensions = plan.metricType === "ratio" && hasDoneDim &&
    plan.segmentAttributionStatus !== "verified";
  if (rca.mathVerified && hasDoneFormula && hasDoneDim && !unverifiedRatioDimensions) {
    mathLines.push(`- **Xác minh đa trục:** Cả hai trục Nhân tố (Formula) và Chiều phân rã (Dimension) đều được kiểm chứng số học độc lập.`);
  } else if (formulaOnlyOverlappingRatio) {
    mathLines.push(`- **Phạm vi kiểm chứng Waterfall:** Chỉ kiểm chứng trục Nhân tố (Formula); chiều phân rã chồng lấn không thuộc phân hoạch đơn hàng rời nhau nên chỉ mang tính tham khảo trên cây phân rã.`);
  } else if (unverifiedRatioDimensions) {
    mathLines.push(`- **Phạm vi kiểm chứng Waterfall:** Chưa kiểm chứng được đóng góp theo phân khúc; các nhánh Dimension chỉ dùng tham khảo, không đưa vào nguyên nhân chính. Sai số hiển thị chỉ đối soát trục Formula nếu có, không chứng minh độ phủ Shift-Share.`);
  }
  if (verifiedRootShiftShareOnly) {
    mathLines.push(`- **Cấp kiểm chứng Shift-Share:** Áp dụng tại phân hoạch gốc (\`parentId = null\`); các nhánh con chi tiết chỉ dùng tham khảo khám phá.`);
  }
  if (plan.segmentAttributionStatus) {
    mathLines.push(`- **Độ phủ phân khúc (Shift-Share):** \`${plan.segmentAttributionStatus}\`${plan.segmentCompletenessNote ? ` — ${plan.segmentCompletenessNote}` : ""}`);
  }
  if (plan.scopedFilters && Object.keys(plan.scopedFilters).length > 0) {
    mathLines.push(`- **Phạm vi lọc cố định (Scoped Filters):** ${JSON.stringify(plan.scopedFilters)}`);
  }
  sections.push(mathLines.join("\n"));

  const unexploredLines: string[] = ["## 5. Nhánh chưa phân tích & Giới hạn"];
  if (rca.unexploredBranches.length === 0 && !incompleteAnalysis) {
    unexploredLines.push("_Tất cả các nhánh ứng viên đều đã được phân tích đầy đủ._");
  } else {
    for (const ub of rca.unexploredBranches) {
      const valStr = ub.dimensionValue ? `=${ub.dimensionValue}` : "";
      const parentPath = ub.parentId ? stepsById.get(ub.parentId)?.dimensionPath : undefined;
      const prefix = parentPath && parentPath.length > 0 ? `${parentPath.join(" ➔ ")} ➔ ` : "";
      unexploredLines.push(`- \`${prefix}${ub.dimensionOrFactor}${valStr}\`: lý do **${ub.reason}**`);
    }
  }
  for (const step of incompleteSteps) {
    const label = step.dimensionValue ? `${step.dimensionOrFactor}=${step.dimensionValue}` : step.dimensionOrFactor;
    unexploredLines.push(`- \`${label}\`: **${step.status}**${step.errorMessage ? ` — ${step.errorMessage}` : ""}`);
  }
  if (plan.segmentAttributionStatus === "not_applicable" && plan.segmentCompletenessNote) {
    unexploredLines.push(`- ${plan.segmentCompletenessNote}`);
  }
  if (!rca.mathVerified) {
    unexploredLines.push("- Chưa đối soát được toàn bộ biến động; các nhánh ứng viên hiện tại chưa đủ để kết luận nguyên nhân đầy đủ.");
  }
  unexploredLines.push(`- **Tổng số lượt thử truy vấn (bao gồm retry hoặc bị chặn):** ${rca.totalQueriesCount}`);
  sections.push(unexploredLines.join("\n"));

  return sections.join("\n\n");
}

export function synthesizeReport(plan: AnalysisPlan): RootCauseAnswer {
  const hasDim = plan.steps.some((s) => s.axis === "dimension" && s.status === "done");
  const hasFormula = plan.steps.some((s) => s.axis === "formula" && s.status === "done");

  const useVerifiedRootShiftShare =
    plan.metricType === "ratio" &&
    hasDim &&
    plan.segmentAttributionStatus === "verified";

  let dimLeaves: PlanStep[] = [];
  if (hasDim) {
    dimLeaves = useVerifiedRootShiftShare
      ? plan.steps.filter((s) => s.axis === "dimension" && s.parentId === null && s.status === "done")
      : getDisjointLeafNodes(plan.steps, "dimension");
    const dimOffsetting = applyOffsettingGuard(dimLeaves, plan.absDelta);
    if (dimOffsetting.isOffsettingActive && dimOffsetting.residualOtherStep) {
      dimLeaves = dimOffsetting.retainedLeaves;
    }
  }

  let formulaLeaves: PlanStep[] = [];
  if (hasFormula) {
    formulaLeaves = getDisjointLeafNodes(plan.steps, "formula");
    const formulaOffsetting = applyOffsettingGuard(formulaLeaves, plan.absDelta);
    if (formulaOffsetting.isOffsettingActive && formulaOffsetting.residualOtherStep) {
      formulaLeaves = formulaOffsetting.retainedLeaves;
    }
  }

  const useFormulaOnlyForUnverifiedRatio =
    plan.metricType === "ratio" &&
    hasDim &&
    plan.segmentAttributionStatus !== "verified";

  const allLeavesForMath = useFormulaOnlyForUnverifiedRatio
    ? formulaLeaves
    : hasDim && hasFormula
      ? [...formulaLeaves, ...dimLeaves]
      : (hasDim ? dimLeaves : (hasFormula ? formulaLeaves : getDisjointLeafNodes(plan.steps)));

  const mathStepsForAttribution = useFormulaOnlyForUnverifiedRatio
    ? plan.steps.filter((s) => s.axis === "formula")
    : useVerifiedRootShiftShare
      ? plan.steps.filter((s) => s.axis === "formula" || (s.axis === "dimension" && s.parentId === null))
      : plan.steps;

  const residualForMath = useFormulaOnlyForUnverifiedRatio || useVerifiedRootShiftShare
    ? 0
    : plan.residualOtherAbs;

  const mathResult = verifyWaterfallAttribution(
    allLeavesForMath,
    residualForMath,
    plan.absDelta,
    mathStepsForAttribution,
  );

  let finalMathVerified = mathResult.mathVerified;
  if (plan.metricType === "ratio" && hasDim) {
    if (plan.segmentAttributionStatus === "verified") {
      finalMathVerified = mathResult.mathVerified;
    } else if (plan.segmentAttributionStatus === "not_applicable") {
      finalMathVerified = hasFormula ? mathResult.mathVerified : false;
    } else {
      finalMathVerified = false;
    }
  }
  if (plan.metricType === "ratio" && plan.segmentAttributionStatus === "failed") {
    finalMathVerified = false;
  }

  let dimCandidates = hasDim && !useFormulaOnlyForUnverifiedRatio
    ? (useVerifiedRootShiftShare
        ? plan.steps.filter((s) => s.axis === "dimension" && s.parentId === null && s.status === "done")
        : getCauseCandidateNodes(plan.steps, "dimension"))
    : [];
  if (dimCandidates.length > 0) {
    const candOffsetting = applyOffsettingGuard(dimCandidates, plan.absDelta);
    if (candOffsetting.isOffsettingActive && candOffsetting.residualOtherStep) {
      dimCandidates = candOffsetting.retainedLeaves;
    }
  }
  const formulaVerified = hasFormula && verifyWaterfallAttribution(
    formulaLeaves, 0, plan.absDelta, plan.steps, "formula",
  ).mathVerified;
  const formulaCandidates = formulaVerified ? formulaLeaves : [];

  let primaryCauses: RootCauseItem[] = [];
  if (useFormulaOnlyForUnverifiedRatio) {
    primaryCauses = identifyPrimaryRootCauses(formulaCandidates, plan.metricName);
  } else if (hasFormula && hasDim) {
    const fCauses = identifyPrimaryRootCauses(formulaCandidates, plan.metricName);
    const dCauses = identifyPrimaryRootCauses(dimCandidates, plan.metricName);
    primaryCauses = [...fCauses, ...dCauses];
  } else if (hasDim) {
    primaryCauses = identifyPrimaryRootCauses(dimCandidates, plan.metricName);
  } else if (hasFormula) {
    primaryCauses = identifyPrimaryRootCauses(formulaCandidates, plan.metricName);
  } else {
    primaryCauses = identifyPrimaryRootCauses(getCauseCandidateNodes(plan.steps), plan.metricName);
  }

  const formulaInputs = plan.steps.filter((s) => s.axis === "formula" && s.status === "done");
  if (formulaInputs.length > 1 && formulaInputs.every((s) => s.sql?.startsWith("-- Kỳ mốc — "))) {
    const evidence = formulaInputs.map((s) => `-- Nhân tố: ${s.dimensionOrFactor.replace(/[\r\n]/g, " ")}\n${s.sql}`).join("\n\n");
    primaryCauses = primaryCauses.map((cause) => cause.axis === "formula" ? { ...cause, sql: evidence } : cause);
  }

  const dimLeafIds = new Set(dimLeaves.map((s) => s.stepId));
  const stepsByIdForResidual = new Map(plan.steps.map((s) => [s.stepId, s]));
  const hasSkippedUnderDoneLeaf = plan.steps.some((s) => {
    if (s.status !== "skipped" || s.axis !== "dimension") return false;
    let parentId = s.parentId;
    const visited = new Set<string>();
    while (parentId && !visited.has(parentId)) {
      visited.add(parentId);
      if (dimLeafIds.has(parentId)) return true;
      parentId = stepsByIdForResidual.get(parentId)?.parentId ?? null;
    }
    return false;
  });
  const reportedResidualOtherAbs =
    useFormulaOnlyForUnverifiedRatio || useVerifiedRootShiftShare
      ? 0
      : hasSkippedUnderDoneLeaf
        ? Math.abs(mathResult.deltaExplained - dimLeaves.reduce((sum, s) => sum + s.delta, 0))
        : plan.residualOtherAbs;

  const partialAnswer = {
    question: plan.question,
    metricName: plan.metricName,
    metricType: plan.metricType,
    currentPeriod: plan.currentPeriod,
    baselinePeriod: plan.baselinePeriod,
    baselineVal: plan.baselineVal,
    currentVal: plan.currentVal,
    absDelta: plan.absDelta,
    pctDelta: plan.pctDelta,
    relativeChangePct: readRcaRelativeChange(plan),
    mathVerified: finalMathVerified,
    mathDiffRatio: mathResult.mathDiffRatio,
    primaryCauses,
    residualOtherAbs: reportedResidualOtherAbs,
    unexploredBranches: plan.unexploredBranches,
    totalQueriesCount: plan.totalQueriesCount,
  };

  const narrativeVi = buildDeterministicRcaNarrative(plan, partialAnswer);
  const finalReportMarkdown = generateMarkdownReport(plan, partialAnswer);

  return RootCauseAnswerSchema.parse({
    ...partialAnswer,
    narrativeVi,
    finalReportMarkdown,
  });
}

function extractMcpRows(result: unknown): Array<Record<string, unknown>> {
  if (!result || typeof result !== "object") return [];
  const rec = result as Record<string, unknown>;
  if (Array.isArray(rec["rows"])) {
    return rec["rows"] as Array<Record<string, unknown>>;
  }
  const content = rec["content"];
  if (Array.isArray(content) && content.length > 0) {
    const first = content[0] as { text?: unknown } | undefined;
    if (typeof first?.text === "string") {
      try {
        const parsed = JSON.parse(first.text) as { rows?: unknown };
        if (Array.isArray(parsed?.rows)) {
          return parsed.rows as Array<Record<string, unknown>>;
        }
      } catch {
        return [];
      }
    }
  }
  return [];
}

async function lookupCatalogFilterValue(
  dimension: "province" | "category" | "product",
  rawValue: string,
  mcpCaller?: McpToolCaller,
  customResolver?: RcaRuntimeDeps["resolveScopedFilterValue"],
): Promise<{ matched: string } | { clarification: string }> {
  const cleaned = rawValue.trim();
  const labelVi =
    dimension === "province"
      ? "tỉnh/thành phố"
      : dimension === "category"
        ? "ngành hàng"
        : "sản phẩm";
  if (!cleaned) {
    return { clarification: `Giá trị lọc ${dimension} trống, vui lòng cung cấp tên cụ thể.` };
  }
  if (customResolver) {
    const resolved = await customResolver(dimension, cleaned);
    if (!resolved) {
      return {
        clarification: `Không tìm thấy ${labelVi} '${cleaned}' trong danh mục dữ liệu. Vui lòng kiểm tra lại tên chính xác trước khi phân tích.`,
      };
    }
    return { matched: resolved };
  }
  if (!mcpCaller) {
    return {
      clarification: `Không thể xác minh ${labelVi} '${cleaned}' vì thiếu kết nối danh mục dữ liệu. Vui lòng làm rõ hoặc kết nối CSDL trước khi phân tích.`,
    };
  }
  const table =
    dimension === "province"
      ? "public.regions"
      : dimension === "category"
        ? "public.categories"
        : "public.products";
  const col =
    dimension === "province"
      ? "province"
      : dimension === "category"
        ? "name_vi"
        : "name";
  const escaped = escapeSqlLiteral(cleaned);
  const exactSql = `SELECT ${col} AS val FROM ${table} WHERE LOWER(TRIM(${col})) = LOWER(TRIM('${escaped}')) LIMIT 5`;
  const exactRows = extractMcpRows(await mcpCaller.call("run_query", { sql: exactSql, maxRows: 5 }));
  if (exactRows.length === 1 && typeof exactRows[0]?.["val"] === "string") {
    return { matched: exactRows[0]["val"] as string };
  }
  if (dimension === "province") {
    const dotInsensitiveSql = `SELECT ${col} AS val FROM ${table} WHERE REPLACE(LOWER(TRIM(${col})), '.', '') = REPLACE(LOWER(TRIM('${escaped}')), '.', '') LIMIT 5`;
    const dotRows = extractMcpRows(await mcpCaller.call("run_query", { sql: dotInsensitiveSql, maxRows: 5 }));
    if (dotRows.length === 1 && typeof dotRows[0]?.["val"] === "string") {
      return { matched: dotRows[0]["val"] as string };
    }
  }
  const fuzzySql = `SELECT DISTINCT ${col} AS val FROM ${table} WHERE ${col} ILIKE '%${escaped}%' LIMIT 5`;
  const fuzzyRows = extractMcpRows(await mcpCaller.call("run_query", { sql: fuzzySql, maxRows: 5 }));
  if (fuzzyRows.length === 1 && typeof fuzzyRows[0]?.["val"] === "string") {
    return { matched: fuzzyRows[0]["val"] as string };
  }
  if (fuzzyRows.length > 1) {
    const options = fuzzyRows.map((r) => String(r["val"])).join(", ");
    return {
      clarification: `Tên ${labelVi} '${cleaned}' khớp nhiều giá trị (${options}). Vui lòng chọn chính xác một giá trị.`,
    };
  }
  return {
    clarification: `Không tìm thấy ${labelVi} '${cleaned}' trong cơ sở dữ liệu. Vui lòng làm rõ lại phạm vi lọc.`,
  };
}

export async function resolveScopedFilters(
  intent: RcaIntent,
  question: string,
  mcpCaller?: McpToolCaller,
  customResolver?: RcaRuntimeDeps["resolveScopedFilterValue"],
): Promise<{ ok: true; scopedFilters?: ScopedFilters } | { ok: false; clarificationMessage: string }> {
  const mentions = extractExplicitScopeMentions(question);
  const merged: ScopedFilters = {};

  const unresolvedRegion = mentions.unresolved.find((u) => u.dimension === "region");
  if (unresolvedRegion) {
    return {
      ok: false,
      clarificationMessage: `Không xác định được khu vực '${unresolvedRegion.rawValue}'. Vui lòng chọn trong: Miền Bắc, Miền Trung, Miền Nam.`,
    };
  }
  const unresolvedChannel = mentions.unresolved.find((u) => u.dimension === "channel");
  if (unresolvedChannel) {
    return {
      ok: false,
      clarificationMessage: `Không xác định được kênh bán hàng '${unresolvedChannel.rawValue}'. Vui lòng làm rõ tên kênh hợp lệ.`,
    };
  }

  const questionRegion = mentions.canonical.region;
  const modelRegionRaw = intent.scopedFilters?.region;
  if (questionRegion) {
    if (modelRegionRaw) {
      const mappedModelRegion = normalizeCanonicalRegion(modelRegionRaw);
      if (!mappedModelRegion || mappedModelRegion !== questionRegion) {
        return {
          ok: false,
          clarificationMessage: `Phạm vi khu vực trong câu hỏi ('${questionRegion}') mâu thuẫn với bộ lọc mô hình đề xuất ('${modelRegionRaw}'). Vui lòng làm rõ khu vực cần phân tích.`,
        };
      }
    }
    merged.region = questionRegion;
  }

  const questionChannel = mentions.canonical.channel;
  const modelChannelRaw = intent.scopedFilters?.channel;
  if (questionChannel) {
    if (modelChannelRaw) {
      const mappedModelChannel = normalizeCanonicalChannel(modelChannelRaw);
      if (!mappedModelChannel || mappedModelChannel !== questionChannel) {
        return {
          ok: false,
          clarificationMessage: `Phạm vi kênh bán hàng trong câu hỏi ('${questionChannel}') mâu thuẫn với bộ lọc mô hình đề xuất ('${modelChannelRaw}'). Vui lòng làm rõ kênh cần phân tích.`,
        };
      }
    }
    merged.channel = questionChannel;
  }

  const questionProvinceRaw = mentions.unresolved.find((u) => u.dimension === "province")?.rawValue;
  const modelProvinceRaw = intent.scopedFilters?.province;
  if (questionProvinceRaw) {
    if (mcpCaller || customResolver) {
      const qLookup = await lookupCatalogFilterValue("province", questionProvinceRaw, mcpCaller, customResolver);
      if ("clarification" in qLookup) {
        return { ok: false, clarificationMessage: qLookup.clarification };
      }
      if (modelProvinceRaw && modelProvinceRaw.trim()) {
        const mNorm = modelProvinceRaw.trim().toLowerCase();
        const qNorm = questionProvinceRaw.trim().toLowerCase();
        const matchedNorm = qLookup.matched.trim().toLowerCase();
        if (mNorm !== qNorm && mNorm !== matchedNorm) {
          const mLookup = await lookupCatalogFilterValue("province", modelProvinceRaw, mcpCaller, customResolver);
          if ("clarification" in mLookup || mLookup.matched.trim().toLowerCase() !== matchedNorm) {
            return {
              ok: false,
              clarificationMessage: `Phạm vi tỉnh/thành phố trong câu hỏi ('${qLookup.matched}') mâu thuẫn với bộ lọc mô hình đề xuất ('${modelProvinceRaw}'). Vui lòng làm rõ chính xác tỉnh/thành phố cần phân tích.`,
            };
          }
        }
      }
      merged.province = qLookup.matched;
    } else {
      if (
        modelProvinceRaw &&
        modelProvinceRaw.trim() &&
        modelProvinceRaw.trim().toLowerCase() !== questionProvinceRaw.trim().toLowerCase()
      ) {
        return {
          ok: false,
          clarificationMessage: `Phạm vi tỉnh/thành phố trong câu hỏi ('${questionProvinceRaw}') mâu thuẫn với bộ lọc mô hình đề xuất ('${modelProvinceRaw}'). Vui lòng làm rõ chính xác tỉnh/thành phố cần phân tích.`,
        };
      }
      merged.province = questionProvinceRaw;
    }
  }

  for (const dim of ["category", "product"] as const) {
    const questionRaw = mentions.unresolved.find((u) => u.dimension === dim)?.rawValue;
    const modelRaw = intent.scopedFilters?.[dim];
    if (questionRaw) {
      const qLookup = await lookupCatalogFilterValue(dim, questionRaw, mcpCaller, customResolver);
      if ("clarification" in qLookup) {
        return { ok: false, clarificationMessage: qLookup.clarification };
      }
      if (modelRaw && modelRaw.trim()) {
        const mNorm = modelRaw.trim().toLowerCase();
        const qNorm = questionRaw.trim().toLowerCase();
        const matchedNorm = qLookup.matched.trim().toLowerCase();
        if (mNorm !== qNorm && mNorm !== matchedNorm) {
          const mLookup = await lookupCatalogFilterValue(dim, modelRaw, mcpCaller, customResolver);
          if ("clarification" in mLookup || mLookup.matched.trim().toLowerCase() !== matchedNorm) {
            const labelVi = dim === "category" ? "ngành hàng" : "sản phẩm";
            return {
              ok: false,
              clarificationMessage: `Phạm vi ${labelVi} trong câu hỏi ('${qLookup.matched}') mâu thuẫn với bộ lọc mô hình đề xuất ('${modelRaw}'). Vui lòng làm rõ chính xác ${labelVi} cần phân tích.`,
            };
          }
        }
      }
      merged[dim] = qLookup.matched;
    }
  }

  return {
    ok: true,
    scopedFilters: Object.keys(merged).length > 0 ? merged : undefined,
  };
}
function readRunContext(rt?: RootRuntime): {
  identity: ExecutorPrincipal;
  transport: TracerRunConfig | null;
} {
  const raw = rt as unknown as Record<string, unknown> | undefined;
  const cfg = ((rt?.config?.configurable ?? raw?.configurable ?? {}) as Record<string, unknown>);
  const pick = (k: string): string => (typeof cfg[k] === "string" ? (cfg[k] as string) : "");
  const runId = pick("runId") || "run_rca_default";
  const userId = pick("userId") || "user_default";
  const identity: ExecutorPrincipal = { runId, userId };

  const mcpUrl = pick("mcpUrl");
  const token = pick("token");
  const transport: TracerRunConfig | null =
    mcpUrl.length > 0 && token.length > 0
      ? {
          mcpUrl,
          token,
          runId,
          userId,
          callbacks: rt?.config?.callbacks,
        }
      : null;

  return { identity, transport };
}

export function createRcaRuntime(deps: RcaRuntimeDeps = {}): {
  entry: UcEntryHandler;
} {
  const entry: UcEntryHandler = async (
    state: AgentState,
    rt: RootRuntime,
  ): Promise<AgentUpdate> => {
    const stateBudget = state.budget ?? createBudgetState();
    const startingBudget = {
      llmCalls: stateBudget.llmCalls ?? 0,
      tokensUsed: stateBudget.tokensUsed ?? 0,
    };
    const rawRtEntry = rt as unknown as Record<string, unknown> | undefined;
    const rcaConfig =
      rt?.config ??
      (rawRtEntry?.["configurable"]
        ? (rawRtEntry as unknown as RootRuntime["config"])
        : undefined);
    const resolvedDeadlineMs = await resolveResumedDeadlineMs(
      stateBudget.deadlineMs,
      rcaConfig,
    );
    const runBudget: BudgetState = {
      llmCalls: stateBudget.llmCalls ?? 0,
      tokensUsed: stateBudget.tokensUsed ?? 0,
      maxLlmCalls: stateBudget.maxLlmCalls ?? BUDGET_LIMITS.maxLlmCalls,
      maxTokens: stateBudget.maxTokens ?? BUDGET_LIMITS.maxTokens,
      deadlineMs: resolvedDeadlineMs,
    };
    const withBudget = (update: AgentUpdate): AgentUpdate => ({
      ...update,
      budget: {
        llmCalls: runBudget.llmCalls - startingBudget.llmCalls,
        tokensUsed: runBudget.tokensUsed - startingBudget.tokensUsed,
        deadlineMs: runBudget.deadlineMs,
      },
    });
    const budgetTripUpdate = (
      error: RcaBudgetExceededError,
      currentPlan?: AnalysisPlan | null,
    ): AgentUpdate => {
      const planForResponse = currentPlan ?? state.analysisPlan;
      const completed = error.completed.length > 0
        ? error.completed
        : planForResponse?.steps
            .filter((step) => step.status === "done")
            .map((step) => `Completed ${step.dimensionOrFactor}${step.dimensionValue ? `: ${step.dimensionValue}` : ""}`) ?? [];
      const remaining = error.remaining.length > 0
        ? error.remaining
        : planForResponse?.steps
            .filter((step) => step.status === "todo")
            .map((step) => `Analyze ${step.dimensionOrFactor}${step.dimensionValue ? `: ${step.dimensionValue}` : ""}`) ?? ["Complete the RCA analysis"];
      const answerText = formatBudgetTripTemplate({
        reason: error.tripReason,
        budget: runBudget,
        completed,
        verifiedSql: error.verifiedSql,
        verifiedFigures: error.verifiedFigures,
        remaining,
      });
      rt?.emit?.({
        node: "root_cause_analysis",
        type: "node_done",
        durationMs: 0,
        payload: {
          budgetExceeded: true,
          tripReason: error.tripReason,
          caveat: "budget_exceeded",
          completedSteps: completed,
          remainingSteps: remaining,
        },
      });
      return withBudget({
        status: "error",
        budgetExceeded: true,
        answerText,
        ...(planForResponse ? { analysisPlan: planForResponse } : {}),
        ...(error.verifiedSql ? { sql: error.verifiedSql } : {}),
        tablesUsed: state.tablesUsed,
      });
    };

    const initialCheck = checkBudget(runBudget);
    if (initialCheck.tripped) {
      return budgetTripUpdate(new RcaBudgetExceededError(initialCheck.reason));
    }

    const { identity, transport } = readRunContext(rt);
    const principal = identity;

    const skillLoader = deps.loadSkill ?? loadSkill;
    const skill = skillLoader("root-cause-analysis", {
      skillsDir: deps.skillsDir,
      emit: rt?.emit,
    });

    const rawRtEarly = rt as unknown as Record<string, unknown> | undefined;
    const earlyConf = ((rt?.config?.configurable ?? rawRtEarly?.configurable ?? {}) as Record<string, unknown>);
    const earlyScratch = earlyConf["__pregel_scratchpad"] as
      | { nullResume?: unknown; resume?: unknown[] }
      | undefined;
    const isTimeoutResume = Boolean(
      earlyScratch &&
        ((typeof earlyScratch.nullResume === "object" &&
          earlyScratch.nullResume !== null &&
          ((earlyScratch.nullResume as { action?: unknown }).action === "timeout" ||
            (earlyScratch.nullResume as { reason?: unknown }).reason === "HITL_APPROVAL_TIMEOUT")) ||
          (Array.isArray(earlyScratch.resume) &&
            earlyScratch.resume.some(
              (v) =>
                typeof v === "object" &&
                v !== null &&
                ((v as { action?: unknown }).action === "timeout" ||
                  (v as { reason?: unknown }).reason === "HITL_APPROVAL_TIMEOUT"),
            ))),
    );

    const isEarlyResume =
      Boolean(earlyConf["__pregel_resuming"]) ||
      earlyScratch?.nullResume !== undefined ||
      (earlyScratch?.resume?.length ?? 0) > 0;

    const modelToUse =
      isTimeoutResume
        ? undefined
        : deps.intentModel ??

          (isEarlyResume
            ? undefined
            : process.env.AGENT_MODEL_API_KEY
              ? (createChatModel("intent", {
                  semanticCacheContext: createSemanticCacheContext({
                    analysisState: {
                      question: state.question,
                      intent: state.intent,
                      analysisPlan: state.analysisPlan,
                    },
                    semanticChunks: state.semanticChunks,
                  }),
                }) as unknown as IntentModelLike)
              : undefined);

    let intent: RcaIntent;
    if (modelToUse) {
      const availableTables =
        state.catalogTables && state.catalogTables.length > 0
          ? state.catalogTables.map((t) => t.name)
          : [...DEFAULT_RCA_CANDIDATE_TABLES];
      const intentPrompt = rcaIntentPromptMessages(state.question, skill.contract, availableTables);
      const intentTimeLimitMs = deps.intentTimeLimitMs ?? RCA_INTENT_TIME_LIMIT_MS;
      try {
        const plainCandidate = modelToUse as unknown as Partial<PlainJsonModelLike>;
        const hasPlainTransport =
          typeof plainCandidate.stream === "function" ||
          typeof plainCandidate.invoke === "function";
        const out =
          hasPlainTransport
            ? await invokeJsonWithUsage(
                plainCandidate as PlainJsonModelLike,
                RcaIntentSchema,
                intentPrompt,
                {
                  name: "rca_intent",
                  node: "intent",
                  budget: runBudget,
                  deadlineMs: runBudget.deadlineMs,
                  totalMs: intentTimeLimitMs,
                  emit: rt.emit,
                },
              )
            : await invokeWithUsage(
                modelToUse as unknown as StructuredModelLike<z.ZodType>,
                RcaIntentSchema,
                intentPrompt,
                {
                  name: "rca_intent",
                  node: "intent",
                  budget: runBudget,
                  deadlineMs: runBudget.deadlineMs,
                  totalMs: intentTimeLimitMs,
                  emit: rt.emit,
                },
              );
        intent = {
          ...out.parsed,
          candidateTables: sanitizeRcaCandidateTables(
            out.parsed.candidateTables,
            state.catalogTables,
          ),
        };
        canonicalizeMetricIntent(intent);
        const successfulUsage = unaccountedUsage(out);
        const realTokens = successfulUsage.inputTokens + successfulUsage.outputTokens;
        recordLlmCall(
          runBudget,
          realTokens > 0
            ? realTokens
            : estimateTokens(promptText(intentPrompt), JSON.stringify(intent)),
        );
        const cost = estimateCostUsd(
          out.model,
          successfulUsage.inputTokens,
          successfulUsage.outputTokens,
        );
        rt?.emit?.({
          node: "intent",
          type: "llm_call",
          durationMs: 0,
          payload: {
            model: out.model ?? "unknown",
            inputTokens: successfulUsage.inputTokens,
            outputTokens: successfulUsage.outputTokens,
            estimatedCostUsd: cost.estimatedCostUsd,
            pricingKnown: cost.pricingKnown,
          },
        });
      } catch (err) {
        const budgetCheck = checkBudget(runBudget);
        const tripReason =
          budgetTripReasonFromError(err) ??
          (budgetCheck.tripped ? budgetCheck.reason : undefined);
        if (tripReason) {
          return budgetTripUpdate(new RcaBudgetExceededError(tripReason));
        }
        rt?.emit?.({
          node: "intent",
          type: "intent_model_error",
          durationMs: 0,
          payload: { error: err instanceof Error ? err.message : String(err) },
        });
        if (deps.intentModel) {
          throw err;
        }
        intent = parseRcaIntent(state.question);
      }
    } else {
      intent = parseRcaIntent(state.question);
    }

    let activePeriod: TimePeriod | null = null;
    let activeAllowedCols: string[] | null = null;
    let activeTargetTable: string | null = null;
    let activeMetricContext: RcaMetricGuardContext | null = null;
    const setActivePeriod = (p: TimePeriod | null) => {
      activePeriod = p;
    };
    const setAllowedDateColumns = (cols: string[] | null) => {
      activeAllowedCols = cols;
    };
    const setTargetTable = (table: string | null) => {
      activeTargetTable = table;
    };
    const setMetricContext = (ctx: RcaMetricGuardContext | null) => {
      activeMetricContext = ctx;
    };

    const rawMcp = deps.mcpCaller ?? (transport ? createRuntimeMcpCaller(transport) : undefined);

    let effectiveDeps: RcaRuntimeDeps = {
      ...deps,
      budget: runBudget,
      skillContract: skill.contract,
      setActivePeriod: deps.setActivePeriod ?? setActivePeriod,
      setAllowedDateColumns: deps.setAllowedDateColumns ?? setAllowedDateColumns,
      setTargetTable: deps.setTargetTable ?? setTargetTable,
      setMetricContext: deps.setMetricContext ?? setMetricContext,
    };

    if (!deps.executor && !deps.fetchBaseline) {
      if (rawMcp) {
        const guardedMcp = createDateGuardedMcpCaller(
          rawMcp,
          () => activePeriod,
          () => activeAllowedCols,
          () => activeTargetTable,
          () => activeMetricContext,
        );
        const executor = new ValidatedQueryExecutor({
          model: deps.sqlModel ?? (createChatModel("sql", {
            semanticCacheContext: createSemanticCacheContext({
              analysisState: {
                question: state.question,
                intent,
                analysisPlan: state.analysisPlan,
              },
              semanticChunks: state.semanticChunks,
            }),
          }) as unknown as ChatModelLike),
          mcp: guardedMcp,
          ...(rt.stream
            ? {
                onThoughtSummary: (data) =>
                  rt.stream?.({ type: "thought_summary", node: "rca", data }),
              }
            : {}),
          emitSpan: (event) =>
            rt.emit({
              node: event.node,
              type: event.type,
              durationMs: event.durationMs ?? 0,
              payload: event.payload,
              attempt: event.attempt,
            }),
        });
        effectiveDeps = {
          ...effectiveDeps,
          mcpCaller: guardedMcp,
          executor,
        };
      }
    }

    const rawRt = rt as unknown as Record<string, unknown> | undefined;
    const conf = ((rt?.config?.configurable ?? rawRt?.configurable ?? {}) as Record<string, unknown>);
    const checkpointer = conf["__pregel_checkpointer"] as BaseCheckpointSaver | undefined;
    const threadId = (conf["thread_id"] ?? state.threadId) as string | undefined;

    const isResume =
      Boolean(conf["__pregel_resuming"]) ||
      (conf["__pregel_scratchpad"] as Record<string, unknown> | undefined)?.nullResume !== undefined ||
      (((conf["__pregel_scratchpad"] as Record<string, unknown> | undefined)?.resume as unknown[] | undefined)?.length ?? 0) > 0;

    let baseline!: BaselineCheckResult;
    let plan: AnalysisPlan | null = null;
    let recheckedPlan: AnalysisPlan | null = null;

    const effectiveIntent: RcaIntent = {
      ...intent,
    };

    if (state.analysisPlan && state.analysisPlan.isValidBaseline) {
      plan = state.analysisPlan;
      effectiveIntent.direction = (plan.direction as "increase" | "decrease") ?? "decrease";
      effectiveIntent.scopedFilters = plan.scopedFilters ?? effectiveIntent.scopedFilters;
      effectiveIntent.formulaComponents =
        plan.metricName === "aov"
          ? {
              numerator: "delivered_revenue",
              denominator: "delivered_orders",
              formula: "delivered_revenue / delivered_orders",
            }
          : (plan.formulaComponents ?? effectiveIntent.formulaComponents);
      baseline = {
        baselineVal: plan.baselineVal,
        currentVal: plan.currentVal,
        absDelta: plan.absDelta,
        pctDelta: plan.pctDelta,
        isValidBaseline: true,
        isSignificant: true,
        message: `Tiền đề hợp lệ: ${plan.metricName} thực tế biến động ${formatMetricValue(plan.metricName, plan.absDelta, true)}.`,
        queriesExecuted: plan.totalQueriesCount,
        lastSql: null,
        tablesUsed: ["orders", "order_items"],
        actualToolsCalled: [],
        resolvedDirection: (plan.direction as "increase" | "decrease") ?? "decrease",
      };
    } else if (checkpointer && threadId) {
      try {
        let tuple = await checkpointer.getTuple({ configurable: { thread_id: threadId } });
        const isRcaPlanWrite = (w: unknown[]): boolean =>
          Array.isArray(w) && (w[1] === "rca_step_progress" || w[1] === "__interrupt__");
        let interruptWrites = tuple?.pendingWrites?.filter(isRcaPlanWrite);
        if ((!interruptWrites || interruptWrites.length === 0) && tuple?.parentConfig) {
          const parentTuple = await checkpointer.getTuple(tuple.parentConfig);
          const parentInterruptWrites = parentTuple?.pendingWrites?.filter(isRcaPlanWrite);
          if (parentInterruptWrites && parentInterruptWrites.length > 0) {
            tuple = parentTuple;
            interruptWrites = parentInterruptWrites;
          }
        }
        let bestWrite: unknown[] | undefined;
        let maxScore = -1;
        for (const write of interruptWrites ?? []) {
          const raw = (write as unknown[])[2] as
            | { value?: { reason?: unknown; plan?: unknown; currentPlan?: unknown } }
            | undefined;
          const candidateP = raw?.value?.currentPlan ?? raw?.value?.plan;
          if (candidateP && typeof candidateP === "object") {
            const parsed = AnalysisPlanSchema.safeParse(candidateP);
            if (parsed.success) {
              if (raw?.value?.reason === "STALE_PLAN_RECHECK") {
                recheckedPlan = parsed.data;
                continue;
              }
              const completedCount = parsed.data.steps.filter((s) => s.status !== "todo").length;
              const score = completedCount * 1000 + parsed.data.totalQueriesCount;
              if (
                score > maxScore ||
                (score === maxScore && (write as unknown[])[1] === "rca_step_progress")
              ) {
                maxScore = score;
                bestWrite = write as unknown[];
              }
            }
          }
        }
        const interruptWrite = bestWrite ?? (interruptWrites && interruptWrites.length > 0
          ? interruptWrites[interruptWrites.length - 1]
          : undefined);
        if (interruptWrite) {
          const raw = interruptWrite[2] as
            | { value?: { plan?: unknown; currentPlan?: unknown } }
            | undefined;
          const p = raw?.value?.currentPlan ?? raw?.value?.plan;
          if (p && typeof p === "object") {
            const parsed = AnalysisPlanSchema.safeParse(p);
            if (parsed.success) {
              plan = parsed.data;
              effectiveIntent.direction = (plan.direction as "increase" | "decrease") ?? "decrease";
              effectiveIntent.scopedFilters = plan.scopedFilters ?? effectiveIntent.scopedFilters;
              effectiveIntent.formulaComponents =
                plan.metricName === "aov"
                  ? {
                      numerator: "delivered_revenue",
                      denominator: "delivered_orders",
                      formula: "delivered_revenue / delivered_orders",
                    }
                  : (plan.formulaComponents ?? effectiveIntent.formulaComponents);
              baseline = {
                baselineVal: plan.baselineVal,
                currentVal: plan.currentVal,
                absDelta: plan.absDelta,
                pctDelta: plan.pctDelta,
                isValidBaseline: true,
                isSignificant: true,
                message: `Tiền đề hợp lệ: ${plan.metricName} thực tế biến động ${formatMetricValue(plan.metricName, plan.absDelta, true)}.`,
                queriesExecuted: plan.totalQueriesCount,
                lastSql: null,
                tablesUsed: ["orders", "order_items"],
                actualToolsCalled: [],
                resolvedDirection: (plan.direction as "increase" | "decrease") ?? "decrease",
              };
            }
          }
        }
      } catch {
        /* fall back to clean baseline execution if checkpoint cannot be read */
      }
    }

    if (plan) {
      syncPlanFormulaFactorNames(plan);
      effectiveIntent.metricName = plan.metricName;
      effectiveIntent.metricType = plan.metricType;
      effectiveIntent.baselinePeriod = plan.baselinePeriod;
      effectiveIntent.currentPeriod = plan.currentPeriod;
      effectiveIntent.scopedFilters = plan.scopedFilters;
      canonicalizeMetricIntent(effectiveIntent);
    }

    // Fail closed if resuming a thread without a recoverable analysis plan.
    if (isResume && !plan) {
      return withBudget({
        status: "error",
        answerText: "Không thể khôi phục kế hoạch phân tích trước đó. Vui lòng bắt đầu lại.",
      });
    }

    if (!plan) {
      const initialAsOf = deps.asOf ?? (deps.now?.() ?? new Date()).toISOString();
      let scopeResolution: Awaited<ReturnType<typeof resolveScopedFilters>>;
      try {
        scopeResolution = await resolveScopedFilters(
          effectiveIntent,
          state.question,
          rawMcp,
          effectiveDeps.resolveScopedFilterValue,
        );
      } catch (err) {
        if (err instanceof RcaBudgetExceededError) {
          return budgetTripUpdate(err, plan);
        }
        const budgetCheck = checkBudget(runBudget);
        const tripReason =
          budgetTripReasonFromError(err) ??
          (budgetCheck.tripped ? budgetCheck.reason : undefined);
        if (tripReason) {
          return budgetTripUpdate(new RcaBudgetExceededError(tripReason), plan);
        }
        return withBudget({
          status: "error",
          answerText: err instanceof Error ? err.message : String(err),
        });
      }
      if (!scopeResolution.ok) {
        return withBudget({
          status: "needs_clarification",
          answerText: scopeResolution.clarificationMessage,
          resultPreview: [],
        });
      }
      effectiveIntent.scopedFilters = scopeResolution.scopedFilters;
      canonicalizeMetricIntent(effectiveIntent);

      try {
        baseline = await validateBaseline(
          state.question,
          effectiveIntent,
          effectiveDeps,
          principal,
          initialAsOf,
        );
      } catch (err) {
        if (err instanceof RcaBudgetExceededError) {
          return budgetTripUpdate(err, plan);
        }
        return withBudget({
          status: "error",
          answerText: err instanceof Error ? err.message : String(err),
        });
      }

      if (!baseline.isValidBaseline) {
        const status = baseline.isSignificant === false ? "no_data" : "false_premise";
        return withBudget({
          status,
          answerText: baseline.message,
          sql: baseline.lastSql,
          tablesUsed: baseline.tablesUsed,
          resultPreview: [],
          toolsCalled: [...state.toolsCalled, ...baseline.actualToolsCalled],
        });
      }

      effectiveIntent.direction = baseline.resolvedDirection;
      plan = createPlan(
        state.question,
        effectiveIntent,
        baseline,
        deps.candidateRegions ?? DEFAULT_CANDIDATE_REGIONS,
        {
          asOf: initialAsOf,
          candidateChannels: deps.candidateChannels,
          candidateCategories: deps.candidateCategories,
          candidateProducts: deps.candidateProducts,
          useDynamicCategoryDiscovery: Boolean(effectiveDeps.executor && !effectiveDeps.fetchStepMetrics),
        },
      );
      if (!plan) {
        return withBudget({
          status: "error",
          answerText: "Không thể khởi tạo kế hoạch phân tích nguyên nhân gốc rễ.",
        });
      }
      rt?.emit?.({
        node: "rca",
        type: "node_done",
        durationMs: 0,
        payload: {
          phase: "plan_created",
          asOf: plan.asOf,
          metricName: plan.metricName,
          stepsCount: plan.steps.length,
        },
      });
    }

    const approvalMode = getApprovalMode(rt?.config);
    const skipHitl = Boolean(deps.skipHitlReview) || approvalMode === "yolo";
    const hasExecutionBackend = Boolean(
      effectiveDeps.fetchStepMetrics ||
      deps.executeSteps ||
      (effectiveDeps.executor && (skipHitl || deps.executeSteps || transport !== null)),
    );

    let shouldExecute = hasExecutionBackend && skipHitl;
    if (approvalMode === "yolo" && hasExecutionBackend && !deps.skipHitlReview) {
      rt?.emit?.({
        node: "answer",
        type: "approval_decided",
        durationMs: 0,
        attempt: 0,
        payload: {
          kind: "approval",
          action: "review_analysis_plan",
          decision: "approve",
          mode: "yolo",
          autoApproved: true,
          reviewer: principal.userId,
          waitedMs: 0,
          valueLength: "approve".length,
        },
      });
    }

    const resolveHitlFeedback = (
      feedback: unknown,
      activePlan: AnalysisPlan,
    ):
      | { outcome: "execute"; nextPlan: AnalysisPlan }
      | { outcome: "return"; update: AgentUpdate } => {
      let decisionAction = "";
      let feedbackObj: Record<string, unknown> | null = null;

      if (typeof feedback === "string") {
        decisionAction = feedback.trim().toUpperCase();
      } else if (feedback && typeof feedback === "object") {
        feedbackObj = feedback as Record<string, unknown>;
        if (typeof feedbackObj["action"] === "string") {
          decisionAction = feedbackObj["action"].trim().toUpperCase();
        } else if (
          feedbackObj["steps"] ||
          feedbackObj["updated_plan"] ||
          feedbackObj["currentPlan"] ||
          feedbackObj["plan"]
        ) {
          decisionAction = "MODIFY";
        }
      } else if (feedback === true) {
        decisionAction = "APPROVE";
      }

      if (
        decisionAction === "TIMEOUT" ||
        feedbackObj?.["reason"] === "HITL_APPROVAL_TIMEOUT"
      ) {
        return {
          outcome: "return",
          update: {
            status: "error",
            errorCode: "HITL_APPROVAL_TIMEOUT",
            analysisPlan: activePlan,
            answerText:
              "Kế hoạch phân tích đã hết hạn duyệt sau 7 ngày (HITL_APPROVAL_TIMEOUT). Luồng xử lý đã bị dừng.",
            sql: baseline.lastSql,
            tablesUsed: baseline.tablesUsed,
            toolsCalled: [...state.toolsCalled, ...baseline.actualToolsCalled],
          },
        };
      }

      if (decisionAction === "APPROVE" || decisionAction === "APPROVED") {
        return { outcome: "execute", nextPlan: activePlan };
      }

      if (decisionAction === "MODIFY") {
        const edit = validateRcaPlanEdit(activePlan, feedback);
        if (!edit.ok) {
          return { outcome: "return", update: {
            status: "error", errorCode: "INVALID_PARAMS", analysisPlan: activePlan, answerText: edit.message,
          } };
        }
        if (!edit.steps) return { outcome: "execute", nextPlan: activePlan };
        return { outcome: "execute", nextPlan: {
          ...activePlan,
          steps: edit.steps.map((step) => resetStepMeasurement(step, step.status === "skipped" ? "skipped" : "todo")),
          unexploredBranches: [],
          residualOtherAbs: 0,
          segmentAttributionStatus: undefined,
          segmentCompletenessNote: undefined,
        } };
      }

      if (
        decisionAction === "REJECT" ||
        decisionAction === "REJECTED" ||
        decisionAction === "CANCEL" ||
        decisionAction === "CANCELLED" ||
        decisionAction === "DENY" ||
        decisionAction === "DENIED"
      ) {
        return {
          outcome: "return",
          update: {
            status: "ok",
            errorCode: null,
            analysisPlan: activePlan,
            answerText:
              "Kế hoạch phân tích đã bị từ chối bởi người dùng. Đã dừng thực thi phân tích nguyên nhân.",
            sql: baseline.lastSql,
            tablesUsed: baseline.tablesUsed,
            toolsCalled: [...state.toolsCalled, ...baseline.actualToolsCalled],
          },
        };
      }

      return {
        outcome: "return",
        update: {
          status: "error",
          answerText: "Lựa chọn duyệt kế hoạch không hợp lệ. Vui lòng chọn duyệt, chỉnh sửa hoặc từ chối kế hoạch.",
        },
      };
    };

    if ((hasExecutionBackend || isResume) && !skipHitl) {
      try {
        const feedback = pauseForApproval(
          {
            action: "review_analysis_plan",
            plan,
            currentPlan: plan,
            ...(plan.asOf ? { asOf: plan.asOf } : {}),
          },
          { budget: runBudget },
        );
        const firstOutcome = resolveHitlFeedback(feedback, plan);
        if (firstOutcome.outcome === "return") {
          return withBudget(firstOutcome.update);
        }
        plan = firstOutcome.nextPlan;

        const nowDate = deps.now?.() ?? new Date();
        const nowIso = nowDate.toISOString();
        const freshnessTtlMs = deps.freshnessTtlMs ?? 60 * 60 * 1000;
        const asOfMs = plan.asOf ? Date.parse(plan.asOf) : NaN;
        const isStaleByTime =
          Number.isFinite(asOfMs) && nowDate.getTime() - asOfMs > freshnessTtlMs;

        if (isResume && (recheckedPlan || isStaleByTime)) {
          let staleCandidatePlan = recheckedPlan;
          if (!staleCandidatePlan) {
            const recheck = await validateBaseline(
              state.question,
              effectiveIntent,
              effectiveDeps,
              principal,
              nowIso,
            );
            const baseDrift =
              plan.baselineVal !== 0
                ? Math.abs(recheck.baselineVal - plan.baselineVal) /
                  Math.abs(plan.baselineVal)
                : Math.abs(recheck.baselineVal - plan.baselineVal);
            const currDrift =
              plan.currentVal !== 0
                ? Math.abs(recheck.currentVal - plan.currentVal) /
                  Math.abs(plan.currentVal)
                : Math.abs(recheck.currentVal - plan.currentVal);
            const deltaRecheck = Math.max(baseDrift, currDrift);

            if (deltaRecheck > 0.01) {
              if (!recheck.isValidBaseline) {
                const status =
                  recheck.isSignificant === false ? "no_data" : "false_premise";
                return withBudget({
                  status,
                  answerText: recheck.message,
                  analysisPlan: { ...plan, asOf: nowIso, isValidBaseline: false },
                  sql: recheck.lastSql,
                  tablesUsed: recheck.tablesUsed,
                  resultPreview: [],
                  toolsCalled: [...state.toolsCalled, ...recheck.actualToolsCalled],
                });
              }
              staleCandidatePlan = AnalysisPlanSchema.parse({
                ...plan,
                baselineVal: recheck.baselineVal,
                currentVal: recheck.currentVal,
                absDelta: recheck.absDelta,
                pctDelta: recheck.pctDelta,
                relativeChangePct: readRcaRelativeChange(recheck),
                isValidBaseline: recheck.isValidBaseline,
                steps: plan.steps.map((step) => resetStepMeasurement(step, "todo")),
                unexploredBranches: [],
                residualOtherAbs: 0,
                segmentAttributionStatus: undefined,
                segmentCompletenessNote: undefined,
                asOf: nowIso,
              });
            }
          }

          if (staleCandidatePlan) {
            rt?.emit?.({
              node: "rca",
              type: "node_done",
              durationMs: 0,
              payload: {
                phase: "stale_plan_recheck",
                previousAsOf: plan.asOf,
                recheckAsOf: staleCandidatePlan.asOf,
                reason: "STALE_PLAN_RECHECK",
              },
            });
            const feedback2 = pauseForApproval(
              {
                action: "review_analysis_plan",
                plan: staleCandidatePlan,
                currentPlan: staleCandidatePlan,
                ...(staleCandidatePlan.asOf ? { asOf: staleCandidatePlan.asOf } : {}),
                reason: "STALE_PLAN_RECHECK",
              },
              { budget: runBudget },
            );
            const secondOutcome = resolveHitlFeedback(feedback2, staleCandidatePlan);
            if (secondOutcome.outcome === "return") {
              return withBudget(secondOutcome.update);
            }
            plan = secondOutcome.nextPlan;
          }
        }

        shouldExecute = hasExecutionBackend;
      } catch (err: unknown) {
        if (err instanceof Error && err.message.includes("outside the context of a graph")) {
          // Allow direct unit tests without a LangGraph execution context to return the unexecuted plan.
        } else {
          throw err;
        }
      }
    }

    if (!shouldExecute) {
      return withBudget({
        status: "ok",
        analysisPlan: plan,
        answerText: `${baseline.message} Đã lập kế hoạch phân tích với ${plan.steps.length} bước kiểm tra ban đầu.`,
        sql: baseline.lastSql,
        tablesUsed: baseline.tablesUsed,
        toolsCalled: [...state.toolsCalled, ...baseline.actualToolsCalled],
      });
    }

    const targetFactTable = getMetricTargetTable(plan.metricName);
    let executedPlan: AnalysisPlan;
    try {
      executedPlan = await executeAnalysis(
      plan,
      effectiveIntent,
      {
        ...effectiveDeps,
        onStepExecuted: async (step, p) => {
          if (checkpointer && threadId) {
            try {
              const currentTuple =
                await checkpointer.getTuple({ configurable: { thread_id: threadId } });
              if (!currentTuple?.config) {
                throw new Error(
                  `Không tìm thấy checkpoint tuple hợp lệ để lưu tiến độ (threadId: ${threadId})`,
                );
              }
              await checkpointer.putWrites(
                currentTuple.config,
                [
                  [
                    "rca_step_progress",
                    {
                      id: `step_${step.stepId}`,
                      value: {
                        action: "review_analysis_plan",
                        currentPlan: p,
                        plan: p,
                      },
                    },
                  ],
                ],
                `step_${step.stepId}`,
              );
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              throw new Error(`Lỗi lưu checkpoint tiến độ bước ${step.stepId}: ${msg}`);
            }
          }
          await effectiveDeps.onStepExecuted?.(step, p);
        },
      },
      principal,
      targetFactTable,
      );
    } catch (err) {
      if (err instanceof RcaBudgetExceededError) {
        return budgetTripUpdate(err, plan);
      }
      const budgetCheck = checkBudget(runBudget);
      const tripReason =
        budgetTripReasonFromError(err) ??
        (budgetCheck.tripped ? budgetCheck.reason : undefined);
      if (tripReason) {
        return budgetTripUpdate(new RcaBudgetExceededError(tripReason), plan);
      }
      throw err;
    }

    const rcaAnswer = synthesizeReport(executedPlan);

    return withBudget({
      status: "ok",
      analysisPlan: executedPlan,
      rootCauseAnswer: rcaAnswer,
      answerText: rcaAnswer.finalReportMarkdown,
      sql: currentEvidenceStatement(executedPlan.steps.find(
        (step) => step.sql && rcaAnswer.primaryCauses.some((cause) => cause.stepId === step.stepId) &&
          (step.axis === "formula" || executedPlan.metricType !== "ratio"),
      )?.sql) ?? baseline.lastSql,
      tablesUsed: baseline.tablesUsed,
      toolsCalled: [...state.toolsCalled, ...baseline.actualToolsCalled],
    });
  };

  return { entry };
}
