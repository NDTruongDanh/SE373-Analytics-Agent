import type { InsightReport, RootCauseAnswer, SQLAnswer } from "@shared/contracts";
import type { ChatRootCauseState, ChatVizState } from "@/chat";
import {
  displayCellValue,
  displayColumnLabel,
  displayDerivationLabel,
  formatDisplayTitle,
} from "@/lib/vietnameseLabels";
import {
  formatMetricValue,
  formatRcaPathLabel,
  formatSignedDelta,
  formatSignedPct,
  resolveRcaSteps,
} from "@/rcaPresentation";

function formatContributionPct(value: number): string {
  if (!Number.isFinite(value)) return "0.0%";
  return `${value.toFixed(1)}%`;
}

export type AnswerExportFormat = "pdf" | "doc" | "xlsx" | "csv" | "md";

export interface ExportedChartImage {
  title?: string;
  widthPx: number;
  heightPx: number;
  pngBytes: Uint8Array;
}

export interface ExportableAnswer {
  title?: string;
  question?: string;
  text: string;
  createdAt?: string;
  viz?: ChatVizState | null;
  rootCause?: ChatRootCauseState | null;
  resultPreview?: Record<string, unknown>[];
  answerDetail?: SQLAnswer | null;
  sql?: string | null;
}

export interface ExportTableData {
  columns: string[];
  headers: string[];
  rawRows: Record<string, unknown>[];
  formattedRows: string[][];
}

export interface ExportRootCauseData {
  metricName: string;
  metricType?: "additive" | "ratio";
  baselineVal?: number;
  currentVal?: number;
  absDelta?: number;
  pctDelta?: number;
  relativeChangePct?: number | null;
  falsePremise: boolean;
  summary?: string;
  factors: Array<{
    label: string;
    detail: string;
    contributionPct?: number;
    delta?: number;
    status?: string;
  }>;
}

export interface ExportReportData {
  title: string;
  question?: string;
  createdAtLabel: string;
  text: string;
  insights: InsightReport["insights"];
  table: ExportTableData | null;
  rootCause: ExportRootCauseData | null;
  sql?: string;
  tablesUsed: string[];
  citations: string[];
}

function formatCreatedAt(iso?: string): string {
  const date = iso ? new Date(iso) : new Date();
  const valid = Number.isNaN(date.getTime()) ? new Date() : date;
  return valid.toLocaleString("vi-VN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function sanitizeFileName(rawTitle: string): string {
  const ascii = rawTitle
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return ascii || "bao-cao-ai";
}

export function buildExportFileName(
  title: string,
  format: Exclude<AnswerExportFormat, "pdf">,
  now = new Date(),
): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  return `${sanitizeFileName(title)}-${stamp}.${format}`;
}

function extractRootCauseData(rca: ChatRootCauseState | null | undefined): ExportRootCauseData | null {
  if (!rca) return null;
  const answer: RootCauseAnswer | null = rca.answer;
  const resolvedSteps = resolveRcaSteps(rca.steps, rca.plan, answer);
  const factors: ExportRootCauseData["factors"] = [];

  if (answer?.primaryCauses && answer.primaryCauses.length > 0) {
    for (const cause of answer.primaryCauses) {
      const label = formatRcaPathLabel(
        cause.dimensionPath,
        cause.dimensionValue ?? cause.dimensionOrFactor,
      );
      factors.push({
        label,
        detail: cause.summaryVi ?? cause.hypothesis ?? "",
        contributionPct: cause.contributionPct,
        delta: cause.delta,
      });
    }
  } else {
    for (const step of resolvedSteps) {
      const label = formatRcaPathLabel(
        step.dimensionPath,
        step.dimensionValue ?? step.dimensionOrFactor,
      );
      factors.push({
        label,
        detail: step.hypothesis ?? step.errorMessage ?? "",
        contributionPct: step.contributionPct,
        delta: step.delta,
        status: step.status,
      });
    }
  }

  return {
    metricName: rca.metricName ?? answer?.metricName ?? "Chỉ số",
    metricType: answer?.metricType ?? rca.plan?.metricType,
    baselineVal: rca.baselineVal ?? answer?.baselineVal,
    currentVal: rca.currentVal ?? answer?.currentVal,
    absDelta: rca.absDelta ?? answer?.absDelta,
    pctDelta: rca.pctDelta ?? answer?.pctDelta,
    relativeChangePct: rca.relativeChangePct ?? answer?.relativeChangePct,
    falsePremise: rca.falsePremise,
    summary: rca.message || (answer as { narrativeVi?: string } | null)?.narrativeVi,
    factors,
  };
}

