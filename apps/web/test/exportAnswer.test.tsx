// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExportAnswerMenu } from "../src/components/chat/ExportAnswerMenu.js";
import {
  buildCsvReport,
  buildExportFileName,
  buildMarkdownReport,
  buildPrintableHtml,
  buildWordHtml,
  buildXlsxBytes,
  extractExportReportData,
  sanitizeFileName,
  type ExportableAnswer,
} from "../src/lib/exportAnswer.js";

afterEach(() => {
  cleanup();
});

const SAMPLE_ANSWER: ExportableAnswer = {
  title: "Doanh thu theo khu vực Q1",
  question: "Cho tôi xem doanh thu theo khu vực trong quý 1",
  text: "Tổng doanh thu tăng **12,5%** so với kỳ trước.\n\n- Miền Nam dẫn đầu.\n- Miền Bắc tăng trưởng ổn định.",
  createdAt: "2026-12-14T10:30:00.000Z",
  viz: {
    title: "Doanh thu theo khu vực Q1",
    report: {
      chartType: "bar",
      chartSpec: {
        chart: "BarChart",
        data: [
          { region: "Miền Nam", revenue: 1250000 },
          { region: "Miền Bắc", revenue: 890000 },
        ],
        categoryKey: "region",
        seriesKeys: ["revenue"],
      },
      chartReason: "So sánh doanh thu theo khu vực.",
      insights: [
        {
          claim: "Miền Nam chiếm tỷ trọng cao nhất với 1.250.000 VNĐ.",
          derivation: "rank",
          evidence: [{ column: "revenue", rowKey: "Miền Nam", value: 1250000 }],
        },
      ],
      caveats: [],
    },
    openuiLang: "",
    truncated: false,
    resultPreview: [
      { region: "Miền Nam", revenue: 1250000 },
      { region: "Miền Bắc", revenue: 890000 },
    ],
  },
  rootCause: {
    answer: {
      question: "Vì sao doanh thu tăng?",
      metricName: "net_revenue",
      metricType: "additive",
      currentPeriod: { start: "2026-02-01", end: "2026-02-28" },
      baselinePeriod: { start: "2026-01-01", end: "2026-01-31" },
      baselineVal: 1000000,
      currentVal: 1125000,
      absDelta: 125000,
      pctDelta: 12.5,
      relativeChangePct: 12.5,
      mathVerified: true,
      mathDiffRatio: 0,
      primaryCauses: [
        {
          stepId: "s1",
          axis: "dimension",
          dimensionOrFactor: "channel",
          dimensionValue: "Trực tuyến",
          dimensionPath: ["channel", "Trực tuyến"],
          delta: 100000,
          contributionPct: 80,
          sql: null,
          summaryVi: "Kênh trực tuyến tăng mạnh.",
        },
      ],
      residualOtherAbs: 25000,
      unexploredBranches: [],
      totalQueriesCount: 2,
      narrativeVi: "Tăng trưởng chủ yếu đến từ kênh trực tuyến.",
      finalReportMarkdown: "Tăng trưởng chủ yếu đến từ kênh trực tuyến.",
    },
    plan: null,
    steps: [],
    status: "ok",
    falsePremise: false,
    metricName: "net_revenue",
    baselineVal: 1000000,
    currentVal: 1125000,
    absDelta: 125000,
    relativeChangePct: 12.5,
  },
  answerDetail: {
    status: "ok",
    summary: "Tổng doanh thu tăng 12,5%.",
    sql: "SELECT region, SUM(revenue) AS revenue FROM sales GROUP BY region",
    tablesUsed: ["sales"],
    citations: ["sales.revenue"],
    resultPreview: [
      { region: "Miền Nam", revenue: 1250000 },
      { region: "Miền Bắc", revenue: 890000 },
    ],
  },
};

