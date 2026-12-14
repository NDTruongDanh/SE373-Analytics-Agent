import { Renderer } from "@openuidev/react-lang";
import { openuiChatLibrary } from "@openuidev/react-ui";
import type { InsightReport } from "@shared/contracts";
import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import {
  buildChartView,
  getAvailableChartModes,
  getDefaultChartMode,
  type ChartDisplayMode,
} from "./chartView.js";
import { ProportionMeterChart } from "./components/ProportionMeterChart.js";
import { SaveChartButton } from "./components/SaveChartButton.js";

export interface InsightChartProps {
  title: string;
  report: InsightReport;
  lang: string;
  streaming?: boolean;
  saveable?: boolean;
}

const donutBands = ".openui-pie-chart-track + path[fill]";
const donutInnerRadiusScale = 0.6 / 0.9;

function scaleCoordinates(coordinates: string): string {
  return coordinates.split(",").map((value) => Number(value) * donutInnerRadiusScale).join(",");
}

function widenDonutBand(path: string): string | undefined {
  // OpenUI clips each slice with an outer arc followed by a separate inner arc.
  const match = /^(M[^MLZ]+)([ML])([^Z]+)Z$/.exec(path);
  if (!match) return undefined;
  const [, outer, join, inner] = match;
  const [start = "", ...arcs] = inner!.split("A");
  const scaledArcs = arcs.map((arc) => {
    const [rx, ry, rotation, largeArc, sweep, x, y] = arc.split(",");
    return `A${scaleCoordinates(`${rx},${ry}`)},${rotation},${largeArc},${sweep},${scaleCoordinates(`${x},${y}`)}`;
  });
  return `${outer}${join}${scaleCoordinates(start)}${scaledArcs.join("")}Z`;
}

export function InsightChart({ title, report, lang, streaming = false, saveable = false }: InsightChartProps) {
  const gradientId = useId();
  const chartRef = useRef<HTMLDivElement>(null);
  const [selectedMode, setSelectedMode] = useState<ChartDisplayMode | null>(null);
  const availableModes = getAvailableChartModes(report.chartSpec);
  const defaultMode = getDefaultChartMode(report.chartSpec);
  const activeMode =
    selectedMode && availableModes.some((option) => option.mode === selectedMode)
      ? selectedMode
      : defaultMode;
  const view = buildChartView(title, report, lang, activeMode);
  const isDonut =
    view.renderable &&
    (activeMode === "donut" ||
      (activeMode === null && report.chartSpec.chart === "PieChart" && report.chartSpec.variant === "donut"));

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !isDonut) return;

    const applyThickness = () => {
      for (const band of chart.querySelectorAll<SVGPathElement>(donutBands)) {
        const widePath = widenDonutBand(band.getAttribute("d") ?? "");
        const hitPath = band.parentElement?.previousElementSibling;
        const replacement = widePath ? `path("${widePath}")` : "";
        band.style.setProperty("d", replacement);
        if (hitPath instanceof SVGElement && hitPath.matches('path[fill="transparent"]')) {
          hitPath.style.setProperty("d", replacement);
        }
      }
    };

    applyThickness();
    const observer = new MutationObserver(applyThickness);
    observer.observe(chart, { subtree: true, childList: true, attributes: true, attributeFilter: ["d"] });
    return () => {
      observer.disconnect();
      for (const path of chart.querySelectorAll<SVGPathElement>("svg path")) {
        path.style.removeProperty("d");
      }
    };
  }, [isDonut]);

  if (!view.renderable) {
    if (!view.fallbackText) {
      return null;
    }
    return (
      <div
        className="insight-chart-fallback rounded-xl border border-border bg-muted/40 p-3 text-xs whitespace-pre-wrap text-foreground"
        data-testid="insight-chart-fallback"
      >
        {view.fallbackText}
      </div>
    );
  }
  const singleSeriesBar =
    (activeMode === "bar" || activeMode === "horizontalBar") &&
    ((report.chartSpec.chart === "BarChart" || report.chartSpec.chart === "LineChart")
      ? report.chartSpec.series.length === 1
      : report.chartSpec.chart === "PieChart");
  const proportionSpec =
    activeMode !== "singleStackedBar"
      ? null
      : report.chartSpec.chart === "BarChart" && report.chartSpec.series[0]
        ? {
            labels: report.chartSpec.labels,
            values: report.chartSpec.series[0].values,
            metricName: report.chartSpec.series[0].category,
          }
        : report.chartSpec.chart === "PieChart"
          ? {
              labels: report.chartSpec.labels,
              values: report.chartSpec.values,
              metricName: undefined,
            }
          : null;

  return (
    <div
      ref={chartRef}
      className="insight-chart flex min-w-0 flex-col gap-2"
      data-testid="insight-chart"
      data-chart-type={report.chartType}
      data-streaming={streaming ? "true" : "false"}
      data-single-series-bar={singleSeriesBar || undefined}
      data-donut-chart={isDonut || undefined}
      style={singleSeriesBar ? {
        "--insight-vertical-fill": `url("#${gradientId}-vertical")`,
        "--insight-horizontal-fill": `url("#${gradientId}-horizontal")`,
      } as CSSProperties : undefined}
    >
      {singleSeriesBar && (
        <svg className="pointer-events-none absolute size-0" aria-hidden="true" focusable="false">
          <defs>
            <linearGradient id={`${gradientId}-vertical`} x2="0%" y2="100%">
              <stop offset="0%" stopColor="var(--chart-3)" />
              <stop offset="100%" stopColor="var(--chart-1)" />
            </linearGradient>
            <linearGradient id={`${gradientId}-horizontal`} x2="100%" y2="0%">
              <stop offset="0%" stopColor="var(--chart-1)" />
              <stop offset="100%" stopColor="var(--chart-3)" />
            </linearGradient>
          </defs>
        </svg>
      )}
      {saveable && !streaming && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {availableModes.length > 1 ? (
            <div
              role="group"
              aria-label="Chọn loại biểu đồ"
              className="flex flex-wrap items-center gap-1 rounded-lg border border-border bg-muted/40 p-1"
            >
              {availableModes.map((option) => {
                const active = option.mode === activeMode;
                return (
                  <button
                    key={option.mode}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSelectedMode(option.mode)}
                    className={
                      active
                        ? "keyboard-focus rounded-md bg-background px-3 py-1 text-xs font-medium text-foreground shadow-xs"
                        : "keyboard-focus rounded-md px-3 py-1 text-xs text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground"
                    }
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          ) : (
            <div />
          )}
          <SaveChartButton key={`${activeMode ?? "default"}-${view.lang}`} chart={{ title, report, lang: view.lang }} />
        </div>
      )}
      {proportionSpec ? (
        <ProportionMeterChart
          title={title}
          labels={proportionSpec.labels}
          values={proportionSpec.values}
          metricName={proportionSpec.metricName}
        />
      ) : (
        <Renderer
          response={view.lang}
          library={openuiChatLibrary}
          isStreaming={streaming}
        />
      )}
    </div>
  );
}

export {
  buildChartView,
  getAvailableChartModes,
  getDefaultChartMode,
  isTrustedOpenuiLang,
  serializeChartModeLang,
} from "./chartView.js";
export type { ChartDisplayMode, ChartModeOption, ChartView } from "./chartView.js";
