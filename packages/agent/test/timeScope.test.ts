import { describe, expect, it } from "vitest";
import {
  ALL_TIME_RANGE_TOKEN,
  detectLargeQueryScope,
  hasUnexpectedYearUpperBound,
  isExplicitAllTimeRequest,
  parseTimeRangeClarification,
} from "../src/queryExecutor/timeScope.js";

describe("open-ended year scope", () => {
  it("detects an invented upper bound, including reversed comparisons", () => {
    const q = "Có bao nhiêu đánh giá từ năm 2027?";
    expect(hasUnexpectedYearUpperBound(q, "SELECT 1 WHERE o.purchase_date >= '2027-01-01' AND o.purchase_date < '2028-01-01'")).toBe(true);
    expect(hasUnexpectedYearUpperBound(q, "SELECT 1 WHERE DATE '2028-01-01' > o.purchase_date")).toBe(true);
    expect(hasUnexpectedYearUpperBound(q, "SELECT 1 WHERE EXTRACT(YEAR FROM o.purchase_date) = 2027")).toBe(true);
    expect(hasUnexpectedYearUpperBound(q, "SELECT 1 WHERE o.purchase_date >= '2027-01-01'")).toBe(false);
  });
  it("does not reject an explicitly bounded or single-year request", () => {
    const sql = "SELECT 1 WHERE purchase_date >= '2027-01-01' AND purchase_date < '2029-01-01'";
    expect(hasUnexpectedYearUpperBound("Đơn từ năm 2027 đến năm 2028", sql)).toBe(false);
    expect(hasUnexpectedYearUpperBound("Đơn năm 2027", sql)).toBe(false);
    expect(hasUnexpectedYearUpperBound("Compute baseline from 2026-08-01 to 2026-08-31", sql)).toBe(false);
    expect(hasUnexpectedYearUpperBound("Orders from year 2027 to 2028", sql)).toBe(false);
  });
});

describe("parseTimeRangeClarification", () => {
  const options = ["2026-04-01/2026-07-01", "2026-07-01/2026-10-01"];

  it("matches exact offered options without flagging as large", () => {
    expect(parseTimeRangeClarification("2026-07-01/2026-10-01", options)).toEqual({
      kind: "option",
      value: "2026-07-01/2026-10-01",
      isLarge: false,
    });
  });

  it.each([
    ["cả năm 2026", "2026-01-01/2027-01-01", true],
    ["toàn bộ năm 2026", "2026-01-01/2027-01-01", true],
    ["whole 2026", "2026-01-01/2027-01-01", true],
    ["2026", "2026-01-01/2027-01-01", true],
    ["2025-2026", "2025-01-01/2027-01-01", true],
    ["6 tháng đầu năm 2026", "2026-01-01/2026-07-01", true],
    ["H1 2026", "2026-01-01/2026-07-01", true],
    ["quý 2/2026", "2026-04-01/2026-07-01", false],
    ["tháng 8/2026", "2026-08-01/2026-09-01", false],
    ["2026-01-01 đến 2026-12-31", "2026-01-01/2027-01-01", true],
  ] as const)("parses bounded range %j -> %s (isLarge=%s)", (input, expectedValue, isLarge) => {
    expect(parseTimeRangeClarification(input, options)).toMatchObject({
      kind: "range",
      value: expectedValue,
      isLarge,
    });
  });

  it.each([
    ["từ năm 2025", ">=2025-01-01"],
    ["trước năm 2025", "<2025-01-01"],
    ["since 2025", ">=2025-01-01"],
  ] as const)("parses open-ended range %j -> %s", (input, expectedValue) => {
    expect(parseTimeRangeClarification(input, options)).toMatchObject({
      kind: "open_ended",
      value: expectedValue,
      isLarge: true,
    });
  });

  it.each(["toàn bộ dữ liệu", "tất cả", "all time"])("parses all-time phrase %j", (input) => {
    expect(parseTimeRangeClarification(input, options)).toMatchObject({
      kind: "all_time",
      value: ALL_TIME_RANGE_TOKEN,
      isLarge: true,
    });
  });

  it.each(["", "abc", "2026; DROP TABLE orders", "2026-02-30 to 2026-03-01"])(
    "rejects invalid or unsafe input %j",
    (input) => {
      expect(parseTimeRangeClarification(input, options)).toEqual({ kind: "invalid" });
    },
  );
});

describe("detectLargeQueryScope & isExplicitAllTimeRequest", () => {
  it("flags explicit wide, open-ended, and all-time requests while keeping narrow months/quarters unflagged", () => {
    expect(
      detectLargeQueryScope(
        "So sánh tổng doanh thu thuần giữa các khu vực Bắc, Trung, Nam theo tháng cả năm 2026?",
      ),
    ).toMatchObject({ kind: "wide_range" });
    expect(detectLargeQueryScope("Doanh thu thuần toàn bộ dữ liệu")).toMatchObject({
      kind: "all_time",
    });
    expect(isExplicitAllTimeRequest("Doanh thu thuần toàn bộ dữ liệu")).toBe(true);
    expect(detectLargeQueryScope("Doanh thu tháng 5 năm 2026")).toBeNull();
    expect(detectLargeQueryScope("Số đơn quý 1 năm 2026")).toBeNull();
    expect(
      detectLargeQueryScope("Doanh thu cả năm 2026?", "2026-07-01/2026-10-01"),
    ).toBeNull();
    expect(
      detectLargeQueryScope("How many orders do we have per status?", "2025-01-01/2026-10-01"),
    ).toBeNull();
    expect(
      detectLargeQueryScope("Doanh thu từ 2025-01-01 đến 2026-12-31"),
    ).toMatchObject({ kind: "wide_range" });
  });
});
