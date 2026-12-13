// eslint-disable-next-line local/no-unnecessary-comments -- Preserve the upstream MIT attribution.
// Lucian UX/UI Prompt #448 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#448
import type { AlertSeverity } from "@shared/contracts";
import { Select } from "radix-ui";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import "./SeverityPicker.css";

type SeverityValue = "all" | AlertSeverity;

const labels: Record<SeverityValue, string> = {
  all: "Tất cả mức độ",
  critical: "critical",
  warning: "warning",
  info: "info",
};

interface SeverityPickerProps {
  id: string;
  value: SeverityValue;
  onValueChange: (value: SeverityValue) => void;
}

export function SeverityPicker({ id, value, onValueChange }: SeverityPickerProps) {
  const labelRef = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [labelWidth, setLabelWidth] = useState<number>();
  const [previous, setPrevious] = useState<SeverityValue>();

  useLayoutEffect(() => {
    const label = labelRef.current;
    if (!label) return;
    const measure = () => setLabelWidth(label.offsetWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(label);
    return () => observer.disconnect();
  }, [value]);

  function pick(next: string) {
    if (!Object.hasOwn(labels, next) || next === value) return;
    setPrevious(value);
    onValueChange(next as SeverityValue);
  }

  return (
    <div className="u448">
      <Select.Root value={value} onValueChange={pick} open={open} onOpenChange={setOpen}>
        <Select.Trigger id={id} className="u448-b">
          <span className="u448-lb" style={{ width: labelWidth }}>
            {previous !== undefined && (
              <span key={previous} className="is-out" aria-hidden="true" onAnimationEnd={() => setPrevious(undefined)}>
                {labels[previous]}
              </span>
            )}
            <span key={value} ref={labelRef} className={previous === undefined ? undefined : "is-in"}>
              {labels[value]}
            </span>
          </span>
          <Select.Icon asChild>
            <svg className="u448-cv" viewBox="0 0 12 12" aria-hidden="true">
              <path d="M3 4.6 6 7.6l3-3" />
            </svg>
          </Select.Icon>
        </Select.Trigger>
        <Select.Portal>
          <Select.Content
            className="u448 u448-p"
            position="popper"
            align="center"
            sideOffset={10}
            collisionPadding={16}
            aria-label="Mức độ"
            onKeyDown={(event) => {
              if (event.key === "Tab") setOpen(false);
            }}
          >
            <Select.Viewport className="u448-v">
              {Object.entries(labels).map(([option, label], index) => (
                <Select.Item key={option} value={option} className="u448-o" style={{ "--i": index } as CSSProperties}>
                  <Select.ItemText>{label}</Select.ItemText>
                  <svg className="u448-check" viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M3.5 8.5l3 3 6-6.5" />
                  </svg>
                </Select.Item>
              ))}
            </Select.Viewport>
          </Select.Content>
        </Select.Portal>
      </Select.Root>
      <span className="sr-only" role="status">Mức độ: {labels[value]}</span>
    </div>
  );
}
