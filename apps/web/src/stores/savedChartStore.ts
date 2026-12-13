import { InsightReportSchema, type InsightReport } from "@shared/contracts";
import { useMemo, useSyncExternalStore } from "react";
import { z } from "zod";
import { isTrustedOpenuiLang } from "../chartView.js";

const storageKey = "se373:workspace:saved-charts:v1";
const changeEvent = "se373:saved-charts-changed";
const savedChartSchema = z.object({
  id: z.string().min(1),
  savedAt: z.iso.datetime(),
  title: z.string().min(1),
  lang: z.string().refine(isTrustedOpenuiLang),
  report: InsightReportSchema,
});

export interface ChartSnapshot {
  title: string;
  lang: string;
  report: InsightReport;
}

export type SavedChart = z.infer<typeof savedChartSchema>;

function getStorageSnapshot(): string | null {
  try {
    return window.localStorage.getItem(storageKey);
  } catch {
    return null;
  }
}

function parseSavedCharts(raw: string | null): SavedChart[] {
  if (!raw) return [];
  let entries: unknown;
  try {
    entries = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((entry: unknown) => {
    const parsed = savedChartSchema.safeParse(entry);
    return parsed.success && parsed.data.report.chartType !== "none" ? [parsed.data] : [];
  });
}

function subscribe(onChange: () => void): () => void {
  const handleStorage = (event: StorageEvent) => {
    if (event.key === storageKey || event.key === null) onChange();
  };
  window.addEventListener("storage", handleStorage);
  window.addEventListener(changeEvent, onChange);
  return () => {
    window.removeEventListener("storage", handleStorage);
    window.removeEventListener(changeEvent, onChange);
  };
}

export function useSavedCharts(): SavedChart[] {
  const raw = useSyncExternalStore(subscribe, getStorageSnapshot, () => null);
  return useMemo(() => parseSavedCharts(raw), [raw]);
}

export function matchesSavedChart(saved: SavedChart, chart: ChartSnapshot): boolean {
  return saved.title === chart.title && saved.lang === chart.lang;
}

async function updateSavedCharts(update: (charts: SavedChart[]) => SavedChart[]): Promise<void> {
  const persist = () => {
    const current = parseSavedCharts(window.localStorage.getItem(storageKey));
    const next = update(current);
    if (next === current) return;
    window.localStorage.setItem(storageKey, JSON.stringify(next));
    window.dispatchEvent(new Event(changeEvent));
  };
  if (navigator.locks) {
    await navigator.locks.request(storageKey, persist);
  } else {
    persist();
  }
}

export function saveChart(chart: ChartSnapshot): Promise<void> {
  return updateSavedCharts((charts) => {
    if (charts.some((saved) => matchesSavedChart(saved, chart))) return charts;
    const { chartType, chartSpec, chartReason, caveats } = chart.report;
    return [
      savedChartSchema.parse({
        title: chart.title,
        lang: chart.lang,
        report: { chartType, chartSpec, chartReason, caveats, insights: [] },
        id: Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-"),
        savedAt: new Date().toISOString(),
      }),
      ...charts,
    ];
  });
}

export function removeSavedChart(id: string): Promise<void> {
  return updateSavedCharts((charts) => charts.filter((chart) => chart.id !== id));
}

export function restoreSavedChart(chart: SavedChart): Promise<void> {
  return updateSavedCharts((charts) => {
    if (charts.some((existing) => existing.id === chart.id)) return charts;
    const parsed = savedChartSchema.safeParse(chart);
    if (!parsed.success) return charts;
    return [parsed.data, ...charts].sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  });
}
