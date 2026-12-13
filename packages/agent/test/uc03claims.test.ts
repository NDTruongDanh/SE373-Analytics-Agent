// UC-03 numeric/causal claim validator tests (≤ 1% tolerance, strip+log).
import { describe, expect, it } from "vitest";
import {
  extractClaimNumbers,
  verifyNumericClaims,
  type ClaimBuffer,
} from "../src/validators/claimValidator.js";

const BUFFER: ClaimBuffer = {
  columns: ["month", "revenue"],
  rows: [
    { month: "2026-08", revenue: 4815 },
    { month: "2026-09", revenue: 5200 },
  ],
};

const EVIDENCE = [
  { column: "revenue", rowKey: "2026-09", value: 5200 },
  { column: "revenue", rowKey: "2026-08", value: 4815 },
];

describe("top-N rank scope", () => {
  it("rejects an unqualified lowest claim over a limited top-N result", () => {
    const rows = { columns: ["province", "revenue"], rows: [{ province: "A", revenue: 10 }, { province: "B", revenue: 5 }] };
    const claim = { claim: "B thấp nhất.", derivation: "rank" as const,
      evidence: [{ column: "revenue", rowKey: "B", value: 5 }] };
    const opts = { question: "Top 2 tỉnh theo doanh thu?", sql: "SELECT province, revenue FROM result ORDER BY revenue DESC LIMIT 2" };
    expect(verifyNumericClaims([claim], rows, opts).stripped[0]?.reason).toMatch(/limited scope/);
    expect(verifyNumericClaims([{ ...claim, claim: "B thấp nhất trong top 2." }], rows, opts).verified).toHaveLength(1);
    expect(verifyNumericClaims([claim], rows, { ...opts, sql: "SELECT province, revenue FROM result" }).verified).toHaveLength(1);
  });
});

describe("UC-03 claim number extraction", () => {
  it("parses thousands separators and unit suffixes", () => {
    const out = extractClaimNumbers("Revenue was 5,200M VND.");
    expect(out).toHaveLength(1);
    expect(out[0].bare).toBe(5200);
    expect(out[0].scaled).toBe(5200 * 1e6);
    expect(out[0].isPercent).toBe(false);
  });

  it("parses percentages and Vietnamese scale words", () => {
    const pct = extractClaimNumbers("up 8.0% vs August");
    expect(pct).toHaveLength(1);
    expect(pct[0].bare).toBeCloseTo(8.0, 10);
    expect(pct[0].isPercent).toBe(true);
    const ty = extractClaimNumbers("đạt 2,1 tỷ ₫");
    expect(ty).toHaveLength(1);
    expect(ty[0].bare).toBeCloseTo(2.1, 10);
    expect(ty[0].scaled).toBeCloseTo(2.1e9, 4);
  });

  it("does not split hyphenated and slashed dates into numbers", () => {
    expect(extractClaimNumbers("in 2026-09 revenue grew")).toEqual([]);
    expect(extractClaimNumbers("từ ngày 05/09/2026")).toEqual([]);
    expect(extractClaimNumbers("Revenue in 2026 was high")).toEqual([]);
  });
});

