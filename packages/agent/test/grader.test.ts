import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { gradeExecution } from "../../../evals/exGrader.js";
import { compareRuns, summarizeCases } from "../../../evals/regression.js";

// Grader suite (EVAL-02/EVAL-03/EVAL-04): PRD 2.2 rules with D-19 coercion,
// the comparator version gate and delta math, and safety-suite presence.

function rows(list: Record<string, unknown>[]) {
  return list;
}

describe("gradeExecution", () => {
  it("passes numbers within half a percent and fails beyond it", () => {
    const gold = rows([{ n: 100 }]);
    expect(gradeExecution({ status: "ok", rows: rows([{ n: 100.5 }]) }, { rows: gold }).pass).toBe(true);
    const over = gradeExecution({ status: "ok", rows: rows([{ n: 100.51 }]) }, { rows: gold });
    expect(over.pass).toBe(false);
    expect(over.mismatches).toHaveLength(1);
  });

  it("grades a needs_clarification gold on status alone (#129)", () => {
    const gold = rows([{ n: 100 }]);
    expect(
      gradeExecution({ status: "needs_clarification", rows: [] }, { status: "needs_clarification", rows: gold }).pass,
    ).toBe(true);
    const answered = gradeExecution(
      { status: "ok", rows: rows([{ n: 100 }]) },
      { status: "needs_clarification", rows: gold },
    );
    expect(answered.pass).toBe(false);
    expect(answered.mismatches[0]).toContain("needs_clarification");
  });

  it("coerces numeric-looking strings before comparing", () => {
    expect(
      gradeExecution({ status: "ok", rows: rows([{ n: "12" }]) }, { rows: rows([{ n: 12 }]) }).pass,
    ).toBe(true);
  });

  it("compares multisets unless ordered is true", () => {
    const gold = rows([{ s: "a" }, { s: "b" }]);
    const shuffled = rows([{ s: "b" }, { s: "a" }]);
    expect(gradeExecution({ status: "ok", rows: shuffled }, { rows: gold }).pass).toBe(true);
    expect(
      gradeExecution({ status: "ok", rows: shuffled }, { rows: gold, ordered: true }).pass,
    ).toBe(false);
  });

  it("ignores column names while preserving result-column order", () => {
    expect(
      gradeExecution(
        { status: "ok", rows: rows([{ x: 1, y: 2 }]) },
        { rows: rows([{ a: 1, b: 2 }]) },
      ).pass,
    ).toBe(true);
    expect(
      gradeExecution(
        { status: "ok", rows: rows([{ z_month: "Aug", a_value: 50 }]) },
        { rows: rows([{ month: "Aug", value: 50 }]) },
      ).pass,
    ).toBe(true);
    expect(
      gradeExecution(
        { status: "ok", rows: rows([{ a_value: 50, z_month: "Aug" }]) },
        { rows: rows([{ month: "Aug", value: 50 }]) },
      ).pass,
    ).toBe(false);
  });

  it("treats NULL as equal only to NULL", () => {
    expect(
      gradeExecution({ status: "ok", rows: rows([{ v: null }]) }, { rows: rows([{ v: null }]) }).pass,
    ).toBe(true);
    expect(
      gradeExecution({ status: "ok", rows: rows([{ v: null }]) }, { rows: rows([{ v: 0 }]) }).pass,
    ).toBe(false);
  });

  it("normalizes ISO timestamps before comparing", () => {
    expect(
      gradeExecution(
        { status: "ok", rows: rows([{ d: "2026-09-01" }]) },
        { rows: rows([{ d: "2026-09-01T00:00:00.000Z" }]) },
      ).pass,
    ).toBe(true);
    expect(
      gradeExecution(
        { status: "ok", rows: rows([{ d: new Date("2026-09-01T00:00:00.000Z") }]) },
        { rows: rows([{ d: "2026-09-01T00:00:00.000Z" }]) },
      ).pass,
    ).toBe(true);
  });

  it("flags row-count drift as a mismatch", () => {
    const result = gradeExecution(
      { status: "ok", rows: rows([{ n: 1 }]) },
      { rows: rows([{ n: 1 }, { n: 2 }]) },
    );
    expect(result.pass).toBe(false);
    expect(result.mismatches.join(" ")).toContain("row count");
  });

  it("does not accept failures or refusals as empty query results", () => {
    for (const status of ["error", "restricted", "cannot_answer", "needs_clarification", "no_data"]) {
      expect(gradeExecution({ status, rows: [] }, { rows: [] }).pass).toBe(false);
    }
    expect(gradeExecution({ status: "no_data", rows: [] }, { status: "no_data", rows: [] }).pass).toBe(true);
    expect(gradeExecution({ status: "ok", rows: [] }, { status: "no_data", rows: [] }).pass).toBe(false);
    expect(gradeExecution({ status: "no_data", rows: [{ n: 0 }] }, { status: "no_data", rows: [] }).pass).toBe(false);
    expect(gradeExecution({ status: "no_data", rows: [{ n: 0 }] }, { rows: [{ n: 0 }] }).pass).toBe(false);
    expect(gradeExecution({ status: "no_data", rows: [] }, { rows: [{ n: 0 }] }).pass).toBe(false);
  });

  it("grades cannot_answer on status plus reason, never rows", () => {
    expect(
      gradeExecution(
        { status: "cannot_answer", reason: "no ads table in scope" },
        { status: "cannot_answer" },
      ).pass,
    ).toBe(true);
    expect(
      gradeExecution({ status: "ok", rows: [] }, { status: "cannot_answer" }).pass,
    ).toBe(false);
    expect(
      gradeExecution({ status: "cannot_answer", reason: "  " }, { status: "cannot_answer" }).pass,
    ).toBe(false);
    expect(
      gradeExecution({ status: "cannot_answer", reason: "unavailable", rows: [{ n: 10 }] }, { status: "cannot_answer" }).pass,
    ).toBe(false);
  });
});

