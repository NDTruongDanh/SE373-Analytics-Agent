import { beforeAll, describe, expect, it } from "vitest";
import { ColumnScopePolicy, sqlGuard, warmupSqlGuard, type GuardSuccess } from "@shared/access-policy";
import type { SchemaCatalog } from "@shared/contracts";
import {
  GovernedQueryCompiler,
  buildGovernedQueryFromIntent,
  isGovernedQuery,
  type GovernedQuery,
} from "../src/queryExecutor/semanticCompiler.js";
import { localQuerySafetyGate } from "../src/queryExecutor/safetyGate.js";
import { compileQuarterlyCategoryMom } from "../src/queryExecutor/quarterlyCategoryMom.js";
import { compileQuarterlyTopProvince, hasOnlyMatchingTopQuarterFilters } from "../src/queryExecutor/quarterlyTopProvince.js";

const testCatalog: SchemaCatalog = {
  tables: [
    {
      name: "orders",
      columns: [
        { name: "order_id", type: "text", nullable: false, sensitive: false, large: true },
        { name: "customer_id", type: "text", nullable: false, sensitive: false, large: false },
        { name: "purchase_date", type: "timestamp", nullable: false, sensitive: false, large: true },
        { name: "status", type: "text", nullable: false, sensitive: false, large: false },
        { name: "channel_id", type: "text", nullable: true, sensitive: false, large: false },
      ],
    },
    {
      name: "order_items",
      columns: [
        { name: "order_item_id", type: "text", nullable: false, sensitive: false, large: true },
        { name: "order_id", type: "text", nullable: false, sensitive: false, large: true },
        { name: "product_id", type: "text", nullable: false, sensitive: false, large: false },
        { name: "seller_id", type: "text", nullable: false, sensitive: false, large: false },
        { name: "price_vnd", type: "numeric", nullable: false, sensitive: false, large: false },
        { name: "freight_vnd", type: "numeric", nullable: false, sensitive: false, large: false },
      ],
    },
    {
      name: "payments",
      columns: [
        { name: "order_id", type: "text", nullable: false, sensitive: false, large: false },
        { name: "value_vnd", type: "numeric", nullable: false, sensitive: false, large: false },
      ],
    },
    {
      name: "channels",
      columns: [
        { name: "channel_id", type: "text", nullable: false, sensitive: false, large: false },
      ],
    },
    {
      name: "customers",
      columns: [
        { name: "customer_id", type: "text", nullable: false, sensitive: false, large: false },
        { name: "region_group", type: "text", nullable: false, sensitive: false, large: false },
        { name: "province", type: "text", nullable: false, sensitive: false, large: false },
      ],
    },
    {
      name: "categories",
      columns: [
        { name: "category_id", type: "text", nullable: false, sensitive: false, large: false },
        { name: "name_vi", type: "text", nullable: false, sensitive: false, large: false },
      ],
    },
    {
      name: "products",
      columns: [
        { name: "product_id", type: "text", nullable: false, sensitive: false, large: false },
        { name: "category_id", type: "text", nullable: false, sensitive: false, large: false },
      ],
    },
  ],
};

