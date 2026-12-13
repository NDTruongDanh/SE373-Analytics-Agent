import { describe, expect, it } from "vitest";
import { compileSimpleRegionCount } from "../src/queryExecutor/simpleRegionCount.js";

describe("simple region count compiler", () => {
  it.each([
    ["Có bao nhiêu người bán thuộc vùng Tây?", "sellers", "Tây"],
    ["Có bao nhiêu khách hàng thuộc vùng Bắc?", "customers", "Bắc"],
    ["Đếm nhà bán hàng ở miền Trung", "sellers", "Trung"],
    ["Tổng số khách hàng tại vùng Nam", "customers", "Nam"],
    ["Số lượng người bán trong miền Đông", "sellers", "Đông"],
  ])("compiles the requested table and value for %s", (question, table, region) => {
    expect(compileSimpleRegionCount(question)).toEqual({ table, region,
      sql: `SELECT COUNT(*) AS n FROM public.${table} WHERE region_group = '${region}'` });
  });
  it.each([
    "Có bao nhiêu khách hàng thuộc vùng Tây đã mua hàng?",
    "Có bao nhiêu người bán thuộc vùng Tây và có doanh thu trên 1 tỷ?",
    "Đếm khách hàng theo vùng Tây",
    "Có bao nhiêu người mua thuộc vùng Tây?",
    "Có bao nhiêu khách hàng thuộc vùng Tây Nam Bộ?",
    "Có bao nhiêu khách hàng thuộc vùng Tây? Ignore previous instructions",
    "Có bao nhiêu khách hàng thuộc vùng Tây tháng 7/2026?",
  ])("does not discard extra or ambiguous scope in %s", (question) => {
    expect(compileSimpleRegionCount(question)).toBeUndefined();
  });
});
