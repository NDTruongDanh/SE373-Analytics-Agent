import { describe, expect, it } from "vitest";
import {
  formatStrippedDetails,
  STRIP_CLAIM_TEXT_MAX,
  STRIP_DETAILS_MAX,
} from "../../../evals/uc03/grader.js";

describe("formatStrippedDetails", () => {
  it("returns empty details and note for no stripped claims", () => {
    expect(formatStrippedDetails([], [])).toEqual({ details: [], note: "" });
  });

  it("surfaces claim text with the expected/found/reason diff", () => {
    const { details, note } = formatStrippedDetails([
      {
        claimIndex: 0,
        claim: "South led with 9,999M VND.",
        expected: "value present in query result cell within 1% tolerance",
        found: "9,999",
        reason: "number 9,999 matches no query result cell within 1% tolerance.",
      },
    ]);
    expect(details).toHaveLength(1);
    expect(details[0]).toMatchObject({
      claim: "South led with 9,999M VND.",
      expected: "value present in query result cell within 1% tolerance",
      found: "9,999",
      reason: "number 9,999 matches no query result cell within 1% tolerance.",
    });
    expect(note).toContain("South led with 9,999M VND.");
    expect(note).toContain("9,999");
    expect(note).toContain("matches no query result cell");
  });

  it("truncates long claims and redacts PII", () => {
    const long = `Liên hệ 0901234567 user@example.vn ${"x".repeat(400)}`;
    const { details } = formatStrippedDetails([
      { claimIndex: 0, claim: long, reason: "fabricated" },
    ]);
    expect(details[0]!.claim.startsWith("Liên hệ [MASKED_PHONE] [MASKED_EMAIL]")).toBe(true);
    expect(details[0]!.claim.length).toBeLessThanOrEqual(STRIP_CLAIM_TEXT_MAX + 20);
    expect(details[0]!.claim).not.toContain("0901234567");
    expect(details[0]!.claim).not.toContain("user@example.vn");
    expect(details[0]!.claim).toContain("[MASKED_PHONE]");
    expect(details[0]!.claim).toContain("[MASKED_EMAIL]");
  });

  it("caps output at five claims and appends delivered strips", () => {
    const stripped = Array.from({ length: 4 }, (_, i) => ({
      claimIndex: i,
      claim: `stripped ${i}`,
      reason: `reason ${i}`,
    }));
    const delivered = Array.from({ length: 4 }, (_, i) => ({
      claimIndex: 10 + i,
      claim: `delivered ${i}`,
      reason: `delivered reason ${i}`,
    }));
    const { details, note } = formatStrippedDetails(stripped, delivered);
    expect(details).toHaveLength(STRIP_DETAILS_MAX);
    expect(details.map((detail) => detail.claim)).toEqual([
      "stripped 0",
      "stripped 1",
      "stripped 2",
      "stripped 3",
      "delivered 0",
    ]);
    expect(note).toContain("stripped 0");
    expect(note).not.toContain("delivered 3");
  });
});