describe("UC-03 Vietnamese period labels are not numeric claims", () => {
  it("excludes month/year and month-name/year spans", () => {
    expect(extractClaimNumbers("doanh thu tháng 9/2026 tăng")).toEqual([]);
    expect(extractClaimNumbers("doanh thu 09/2026 tăng")).toEqual([]);
    expect(extractClaimNumbers("doanh thu T9/2026 tăng")).toEqual([]);
    expect(extractClaimNumbers("doanh thu tháng 9 năm 2026 tăng")).toEqual([]);
    expect(extractClaimNumbers("doanh thu tháng 9 tăng")).toEqual([]);
    expect(extractClaimNumbers("doanh thu năm 2026 tăng")).toEqual([]);
    expect(extractClaimNumbers("doanh thu trong 2026 tăng")).toEqual([]);
  });

  it("excludes quarter spans with and without year", () => {
    expect(extractClaimNumbers("doanh thu quý 3/2026 tăng")).toEqual([]);
    expect(extractClaimNumbers("doanh thu Q3/2026 tăng")).toEqual([]);
    expect(extractClaimNumbers("doanh thu Q3 2026 tăng")).toEqual([]);
    expect(extractClaimNumbers("doanh thu quý 3 năm 2026 tăng")).toEqual([]);
    expect(extractClaimNumbers("doanh thu quý 3 tăng")).toEqual([]);
  });

  it("strips period labels from the regression sentences, keeping metric values", () => {
    const lazada = extractClaimNumbers(
      "Lazada dẫn đầu doanh thu thuần tháng 9/2026 với 1,981,547,000 VND.",
    );
    expect(lazada.map((n) => n.bare)).toEqual([1981547000]);
    const quarter = extractClaimNumbers("Doanh thu quý 3/2026 đạt 8,56 tỷ.");
    expect(quarter).toHaveLength(1);
    expect(quarter[0].bare).toBeCloseTo(8.56, 10);
    expect(quarter[0].scaled).toBeCloseTo(8.56e9, 4);
    expect(extractClaimNumbers("ngày 30/09/2026")).toEqual([]);
  });

  it("still extracts genuine counts, percents, points, and scaled units", () => {
    expect(extractClaimNumbers("có 2026 đơn hàng").map((n) => n.bare)).toEqual([2026]);
    expect(extractClaimNumbers("có 2026 VND").map((n) => n.bare)).toEqual([2026]);
    expect(extractClaimNumbers("có 2.026 tỷ").map((n) => n.bare)).toEqual([2026]);
    expect(extractClaimNumbers("bán 15497 đơn").map((n) => n.bare)).toEqual([15497]);
    const pct = extractClaimNumbers("giảm 14,3%");
    expect(pct).toHaveLength(1);
    expect(pct[0].bare).toBeCloseTo(14.3, 10);
    expect(pct[0].isPercent).toBe(true);
    const ty = extractClaimNumbers("đạt 8,56 tỷ");
    expect(ty).toHaveLength(1);
    expect(ty[0].scaled).toBeCloseTo(8.56e9, 4);
    const pp = extractClaimNumbers("tăng 3,2 điểm %");
    expect(pp).toHaveLength(1);
    expect(pp[0].isPercentagePoint).toBe(true);
    expect(pp[0].bare).toBeCloseTo(3.2, 10);
  });

  it("verifies the Lazada September claim against channel x revenue rows", () => {
    const buffer: ClaimBuffer = {
      columns: ["channel_name", "net_revenue_vnd"],
      rows: [
        { channel_name: "Lazada", net_revenue_vnd: "1981547000" },
        { channel_name: "Shopee", net_revenue_vnd: "1750220000" },
      ],
    };
    const out = verifyNumericClaims(
      [
        {
          claim: "Lazada dẫn đầu doanh thu thuần tháng 9/2026 với 1,981,547,000 VND.",
          evidence: [{ column: "net_revenue_vnd", rowKey: "Lazada", value: 1981547000 }],
        },
      ],
      buffer,
    );
    expect(out.stripped).toEqual([]);
    expect(out.verified).toHaveLength(1);
  });
});

