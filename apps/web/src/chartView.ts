import { InsightReportSchema, type InsightReport, type OpenuiChartSpec } from "@shared/contracts";
import { formatDisplayTitle } from "./lib/vietnameseLabels.js";

export type ChartDisplayMode =
  | "line"
  | "area"
  | "bar"
  | "horizontalBar"
  | "pie"
  | "donut"
  | "radial"
  | "singleStackedBar"
  | "radar"
  | "scatter"
  | "table";

export interface ChartModeOption {
  mode: ChartDisplayMode;
  label: string;
}

export interface ChartView {
  renderable: boolean;
  lang: string;
  fallbackText: string;
}

const TRUSTED_COMPONENT_LINE_RE =
  /^[a-z][a-z0-9_]* = (?:Card|TextContent|LineChart|AreaChart|BarChart|HorizontalBarChart|PieChart|RadialChart|SingleStackedBarChart|RadarChart|ScatterChart|Table|Series|ScatterSeries|Point|Col)\([\s\S]*\)$/;

const TRUSTED_ARRAY_LINE_RE = /^(?:labels|values) = \[[\s\S]*\]$/;

const ALLOWED_CALL_NAMES = new Set([
  "Card",
  "TextContent",
  "LineChart",
  "AreaChart",
  "BarChart",
  "HorizontalBarChart",
  "PieChart",
  "RadialChart",
  "SingleStackedBarChart",
  "RadarChart",
  "ScatterChart",
  "Table",
  "Series",
  "ScatterSeries",
  "Point",
  "Col",
]);

function stripQuotedStrings(line: string): string {
  return line.replace(/"(?:[^"\\]|\\.)*"/g, '""');
}

function hasOnlyAllowedCalls(line: string): boolean {
  const scrubbed = stripQuotedStrings(line);
  const calls = scrubbed.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*\(/g);
  for (const match of calls) {
    if (!ALLOWED_CALL_NAMES.has(match[1]!)) {
      return false;
    }
  }
  return true;
}

// Enforce the harness serializer's root = Card(...) envelope and allowlisted constructors fail-closed.
export function isTrustedOpenuiLang(lang: string): boolean {
  if (typeof lang !== "string") return false;
  const lines = lang
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return false;
  if (!lines[0]!.startsWith("root = Card(")) return false;
  return lines.every(
    (line) =>
      (TRUSTED_COMPONENT_LINE_RE.test(line) || TRUSTED_ARRAY_LINE_RE.test(line)) &&
      hasOnlyAllowedCalls(line),
  );
}

export function getDefaultChartMode(spec: OpenuiChartSpec): ChartDisplayMode | null {
  switch (spec.chart) {
    case "LineChart":
      return "line";
    case "BarChart":
      return "bar";
    case "PieChart":
      return spec.variant === "donut" ? "donut" : "pie";
    case "ScatterChart":
      return "scatter";
    case "Table":
      return "table";
    case "None":
      return null;
  }
}

export function getAvailableChartModes(spec: OpenuiChartSpec): ChartModeOption[] {
  switch (spec.chart) {
    case "LineChart":
    case "BarChart": {
      const options: ChartModeOption[] =
        spec.chart === "LineChart"
          ? [
              { mode: "line", label: "Đường" },
              { mode: "area", label: "Miền" },
              { mode: "bar", label: "Cột dọc" },
              { mode: "horizontalBar", label: "Cột ngang" },
            ]
          : [
              { mode: "bar", label: "Cột dọc" },
              { mode: "horizontalBar", label: "Cột ngang" },
              { mode: "line", label: "Đường" },
              { mode: "area", label: "Miền" },
            ];
      if (spec.labels.length >= 3) {
        options.push({ mode: "radar", label: "Radar" });
      }
      if (
        spec.series.length === 1 &&
        spec.labels.length >= 2 &&
        spec.series[0]!.values.every((value) => value >= 0)
      ) {
        if (spec.labels.length <= 8) {
          options.push(
            { mode: "pie", label: "Tròn" },
            { mode: "donut", label: "Donut" },
            { mode: "radial", label: "Radial" },
          );
        }
        if (spec.labels.length <= 12) {
          options.push({ mode: "singleStackedBar", label: "Thanh tỷ trọng" });
        }
      }
      options.push({ mode: "table", label: "Bảng" });
      return options;
    }
    case "PieChart": {
      const options: ChartModeOption[] = [
        { mode: "pie", label: "Tròn" },
        { mode: "donut", label: "Donut" },
        { mode: "radial", label: "Radial" },
        { mode: "singleStackedBar", label: "Thanh tỷ trọng" },
        { mode: "bar", label: "Cột dọc" },
        { mode: "horizontalBar", label: "Cột ngang" },
      ];
      if (spec.labels.length >= 3) {
        options.push({ mode: "radar", label: "Radar" });
      }
      options.push({ mode: "table", label: "Bảng" });
      return options;
    }
    case "ScatterChart":
      return [
        { mode: "scatter", label: "Phân tán" },
        { mode: "table", label: "Bảng" },
      ];
    case "Table":
    case "None":
      return [];
  }
}