describe("GovernedQueryCompiler", () => {
  const compiler = new GovernedQueryCompiler();

  beforeAll(async () => {
    await warmupSqlGuard();
  });

  it("compiles a governed net_revenue query with timeRange and dimensions", async () => {
    const query: GovernedQuery = {
      metrics: ["net_revenue"],
      dimensions: ["customers.region_group"],
      filters: [{ field: "orders.status", operator: "=", value: "delivered" }],
      timeRange: "purchase_date >= '2026-01-01' AND purchase_date < '2026-04-01'",
    };

    const compiled = compiler.compile(query);
    expect(compiled.governed).toBe(true);
    expect(compiled.sql).toContain("-- @citations:");
    expect(compiled.sql).toContain("metric:net_revenue");
    expect(compiled.sql).toContain("COALESCE(SUM(");
    expect(compiled.sql).toContain("FROM public.orders o");
    expect(compiled.sql).toContain("JOIN public.order_items oi USING (order_id)");
    expect(compiled.sql).toContain("JOIN public.customers c USING (customer_id)");

    const guard = await sqlGuard(compiled.sql, testCatalog);
    expect(guard.ok).toBe(true);
    const gate = localQuerySafetyGate(compiled.sql, guard as GuardSuccess, testCatalog);
    expect(gate.verdict).toBe("pass");
  });

  it("compiles with grain-safe pre-aggregation CTEs when multiple child tables are requested", async () => {
    const query: GovernedQuery = {
      metrics: ["net_revenue"],
      dimensions: ["payments.value_vnd"],
      filters: [],
      timeRange: "purchase_date >= '2026-01-01'",
    };

    const compiled = compiler.compile(query);
    expect(compiled.governed).toBe(true);
    expect(compiled.sql).toContain("WITH items_agg AS");
    expect(compiled.sql).toContain("payments_agg AS");
    expect(compiled.sql).toContain("LEFT JOIN items_agg i USING (order_id)");
    expect(compiled.sql).toContain("LEFT JOIN payments_agg p USING (order_id)");
    expect(compiled.sql).toContain("join_rule:orders_items_payments");

    const guard = await sqlGuard(compiled.sql, testCatalog);
    expect(guard.ok).toBe(true);
    const gate = localQuerySafetyGate(compiled.sql, guard as GuardSuccess, testCatalog);
    expect(gate.verdict).toBe("pass");
  });

  it("passes the SQL guard and safety gate for per-order revenue and payment reconciliation", async () => {
    const query: GovernedQuery = {
      metrics: ["net_revenue", "payment_total"],
      dimensions: ["orders.order_id"],
      filters: [],
      timeRange: "o.purchase_date >= DATE '2026-07-01' AND o.purchase_date < DATE '2026-08-01'",
    };
    const compiled = compiler.compile(query);
    const guard = await sqlGuard(compiled.sql, testCatalog);
    expect(guard.ok).toBe(true);
    if (guard.ok) {
      expect(localQuerySafetyGate(compiled.sql, guard, testCatalog).verdict).toBe("pass");
      const policy = await new ColumnScopePolicy().check({ ast: guard.ast, sql: compiled.sql, catalog: testCatalog, principal: { userId: "u", scopes: ["schema:read", "data:read"] } });
      expect(policy.allowed, JSON.stringify(policy)).toBe(true);
    }
  });

  it("counts order items in the selected period without adding an order-status filter", async () => {
    const compiled = compiler.compile({ metrics: ["order_item_count"], dimensions: [], filters: [],
      timeRange: "o.purchase_date >= DATE '2026-07-01' AND o.purchase_date < DATE '2026-10-01'" });
    expect(compiled.sql).toContain("COUNT(oi.order_item_id) AS order_item_count");
    expect(compiled.sql).toContain("JOIN public.order_items oi USING (order_id)");
    expect(compiled.sql).not.toContain("o.status");
    const guard = await sqlGuard(compiled.sql, testCatalog);
    expect(guard.ok).toBe(true);
    if (guard.ok) {
      expect(localQuerySafetyGate(compiled.sql, guard, testCatalog).verdict).toBe("pass");
      const policy = await new ColumnScopePolicy().check({ ast: guard.ast, sql: compiled.sql, catalog: testCatalog, principal: { userId: "u", scopes: ["schema:read", "data:read"] } });
      expect(policy.allowed, JSON.stringify(policy)).toBe(true);
    }
  });

  it("counts orphan channel references using an anti-join, not a hard-coded list", async () => {
    const compiled = compiler.compile({ metrics: ["orphan_channel_order_count"], dimensions: [], filters: [],
      timeRange: "o.purchase_date >= DATE '2026-07-01' AND o.purchase_date < DATE '2026-10-01'" });
    expect(compiled.sql).toContain("LEFT JOIN public.channels ch USING (channel_id)");
    expect(compiled.sql).toContain("ch.channel_id IS NULL");
    expect(compiled.sql).not.toContain("NOT IN");
    const guard = await sqlGuard(compiled.sql, testCatalog);
    expect(guard.ok).toBe(true);
    if (guard.ok) {
      expect(localQuerySafetyGate(compiled.sql, guard, testCatalog).verdict).toBe("pass");
      const policy = await new ColumnScopePolicy().check({ ast: guard.ast, sql: compiled.sql, catalog: testCatalog, principal: { userId: "u", scopes: ["schema:read", "data:read"] } });
      expect(policy.allowed, JSON.stringify(policy)).toBe(true);
    }
  });

  it("compiles a grain dimension using date_trunc", async () => {
    const query: GovernedQuery = {
      metrics: ["order_count"],
      dimensions: [],
      filters: [],
      timeRange: "purchase_date >= '2026-01-01' AND purchase_date < '2026-07-01'",
      grain: "month",
    };

    const compiled = compiler.compile(query);
    expect(compiled.governed).toBe(true);
    expect(compiled.sql).toContain("date_trunc('month', o.purchase_date)");
    expect(compiled.sql).toContain("COUNT(DISTINCT o.order_id)");

    const guard = await sqlGuard(compiled.sql, testCatalog);
    expect(guard.ok).toBe(true);
    const gate = localQuerySafetyGate(compiled.sql, guard as GuardSuccess, testCatalog);
    expect(gate.verdict).toBe("pass");
  });

  it("identifies governed vs exploratory queries with isGovernedQuery", () => {
    expect(
      isGovernedQuery(
        {
          metrics: ["net_revenue"],
          dimensions: ["customers.region_group"],
          filters: [],
        },
        testCatalog,
      ),
    ).toBe(true);

    expect(
      isGovernedQuery(
        {
          metrics: ["some_arbitrary_unregistered_metric"],
          dimensions: [],
          filters: [],
        },
        testCatalog,
      ),
    ).toBe(false);

    expect(
      isGovernedQuery(
        {
          metrics: ["net_revenue"],
          dimensions: ["unknown_table.unknown_column"],
          filters: [],
        },
        testCatalog,
      ),
    ).toBe(false);
  });

  it("compiles quarter-ranked categories with previous-month inputs through existing guards", async () => {
    const query = compileQuarterlyCategoryMom("So sánh doanh thu thuần từng tháng quý 1/2025 so với tháng trước theo ngành hàng top 4?");
    expect(query).toBeDefined();
    expect(query!.sql).toContain("DATE '2024-12-01'");
    expect(query!.sql).toContain("DATE '2025-04-01'");
    expect(query!.sql).toContain("LIMIT 4");
    const question = "Top 4 tỉnh có doanh thu thuần cao nhất quý 4/2025?";
    expect(hasOnlyMatchingTopQuarterFilters(question, [{ field: "order_date", operator: "quarter", value: "Q4 2025" }])).toBe(true);
    expect(hasOnlyMatchingTopQuarterFilters(question, [{ field: "order_date", operator: "quarter", value: "Q3 2025" }])).toBe(false);
    expect(hasOnlyMatchingTopQuarterFilters(question, [{ field: "status", operator: "=", value: "delivered" }])).toBe(false);
    expect(query!.sql).toContain("NULLIF(previous_month, 0)");
    expect(compileQuarterlyCategoryMom("So sánh doanh thu thuần từng tháng quý 1/2025 so với tháng trước theo ngành hàng top 4 ở miền Bắc?")).toBeUndefined();
    expect(compileQuarterlyCategoryMom("So sánh doanh thu thuần từng tháng quý 1/2025 so với tháng trước theo ngành hàng top 99?")).toBeUndefined();
    const catalog: SchemaCatalog = { tables: [...testCatalog.tables, { name: "categories", columns: [
      { name: "category_id", type: "text", nullable: false, sensitive: false, large: false },
      { name: "name_vi", type: "text", nullable: false, sensitive: false, large: false },
    ] }] };
    const guard = await sqlGuard(query!.sql, catalog);
    expect(guard.ok, JSON.stringify(guard)).toBe(true);
    if (guard.ok) {
      const gate = localQuerySafetyGate(query!.sql, guard, catalog);
      expect(gate.verdict, JSON.stringify(gate)).toBe("pass");
      const policy = await new ColumnScopePolicy().check({ ast: guard.ast, sql: query!.sql, catalog, principal: { userId: "u", scopes: ["schema:read", "data:read"] } });
      expect(policy.allowed, JSON.stringify(policy)).toBe(true);
    }
  });
  it("compiles an explicit top-province ranking without dropping filters or changing the quarter", async () => {
    const query = compileQuarterlyTopProvince("Top 4 tỉnh có doanh thu thuần cao nhất quý 4/2025?");
    expect(query).toBeDefined();
    expect(query!.sql).toContain("DATE '2025-10-01'");
    expect(query!.sql).toContain("DATE '2026-01-01'");
    expect(query!.sql).toContain("ORDER BY net_revenue_vnd DESC, c.province ASC");
    expect(query!.sql).toContain("LIMIT 4");
    const question = "Top 4 tỉnh có doanh thu thuần cao nhất quý 4/2025?";
    expect(hasOnlyMatchingTopQuarterFilters(question, [{ field: "order_date", operator: "quarter", value: "Q4 2025" }])).toBe(true);
    expect(hasOnlyMatchingTopQuarterFilters(question, [{ field: "order_date", operator: "quarter", value: "Q3 2025" }])).toBe(false);
    expect(hasOnlyMatchingTopQuarterFilters(question, [{ field: "status", operator: "=", value: "delivered" }])).toBe(false);
    expect(query!.sql).toContain("'returned'");
    expect(compileQuarterlyTopProvince("Top 4 tỉnh có doanh thu thuần cao nhất quý 4/2025 ở miền Bắc?")).toBeUndefined();
    expect(compileQuarterlyTopProvince("Top 4 tỉnh có doanh thu thuần thấp nhất quý 4/2025?")).toBeUndefined();
    const guard = await sqlGuard(query!.sql, testCatalog);
    expect(guard.ok, JSON.stringify(guard)).toBe(true);
    if (guard.ok) {
      const gate = localQuerySafetyGate(query!.sql, guard, testCatalog);
      expect(gate.verdict, JSON.stringify(gate)).toBe("pass");
      const policy = await new ColumnScopePolicy().check({ ast: guard.ast, sql: query!.sql, catalog: testCatalog, principal: { userId: "u", scopes: ["schema:read", "data:read"] } });
      expect(policy.allowed, JSON.stringify(policy)).toBe(true);
    }
  });
  describe("buildGovernedQueryFromIntent", () => {
    it("builds a governed query for order_count by status on orders", () => {
      const built = buildGovernedQueryFromIntent(
        {
          metric: "order_count",
          dimensions: ["status"],
          filters: [],
          timeRange: null,
        },
        ["orders"],
      );
      expect(built).toEqual({
        metrics: ["order_count"],
        dimensions: ["status"],
        filters: [],
      });
    });

    it("converts ISO slash range to a SQL purchase_date predicate", () => {
      const built = buildGovernedQueryFromIntent(
        {
          metric: "order_count",
          dimensions: ["status"],
          filters: [],
          timeRange: "2026-01-01/2026-04-01",
        },
        ["orders"],
      );
      expect(built?.timeRange).toBe(
        "o.purchase_date >= DATE '2026-01-01' AND o.purchase_date < DATE '2026-04-01'",
      );
    });

    it("compiles a month only when the same explicit month and year occur in the question", () => {
      const intent = { metric: "net_revenue", dimensions: [], filters: [], timeRange: "tháng 8/2026" };
      const built = buildGovernedQueryFromIntent(intent, ["orders", "order_items"], "Doanh số ròng tháng 8/2026 là bao nhiêu?");
      expect(built?.timeRange).toBe("o.purchase_date >= DATE '2026-08-01' AND o.purchase_date < DATE '2026-09-01'");
      const sql = new GovernedQueryCompiler().compile(built!).sql;
      expect(sql).toContain("'delivered'");
      expect(sql).toContain("'returned'");
      expect(sql).toContain("oi.price_vnd");
      expect(buildGovernedQueryFromIntent(intent, ["orders", "order_items"], "Doanh số ròng là bao nhiêu?")).toBeUndefined();
      expect(buildGovernedQueryFromIntent(intent, ["orders", "order_items"], "Doanh số ròng tháng 9/2026?")).toBeUndefined();
      expect(buildGovernedQueryFromIntent(intent, ["orders", "order_items"], "So sánh tháng 8/2026 với tháng trước?")).toBeUndefined();
      expect(buildGovernedQueryFromIntent(intent, ["orders", "order_items"], "Top 5 tháng 8/2026?")).toBeUndefined();
      expect(buildGovernedQueryFromIntent(intent, ["orders", "order_items"], "Doanh thu từ tháng 8/2026?")).toBeUndefined();
      const december = buildGovernedQueryFromIntent({ ...intent, timeRange: "tháng 12/2026" }, ["orders", "order_items"], "Doanh thu tháng 12/2026?");
      expect(december?.timeRange).toContain("DATE '2027-01-01'");
    });
    it("returns undefined for free-form natural-language timeRange", () => {
      const built = buildGovernedQueryFromIntent(
        {
          metric: "order_count",
          dimensions: ["status"],
          filters: [],
          timeRange: "Q1 2026",
        },
        ["orders"],
      );
      expect(built).toBeUndefined();
    });

    it("returns undefined when candidateTables contains an uncovered breakdown table", () => {
      const built = buildGovernedQueryFromIntent(
        {
          metric: "net_revenue",
          dimensions: [],
          filters: [],
          timeRange: null,
          requestedMetrics: ["net_revenue"],
        },
        ["orders", "order_items", "channels"],
      );
      expect(built).toBeUndefined();
    });
  });
});
