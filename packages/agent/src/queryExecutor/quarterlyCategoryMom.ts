export interface QuarterlyCategoryMomQuery {
  sql: string;
  tables: string[];
}

export function compileQuarterlyCategoryMom(question: string): QuarterlyCategoryMomQuery | undefined {
  const normalized = question.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const match = /^so sanh (?:doanh thu thuan|doanh so rong) (?:tung|moi) thang quy ([1-4]) (?:nam )?(\d{4}) so voi thang truoc theo (?:nganh hang|danh muc) top ([1-9]\d?)$/.exec(normalized);
  if (!match) return undefined;
  const quarter = Number(match[1]);
  const year = Number(match[2]);
  const limit = Number(match[3]);
  if (year < 1901 || year > 9998 || limit > 10) return undefined;
  const firstMonth = (quarter - 1) * 3;
  const date = (offset: number) => {
    const raw = new Date(Date.UTC(year, firstMonth + offset, 1));
    return raw.toISOString().slice(0, 10);
  };
  const [previous, first, second, third, end] = [-1, 0, 1, 2, 3].map(date) as [string, string, string, string, string];
  const revenue = "CASE WHEN o.status = 'delivered' THEN oi.price_vnd WHEN o.status = 'returned' THEN -oi.price_vnd ELSE 0 END";
  const monthly = (from: string, to: string, alias: string) =>
    `SUM(CASE WHEN o.purchase_date >= DATE '${from}' AND o.purchase_date < DATE '${to}' THEN ${revenue} ELSE 0 END) AS ${alias}`;
  const sql = [
    "-- @citations: metric:net_revenue, join_rule:order_items_products_categories",
    "WITH category_totals AS (",
    "  SELECT cat.name_vi AS category,",
    `    SUM(CASE WHEN o.purchase_date >= DATE '${first}' THEN ${revenue} ELSE 0 END) AS quarter_total,`,
    `    ${monthly(previous, first, "previous_month")},`,
    `    ${monthly(first, second, "first_month")},`,
    `    ${monthly(second, third, "second_month")},`,
    `    ${monthly(third, end, "third_month")}`,
    "  FROM public.orders o",
    "  JOIN public.order_items oi ON oi.order_id = o.order_id",
    "  JOIN public.products p ON p.product_id = oi.product_id",
    "  JOIN public.categories cat ON cat.category_id = p.category_id",
    `  WHERE o.purchase_date >= DATE '${previous}' AND o.purchase_date < DATE '${end}'`,
    "    AND o.status IN ('delivered', 'returned')",
    "  GROUP BY cat.category_id, cat.name_vi",
    `  HAVING COUNT(oi.order_item_id) FILTER (WHERE o.purchase_date >= DATE '${first}') > 0`,
    "  ORDER BY quarter_total DESC, cat.category_id ASC",
    `  LIMIT ${limit}`,
    ")",
    "SELECT category,",
    `  unnest(ARRAY[DATE '${first}', DATE '${second}', DATE '${third}']) AS month,`,
    "  unnest(ARRAY[first_month, second_month, third_month]) AS net_revenue_vnd,",
    "  unnest(ARRAY[100.0 * (first_month - previous_month) / NULLIF(previous_month, 0), 100.0 * (second_month - first_month) / NULLIF(first_month, 0), 100.0 * (third_month - second_month) / NULLIF(second_month, 0)]) AS mom_pct",
    "FROM category_totals",
  ].join("\n");
  return { sql, tables: ["orders", "order_items", "products", "categories"] };
}

export function isCompiledQuarterlyCategoryMom(question: string, sql: string | null): boolean {
  const compiled = compileQuarterlyCategoryMom(question);
  if (!compiled || !sql) return false;
  const normalize = (value: string) => value.replace(/^(?:\s*--[^\n]*\n)*/, "")
    .replace(/\s+LIMIT\s+200\s*;?\s*$/i, "").replace(/\s+/g, " ").trim().toLowerCase();
  return normalize(compiled.sql) === normalize(sql);
}

