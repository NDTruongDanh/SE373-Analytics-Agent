import { describe, expect, it } from "vitest";
import { hasUnexpectedYearUpperBound } from "../src/queryExecutor/timeScope.js";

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
