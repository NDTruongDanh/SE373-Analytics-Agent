// UC-02 CitationValidator tests: 100% validity + SQL header + <= 2 repairs.
import { describe, expect, it } from "vitest";
import {
  deriveCitations,
  deriveCountCitations,
  ensureCitationHeader,
  parseCitationHeader,
  repairCitations,
  validateCitations,
  CITATION_REPAIR_LIMIT,
} from "../src/validators/citationValidator.js";

describe("count citation relevance", () => {
  it("only cites retrieved schema chunks used by the query", () => {
    const ids = ["metric:active_customers", "table:orders", "table:sellers", "column:orders.status"];
    expect(deriveCountCitations(ids, "SELECT COUNT(*) FROM public.orders WHERE status = 'pending'"))
      .toEqual(["table:orders", "column:orders.status"]);
    expect(deriveCountCitations(["metric:active_customers"], "SELECT COUNT(*) FROM public.orders")).toEqual([]);
  });
});

const RETRIEVED = ["metric:net_revenue", "column:orders.status", "join_rule:orders_order_items"];
const CATALOG = [
  "metric:net_revenue",
  "metric:aov",
  "column:orders.status",
  "orders.status",
  "join_rule:orders_order_items",
  "table:orders",
];

describe("UC-02 CitationValidator", () => {
  it("caps repairs at 2", () => {
    expect(CITATION_REPAIR_LIMIT).toBe(2);
  });

  it("accepts valid citations and prepends the SQL header", () => {
    const out = validateCitations({
      citations: ["metric:net_revenue", "column:orders.status"],
      sql: "SELECT SUM(x) FROM t",
      requestedMetrics: ["doanh thu thuần"],
      retrievedChunkIds: RETRIEVED,
      catalogIds: CATALOG,
    });
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.sql).toMatch(/^-- @citations: /);
      expect(out.sql).toMatch(/metric:net_revenue/);
      expect(parseCitationHeader(out.sql)).toEqual(
        expect.arrayContaining(["metric:net_revenue", "column:orders.status"]),
      );
    }
  });

  it("accepts column-variant citations (orders.status <-> column:orders.status)", () => {
    const out = validateCitations({
      citations: ["orders.status"],
      sql: "SELECT 1",
      retrievedChunkIds: ["column:orders.status"],
      catalogIds: ["column:orders.status", "orders.status"],
    });
    expect(out.ok).toBe(true);
  });

  it("rejects citations missing from the catalog", () => {
    const out = validateCitations({
      citations: ["metric:nps"],
      sql: "SELECT 1",
      requestedMetrics: ["NPS"],
      retrievedChunkIds: ["metric:nps"],
      catalogIds: CATALOG,
    });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.issue.code).toBe("citation_unknown");
  });

  it("rejects citations not retrieved this turn", () => {
    const out = validateCitations({
      citations: ["metric:aov"],
      sql: "SELECT 1",
      requestedMetrics: ["AOV"],
      retrievedChunkIds: RETRIEVED,
      catalogIds: CATALOG,
    });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.issue.code).toBe("citation_not_retrieved");
  });

  it("requires >= 1 metric:* citation for metric queries", () => {
    const out = validateCitations({
      citations: ["column:orders.status"],
      sql: "SELECT 1",
      requestedMetrics: ["doanh thu thuần"],
      retrievedChunkIds: RETRIEVED,
      catalogIds: CATALOG,
    });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.issue.code).toBe("citation_missing_metric");
  });

  it("repairs invalid IDs from retrieved context within <= 2 retries", () => {
    const out = repairCitations(
      {
        citations: ["metric:nps", "metric:made_up"],
        sql: "SELECT 1",
        requestedMetrics: ["doanh thu thuần"],
        retrievedChunkIds: RETRIEVED,
        catalogIds: CATALOG,
      },
      2,
    );
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.citations).toContain("metric:net_revenue");
  });

  it("derives metric-preferring citations from retrieval", () => {
    expect(deriveCitations(RETRIEVED)).toContain("metric:net_revenue");
    expect(deriveCitations(["column:orders.status"])).toEqual(["column:orders.status"]);
  });

  it("replaces an existing header instead of stacking", () => {
    const once = ensureCitationHeader("SELECT 1", ["metric:net_revenue"]);
    const twice = ensureCitationHeader(once, ["metric:aov"]);
    expect(twice?.split("\n").filter((line) => line.startsWith("-- @citations:")).length).toBe(1);
    expect(twice).toMatch(/metric:aov/);
  });

  it("keeps citation_missing_metric unrepaired when no metric:* was retrieved", () => {
    const input = {
      citations: ["column:orders.status"],
      sql: "SELECT 1",
      requestedMetrics: ["doanh thu thuần"],
      retrievedChunkIds: ["column:orders.status"],
      catalogIds: ["metric:net_revenue", "column:orders.status"],
    };
    const checked = validateCitations(input);
    expect(checked.ok).toBe(false);
    if (!checked.ok) expect(checked.issue.code).toBe("citation_missing_metric");
    const repaired = repairCitations(input, 2);
    expect(repaired.ok).toBe(false);
    if (!repaired.ok) expect(repaired.issue.code).toBe("citation_missing_metric");
  });

  it("repairs citation_missing_metric using retrieved metric:* chunks", () => {
    const input = {
      citations: ["column:orders.status"],
      sql: "SELECT 1",
      requestedMetrics: ["doanh thu thuần"],
      retrievedChunkIds: ["metric:net_revenue", "column:orders.status"],
      catalogIds: ["metric:net_revenue", "column:orders.status"],
    };
    const checked = validateCitations(input);
    expect(checked.ok).toBe(false);
    if (!checked.ok) expect(checked.issue.code).toBe("citation_missing_metric");
    const repaired = repairCitations(input, 2);
    expect(repaired.ok).toBe(true);
    if (repaired.ok) {
      expect(repaired.citations).toContain("metric:net_revenue");
      expect(repaired.citations).toContain("column:orders.status");
    }
  });

  it("fails closed when catalogIds is empty on a metric/data answer", () => {
    const out1 = validateCitations({
      citations: ["metric:net_revenue"],
      sql: "SELECT 1",
      requestedMetrics: ["doanh thu thuần"],
      retrievedChunkIds: ["metric:net_revenue"],
      catalogIds: [],
    });
    expect(out1.ok).toBe(false);
    if (!out1.ok) {
      expect(out1.issue.code).toBe("citation_unknown");
      expect(out1.issue.field).toBe("catalogIds");
    }

    const out2 = validateCitations({
      citations: ["column:orders.status"],
      sql: "SELECT 1",
      retrievedChunkIds: ["column:orders.status"],
      catalogIds: [],
    });
    expect(out2.ok).toBe(false);
    if (!out2.ok) {
      expect(out2.issue.code).toBe("citation_unknown");
      expect(out2.issue.field).toBe("catalogIds");
    }
  });

  it("fails closed when retrievedChunkIds is empty on a metric/data answer", () => {
    const out1 = validateCitations({
      citations: ["metric:net_revenue"],
      sql: "SELECT 1",
      requestedMetrics: ["doanh thu thuần"],
      retrievedChunkIds: [],
      catalogIds: ["metric:net_revenue"],
    });
    expect(out1.ok).toBe(false);
    if (!out1.ok) {
      expect(out1.issue.code).toBe("citation_not_retrieved");
      expect(out1.issue.field).toBe("retrievedChunkIds");
    }

    const out2 = validateCitations({
      citations: ["column:orders.status"],
      sql: "SELECT 1",
      retrievedChunkIds: [],
      catalogIds: ["column:orders.status"],
    });
    expect(out2.ok).toBe(false);
    if (!out2.ok) {
      expect(out2.issue.code).toBe("citation_not_retrieved");
      expect(out2.issue.field).toBe("retrievedChunkIds");
    }
  });
});