function lit(value: unknown): string {
  return JSON.stringify(value);
}

function serializeSeriesChart(
  chartName: "LineChart" | "AreaChart" | "BarChart" | "HorizontalBarChart" | "RadarChart",
  labels: string[],
  series: Array<{ category: string; values: number[] }>,
  define: string[],
  opts?: { variant?: string; xLabel?: string; yLabel?: string; height?: number },
): void {
  const seriesVars = series.map((_, index) => `s${index + 1}`);
  if (chartName === "RadarChart") {
    define.push(`chart = RadarChart(labels, [${seriesVars.join(", ")}])`);
  } else {
    const args = ["labels", `[${seriesVars.join(", ")}]`];
    const defaultVariant = chartName === "LineChart" || chartName === "AreaChart" ? "linear" : "grouped";
    const variant = opts?.variant ?? defaultVariant;
    if (opts?.variant !== undefined || opts?.xLabel !== undefined || opts?.yLabel !== undefined) {
      args.push(lit(variant));
    }
    if (opts?.xLabel !== undefined || opts?.yLabel !== undefined) {
      args.push(lit(opts.xLabel ?? ""), lit(opts.yLabel ?? ""));
    }
    if (opts?.height !== undefined && chartName !== "HorizontalBarChart") {
      while (args.length < 4) args.push(lit(""));
      args.push(String(opts.height));
    }
    define.push(`chart = ${chartName}(${args.join(", ")})`);
  }
  define.push(`labels = ${lit(labels)}`);
  series.forEach((item, index) => {
    define.push(`${seriesVars[index]} = Series(${lit(item.category)}, ${lit(item.values)})`);
  });
}

function serializeTableFromColumns(
  columns: Array<{ label: string; data: Array<string | number>; type: "string" | "number" }>,
  define: string[],
): void {
  const colVars = columns.map((_, index) => `c${index + 1}`);
  define.push(`chart = Table([${colVars.join(", ")}])`);
  columns.forEach((col, index) => {
    define.push(`${colVars[index]} = Col(${lit(col.label)}, ${lit(col.data)}, ${lit(col.type)})`);
  });
}

