import { describe, expect, it } from "vitest";
import { gradeTimeClarification, loadUcCases, runEval, timeClarificationOf, type HarnessOutcome } from "../../../evals/run.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const range = "2026-07-01/2026-10-01";
const options = ["2026-04-01/2026-07-01", range];
const paused = [{ value: { action: "clarify_then_query", pendingClarification: { field: "timeRange", question: "Chọn khoảng thời gian?", options } } }];
const clarification = timeClarificationOf(paused, range)!;
const cases = loadUcCases(root, "uc01");
const sample = cases.find((item) => item.id === "uc01-09")!;
const outcome = (changes: Partial<HarnessOutcome> = {}): HarnessOutcome => ({
  status: "ok", sql: "SELECT COUNT(*) FROM orders WHERE purchase_date >= '2026-07-01' AND purchase_date < '2026-10-01'", rows: [{ n: 114965 }], answerText: "Có 114.965 đơn hàng.", clarification, ms: 1, tokens: 0, ...changes,
});

describe("UC01 time clarification gold", () => {
  it("accepts only a real time-range interrupt that offers the selected period", () => {
    expect(clarification).toMatchObject({ action: "clarify_then_query", field: "timeRange", selected: range });
    expect(timeClarificationOf([{ value: { action: "run_ungoverned_sql" } }], range)).toBeUndefined();
    expect(timeClarificationOf([{ value: { action: "clarify_then_query", pendingClarification: { field: "metric", question: "Chọn?", options } } }], range)).toBeUndefined();
    expect(timeClarificationOf(paused, "2025-01-01/2025-04-01")).toBeUndefined();
    expect(timeClarificationOf([], range)).toBeUndefined();
  });

  it("requires clarification, successful resume, correct rows, and a grounded answer", () => {
    expect(gradeTimeClarification(sample, outcome()).pass).toBe(true);
    expect(gradeTimeClarification(sample, outcome({ clarification: undefined })).pass).toBe(false);
    expect(gradeTimeClarification(sample, outcome({ status: "interrupt_waiting" })).pass).toBe(false);
    expect(gradeTimeClarification(sample, outcome({ rows: [{ n: 1 }] })).pass).toBe(false);
    expect(gradeTimeClarification(sample, outcome({ answerText: "Không rõ kết quả." })).pass).toBe(false);
    expect(gradeTimeClarification(sample, outcome({ sql: "SELECT COUNT(*) FROM orders" })).pass).toBe(false);
  });

  it("does not pass an incorrect channel list merely because both results are zero", () => {
    const orphan = cases.find((item) => item.id === "uc01-27")!;
    const wrong = outcome({ sql: "SELECT COUNT(*) FROM orders WHERE purchase_date >= '2026-07-01' AND purchase_date < '2026-10-01' AND channel_id NOT IN ('shopee')", rows: [{ n: 0 }], answerText: "Có 0 đơn." });
    expect(gradeTimeClarification(orphan, wrong).pass).toBe(false);
  });

  it("pins all six cases to independently generated Q3 gold", () => {
    for (const id of ["uc01-09", "uc01-10", "uc01-13", "uc01-23", "uc01-26", "uc01-27"]) {
      const item = cases.find((candidate) => candidate.id === id);
      expect(item?.clarificationRange).toBe(range);
      expect(item?.tags).toContain("needs_clarification");
      expect(item?.goldSql).toContain("2026-07-01");
      expect(item?.goldSql).toContain("2026-10-01");
    }
  });
});

describe("UC01 region filter grading", () => {
  it.each(["uc01-21", "uc01-22"])("fails wrong region SQL even when its count equals gold for %s", async (id) => {
    const item = cases.find((entry) => entry.id === id)!;
    const base = { status: "ok", rows: [{ n: 0 }], ms: 1, tokens: 0 };
    const table = id === "uc01-21" ? "sellers" : "customers";
    for (const sql of [
      `SELECT COUNT(*) FROM public.${table === "sellers" ? "customers" : "sellers"} WHERE region_group = 'Tây'`,
      `SELECT COUNT(*) FROM public.${table} WHERE region_group = 'Tay'`,
      `SELECT COUNT(*) FROM public.${table} WHERE province = 'Tây'`,
      `SELECT COUNT(*) FROM public.${table} WHERE province = 'Tây' -- region_group = 'Tây'`,
      `SELECT COUNT(*) FROM public.${table} WHERE province = 'Tây' /* region_group = 'Tây' */`,
    ]) {
      const result = await runEval([item], async () => ({ ...base, sql }));
      expect(result.cases[0]?.exPass).toBe(false);
      expect(result.cases[0]?.note).toContain("SQL does not satisfy required pattern");
    }
    const result = await runEval([item], async () => ({ ...base, sql: `SELECT COUNT(*) FROM public.${table} WHERE region_group = 'Tây'` }));
    expect(result.cases[0]?.exPass).toBe(true);
  });
});