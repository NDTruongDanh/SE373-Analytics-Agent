import { foldAscii } from "./tableResolver.js";
import type { AgentState } from "../state.js";

export function normalizeReconciliationIntent(intent: AgentState["intent"], range: string): AgentState["intent"] {
  return {
    ...intent,
    metric: "net_revenue",
    requestedMetrics: ["net_revenue"],
    dimensions: [...new Set([...intent.dimensions.filter((dim) => !["order_id", "orders", "order", "month", "order_month", "purchase_month"].includes(dim.toLowerCase())), "orders.order_id"])],
    filters: intent.filters.filter((filter) => !/(?:^|\.)(?:order_date|purchase_date|order_month|purchase_month|month|year)$/.test(filter.field.toLowerCase())),
    schemaEntities: [...new Set([...intent.schemaEntities, "orders", "order_items", "payments"])],
    timeRange: range,
  };
}

export function reconciliationMonthRange(question: string, now: Date = new Date()): string | null {
  const text = foldAscii(question);
  if (!/\bdoi soat\b/.test(text) || !/\bdoanh thu\b/.test(text) ||
      !/\bthanh toan\b/.test(text) || !/\b(?:tung|moi) don(?: hang)?\b/.test(text)) return null;
  if (/\b(?:doanh thu gop|doanh so gop|gmv)\b/.test(text)) return null;
  if (/\b(?:nam ngoai|nam truoc|nam sau|nam toi|last year|next year)\b/.test(text)) return null;
  const matches = [...text.matchAll(/\bthang\s*(1[0-2]|0?[1-9])\b(?:\s+(?:nam\s*)?(\d{4}))?/g)];
  if (matches.length !== 1) return null;
  const match = matches[0]!;
  const remaining = text.slice(0, match.index) + text.slice(match.index! + match[0].length);
  if (/\b\d{4}\b/.test(remaining)) return null;
  const currentYear = Number(new Intl.DateTimeFormat("en", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric" }).format(now));
  const year = match[2] ? Number(match[2]) : currentYear;
  const month = Number(match[1]);
  const start = `${year}-${String(month).padStart(2, "0")}-01`;
  const end = `${month === 12 ? year + 1 : year}-${String(month === 12 ? 1 : month + 1).padStart(2, "0")}-01`;
  return `${start}/${end}`;
}