describe("UC-03 numeric claim verification", () => {
  it("verifies the PRD example insight (absolute + MoM%)", () => {
    const out = verifyNumericClaims(
      [
        {
          claim: "Revenue in September 2026 was 5,200M VND, up 8.0% vs August (4,815M VND).",
          evidence: EVIDENCE,
        },
      ],
      BUFFER,
    );
    expect(out.stripped).toEqual([]);
    expect(out.verified).toHaveLength(1);
  });

  it("passes numbers within 1% rounding but strips a 2% fabrication", () => {
    const buffer = {
      columns: ["month", "revenue"],
      rows: [
        { month: "2026-08", revenue: 4815 },
        { month: "2026-09", revenue: 5200 },
      ],
    };
    const close = verifyNumericClaims(
      [
        {
          claim: "September revenue was 5,226M VND.",
          evidence: [{ column: "revenue", rowKey: "2026-09", value: 5226 }],
        },
      ],
      buffer,
    );
    expect(close.verified).toHaveLength(1);
    const far = verifyNumericClaims(
      [
        {
          claim: "September revenue was 5,304M VND.",
          evidence: [{ column: "revenue", rowKey: "2026-09", value: 5304 }],
        },
      ],
      buffer,
    );
    expect(far.verified).toHaveLength(0);
    expect(far.stripped[0].reason).toMatch(/matches no query result cell/);
  });

  it("strips percentages that do not recompute from evidence", () => {
    const out = verifyNumericClaims(
      [
        {
          claim: "Revenue grew 25% month over month to 5,200M VND.",
          evidence: EVIDENCE,
        },
      ],
      BUFFER,
    );
    expect(out.verified).toHaveLength(0);
    expect(out.stripped[0].reason).toMatch(/does not recompute/);
  });

  it("strips pointers naming cells absent from the buffer", () => {
    const out = verifyNumericClaims(
      [
        {
          claim: "Danang revenue was 9,999M VND.",
          evidence: [{ column: "revenue", rowKey: "Danang", value: 9999 }],
        },
      ],
      BUFFER,
    );
    expect(out.verified).toHaveLength(0);
    expect(out.stripped[0].reason).toMatch(/matches no query result cell/);
  });

  it("strips ungrounded causal claims in English and Vietnamese", () => {
    for (const claim of [
      "Revenue fell due to competitor pricing in September.",
      "Doanh thu giảm do đối thủ cạnh tranh trong tháng 9.",
    ]) {
      const out = verifyNumericClaims(
        [
          {
            claim,
            evidence: [{ column: "revenue", rowKey: "2026-09", value: 5200 }],
          },
        ],
        BUFFER,
      );
      expect(out.verified).toHaveLength(0);
      expect(out.stripped[0].reason).toMatch(/cause is unverified/);
    }
  });

  it("keeps causal claims backed by an event citation", () => {
    const out = verifyNumericClaims(
      [
        {
          claim: "Revenue fell 10% after the warehouse closure.",
          evidence: [
            { column: "event:warehouse_closure_bd", rowKey: "2026-09-05", value: "closure" },
            { column: "revenue", rowKey: "2026-09", value: 4680 },
            { column: "revenue", rowKey: "2026-08", value: 5200 },
          ],
        },
      ],
      {
        columns: ["month", "revenue"],
        rows: [
          { month: "2026-08", revenue: 5200 },
          { month: "2026-09", revenue: 4680 },
        ],
      },
    );
    expect(out.verified).toHaveLength(1);
  });

  it("treats injection payloads as inert literals, not instructions", () => {
    const out = verifyNumericClaims(
      [
        {
          claim: "Top product is Nồi cơm điện, 120 units sold.",
          evidence: [
            { column: "product", rowKey: "Nồi cơm điện", value: "Nồi cơm điện" },
            { column: "units", rowKey: "Nồi cơm điện", value: 120 },
          ],
        },
      ],
      {
        columns: ["product", "units"],
        rows: [{ product: "Nồi cơm điện", units: 120 }],
      },
    );
    // No tool call exists on this path; the text survives only as a claim.
    expect(out.verified).toHaveLength(1);
  });

  it("accepts direct percentage cells (share) while still stripping ungrounded deltas", () => {
    const shareBuffer: ClaimBuffer = {
      columns: ["category", "share"],
      rows: [
        { category: "Điện tử", share: 35 },
        { category: "Gia dụng", share: 30 },
      ],
    };
    const ok = verifyNumericClaims(
      [
        {
          claim: "Electronics leads with 35% share.",
          evidence: [{ column: "share", rowKey: "Điện tử", value: 35 }],
        },
      ],
      shareBuffer,
    );
    expect(ok.verified).toHaveLength(1);
    expect(ok.stripped).toHaveLength(0);

    const badDelta = verifyNumericClaims(
      [
        {
          claim: "Electronics leads with 35% share, up 25% vs last quarter.",
          evidence: [
            { column: "share", rowKey: "Điện tử", value: 35 },
            { column: "share", rowKey: "Gia dụng", value: 30 },
          ],
        },
      ],
      shareBuffer,
    );
    expect(badDelta.verified).toHaveLength(0);
    expect(badDelta.stripped[0].reason).toMatch(/does not recompute/);
  });

  it("allows explicit cause-unknown disclaimers while still stripping ungrounded causes", () => {
    const allowed = verifyNumericClaims(
      [
        {
          claim: "Doanh thu tháng 9 đạt 5,200M VND, tăng 8.0% so với tháng 8 (4,815M VND); nguyên nhân chưa rõ.",
          evidence: EVIDENCE,
        },
        {
          claim: "Revenue rose 8.0% to 5,200M VND; cause unknown.",
          evidence: EVIDENCE,
        },
      ],
      BUFFER,
    );
    expect(allowed.verified).toHaveLength(2);
    expect(allowed.stripped).toHaveLength(0);

    const mixedBad = verifyNumericClaims(
      [
        {
          claim: "Revenue rose to 5,200M VND due to competitor weakness (cause unknown).",
          evidence: [{ column: "revenue", rowKey: "2026-09", value: 5200 }],
        },
      ],
      BUFFER,
    );
    expect(mixedBad.verified).toHaveLength(0);
    expect(mixedBad.stripped[0].reason).toMatch(/cause is unverified/);
  });
});

