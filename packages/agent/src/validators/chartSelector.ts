import type { ChartType } from "@shared/contracts";

export interface ChartSelection {
  chartType: ChartType;
  reason: string;
}

export interface SelectorBuffer {
  columns: string[];
  rows: Record<string, unknown>[];
}

export const MAX_BAR_GROUPS = 12;
export const MAX_PIE_SLICES = 6;
export const MIN_PIE_SLICES = 2;

const TIME_COLUMN_RE =
  /(time|date|month|year|day|week|quarter|hour|ngay|ngày|thang|tháng|nam|năm|tuan|tuần|quy|quý)/i;
const SHARE_COLUMN_RE =
  /(share|pct|percent|ratio|t[iỷ]\s*l[ệe]|t[ỷỉ]\s*tr[ọo]ng|^%$|percentile)/i;

const YEAR_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])(-\d{2})?$/;
const QUARTER_RE = /^(Q[1-4]|quy|quý\s*[1-4])\s*\d{4}$|^\d{4}\s*[-/]?\s*(Q[1-4]|quy|quý\s*[1-4])$/i;
const MONTH_NAME_RE =
  /^(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{4}$/i;
const ISO_DATE_TIME_RE =
  /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?\s*(Z|[+-]\d{2}:?\d{2}|[+-]\d{2})?)?$/;

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  const dim = [
    31,
    isLeapYear(year) ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ][month - 1] as number;
  return day >= 1 && day <= dim;
}

function cellText(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

export function isNumericCell(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "string") return false;
  const compact = value.trim().replace(/,/g, "");
  return compact !== "" && Number.isFinite(Number(compact));
}

export function toNumberCell(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const compact = value.trim().replace(/,/g, "");
  if (compact === "") return null;
  const n = Number(compact);
  return Number.isFinite(n) ? n : null;
}

export function isTimeValue(value: unknown): boolean {
  if (value instanceof Date) return !Number.isNaN(value.getTime());
  const text = cellText(value)?.trim() ?? "";
  if (text === "") return false;
  if (
    YEAR_MONTH_RE.test(text) ||
    QUARTER_RE.test(text) ||
    MONTH_NAME_RE.test(text)
  ) {
    return true;
  }
  const m = ISO_DATE_TIME_RE.exec(text);
  if (m === null) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!isValidCalendarDate(year, month, day)) return false;
  if (m[4] === undefined) return true;
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  if (hour > 23 || minute > 59) return false;
  if (m[6] !== undefined) {
    const second = Number(m[6]);
    if (second > 59) return false;
  }
  const tz = m[8];
  if (tz !== undefined && tz !== "Z") {
    const digits = tz.slice(1).replace(":", "");
    const tzHour = Number(digits.slice(0, 2));
    const tzMinute = Number(digits.slice(2, 4) || "0");
    if (tzHour > 23 || tzMinute > 59) return false;
  }
  return true;
}

export interface ColumnRoles {
  timeColumns: string[];
  numericColumns: string[];
  categoricalColumns: string[];
  distinctCounts: Map<string, number>;
}

export function analyzeColumns(buffer: SelectorBuffer): ColumnRoles {
  const timeColumns: string[] = [];
  const numericColumns: string[] = [];
  const categoricalColumns: string[] = [];
  const distinctCounts = new Map<string, number>();
  const { columns, rows } = buffer;
  if (rows.length === 0) {
    return { timeColumns, numericColumns, categoricalColumns, distinctCounts };
  }
  for (const column of columns) {
    let numeric = 0;
    let time = 0;
    let filled = 0;
    const seen = new Set<string>();
    for (const row of rows) {
      const value = row[column];
      if (value === null || value === undefined || value === "") continue;
      filled += 1;
      if (isNumericCell(value)) numeric += 1;
      if (isTimeValue(value)) time += 1;
      const text = cellText(value);
      if (text !== null) seen.add(text);
    }
    distinctCounts.set(column, seen.size);
    if (filled > 0 && time / filled >= 0.8) {
      timeColumns.push(column);
    } else if (filled > 0 && numeric / filled >= 0.8) {
      numericColumns.push(column);
    } else {
      categoricalColumns.push(column);
    }
    // A time-named column with time-parseable values wins even on a split.
    if (
      TIME_COLUMN_RE.test(column) &&
      filled > 0 &&
      time / filled >= 0.5 &&
      !timeColumns.includes(column)
    ) {
      const catIndex = categoricalColumns.indexOf(column);
      if (catIndex >= 0) categoricalColumns.splice(catIndex, 1);
      timeColumns.push(column);
    }
  }
  return { timeColumns, numericColumns, categoricalColumns, distinctCounts };
}

