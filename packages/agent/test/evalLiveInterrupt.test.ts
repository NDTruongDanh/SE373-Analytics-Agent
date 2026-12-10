import { describe, expect, it } from "vitest";
import { interruptActionOf } from "../../../evals/run.js";

describe("interruptActionOf", () => {
  it("returns undefined when the graph finished without pausing", () => {
    expect(interruptActionOf(undefined)).toBeUndefined();
    expect(interruptActionOf([])).toBeUndefined();
  });

  it("reads the action of the ungoverned-SQL approval interrupt", () => {
    const interrupts = [{ id: "i1", value: { action: "run_ungoverned_sql", sql: "SELECT 1", reason: "x" } }];
    expect(interruptActionOf(interrupts)).toBe("run_ungoverned_sql");
  });

  it("reads the action of a clarification interrupt", () => {
    const interrupts = [{ value: { action: "clarify_then_query", pendingClarification: { field: "timeRange" } } }];
    expect(interruptActionOf(interrupts)).toBe("clarify_then_query");
  });

  it("still flags a pause whose payload has no action", () => {
    expect(interruptActionOf([{ value: "approve?" }])).toBe("unknown");
    expect(interruptActionOf([null])).toBe("unknown");
  });
});
