import type { ChartType, OpenuiChartSpec } from "@shared/contracts";
import {
  displayCellLabel,
  displayColumnLabel,
} from "../../presentation/vietnameseLabels.js";
import { buildTableSpec } from "../../validators/renderChart.js";
import {
  analyzeColumns,
  effectiveCategoricalColumns,
  toNumberCell,
  type SelectorBuffer,
} from "../../validators/chartSelector.js";

export const MAX_SPEC_SERIES = 8;

function stringCell(value: unknown, column?: string): string {
  const formatted = displayCellLabel(value, column);
  if (formatted) return formatted.slice(0, 256);
  if (typeof value === "string") return value.slice(0, 256);
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (value === null || value === undefined) return "null";
  try {
    return (JSON.stringify(value) ?? "null").slice(0, 256);
  } catch {
    return "unserializable";
  }
}

function numericRows(
  buffer: SelectorBuffer,
  columns: string[],
): Record<string, unknown>[] {
  return buffer.rows.filter((row) =>
    columns.every((column) => toNumberCell(row[column]) !== null),
  );
}

function buildLine(buffer: SelectorBuffer): OpenuiChartSpec | null {
  const roles = analyzeColumns(buffer);
  const time = roles.timeColumns[0];
  const seriesCols = roles.numericColumns.slice(0, MAX_SPEC_SERIES);
  if (time === undefined || seriesCols.length === 0) return null;
  const categories = effectiveCategoricalColumns(roles, buffer);
  if (categories.length === 1) {
    const category = categories[0]!;
    const nonRatio = seriesCols.filter((column) => !/(?:pct|percent|ratio|rate)/i.test(column));
    const valueColumn = nonRatio.length === 1 ? nonRatio[0] : undefined;
    const times = [...new Set(buffer.rows.map((row) => String(row[time] ?? "")))].sort();
    const groups = [...new Set(buffer.rows.map((row) => String(row[category] ?? "")))];
    if (!valueColumn || times.some((value) => value === "") || groups.some((value) => value === "") ||
        groups.length === 0 || groups.length > MAX_SPEC_SERIES || buffer.rows.length !== times.length * groups.length) return null;
    const series = groups.map((group) => {
      const groupRows = buffer.rows.filter((row) => String(row[category]) === group);
      const values = times.map((period) => {
        const matches = groupRows.filter((row) => String(row[time]) === period);
        return matches.length === 1 ? toNumberCell(matches[0]![valueColumn]) : null;
      });
      return { category: stringCell(group, category), values };
    });
    if (series.some((item) => item.values.some((value) => value === null))) return null;
    return {
      chart: "LineChart",
      labels: times.map((value) => stringCell(value, time)),
      series: series.map((item) => ({ category: item.category, values: item.values as number[] })),
      variant: "linear",
      xLabel: displayColumnLabel(time).slice(0, 128),
      yLabel: displayColumnLabel(valueColumn).slice(0, 128),
    };
  }
  const rows = numericRows(buffer, seriesCols);
  if (rows.length === 0) return null;
  return {
    chart: "LineChart",
    labels: rows.map((row) => stringCell(row[time], time)),
    series: seriesCols.map((column) => ({
      category: displayColumnLabel(column).slice(0, 128),
      values: rows.map((row) => toNumberCell(row[column]) as number),
    })),
    variant: "linear",
    xLabel: displayColumnLabel(time).slice(0, 128),
    yLabel: (seriesCols.length === 1 ? displayColumnLabel(seriesCols[0]!) : "Giá trị").slice(0, 128),
  };
}

function buildBar(buffer: SelectorBuffer): OpenuiChartSpec | null {
  const roles = analyzeColumns(buffer);
  const cat = effectiveCategoricalColumns(roles, buffer)[0];
  const seriesCols = roles.numericColumns.slice(0, MAX_SPEC_SERIES);
  if (cat === undefined || seriesCols.length === 0) return null;
  const rows = numericRows(buffer, seriesCols);
  if (rows.length === 0) return null;
  return {
    chart: "BarChart",
    labels: rows.map((row) => stringCell(row[cat], cat)),
    series: seriesCols.map((column) => ({
      category: displayColumnLabel(column).slice(0, 128),
      values: rows.map((row) => toNumberCell(row[column]) as number),
    })),
    variant: "grouped",
    xLabel: displayColumnLabel(cat).slice(0, 128),
    yLabel: (seriesCols.length === 1 ? displayColumnLabel(seriesCols[0]!) : "Giá trị").slice(0, 128),
  };
}

function buildPie(buffer: SelectorBuffer): OpenuiChartSpec | null {
  const roles = analyzeColumns(buffer);
  const cat = effectiveCategoricalColumns(roles, buffer)[0];
  const valueCol = roles.numericColumns[0];
  if (cat === undefined || valueCol === undefined) return null;
  const rows = numericRows(buffer, [valueCol]);
  if (rows.length < 2) return null;
  const values = rows.map((row) => toNumberCell(row[valueCol]) as number);
  if (values.some((value) => value < 0)) return null;
  return {
    chart: "PieChart",
    labels: rows.map((row) => stringCell(row[cat], cat)),
    values,
    variant: "pie",
  };
}

function buildScatter(buffer: SelectorBuffer): OpenuiChartSpec | null {
  const roles = analyzeColumns(buffer);
  const [xCol, yCol] = roles.numericColumns;
  if (xCol === undefined || yCol === undefined) return null;
  const rows = numericRows(buffer, [xCol, yCol]).slice(0, 1000);
  if (rows.length === 0) return null;
  const xLabel = displayColumnLabel(xCol).slice(0, 128);
  const yLabel = displayColumnLabel(yCol).slice(0, 128);
  return {
    chart: "ScatterChart",
    datasets: [
      {
        name: `${yLabel} theo ${xLabel}`.slice(0, 128),
        points: rows.map((row) => ({
          x: toNumberCell(row[xCol]) as number,
          y: toNumberCell(row[yCol]) as number,
        })),
      },
    ],
    xLabel,
    yLabel,
  };
}

export function buildSpecForChart(
  chartType: ChartType,
  buffer: SelectorBuffer,
): OpenuiChartSpec | null {
  switch (chartType) {
    case "line":
      return buildLine(buffer);
    case "bar":
      return buildBar(buffer);
    case "pie":
      return buildPie(buffer);
    case "scatter":
      return buildScatter(buffer);
    case "table":
      return buildTableSpec(buffer);
    case "none":
      return { chart: "None" };
  }
}
