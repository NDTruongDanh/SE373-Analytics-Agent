import { describe, expect, it } from "vitest";
import {
  buildColumnLabelMap,
  buildVietnameseChartTitle,
  displayCellLabel,
  displayColumnLabel,
  formatVietnameseNumber,
  isRedundantIdColumn,
  labelAliasesForCell,
  looksTechnicalIdentifier,
} from "../src/presentation/vietnameseLabels.js";

describe("displayCellLabel for daily series", () => {
  it("formats the first day of a month as a date in a day column", () => {
    expect(displayCellLabel("2026-09-01T00:00:00.000Z", "day")).toBe("01/09/2026");
    expect(displayCellLabel("2026-09-02T00:00:00.000Z", "day")).toBe("02/09/2026");
    expect(displayCellLabel("2026-09-01T00:00:00.000Z", "purchase_date")).toBe("01/09/2026");
  });

  it("keeps month labels for month columns and unlabelled month starts", () => {
    expect(displayCellLabel("2026-09-01T00:00:00.000Z", "month")).toBe("Tháng 9/2026");
    expect(displayCellLabel("2026-09-01T00:00:00.000Z")).toBe("Tháng 9/2026");
  });
});

describe("vietnameseLabels", () => {
  it("maps SQL metrics and dimensions to natural Vietnamese while keeping special terms", () => {
    expect(displayColumnLabel("net_revenue_vnd")).toBe("Doanh thu thuần (VNĐ)");
    expect(displayColumnLabel("gross_merchandise_value")).toBe("Tổng giá trị hàng hóa (GMV, VNĐ)");
    expect(displayColumnLabel("aov_vnd")).toBe("Giá trị đơn hàng trung bình (AOV, VNĐ)");
    expect(displayColumnLabel("order_count")).toBe("Số đơn hàng");
    expect(displayColumnLabel("status")).toBe("Trạng thái đơn hàng");
    expect(displayColumnLabel("channel_name")).toBe("Kênh bán hàng");
    expect(displayColumnLabel("channel_id")).toBe("Kênh bán hàng");
    expect(displayColumnLabel("channel_id", { hasSiblingName: true })).toBe("Mã kênh");
    expect(displayColumnLabel("public.orders.purchase_date")).toBe("Ngày");
  });

  it("builds sibling-aware column label maps", () => {
    expect(buildColumnLabelMap(["channel_id", "channel_name", "net_revenue_vnd"])).toEqual({
      channel_id: "Mã kênh",
      channel_name: "Kênh bán hàng",
      net_revenue_vnd: "Doanh thu thuần (VNĐ)",
    });
  });

  it("formats Vietnamese numbers and translates enums, brands, regions, and dates", () => {
    expect(formatVietnameseNumber(15820)).toBe("15.820");
    expect(formatVietnameseNumber(2340681000.5)).toBe("2.340.681.000,5");

    expect(displayCellLabel("delivered", "status")).toBe("Đã giao hàng");
    expect(displayCellLabel("shipped", "status")).toBe("Đang giao hàng");
    expect(displayCellLabel("canceled", "status")).toBe("Đã hủy");
    expect(displayCellLabel("returned", "status")).toBe("Đã hoàn trả");
    expect(displayCellLabel("credit_card", "payment_type")).toBe("Thẻ tín dụng");
    expect(displayCellLabel("tiktok", "channel_id")).toBe("TikTok Shop");
    expect(displayCellLabel("cuahang", "channel_id")).toBe("Cửa hàng");
    expect(displayCellLabel("Nam", "region_group")).toBe("Miền Nam");
    expect(displayCellLabel("2026-01-01T00:00:00.000Z", "month")).toBe("Tháng 1/2026");
    expect(displayCellLabel("2026-08", "month")).toBe("Tháng 8/2026");
    expect(displayCellLabel("2026-08-15", "purchase_date")).toBe("15/08/2026");
    expect(displayCellLabel("2026-Q2", "quarter")).toBe("Quý 2/2026");
  });

  it("produces deterministic grounded aliases for enums, dates, and regions", () => {
    expect(labelAliasesForCell("delivered", "status")).toContain("Đã giao hàng");
    expect(labelAliasesForCell("2026-01-01T00:00:00.000Z", "month")).toEqual(
      expect.arrayContaining(["2026-01-01T00:00:00.000Z", "Tháng 1/2026", "01/2026", "2026-01"]),
    );
    expect(labelAliasesForCell("Nam", "region")).toEqual(
      expect.arrayContaining(["Nam", "Miền Nam"]),
    );
  });

  it("detects redundant surrogate *_id columns only when 1:1 with sibling display column", () => {
    const channelRows = [
      { channel_id: "shopee", channel_name: "Shopee", net_revenue_vnd: 100 },
      { channel_id: "lazada", channel_name: "Lazada", net_revenue_vnd: 200 },
    ];
    expect(isRedundantIdColumn("channel_id", ["channel_id", "channel_name", "net_revenue_vnd"], channelRows)).toBe(true);
    expect(isRedundantIdColumn("channel_name", ["channel_id", "channel_name", "net_revenue_vnd"], channelRows)).toBe(false);

    const nonUniqueRows = [
      { channel_id: "c1", channel_name: "Shopee" },
      { channel_id: "c2", channel_name: "Shopee" },
    ];
    expect(isRedundantIdColumn("channel_id", ["channel_id", "channel_name"], nonUniqueRows)).toBe(false);
  });

  it("builds natural Vietnamese chart titles and avoids technical snake_case", () => {
    expect(looksTechnicalIdentifier("net_revenue_vnd")).toBe(true);
    expect(looksTechnicalIdentifier("Doanh thu thuần")).toBe(false);

    expect(
      buildVietnameseChartTitle(
        "Doanh thu thuần theo kênh bán hàng trong tháng 8 năm 2026?",
        {
          chart: "BarChart",
          labels: ["Shopee", "Lazada"],
          series: [{ category: "Doanh thu thuần (VNĐ)", values: [100, 200] }],
        },
        ["channel_name", "net_revenue_vnd"],
      ),
    ).toBe("Doanh thu thuần theo kênh bán hàng trong tháng 8 năm 2026");

    expect(
      buildVietnameseChartTitle(
        "Show net_revenue_vnd by channel_name",
        {
          chart: "BarChart",
          labels: ["Shopee", "Lazada"],
          series: [{ category: "Doanh thu thuần (VNĐ)", values: [100, 200] }],
          xLabel: "Kênh bán hàng",
          yLabel: "Doanh thu thuần (VNĐ)",
        },
        ["channel_name", "net_revenue_vnd"],
      ),
    ).toBe("Biểu đồ Doanh thu thuần (VNĐ) theo Kênh bán hàng");

    expect(
      buildVietnameseChartTitle(
        "Compare net revenue by sales channel in August 2026",
        {
          chart: "BarChart",
          labels: ["Lazada", "Website"],
          series: [{ category: "Doanh thu thuần (VNĐ)", values: [100, 200] }],
          xLabel: "Kênh bán hàng",
          yLabel: "Doanh thu thuần (VNĐ)",
        },
        ["channel_name", "net_revenue_vnd"],
      ),
    ).toBe("Biểu đồ Doanh thu thuần (VNĐ) theo Kênh bán hàng");
  });

  it("formats numeric BIGINT/decimal strings cleanly while exempting identifiers and years", () => {
    expect(displayCellLabel("2340681000", "net_revenue_vnd")).toBe("2.340.681.000");
    expect(displayCellLabel("70230", "order_count")).toBe("70.230");
    expect(displayCellLabel("-1234.5", "net_revenue_vnd")).toBe("-1.234,5");
    expect(displayCellLabel("2026", "year")).toBe("2026");
    expect(displayCellLabel("10001", "order_id")).toBe("10001");
    expect(displayCellLabel("01234", "order_count")).toBe("01234");
    expect(labelAliasesForCell(2340681000, "net_revenue_vnd")).toEqual(
      expect.arrayContaining(["2340681000", "2.340.681.000"]),
    );
  });
});