export function extractExportReportData(input: ExportableAnswer): ExportReportData {
  const rawTitle = input.title || input.viz?.title || input.question || "Báo cáo phân tích AI";
  const title = formatDisplayTitle(rawTitle.trim()).slice(0, 140) || "Báo cáo phân tích AI";
  const rows = input.resultPreview ?? input.viz?.resultPreview ?? input.answerDetail?.resultPreview ?? [];
  const columns = rows.length > 0 ? Object.keys(rows[0]!) : [];
  const table: ExportTableData | null =
    columns.length > 0
      ? {
          columns,
          headers: columns.map((col) => displayColumnLabel(col)),
          rawRows: rows,
          formattedRows: rows.map((row) =>
            columns.map((col) => displayCellValue(row[col], col)),
          ),
        }
      : null;

  const sql = (input.sql ?? input.answerDetail?.sql ?? input.rootCause?.sql ?? "").trim() || undefined;
  const tablesUsed = input.answerDetail?.tablesUsed ?? [];
  const citations = input.answerDetail?.citations ?? [];

  return {
    title,
    question: input.question?.trim() || undefined,
    createdAtLabel: formatCreatedAt(input.createdAt),
    text: input.text.trim(),
    insights: input.viz?.report.insights ?? [],
    table,
    rootCause: extractRootCauseData(input.rootCause),
    sql,
    tablesUsed,
    citations,
  };
}

