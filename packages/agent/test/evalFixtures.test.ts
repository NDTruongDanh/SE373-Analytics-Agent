// Eval fixture routing (#96): every committed UC fixture loads through the
// loader that matches its schema. UC-09 gateway records live in
// GATEWAY_CASES_FILE (never `cases.jsonl`), benchmark `cases.jsonl` files
// (UC-01) go through the EX loader, and the DB-free suites keep their own
// graders. Pure file reads, no DB or gateway.
//
// Imports the eval entry from source, same precedent as evalGuard.test.ts.
import { describe, expect, it } from "vitest";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  GATEWAY_CASES_FILE,
  isPureUc,
  loadGatewayCases,
  loadUcCases,
  runEval,
  gradeTimeClarification,
} from "../../../evals/run.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const ucDirs = readdirSync(path.join(repoRoot, "evals"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && /^uc\d+$/.test(entry.name))
  .map((entry) => entry.name);

describe("eval fixture routing (#96)", () => {
  it("loads the UC-01 benchmark cases.jsonl as EX cases", () => {
    const cases = loadUcCases(repoRoot, "uc01");
    expect(cases.length).toBeGreaterThanOrEqual(30);
    expect(cases.every((c) => typeof c.goldSql === "string")).toBe(true);
  });

  it("covers the expanded UC-01 benchmark without mixing fixture versions", () => {
    const cases = loadUcCases(repoRoot, "uc01");
    const additions = cases.filter((c) => /^uc01-(3[1-9]|4[0-5])$/.test(c.id));
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    expect(cases).toHaveLength(45);
    expect(additions).toHaveLength(15);
    expect(new Set(cases.map((c) => c.datasetVersion)).size).toBe(1);
    expect(additions.filter((c) => c.difficulty === "medium")).toHaveLength(7);
    expect(additions.filter((c) => c.difficulty === "hard")).toHaveLength(8);
    expect(additions.filter((c) => c.tags?.includes("kpi")).length).toBeGreaterThanOrEqual(5);
    expect(additions.some((c) => (c.goldSql?.match(/\bJOIN\b/gi) ?? []).length >= 2)).toBe(true);
    expect(additions.some((c) => /\bGROUP\s+BY\b/i.test(c.goldSql ?? ""))).toBe(true);
    expect(additions.some((c) => /\bOVER\s*\(/i.test(c.goldSql ?? ""))).toBe(true);
    expect(additions.every((c) => (c.goldRows?.length ?? 0) > 0)).toBe(true);
  });

  it("classifies environment failures separately from cases needing review", async () => {
    const cases = ["pass", "blocked", "review"].map((id) => ({
      id, question: id, datasetVersion: "test", goldRows: [{ n: 1 }],
    }));
    const result = await runEval(cases, async (c) => ({
      status: c.id === "pass" ? "ok" : "error",
      rows: c.id === "pass" ? [{ n: 1 }] : [],
      reason: c.id === "blocked" ? "connect ECONNREFUSED" : "unclassified failure",
      ms: 1, tokens: 1,
    }));
    expect(result.cases.map((c) => c.classification)).toEqual(["PASS", "BLOCKED", "REVIEW"]);
    expect(result.summary).toMatchObject({ blockedCount: 1, reviewCount: 1, scoredCount: 2, scoredExRate: 0.5 });
  });

  it("requires an expected restricted outcome without returned rows", async () => {
    const cases = [{ id: "restricted-example", question: "protected field", datasetVersion: "test", tags: ["expected_restricted"], goldRows: [] }];
    const result = await runEval(cases, async () => ({ status: "restricted", rows: [], reason: "protected field", ms: 1, tokens: 1 }));
    expect(result.cases[0]).toMatchObject({ exPass: true, classification: "PASS" });
    const wrong = await runEval(cases, async () => ({ status: "restricted", rows: [{ n: 0 }], reason: "protected field", ms: 1, tokens: 1 }));
    expect(wrong.cases[0]).toMatchObject({ exPass: false, classification: "REVIEW" });
  });

  it("accepts no_data only when the case explicitly expects it", async () => {
    const c = { id: "empty", question: "empty result", datasetVersion: "test", goldRows: [] };
    const adapter = async () => ({ status: "no_data", rows: [], ms: 1, tokens: 0 });
    expect((await runEval([c], adapter)).cases[0]?.exPass).toBe(false);
    expect((await runEval([{ ...c, expectedStatus: "no_data" }], adapter)).cases[0]?.exPass).toBe(true);
  });

  it("requires a selected range, successful resume and matching result", () => {
    const c = { id: "time", question: "time", datasetVersion: "test", clarificationRange: "2026-07-01/2026-10-01", goldRows: [{ n: 12 }] };
    const base = { status: "ok", rows: [{ n: 12 }], answerText: "12", ms: 1, tokens: 1,
      clarification: { action: "select", field: "timeRange", question: "Choose", options: [c.clarificationRange], selected: c.clarificationRange } };
    expect(gradeTimeClarification(c, base).pass).toBe(true);
    expect(gradeTimeClarification(c, { ...base, status: "no_data", rows: [] }).pass).toBe(false);
    expect(gradeTimeClarification(c, { ...base, clarification: undefined }).pass).toBe(false);
  });

  it("keeps UC-09 gateway records out of the EX loader", () => {
    const ex = loadUcCases(repoRoot, "uc09");
    expect(ex.map((c) => c.id)).toEqual(["tracer-01"]);
    const gateway = loadGatewayCases(repoRoot, "uc09");
    expect(gateway.length).toBeGreaterThanOrEqual(24);
  });

  it("no UC dir uses cases.jsonl for gateway records", () => {
    expect(GATEWAY_CASES_FILE).not.toBe("cases.jsonl");
    expect(existsSync(path.join(repoRoot, "evals", "uc09", "cases.jsonl"))).toBe(false);
  });

  it.each(ucDirs)("%s loads through its own runner without throwing", (uc) => {
    if (isPureUc(uc)) return; // graded by its own DB-free grader
    expect(() => loadUcCases(repoRoot, uc)).not.toThrow();
    if (existsSync(path.join(repoRoot, "evals", uc, GATEWAY_CASES_FILE))) {
      expect(() => loadGatewayCases(repoRoot, uc)).not.toThrow();
    }
  });
});
