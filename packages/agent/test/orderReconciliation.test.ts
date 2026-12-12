import { describe, expect, it } from "vitest";
import { normalizeReconciliationIntent, reconciliationMonthRange } from "../src/subgraphs/orderReconciliation.js";
import { buildGovernedQueryFromIntent, GovernedQueryCompiler } from "../src/queryExecutor/semanticCompiler.js";

const question = "Đối soát doanh thu và thanh toán theo từng đơn tháng 7, tránh nhân dòng?";

describe("order reconciliation", () => {
  it("resolves a month without a year using the current Vietnamese year", () => {
    expect(reconciliationMonthRange(question, new Date("2026-12-31T16:59:00Z"))).toBe("2026-07-01/2026-08-01");
    expect(reconciliationMonthRange(question, new Date("2026-12-31T17:01:00Z"))).toBe("2027-07-01/2027-08-01");
  });

  it("respects an explicit year and does not guess relative or multiple periods", () => {
    expect(reconciliationMonthRange(question.replace("tháng 7", "tháng 7/2024"))).toBe("2024-07-01/2024-08-01");
    expect(reconciliationMonthRange(question.replace("tháng 7", "tháng 12 năm 2024"))).toBe("2024-12-01/2025-01-01");
    expect(reconciliationMonthRange(question.replace("tháng 7", "tháng 7 năm ngoái"))).toBeNull();
    expect(reconciliationMonthRange(question.replace("tháng 7", "tháng 7 và tháng 8"))).toBeNull();
    expect(reconciliationMonthRange("Doanh thu theo từng đơn tháng 7?")).toBeNull();
    expect(reconciliationMonthRange(question.replace("doanh thu", "doanh thu gộp"))).toBeNull();
    expect(reconciliationMonthRange(question.replace("doanh thu", "doanh thu GMV"))).toBeNull();
  });

  it("compiles both sides to per-order pre-aggregates without excluding other order statuses", () => {
    const input = buildGovernedQueryFromIntent({
      metric: "net_revenue", requestedMetrics: ["net_revenue", "payment_total"],
      dimensions: ["orders.order_id"], filters: [], timeRange: "2026-07-01/2026-08-01",
    }, ["orders", "order_items", "payments"]);
    expect(input).toBeDefined();
    const sql = new GovernedQueryCompiler().compile(input!).sql;
    expect(sql).toContain("WITH items_agg AS");
    expect(sql).toContain("payments_agg AS");
    expect(sql).toContain("LEFT JOIN items_agg i USING (order_id)");
    expect(sql).toContain("LEFT JOIN payments_agg p USING (order_id)");
    expect(sql).toContain("o.order_id AS order_id");
    expect(sql).not.toContain("GROUP BY o.order_id");
    expect(sql).toContain("WHEN o.status = 'returned' THEN -oi.price_vnd");
    expect(sql).not.toContain("WHERE o.status IN");
    expect(sql).toContain("DATE '2026-07-01'");
    expect(sql).toContain("DATE '2026-08-01'");
  });

  it("replaces model-derived month filters while retaining unrelated filters", () => {
    const intent = normalizeReconciliationIntent({
      metric: null, requestedMetrics: ["net_revenue", "payment_total"], dimensions: ["orders", "month", "order_id"],
      filters: [{ field: "order_month", operator: "=", value: "2026-07" }, { field: "orders.channel_id", operator: "=", value: "web" }],
      schemaEntities: [], timeRange: null, queryMode: "standard_query",
    }, "2026-07-01/2026-08-01");
    expect(intent.dimensions).toEqual(["orders.order_id"]);
    expect(intent.filters).toEqual([{ field: "orders.channel_id", operator: "=", value: "web" }]);
    expect(buildGovernedQueryFromIntent({ ...intent, requestedMetrics: [...intent.requestedMetrics, "payment_total"] })).toBeDefined();
  });
});
