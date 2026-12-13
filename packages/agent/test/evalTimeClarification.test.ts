import { describe, expect, it } from "vitest";
import { gradeTimeClarification, loadUcCases, runEval, timeClarificationOf, validateCase, type HarnessOutcome } from "../../../evals/run.js";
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
  it("rejects malformed region-check metadata rather than silently skipping it", () => {
    const sampleCase = cases.find((item) => item.id === "uc01-21")!;
    expect(validateCase({ ...sampleCase, requiredRegionFilter: { table: "customers; DROP", value: "Tây" } }).ok).toBe(false);
    expect(validateCase({ ...sampleCase, requiredRegionFilter: { table: "customers", value: "" } }).ok).toBe(false);
    expect(validateCase(sampleCase).ok).toBe(true);
  });
  it.each(["uc01-21", "uc01-22"])("fails wrong region SQL even when its count equals gold for %s", async (id) => {
    const item = cases.find((entry) => entry.id === id)!;
    const base = { status: "ok", rows: [{ n: 0 }], ms: 1, tokens: 0 };
    const table = id === "uc01-21" ? "sellers" : "customers";
    for (const sql of [
      `SELECT COUNT(*) FROM public.${table === "sellers" ? "customers" : "sellers"} WHERE region_group = 'Tây'`,
      `SELECT COUNT(*) FROM public.${table} WHERE region_group = 'Tây' OR TRUE`,
      `SELECT COUNT(*) FROM public.${table} WHERE NOT (region_group = 'Tây')`,
      `SELECT COUNT(*) FROM public.${table} WHERE province = 'Tây' AND EXISTS (SELECT 1 FROM public.regions WHERE region_group = 'Tây')`,
      `SELECT COUNT(*) FROM public.${table} WHERE region_group = 'Tay'`,
      `SELECT COUNT(*) FROM public.${table} WHERE province = 'Tây'`,
      `SELECT COUNT(*) FROM public.${table} WHERE province = 'Tây' -- region_group = 'Tây'`,
      `SELECT COUNT(*) FROM public.${table} WHERE province = 'Tây' /* region_group = 'Tây' */`,
    ]) {
      const result = await runEval([item], async () => ({ ...base, sql }));
      expect(result.cases[0]?.exPass).toBe(false);
      expect(result.cases[0]?.note).toContain("required conjunctive region filter");
    }
    const result = await runEval([item], async () => ({ ...base, sql: `SELECT COUNT(*) FROM public.${table} WHERE region_group = 'Tây'` }));
    expect(result.cases[0]?.exPass).toBe(true);
    const reversed = await runEval([item], async () => ({ ...base, sql: `SELECT COUNT(*) FROM public.${table} WHERE 'Tây' = region_group AND id > 0` }));
    expect(reversed.cases[0]?.exPass).toBe(true);
    const joined = await runEval([item], async () => ({ ...base, sql: `SELECT COUNT(*) FROM public.${table} x JOIN public.regions r ON x.province = r.province WHERE r.region_group = 'Tây'` }));
    expect(joined.cases[0]?.exPass).toBe(true);
  });
});
describe("UC01 unanswerable evidence", () => {
  const answers: Record<string, string> = {
    "uc01-28": "None of the requested metrics (chi phí quảng cáo) were found in the data dictionary; cannot answer without speculating.",
    "uc01-29": "None of the requested metrics (conversion_rate) were found in the data dictionary; cannot answer without speculating.",
    "uc01-30": "Không tìm thấy chỉ số ngân sách quảng cáo trong dữ liệu hiện có.",
  };
  it.each(Object.keys(answers))("requires an explanation, the missing concept, no fabricated number and zero queries for %s", async (id) => {
    const item = cases.find((entry) => entry.id === id)!;
    const answerText = answers[id]!;
    const base: HarnessOutcome = { status: "cannot_answer", rows: [], reason: answerText, answerText, runQueryCount: 0, ms: 1, tokens: 0 };
    const good = await runEval([item], async () => base);
    expect(good.cases[0]?.exPass).toBe(true);
    expect(good.cases[0]?.unanswerableChecks).toEqual({ explainsMissing: true, mentionsConcept: true, noNumericValue: true, zeroQueries: true });
    expect(JSON.stringify(good)).not.toContain(answerText);
    for (const patch of [
      { answerText: "Không tìm thấy dữ liệu.", reason: "Không tìm thấy dữ liệu." },
      { answerText: id === "uc01-28" ? "Chi phí quảng cáo là chỉ số cần xét." : id === "uc01-29" ? "Conversion rate là chỉ số cần xét." : "Ngân sách quảng cáo là chỉ số cần xét.", reason: "Có dữ liệu." },
      { answerText: `${answerText} Giá trị là 123.`, reason: `${answerText} Giá trị là 123.` },
      { answerText: `${answerText} Giá trị là một tỷ đồng.`, reason: `${answerText} Giá trị là một tỷ đồng.` },
      { runQueryCount: 1 },
      { runQueryCount: undefined },
    ]) {
      const bad = await runEval([item], async () => ({ ...base, ...patch }));
      expect(bad.cases[0]?.exPass).toBe(false);
      expect(bad.cases[0]?.note).toContain("unanswerable check failed");
    }
  });
});