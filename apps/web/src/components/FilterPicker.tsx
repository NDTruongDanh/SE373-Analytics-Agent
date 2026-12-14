// eslint-disable-next-line local/no-unnecessary-comments -- Preserve the upstream MIT attribution.
// Lucian UX/UI Prompt #448 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#448
import { Select } from "radix-ui";
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import "./SeverityPicker.css";

export interface FilterPickerOption<T extends string = string> {
  value: T;
  label: string;
  disabled?: boolean;
}

interface FilterPickerProps<T extends string = string> {
  id: string;
  ariaLabel: string;
  value: T;
  options: ReadonlyArray<FilterPickerOption<T>>;
  onValueChange: (value: T) => void;
  disabled?: boolean;
  placeholder?: string;
}

export function FilterPicker<T extends string>({
  id,
  ariaLabel,
  value,
  options,
  onValueChange,
  disabled = false,
  placeholder,
}: FilterPickerProps<T>) {
  const labelRef = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [labelWidth, setLabelWidth] = useState<number>();
  const [previous, setPrevious] = useState<T>();

  const labelByValue = useMemo(
    () => new Map(options.map((option) => [option.value, option.label])),
    [options],
  );

  const currentLabel = labelByValue.get(value) ?? (value || placeholder || "");

  useLayoutEffect(() => {
    const label = labelRef.current;
    if (!label) return;
    const measure = () => setLabelWidth(label.offsetWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(label);
    return () => observer.disconnect();
  }, [value, currentLabel]);

  function pick(next: string) {
    if (!labelByValue.has(next as T) || next === value) return;
    setPrevious(value);
    onValueChange(next as T);
  }

  return (
    <div className="u448">
      <Select.Root
        value={value || undefined}
        onValueChange={pick}
        open={open}
        onOpenChange={setOpen}
        disabled={disabled}
      >
        <Select.Trigger id={id} className="u448-b">
          <span className="u448-lb" style={{ width: labelWidth }}>
            {previous !== undefined && (
              <span
                key={previous}
                className="is-out"
                aria-hidden="true"
                onAnimationEnd={() => setPrevious(undefined)}
              >
                {labelByValue.get(previous) ?? previous}
              </span>
            )}
            <span key={value} ref={labelRef} className={previous === undefined ? undefined : "is-in"}>
              {currentLabel}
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
            aria-label={ariaLabel}
            onKeyDown={(event) => {
              if (event.key === "Tab") setOpen(false);
            }}
          >
            <Select.Viewport className="u448-v">
              {options.map((option, index) => (
                <Select.Item
                  key={option.value}
                  value={option.value}
                  disabled={option.disabled}
                  className="u448-o"
                  style={{ "--i": index } as CSSProperties}
                >
                  <Select.ItemText>{option.label}</Select.ItemText>
                  <svg className="u448-check" viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M3.5 8.5l3 3 6-6.5" />
                  </svg>
                </Select.Item>
              ))}
            </Select.Viewport>
          </Select.Content>
        </Select.Portal>
      </Select.Root>
      <span className="sr-only" role="status">
        {ariaLabel}: {currentLabel}
      </span>
    </div>
  );
}
