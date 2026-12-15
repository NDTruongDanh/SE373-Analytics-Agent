import { z } from "zod";
import type { SchemaCatalog } from "@shared/contracts";
import { parseTimeRangeClarification } from "./timeScope.js";

export const GovernedQueryFilterSchema = z.object({
  field: z.string().min(1),
  operator: z.string().default("="),
  value: z.unknown(),
});

export type GovernedQueryFilter = z.infer<typeof GovernedQueryFilterSchema>;

export const GovernedQueryOrderBySchema = z.object({
  field: z.string().min(1),
  direction: z.enum(["ASC", "DESC"]).default("ASC"),
});

export type GovernedQueryOrderBy = z.infer<typeof GovernedQueryOrderBySchema>;

export const GovernedQuerySchema = z.object({
  metrics: z.array(z.string()).min(1),
  dimensions: z.array(z.string()).default([]),
  filters: z.array(GovernedQueryFilterSchema).default([]),
  timeRange: z.string().nullable().optional(),
  grain: z.string().nullable().optional(),
  orderBy: z.array(GovernedQueryOrderBySchema).optional(),
  limit: z.number().int().positive().optional(),
});

export type GovernedQuery = z.infer<typeof GovernedQuerySchema>;

export interface GovernedIntentLike {
  metric: string | null;
  dimensions: string[];
  filters: Array<{ field: string; operator: string; value: unknown }>;
  timeRange: string | null;
  requestedMetrics?: string[];
}

interface MetricDefinition {
  metricName: string;
  chunkId: string;
  baseTable: string;
  expression: string;
  alias: string;
  requiredTables: string[];
  defaultFilter?: string;
  isSpecialCte?: boolean;
  cteDefinition?: (timeFilter?: string) => string;
}

const METRIC_DEFS: Record<string, MetricDefinition> = {
  orphan_channel_order_count: {
    metricName: "orphan_channel_order_count",
    chunkId: "table:channels",
    baseTable: "orders",
    expression: "COUNT(DISTINCT o.order_id)",
    alias: "orphan_channel_order_count",
    requiredTables: ["orders", "channels"],
  },
  order_item_count: {
    metricName: "order_item_count",
    chunkId: "table:order_items",
    baseTable: "order_items",
    expression: "COUNT(oi.order_item_id)",
    alias: "order_item_count",
    requiredTables: ["orders", "order_items"],
  },
  payment_total: {
    metricName: "payment_total",
    chunkId: "column:payments.value_vnd",
    baseTable: "payments",
    expression: "COALESCE(SUM(p.value_vnd), 0)",
    alias: "payments_total_vnd",
    requiredTables: ["payments", "orders"],
  },
  net_revenue: {
    metricName: "net_revenue",
    chunkId: "metric:net_revenue",
    baseTable: "order_items",
    expression:
      "COALESCE(SUM(CASE WHEN o.status = 'delivered' THEN oi.price_vnd WHEN o.status = 'returned' THEN -oi.price_vnd ELSE 0 END), 0)",
    alias: "net_revenue_vnd",
    requiredTables: ["order_items", "orders"],
    defaultFilter: "o.status IN ('delivered', 'returned')",
  },
  gross_merchandise_value: {
    metricName: "gross_merchandise_value",
    chunkId: "metric:gross_merchandise_value",
    baseTable: "order_items",
    expression: "COALESCE(SUM(oi.price_vnd + oi.freight_vnd), 0)",
    alias: "gmv_vnd",
    requiredTables: ["order_items", "orders"],
    defaultFilter: "o.status IN ('delivered', 'shipped', 'returned')",
  },
  order_count: {
    metricName: "order_count",
    chunkId: "metric:order_count",
    baseTable: "orders",
    expression: "COUNT(DISTINCT o.order_id)",
    alias: "order_count",
    requiredTables: ["orders"],
  },
  active_customers: {
    metricName: "active_customers",
    chunkId: "metric:active_customers",
    baseTable: "orders",
    expression: "COUNT(DISTINCT o.customer_id)",
    alias: "active_customers",
    requiredTables: ["orders"],
    defaultFilter: "o.status = 'delivered'",
  },
  aov: {
    metricName: "aov",
    chunkId: "metric:aov",
    baseTable: "order_items",
    expression:
      "(COALESCE(SUM(oi.price_vnd), 0)::numeric / NULLIF(COUNT(DISTINCT o.order_id), 0))",
    alias: "aov_vnd",
    requiredTables: ["order_items", "orders"],
    defaultFilter: "o.status = 'delivered'",
  },
  return_rate: {
    metricName: "return_rate",
    chunkId: "metric:return_rate",
    baseTable: "orders",
    expression:
      "(COUNT(*) FILTER (WHERE o.status = 'returned')::numeric / NULLIF(COUNT(*), 0))",
    alias: "return_rate",
    requiredTables: ["orders"],
  },
  cancellation_rate: {
    metricName: "cancellation_rate",
    chunkId: "metric:cancellation_rate",
    baseTable: "orders",
    expression:
      "(COUNT(*) FILTER (WHERE o.status = 'canceled')::numeric / NULLIF(COUNT(*), 0))",
    alias: "cancellation_rate",
    requiredTables: ["orders"],
  },
  on_time_delivery_rate: {
    metricName: "on_time_delivery_rate",
    chunkId: "metric:on_time_delivery_rate",
    baseTable: "orders",
    expression:
      "(COUNT(*) FILTER (WHERE o.status = 'delivered')::numeric / NULLIF(COUNT(*) FILTER (WHERE o.status IN ('delivered', 'shipped', 'returned')), 0))",
    alias: "on_time_delivery_rate",
    requiredTables: ["orders"],
  },
  revenue_per_seller: {
    metricName: "revenue_per_seller",
    chunkId: "metric:revenue_per_seller",
    baseTable: "order_items",
    expression:
      "(COALESCE(SUM(oi.price_vnd), 0)::numeric / NULLIF(COUNT(DISTINCT oi.seller_id), 0))",
    alias: "revenue_per_seller_vnd",
    requiredTables: ["order_items", "orders"],
    defaultFilter: "o.status = 'delivered'",
  },
  repeat_customer_rate: {
    metricName: "repeat_customer_rate",
    chunkId: "metric:repeat_customer_rate",
    baseTable: "orders",
    expression:
      "(COUNT(*) FILTER (WHERE co.delivered_orders >= 2)::numeric / NULLIF(COUNT(*), 0))",
    alias: "repeat_customer_rate",
    requiredTables: ["orders"],
    isSpecialCte: true,
    cteDefinition: (timeFilter) =>
      `customer_orders AS (SELECT o.customer_id, COUNT(*) AS delivered_orders FROM public.orders o WHERE o.status = 'delivered'${timeFilter ? ` AND ${timeFilter}` : ""} GROUP BY o.customer_id)`,
  },
  new_customers: {
    metricName: "new_customers",
    chunkId: "metric:new_customers",
    baseTable: "orders",
    expression: "COUNT(*)",
    alias: "new_customers",
    requiredTables: ["orders"],
    isSpecialCte: true,
    cteDefinition: () =>
      `first_orders AS (SELECT o.customer_id, MIN(o.purchase_date) AS first_purchase FROM public.orders o WHERE o.status = 'delivered' GROUP BY o.customer_id)`,
  },
  compensation_cost: {
    metricName: "compensation_cost",
    chunkId: "metric:compensation_cost",
    baseTable: "employees",
    expression: "COALESCE(SUM(e.salary), 0)",
    alias: "compensation_cost_vnd",
    requiredTables: ["employees"],
  },
};