export function serializeChartModeLang(
  title: string,
  report: InsightReport,
  mode: ChartDisplayMode,
): string | null {
  const spec = report.chartSpec;
  if (spec.chart === "None" || spec.chart === "Table") return null;

  const define: string[] = [];
  define.push(`title = TextContent(${lit(title.slice(0, 200))}, "large-heavy")`);
  const parts = ["title", "chart"];

  if (spec.chart === "LineChart" || spec.chart === "BarChart") {
    if (mode === "line" || mode === "area") {
      serializeSeriesChart(mode === "line" ? "LineChart" : "AreaChart", spec.labels, spec.series, define, {
        variant: spec.chart === "LineChart" ? spec.variant : "natural",
        xLabel: spec.xLabel,
        yLabel: spec.yLabel,
        height: spec.height,
      });
    } else if (mode === "bar" || mode === "horizontalBar") {
      serializeSeriesChart(mode === "bar" ? "BarChart" : "HorizontalBarChart", spec.labels, spec.series, define, {
        variant: spec.chart === "BarChart" ? spec.variant : "grouped",
        xLabel: spec.xLabel,
        yLabel: spec.yLabel,
        height: spec.height,
      });
    } else if (mode === "radar") {
      serializeSeriesChart("RadarChart", spec.labels, spec.series, define);
    } else if (
      (mode === "pie" || mode === "donut" || mode === "radial" || mode === "singleStackedBar") &&
      spec.series.length === 1
    ) {
      const values = spec.series[0]!.values;
      if (mode === "pie" || mode === "donut") {
        define.push(`chart = PieChart(labels, values, ${lit(mode)})`);
      } else if (mode === "radial") {
        define.push("chart = RadialChart(labels, values)");
      } else {
        define.push("chart = SingleStackedBarChart(labels, values)");
      }
      define.push(`labels = ${lit(spec.labels)}`);
      define.push(`values = ${lit(values)}`);
    } else if (mode === "table") {
      serializeTableFromColumns(
        [
          { label: spec.xLabel ?? "Danh mục", data: spec.labels, type: "string" },
          ...spec.series.map((s) => ({ label: s.category, data: s.values, type: "number" as const })),
        ],
        define,
      );
    } else {
      return null;
    }
  } else if (spec.chart === "PieChart") {
    if (mode === "pie" || mode === "donut") {
      define.push(`chart = PieChart(labels, values, ${lit(mode)})`);
      define.push(`labels = ${lit(spec.labels)}`);
      define.push(`values = ${lit(spec.values)}`);
    } else if (mode === "radial" || mode === "singleStackedBar") {
      const comp = mode === "radial" ? "RadialChart" : "SingleStackedBarChart";
      define.push(`chart = ${comp}(labels, values)`);
      define.push(`labels = ${lit(spec.labels)}`);
      define.push(`values = ${lit(spec.values)}`);
    } else if (mode === "bar" || mode === "horizontalBar" || mode === "radar") {
      const comp = mode === "bar" ? "BarChart" : mode === "horizontalBar" ? "HorizontalBarChart" : "RadarChart";
      serializeSeriesChart(comp, spec.labels, [{ category: "Giá trị", values: spec.values }], define);
    } else if (mode === "table") {
      serializeTableFromColumns(
        [
          { label: "Danh mục", data: spec.labels, type: "string" },
          { label: "Giá trị", data: spec.values, type: "number" },
        ],
        define,
      );
    } else {
      return null;
    }
  } else if (spec.chart === "ScatterChart") {
    if (mode === "table") {
      const first = spec.datasets[0];
      if (!first) return null;
      const cols: Array<{ label: string; data: Array<string | number>; type: "string" | "number" }> = [
        { label: spec.xLabel ?? "X", data: first.points.map((p) => p.x), type: "number" },
        { label: spec.yLabel ?? "Y", data: first.points.map((p) => p.y), type: "number" },
      ];
      serializeTableFromColumns(cols, define);
    } else {
      return null;
    }
  }

  const notes = report.insights
    .map((item) => item.claim.trim())
    .filter(Boolean);
  if (notes.length > 0) {
    define.push(`notes = TextContent(${lit(notes.join("\n\n"))}, "default")`);
    parts.push("notes");
  }

  return [`root = Card([${parts.join(", ")}])`, ...define].join("\n");
}

export function buildChartView(
  title: string,
  report: InsightReport,
  lang: string,
  mode?: ChartDisplayMode | null,
): ChartView {
  const validReport = InsightReportSchema.safeParse(report).success;
  const defaultMode = validReport ? getDefaultChartMode(report.chartSpec) : null;
  const rawLang =
    validReport && mode && defaultMode && mode !== defaultMode
      ? (serializeChartModeLang(title, report, mode) ?? lang)
      : lang;
  const effectiveLang = rawLang.includes("Clarification")
    ? rawLang.replace(
        /(?:\\n|\s)*Clarification\s*\(([^)]+)\):\s*([^\n"\\]+)/gi,
        (match) => formatDisplayTitle(match),
      )
    : rawLang;
  const renderable =
    validReport &&
    report.chartType !== "none" &&
    report.chartSpec.chart !== "None" &&
    isTrustedOpenuiLang(effectiveLang);
  const claims = Array.isArray(report?.insights)
    ? report.insights.slice(0, 2).map((insight) => insight.claim)
    : [];
  const caveats = Array.isArray(report?.caveats) ? report.caveats : [];
  const fallbackText = [title, ...claims, ...caveats]
    .filter((line) => typeof line === "string" && line.trim() !== "")
    .join("\n");
  return { renderable, lang: effectiveLang, fallbackText };
}
