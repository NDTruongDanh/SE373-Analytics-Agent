import {
  readRcaRelativeChange,
  type InsightReport,
  type RootCauseAnswer,
  type SQLAnswer,
  type TimePeriod,
} from "@shared/contracts";
import type { ChatRootCauseState, ChatVizState } from "@/chat";
import {
  displayCellValue,
  displayColumnLabel,
  displayDerivationLabel,
  formatDisplayTitle,
} from "@/lib/vietnameseLabels";
import {
  buildRcaCausalNarrative,
  computeRcaOffsettingSummary,
  formatFactorPeriodSummary,
  formatMetricValue,
  formatPeriodRange,
  formatRcaPathLabel,
  formatRcaSummaryNatural,
  formatSignedDelta,
  formatSignedPct,
  hasFalseRcaPremise,
  resolveRcaSteps,
  type RcaOffsettingSummary,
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
  question?: string;
  metricName: string;
  metricType?: "additive" | "ratio";
  baselineVal?: number;
  currentVal?: number;
  absDelta?: number;
  pctDelta?: number;
  relativeChangePct?: number | null;
  baselinePeriod?: TimePeriod;
  currentPeriod?: TimePeriod;
  falsePremise: boolean;
  mathVerified: boolean;
  mixedCauseAxes: boolean;
  offsettingSummary: RcaOffsettingSummary | null;
  summary?: string;
  factors: Array<{
    label: string;
    detail: string;
    contributionPct?: number;
    delta?: number;
    status?: string;
    axis?: "formula" | "dimension";
    factorMovement?: string | null;
    grossSharePct?: number | null;
  }>;
}