const METRIC_ALIASES: Record<string, string> = {
  net_revenue: "net_revenue",
  "net revenue": "net_revenue",
  net_sales: "net_revenue",
  "doanh thu thuần": "net_revenue",
  "doanh số ròng": "net_revenue",
  "doanh thu thực": "net_revenue",
  "doanh thu": "net_revenue",
  revenue: "net_revenue",
  revenue_vnd: "net_revenue",
  gmv: "gross_merchandise_value",
  gross_merchandise_value: "gross_merchandise_value",
  "gross merchandise value": "gross_merchandise_value",
  "tổng giá trị hàng hoá": "gross_merchandise_value",
  "tổng giá trị giao dịch": "gross_merchandise_value",
  "doanh thu gộp": "gross_merchandise_value",
  order_count: "order_count",
  "order count": "order_count",
  "số đơn hàng": "order_count",
  "tổng số đơn hàng": "order_count",
  active_customers: "active_customers",
  "active customers": "active_customers",
  "khách hàng hoạt động": "active_customers",
  aov: "aov",
  "average order value": "aov",
  "giá trị đơn hàng trung bình": "aov",
  return_rate: "return_rate",
  "return rate": "return_rate",
  "tỉ lệ hoàn đơn": "return_rate",
  "tỷ lệ hoàn đơn": "return_rate",
  cancellation_rate: "cancellation_rate",
  "cancellation rate": "cancellation_rate",
  "tỉ lệ huỷ đơn": "cancellation_rate",
  "tỷ lệ hủy đơn": "cancellation_rate",
  repeat_customer_rate: "repeat_customer_rate",
  "repeat customer rate": "repeat_customer_rate",
  "tỉ lệ khách quay lại": "repeat_customer_rate",
  new_customers: "new_customers",
  "new customers": "new_customers",
  "khách hàng mới": "new_customers",
  on_time_delivery_rate: "on_time_delivery_rate",
  "on time delivery rate": "on_time_delivery_rate",
  "tỉ lệ giao hàng đúng hạn": "on_time_delivery_rate",
  revenue_per_seller: "revenue_per_seller",
  "revenue per seller": "revenue_per_seller",
  "doanh thu trung bình mỗi nhà bán": "revenue_per_seller",
  compensation_cost: "compensation_cost",
  "compensation cost": "compensation_cost",
  "chi phí nhân sự": "compensation_cost",
  payroll: "compensation_cost",
};

export function normalizeMetricName(raw: string): string | null {
  const clean = raw.replace(/^metric:/, "").trim().toLowerCase();
  if (METRIC_DEFS[clean]) return clean;
  if (METRIC_ALIASES[clean]) return METRIC_ALIASES[clean];
  return null;
}

