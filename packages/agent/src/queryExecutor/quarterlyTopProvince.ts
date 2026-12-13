import { GovernedQueryCompiler } from "./semanticCompiler.js";

export interface QuarterlyTopProvinceQuery {
  sql: string;
  tables: string[];
}

export function compileQuarterlyTopProvince(question: string): QuarterlyTopProvinceQuery | undefined {
  const normalized = question.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const match = /^top ([1-9]\d?) (?:tinh|tinh thanh) (?:co )?(?:doanh thu thuan|doanh so rong) cao nhat quy ([1-4]) (?:nam )?(\d{4})$/.exec(normalized);
  if (!match) return undefined;
  const limit = Number(match[1]);
  const quarter = Number(match[2]);
  const year = Number(match[3]);
  if (limit > 10 || year < 1900 || year > 9998) return undefined;
  const month = (quarter - 1) * 3;
  const start = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
  const end = new Date(Date.UTC(year, month + 3, 1)).toISOString().slice(0, 10);
  const compiled = new GovernedQueryCompiler().compile({
    metrics: ["net_revenue"], dimensions: ["customers.province"], filters: [], limit,
    timeRange: `o.purchase_date >= DATE '${start}' AND o.purchase_date < DATE '${end}'`,
  });
  return {
    sql: compiled.sql.replace("ORDER BY net_revenue_vnd DESC", "ORDER BY net_revenue_vnd DESC, c.province ASC"),
    tables: compiled.tablesUsed,
  };
}

export function isCompiledQuarterlyTopProvince(question: string, sql: string | null): boolean {
  const compiled = compileQuarterlyTopProvince(question);
  if (!compiled || !sql) return false;
  const normalize = (value: string) => value.replace(/^(?:\s*--[^\n]*\n)*/, "")
    .replace(/\s+/g, " ").trim().toLowerCase();
  return normalize(compiled.sql) === normalize(sql);
}

export function hasOnlyMatchingTopQuarterFilters(
  question: string,
  filters: ReadonlyArray<{ field: string; operator: string; value: unknown }>,
): boolean {
  if (filters.length === 0) return true;
  if (!compileQuarterlyTopProvince(question)) return false;
  const fold = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const period = /\bquy ([1-4]) (?:nam )?(\d{4})$/.exec(fold(question));
  if (!period) return false;
  return filters.every((filter) => {
    if (!/^(?:orders\.)?(?:order_date|purchase_date)$/i.test(filter.field) ||
        filter.operator.toLowerCase() !== "quarter" || typeof filter.value !== "string") return false;
    const value = fold(filter.value);
    return value === `q${period[1]} ${period[2]}` ||
      value === `quy ${period[1]} ${period[2]}` || value === `quarter ${period[1]} ${period[2]}`;
  });
}