export function buildMarkdownReport(data: ExportReportData): string {
  const lines: string[] = [
    `# ${data.title}`,
    "",
    `- **Thời gian tạo:** ${data.createdAtLabel}`,
  ];
  if (data.question) {
    lines.push(`- **Câu hỏi:** ${data.question}`);
  }
  if (data.tablesUsed.length > 0) {
    lines.push(`- **Bảng dữ liệu:** ${data.tablesUsed.join(", ")}`);
  }
  lines.push("");

  if (data.text) {
    lines.push("## Tóm tắt phân tích", "", data.text, "");
  }

  if (data.insights.length > 0) {
    lines.push("## Điểm nổi bật", "");
    for (const insight of data.insights) {
      const deriv = insight.derivation ? `[${displayDerivationLabel(insight.derivation)}] ` : "";
      lines.push(`- ${deriv}${insight.claim}`);
    }
    lines.push("");
  }

  if (data.rootCause) {
    const rca = data.rootCause;
    lines.push("## Phân tích nguyên nhân gốc rễ", "");
    lines.push(`- **Chỉ số:** ${rca.metricName}`);
    if (rca.baselineVal !== undefined && rca.currentVal !== undefined) {
      lines.push(
        `- **Kỳ gốc:** ${formatMetricValue(rca.baselineVal, rca.metricName, rca.metricType)} | **Kỳ hiện tại:** ${formatMetricValue(rca.currentVal, rca.metricName, rca.metricType)}`,
      );
    }
    if (rca.absDelta !== undefined) {
      const pct =
        rca.relativeChangePct !== undefined && rca.relativeChangePct !== null
          ? ` (${formatSignedPct(rca.relativeChangePct)})`
          : "";
      lines.push(`- **Biến động:** ${formatSignedDelta(rca.absDelta, rca.metricName, rca.metricType)}${pct}`);
    }
    if (rca.summary) {
      lines.push("", rca.summary);
    }
    if (rca.factors.length > 0) {
      lines.push("", "| Yếu tố / Nhánh | Đóng góp | Chênh lệch | Chi tiết |", "| --- | --- | --- | --- |");
      for (const factor of rca.factors) {
        const contrib = factor.contributionPct !== undefined ? formatContributionPct(factor.contributionPct) : "—";
        const delta = factor.delta !== undefined ? formatSignedDelta(factor.delta, rca.metricName, rca.metricType) : "—";
        lines.push(`| ${factor.label.replace(/\|/g, "\\|")} | ${contrib} | ${delta} | ${factor.detail.replace(/\|/g, "\\|")} |`);
      }
    }
    lines.push("");
  }

  if (data.table) {
    lines.push("## Bảng số liệu", "");
    lines.push(`| ${data.table.headers.map((h) => h.replace(/\|/g, "\\|")).join(" | ")} |`);
    lines.push(`| ${data.table.headers.map(() => "---").join(" | ")} |`);
    for (const row of data.table.formattedRows) {
      lines.push(`| ${row.map((cell) => cell.replace(/\|/g, "\\|").replace(/\n/g, " ")).join(" | ")} |`);
    }
    lines.push("");
  }

  if (data.sql) {
    lines.push("## Truy vấn SQL", "", "```sql", data.sql, "```", "");
  }

  return lines.join("\n").trim() + "\n";
}

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let str = String(value);
  if (/^[=+\t\r@]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildCsvReport(data: ExportReportData): string {
  const rows: string[] = [];
  if (data.table) {
    rows.push(data.table.headers.map(escapeCsvCell).join(","));
    for (const row of data.table.formattedRows) {
      rows.push(row.map(escapeCsvCell).join(","));
    }
  } else {
    rows.push(["Mục", "Nội dung"].map(escapeCsvCell).join(","));
    rows.push(["Tiêu đề", data.title].map(escapeCsvCell).join(","));
    rows.push(["Thời gian", data.createdAtLabel].map(escapeCsvCell).join(","));
    if (data.question) {
      rows.push(["Câu hỏi", data.question].map(escapeCsvCell).join(","));
    }
    if (data.text) {
      rows.push(["Câu trả lời", data.text].map(escapeCsvCell).join(","));
    }
    for (const insight of data.insights) {
      const label = insight.derivation ? `Điểm nổi bật (${displayDerivationLabel(insight.derivation)})` : "Điểm nổi bật";
      rows.push([label, insight.claim].map(escapeCsvCell).join(","));
    }
    if (data.sql) {
      rows.push(["SQL", data.sql].map(escapeCsvCell).join(","));
    }
  }
  return "\uFEFF" + rows.join("\r\n");
}

function formatInlineMarkdownHtml(text: string): string {
  let out = escapeHtml(text);
  out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  return out;
}

function markdownToSafeHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const html: string[] = [];
  let inList: "ul" | "ol" | null = null;
  let inCode = false;
  let codeLines: string[] = [];
  let tableRows: string[][] = [];

  const flushList = () => {
    if (inList) {
      html.push(`</${inList}>`);
      inList = null;
    }
  };

  const flushTable = () => {
    if (tableRows.length === 0) return;
    html.push('<table class="data-table"><thead><tr>');
    for (const cell of tableRows[0]!) {
      html.push(`<th>${formatInlineMarkdownHtml(cell)}</th>`);
    }
    html.push("</tr></thead><tbody>");
    for (let i = 1; i < tableRows.length; i += 1) {
      html.push("<tr>");
      for (const cell of tableRows[i]!) {
        html.push(`<td>${formatInlineMarkdownHtml(cell)}</td>`);
      }
      html.push("</tr>");
    }
    html.push("</tbody></table>");
    tableRows = [];
  };

  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      flushList();
      flushTable();
      if (inCode) {
        html.push(`<pre class="code-block"><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
        inCode = false;
        codeLines = [];
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) {
      flushList();
      flushTable();
      continue;
    }

    if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
      flushList();
      const cells = trimmed
        .slice(1, -1)
        .split("|")
        .map((c) => c.trim());
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) {
        continue;
      }
      tableRows.push(cells);
      continue;
    }
    flushTable();

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      flushList();
      const level = Math.min(headingMatch[1]!.length + 1, 4);
      html.push(`<h${level}>${formatInlineMarkdownHtml(headingMatch[2]!)}</h${level}>`);
      continue;
    }

    const ulMatch = /^[-*]\s+(.+)$/.exec(trimmed);
    if (ulMatch) {
      if (inList !== "ul") {
        flushList();
        html.push("<ul>");
        inList = "ul";
      }
      html.push(`<li>${formatInlineMarkdownHtml(ulMatch[1]!)}</li>`);
      continue;
    }

    const olMatch = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (olMatch) {
      if (inList !== "ol") {
        flushList();
        html.push("<ol>");
        inList = "ol";
      }
      html.push(`<li>${formatInlineMarkdownHtml(olMatch[1]!)}</li>`);
      continue;
    }

    flushList();
    html.push(`<p>${formatInlineMarkdownHtml(trimmed)}</p>`);
  }

  flushList();
  flushTable();
  if (inCode) {
    html.push(`<pre class="code-block"><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
  }
  return html.join("\n");
}

function buildReportBodyHtml(data: ExportReportData): string {
  const sections: string[] = [];

  sections.push(
    `<header class="report-header">
      <h1>${escapeHtml(data.title)}</h1>
      <div class="meta">
        <span><strong>Thời gian:</strong> ${escapeHtml(data.createdAtLabel)}</span>
        ${data.tablesUsed.length > 0 ? `<span><strong>Bảng dữ liệu:</strong> ${escapeHtml(data.tablesUsed.join(", "))}</span>` : ""}
      </div>
    </header>`,
  );

  if (data.question) {
    sections.push(
      `<section class="question-box">
        <div class="section-label">Câu hỏi</div>
        <p>${escapeHtml(data.question)}</p>
      </section>`,
    );
  }

  if (data.text) {
    sections.push(
      `<section class="report-section">
        <h2>Tóm tắt phân tích</h2>
        <div class="markdown-body">${markdownToSafeHtml(data.text)}</div>
      </section>`,
    );
  }

  if (data.insights.length > 0) {
    const items = data.insights
      .map((insight) => {
        const derivBadge = insight.derivation
          ? `<span class="badge">${escapeHtml(displayDerivationLabel(insight.derivation))}</span> `
          : "";
        return `<li>${derivBadge}${escapeHtml(insight.claim)}</li>`;
      })
      .join("");
    sections.push(
      `<section class="report-section">
        <h2>Điểm nổi bật</h2>
        <ul class="insight-list">${items}</ul>
      </section>`,
    );
  }

  if (data.rootCause) {
    const rca = data.rootCause;
    const metrics: string[] = [`<strong>Chỉ số:</strong> ${escapeHtml(rca.metricName)}`];
    if (rca.baselineVal !== undefined && rca.currentVal !== undefined) {
      metrics.push(
        `<strong>Kỳ gốc:</strong> ${escapeHtml(formatMetricValue(rca.baselineVal, rca.metricName, rca.metricType))} | <strong>Kỳ hiện tại:</strong> ${escapeHtml(formatMetricValue(rca.currentVal, rca.metricName, rca.metricType))}`,
      );
    }
    if (rca.absDelta !== undefined) {
      const pct =
        rca.relativeChangePct !== undefined && rca.relativeChangePct !== null
          ? ` (${formatSignedPct(rca.relativeChangePct)})`
          : "";
      metrics.push(`<strong>Biến động:</strong> ${escapeHtml(formatSignedDelta(rca.absDelta, rca.metricName, rca.metricType) + pct)}`);
    }
    const factorRows = rca.factors
      .map(
        (f) =>
          `<tr>
            <td>${escapeHtml(f.label)}</td>
            <td>${escapeHtml(f.contributionPct !== undefined ? formatContributionPct(f.contributionPct) : "—")}</td>
            <td>${escapeHtml(f.delta !== undefined ? formatSignedDelta(f.delta, rca.metricName, rca.metricType) : "—")}</td>
            <td>${escapeHtml(f.detail)}</td>
          </tr>`,
      )
      .join("");
    sections.push(
      `<section class="report-section">
        <h2>Phân tích nguyên nhân gốc rễ</h2>
        <p class="rca-metrics">${metrics.join(" &nbsp;•&nbsp; ")}</p>
        ${rca.summary ? `<p>${escapeHtml(rca.summary)}</p>` : ""}
        ${
          factorRows
            ? `<table class="data-table">
                <thead><tr><th>Yếu tố / Nhánh</th><th>Đóng góp</th><th>Chênh lệch</th><th>Chi tiết</th></tr></thead>
                <tbody>${factorRows}</tbody>
              </table>`
            : ""
        }
      </section>`,
    );
  }

  if (data.table) {
    const thead = data.table.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("");
    const tbody = data.table.formattedRows
      .map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`)
      .join("");
    sections.push(
      `<section class="report-section">
        <h2>Bảng số liệu</h2>
        <table class="data-table">
          <thead><tr>${thead}</tr></thead>
          <tbody>${tbody}</tbody>
        </table>
      </section>`,
    );
  }

  if (data.sql) {
    sections.push(
      `<section class="report-section">
        <h2>Truy vấn SQL</h2>
        <pre class="code-block"><code>${escapeHtml(data.sql)}</code></pre>
      </section>`,
    );
  }

  return sections.join("\n");
}

const REPORT_CSS = `
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; }
  body {
    font-family: "Segoe UI", Arial, Helvetica, sans-serif;
    color: #0f172a;
    line-height: 1.55;
    font-size: 11pt;
    margin: 0;
    padding: 24px;
    background: #ffffff;
  }
  .report-header {
    border-bottom: 2px solid #2563eb;
    padding-bottom: 12px;
    margin-bottom: 18px;
  }
  .report-header h1 {
    margin: 0 0 6px 0;
    font-size: 18pt;
    color: #0f172a;
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: 16px;
    font-size: 9.5pt;
    color: #475569;
  }
  .question-box {
    background: #f8fafc;
    border-left: 4px solid #2563eb;
    padding: 10px 14px;
    margin-bottom: 18px;
    border-radius: 4px;
  }
  .section-label {
    font-size: 8.5pt;
    font-weight: 700;
    text-transform: uppercase;
    color: #2563eb;
    margin-bottom: 4px;
  }
  .question-box p { margin: 0; }
  .report-section { margin-bottom: 20px; page-break-inside: avoid; }
  h2 {
    font-size: 13pt;
    color: #1e293b;
    border-bottom: 1px solid #e2e8f0;
    padding-bottom: 4px;
    margin: 0 0 10px 0;
  }
  h3, h4 { margin: 10px 0 6px 0; color: #1e293b; }
  p { margin: 0 0 8px 0; }
  ul, ol { margin: 0 0 10px 0; padding-left: 22px; }
  li { margin-bottom: 5px; }
  .badge {
    display: inline-block;
    font-size: 8pt;
    padding: 1px 6px;
    border-radius: 4px;
    background: #e0f2fe;
    color: #0369a1;
    font-weight: 600;
  }
  .data-table {
    width: 100%;
    border-collapse: collapse;
    margin-top: 8px;
    font-size: 9.5pt;
  }
  .data-table th, .data-table td {
    border: 1px solid #cbd5e1;
    padding: 6px 8px;
    text-align: left;
    vertical-align: top;
  }
  .data-table th {
    background: #f1f5f9;
    font-weight: 600;
    color: #0f172a;
  }
  .data-table tr:nth-child(even) td { background: #f8fafc; }
  .code-block {
    background: #f1f5f9;
    border: 1px solid #cbd5e1;
    border-radius: 4px;
    padding: 10px 12px;
    font-family: Consolas, "Courier New", monospace;
    font-size: 9pt;
    white-space: pre-wrap;
    word-break: break-word;
  }
  code {
    font-family: Consolas, "Courier New", monospace;
    background: #f1f5f9;
    padding: 1px 4px;
    border-radius: 3px;
    font-size: 9.5pt;
  }
  @media print {
    body { padding: 16mm; }
  }
`;

export function buildPrintableHtml(data: ExportReportData): string {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(data.title)}</title>
  <style>${REPORT_CSS}</style>
</head>
<body>
${buildReportBodyHtml(data)}
</body>
</html>`;
}

export function buildWordHtml(data: ExportReportData): string {
  return `<html xmlns:o="urn:schemas-microsoft-com:office:office"
xmlns:w="urn:schemas-microsoft-com:office:word"
xmlns="http://www.w3.org/TR/REC-html40">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(data.title)}</title>
  <!--[if gte mso 9]>
  <xml>
    <w:WordDocument>
      <w:View>Print</w:View>
      <w:Zoom>100</w:Zoom>
      <w:DoNotOptimizeForBrowser/>
    </w:WordDocument>
  </xml>
  <![endif]-->
  <style>${REPORT_CSS}</style>
</head>
<body>
${buildReportBodyHtml(data)}
</body>
</html>`;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createZipStore(entries: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data = entry.data;
    const checksum = crc32(data);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, data);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + data.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalSize = offset + centralSize + eocd.length;
  const result = new Uint8Array(totalSize);
  let cursor = 0;
  for (const part of localParts) {
    result.set(part, cursor);
    cursor += part.length;
  }
  for (const part of centralParts) {
    result.set(part, cursor);
    cursor += part.length;
  }
  result.set(eocd, cursor);
  return result;
}

function columnLetters(index: number): string {
  let n = index + 1;
  let result = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result;
}

type SheetCellValue = string | number | boolean | null | undefined;

function buildWorksheetXml(
  rows: SheetCellValue[][],
  headerRowCount = 1,
  drawingRelId?: string,
): string {
  const rowXml = rows
    .map((cells, rIdx) => {
      const rowNum = rIdx + 1;
      const isHeader = rIdx < headerRowCount;
      const cellXml = cells
        .map((val, cIdx) => {
          const ref = `${columnLetters(cIdx)}${rowNum}`;
          if (val === null || val === undefined || val === "") {
            return "";
          }
          if (typeof val === "number" && Number.isFinite(val)) {
            return `<c r="${ref}"${isHeader ? ' s="1"' : ""}><v>${val}</v></c>`;
          }
          if (typeof val === "boolean") {
            return `<c r="${ref}" t="b"${isHeader ? ' s="1"' : ""}><v>${val ? 1 : 0}</v></c>`;
          }
          const str = String(val);
          const safeStr = /^[=+\t\r@]/.test(str) ? `'${str}` : str;
          return `<c r="${ref}" t="inlineStr"${isHeader ? ' s="1"' : ""}><is><t xml:space="preserve">${escapeXml(safeStr)}</t></is></c>`;
        })
        .filter(Boolean)
        .join("");
      return `<row r="${rowNum}">${cellXml}</row>`;
    })
    .join("");

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheetData>${rowXml}</sheetData>
  ${drawingRelId ? `<drawing r:id="${escapeXml(drawingRelId)}"/>` : ""}
</worksheet>`;
}

function buildDrawingXml(charts: ExportedChartImage[], startRows: number[]): string {
  const EMU_PER_PX = 9525;
  const MAX_WIDTH_PX = 680;
  const anchors = charts
    .map((chart, idx) => {
      const safeW = Math.max(120, chart.widthPx);
      const safeH = Math.max(80, chart.heightPx);
      const scale = safeW > MAX_WIDTH_PX ? MAX_WIDTH_PX / safeW : 1;
      const cx = Math.round(safeW * scale * EMU_PER_PX);
      const cy = Math.round(safeH * scale * EMU_PER_PX);
      const row = startRows[idx] ?? idx * 24 + 1;
      const picId = idx + 1;
      const picName = escapeXml(chart.title || `Biểu đồ ${picId}`);
      return `<xdr:oneCellAnchor>
    <xdr:from>
      <xdr:col>0</xdr:col>
      <xdr:colOff>0</xdr:colOff>
      <xdr:row>${row}</xdr:row>
      <xdr:rowOff>0</xdr:rowOff>
    </xdr:from>
    <xdr:ext cx="${cx}" cy="${cy}"/>
    <xdr:pic>
      <xdr:nvPicPr>
        <xdr:cNvPr id="${picId}" name="${picName}"/>
        <xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr>
      </xdr:nvPicPr>
      <xdr:blipFill>
        <a:blip r:embed="rId${picId}"/>
        <a:stretch><a:fillRect/></a:stretch>
      </xdr:blipFill>
      <xdr:spPr>
        <a:xfrm>
          <a:off x="0" y="0"/>
          <a:ext cx="${cx}" cy="${cy}"/>
        </a:xfrm>
        <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
      </xdr:spPr>
    </xdr:pic>
    <xdr:clientData/>
  </xdr:oneCellAnchor>`;
    })
    .join("");

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  ${anchors}
</xdr:wsDr>`;
}

export function buildXlsxBytes(
  data: ExportReportData,
  charts: ExportedChartImage[] = [],
): Uint8Array {
  const sheets: Array<{
    name: string;
    rows: SheetCellValue[][];
    headerRowCount: number;
    hasDrawing?: boolean;
  }> = [];

  const summaryRows: SheetCellValue[][] = [
    ["Mục", "Nội dung"],
    ["Tiêu đề", data.title],
    ["Thời gian tạo", data.createdAtLabel],
  ];
  if (data.question) {
    summaryRows.push(["Câu hỏi", data.question]);
  }
  if (data.tablesUsed.length > 0) {
    summaryRows.push(["Bảng dữ liệu", data.tablesUsed.join(", ")]);
  }
  if (data.text) {
    summaryRows.push(["Tóm tắt phân tích", data.text]);
  }
  for (const insight of data.insights) {
    const label = insight.derivation
      ? `Điểm nổi bật (${displayDerivationLabel(insight.derivation)})`
      : "Điểm nổi bật";
    summaryRows.push([label, insight.claim]);
  }
  if (data.sql) {
    summaryRows.push(["Truy vấn SQL", data.sql]);
  }
  sheets.push({ name: "Tổng quan", rows: summaryRows, headerRowCount: 1 });

  if (data.table) {
    const dataRows: SheetCellValue[][] = [data.table.headers];
    for (const rawRow of data.table.rawRows) {
      dataRows.push(
        data.table.columns.map((col) => {
          const val = rawRow[col];
          if (typeof val === "number" && Number.isFinite(val)) return val;
          return displayCellValue(val, col);
        }),
      );
    }
    sheets.push({ name: "Dữ liệu", rows: dataRows, headerRowCount: 1 });
  }

  if (data.rootCause) {
    const rcaRows: SheetCellValue[][] = [
      ["Yếu tố / Nhánh", "Đóng góp (%)", "Chênh lệch", "Chi tiết"],
    ];
    for (const factor of data.rootCause.factors) {
      rcaRows.push([
        factor.label,
        factor.contributionPct !== undefined ? Number(factor.contributionPct.toFixed(2)) : "",
        factor.delta !== undefined ? Number(factor.delta.toFixed(2)) : "",
        factor.detail,
      ]);
    }
    sheets.push({ name: "Nguyên nhân gốc rễ", rows: rcaRows, headerRowCount: 1 });
  }

  const chartStartRows: number[] = [];
  if (charts.length > 0) {
    const chartSheetRows: SheetCellValue[][] = [["Biểu đồ phân tích"]];
    let currentRow = 1;
    for (const chart of charts) {
      while (chartSheetRows.length < currentRow) {
        chartSheetRows.push([]);
      }
      chartSheetRows.push([chart.title || "Biểu đồ"]);
      const imageAnchorRow = currentRow + 1;
      chartStartRows.push(imageAnchorRow);
      const scale = chart.widthPx > 680 ? 680 / chart.widthPx : 1;
      const scaledHeightPx = Math.max(80, Math.round(chart.heightPx * scale));
      const rowsSpan = Math.ceil(scaledHeightPx / 20) + 2;
      currentRow = imageAnchorRow + rowsSpan;
    }
    sheets.push({
      name: "Biểu đồ",
      rows: chartSheetRows,
      headerRowCount: 1,
      hasDrawing: true,
    });
  }

  const encoder = new TextEncoder();
  const hasCharts = charts.length > 0;
  const contentTypesOverrides = [
    ...sheets.map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    ),
    ...(hasCharts
      ? [
          '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>',
        ]
      : []),
  ].join("");
  const workbookSheets = sheets
    .map(
      (s, i) =>
        `<sheet name="${escapeXml(s.name.slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`,
    )
    .join("");
  const workbookRels = sheets
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
    )
    .join("");

  const entries: Array<{ name: string; data: Uint8Array }> = [
    {
      name: "[Content_Types].xml",
      data: encoder.encode(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${hasCharts ? '<Default Extension="png" ContentType="image/png"/>' : ""}
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${contentTypesOverrides}
</Types>`,
      ),
    },
    {
      name: "_rels/.rels",
      data: encoder.encode(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
      ),
    },
    {
      name: "xl/workbook.xml",
      data: encoder.encode(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${workbookSheets}</sheets>
</workbook>`,
      ),
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: encoder.encode(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${workbookRels}
  <Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
      ),
    },
    {
      name: "xl/styles.xml",
      data: encoder.encode(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/></font>
  </fonts>
  <fills count="2">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
  </fills>
  <borders count="1">
    <border><left/><right/><top/><bottom/><diagonal/></border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
  </cellXfs>
</styleSheet>`,
      ),
    },
  ];

  sheets.forEach((sheet, idx) => {
    const sheetNum = idx + 1;
    entries.push({
      name: `xl/worksheets/sheet${sheetNum}.xml`,
      data: encoder.encode(
        buildWorksheetXml(sheet.rows, sheet.headerRowCount, sheet.hasDrawing ? "rId1" : undefined),
      ),
    });
    if (sheet.hasDrawing) {
      entries.push({
        name: `xl/worksheets/_rels/sheet${sheetNum}.xml.rels`,
        data: encoder.encode(
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>
</Relationships>`,
        ),
      });
    }
  });

  if (charts.length > 0) {
    entries.push({
      name: "xl/drawings/drawing1.xml",
      data: encoder.encode(buildDrawingXml(charts, chartStartRows)),
    });
    const drawingRels = charts
      .map(
        (_, i) =>
          `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image${i + 1}.png"/>`,
      )
      .join("");
    entries.push({
      name: "xl/drawings/_rels/drawing1.xml.rels",
      data: encoder.encode(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${drawingRels}
</Relationships>`,
      ),
    });
    charts.forEach((chart, idx) => {
      entries.push({
        name: `xl/media/image${idx + 1}.png`,
        data: chart.pngBytes,
      });
    });
  }

  return createZipStore(entries);
}

const SVG_STYLE_PROPS = [
  "fill",
  "stroke",
  "stroke-width",
  "stroke-dasharray",
  "opacity",
  "font-family",
  "font-size",
  "font-weight",
  "text-anchor",
  "dominant-baseline",
] as const;

function inlineSvgStyles(orig: Element, clone: Element): void {
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    const computed = window.getComputedStyle(orig);
    if (clone instanceof SVGElement || clone instanceof HTMLElement) {
      for (const prop of SVG_STYLE_PROPS) {
        const val = computed.getPropertyValue(prop);
        if (val) {
          clone.style.setProperty(prop, val);
        }
      }
    }
  }
  const origChildren = orig.children;
  const cloneChildren = clone.children;
  const count = Math.min(origChildren.length, cloneChildren.length);
  for (let i = 0; i < count; i += 1) {
    inlineSvgStyles(origChildren[i]!, cloneChildren[i]!);
  }
}

async function svgElementToPng(svg: SVGSVGElement): Promise<ExportedChartImage | null> {
  if (typeof document === "undefined" || typeof XMLSerializer === "undefined") return null;
  const rect = svg.getBoundingClientRect();
  const widthPx = Math.round(rect.width || Number(svg.getAttribute("width")) || 640);
  const heightPx = Math.round(rect.height || Number(svg.getAttribute("height")) || 320);
  if (widthPx < 120 || heightPx < 60) return null;

  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(widthPx));
  clone.setAttribute("height", String(heightPx));
  if (!clone.getAttribute("viewBox")) {
    clone.setAttribute("viewBox", `0 0 ${widthPx} ${heightPx}`);
  }
  inlineSvgStyles(svg, clone);

  const svgMarkup = new XMLSerializer().serializeToString(clone);
  const svgBlob = new Blob([svgMarkup], { type: "image/svg+xml;charset=utf-8" });
  const svgUrl = URL.createObjectURL(svgBlob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("Failed to load SVG image"));
      image.src = svgUrl;
    });

    const scale = 2;
    const canvas = document.createElement("canvas");
    canvas.width = widthPx * scale;
    canvas.height = heightPx * scale;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, widthPx, heightPx);

    const pngBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((blob) => resolve(blob), "image/png");
    });
    if (!pngBlob) return null;
    const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
    return { widthPx, heightPx, pngBytes };
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}

export async function captureChartsFromElement(
  container: HTMLElement | null | undefined,
): Promise<ExportedChartImage[]> {
  if (!container) return [];
  const svgs = Array.from(container.querySelectorAll("svg"));
  const charts: ExportedChartImage[] = [];

  for (const svg of svgs) {
    if (svg.closest("button") || svg.getAttribute("aria-hidden") === "true") {
      const rect = svg.getBoundingClientRect();
      if (rect.width < 120 || rect.height < 60) continue;
    }
    const rendered = await svgElementToPng(svg);
    if (!rendered) continue;
    const headingText = svg
      .closest("[data-chart-container], .rounded-xl, .space-y-3")
      ?.querySelector("h2, h3, h4, span.font-semibold")
      ?.textContent?.trim();
    charts.push({
      ...rendered,
      title: headingText || `Biểu đồ ${charts.length + 1}`,
    });
  }

  return charts;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  if (typeof document === "undefined" || typeof URL.createObjectURL !== "function") return;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function printReportHtml(html: string): boolean {
  if (typeof document === "undefined") return false;
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  iframe.setAttribute("aria-hidden", "true");
  document.body.appendChild(iframe);

  const cleanup = () => {
    setTimeout(() => {
      if (iframe.parentNode) {
        iframe.parentNode.removeChild(iframe);
      }
    }, 1000);
  };

  try {
    const doc = iframe.contentDocument ?? iframe.contentWindow?.document;
    if (doc && iframe.contentWindow) {
      doc.open();
      doc.write(html);
      doc.close();
      iframe.contentWindow.focus();
      iframe.contentWindow.print();
      cleanup();
      return true;
    }
  } catch {
    cleanup();
  }

  if (typeof window !== "undefined" && typeof window.open === "function") {
    const popup = window.open("", "_blank");
    if (popup) {
      popup.document.open();
      popup.document.write(html);
      popup.document.close();
      popup.focus();
      popup.print();
      return true;
    }
  }
  return false;
}

export async function exportAnswerAsync(
  input: ExportableAnswer,
  format: AnswerExportFormat,
  sourceElement?: HTMLElement | null,
): Promise<boolean> {
  if (format !== "xlsx") {
    return exportAnswer(input, format);
  }
  const data = extractExportReportData(input);
  const filename = buildExportFileName(data.title, "xlsx");
  const charts = await captureChartsFromElement(sourceElement);
  const bytes = buildXlsxBytes(data, charts);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  triggerBlobDownload(
    new Blob([buffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
    filename,
  );
  return true;
}

export function exportAnswer(
  input: ExportableAnswer,
  format: AnswerExportFormat,
): boolean {
  const data = extractExportReportData(input);
  if (format === "pdf") {
    return printReportHtml(buildPrintableHtml(data));
  }

  const filename = buildExportFileName(data.title, format);
  if (format === "doc") {
    const html = buildWordHtml(data);
    triggerBlobDownload(new Blob([html], { type: "application/msword;charset=utf-8" }), filename);
    return true;
  }
  if (format === "xlsx") {
    const bytes = buildXlsxBytes(data);
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    triggerBlobDownload(
      new Blob([buffer], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
      filename,
    );
    return true;
  }
  if (format === "csv") {
    const csv = buildCsvReport(data);
    triggerBlobDownload(new Blob([csv], { type: "text/csv;charset=utf-8" }), filename);
    return true;
  }

  const md = buildMarkdownReport(data);
  triggerBlobDownload(new Blob([md], { type: "text/markdown;charset=utf-8" }), filename);
  return true;
}
