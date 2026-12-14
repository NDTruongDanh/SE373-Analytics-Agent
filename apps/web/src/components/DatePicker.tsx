// eslint-disable-next-line local/no-unnecessary-comments -- Preserve the upstream MIT attribution.
// Lucian UX/UI Prompt #431 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#431
import { Calendar } from "lucide-react";
import { Popover } from "radix-ui";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import "./DatePicker.css";

const MONTHS = [
  "Tháng 1",
  "Tháng 2",
  "Tháng 3",
  "Tháng 4",
  "Tháng 5",
  "Tháng 6",
  "Tháng 7",
  "Tháng 8",
  "Tháng 9",
  "Tháng 10",
  "Tháng 11",
  "Tháng 12",
];

const WEEKDAYS_SHORT = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];
const WEEKDAYS_FULL = [
  "Chủ nhật",
  "Thứ hai",
  "Thứ ba",
  "Thứ tư",
  "Thứ năm",
  "Thứ sáu",
  "Thứ bảy",
];

function dateKey(d: Date): number {
  return d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate();
}

function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function parseIsoDate(iso: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const date = new Date(year, month, day);
  if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) {
    return null;
  }
  return date;
}

function formatDisplayDate(iso: string): string {
  const parsed = parseIsoDate(iso);
  if (!parsed) return iso || "Chọn ngày";
  const dd = String(parsed.getDate()).padStart(2, "0");
  const mm = String(parsed.getMonth() + 1).padStart(2, "0");
  return `${dd}/${mm}/${parsed.getFullYear()}`;
}