describe("exportAnswer utilities", () => {
  it("sanitizes Vietnamese titles into ASCII filenames", () => {
    expect(sanitizeFileName("Doanh thu Đắk Lắk Q1/2026")).toBe("doanh-thu-dak-lak-q1-2026");
    expect(buildExportFileName("Báo cáo", "xlsx", new Date(2026, 11, 14, 9, 5))).toBe(
      "bao-cao-20261214-0905.xlsx",
    );
  });

  it("builds Markdown report with insights, RCA, table, and SQL", () => {
    const data = extractExportReportData(SAMPLE_ANSWER);
    const md = buildMarkdownReport(data);

    expect(md).toContain("# Doanh thu theo khu vực Q1");
    expect(md).toContain("## Tóm tắt phân tích");
    expect(md).toContain("## Điểm nổi bật");
    expect(md).toContain("Miền Nam chiếm tỷ trọng cao nhất");
    expect(md).toContain("## Phân tích nguyên nhân gốc rễ");
    expect(md).toContain("Trực tuyến");
    expect(md).toContain("## Bảng số liệu");
    expect(md).toContain("## Truy vấn SQL");
    expect(md).toContain("SELECT region, SUM(revenue)");
  });

  it("builds UTF-8 BOM CSV and neutralizes formula injection", () => {
    const data = extractExportReportData({
      text: "Kiểm tra công thức",
      resultPreview: [
        { region: '=HYPERLINK("http://evil")', revenue: -50 },
        { region: "Miền Bắc", revenue: 1200 },
      ],
    });
    const csv = buildCsvReport(data);

    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("'=HYPERLINK(");
    expect(csv).toContain("-50");
    expect(csv).toContain("Miền Bắc");
  });

  it("escapes untrusted HTML in printable PDF and Word outputs", () => {
    const data = extractExportReportData({
      title: "<script>alert(1)</script>",
      question: "<img src=x onerror=alert(1)>",
      text: "Nội dung **an toàn** với `<script>`",
    });

    const printHtml = buildPrintableHtml(data);
    const wordHtml = buildWordHtml(data);

    expect(printHtml).toContain("@page { size: A4; margin: 0; }");
    expect(printHtml).not.toContain("<script>alert(1)</script>");
    expect(printHtml).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(printHtml).toContain("<strong>an toàn</strong>");
    expect(wordHtml).toContain('xmlns:w="urn:schemas-microsoft-com:office:word"');
    expect(wordHtml).not.toContain("<img src=x");
  });

  it("builds a valid multi-sheet XLSX ZIP archive", () => {
    const data = extractExportReportData(SAMPLE_ANSWER);
    const bytes = buildXlsxBytes(data);

    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    expect(bytes[2]).toBe(0x03);
    expect(bytes[3]).toBe(0x04);

    const decoded = new TextDecoder().decode(bytes);
    expect(decoded).toContain("xl/workbook.xml");
    expect(decoded).toContain("xl/worksheets/sheet1.xml");
    expect(decoded).toContain("xl/worksheets/sheet2.xml");
    expect(decoded).toContain("xl/worksheets/sheet3.xml");
    expect(decoded).toContain("Tổng quan");
    expect(decoded).toContain("Dữ liệu");
    expect(decoded).toContain("Nguyên nhân gốc rễ");
  });

  it("embeds chart PNG images and drawing XML into XLSX when charts are provided", () => {
    const data = extractExportReportData(SAMPLE_ANSWER);
    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const bytes = buildXlsxBytes(data, [
      { title: "Doanh thu theo khu vực Q1", widthPx: 640, heightPx: 320, pngBytes: fakePng },
    ]);

    const decoded = new TextDecoder().decode(bytes);
    expect(decoded).toContain('Extension="png"');
    expect(decoded).toContain("xl/worksheets/sheet4.xml");
    expect(decoded).toContain("xl/worksheets/_rels/sheet4.xml.rels");
    expect(decoded).toContain("xl/drawings/drawing1.xml");
    expect(decoded).toContain("xl/drawings/_rels/drawing1.xml.rels");
    expect(decoded).toContain("xl/media/image1.png");
    expect(decoded).toContain("Biểu đồ");
    expect(decoded).toContain("Doanh thu theo khu vực Q1");
  });
});

describe("ExportAnswerMenu", () => {
  it("opens menu, lists all export formats, invokes handler, and closes on Escape", async () => {
    const user = userEvent.setup();
    const onExport = vi.fn().mockReturnValue(true);

    render(<ExportAnswerMenu answer={SAMPLE_ANSWER} onExport={onExport} />);

    const trigger = screen.getByRole("button", { name: "Xuất báo cáo câu trả lời" });
    await user.click(trigger);

    expect(screen.getByRole("menu")).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Xuất PDF/ })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Xuất Word/ })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Xuất Excel/ })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Xuất CSV/ })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Xuất Markdown/ })).toBeInTheDocument();

    await user.click(screen.getByRole("menuitem", { name: /Xuất Excel/ }));
    expect(onExport).toHaveBeenCalledWith(SAMPLE_ANSWER, "xlsx", null);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByText("Đã xuất .xlsx")).toBeInTheDocument();

    await user.click(trigger);
    expect(screen.getByRole("menu")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
});