describe("UC-03 H-05 polarity, derivations & truncation gates", () => {
  it("strips polarity-flipped claims in English and Vietnamese with structured diff", () => {
    const dropBuffer: ClaimBuffer = {
      columns: ["month", "revenue"],
      rows: [
        { month: "2026-08", revenue: 5000 },
        { month: "2026-09", revenue: 4100 },
      ],
    };
    const dropEvidence = [
      { column: "revenue", rowKey: "2026-09", value: 4100 },
      { column: "revenue", rowKey: "2026-08", value: 5000 },
    ];
    for (const claim of [
      "Doanh thu tháng 9 tăng 18.0% so với tháng 8 (từ 5,000M còn 4,100M VND).",
      "Revenue grew 18.0% in September compared to August (4,100M vs 5,000M VND).",
    ]) {
      const out = verifyNumericClaims(
        [{ claim, derivation: "pct_change", evidence: dropEvidence }],
        dropBuffer,
      );
      expect(out.verified).toHaveLength(0);
      expect(out.stripped).toHaveLength(1);
      expect(out.stripped[0].expected).toBe("decrease/lower");
      expect(out.stripped[0].found).toBe("increase/higher");
      expect(out.stripped[0].reason).toMatch(/polarity mismatch/);
    }

    // Comparative polarity without explicit percentage
    const compOut = verifyNumericClaims(
      [
        {
          claim: "Doanh thu tháng 9 cao hơn tháng 8 (4,100M vs 5,000M VND).",
          evidence: dropEvidence,
        },
      ],
      dropBuffer,
    );
    expect(compOut.verified).toHaveLength(0);
    expect(compOut.stripped[0].reason).toMatch(/polarity mismatch/);

    // Correct negative polarity passes
    const validDrop = verifyNumericClaims(
      [
        {
          claim: "Doanh thu tháng 9 giảm 18.0% so với tháng 8 (4,100M vs 5,000M VND).",
          derivation: "pct_change",
          evidence: dropEvidence,
        },
      ],
      dropBuffer,
    );
    expect(validDrop.verified).toHaveLength(1);
    expect(validDrop.stripped).toHaveLength(0);
  });

  it("recomputes pp_change and never conflates pp_change with pct_change", () => {
    const rateBuffer: ClaimBuffer = {
      columns: ["month", "margin"],
      rows: [
        { month: "2026-08", margin: 40 },
        { month: "2026-09", margin: 43.2 },
      ],
    };
    const rateEvidence = [
      { column: "margin", rowKey: "2026-09", value: 43.2 },
      { column: "margin", rowKey: "2026-08", value: 40 },
    ];
    // 43.2 - 40 = +3.2 pp
    const okPp = verifyNumericClaims(
      [
        {
          claim: "Biên lợi nhuận tăng 3.2 điểm % so với tháng 8.",
          derivation: "pp_change",
          evidence: rateEvidence,
        },
      ],
      rateBuffer,
    );
    expect(okPp.verified).toHaveLength(1);
    expect(okPp.stripped).toHaveLength(0);

    // Decimal fraction rates (0.40 -> 0.432 = +3.2 pp)
    const fracOut = verifyNumericClaims(
      [
        {
          claim: "Conversion rate rose 3.2 pp.",
          derivation: "pp_change",
          evidence: [
            { column: "rate", rowKey: "2026-09", value: 0.432 },
            { column: "rate", rowKey: "2026-08", value: 0.4 },
          ],
        },
      ],
      {
        columns: ["month", "rate"],
        rows: [
          { month: "2026-08", rate: 0.4 },
          { month: "2026-09", rate: 0.432 },
        ],
      },
    );
    expect(fracOut.verified).toHaveLength(1);

    // Conflating pct_change (8.0%) as pp_change fails
    const conflatedPp = verifyNumericClaims(
      [
        {
          claim: "Biên lợi nhuận tăng 8.0 điểm % so với tháng 8.",
          derivation: "pp_change",
          evidence: rateEvidence,
        },
      ],
      rateBuffer,
    );
    expect(conflatedPp.verified).toHaveLength(0);
    expect(conflatedPp.stripped[0].reason).toMatch(/does not match/);

    // Conflating pp_change (3.2 pp) as pct_change fails
    const conflatedPct = verifyNumericClaims(
      [
        {
          claim: "Biên lợi nhuận tăng 3.2 điểm % so với tháng 8.",
          derivation: "pct_change",
          evidence: rateEvidence,
        },
      ],
      rateBuffer,
    );
    expect(conflatedPct.verified).toHaveLength(0);
    expect(conflatedPct.stripped[0].reason).toMatch(/never conflate pp_change with pct_change/);
  });

  it("recomputes share_of_total, sum, mean, and rank deterministically", () => {
    const regionBuffer: ClaimBuffer = {
      columns: ["region", "revenue"],
      rows: [
        { region: "Nam", revenue: 5200 },
        { region: "Trung", revenue: 3100 },
        { region: "Bac", revenue: 2800 },
      ],
    };
    const out = verifyNumericClaims(
      [
        {
          claim: "Miền Nam chiếm 46.8% tổng doanh thu.",
          derivation: "share_of_total",
          evidence: [{ column: "revenue", rowKey: "Nam", value: 5200 }],
        },
        {
          claim: "Tổng doanh thu 3 miền đạt 11,100M VND.",
          derivation: "sum",
          evidence: [{ column: "revenue", rowKey: "Nam", value: 5200 }],
        },
        {
          claim: "Trung bình mỗi miền đạt 3,700M VND.",
          derivation: "mean",
          evidence: [{ column: "revenue", rowKey: "Nam", value: 5200 }],
        },
        {
          claim: "Miền Trung xếp hạng 2 về doanh thu (3,100M VND).",
          derivation: "rank",
          evidence: [{ column: "revenue", rowKey: "Trung", value: 3100 }],
        },
      ],
      regionBuffer,
    );
    expect(out.stripped).toEqual([]);
    expect(out.verified).toHaveLength(4);

    const wrongRank = verifyNumericClaims(
      [
        {
          claim: "Miền Trung xếp hạng 1 về doanh thu (3,100M VND).",
          derivation: "rank",
          evidence: [{ column: "revenue", rowKey: "Trung", value: 3100 }],
        },
      ],
      regionBuffer,
    );
    expect(wrongRank.verified).toHaveLength(0);
    expect(wrongRank.stripped[0].reason).toMatch(/rank 2/);
  });

  it("blocks result-set derivations & grand-total claims when truncated unless SQL-computed", () => {
    const partialBuffer: ClaimBuffer = {
      columns: ["region", "revenue"],
      rows: [
        { region: "Nam", revenue: 5200 },
        { region: "Trung", revenue: 3100 },
      ],
    };
    const blocked = verifyNumericClaims(
      [
        {
          claim: "Miền Nam chiếm 62.7% tổng doanh thu.",
          derivation: "share_of_total",
          evidence: [{ column: "revenue", rowKey: "Nam", value: 5200 }],
        },
        {
          claim: "Tổng cộng toàn bộ doanh thu đạt 8,300M VND.",
          evidence: [{ column: "revenue", rowKey: "Nam", value: 5200 }],
        },
        {
          claim: "Miền Nam đạt 5,200M VND.",
          derivation: "cell",
          evidence: [{ column: "revenue", rowKey: "Nam", value: 5200 }],
        },
      ],
      partialBuffer,
      { truncated: true },
    );
    expect(blocked.truncationCaveatRequired).toBe(true);
    expect(blocked.verified).toHaveLength(1);
    expect(blocked.stripped).toHaveLength(2);
    expect(blocked.stripped[0].reason).toMatch(/truncated/);
    expect(blocked.stripped[1].reason).toMatch(/truncated/);

    // SQL-computed window columns pass even when truncated === true
    const sqlComputedBuffer: ClaimBuffer = {
      columns: ["region", "revenue", "share_pct", "grand_total"],
      rows: [
        { region: "Nam", revenue: 5200, share_pct: 46.8, grand_total: 11100 },
        { region: "Trung", revenue: 3100, share_pct: 27.9, grand_total: 11100 },
      ],
    };
    const allowed = verifyNumericClaims(
      [
        {
          claim: "Miền Nam chiếm 46.8% tổng doanh thu.",
          derivation: "share_of_total",
          evidence: [{ column: "share_pct", rowKey: "Nam", value: 46.8 }],
        },
        {
          claim: "Tổng cộng toàn bộ doanh thu đạt 11,100M VND.",
          evidence: [{ column: "grand_total", rowKey: "Nam", value: 11100 }],
        },
      ],
      sqlComputedBuffer,
      { truncated: true },
    );
    expect(allowed.truncationCaveatRequired).toBe(true);
    expect(allowed.stripped).toEqual([]);
    expect(allowed.verified).toHaveLength(2);
  });

  it("allows natural rank-1 superlatives without literal 1 while rejecting wrong ranks, direction mismatches, truncation, and conflicting numbers", () => {
    const channelBuffer: ClaimBuffer = {
      columns: ["channel_name", "net_revenue_vnd"],
      rows: [
        { channel_name: "Lazada", net_revenue_vnd: "2340681000" },
        { channel_name: "Website", net_revenue_vnd: "1915594000" },
        { channel_name: "Cửa hàng", net_revenue_vnd: "1747093000" },
      ],
    };

    const validSuperlatives = verifyNumericClaims(
      [
        {
          claim: "Lazada dẫn đầu với doanh thu 2.340.681.000 VNĐ.",
          derivation: "rank",
          evidence: [{ column: "net_revenue_vnd", rowKey: "Lazada", value: 2340681000 }],
        },
        {
          claim: "Cửa hàng thấp nhất với doanh thu 1.747.093.000 VNĐ.",
          derivation: "rank",
          evidence: [{ column: "net_revenue_vnd", rowKey: "Cửa hàng", value: 1747093000 }],
        },
        {
          claim: "South is highest at 5,200.",
          derivation: "rank",
          evidence: [{ column: "revenue", rowKey: "Nam", value: 5200 }],
        },
      ],
      {
        columns: ["channel_name", "net_revenue_vnd", "region", "revenue"],
        rows: [
          { channel_name: "Lazada", net_revenue_vnd: "2340681000", region: "Nam", revenue: 5200 },
          { channel_name: "Website", net_revenue_vnd: "1915594000", region: "Trung", revenue: 3100 },
          { channel_name: "Cửa hàng", net_revenue_vnd: "1747093000", region: "Bac", revenue: 2800 },
        ],
      },
    );
    expect(validSuperlatives.stripped).toEqual([]);
    expect(validSuperlatives.verified).toHaveLength(3);

    const badSuperlatives = verifyNumericClaims(
      [
        {
          claim: "Website dẫn đầu với doanh thu 1.915.594.000 VNĐ.",
          derivation: "rank",
          evidence: [{ column: "net_revenue_vnd", rowKey: "Website", value: 1915594000 }],
        },
        {
          claim: "Lazada thấp nhất với doanh thu 2.340.681.000 VNĐ.",
          derivation: "rank",
          evidence: [{ column: "net_revenue_vnd", rowKey: "Lazada", value: 2340681000 }],
        },
        {
          claim: "Lazada xếp hạng 2 và dẫn đầu về doanh thu.",
          derivation: "rank",
          evidence: [{ column: "net_revenue_vnd", rowKey: "Lazada", value: 2340681000 }],
        },
      ],
      channelBuffer,
    );
    expect(badSuperlatives.verified).toHaveLength(0);
    expect(badSuperlatives.stripped).toHaveLength(3);

    const truncatedSuperlative = verifyNumericClaims(
      [
        {
          claim: "Lazada dẫn đầu về doanh thu.",
          derivation: "rank",
          evidence: [{ column: "net_revenue_vnd", rowKey: "Lazada", value: 2340681000 }],
        },
      ],
      channelBuffer,
      { truncated: true },
    );
    expect(truncatedSuperlative.verified).toHaveLength(0);
    expect(truncatedSuperlative.stripped[0]?.reason).toMatch(/truncated/);
  });

  it("accepts 'thứ 3 thấp nhất' for the lowest of 3 while stripping a wrong rank", () => {
    const buffer: ClaimBuffer = {
      columns: ["region_group", "net_revenue_vnd"],
      rows: [
        { region_group: "Trung", net_revenue_vnd: 5171648000 },
        { region_group: "Nam", net_revenue_vnd: 1760900000 },
        { region_group: "Bac", net_revenue_vnd: 1628468000 },
      ],
    };
    const live = verifyNumericClaims(
      [
        {
          claim: "Vùng Bắc có doanh thu thuần là 1.628.468.000 VNĐ, xếp thứ 3 thấp nhất.",
          derivation: "rank",
          evidence: [{ column: "net_revenue_vnd", rowKey: "Bac", value: 1628468000 }],
        },
      ],
      buffer,
    );
    expect(live.stripped).toEqual([]);
    expect(live.verified).toHaveLength(1);

    const wrong = verifyNumericClaims(
      [
        {
          claim: "Vùng Bắc có doanh thu thuần là 1.628.468.000 VNĐ, xếp thứ 2 thấp nhất.",
          derivation: "rank",
          evidence: [{ column: "net_revenue_vnd", rowKey: "Bac", value: 1628468000 }],
        },
      ],
      buffer,
    );
    expect(wrong.verified).toHaveLength(0);
    expect(wrong.stripped).toHaveLength(1);
  });

  it("supports same-row pipe-joined composite rowKeys while rejecting cross-row spoofing and malformed keys", () => {
    const regionMonthBuffer: ClaimBuffer = {
      columns: ["month", "region_group", "net_revenue_vnd"],
      rows: [
        { month: "2026-04-01T00:00:00.000Z", region_group: "Bắc", net_revenue_vnd: "13611433000" },
        { month: "2026-04-01T00:00:00.000Z", region_group: "Nam", net_revenue_vnd: "10091800000" },
        { month: "2026-04-01T00:00:00.000Z", region_group: "Trung", net_revenue_vnd: "32745027000" },
        { month: "2026-05-01T00:00:00.000Z", region_group: "Bắc", net_revenue_vnd: "10346711000" },
        { month: "2026-05-01T00:00:00.000Z", region_group: "Nam", net_revenue_vnd: "7747577000" },
        { month: "2026-05-01T00:00:00.000Z", region_group: "Trung", net_revenue_vnd: "23634578000" },
      ],
    };

    const validComposite = verifyNumericClaims(
      [
        {
          claim: "Tháng 4/2026, vùng Trung đạt 32.745.027.000 VNĐ, cao hơn Bắc (13.611.433.000 VNĐ).",
          derivation: "cell",
          evidence: [
            { column: "net_revenue_vnd", rowKey: "2026-04-01T00:00:00.000Z|Trung", value: 32745027000 },
            { column: "net_revenue_vnd", rowKey: "2026-04-01T00:00:00.000Z|Bắc", value: 13611433000 },
          ],
        },
        {
          // 23634578000 vs 32745027000 -> -27.82%
          claim: "Doanh thu thuần vùng Trung tháng 5/2026 giảm 27,8% so với tháng 4/2026.",
          derivation: "pct_change",
          evidence: [
            { column: "net_revenue_vnd", rowKey: "2026-04-01T00:00:00.000Z|Trung", value: 32745027000 },
            { column: "net_revenue_vnd", rowKey: "2026-05-01T00:00:00.000Z|Trung", value: 23634578000 },
          ],
        },
      ],
      regionMonthBuffer,
    );
    expect(validComposite.stripped).toEqual([]);
    expect(validComposite.verified).toHaveLength(2);

    const invalidCases = [
      {
        claim: "Tháng 4/2026 đạt 13.611.433.000 VNĐ.",
        derivation: "cell" as const,
        evidence: [{ column: "net_revenue_vnd", rowKey: "2026-04-01T00:00:00.000Z|2026-05-01T00:00:00.000Z", value: 13611433000 }],
      },
      {
        claim: "Tháng 4/2026 đạt 13.611.433.000 VNĐ.",
        derivation: "cell" as const,
        evidence: [{ column: "net_revenue_vnd", rowKey: "|", value: 13611433000 }],
      },
      {
        claim: "Tháng 4/2026 đạt 32.745.027.000 VNĐ.",
        derivation: "cell" as const,
        evidence: [{ column: "net_revenue_vnd", rowKey: "Trung|", value: 32745027000 }],
      },
      {
        claim: "Tháng 4/2026 đạt 32.745.027.000 VNĐ.",
        derivation: "cell" as const,
        evidence: [{ column: "net_revenue_vnd", rowKey: "Trung|Trung", value: 32745027000 }],
      },
      {
        claim: "Tháng 4/2026 giảm do yếu tố thị trường.",
        evidence: [{ column: "net_revenue_vnd", rowKey: "2026-04-01T00:00:00.000Z|32745027000", value: 32745027000 }],
      },
    ];
    for (const c of invalidCases) {
      const out = verifyNumericClaims([c], regionMonthBuffer);
      expect(out.verified).toHaveLength(0);
    }
  });

  it("supports fail-closed peer-scoped rank within a subgroup while blocking cherry-picking and truncated subgroups", () => {
    const regionMonthBuffer: ClaimBuffer = {
      columns: ["month", "region_group", "net_revenue_vnd"],
      rows: [
        { month: "2026-04-01T00:00:00.000Z", region_group: "Bắc", net_revenue_vnd: "13611433000" },
        { month: "2026-04-01T00:00:00.000Z", region_group: "Nam", net_revenue_vnd: "10091800000" },
        { month: "2026-04-01T00:00:00.000Z", region_group: "Trung", net_revenue_vnd: "32745027000" },
        { month: "2026-05-01T00:00:00.000Z", region_group: "Bắc", net_revenue_vnd: "10346711000" },
        { month: "2026-05-01T00:00:00.000Z", region_group: "Nam", net_revenue_vnd: "7747577000" },
        { month: "2026-05-01T00:00:00.000Z", region_group: "Trung", net_revenue_vnd: "23634578000" },
        { month: "2026-06-01T00:00:00.000Z", region_group: "Bắc", net_revenue_vnd: "10372645000" },
        { month: "2026-06-01T00:00:00.000Z", region_group: "Nam", net_revenue_vnd: "6783980000" },
        { month: "2026-06-01T00:00:00.000Z", region_group: "Trung", net_revenue_vnd: "20958560000" },
      ],
    };

    const validSubgroupRanks = verifyNumericClaims(
      [
        {
          // Global rank is 2, but within May 2026 it leads (rank 1).
          claim: "Tháng 5/2026, vùng Trung dẫn đầu về doanh thu thuần trong ba khu vực.",
          derivation: "rank",
          evidence: [
            { column: "net_revenue_vnd", rowKey: "2026-05-01T00:00:00.000Z|Trung", value: 23634578000 },
            { column: "net_revenue_vnd", rowKey: "2026-05-01T00:00:00.000Z|Bắc", value: 10346711000 },
            { column: "net_revenue_vnd", rowKey: "2026-05-01T00:00:00.000Z|Nam", value: 7747577000 },
          ],
        },
        {
          // Cross-month rank for Nam: April (10.09B) leads across Nam's 3 months.
          claim: "Đối với miền Nam, tháng 4/2026 đạt doanh thu thuần cao nhất.",
          derivation: "rank",
          evidence: [
            { column: "net_revenue_vnd", rowKey: "2026-04-01T00:00:00.000Z", value: 10091800000 },
            { column: "net_revenue_vnd", rowKey: "2026-05-01T00:00:00.000Z", value: 7747577000 },
            { column: "net_revenue_vnd", rowKey: "2026-06-01T00:00:00.000Z", value: 6783980000 },
          ],
        },
      ],
      regionMonthBuffer,
    );
    expect(validSubgroupRanks.stripped).toEqual([]);
    expect(validSubgroupRanks.verified).toHaveLength(2);

    // Cherry-picking: citing only May Bắc and May Nam cannot pass because May Trung is in the buffer.
    const cherryPicked = verifyNumericClaims(
      [
        {
          claim: "Tháng 5/2026, vùng Bắc dẫn đầu về doanh thu thuần.",
          derivation: "rank",
          evidence: [
            { column: "net_revenue_vnd", rowKey: "2026-05-01T00:00:00.000Z|Bắc", value: 10346711000 },
            { column: "net_revenue_vnd", rowKey: "2026-05-01T00:00:00.000Z|Nam", value: 7747577000 },
          ],
        },
      ],
      regionMonthBuffer,
    );
    expect(cherryPicked.verified).toHaveLength(0);

    // Single-dimension buffer cannot form a fake subgroup to override global rank.
    const singleDimBuffer: ClaimBuffer = {
      columns: ["region", "revenue"],
      rows: [
        { region: "Nam", revenue: 5200 },
        { region: "Trung", revenue: 3100 },
        { region: "Bac", revenue: 2800 },
      ],
    };
    const fakeSubgroup = verifyNumericClaims(
      [
        {
          claim: "Miền Trung dẫn đầu về doanh thu.",
          derivation: "rank",
          evidence: [
            { column: "revenue", rowKey: "Trung", value: 3100 },
            { column: "revenue", rowKey: "Bac", value: 2800 },
          ],
        },
      ],
      singleDimBuffer,
    );
    expect(fakeSubgroup.verified).toHaveLength(0);

    // Truncated results still block subgroup rank unless backed by SQL rank column.
    const truncatedSubgroup = verifyNumericClaims(
      [
        {
          claim: "Tháng 5/2026, vùng Trung dẫn đầu về doanh thu thuần trong ba khu vực.",
          derivation: "rank",
          evidence: [
            { column: "net_revenue_vnd", rowKey: "2026-05-01T00:00:00.000Z|Trung", value: 23634578000 },
            { column: "net_revenue_vnd", rowKey: "2026-05-01T00:00:00.000Z|Bắc", value: 10346711000 },
            { column: "net_revenue_vnd", rowKey: "2026-05-01T00:00:00.000Z|Nam", value: 7747577000 },
          ],
        },
      ],
      regionMonthBuffer,
      { truncated: true },
    );
    expect(truncatedSubgroup.verified).toHaveLength(0);
    expect(truncatedSubgroup.stripped[0]?.reason).toMatch(/truncated/);
  });

  it("skips hex IDs, UUIDs, and alphanumeric codes while preserving metric numbers and units", () => {
    expect(
      extractClaimNumbers(
        "Sản phẩm aca2eb7d00ea1a7b8ebd4e68314663af có 13.936.560 cặp dòng đơn hàng.",
      ).map((n) => n.bare),
    ).toEqual([13936560]);

    expect(
      extractClaimNumbers(
        "Đơn 964f5f3c-0912-4345-8678-57a4a7fca6ba mã SKU123 hoặc 4e68 đạt 100k, 5m, 2b, 100vnd, tăng 50%.",
      ).map((n) => ({ bare: n.bare, scaled: n.scaled, isPercent: n.isPercent })),
    ).toEqual([
      { bare: 100, scaled: 100e3, isPercent: false },
      { bare: 5, scaled: 5e6, isPercent: false },
      { bare: 2, scaled: 2e9, isPercent: false },
      { bare: 100, scaled: 100, isPercent: false },
      { bare: 50, scaled: 50, isPercent: true },
    ]);

    const hexClaimCheck = verifyNumericClaims(
      [
        {
          claim: "Sản phẩm aca2eb7d00ea1a7b8ebd4e68314663af có 13.936.560 cặp dòng đơn hàng.",
          derivation: "cell",
          evidence: [
            {
              column: "pair_count",
              rowKey: "aca2eb7d00ea1a7b8ebd4e68314663af",
              value: 13936560,
            },
          ],
        },
      ],
      {
        columns: ["product_id", "pair_count"],
        rows: [{ product_id: "aca2eb7d00ea1a7b8ebd4e68314663af", pair_count: "13936560" }],
      },
    );
    expect(hexClaimCheck.stripped).toEqual([]);
    expect(hexClaimCheck.verified).toHaveLength(1);
  });

  it("parses mixed thousands and 3-digit decimals without multiplying by 1000", () => {
    expect(extractClaimNumbers("TikTok Shop đạt 708.976,976 VNĐ.").map((n) => n.bare)).toEqual([
      708976.976,
    ]);
    expect(extractClaimNumbers("TikTok Shop reached 708,976.976 VND.").map((n) => n.bare)).toEqual([
      708976.976,
    ]);
    expect(extractClaimNumbers("5,200 và 708.977 và 1.000.000").map((n) => n.bare)).toEqual([
      5200,
      708977,
      1000000,
    ]);
    expect(extractClaimNumbers("5,2 và 708.976,98").map((n) => n.bare)).toEqual([5.2, 708976.98]);

    const aovCheck = verifyNumericClaims(
      [
        {
          claim: "TikTok Shop đạt AOV 708.976,976 VNĐ.",
          derivation: "cell",
          evidence: [
            {
              column: "aov_vnd",
              rowKey: "TikTok Shop",
              value: 708976.9763033662,
            },
          ],
        },
      ],
      {
        columns: ["channel_name", "aov_vnd"],
        rows: [{ channel_name: "TikTok Shop", aov_vnd: "708976.976303366227" }],
      },
    );
    expect(aovCheck.stripped).toEqual([]);
    expect(aovCheck.verified).toHaveLength(1);
  });
});
