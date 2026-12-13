import { describe, expect, it } from "vitest";
import { matchesTopSegment, meetsMinimumWowDrop } from "../../../evals/uc10/segmentOracle.js";

describe("UC10 global anomaly segment oracle", () => {
  it("requires the first ranked region and channel, independent of their names", () => {
    const dimensions = ["customers.region_group", "channels.channel_name"];
    const rows = [
      { region_group: "Trung", channel_name: "Website", delta: -100 },
      { region_group: "Nam", channel_name: "Shopee", delta: -20 },
    ];
    expect(matchesTopSegment("customers.region_group = 'Trung' AND channels.channel_name = 'Website'", dimensions, rows)).toBe(true);
    expect(matchesTopSegment("customers.region_group = 'Nam' AND channels.channel_name = 'Shopee'", dimensions, rows)).toBe(false);
    expect(matchesTopSegment("customers.region_group = 'Trung'", dimensions, rows)).toBe(false);
    expect(matchesTopSegment("anything", dimensions, [])).toBe(false);
  });
  it("requires the documented minimum weekly drop", () => {
    expect(meetsMinimumWowDrop(-51.1, 50)).toBe(true);
    expect(meetsMinimumWowDrop(-33.7, 50)).toBe(false);
    expect(meetsMinimumWowDrop(undefined, 50)).toBe(false);
    expect(meetsMinimumWowDrop(null, 50)).toBe(false);
  });
});