function formatAriaDate(d: Date): string {
  return `${WEEKDAYS_FULL[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

function startOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

interface DatePickerProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  minDate?: Date;
  maxDate?: Date;
}

export function DatePicker({
  id,
  value,
  onChange,
  disabled = false,
  minDate,
  maxDate,
}: DatePickerProps) {
  const today = useMemo(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }, []);

  const minBound = useMemo(
    () => (minDate ? new Date(minDate.getFullYear(), minDate.getMonth(), minDate.getDate()) : today),
    [minDate, today],
  );
  const maxBound = useMemo(
    () =>
      maxDate
        ? new Date(maxDate.getFullYear(), maxDate.getMonth(), maxDate.getDate())
        : new Date(today.getFullYear(), today.getMonth() + 4, 0),
    [maxDate, today],
  );
  const firstMonth = useMemo(() => startOfMonth(minBound), [minBound]);

  const selectedDate = useMemo(() => parseIsoDate(value), [value]);

  const [open, setOpen] = useState(false);
  const [pickingYear, setPickingYear] = useState(false);
  const [view, setView] = useState<Date>(() => startOfMonth(selectedDate ?? today));
  const [slideDir, setSlideDir] = useState<number>(0);
  const [slideTick, setSlideTick] = useState<number>(0);
  const [liveMessage, setLiveMessage] = useState<string>("");
  const [gridNode, setGridNode] = useState<HTMLDivElement | null>(null);

  const selRef = useRef<HTMLElement>(null);
  const prevSelectedRef = useRef<Date | null>(selectedDate);
  const jumpRef = useRef<boolean>(true);
  const pendingFocusDayRef = useRef<number | null>(null);

  useEffect(() => {
    if (open) {
      setView(startOfMonth(selectedDate ?? today));
      setPickingYear(false);
      setSlideDir(0);
      jumpRef.current = true;
    }
  }, [open, selectedDate, today]);

  const inView = useCallback(
    (d: Date | null): d is Date =>
      Boolean(d && d.getFullYear() === view.getFullYear() && d.getMonth() === view.getMonth()),
    [view],
  );

  const moveSelectionCircle = useCallback(
    (jump: boolean) => {
      const selEl = selRef.current;
      if (!selEl || !gridNode) return;

      const btn = inView(selectedDate)
        ? gridNode.querySelector<HTMLButtonElement>(`[data-day="${selectedDate.getDate()}"]`)
        : null;

      selEl.classList.toggle("is-jump", jump);
      if (btn) {
        selEl.style.setProperty("--sx", `${btn.offsetLeft}px`);
        selEl.style.setProperty("--sy", `${btn.offsetTop}px`);
      }
      selEl.style.setProperty("--ss", btn ? "1" : "0");
      if (jump) {
        void selEl.offsetWidth;
        selEl.classList.remove("is-jump");
      }
    },
    [gridNode, inView, selectedDate],
  );

  useLayoutEffect(() => {
    if (!open || pickingYear || !gridNode) return;
    moveSelectionCircle(jumpRef.current);
    jumpRef.current = false;
    prevSelectedRef.current = selectedDate;

    if (pendingFocusDayRef.current !== null) {
      const targetBtn = gridNode.querySelector<HTMLButtonElement>(
        `[data-day="${pendingFocusDayRef.current}"]`,
      );
      pendingFocusDayRef.current = null;
      targetBtn?.focus({ preventScroll: true });
    }
  }, [open, pickingYear, gridNode, view, selectedDate, moveSelectionCircle]);

  const years = useMemo(() => {
    const startYear = minBound.getFullYear();
    const endYear = maxBound.getFullYear();
    const list: number[] = [];
    for (let y = startYear; y <= endYear; y += 1) {
      list.push(y);
    }
    return list;
  }, [maxBound, minBound]);

  const cells = useMemo(() => {
    const y = view.getFullYear();
    const m = view.getMonth();
    const off = new Date(y, m, 1).getDay();
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    const list: Array<{ day: number | null; date: Date | null }> = [];
    for (let i = 0; i < 42; i += 1) {
      const day = i - off + 1;
      if (day < 1 || day > daysInMonth) {
        list.push({ day: null, date: null });
      } else {
        list.push({ day, date: new Date(y, m, day) });
      }
    }
    return list;
  }, [view]);

  const focusableDay = useMemo(() => {
    if (inView(selectedDate)) {
      const k = dateKey(selectedDate);
      if (k >= dateKey(minBound) && k <= dateKey(maxBound)) {
        return selectedDate.getDate();
      }
    }
    if (inView(today)) {
      const k = dateKey(today);
      if (k >= dateKey(minBound) && k <= dateKey(maxBound)) {
        return today.getDate();
      }
    }
    const firstEnabled = cells.find(
      (c) => c.date && dateKey(c.date) >= dateKey(minBound) && dateKey(c.date) <= dateKey(maxBound),
    );
    return firstEnabled?.day ?? null;
  }, [cells, inView, maxBound, minBound, selectedDate, today]);

  function pickDate(d: Date, focusAfter: boolean) {
    const prev = prevSelectedRef.current;
    jumpRef.current = !inView(prev);
    if (focusAfter) {
      pendingFocusDayRef.current = d.getDate();
    }
    onChange(toIsoDate(d));
    setLiveMessage(formatAriaDate(d));

    const reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!reducedMotion && selRef.current && typeof selRef.current.animate === "function") {
      selRef.current.animate(
        [
          { borderRadius: "50%", filter: "brightness(1.15)" },
          { borderRadius: "50%", filter: "none" },
        ],
        { duration: 400 },
      );
    }
  }

  function shiftMonth(delta: number) {
    const nextView = new Date(view.getFullYear(), view.getMonth() + delta, 1);
    const nextMonthIdx = nextView.getFullYear() * 12 + nextView.getMonth();
    const minMonthIdx = firstMonth.getFullYear() * 12 + firstMonth.getMonth();
    const maxMonthIdx = maxBound.getFullYear() * 12 + maxBound.getMonth();
    if (nextMonthIdx < minMonthIdx || nextMonthIdx > maxMonthIdx) return;
    jumpRef.current = true;
    setSlideDir(delta);
    setSlideTick((t) => t + 1);
    setView(nextView);
  }

  function selectYear(year: number) {
    let nextView = new Date(year, view.getMonth(), 1);
    if (nextView.getFullYear() * 12 + nextView.getMonth() < firstMonth.getFullYear() * 12 + firstMonth.getMonth()) {
      nextView = new Date(firstMonth.getFullYear(), firstMonth.getMonth(), 1);
    }
    if (nextView.getFullYear() * 12 + nextView.getMonth() > maxBound.getFullYear() * 12 + maxBound.getMonth()) {
      nextView = new Date(maxBound.getFullYear(), maxBound.getMonth(), 1);
    }
    jumpRef.current = true;
    setSlideDir(0);
    setView(nextView);
    setPickingYear(false);
  }

  function handleGridKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = (event.target as HTMLElement).closest<HTMLButtonElement>(".u431-d");
    if (!target) return;
    const day = Number(target.dataset.day);
    if (!Number.isFinite(day)) return;

    const cur = new Date(view.getFullYear(), view.getMonth(), day);
    const moveMap: Record<string, number> = {
      ArrowRight: 1,
      ArrowLeft: -1,
      ArrowDown: 7,
      ArrowUp: -7,
    };

    let next: Date | null = null;
    if (event.key in moveMap) {
      next = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() + moveMap[event.key]!);
    } else if (event.key === "PageDown" || event.key === "PageUp") {
      next = new Date(
        cur.getFullYear(),
        cur.getMonth() + (event.key === "PageDown" ? 1 : -1),
        Math.min(cur.getDate(), 28),
      );
    } else {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    if (dateKey(next) < dateKey(minBound)) next = new Date(minBound);
    if (dateKey(next) > dateKey(maxBound)) next = new Date(maxBound);

    const monthDir =
      next.getFullYear() * 12 + next.getMonth() - (view.getFullYear() * 12 + view.getMonth());
    if (monthDir !== 0) {
      jumpRef.current = true;
      setSlideDir(monthDir);
      setSlideTick((t) => t + 1);
      setView(startOfMonth(next));
    }
    pickDate(next, true);
  }

  const prevDisabled = pickingYear || dateKey(view) <= dateKey(firstMonth);
  const nextDisabled =
    pickingYear ||
    view.getFullYear() * 12 + view.getMonth() >=
      maxBound.getFullYear() * 12 + maxBound.getMonth();

  const slideClass = slideDir > 0 ? "is-l" : slideDir < 0 ? "is-r" : "";

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          id={id}
          type="button"
          disabled={disabled}
          className="u431-trigger"
          aria-haspopup="dialog"
          aria-expanded={open}
        >
          <span>{formatDisplayDate(value)}</span>
          <Calendar className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="u431"
          align="start"
          sideOffset={8}
          collisionPadding={16}
        >
          <div className="u431-c">
            <div className="u431-hd">
              <div className="u431-title" aria-live="polite">
                <span>{MONTHS[view.getMonth()]}</span>
                <button
                  type="button"
                  className="u431-yr"
                  aria-label="Chọn năm"
                  aria-expanded={pickingYear}
                  onClick={() => setPickingYear((prev) => !prev)}
                >
                  <span>{view.getFullYear()}</span>
                  <svg viewBox="0 0 12 12" aria-hidden="true">
                    <path d="M3 4.6 6 7.6l3-3" />
                  </svg>
                </button>
              </div>
              <button
                type="button"
                className="u431-nav"
                aria-label="Tháng trước"
                disabled={prevDisabled}
                onClick={() => shiftMonth(-1)}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="m14.5 6-6 6 6 6" />
                </svg>
              </button>
              <button
                type="button"
                className="u431-nav"
                aria-label="Tháng sau"
                disabled={nextDisabled}
                onClick={() => shiftMonth(1)}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="m9.5 6 6 6-6 6" />
                </svg>
              </button>
            </div>
            {pickingYear ? (
              <div className="u431-yg" role="listbox" aria-label="Chọn năm">
                {years.map((y) => (
                  <button
                    key={y}
                    type="button"
                    role="option"
                    aria-selected={y === view.getFullYear()}
                    className="u431-yb"
                    onClick={() => selectYear(y)}
                  >
                    {y}
                  </button>
                ))}
              </div>
            ) : (
              <>
                <div className="u431-wk" aria-hidden="true">
                  {WEEKDAYS_SHORT.map((w, idx) => (
                    <span key={`${w}-${idx}`}>{w}</span>
                  ))}
                </div>
                <div className="u431-gw">
                  <i ref={selRef} className="u431-sel" aria-hidden="true" />
                  <div
                    key={slideTick}
                    ref={setGridNode}
                    className={`u431-g ${slideClass}`.trim()}
                    role="grid"
                    aria-label="Chọn ngày"
                    onKeyDown={handleGridKeyDown}
                  >
                    {cells.map((cell, index) => {
                      if (cell.day === null || cell.date === null) {
                        return <span key={`empty-${index}`} role="gridcell" />;
                      }
                      const d = cell.date;
                      const isToday = dateKey(d) === dateKey(today);
                      const isAllowed =
                        dateKey(d) >= dateKey(minBound) && dateKey(d) <= dateKey(maxBound);
                      const isSelected = Boolean(
                        selectedDate && dateKey(d) === dateKey(selectedDate),
                      );
                      return (
                        <button
                          key={cell.day}
                          type="button"
                          role="gridcell"
                          className="u431-d"
                          data-day={cell.day}
                          tabIndex={focusableDay === cell.day ? 0 : -1}
                          aria-selected={isSelected}
                          aria-current={isToday ? "date" : undefined}
                          aria-label={`${formatAriaDate(d)}${isToday ? ", hôm nay" : ""}`}
                          disabled={!isAllowed}
                          onClick={() => {
                            if (isAllowed) pickDate(d, false);
                          }}
                        >
                          {cell.day}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}
          </div>
          <p className="u431-live" role="status">
            {liveMessage}
          </p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
