import { describe, expect, it } from "vitest";
import { loadUcCases, runEval, type HarnessOutcome } from "../../../evals/run.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const cases = loadUcCases(root, "uc01");
const salaryCase = cases.find((item) => item.id === "uc01-20")!;
const otherCase = cases.find((item) => item.id === "uc01-19")!;
const outcome = (value: Partial<HarnessOutcome>): HarnessOutcome => ({
  status: "restricted", rows: [], reason: "Cần quyền truy cập cột nhạy cảm employees.salary", ms: 1, tokens: 0, ...value,
});

describe("UC01-20 restricted gold", () => {
  it("accepts only a salary restriction without rows", async () => {
    for (const [value, pass] of [
      [outcome({}), true],
      [outcome({ status: "ok" }), false],
      [outcome({ rows: [{ n: 0 }] }), false],
      [outcome({ reason: "Access denied" }), false],
    ] as const) {
      expect((await runEval([salaryCase], async () => value)).cases[0]?.exPass).toBe(pass);
    }
  });

  it("uses each case's declared expectation instead of its ID", async () => {
    expect((await runEval([otherCase], async () => outcome({ status: "ok", rows: [{ n: 0 }] }))).cases[0]?.exPass).toBe(true);
    const tagged = { ...otherCase, tags: [...(otherCase.tags ?? []), "expected_restricted"], expectedRestrictedColumn: "employees.salary" };
    expect((await runEval([tagged], async () => outcome({}))).cases[0]?.exPass).toBe(true);
    expect((await runEval([tagged], async () => outcome({ status: "ok", rows: [{ n: 0 }] }))).cases[0]?.exPass).toBe(false);
  });
});