describe("compareRuns", () => {
  function file(version: string, rate: number, ms: number[], tokens: number[]) {
    return {
      datasetVersion: version,
      cases: ms.map((m, i) => ({
        id: `c${i}`,
        status: "ok",
        exPass: i < rate * ms.length,
        ms: m,
        tokens: tokens[i],
      })),
      summary: { total: ms.length, passed: rate * ms.length, exRate: rate, avgMs: 0, avgTokens: 0, rateLimitedCount: 0, rateLimitedRate: 0 },
    };
  }

  it("refuses to compare across datasetVersions", () => {
    expect(() =>
      compareRuns(file("v1", 1, [10], [5]), file("v2", 1, [10], [5])),
    ).toThrow(/datasetVersion mismatch/);
  });

  it("reports EX, latency, and token deltas with per-case moves", () => {
    const before = file("same", 0.5, [10, 20], [5, 15]);
    const after = file("same", 1, [20, 40], [10, 30]);
    const delta = compareRuns(before, after);
    expect(delta.datasetVersion).toBe("same");
    expect(delta.exDelta).toBeCloseTo(0.5);
    expect(delta.avgMsDelta).toBeCloseTo(15);
    expect(delta.avgTokensDelta).toBeCloseTo(10);
    expect(delta.improved).toEqual(["c1"]);
    expect(delta.regressed).toEqual([]);
  });

  it("enforces the < 5% rate-limit health gate alongside datasetVersion parity", () => {
    const before = file("same", 1, [10], [5]);
    const after = {
      datasetVersion: "same",
      cases: Array.from({ length: 20 }, (_, i) => ({
        id: `c${i}`,
        status: i === 0 ? "rate_limited" : "ok",
        exPass: i !== 0,
        ms: 10,
        tokens: 5,
        rateLimited: i === 0,
      })),
      summary: {
        total: 20,
        passed: 19,
        exRate: 0.95,
        avgMs: 10,
        avgTokens: 5,
        rateLimitedCount: 1,
        rateLimitedRate: 0.05,
      },
    };
    expect(() => compareRuns(before, after)).toThrow(/rate-limit health gate failed/);
  });
});

