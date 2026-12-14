// eslint-disable-next-line local/no-unnecessary-comments -- Preserve the upstream MIT attribution.
// Lucian UX/UI Prompt #472 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#472
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import { displayCellValue, displayColumnLabel } from "@/lib/vietnameseLabels";
import "./ProportionMeterChart.css";

const CHART_TOKENS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "var(--chart-6)",
  "var(--chart-7)",
  "var(--chart-8)",
  "var(--chart-9)",
  "var(--chart-10)",
  "var(--chart-11)",
  "var(--chart-12)",
] as const;

export interface ProportionMeterChartProps {
  title: string;
  labels: ReadonlyArray<string>;
  values: ReadonlyArray<number>;
  metricName?: string;
}

export function ProportionMeterChart({
  title,
  labels,
  values,
  metricName,
}: ProportionMeterChartProps) {
  const headingId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const legendRef = useRef<HTMLUListElement>(null);
  const [entered, setEntered] = useState(false);
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const [tickKey, setTickKey] = useState<number>(0);

  const segments = useMemo(() => {
    const count = Math.min(labels.length, values.length);
    const items: Array<{ label: string; value: number; color: string }> = [];
    for (let i = 0; i < count; i += 1) {
      const value = Number(values[i] ?? 0);
      if (!Number.isFinite(value) || value < 0) continue;
      items.push({
        label: displayCellValue(labels[i] ?? ""),
        value,
        color: CHART_TOKENS[i % CHART_TOKENS.length]!,
      });
    }
    const total = items.reduce((sum, item) => sum + item.value, 0);
    return items.map((item) => {
      const pct = total > 0 ? (item.value / total) * 100 : 0;
      return {
        ...item,
        pct,
        pctLabel: pct < 1 && pct > 0 ? `${pct.toFixed(1)}%` : `${Math.round(pct)}%`,
        formattedValue: displayCellValue(item.value, metricName),
      };
    });
  }, [labels, metricName, values]);

  const totalValue = useMemo(
    () => segments.reduce((sum, item) => sum + item.value, 0),
    [segments],
  );

  const [animatedTotal, setAnimatedTotal] = useState<number>(0);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;

    const reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let rafId = 0;

    function play() {
      setEntered(true);
      if (reducedMotion || typeof requestAnimationFrame !== "function") {
        setAnimatedTotal(totalValue);
        return;
      }
      const start = performance.now();
      const duration = 1250;
      const step = (now: number) => {
        const progress = Math.min(1, Math.max(0, (now - start - 120) / duration));
        const eased = 1 - Math.pow(1 - progress, 3);
        setAnimatedTotal(totalValue * eased);
        if (progress < 1) {
          rafId = requestAnimationFrame(step);
        }
      };
      rafId = requestAnimationFrame(step);
    }

    if (typeof IntersectionObserver === "function") {
      const io = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            io.disconnect();
            play();
          }
        },
        { threshold: 0.25 },
      );
      io.observe(el);
      return () => {
        io.disconnect();
        if (rafId) cancelAnimationFrame(rafId);
      };
    }

    play();
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [totalValue]);

  function highlight(nextIndex: number) {
    if (nextIndex === activeIndex) return;
    if (activeIndex >= 0 && nextIndex >= 0) {
      setTickKey((k) => k + 1);
    }
    setActiveIndex(nextIndex);
  }

  const activeSegment = activeIndex >= 0 ? segments[activeIndex] : undefined;
  const formattedAnimatedTotal = displayCellValue(
    Number.isInteger(totalValue) ? Math.round(animatedTotal) : animatedTotal,
    metricName,
  );
  const metricLabel = metricName ? displayColumnLabel(metricName) : "";

  return (
    <div
      ref={rootRef}
      className={`u472${entered ? " is-in" : ""}${activeIndex >= 0 ? " is-hl" : ""}`}
      onKeyDown={(event) => {
        if (event.key === "Escape") highlight(-1);
      }}
    >
      <section className="u472-c" aria-labelledby={headingId}>
        <div className="u472-hd">
          <h3 id={headingId}>{title || metricLabel || "Tỷ trọng"}</h3>
          <div className="u472-sw">
            <p className="u472-us">
              Tổng: <b className="u472-n">{formattedAnimatedTotal}</b>
            </p>
            <p
              key={tickKey}
              className={`u472-si${tickKey > 0 ? " is-tick" : ""}`}
              aria-hidden="true"
            >
              <i style={{ backgroundColor: activeSegment?.color }} />
              <span className="u472-tl">{activeSegment?.label ?? ""}</span>
              <b className="u472-tv">{activeSegment?.formattedValue ?? ""}</b>
              <em className="u472-tp">{activeSegment ? `· ${activeSegment.pctLabel}` : ""}</em>
            </p>
          </div>
        </div>

        <div
          className="u472-bar"
          aria-hidden="true"
          onPointerLeave={() => {
            if (!legendRef.current?.contains(document.activeElement)) {
              highlight(-1);
            }
          }}
        >
          {segments.map((segment, index) => (
            <span
              key={`${segment.label}-${index}`}
              className={`u472-s${activeIndex === index ? " is-on" : ""}`}
              data-last={index === segments.length - 1 ? "true" : undefined}
              style={
                {
                  "--u472-i": index,
                  "--u472-w": `${segment.pct.toFixed(2)}%`,
                  "--u472-c": segment.color,
                } as CSSProperties
              }
              onPointerEnter={() => highlight(index)}
            />
          ))}
        </div>

        <ul ref={legendRef} className="u472-lg">
          {segments.map((segment, index) => (
            <li key={`${segment.label}-${index}`}>
              <button
                type="button"
                className={activeIndex === index ? "is-on" : undefined}
                aria-pressed={activeIndex === index}
                style={{ "--u472-c": segment.color } as CSSProperties}
                onPointerEnter={() => highlight(index)}
                onPointerLeave={() => {
                  if (document.activeElement !== eventTarget(legendRef.current, index)) {
                    highlight(-1);
                  }
                }}
                onFocus={() => highlight(index)}
                onBlur={() => highlight(-1)}
                onClick={() => highlight(index)}
              >
                <i />
                <span className="u472-nm">{segment.label}</span>
                <span className="u472-sr">
                  {" "}
                  {segment.formattedValue} ({segment.pctLabel})
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function eventTarget(list: HTMLUListElement | null, index: number): Element | null {
  return list?.querySelectorAll("button")[index] ?? null;
}