const TABLE_ALIASES: Record<string, string> = {
  orders: "o",
  order_items: "oi",
  payments: "p",
  customers: "c",
  regions: "r",
  products: "prod",
  categories: "cat",
  sellers: "s",
  channels: "ch",
  promotions: "pr",
  reviews: "rev",
  employees: "e",
};

const CANONICAL_JOINS: Record<
  string,
  { fromTable: string; toTable: string; joinSql: string }
> = {
  "orders->order_items": {
    fromTable: "orders",
    toTable: "order_items",
    joinSql: "JOIN public.order_items oi USING (order_id)",
  },
  "orders->payments": {
    fromTable: "orders",
    toTable: "payments",
    joinSql: "JOIN public.payments p USING (order_id)",
  },
  "orders->reviews": {
    fromTable: "orders",
    toTable: "reviews",
    joinSql: "JOIN public.reviews rev USING (order_id)",
  },
  "orders->customers": {
    fromTable: "orders",
    toTable: "customers",
    joinSql: "JOIN public.customers c USING (customer_id)",
  },
  "orders->channels": {
    fromTable: "orders",
    toTable: "channels",
    joinSql: "JOIN public.channels ch USING (channel_id)",
  },
  "orders->promotions": {
    fromTable: "orders",
    toTable: "promotions",
    joinSql: "JOIN public.promotions pr USING (promotion_id)",
  },
  "customers->regions": {
    fromTable: "customers",
    toTable: "regions",
    joinSql: "JOIN public.regions r ON r.province = c.province",
  },
  "order_items->products": {
    fromTable: "order_items",
    toTable: "products",
    joinSql: "JOIN public.products prod USING (product_id)",
  },
  "products->categories": {
    fromTable: "products",
    toTable: "categories",
    joinSql: "JOIN public.categories cat USING (category_id)",
  },
  "order_items->sellers": {
    fromTable: "order_items",
    toTable: "sellers",
    joinSql: "JOIN public.sellers s USING (seller_id)",
  },
  "sellers->regions": {
    fromTable: "sellers",
    toTable: "regions",
    joinSql: "JOIN public.regions r ON r.province = s.province",
  },
};

const COLUMN_TO_TABLE: Record<string, string> = {
  order_id: "orders",
  customer_id: "customers",
  purchase_date: "orders",
  delivered_date: "orders",
  status: "orders",
  channel_id: "orders",
  channel_name: "channels",
  promotion_id: "orders",
  discount_pct: "promotions",
  order_item_id: "order_items",
  product_id: "products",
  seller_id: "sellers",
  price_vnd: "order_items",
  freight_vnd: "order_items",
  category_id: "categories",
  name_vi: "categories",
  region_group: "customers",
  province: "customers",
  score: "reviews",
  value_vnd: "payments",
  payment_type: "payments",
  installments: "payments",
  salary: "employees",
  dept: "employees",
};

function resolveColumnReference(raw: string): {
  table: string;
  column: string;
  qualified: string;
} {
  const parts = raw.split(".");
  if (parts.length === 2) {
    const table = (parts[0] as string).toLowerCase();
    const column = (parts[1] as string).toLowerCase();
    const alias = TABLE_ALIASES[table] ?? table;
    return { table, column, qualified: `${alias}.${column}` };
  }
  const column = raw.toLowerCase();
  const table = COLUMN_TO_TABLE[column] ?? "orders";
  const alias = TABLE_ALIASES[table] ?? table;
  return { table, column, qualified: `${alias}.${column}` };
}