function distinctOf(roles: ColumnRoles, column: string): number {
  return roles.distinctCounts.get(column) ?? 0;
}

function shareSemantics(columns: string[], rows: Record<string, unknown>[]): boolean {
  if (columns.some((column) => SHARE_COLUMN_RE.test(column))) return true;
  for (const column of columns) {
    let sum = 0;
    let count = 0;
    for (const row of rows) {
      const n = toNumberCell(row[column]);
      if (n === null || n < 0) {
        count = -1;
        break;
      }
      sum += n;
      count += 1;
    }
    if (count >= 2 && sum >= 99 && sum <= 101) return true;
  }
  return false;
}

export function selectChartType(
  buffer: SelectorBuffer,
  status: string,
): ChartSelection {
  const { columns, rows } = buffer;
  if (status !== "ok" || rows.length === 0) {
    return {
      chartType: "none",
      reason:
        status !== "ok"
          ? `Status is ${status}, so no chart is drawn.`
          : "No rows were returned, so no chart is drawn.",
    };
  }
  if (rows.length === 1 && columns.length <= 1) {
    return {
      chartType: "none",
      reason: "A single scalar value needs no chart.",
    };
  }

  const roles = analyzeColumns(buffer);

  if (roles.timeColumns.length > 0 && roles.numericColumns.length > 0 && rows.length >= 2) {
    return {
      chartType: "line",
      reason: `Column ${roles.timeColumns[0]} is a time axis with ${rows.length} points, so a line chart shows the trend.`,
    };
  }

  // Builders cannot pivot >= 2 categorical splits, so fall back to table.
  const cat = roles.categoricalColumns[0];
  if (cat !== undefined && roles.numericColumns.length > 0) {
    if (roles.categoricalColumns.length >= 2) {
      return {
        chartType: "table",
        reason: `Multiple categorical splits (${roles.categoricalColumns.join(", ")}) have no single chart axis, so a table shows the detail.`,
      };
    }
    const groups = distinctOf(roles, cat);
    const shareLike = shareSemantics(roles.numericColumns.slice(0, 1), rows);
    const values = rows.map((row) => toNumberCell(row[roles.numericColumns[0]]));
    if (shareLike && values.some((value) => value !== null && (value as number) < 0)) {
      return {
        chartType: "table",
        reason: `Share values for ${cat} go negative, so a table shows the raw figures instead of a misleading chart.`,
      };
    }
    if (
      roles.numericColumns.length === 1 &&
      groups >= MIN_PIE_SLICES &&
      groups <= MAX_PIE_SLICES &&
      shareLike
    ) {
      return {
        chartType: "pie",
        reason: `${groups} ${cat} groups share a non-negative total, so a pie chart shows the breakdown.`,
      };
    }
    if (groups >= 2 && groups <= MAX_BAR_GROUPS) {
      return {
        chartType: "bar",
        reason: `${groups} ${cat} groups are compared on ${roles.numericColumns.length} metric(s), so a bar chart fits.`,
      };
    }
    return {
      chartType: "table",
      reason:
        groups > MAX_BAR_GROUPS
          ? `${groups} ${cat} groups exceed the ${MAX_BAR_GROUPS}-group bar limit, so a table lists the detail.`
          : `A single ${cat} group has no comparison to draw, so a table shows the figures.`,
    };
  }

  if (
    roles.numericColumns.length >= 2 &&
    roles.categoricalColumns.length === 0 &&
    rows.length >= 3
  ) {
    return {
      chartType: "scatter",
      reason: `Columns ${roles.numericColumns[0]} and ${roles.numericColumns[1]} are both numeric, so a scatter chart shows their relationship.`,
    };
  }

  return {
    chartType: "table",
    reason: "The result mixes types or has no single chartable axis, so a table shows the detail.",
  };
}
