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
  exportAnswerAsync,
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

    expect(printHtml).toContain("@page { size: A4; margin: 14mm 15mm; }");
    expect(printHtml).not.toContain("<script>alert(1)</script>");
    expect(printHtml).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(printHtml).toContain("<strong>an toàn</strong>");
    expect(wordHtml).toContain('xmlns:w="urn:schemas-microsoft-com:office:word"');
    expect(wordHtml).not.toContain("<img src=x");
  });

  it("matches UI for UC-05 RCA without duplicating finalReportMarkdown or inline SQL in PDF", () => {
    const finalReportMarkdown = [
      "## 1. Hiện tượng & Mức biến động",
      "- **Chỉ số phân tích:** `net_revenue` (additive)",
      "## 2. Cây phân rã nguyên nhân",
      "- `region=Miền Bắc`: lý do **PRUNED_BELOW_THRESHOLD**",
      "```sql",
      "SELECT COUNT(DISTINCT o.order_id) FROM public.orders o;",
      "```",
    ].join("\n");

    const rcaAnswer: ExportableAnswer = {
      title: "tại sao doanh thu thuần tháng 9 lại giảm so với tháng 8",
      question: "tại sao doanh thu thuần tháng 9 lại giảm so với tháng 8?",
      text: finalReportMarkdown,
      createdAt: "2026-12-15T05:34:00.000Z",
      rootCause: {
        answer: {
          question: "tại sao doanh thu thuần tháng 9 lại giảm so với tháng 8?",
          metricName: "net_revenue",
          metricType: "additive",
          baselinePeriod: { start: "2026-08-01", end: "2026-08-31" },
          currentPeriod: { start: "2026-09-01", end: "2026-09-30" },
          baselineVal: 10088170000,
          currentVal: 8475650000,
          absDelta: -1612520000,
          pctDelta: -15.98,
          relativeChangePct: -15.98,
          mathVerified: true,
          mathDiffRatio: 0,
          narrativeVi:
            "Doanh thu thuần tháng 9 giảm 1.61 tỷ VNĐ (tương đương 16.0%), từ 10.09 tỷ VNĐ xuống 8.48 tỷ VNĐ.",
          primaryCauses: [
            {
              stepId: "s_aov",
              axis: "formula",
              dimensionOrFactor: "delivered_aov",
              dimensionPath: ["formula", "delivered_aov"],
              delta: -704164281.59,
              contributionPct: 43.67,
              sql: "SELECT COUNT(DISTINCT o.order_id) FROM public.orders o",
              summaryVi:
                "Giá trị đơn hàng trung bình giảm từ 610.701 VNĐ xuống 566.507 VNĐ (-44.194 VNĐ, -7.2%), làm giảm 704.2 triệu VNĐ (chiếm 43.7% tổng biến động).",
            },
            {
              stepId: "s_orders",
              axis: "formula",
              dimensionOrFactor: "delivered_orders",
              dimensionPath: ["formula", "delivered_orders"],
              delta: -689248718.41,
              contributionPct: 42.74,
              sql: null,
              summaryVi:
                "Số lượng đơn giao thành công giảm từ 16.519 đơn xuống 15.348 đơn (-1.171 đơn, -7.1%), làm giảm 689.2 triệu VNĐ (chiếm 42.7% tổng biến động).",
            },
            {
              stepId: "s_ret",
              axis: "formula",
              dimensionOrFactor: "return_deductions",
              dimensionPath: ["formula", "return_deductions"],
              delta: -219107000,
              contributionPct: 13.59,
              sql: null,
              summaryVi:
                "Khoản khấu trừ do hoàn trả tăng từ 0 VNĐ lên 219.1 triệu VNĐ (+219.1 triệu VNĐ), làm giảm 219.1 triệu VNĐ (chiếm 13.6% tổng biến động).",
            },
            {
              stepId: "s_store",
              axis: "dimension",
              dimensionOrFactor: "channel",
              dimensionValue: "Cửa hàng",
              dimensionPath: ["Miền Trung", "Cửa hàng"],
              delta: -245369000,
              contributionPct: 15.22,
              sql: null,
              summaryVi: "Tổ hợp [Miền Trung > Cửa hàng]: giảm 245.4 triệu VNĐ (15.2% tổng biến động).",
            },
            {
              stepId: "s_prod",
              axis: "dimension",
              dimensionOrFactor: "product",
              dimensionValue: "Chăn ga gối nệm mẫu 24944",
              dimensionPath: ["Miền Trung", "Lazada", "Chăn ga gối nệm", "Chăn ga gối nệm mẫu 24944"],
              delta: -103860000,
              contributionPct: 6.44,
              sql: null,
              summaryVi:
                "Tổ hợp [Miền Trung > Lazada > Chăn ga gối nệm > Chăn ga gối nệm mẫu 24944]: giảm 103.9 triệu VNĐ (6.4% tổng biến động).",
            },
          ],
          residualOtherAbs: -1260000000,
          unexploredBranches: [],
          totalQueriesCount: 18,
          finalReportMarkdown,
        },
        plan: null,
        steps: [],
        status: "ok",
        falsePremise: false,
        sql: "SELECT COUNT(DISTINCT o.order_id) FROM public.orders o",
        message: finalReportMarkdown,
        metricName: "net_revenue",
        baselinePeriod: { start: "2026-08-01", end: "2026-08-31" },
        currentPeriod: { start: "2026-09-01", end: "2026-09-30" },
        baselineVal: 10088170000,
        currentVal: 8475650000,
        absDelta: -1612520000,
        relativeChangePct: -15.98,
      },
    };

    const data = extractExportReportData(rcaAnswer);
    expect(data.text).toBe("");

    const printHtml = buildPrintableHtml(data);
    expect(printHtml).not.toContain("Tóm tắt phân tích");
    expect(printHtml).not.toContain("PRUNED_BELOW_THRESHOLD");
    expect(printHtml).not.toContain("## 1. Hiện tượng");
    expect(printHtml).not.toContain("SELECT COUNT");
    expect(printHtml).toContain("Giải thích nguyên nhân");
    expect(printHtml).toContain("Doanh thu thuần tháng 9 giảm 1.61 tỷ VNĐ");
    expect(printHtml).toContain("01/08/2026 → 31/08/2026");
    expect(printHtml).toContain("01/09/2026 → 30/09/2026");
    expect(printHtml).toContain("Không cộng tỷ lệ giữa hai nhóm");
    expect(printHtml).toContain("Nguyên nhân chính và mức đóng góp (5)");
    expect(printHtml).toContain("Yếu tố cấu thành");
    expect(printHtml).toContain("Phân khúc");
    expect(printHtml).toContain("progress-fill");
    expect(printHtml).toContain("Miền Trung → Cửa hàng");
    expect(printHtml).toContain("Chăn ga gối nệm mẫu 24944");

    const md = buildMarkdownReport(data);
    expect(md).not.toContain("## Tóm tắt phân tích");
    expect(md).not.toContain("PRUNED_BELOW_THRESHOLD");
    expect(md).toContain("Doanh thu thuần tháng 9 giảm 1.61 tỷ VNĐ");
  });

  it("renders false-premise RCA state matching UI without duplicate answer card", () => {
    const data = extractExportReportData({
      question: "Tại sao doanh thu tăng trong tháng 9?",
      text: "Chi tiết kỹ thuật nội bộ",
      rootCause: {
        answer: null,
        plan: null,
        steps: [],
        status: "false_premise",
        falsePremise: true,
        message: "Doanh thu thực tế giảm 16.0%, không phải tăng.",
        metricName: "net_revenue",
        baselineVal: 1000000000,
        currentVal: 840000000,
        absDelta: -160000000,
        relativeChangePct: -16,
      },
    });

    const printHtml = buildPrintableHtml(data);
    expect(printHtml).not.toContain("Tóm tắt phân tích");
    expect(printHtml).toContain("Tiền đề không khớp dữ liệu");
    expect(printHtml).toContain("Dừng phân rã để tránh suy diễn sai");
    expect(printHtml).toContain("Doanh thu thực tế giảm 16.0%, không phải tăng.");
    expect(printHtml).toContain("Kỳ cơ sở");
    expect(printHtml).toContain("Kỳ phân tích");
    expect(printHtml).toContain("Biến động thực tế");
  });

  it("embeds chart PNGs in printable PDF and Word HTML and captures charts on PDF async export", async () => {
    const data = extractExportReportData(SAMPLE_ANSWER);
    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const charts = [
      { title: "Doanh thu theo khu vực Q1", widthPx: 640, heightPx: 320, pngBytes: fakePng },
    ];

    const printHtml = buildPrintableHtml(data, charts);
    const wordHtml = buildWordHtml(data, charts);

    expect(printHtml).toContain("data:image/png;base64,");
    expect(printHtml).toContain("<img");
    expect(printHtml).toContain("Doanh thu theo khu vực Q1");
    expect(wordHtml).toContain("data:image/png;base64,");
    expect(wordHtml).toContain("Doanh thu theo khu vực Q1");

    const sourceElement = document.createElement("div");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", "320");
    svg.setAttribute("height", "180");
    const querySpy = vi.spyOn(sourceElement, "querySelectorAll");
    const origOpen = window.open;
    window.open = vi.fn().mockReturnValue(null);

    try {
      await exportAnswerAsync(SAMPLE_ANSWER, "pdf", sourceElement);
      expect(querySpy).toHaveBeenCalledWith("svg, .u472");
    } finally {
      window.open = origOpen;
    }
  });

  it("includes insight caveats, truncation notice, and evidence pills in PDF HTML", () => {
    const data = extractExportReportData({
      ...SAMPLE_ANSWER,
      viz: {
        ...SAMPLE_ANSWER.viz!,
        truncated: true,
        narrativeDowngraded: true,
        report: {
          ...SAMPLE_ANSWER.viz!.report,
          caveats: ["Dữ liệu chưa bao gồm đơn đang xử lý."],
        },
      },
    });

    const printHtml = buildPrintableHtml(data);
    expect(printHtml).toContain("Chế độ trình bày an toàn");
    expect(printHtml).toContain("Lưu ý &amp; giới hạn dữ liệu");
    expect(printHtml).toContain("Dữ liệu chưa bao gồm đơn đang xử lý.");
    expect(printHtml).toContain("Kết quả truy vấn đã bị cắt bớt");
    expect(printHtml).toContain("evidence-pill");
    expect(printHtml).toContain("Miền Nam");
  });

  it("parses _italic_, blockquotes, and hr safely without italicizing snake_case identifiers", () => {
    const data = extractExportReportData({
      title: "Kiểm tra Markdown",
      text: [
        "Chỉ số net_revenue và `delivered_orders` phải giữ nguyên dấu gạch dưới.",
        "",
        "Ghi chú: _(Dùng chung truy vấn ở mục 1)_",
        "",
        "> Đoạn trích dẫn quan trọng",
        "",
        "---",
      ].join("\n"),
    });

    const printHtml = buildPrintableHtml(data);
    expect(printHtml).toContain("net_revenue");
    expect(printHtml).not.toContain("<em>revenue");
    expect(printHtml).toContain("<code>delivered_orders</code>");
    expect(printHtml).toContain("<em>(Dùng chung truy vấn ở mục 1)</em>");
    expect(printHtml).toContain('<blockquote class="md-quote"><p>Đoạn trích dẫn quan trọng</p></blockquote>');
    expect(printHtml).toContain('<hr class="md-hr" />');
    expect(printHtml).not.toMatch(/\.report-section\s*\{[^}]*page-break-inside:\s*avoid/);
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