function escapeLiteral(value: unknown): string {
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (value === null || value === undefined) return "NULL";
  const str = String(value).replace(/'/g, "''");
  return `'${str}'`;
}

function formatFilterPredicate(filter: GovernedQueryFilter): string {
  const ref = resolveColumnReference(filter.field);
  const op = filter.operator.toUpperCase().trim();
  if (op === "IN" || op === "NOT IN") {
    if (Array.isArray(filter.value)) {
      const items = filter.value.map(escapeLiteral).join(", ");
      return `${ref.qualified} ${op} (${items})`;
    }
    return `${ref.qualified} ${op} (${escapeLiteral(filter.value)})`;
  }
  return `${ref.qualified} ${op} ${escapeLiteral(filter.value)}`;
}

export function isGovernedQuery(
  query: GovernedQuery,
  catalog?: SchemaCatalog,
): boolean {
  if (!query.metrics || query.metrics.length === 0) return false;
  for (const m of query.metrics) {
    if (!normalizeMetricName(m)) return false;
  }
  if (catalog) {
    const catalogTables = new Map(
      catalog.tables.map((t) => [t.name.toLowerCase(), new Set(t.columns.map((c) => c.name.toLowerCase()))]),
    );
    for (const d of query.dimensions) {
      const ref = resolveColumnReference(d);
      const cols = catalogTables.get(ref.table);
      if (!cols || !cols.has(ref.column)) return false;
    }
    for (const f of query.filters) {
      const ref = resolveColumnReference(f.field);
      const cols = catalogTables.get(ref.table);
      if (!cols || !cols.has(ref.column)) return false;
    }
  }
  return true;
}

const ISO_DATE_RANGE_RE = /^(\d{4}-\d{2}-\d{2})\/(\d{4}-\d{2}-\d{2})$/;
const SQL_TIME_PREDICATE_RE =
  /(>=|<=|<>|!=|=|<|>|\bBETWEEN\b|\bINTERVAL\b|\bCURRENT_DATE\b|\bNOW\s*\()/i;
const YEAR_RE = /^(\d{4})$/;
const YEAR_MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DATE_RANGE_WORD_RE =
  /^(\d{4}-\d{2}-\d{2})\s*(?:to|den|–|—|-)\s*(\d{4}-\d{2}-\d{2})$/i;
const VI_MONTH_RE = /^(thang|t)\s*0?([1-9]|1[0-2])\s*(?:\/\s*|\s+nam\s+|\s+)?(\d{4})$/;
const VI_QUARTER_RE = /^(quy|q)\s*0?([1-4])\s*(?:\/\s*|\s+(?:nam\s+)?)?(\d{4})$/;
const VI_YEAR_RE = /^nam\s*(\d{4})$/;
const EN_QUARTER_RE = /^q\s*([1-4])\s+(\d{4})$/;
const EN_MONTH_RE = /^([a-z]+)\s+(\d{4})$/;

const EN_MONTH_NUMBERS: Record<string, number> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const DIMENSION_SYNONYMS: Record<string, string> = {
  region: "region_group",
  regions: "region_group",
  mien: "region_group",
  vung: "region_group",
  channel: "channel_name",
  channels: "channel_name",
  kenh: "channel_name",
  "kenh ban": "channel_name",
  "kenh ban hang": "channel_name",
  category: "categories.name_vi",
  categories: "categories.name_vi",
  "nganh hang": "categories.name_vi",
  "danh muc": "categories.name_vi",
  tinh: "province",
  "tinh thanh": "province",
};

function foldAsciiLower(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase();
}

const TIME_GRAIN_SYNONYMS: Record<string, string> = {
  day: "day",
  daily: "day",
  ngay: "day",
  "theo ngay": "day",
  week: "week",
  weekly: "week",
  tuan: "week",
  "theo tuan": "week",
  month: "month",
  monthly: "month",
  thang: "month",
  "theo thang": "month",
  quarter: "quarter",
  quarterly: "quarter",
  quy: "quarter",
  "theo quy": "quarter",
  year: "year",
  yearly: "year",
  nam: "year",
  "theo nam": "year",
};

function timeGrainOf(raw: string): string | undefined {
  const key = foldAsciiLower(raw.trim())
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return TIME_GRAIN_SYNONYMS[key];
}

function isRawPurchaseDate(ref: string): boolean {
  return /^(?:orders\.|o\.)?purchase_date$/i.test(ref.trim());
}

function normalizeFieldReference(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes(".")) return trimmed;
  const key = foldAsciiLower(trimmed)
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return DIMENSION_SYNONYMS[key] ?? trimmed;
}

function purchaseDatePredicate(start: string, endExclusive: string): string {
  return `o.purchase_date >= DATE '${start}' AND o.purchase_date < DATE '${endExclusive}'`;
}

function formatYmd(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function monthRangePredicate(year: number, month: number): string {
  const end = month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
  return purchaseDatePredicate(formatYmd(year, month, 1), formatYmd(end.year, end.month, 1));
}

function quarterRangePredicate(year: number, quarter: number): string {
  const startMonth = (quarter - 1) * 3 + 1;
  const rawEnd = startMonth + 3;
  const end =
    rawEnd > 12 ? { year: year + 1, month: rawEnd - 12 } : { year, month: rawEnd };
  return purchaseDatePredicate(
    formatYmd(year, startMonth, 1),
    formatYmd(end.year, end.month, 1),
  );
}

function parseCalendarDate(text: string): { year: number; month: number; day: number } | null {
  const parts = text.split("-").map(Number);
  const year = parts[0] as number;
  const month = parts[1] as number;
  const day = parts[2] as number;
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return null;
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function addOneDay(year: number, month: number, day: number): string {
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  return formatYmd(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
}

function isKnownFieldReference(raw: string): boolean {
  const trimmed = normalizeFieldReference(raw).trim();
  if (!trimmed) return false;
  const parts = trimmed.split(".");
  if (parts.length === 2) {
    const table = (parts[0] as string).toLowerCase();
    const col = (parts[1] as string).toLowerCase();
    return Boolean(TABLE_ALIASES[table]) && /^[a-z_][a-z0-9_]*$/.test(col);
  }
  if (parts.length === 1) {
    return Boolean(COLUMN_TO_TABLE[trimmed.toLowerCase()]);
  }
  return false;
}

function questionMatchesExplicitMonth(question: string, year: number, month: number): boolean {
  if (year < 1900 || year >= 9999) return false;
  const normalizedQuestion = foldAsciiLower(question).replace(/[^a-z0-9]+/g, " ").trim();
  if (
    /\b(?:top|cao nhat|thap nhat|xep hang|so sanh|so voi|tang truong|thang truoc|month over month|compare|versus|previous month|luy ke|year to date)\b/.test(
      normalizedQuestion,
    ) ||
    /\b(?:tu|from|since|den|toi|until|through)\b/.test(normalizedQuestion)
  ) {
    return false;
  }
  const mentioned: Array<{ year: number; month: number }> = [];
  for (const m of normalizedQuestion.matchAll(/\b(?:thang|month)\s+(0?[1-9]|1[0-2])\s+(?:nam\s+)?(\d{4})\b/g)) {
    mentioned.push({ month: Number(m[1]), year: Number(m[2]) });
  }
  for (const m of normalizedQuestion.matchAll(/\b([a-z]+)\s+(\d{4})\b/g)) {
    const enMonth = EN_MONTH_NUMBERS[m[1] as string];
    if (enMonth !== undefined) {
      mentioned.push({ month: enMonth, year: Number(m[2]) });
    }
  }
  return mentioned.length === 1 && mentioned[0]!.month === month && mentioned[0]!.year === year;
}

function normalizeIntentTimeRange(
  raw: string | null,
  question?: string,
): { ok: true; value?: string } | { ok: false } {
  const trimmed = raw?.trim();
  if (!trimmed) return { ok: true };
  const isoMatch = ISO_DATE_RANGE_RE.exec(trimmed);
  if (isoMatch) {
    return {
      ok: true,
      value: `o.purchase_date >= DATE '${isoMatch[1]}' AND o.purchase_date < DATE '${isoMatch[2]}'`,
    };
  }
  const openGteMatch = /^>=\s*(\d{4}-\d{2}-\d{2})$/.exec(trimmed);
  if (openGteMatch) {
    return {
      ok: true,
      value: `o.purchase_date >= DATE '${openGteMatch[1]}'`,
    };
  }
  const openLtMatch = /^<\s*(\d{4}-\d{2}-\d{2})$/.exec(trimmed);
  if (openLtMatch) {
    return {
      ok: true,
      value: `o.purchase_date < DATE '${openLtMatch[1]}'`,
    };
  }
  if (SQL_TIME_PREDICATE_RE.test(trimmed)) {
    return { ok: true, value: trimmed };
  }
  const folded = foldAsciiLower(trimmed);
  const yearOnly = YEAR_RE.exec(folded) ?? VI_YEAR_RE.exec(folded);
  if (yearOnly) {
    const year = Number(yearOnly[1] as string);
    return {
      ok: true,
      value: purchaseDatePredicate(formatYmd(year, 1, 1), formatYmd(year + 1, 1, 1)),
    };
  }
  const yearMonth = YEAR_MONTH_RE.exec(folded);
  if (yearMonth) {
    return {
      ok: true,
      value: monthRangePredicate(Number(yearMonth[1] as string), Number(yearMonth[2] as string)),
    };
  }
  const wordRange = DATE_RANGE_WORD_RE.exec(folded);
  if (wordRange) {
    const start = parseCalendarDate(wordRange[1] as string);
    const end = parseCalendarDate(wordRange[2] as string);
    if (!start || !end) return { ok: false };
    if (formatYmd(end.year, end.month, end.day) < formatYmd(start.year, start.month, start.day)) {
      return { ok: false };
    }
    return {
      ok: true,
      value: purchaseDatePredicate(
        formatYmd(start.year, start.month, start.day),
        addOneDay(end.year, end.month, end.day),
      ),
    };
  }
  const viMonth = VI_MONTH_RE.exec(folded);
  if (viMonth) {
    const month = Number(viMonth[2] as string);
    const year = Number(viMonth[3] as string);
    if (question !== undefined && !questionMatchesExplicitMonth(question, year, month)) {
      return { ok: false };
    }
    return { ok: true, value: monthRangePredicate(year, month) };
  }
  const viQuarter = VI_QUARTER_RE.exec(folded);
  if (viQuarter) {
    return {
      ok: true,
      value: quarterRangePredicate(
        Number(viQuarter[3] as string),
        Number(viQuarter[2] as string),
      ),
    };
  }
  const enQuarter = EN_QUARTER_RE.exec(folded);
  if (enQuarter) {
    return {
      ok: true,
      value: quarterRangePredicate(
        Number(enQuarter[2] as string),
        Number(enQuarter[1] as string),
      ),
    };
  }
  const enMonth = EN_MONTH_RE.exec(folded);
  if (enMonth) {
    const month = EN_MONTH_NUMBERS[enMonth[1] as string];
    if (month !== undefined) {
      const year = Number(enMonth[2] as string);
      if (question !== undefined && !questionMatchesExplicitMonth(question, year, month)) {
        return { ok: false };
      }
      return { ok: true, value: monthRangePredicate(year, month) };
    }
  }
  const parsedFallback = parseTimeRangeClarification(trimmed);
  if (parsedFallback.kind === "all_time") {
    return { ok: true };
  }
  if (parsedFallback.kind === "range") {
    const slash = ISO_DATE_RANGE_RE.exec(parsedFallback.value);
    if (slash) {
      return {
        ok: true,
        value: purchaseDatePredicate(slash[1]!, slash[2]!),
      };
    }
  }
  if (parsedFallback.kind === "open_ended") {
    if (parsedFallback.value.startsWith(">=")) {
      return {
        ok: true,
        value: `o.purchase_date >= DATE '${parsedFallback.value.slice(2)}'`,
      };
    }
    if (parsedFallback.value.startsWith("<")) {
      return {
        ok: true,
        value: `o.purchase_date < DATE '${parsedFallback.value.slice(1)}'`,
      };
    }
  }
  return { ok: false };
}

export function buildGovernedQueryFromIntent(
  intent: GovernedIntentLike,
  candidateTables?: readonly string[],
  question?: string,
): GovernedQuery | undefined {
  const rawMetrics = [
    ...(intent.metric ? [intent.metric] : []),
    ...(intent.requestedMetrics ?? []),
  ]
    .map((m) => m.trim())
    .filter((m) => m.length > 0);
  if (rawMetrics.length === 0) return undefined;

  const metrics: string[] = [];
  const seenMetrics = new Set<string>();
  for (const raw of rawMetrics) {
    const norm = normalizeMetricName(raw);
    if (!norm) return undefined;
    if (!seenMetrics.has(norm)) {
      seenMetrics.add(norm);
      metrics.push(norm);
    }
  }

  const timeRangeResult = normalizeIntentTimeRange(intent.timeRange, question);
  if (!timeRangeResult.ok) return undefined;

  const grains = new Set<string>();
  const dimensions: string[] = [];
  for (const raw of intent.dimensions) {
    const grain = timeGrainOf(raw);
    if (grain) {
      grains.add(grain);
      continue;
    }
    const ref = normalizeFieldReference(raw);
    // Grouping an aggregate by the raw timestamp yields one row per order time, never a time breakdown.
    if (isRawPurchaseDate(ref)) return undefined;
    dimensions.push(ref);
  }
  if (grains.size > 1) return undefined;
  const grain = grains.size === 1 ? [...grains][0] : undefined;
  const filters = intent.filters.map((filter) => ({
    field: normalizeFieldReference(filter.field),
    operator: filter.operator,
    value: filter.value,
  }));

  for (const dim of dimensions) {
    if (!isKnownFieldReference(dim)) return undefined;
  }
  for (const filter of filters) {
    if (!isKnownFieldReference(filter.field)) return undefined;
  }

  const candidate: GovernedQuery = {
    metrics,
    dimensions,
    filters: filters.map((f) => ({
      field: f.field,
      operator: f.operator,
      value: f.value,
    })),
    ...(timeRangeResult.value ? { timeRange: timeRangeResult.value } : {}),
    ...(grain ? { grain } : {}),
  };

  let compiled: CompiledGovernedResult;
  try {
    compiled = new GovernedQueryCompiler().compile(candidate);
  } catch {
    return undefined;
  }

  if (candidateTables && candidateTables.length > 0) {
    const used = new Set(compiled.tablesUsed.map((t) => t.toLowerCase()));
    for (const table of candidateTables) {
      if (!used.has(table.toLowerCase())) {
        return undefined;
      }
    }
  }

  return candidate;
}

export interface CompiledGovernedResult {
  sql: string;
  tablesUsed: string[];
  governed: true;
}

export class GovernedQueryCompiler {
  compile(
    query: GovernedQuery,
  ): CompiledGovernedResult {
    const metricDefs: MetricDefinition[] = [];
    for (const m of query.metrics) {
      const norm = normalizeMetricName(m);
      if (!norm || !METRIC_DEFS[norm]) {
        throw new Error(`Metric ${m} is not governed`);
      }
      metricDefs.push(METRIC_DEFS[norm]!);
    }

    const citations = new Set<string>();
    const requiredTables = new Set<string>();

    for (const def of metricDefs) {
      citations.add(def.chunkId);
      for (const t of def.requiredTables) requiredTables.add(t);
    }

    const selectDimensions: Array<{ sql: string; alias?: string }> = [];
    const groupByExpressions: string[] = [];

    let grainExpression: string | undefined;
    if (query.grain && (requiredTables.has("orders") || !query.dimensions.some((d) => d.includes("purchase_date")))) {
      const grainNorm = query.grain.toLowerCase().replace(/['"]/g, "");
      const dateTrunc = `date_trunc('${grainNorm}', o.purchase_date)`;
      grainExpression = dateTrunc;
      selectDimensions.push({ sql: dateTrunc, alias: grainNorm });
      groupByExpressions.push(dateTrunc);
      requiredTables.add("orders");
    }

    for (const dim of query.dimensions) {
      const ref = resolveColumnReference(dim);
      requiredTables.add(ref.table);
      selectDimensions.push({ sql: ref.qualified, alias: ref.column });
      groupByExpressions.push(ref.qualified);
    }

    const wherePredicates: string[] = [];
    if (metricDefs.some((def) => def.metricName === "orphan_channel_order_count")) {
      wherePredicates.push("ch.channel_id IS NULL");
    }

    if (query.timeRange?.trim()) {
      let tr = query.timeRange.trim();
      if (!tr.includes(".") && !tr.includes("o.")) {
        tr = tr.replace(/\bpurchase_date\b/g, "o.purchase_date");
      }
      wherePredicates.push(tr);
      requiredTables.add("orders");
    }

    for (const filter of query.filters) {
      const ref = resolveColumnReference(filter.field);
      requiredTables.add(ref.table);
      wherePredicates.push(formatFilterPredicate(filter));
    }

    if (metricDefs.length > 1 && metricDefs.some((d) => d.isSpecialCte)) {
      throw new Error("Special-CTE metrics cannot be combined in a single governed query");
    }
    if (
      requiredTables.has("order_items") &&
      metricDefs.some(
        (d) =>
          d.baseTable === "orders" &&
          /\bCOUNT\s*\(\s*\*\s*\)/i.test(d.expression),
      )
    ) {
      throw new Error("Combining order-level COUNT(*) metrics with order_items requires CTE pre-aggregation");
    }

    if (!query.filters.some((f) => f.field.includes("status"))) {
      if (metricDefs.length === 1) {
        const onlyFilter = metricDefs[0]!.defaultFilter;
        if (onlyFilter) wherePredicates.push(onlyFilter);
      } else {
        const nonSelfGuarded = metricDefs.filter(
          (d) => d.metricName !== "net_revenue",
        );
        const scopes = new Set(nonSelfGuarded.map((d) => d.defaultFilter ?? null));
        if (scopes.size > 1) {
          throw new Error("Metrics have conflicting default status filters");
        }
        if (scopes.size === 1) {
          const [onlyScope] = [...scopes];
          if (onlyScope) {
            if (
              metricDefs.some((d) => d.metricName === "net_revenue") &&
              !onlyScope.includes("'returned'")
            ) {
              throw new Error("Metrics have conflicting default status filters");
            }
            wherePredicates.push(onlyScope);
          }
        }
      }
    }

    const childTables = ["order_items", "payments", "reviews"].filter((t) =>
      requiredTables.has(t),
    );
    const needsAntiFanoutCte = childTables.length >= 2;

    if (needsAntiFanoutCte) {
      citations.add("join_rule:orders_items_payments");
      requiredTables.add("orders");
      const perOrderReconciliation = metricDefs.length === 2 &&
        metricDefs.some((def) => def.metricName === "net_revenue") &&
        metricDefs.some((def) => def.metricName === "payment_total") &&
        selectDimensions.length === 1 && selectDimensions[0]?.sql === "o.order_id";
      const ctes: string[] = [];
      const outerSelectCols: string[] = [];
      const outerJoins: string[] = [];

      for (const dim of selectDimensions) {
        outerSelectCols.push(dim.alias ? `${dim.sql} AS ${dim.alias}` : dim.sql);
      }

      if (requiredTables.has("order_items")) {
        ctes.push(
          `items_agg AS (\n  SELECT oi.order_id, COALESCE(SUM(CASE WHEN o.status = 'delivered' THEN oi.price_vnd WHEN o.status = 'returned' THEN -oi.price_vnd ELSE 0 END), 0) AS net_revenue_vnd,\n         COALESCE(SUM(oi.price_vnd + oi.freight_vnd), 0) AS gmv_vnd\n  FROM public.order_items oi\n  JOIN public.orders o USING (order_id)\n  GROUP BY oi.order_id\n)`,
        );
        outerJoins.push("LEFT JOIN items_agg i USING (order_id)");
        outerSelectCols.push(perOrderReconciliation
          ? "COALESCE(i.net_revenue_vnd, 0) AS net_revenue_vnd"
          : "COALESCE(SUM(i.net_revenue_vnd), 0) AS net_revenue_vnd");
      }

      if (requiredTables.has("payments")) {
        ctes.push(
          `payments_agg AS (\n  SELECT order_id, COALESCE(SUM(value_vnd), 0) AS payments_total_vnd\n  FROM public.payments\n  GROUP BY order_id\n)`,
        );
        outerJoins.push("LEFT JOIN payments_agg p USING (order_id)");
        outerSelectCols.push(perOrderReconciliation
          ? "COALESCE(p.payments_total_vnd, 0) AS payments_total_vnd"
          : "COALESCE(SUM(p.payments_total_vnd), 0) AS payments_total_vnd");
      }

      const whereClause =
        wherePredicates.length > 0 ? `WHERE ${wherePredicates.join(" AND ")}` : "";
      const groupClause =
        groupByExpressions.length > 0 && !perOrderReconciliation
          ? `GROUP BY ${groupByExpressions.join(", ")}`
          : "";

      for (const t of requiredTables) citations.add(`table:${t}`);

      const sql = [
        `-- @citations: ${[...citations].sort().join(", ")}`,
        `WITH ${ctes.join(",\n")}`,
        `SELECT`,
        `  ${outerSelectCols.join(",\n  ")}`,
        `FROM public.orders o`,
        outerJoins.map((j) => `  ${j}`).join("\n"),
        whereClause,
        groupClause,
      ]
        .filter(Boolean)
        .join("\n");

      return {
        sql,
        tablesUsed: [...requiredTables].sort(),
        governed: true,
      };
    }

    if (metricDefs.some((d) => d.isSpecialCte)) {
      const specialDef = metricDefs.find((d) => d.isSpecialCte)!;
      const cte = specialDef.cteDefinition
        ? specialDef.cteDefinition(query.timeRange ?? undefined)
        : "";
      const isNewCust = specialDef.metricName === "new_customers";
      const fromClause = isNewCust
        ? "FROM first_orders fo"
        : "FROM customer_orders co";
      const whereClause = isNewCust && query.timeRange
        ? `WHERE ${query.timeRange.replace(/\bo\.purchase_date\b|\bpurchase_date\b/g, "fo.first_purchase")}`
        : "";

      for (const t of requiredTables) citations.add(`table:${t}`);

      const sql = [
        `-- @citations: ${[...citations].sort().join(", ")}`,
        `WITH ${cte}`,
        `SELECT ${specialDef.expression} AS ${specialDef.alias}`,
        fromClause,
        whereClause,
      ]
        .filter(Boolean)
        .join("\n");

      return {
        sql,
        tablesUsed: [...requiredTables].sort(),
        governed: true,
      };
    }

    const selectItems: string[] = [];
    for (const dim of selectDimensions) {
      selectItems.push(dim.alias ? `${dim.sql} AS ${dim.alias}` : dim.sql);
    }
    for (const def of metricDefs) {
      selectItems.push(`${def.expression} AS ${def.alias}`);
    }

    let rootTable = "orders";
    if (requiredTables.has("employees")) {
      rootTable = "employees";
    } else if (requiredTables.has("orders")) {
      rootTable = "orders";
    } else if (requiredTables.has("order_items")) {
      rootTable = "order_items";
    } else {
      rootTable = [...requiredTables][0] ?? "orders";
    }

    const rootAlias = TABLE_ALIASES[rootTable] ?? rootTable;
    const joins: string[] = [];
    const joinedTables = new Set<string>([rootTable]);

    const joinOrder = [
      "orders->order_items",
      "orders->payments",
      "orders->reviews",
      "orders->customers",
      "orders->channels",
      "orders->promotions",
      "customers->regions",
      "order_items->products",
      "products->categories",
      "order_items->sellers",
      "sellers->regions",
    ];

    const orderItemsScopedDimensionOrFilter = [
      ...query.dimensions,
      ...query.filters.map((f) => f.field),
    ].some((raw) => {
      const tbl = resolveColumnReference(raw).table;
      return (
        tbl === "order_items" ||
        tbl === "products" ||
        tbl === "categories" ||
        tbl === "sellers"
      );
    });
    const needsLeftJoinOrderItems =
      !orderItemsScopedDimensionOrFilter &&
      metricDefs.some((d) => d.requiredTables.includes("order_items")) &&
      metricDefs.some((d) => !d.requiredTables.includes("order_items"));

    let progressed = true;
    while (progressed) {
      progressed = false;
      for (const edgeKey of joinOrder) {
        const edge = CANONICAL_JOINS[edgeKey];
        if (!edge) continue;
        if (
          joinedTables.has(edge.fromTable) &&
          !joinedTables.has(edge.toTable) &&
          requiredTables.has(edge.toTable)
        ) {
          const joinSql =
            edgeKey === "orders->channels" &&
            metricDefs.some((def) => def.metricName === "orphan_channel_order_count")
              ? "LEFT JOIN public.channels ch USING (channel_id)"
              : edgeKey === "orders->order_items" && needsLeftJoinOrderItems
                ? "LEFT JOIN public.order_items oi USING (order_id)"
                : edge.joinSql;
          joins.push(joinSql);
          joinedTables.add(edge.toTable);
          progressed = true;
        } else if (
          joinedTables.has(edge.toTable) &&
          !joinedTables.has(edge.fromTable) &&
          requiredTables.has(edge.fromTable)
        ) {
          joins.push(edge.joinSql);
          joinedTables.add(edge.fromTable);
          progressed = true;
        }
      }
    }

    for (const t of requiredTables) citations.add(`table:${t}`);

    const whereClause =
      wherePredicates.length > 0 ? `WHERE ${wherePredicates.join(" AND ")}` : "";
    const groupClause =
      groupByExpressions.length > 0
        ? `GROUP BY ${groupByExpressions.join(", ")}`
        : "";

    let orderClause = "";
    if (query.orderBy && query.orderBy.length > 0) {
      const orderItems = query.orderBy.map(
        (o) => `${resolveColumnReference(o.field).qualified} ${o.direction ?? "ASC"}`,
      );
      orderClause = `ORDER BY ${orderItems.join(", ")}`;
    } else if (grainExpression) {
      orderClause = `ORDER BY ${grainExpression} ASC`;
    } else if (metricDefs.length > 0 && groupByExpressions.length > 0) {
      orderClause = `ORDER BY ${metricDefs[0]!.alias} DESC`;
    }

    const limitClause = query.limit ? `LIMIT ${query.limit}` : "";

    const sqlParts = [
      `-- @citations: ${[...citations].sort().join(", ")}`,
      `SELECT`,
      `  ${selectItems.join(",\n  ")}`,
      `FROM public.${rootTable} ${rootAlias}`,
      ...joins.map((j) => `  ${j}`),
      whereClause,
      groupClause,
      orderClause,
      limitClause,
    ];

    const sql = sqlParts.filter(Boolean).join("\n");

    return {
      sql,
      tablesUsed: [...requiredTables].sort(),
      governed: true,
    };
  }
}
