// UC-03 selector tests: deterministic shape rules + boundary cases.
// These mirror the evals/uc03/chart-labels.jsonl fixtures (same oracle).
import { describe, expect, it } from "vitest";
import {
  analyzeColumns,
  isNumericCell,
  isTimeValue,
  selectChartType,
} from "../src/validators/chartSelector.js";
import { validateChart } from "../src/validators/renderChart.js";
import { buildSpecForChart } from "../src/subgraphs/uc03/specBuilders.js";

const MONTHS = [
  "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06",
  "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12",
];

describe("UC-03 chart selector", () => {
  it("picks line for a 12-month time series", () => {
    const out = selectChartType(
      {
        columns: ["month", "revenue"],
        rows: MONTHS.map((month, i) => ({ month, revenue: 4000 + i * 100 })),
      },
      "ok",
    );
    expect(out.chartType).toBe("line");
  });

  it("picks bar for a 3-region comparison", () => {
    const out = selectChartType(
      {
        columns: ["region", "revenue"],
        rows: [
          { region: "Nam", revenue: 5200 },
          { region: "Trung", revenue: 3100 },
          { region: "Bac", revenue: 2800 },
        ],
      },
      "ok",
    );
    expect(out.chartType).toBe("bar");
  });

  it("picks pie for a <= 6-group share breakdown", () => {
    const out = selectChartType(
      {
        columns: ["category", "share"],
        rows: [
          { category: "Điện tử", share: 30 },
          { category: "Gia dụng", share: 25 },
          { category: "Thời trang", share: 20 },
          { category: "Mỹ phẩm", share: 12 },
          { category: "Thực phẩm", share: 8 },
          { category: "Khác", share: 5 },
        ],
      },
      "ok",
    );
    expect(out.chartType).toBe("pie");
  });

  it("picks bar — not pie — for 7 groups", () => {
    const rows = Array.from({ length: 7 }, (_, i) => ({
      category: `cat-${i}`,
      share: 10,
    }));
    const out = selectChartType({ columns: ["category", "share"], rows }, "ok");
    expect(out.chartType).toBe("bar");
  });

  it("picks scatter for two numeric variables", () => {
    const out = selectChartType(
      {
        columns: ["price", "quantity"],
        rows: Array.from({ length: 8 }, (_, i) => ({
          price: 100 + i * 10,
          quantity: 50 - i * 2,
        })),
      },
      "ok",
    );
    expect(out.chartType).toBe("scatter");
  });

  it("picks table for mixed multi-metric detail", () => {
    const out = selectChartType(
      {
        columns: ["region", "revenue", "orders", "top_product"],
        rows: [
          { region: "Nam", revenue: 5200, orders: 100, top_product: "Nồi cơm" },
          { region: "Bac", revenue: 2800, orders: 60, top_product: "Áo thun" },
        ],
      },
      "ok",
    );
    expect(out.chartType).toBe("table");
  });

  it("picks none for a single scalar", () => {
    const out = selectChartType({ columns: ["n"], rows: [{ n: 42 }] }, "ok");
    expect(out.chartType).toBe("none");
  });

  it("picks table for a single multi-metric row", () => {
    const out = selectChartType(
      { columns: ["revenue", "orders"], rows: [{ revenue: 5200, orders: 100 }] },
      "ok",
    );
    expect(out.chartType).toBe("table");
  });

  it("picks none for no_data and for empty rows", () => {
    expect(selectChartType({ columns: ["a"], rows: [{ a: 1 }] }, "no_data").chartType).toBe("none");
    expect(selectChartType({ columns: ["a"], rows: [] }, "ok").chartType).toBe("none");
  });

  it("prefers line when a time column joins a categorical split", () => {
    const out = selectChartType(
      {
        columns: ["month", "region", "revenue"],
        rows: MONTHS.slice(0, 3).flatMap((month) => [
          { month, region: "Nam", revenue: 100 },
          { month, region: "Bac", revenue: 80 },
        ]),
      },
      "ok",
    );
    expect(out.chartType).toBe("line");
  });

  it("picks table when pie values go negative", () => {
    const out = selectChartType(
      {
        columns: ["category", "share"],
        rows: [
          { category: "A", share: 120 },
          { category: "B", share: -20 },
        ],
      },
      "ok",
    );
    expect(out.chartType).toBe("table");
  });

  it("classifies columns by role", () => {
    const roles = analyzeColumns({
      columns: ["month", "revenue", "region"],
      rows: [
        { month: "2026-01", revenue: 100, region: "Nam" },
        { month: "2026-02", revenue: 120, region: "Bac" },
      ],
    });
    expect(roles.timeColumns).toEqual(["month"]);
    expect(roles.numericColumns).toEqual(["revenue"]);
    expect(roles.categoricalColumns).toEqual(["region"]);
  });

  it("treats numeric strings as numeric cells", () => {
    expect(isNumericCell("5,200")).toBe(true);
    expect(isNumericCell(5200)).toBe(true);
    expect(isNumericCell("Nam")).toBe(false);
    expect(isNumericCell("")).toBe(false);
    expect(isNumericCell(null)).toBe(false);
  });
});