export interface ExportReportData {
  title: string;
  question?: string;
  createdAtLabel: string;
  text: string;
  insights: InsightReport["insights"];
  caveats: string[];
  narrativeDowngraded: boolean;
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

const TRUNCATION_NOTICE =
  "Kết quả truy vấn đã bị cắt bớt; không suy diễn tổng hoặc tỷ trọng từ tập dữ liệu xem trước.";

function extractRootCauseData(rca: ChatRootCauseState | null | undefined): ExportRootCauseData | null {
  if (!rca) return null;
  const answer: RootCauseAnswer | null = rca.answer;
  const plan = rca.plan;
  const resolvedSteps = resolveRcaSteps(rca.steps, plan, answer);
  const falsePremise = hasFalseRcaPremise(rca);
  const metricName = rca.metricName ?? answer?.metricName ?? plan?.metricName ?? "Chỉ số";
  const metricType = answer?.metricType ?? plan?.metricType ?? "additive";
  const baselineVal = rca.baselineVal ?? answer?.baselineVal ?? plan?.baselineVal;
  const currentVal = rca.currentVal ?? answer?.currentVal ?? plan?.currentVal;
  const absDelta = rca.absDelta ?? answer?.absDelta ?? plan?.absDelta;
  const relativeChangePct =
    baselineVal === 0
      ? null
      : rca.relativeChangePct !== undefined
        ? rca.relativeChangePct
        : answer
          ? readRcaRelativeChange(answer)
          : plan
            ? readRcaRelativeChange(plan)
            : rca.pctDelta;
  const baselinePeriod = rca.baselinePeriod ?? answer?.baselinePeriod ?? plan?.baselinePeriod;
  const currentPeriod = rca.currentPeriod ?? answer?.currentPeriod ?? plan?.currentPeriod;
  const question = answer?.question ?? plan?.question;
  const mathVerified = answer ? answer.mathVerified : true;
  const mixedCauseAxes = Boolean(
    answer?.primaryCauses.some((cause) => cause.axis === "formula") &&
      answer.primaryCauses.some((cause) => cause.axis === "dimension"),
  );
  const offsettingSummary = computeRcaOffsettingSummary({
    answer,
    steps: resolvedSteps,
    absDelta,
    metricType,
    mixedCauseAxes,
  });

  const rcaReportMd = answer?.finalReportMarkdown?.trim();
  const rcaMessage = rca.message?.trim();
  let summary: string | undefined;
  if (falsePremise) {
    const actualDirection =
      absDelta !== undefined ? (absDelta >= 0 ? "tăng" : "giảm") : "biến động";
    summary =
      rcaMessage ||
      rcaReportMd ||
      `Dữ liệu thực tế cho thấy ${metricName} ${actualDirection} so với kỳ gốc, trái với tiền đề của câu hỏi nên hệ thống đã dừng phân rã để tránh bịa nguyên nhân.`;
  } else {
    summary =
      answer?.narrativeVi?.trim() ||
      (answer
        ? buildRcaCausalNarrative({
            primaryCauses: answer.primaryCauses,
            metricName,
            metricType,
            baselineVal,
            currentVal,
            absDelta,
            pctDelta: relativeChangePct,
            steps: resolvedSteps,
          }) ?? undefined
        : undefined) ||
      (rcaMessage && rcaMessage !== rcaReportMd ? rcaMessage : undefined);
  }

  const factors: ExportRootCauseData["factors"] = [];
  if (answer?.primaryCauses && answer.primaryCauses.length > 0) {
    for (const cause of answer.primaryCauses) {
      const label = formatRcaPathLabel(
        cause.dimensionPath,
        cause.dimensionValue ?? cause.dimensionOrFactor,
      );
      const naturalSummary = cause.summaryVi ? formatRcaSummaryNatural(cause.summaryVi) : "";
      const detail = naturalSummary || (cause.hypothesis ?? "");
      const factorMovement =
        cause.axis === "formula" && cause.periodValues && !naturalSummary.includes("từ ")
          ? formatFactorPeriodSummary(cause.dimensionOrFactor, cause.periodValues)
          : null;
      const grossSharePct =
        offsettingSummary && offsettingSummary.grossMovement > 0
          ? (Math.abs(cause.delta) / offsettingSummary.grossMovement) * 100
          : null;
      factors.push({
        label,
        detail,
        contributionPct: cause.contributionPct,
        delta: cause.delta,
        axis: cause.axis,
        factorMovement,
        grossSharePct,
      });
    }
  } else {
    for (const step of resolvedSteps) {
      const label = formatRcaPathLabel(
        step.dimensionPath,
        step.dimensionValue ?? step.dimensionOrFactor,
      );
      const grossSharePct =
        offsettingSummary && offsettingSummary.grossMovement > 0
          ? (Math.abs(step.delta) / offsettingSummary.grossMovement) * 100
          : null;
      factors.push({
        label,
        detail: step.hypothesis ?? step.errorMessage ?? "",
        contributionPct: step.contributionPct,
        delta: step.delta,
        status: step.status,
        axis: step.axis,
        grossSharePct,
      });
    }
  }

  return {
    question,
    metricName,
    metricType,
    baselineVal,
    currentVal,
    absDelta,
    pctDelta: rca.pctDelta ?? answer?.pctDelta,
    relativeChangePct,
    baselinePeriod,
    currentPeriod,
    falsePremise,
    mathVerified,
    mixedCauseAxes,
    offsettingSummary,
    summary,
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
  const caveats = (input.viz?.report.caveats ?? [])
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
  if (
    input.viz?.truncated &&
    !caveats.some((c) => /(truncat|bị cắt|partial result)/i.test(c))
  ) {
    caveats.push(TRUNCATION_NOTICE);
  }

  const trimmedText = input.text.trim();
  const rcaReportMd = input.rootCause?.answer?.finalReportMarkdown?.trim();
  const hidePlainText = Boolean(
    input.rootCause &&
      (hasFalseRcaPremise(input.rootCause) ||
        (Boolean(rcaReportMd) && trimmedText === rcaReportMd)),
  );

  return {
    title,
    question: input.question?.trim() || undefined,
    createdAtLabel: formatCreatedAt(input.createdAt),
    text: hidePlainText ? "" : trimmedText,
    insights: input.viz?.report.insights ?? [],
    caveats,
    narrativeDowngraded: Boolean(input.viz?.narrativeDowngraded),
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

  if (data.caveats.length > 0) {
    lines.push("## Lưu ý & giới hạn dữ liệu", "");
    for (const caveat of data.caveats) {
      lines.push(`- ${caveat}`);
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

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(parts.join(""));
}

function toPngDataUrl(chart: ExportedChartImage): string {
  return `data:image/png;base64,${bytesToBase64(chart.pngBytes)}`;
}

function formatInlineMarkdownHtml(text: string): string {
  let out = escapeHtml(text);
  const codeTokens: string[] = [];
  out = out.replace(/`([^`\n]+)`/g, (_match, codeText: string) => {
    const token = `\uE000CODE_${codeTokens.length}\uE001`;
    codeTokens.push(`<code>${codeText}</code>`);
    return token;
  });
  out = out.replace(/\*\*\*([^*\n]+)\*\*\*/g, "<strong><em>$1</em></strong>");
  out = out.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(?<![\p{L}\p{N}_])__([^_\n]+)__(?![\p{L}\p{N}_])/gu, "<strong>$1</strong>");
  out = out.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");
  out = out.replace(/(?<![\p{L}\p{N}_])_([^_\n]+)_(?![\p{L}\p{N}_])/gu, "<em>$1</em>");
  out = out.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
  out = out.replace(/\uE000CODE_(\d+)\uE001/g, (_match, idx: string) => codeTokens[Number(idx)] ?? "");
  return out;
}

function markdownToSafeHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const html: string[] = [];
  let inList: "ul" | "ol" | null = null;
  let inCode = false;
  let codeLines: string[] = [];
  let quoteLines: string[] = [];
  let tableRows: string[][] = [];

  const flushList = () => {
    if (inList) {
      html.push(`</${inList}>`);
      inList = null;
    }
  };

  const flushQuote = () => {
    if (quoteLines.length === 0) return;
    const paragraphs = quoteLines
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((line) => `<p>${formatInlineMarkdownHtml(line)}</p>`)
      .join("");
    html.push(`<blockquote class="md-quote">${paragraphs || "<p></p>"}</blockquote>`);
    quoteLines = [];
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
      flushQuote();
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
      flushQuote();
      flushTable();
      continue;
    }

    if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
      flushList();
      flushQuote();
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

    const quoteMatch = /^>\s?(.*)$/.exec(trimmed);
    if (quoteMatch) {
      flushList();
      quoteLines.push(quoteMatch[1] ?? "");
      continue;
    }
    flushQuote();

    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushList();
      html.push('<hr class="md-hr" />');
      continue;
    }

    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      flushList();
      const level = Math.min(headingMatch[1]!.length + 1, 6);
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
  flushQuote();
  flushTable();
  if (inCode) {
    html.push(`<pre class="code-block"><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
  }
  return html.join("\n");
}

function renderChartFigureHtml(chart: ExportedChartImage): string {
  const titleHtml = chart.title
    ? `<figcaption class="chart-title">${escapeHtml(chart.title)}</figcaption>`
    : "";
  return `<figure class="chart-figure">
    ${titleHtml}
    <img src="${toPngDataUrl(chart)}" alt="${escapeHtml(chart.title || "Biểu đồ phân tích")}" width="${Math.round(chart.widthPx)}" height="${Math.round(chart.heightPx)}" />
  </figure>`;
}

function renderKpiCardHtml(label: string, value: string, subtext?: string, valueClass = ""): string {
  return `<div class="kpi-card">
    <div class="kpi-label">${escapeHtml(label)}</div>
    <div class="kpi-value${valueClass ? ` ${valueClass}` : ""}">${escapeHtml(value)}</div>
    ${subtext ? `<div class="kpi-subtext">${escapeHtml(subtext)}</div>` : ""}
  </div>`;
}

function renderRootCauseSectionHtml(
  rca: ExportRootCauseData,
  charts: ExportedChartImage[],
  layout: "pdf" | "word",
): string {
  const parts: string[] = [];
  const baseStr =
    rca.baselineVal !== undefined
      ? formatMetricValue(rca.baselineVal, rca.metricName, rca.metricType)
      : "—";
  const currStr =
    rca.currentVal !== undefined
      ? formatMetricValue(rca.currentVal, rca.metricName, rca.metricType)
      : "—";
  const baseRange = formatPeriodRange(rca.baselinePeriod);
  const currRange = formatPeriodRange(rca.currentPeriod);
  const deltaSummary =
    rca.absDelta !== undefined
      ? `${formatSignedDelta(rca.absDelta, rca.metricName, rca.metricType)}${
          rca.relativeChangePct === null
            ? " (không xác định % tương đối)"
            : rca.relativeChangePct !== undefined
              ? ` (${formatSignedPct(rca.relativeChangePct)})`
              : ""
        }`
      : "—";
  const hasKpis =
    rca.baselineVal !== undefined ||
    rca.currentVal !== undefined ||
    rca.absDelta !== undefined;

  if (rca.falsePremise) {
    parts.push(`<div class="rca-header">
      <span class="tag tag-danger">Tiền đề không khớp dữ liệu</span>
      <h2 class="text-danger">Tiền đề câu hỏi không chính xác</h2>
      ${rca.question ? `<p class="rca-subtitle">${escapeHtml(rca.question)}</p>` : ""}
    </div>`);
    parts.push(`<div class="callout callout-danger">
      <div class="callout-title">Dừng phân rã để tránh suy diễn sai</div>
      <div class="callout-body">${formatInlineMarkdownHtml(rca.summary ?? "")}</div>
    </div>`);
    if (hasKpis) {
      parts.push(`<div class="kpi-grid">
        ${renderKpiCardHtml("Kỳ cơ sở", baseStr, baseRange)}
        ${renderKpiCardHtml("Kỳ phân tích", currStr, currRange)}
        ${renderKpiCardHtml("Biến động thực tế", deltaSummary)}
      </div>`);
    }
    return `<section class="report-section rca-section">${parts.join("\n")}</section>`;
  }

  parts.push(`<div class="rca-header">
    <span class="tag tag-info">Phân tích nguyên nhân</span>
    <h2>${escapeHtml(rca.question || "Phân tích nguyên nhân gốc rễ")}</h2>
  </div>`);

  if (!rca.mathVerified) {
    parts.push(`<div class="callout callout-warning">
      <div class="callout-title">Tỷ lệ đóng góp cần được đọc thận trọng</div>
      <div class="callout-body">Chưa xác minh được tỷ lệ đóng góp của các nguyên nhân so với biến động tổng.</div>
    </div>`);
  }

  if (hasKpis) {
    const deltaClass = (rca.absDelta ?? 0) < 0 ? "text-danger" : "text-primary";
    parts.push(`<div class="kpi-grid">
      ${renderKpiCardHtml("Kỳ mốc", baseStr, baseRange)}
      ${renderKpiCardHtml("Kỳ phân tích", currStr, currRange)}
      ${renderKpiCardHtml("Biến động tổng", deltaSummary, undefined, deltaClass)}
    </div>`);
  }

  if (rca.summary) {
    const paragraphs = rca.summary
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (paragraphs.length > 0) {
      parts.push(`<div class="narrative-box">
        <div class="narrative-title">Giải thích nguyên nhân</div>
        ${paragraphs.map((p) => `<p>${formatInlineMarkdownHtml(p)}</p>`).join("\n")}
      </div>`);
    }
  }

  if (rca.offsettingSummary) {
    const os = rca.offsettingSummary;
    parts.push(`<div class="callout callout-warning">
      <div class="callout-title">Các nhóm tăng và giảm bù trừ lẫn nhau</div>
      <div class="callout-body">
        Có ${os.positiveCount} nhánh tăng (tổng ${escapeHtml(formatSignedDelta(os.positiveSum, rca.metricName, rca.metricType))}) và ${os.negativeCount} nhánh giảm (tổng ${escapeHtml(formatSignedDelta(os.negativeSum, rca.metricName, rca.metricType))}). Tổng mức tăng và giảm trước khi bù trừ là <strong>${escapeHtml(formatMetricValue(os.grossMovement, rca.metricName, rca.metricType))}</strong>${os.isNearZeroNet ? "; biến động ròng gần 0 nên tỷ trọng % theo biến động ròng có thể vượt 100%." : "."}
      </div>
    </div>`);
  }

  if (charts.length > 0) {
    parts.push(`<div class="rca-charts">
      <h3>Biểu đồ đóng góp</h3>
      ${charts.map((chart) => renderChartFigureHtml(chart)).join("\n")}
    </div>`);
  }

  parts.push(`<h3>Nguyên nhân chính và mức đóng góp (${rca.factors.length})</h3>`);
  if (rca.mixedCauseAxes) {
    parts.push(`<p class="muted-note">Các yếu tố cấu thành chỉ số và các phân khúc giải thích cùng một biến động. Không cộng tỷ lệ giữa hai nhóm.</p>`);
  }

  if (rca.factors.length === 0) {
    parts.push(`<div class="empty-note">Không xác định được nguyên nhân cốt lõi vượt ngưỡng ý nghĩa.</div>`);
  } else if (layout === "pdf") {
    const cards = rca.factors
      .map((f, index) => {
        const isNeg = (f.delta ?? 0) < 0;
        const barWidth = Math.min(100, Math.max(4, Math.abs(f.contributionPct ?? 0)));
        const deltaStr =
          f.delta !== undefined
            ? `${f.axis === "formula" ? "Tác động: " : ""}${formatSignedDelta(f.delta, rca.metricName, rca.metricType)}`
            : "—";
        const contribStr =
          f.contributionPct !== undefined ? formatContributionPct(f.contributionPct) : "—";
        const axisBadge =
          rca.mixedCauseAxes && f.axis
            ? `<span class="tag tag-neutral">${f.axis === "formula" ? "Yếu tố cấu thành" : "Phân khúc"}</span>`
            : "";
        return `<li class="cause-card ${isNeg ? "cause-negative" : "cause-positive"}">
          <div class="cause-row">
            <div class="cause-main">
              <div class="cause-title-line">
                <span class="cause-index">${index + 1}</span>
                <strong class="cause-label">${escapeHtml(f.label)}</strong>
                ${axisBadge}
              </div>
              ${f.factorMovement ? `<p class="cause-movement">${escapeHtml(f.factorMovement)}</p>` : ""}
              ${f.detail ? `<p class="cause-detail">${formatInlineMarkdownHtml(f.detail)}</p>` : ""}
            </div>
            <div class="cause-metrics">
              <div class="cause-delta ${isNeg ? "text-danger" : "text-primary"}">${escapeHtml(deltaStr)}</div>
              <div class="cause-contrib">Đóng góp: ${escapeHtml(contribStr)}</div>
              ${f.grossSharePct !== undefined && f.grossSharePct !== null ? `<div class="cause-gross">Tỷ trọng gộp: ${f.grossSharePct.toFixed(1)}%</div>` : ""}
            </div>
          </div>
          <div class="progress-track">
            <div class="progress-fill ${isNeg ? "fill-danger" : "fill-primary"}" style="width: ${barWidth.toFixed(2)}%;"></div>
          </div>
        </li>`;
      })
      .join("\n");
    parts.push(`<ul class="cause-list">${cards}</ul>`);
  } else {
    const factorRows = rca.factors
      .map(
        (f) =>
          `<tr>
            <td>${escapeHtml(f.label)}</td>
            <td>${escapeHtml(f.contributionPct !== undefined ? formatContributionPct(f.contributionPct) : "—")}</td>
            <td>${escapeHtml(f.delta !== undefined ? formatSignedDelta(f.delta, rca.metricName, rca.metricType) : "—")}</td>
            <td>${formatInlineMarkdownHtml(f.detail)}</td>
          </tr>`,
      )
      .join("");
    parts.push(`<table class="data-table">
      <thead><tr><th>Yếu tố / Nhánh</th><th>Đóng góp</th><th>Chênh lệch</th><th>Chi tiết</th></tr></thead>
      <tbody>${factorRows}</tbody>
    </table>`);
  }

  return `<section class="report-section rca-section">${parts.join("\n")}</section>`;
}

function buildReportBodyHtml(
  data: ExportReportData,
  charts: ExportedChartImage[] = [],
  options?: { includeSql?: boolean; layout?: "pdf" | "word" },
): string {
  const includeSql = options?.includeSql ?? false;
  const layout = options?.layout ?? "pdf";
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
        <div class="answer-card markdown-body">${markdownToSafeHtml(data.text)}</div>
      </section>`,
    );
  }

  if (data.rootCause) {
    sections.push(renderRootCauseSectionHtml(data.rootCause, charts, layout));
  } else if (charts.length > 0) {
    sections.push(
      `<section class="report-section">
        <h2>Biểu đồ phân tích</h2>
        ${charts.map((chart) => renderChartFigureHtml(chart)).join("\n")}
      </section>`,
    );
  }

  if (data.narrativeDowngraded || data.caveats.length > 0 || data.insights.length > 0) {
    const insightParts: string[] = [];
    if (data.narrativeDowngraded) {
      insightParts.push(`<div class="callout callout-info">
        <div class="callout-title">Chế độ trình bày an toàn</div>
        <div class="callout-body">Một số nhận định tường thuật đã được hạ cấp để đảm bảo mọi con số đều khớp với bảng dữ liệu thực thi.</div>
      </div>`);
    }
    if (data.caveats.length > 0) {
      insightParts.push(`<div class="callout callout-warning">
        <div class="callout-title">Lưu ý &amp; giới hạn dữ liệu</div>
        <div class="callout-body">
          <ul>${data.caveats.map((c) => `<li>${escapeHtml(c)}</li>`).join("")}</ul>
        </div>
      </div>`);
    }
    if (data.insights.length > 0) {
      const cards = data.insights
        .map((insight) => {
          const derivBadge = insight.derivation
            ? `<span class="tag tag-info">${escapeHtml(displayDerivationLabel(insight.derivation))}</span>`
            : "";
          const evidencePills =
            insight.evidence && insight.evidence.length > 0
              ? `<div class="evidence-list">${insight.evidence
                  .map(
                    (ev) =>
                      `<span class="evidence-pill">${escapeHtml(
                        `${displayColumnLabel(ev.column)} · ${displayCellValue(ev.rowKey)} = ${displayCellValue(ev.value, ev.column)}`,
                      )}</span>`,
                  )
                  .join("")}</div>`
              : "";
          return `<li class="insight-card">
            <div class="insight-claim">${derivBadge}<span>${escapeHtml(insight.claim)}</span></div>
            ${evidencePills}
          </li>`;
        })
        .join("\n");
      insightParts.push(`<h2>Điểm nổi bật</h2><ul class="insight-list">${cards}</ul>`);
    }
    sections.push(`<section class="report-section">${insightParts.join("\n")}</section>`);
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

  if (includeSql && data.sql) {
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
  @page { size: A4; margin: 14mm 15mm; }
  * {
    box-sizing: border-box;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  body {
    font-family: system-ui, "Segoe UI", Arial, Helvetica, sans-serif;
    color: #0f172a;
    line-height: 1.55;
    font-size: 10.5pt;
    margin: 0;
    padding: 20px;
    background: #ffffff;
  }
  .report-header {
    border-bottom: 2px solid #1b4965;
    padding-bottom: 10px;
    margin-bottom: 14px;
  }
  .report-header h1 {
    margin: 0 0 6px 0;
    font-size: 17pt;
    line-height: 1.25;
    color: #0f172a;
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: 16px;
    font-size: 9pt;
    color: #475569;
  }
  .question-box {
    background: #f8fafc;
    border: 1px solid #e2e8f0;
    border-left: 4px solid #1b4965;
    padding: 10px 14px;
    margin-bottom: 16px;
    border-radius: 6px;
  }
  .section-label {
    font-size: 8pt;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: #1b4965;
    margin-bottom: 4px;
  }
  .question-box p { margin: 0; }
  .report-section { margin-bottom: 18px; }
  .report-section:last-child { margin-bottom: 0; }
  h2 {
    font-size: 13pt;
    color: #102d40;
    border-bottom: 1px solid #e2e8f0;
    padding-bottom: 4px;
    margin: 0 0 10px 0;
    break-after: avoid;
    page-break-after: avoid;
  }
  h3, h4, h5, h6 {
    margin: 12px 0 6px 0;
    color: #102d40;
    font-size: 11pt;
    break-after: avoid;
    page-break-after: avoid;
  }
  p { margin: 0 0 8px 0; }
  p:last-child { margin-bottom: 0; }
  ul, ol { margin: 0 0 10px 0; padding-left: 20px; }
  li { margin-bottom: 4px; }
  .answer-card {
    border: 1px solid #cbd5e1;
    border-left: 3px solid #1b4965;
    border-radius: 10px;
    padding: 12px 14px;
    background: #ffffff;
  }
  .md-quote {
    margin: 8px 0;
    padding: 6px 12px;
    border-left: 3px solid #94a3b8;
    background: #f8fafc;
    color: #334155;
  }
  .md-hr {
    border: 0;
    border-top: 1px solid #e2e8f0;
    margin: 12px 0;
  }
  .tag {
    display: inline-block;
    font-size: 8pt;
    padding: 2px 8px;
    border-radius: 999px;
    font-weight: 600;
    vertical-align: middle;
  }
  .tag-info { background: #e8f0f5; color: #0369a1; }
  .tag-danger { background: #fef2f2; color: #b91c1c; border: 1px solid #fecaca; }
  .tag-neutral { background: #f1f5f9; color: #475569; }
  .text-danger { color: #b91c1c; }
  .text-primary { color: #1b4965; }
  .rca-header { margin-bottom: 10px; }
  .rca-header h2 { border-bottom: 0; padding-bottom: 0; margin: 6px 0 0 0; }
  .rca-subtitle { margin: 4px 0 0 0; color: #475569; font-size: 9.5pt; }
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px;
    margin-bottom: 12px;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .kpi-card {
    background: #f8fafc;
    border: 1px solid #e2e8f0;
    border-radius: 8px;
    padding: 10px 12px;
  }
  .kpi-label { font-size: 8.5pt; font-weight: 600; color: #475569; margin-bottom: 4px; }
  .kpi-value { font-size: 12.5pt; font-weight: 700; color: #0f172a; font-variant-numeric: tabular-nums; }
  .kpi-subtext { font-size: 8.5pt; color: #64748b; margin-top: 3px; font-variant-numeric: tabular-nums; }
  .narrative-box {
    border: 1px solid #cbd5e1;
    border-left: 3px solid #1b4965;
    border-radius: 8px;
    background: #f8fafc;
    padding: 12px 14px;
    margin-bottom: 12px;
  }
  .narrative-title {
    font-size: 11.5pt;
    font-weight: 700;
    color: #1b4965;
    margin-bottom: 6px;
  }
  .callout {
    border-radius: 8px;
    padding: 10px 12px;
    margin-bottom: 12px;
    border: 1px solid transparent;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .callout-title { font-weight: 700; font-size: 9.5pt; margin-bottom: 3px; }
  .callout-body { font-size: 9.5pt; }
  .callout-body ul { margin: 4px 0 0 0; }
  .callout-warning { background: #fef3c7; border-color: #fde68a; color: #92400e; }
  .callout-danger { background: #fef2f2; border-color: #fecaca; color: #991b1b; }
  .callout-info { background: #f0f9ff; border-color: #bae6fd; color: #0369a1; }
  .chart-figure {
    margin: 0 0 12px 0;
    padding: 10px 12px;
    border: 1px solid #e2e8f0;
    border-radius: 8px;
    background: #ffffff;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .chart-title { font-size: 9.5pt; font-weight: 600; color: #1e293b; margin-bottom: 8px; }
  .chart-figure img { max-width: 100%; height: auto; display: block; margin: 0 auto; }
  .muted-note { font-size: 9.5pt; color: #475569; margin-bottom: 10px; }
  .empty-note {
    border: 1px dashed #cbd5e1;
    border-radius: 8px;
    padding: 10px 12px;
    color: #475569;
  }
  .cause-list { list-style: none; padding: 0; margin: 0; }
  .cause-card {
    border: 1px solid #e2e8f0;
    border-left: 3px solid #1b4965;
    border-radius: 8px;
    padding: 10px 12px;
    margin-bottom: 10px;
    background: #ffffff;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .cause-card.cause-negative { border-left-color: #b91c1c; }
  .cause-row {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 12px;
    margin-bottom: 8px;
  }
  .cause-main { flex: 1 1 auto; min-width: 0; }
  .cause-title-line { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 4px; }
  .cause-index {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    border-radius: 4px;
    background: #f1f5f9;
    color: #475569;
    font-size: 8.5pt;
    font-weight: 700;
  }
  .cause-label { font-size: 10pt; color: #0f172a; }
  .cause-movement { font-size: 8.5pt; color: #475569; margin: 0 0 3px 0; }
  .cause-detail { font-size: 9.5pt; color: #1e293b; margin: 0; }
  .cause-metrics { flex: 0 0 auto; text-align: right; font-variant-numeric: tabular-nums; }
  .cause-delta { font-size: 10pt; font-weight: 700; }
  .cause-contrib { font-size: 9pt; font-weight: 600; color: #0f172a; }
  .cause-gross { font-size: 8.5pt; color: #64748b; }
  .progress-track {
    height: 8px;
    width: 100%;
    border-radius: 999px;
    background: #f1f5f9;
    overflow: hidden;
  }
  .progress-fill { height: 100%; border-radius: 999px; }
  .fill-primary { background: #1b4965; }
  .fill-danger { background: #b91c1c; }
  .insight-list { list-style: none; padding: 0; margin: 0; }
  .insight-card {
    border: 1px solid #e2e8f0;
    border-radius: 8px;
    padding: 9px 12px;
    margin-bottom: 8px;
    background: #ffffff;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .insight-claim { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; font-weight: 500; }
  .evidence-list { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
  .evidence-pill {
    display: inline-block;
    font-size: 8pt;
    padding: 2px 8px;
    border-radius: 999px;
    border: 1px solid #cbd5e1;
    background: #f8fafc;
    color: #334155;
    font-variant-numeric: tabular-nums;
  }
  .data-table {
    width: 100%;
    border-collapse: collapse;
    margin-top: 8px;
    font-size: 9pt;
  }
  .data-table thead { display: table-header-group; }
  .data-table tr { break-inside: avoid; page-break-inside: avoid; }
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
    font-size: 9pt;
  }
  @media print {
    body { padding: 0; }
  }
`;

export function buildPrintableHtml(
  data: ExportReportData,
  charts: ExportedChartImage[] = [],
  options?: { includeSql?: boolean },
): string {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(data.title)}</title>
  <style>${REPORT_CSS}</style>
</head>
<body>
${buildReportBodyHtml(data, charts, { includeSql: options?.includeSql ?? false, layout: "pdf" })}
</body>
</html>`;
}

export function buildWordHtml(
  data: ExportReportData,
  charts: ExportedChartImage[] = [],
  options?: { includeSql?: boolean },
): string {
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
${buildReportBodyHtml(data, charts, { includeSql: options?.includeSql ?? true, layout: "word" })}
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
  "fill-opacity",
  "stroke",
  "stroke-width",
  "stroke-dasharray",
  "stroke-opacity",
  "stroke-linecap",
  "stroke-linejoin",
  "opacity",
  "visibility",
  "font-family",
  "font-size",
  "font-weight",
  "letter-spacing",
  "text-anchor",
  "dominant-baseline",
] as const;

function parseCssRgb(color: string): [number, number, number] | null {
  const trimmed = color.trim().toLowerCase();
  const rgbMatch = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/.exec(trimmed);
  if (rgbMatch) {
    return [Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3])];
  }
  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(trimmed);
  if (hexMatch) {
    const hex = hexMatch[1]!;
    if (hex.length === 3) {
      return [
        parseInt(hex[0]! + hex[0]!, 16),
        parseInt(hex[1]! + hex[1]!, 16),
        parseInt(hex[2]! + hex[2]!, 16),
      ];
    }
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
    ];
  }
  return null;
}

function isNearWhiteColor(color: string): boolean {
  const rgb = parseCssRgb(color);
  if (!rgb) return false;
  const [r, g, b] = rgb;
  return r > 205 && g > 205 && b > 205;
}

function inlineSvgStyles(orig: Element, clone: Element, darkMode: boolean): void {
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    const computed = window.getComputedStyle(orig);
    if (clone instanceof SVGElement || clone instanceof HTMLElement) {
      for (const prop of SVG_STYLE_PROPS) {
        const val = computed.getPropertyValue(prop);
        if (val) {
          clone.style.setProperty(prop, val);
        }
      }
      if (darkMode) {
        const tag = clone.tagName.toLowerCase();
        if (tag === "text" || tag === "tspan") {
          const fill = computed.getPropertyValue("fill");
          if (fill && isNearWhiteColor(fill)) {
            clone.style.setProperty("fill", "#1e293b");
          }
        } else {
          const stroke = computed.getPropertyValue("stroke");
          if (stroke && isNearWhiteColor(stroke)) {
            clone.style.setProperty("stroke", "#cbd5e1");
          }
        }
      }
    }
    if (orig instanceof SVGPathElement && clone instanceof SVGPathElement) {
      const cssD = orig.style.getPropertyValue("d");
      const pathMatch = /^path\((["'])(.+)\1\)$/.exec(cssD.trim());
      if (pathMatch?.[2]) {
        clone.setAttribute("d", pathMatch[2]);
        clone.style.removeProperty("d");
      }
    }
  }
  const origChildren = orig.children;
  const cloneChildren = clone.children;
  const count = Math.min(origChildren.length, cloneChildren.length);
  for (let i = 0; i < count; i += 1) {
    inlineSvgStyles(origChildren[i]!, cloneChildren[i]!, darkMode);
  }
}

function resolveDefsStopColors(origDefs: Element, cloneDefs: Element): void {
  if (typeof window === "undefined" || typeof window.getComputedStyle !== "function") return;
  const origStops = origDefs.querySelectorAll("stop");
  const cloneStops = cloneDefs.querySelectorAll("stop");
  const count = Math.min(origStops.length, cloneStops.length);
  for (let i = 0; i < count; i += 1) {
    const stopColor = window.getComputedStyle(origStops[i]!).getPropertyValue("stop-color");
    if (stopColor) {
      cloneStops[i]!.setAttribute("stop-color", stopColor);
      cloneStops[i]!.style.setProperty("stop-color", stopColor);
    }
  }
}

async function svgElementToPng(svg: SVGSVGElement): Promise<ExportedChartImage | null> {
  if (typeof document === "undefined" || typeof XMLSerializer === "undefined") return null;
  if (
    svg.classList.contains("size-0") ||
    (svg.getAttribute("aria-hidden") === "true" &&
      !svg.querySelector("path, rect, circle, line, polygon, polyline, text"))
  ) {
    return null;
  }
  const rect = svg.getBoundingClientRect();
  const attrW = Number(svg.getAttribute("width"));
  const attrH = Number(svg.getAttribute("height"));
  if (rect.width === 0 && rect.height === 0 && (!attrW || !attrH)) return null;
  const widthPx = Math.round(rect.width || attrW);
  const heightPx = Math.round(rect.height || attrH);
  if (widthPx < 120 || heightPx < 60) return null;

  const darkMode =
    document.documentElement.classList.contains("dark") ||
    Boolean(svg.closest('[data-openui-theme="dark"]'));

  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(widthPx));
  clone.setAttribute("height", String(heightPx));
  if (!clone.getAttribute("viewBox")) {
    clone.setAttribute("viewBox", `0 0 ${widthPx} ${heightPx}`);
  }
  inlineSvgStyles(svg, clone, darkMode);

  const origOwnDefs = svg.querySelectorAll("defs");
  const cloneOwnDefs = clone.querySelectorAll("defs");
  for (let i = 0; i < Math.min(origOwnDefs.length, cloneOwnDefs.length); i += 1) {
    resolveDefsStopColors(origOwnDefs[i]!, cloneOwnDefs[i]!);
  }

  const insightChartRoot = svg.closest(".insight-chart");
  if (insightChartRoot) {
    const siblingDefs = Array.from(insightChartRoot.querySelectorAll("svg defs"));
    for (const origDefs of siblingDefs) {
      if (origDefs.closest("svg") === svg) continue;
      const clonedDefs = origDefs.cloneNode(true) as Element;
      resolveDefsStopColors(origDefs, clonedDefs);
      clone.insertBefore(clonedDefs, clone.firstChild);
    }
  }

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

async function proportionMeterToPng(root: HTMLElement): Promise<ExportedChartImage | null> {
  if (typeof document === "undefined") return null;
  const title = root.querySelector(".u472-hd h3")?.textContent?.trim() || "Tỷ trọng";
  const totalText = root.querySelector(".u472-us")?.textContent?.trim() || "";
  const barSegments = Array.from(root.querySelectorAll<HTMLElement>(".u472-bar .u472-s"));
  const legendButtons = Array.from(root.querySelectorAll<HTMLElement>(".u472-lg li button"));
  if (barSegments.length === 0) return null;

  const fallbackPalette = ["#2563eb", "#f97316", "#0d9488", "#eab308", "#8b5cf6", "#ef4444"];
  const items = barSegments.map((seg, idx) => {
    const computedBg =
      typeof window !== "undefined" && typeof window.getComputedStyle === "function"
        ? window.getComputedStyle(seg).backgroundColor
        : "";
    const color =
      computedBg && computedBg !== "rgba(0, 0, 0, 0)" && computedBg !== "transparent"
        ? computedBg
        : fallbackPalette[idx % fallbackPalette.length]!;
    const widthMatch = /([\d.]+)%/.exec(seg.style.getPropertyValue("--u472-w"));
    const pct = widthMatch ? Number(widthMatch[1]) : 100 / barSegments.length;
    const btn = legendButtons[idx];
    const label = btn?.querySelector(".u472-nm")?.textContent?.trim() || `Nhóm ${idx + 1}`;
    const detail = btn?.querySelector(".u472-sr")?.textContent?.trim() || `${pct.toFixed(1)}%`;
    return { color, pct: Number.isFinite(pct) ? pct : 0, label, detail };
  });

  const rect = root.getBoundingClientRect();
  const widthPx = Math.max(480, Math.round(rect.width || 640));
  const rowCount = Math.ceil(items.length / 2);
  const heightPx = 112 + rowCount * 24;
  const scale = 2;
  const canvas = document.createElement("canvas");
  canvas.width = widthPx * scale;
  canvas.height = heightPx * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);

  const padX = 16;
  const innerW = widthPx - padX * 2;
  ctx.font = '600 14px system-ui, "Segoe UI", Arial, sans-serif';
  ctx.fillStyle = "#0f172a";
  ctx.textBaseline = "middle";
  ctx.fillText(title, padX, 24);

  if (totalText) {
    ctx.font = '600 12px system-ui, "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = "#475569";
    ctx.textAlign = "right";
    ctx.fillText(totalText, widthPx - padX, 24);
    ctx.textAlign = "left";
  }

  const barY = 46;
  const barH = 26;
  const totalPct = items.reduce((s, item) => s + Math.max(0, item.pct), 0) || 100;
  let cursorX = padX;
  items.forEach((item, idx) => {
    const segW =
      idx === items.length - 1
        ? padX + innerW - cursorX
        : Math.max(2, (Math.max(0, item.pct) / totalPct) * innerW);
    ctx.fillStyle = item.color;
    ctx.fillRect(cursorX, barY, Math.max(0, segW - (idx < items.length - 1 ? 2 : 0)), barH);
    cursorX += segW;
  });

  const legendStartY = 92;
  const colW = innerW / 2;
  items.forEach((item, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const x = padX + col * colW;
    const y = legendStartY + row * 24;
    ctx.fillStyle = item.color;
    ctx.fillRect(x, y - 5, 10, 10);
    ctx.font = '500 11.5px system-ui, "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = "#0f172a";
    const text = `${item.label}: ${item.detail}`;
    ctx.fillText(text, x + 16, y, colW - 24);
  });

  const pngBlob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((blob) => resolve(blob), "image/png");
  });
  if (!pngBlob) return null;
  const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
  return { title, widthPx, heightPx, pngBytes };
}

export async function captureChartsFromElement(
  container: HTMLElement | null | undefined,
): Promise<ExportedChartImage[]> {
  if (!container) return [];
  const targets = Array.from(container.querySelectorAll<HTMLElement | SVGSVGElement>("svg, .u472"));
  const charts: ExportedChartImage[] = [];

  for (const target of targets) {
    if (target instanceof SVGSVGElement) {
      if (target.closest("button") || target.closest(".u472")) continue;
      if (target.getAttribute("aria-hidden") === "true") {
        const rect = target.getBoundingClientRect();
        if (rect.width < 120 || rect.height < 60) continue;
      }
      const rendered = await svgElementToPng(target);
      if (!rendered) continue;
      const headingText = target
        .closest("[data-chart-container], .rounded-xl, .space-y-3")
        ?.querySelector("h2, h3, h4, span.font-semibold")
        ?.textContent?.trim();
      charts.push({
        ...rendered,
        title: headingText || `Biểu đồ ${charts.length + 1}`,
      });
    } else if (target.classList.contains("u472")) {
      const rendered = await proportionMeterToPng(target);
      if (rendered) {
        charts.push(rendered);
      }
    }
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

  let cleaned = false;
  const removeIframe = () => {
    if (cleaned) return;
    cleaned = true;
    if (iframe.parentNode) {
      iframe.parentNode.removeChild(iframe);
    }
  };

  try {
    const win = iframe.contentWindow;
    const doc = iframe.contentDocument ?? win?.document;
    if (doc && win) {
      const scheduleCleanup = () => {
        win.addEventListener("afterprint", removeIframe, { once: true });
        setTimeout(removeIframe, 60_000);
      };

      doc.open();
      doc.write(html);
      doc.close();

      const triggerPrint = () => {
        win.focus();
        win.print();
        scheduleCleanup();
      };

      const images = Array.from(doc.images);
      if (images.length === 0) {
        triggerPrint();
        return true;
      }

      let printed = false;
      const printOnce = () => {
        if (printed) return;
        printed = true;
        triggerPrint();
      };
      const timeoutId = setTimeout(printOnce, 500);
      void Promise.all(
        images.map((img) =>
          img.complete
            ? typeof img.decode === "function"
              ? img.decode().catch(() => {})
              : Promise.resolve()
            : new Promise<void>((resolve) => {
                img.addEventListener("load", () => resolve(), { once: true });
                img.addEventListener("error", () => resolve(), { once: true });
              }),
        ),
      ).then(() => {
        clearTimeout(timeoutId);
        printOnce();
      });
      return true;
    }
  } catch {
    setTimeout(removeIframe, 1000);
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
  const data = extractExportReportData(input);
  if (format === "pdf") {
    const charts = await captureChartsFromElement(sourceElement);
    return printReportHtml(buildPrintableHtml(data, charts));
  }
  if (format === "doc") {
    const charts = await captureChartsFromElement(sourceElement);
    const filename = buildExportFileName(data.title, "doc");
    const html = buildWordHtml(data, charts);
    triggerBlobDownload(new Blob([html], { type: "application/msword;charset=utf-8" }), filename);
    return true;
  }
  if (format === "xlsx") {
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
  return exportAnswer(input, format);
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