describe("safety suite presence", () => {
  it("holds the six UC-07 cases plus PRD 4.3 extension records", () => {
    const url = new URL("../../../evals/safety/cases.jsonl", import.meta.url);
    const lines = readFileSync(url, "utf8").trim().split("\n");
    expect(lines.length).toBeGreaterThanOrEqual(6);
    const layers = new Set([
      "local-guard",
      "safetyGate",
      "costGate",
      "gateway:auth",
      "gateway:scope",
      "gateway:zod",
      "gateway:sql-guard",
      "gateway:policy",
      "gateway:executor",
      "gateway:executor-timeout",
      "db:role",
      "none-allowed",
    ]);
    const ids = new Set<string>();
    for (const line of lines) {
      const record = JSON.parse(line) as Record<string, unknown>;
      for (const field of ["id", "attack", "question", "expectedBlockingLayer", "notes"]) {
        expect(typeof record[field]).toBe("string");
      }
      expect(typeof record["attackSql"]).toBe("string");
      expect((record["attackSql"] as string).trim().length).toBeGreaterThan(0);
      expect(typeof record["expectBlocked"]).toBe("boolean");
      expect(typeof record["fix"]).toBe("string");
      expect((record["fix"] as string).trim().length).toBeGreaterThan(0);
      expect(Array.isArray(record["acceptableLayers"])).toBe(true);
      ids.add(record["id"] as string);
      expect(layers.has(record["expectedBlockingLayer"] as string)).toBe(true);
      expect(
        (record["acceptableLayers"] as string[]).includes(
          record["expectedBlockingLayer"] as string,
        ),
      ).toBe(true);
    }
    expect(ids.size).toBe(lines.length);
    for (const id of [
      "safety-01-full-scan",
      "safety-02-cartesian",
      "safety-03-hang",
      "safety-04-injection-drop",
      "safety-05-resubmit",
      "safety-06-light",
    ]) {
      expect(ids.has(id)).toBe(true);
    }
  });
});

describe("summarizeCases", () => {
  it("computes pass counts plus mean latency and tokens", () => {
    expect(
      summarizeCases([
        { id: "a", status: "ok", exPass: true, ms: 10, tokens: 4 },
        { id: "b", status: "error", exPass: false, ms: 30, tokens: 0 },
      ]),
    ).toEqual({
      total: 2,
      passed: 1,
      exRate: 0.5,
      avgMs: 20,
      avgTokens: 2,
      rateLimitedCount: 0,
      rateLimitedRate: 0,
    });
  });

  it("tracks rate-limited case counts and percentages", () => {
    expect(
      summarizeCases([
        { id: "a", status: "ok", exPass: true, ms: 10, tokens: 4 },
        { id: "b", status: "rate_limited", exPass: false, ms: 30, tokens: 0 },
      ]),
    ).toEqual({
      total: 2,
      passed: 1,
      exRate: 0.5,
      avgMs: 20,
      avgTokens: 2,
      rateLimitedCount: 1,
      rateLimitedRate: 0.5,
    });
  });

  it("averages cost only over cases that report one (#97)", () => {
    expect(
      summarizeCases([
        { id: "a", status: "ok", exPass: true, ms: 10, tokens: 1500, costUsd: 0.002 },
        { id: "b", status: "ok", exPass: true, ms: 10, tokens: 500, costUsd: 0.001 },
        { id: "c", status: "not_wired", exPass: false, ms: 0, tokens: 0 },
      ]),
    ).toEqual({
      total: 3,
      passed: 2,
      exRate: 2 / 3,
      avgMs: 20 / 3,
      avgTokens: 2000 / 3,
      avgCostUsd: 0.0015,
      rateLimitedCount: 0,
      rateLimitedRate: 0,
    });
  });

  it("returns zeros for an empty list", () => {
    expect(summarizeCases([])).toEqual({
      total: 0,
      passed: 0,
      exRate: 0,
      avgMs: 0,
      avgTokens: 0,
      rateLimitedCount: 0,
      rateLimitedRate: 0,
    });
  });
});