describe("UC-03 chart selector ISO timestamps", () => {
  it("picks line for 9 monthly date_trunc rows serialized as ISO strings", () => {
    const rows = Array.from({ length: 9 }, (_, i) => ({
      month: new Date(Date.UTC(2026, i, 1)).toISOString(),
      net_revenue_vnd: "44633425000",
    }));
    const out = selectChartType(
      { columns: ["month", "net_revenue_vnd"], rows },
      "ok",
    );
    expect(out.chartType).toBe("line");
  });

  it("picks line for 30 daily ISO timestamp rows", () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({
      day: new Date(Date.UTC(2026, 0, i + 1)).toISOString(),
      net_revenue_vnd: 1000 + i * 10,
    }));
    const out = selectChartType(
      { columns: ["day", "net_revenue_vnd"], rows },
      "ok",
    );
    expect(out.chartType).toBe("line");
  });

  it("picks bar for a 2-period region x month comparison (grouped, not a trend)", () => {
    const months = [
      new Date(Date.UTC(2026, 7, 1)).toISOString(),
      new Date(Date.UTC(2026, 8, 1)).toISOString(),
    ];
    const rows = months.flatMap((month) => [
      { region_group: "Nam", month, net_revenue_vnd: 5200 },
      { region_group: "Trung", month, net_revenue_vnd: 3100 },
      { region_group: "Bac", month, net_revenue_vnd: 2800 },
    ]);
    const out = selectChartType(
      { columns: ["region_group", "month", "net_revenue_vnd"], rows },
      "ok",
    );
    expect(out.chartType).toBe("bar");
  });

  it("keeps line for a single 2-point time series without categories", () => {
    const out = selectChartType(
      {
        columns: ["month", "revenue"],
        rows: [
          { month: "2026-08", revenue: 5000 },
          { month: "2026-09", revenue: 4100 },
        ],
      },
      "ok",
    );
    expect(out.chartType).toBe("line");
  });

  it("picks bar for wide-format categorical rows with several numeric columns", () => {
    const out = selectChartType(
      {
        columns: ["region", "aug", "sep"],
        rows: [
          { region: "Nam", aug: 4800, sep: 5200 },
          { region: "Trung", aug: 3000, sep: 3100 },
          { region: "Bac", aug: 2700, sep: 2800 },
        ],
      },
      "ok",
    );
    expect(out.chartType).toBe("bar");
  });

  it("recognises +07:00 offset and space-separated forms", () => {
    expect(isTimeValue("2026-08-01T00:00:00+07:00")).toBe(true);
    expect(isTimeValue("2026-08-01T00:00:00.000+07:00")).toBe(true);
    expect(isTimeValue("2026-01-01 00:00:00+00")).toBe(true);
    expect(isTimeValue("2026-01-01 00:00:00+07:00")).toBe(true);
    expect(isTimeValue("2026-01-15T12:30:45.123Z")).toBe(true);
    expect(isTimeValue("2026-01-01T00:00:00.000Z")).toBe(true);
  });

  it("recognises Date objects", () => {
    expect(isTimeValue(new Date("2026-01-01T00:00:00.000Z"))).toBe(true);
    expect(isTimeValue(new Date("invalid"))).toBe(false);
    const out = selectChartType(
      {
        columns: ["month", "net_revenue_vnd"],
        rows: [
          { month: new Date(Date.UTC(2026, 0, 1)), net_revenue_vnd: 100 },
          { month: new Date(Date.UTC(2026, 1, 1)), net_revenue_vnd: 120 },
        ],
      },
      "ok",
    );
    expect(out.chartType).toBe("line");
  });

  it("rejects non-time values", () => {
    expect(isTimeValue("9f8e7d6c5b4a39281706f5e4d3c2b1a0")).toBe(false);
    expect(isTimeValue(44633425000)).toBe(false);
    expect(isTimeValue("44633425000")).toBe(false);
    expect(isTimeValue("2026-13-01T00:00:00Z")).toBe(false);
    expect(isTimeValue("2026-02-30T00:00:00Z")).toBe(false);
    expect(isTimeValue("2026-01-01T25:00:00Z")).toBe(false);
    expect(isTimeValue("total revenue by month")).toBe(false);
    expect(isTimeValue("")).toBe(false);
    expect(isTimeValue(null)).toBe(false);
  });

  it("keeps existing time formats working", () => {
    expect(isTimeValue("2026-08")).toBe(true);
    expect(isTimeValue("2026-08-15")).toBe(true);
    expect(isTimeValue("Q1 2026")).toBe(true);
    expect(isTimeValue("January 2026")).toBe(true);
  });

  it("builds a grounded grouped-bar spec for 2 periods x categories", () => {
    const buffer = {
      columns: ["region_group", "month", "net_revenue_vnd"],
      rows: (["2026-08", "2026-09"] as string[]).flatMap((month) => [
        { region_group: "Nam", month, net_revenue_vnd: 5200 },
        { region_group: "Trung", month, net_revenue_vnd: 3100 },
        { region_group: "Bac", month, net_revenue_vnd: 2800 },
      ]),
    };
    const spec = buildSpecForChart("bar", buffer);
    expect(spec?.chart).toBe("BarChart");
    if (spec?.chart === "BarChart") {
      expect(spec.labels).toHaveLength(3);
      expect(spec.series).toHaveLength(2);
      for (const series of spec.series) {
        expect(series.values).toHaveLength(3);
      }
    }
    expect(validateChart("bar", spec, buffer).ok).toBe(true);
  });

  it("ignores redundant *_id columns paired 1:1 with display names and writes Vietnamese reasons", () => {
    const out = selectChartType(
      {
        columns: ["channel_id", "channel_name", "net_revenue_vnd"],
        rows: [
          { channel_id: "lazada", channel_name: "Lazada", net_revenue_vnd: 2340681000 },
          { channel_id: "shopee", channel_name: "Shopee", net_revenue_vnd: 1867508000 },
          { channel_id: "tiktok", channel_name: "TikTok Shop", net_revenue_vnd: 1798514000 },
        ],
      },
      "ok",
    );
    expect(out.chartType).toBe("bar");
    expect(out.reason).not.toContain("channel_id");
    expect(out.reason).not.toContain("channel_name");
    expect(out.reason).toContain("kênh bán hàng");
  });
});
