export const LARGE_TIME_RANGE_DAYS = 95;
export const ALL_TIME_RANGE_TOKEN = "ALL_TIME" as const;

export type TimeRangeClarificationParse =
  | { kind: "option"; value: string; isLarge: false }
  | { kind: "range"; value: string; displayLabel: string; spanDays: number; isLarge: boolean }
  | { kind: "open_ended"; value: string; displayLabel: string; isLarge: true }
  | { kind: "all_time"; value: typeof ALL_TIME_RANGE_TOKEN; displayLabel: string; isLarge: true }
  | { kind: "invalid" };

export interface LargeQueryScope {
  kind: "wide_range" | "open_ended" | "all_time";
  label: string;
  spanDays?: number;
}

const EN_MONTH_NUMBERS: Readonly<Record<string, number>> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const ALL_TIME_EXACT_PHRASES = new Set([
  "tat ca",
  "toan bo",
  "toan bo du lieu",
  "toan thoi gian",
  "tat ca thoi gian",
  "tat ca cac nam",
  "tat ca nam",
  "moi thoi gian",
  "moi nam",
  "tu truoc den nay",
  "tu truoc toi nay",
  "tu dau den nay",
  "khong gioi han",
  "khong loc thoi gian",
  "chay toan bo",
  "xem het",
  "all",
  "all_time",
  "all time",
  "all data",
  "all years",
  "whole dataset",
  "entire dataset",
  "full dataset",
  "everything",
  "no time limit",
  "no filter",
  "unbounded",
]);

const EXPLICIT_ALL_TIME_QUESTION_RE =
  /\b(?:toan bo du lieu|tat ca cac nam|tat ca nam|toan bo thoi gian|toan thoi gian|moi thoi gian|tu truoc den nay|tu truoc toi nay|tu dau den nay|khong gioi han thoi gian|all time|all years|entire dataset|whole dataset|full dataset|full history|all historical data)\b/;

function foldAsciiLower(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase();
}

function isVietnameseText(text: string): boolean {
  return /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(
    text,
  );
}

function isPlausibleYear(year: number): boolean {
  return Number.isInteger(year) && year >= 1990 && year <= 2100;
}

function formatYmd(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function parseCalendarDate(text: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!isPlausibleYear(year) || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function addOneDay(year: number, month: number, day: number): string {
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  return formatYmd(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
}

function nextMonthStart(year: number, month: number): string {
  const next = month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
  return formatYmd(next.year, next.month, 1);
}

function spanDaysBetween(startYmd: string, endExclusiveYmd: string): number {
  const startMs = Date.parse(`${startYmd}T00:00:00.000Z`);
  const endMs = Date.parse(`${endExclusiveYmd}T00:00:00.000Z`);
  return Math.round((endMs - startMs) / 86_400_000);
}

function makeRangeResult(
  startYmd: string,
  endExclusiveYmd: string,
  displayLabel: string,
): TimeRangeClarificationParse {
  if (startYmd >= endExclusiveYmd) return { kind: "invalid" };
  const spanDays = spanDaysBetween(startYmd, endExclusiveYmd);
  if (!Number.isFinite(spanDays) || spanDays <= 0) return { kind: "invalid" };
  return {
    kind: "range",
    value: `${startYmd}/${endExclusiveYmd}`,
    displayLabel,
    spanDays,
    isLarge: spanDays > LARGE_TIME_RANGE_DAYS,
  };
}

function formatDisplayDate(ymd: string, vietnamese: boolean): string {
  if (!vietnamese) return ymd;
  const parts = ymd.split("-");
  return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : ymd;
}

export function formatTimeRangeLabel(range: string, vietnamese = true): string {
  const trimmed = range.trim();
  if (trimmed === ALL_TIME_RANGE_TOKEN) {
    return vietnamese ? "toàn bộ dữ liệu" : "all data";
  }
  if (trimmed.startsWith(">=")) {
    const date = trimmed.slice(2);
    return vietnamese ? `từ ${formatDisplayDate(date, true)}` : `from ${date}`;
  }
  if (trimmed.startsWith("<")) {
    const date = trimmed.slice(1);
    return vietnamese ? `trước ${formatDisplayDate(date, true)}` : `before ${date}`;
  }
  const slash = /^(\d{4}-\d{2}-\d{2})\/(\d{4}-\d{2}-\d{2})$/.exec(trimmed);
  if (slash) {
    return `${formatDisplayDate(slash[1]!, vietnamese)} – ${formatDisplayDate(slash[2]!, vietnamese)}`;
  }
  return trimmed;
}

export function parseTimeRangeClarification(
  raw: string,
  allowedOptions?: readonly string[],
): TimeRangeClarificationParse {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: "invalid" };
  if (allowedOptions?.includes(trimmed)) {
    return { kind: "option", value: trimmed, isLarge: false };
  }
  if (/[;'\\"]|--|\/\*/.test(trimmed)) {
    return { kind: "invalid" };
  }

  const exactOpenGte = /^>=\s*(\d{4}-\d{2}-\d{2})$/.exec(trimmed);
  if (exactOpenGte && parseCalendarDate(exactOpenGte[1]!)) {
    return {
      kind: "open_ended",
      value: `>=${exactOpenGte[1]!}`,
      displayLabel: trimmed,
      isLarge: true,
    };
  }
  const exactOpenLt = /^<\s*(\d{4}-\d{2}-\d{2})$/.exec(trimmed);
  if (exactOpenLt && parseCalendarDate(exactOpenLt[1]!)) {
    return {
      kind: "open_ended",
      value: `<${exactOpenLt[1]!}`,
      displayLabel: trimmed,
      isLarge: true,
    };
  }

  const exactSlash = /^(\d{4}-\d{2}-\d{2})\/(\d{4}-\d{2}-\d{2})$/.exec(trimmed);
  if (exactSlash) {
    const start = parseCalendarDate(exactSlash[1]!);
    const end = parseCalendarDate(exactSlash[2]!);
    if (!start || !end) return { kind: "invalid" };
    return makeRangeResult(exactSlash[1]!, exactSlash[2]!, trimmed);
  }

  const normalized = foldAsciiLower(trimmed).replace(/\s+/g, " ").trim();
  if (ALL_TIME_EXACT_PHRASES.has(normalized)) {
    return {
      kind: "all_time",
      value: ALL_TIME_RANGE_TOKEN,
      displayLabel: trimmed,
      isLarge: true,
    };
  }

  const isoWordRange =
    /^(\d{4}-\d{2}-\d{2})\s*(?:to|den|toi|-|–|—)\s*(\d{4}-\d{2}-\d{2})$/.exec(normalized);
  if (isoWordRange) {
    const start = parseCalendarDate(isoWordRange[1]!);
    const end = parseCalendarDate(isoWordRange[2]!);
    if (!start || !end) return { kind: "invalid" };
    return makeRangeResult(
      formatYmd(start.year, start.month, start.day),
      addOneDay(end.year, end.month, end.day),
      trimmed,
    );
  }

  const vnDateRange =
    /^(?:tu\s+)?(\d{1,2})\/(\d{1,2})\/(\d{4})\s*(?:den|toi|to|-|–|—)\s*(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(
      normalized,
    );
  if (vnDateRange) {
    const startStr = formatYmd(
      Number(vnDateRange[3]),
      Number(vnDateRange[2]),
      Number(vnDateRange[1]),
    );
    const endStr = formatYmd(
      Number(vnDateRange[6]),
      Number(vnDateRange[5]),
      Number(vnDateRange[4]),
    );
    const start = parseCalendarDate(startStr);
    const end = parseCalendarDate(endStr);
    if (!start || !end) return { kind: "invalid" };
    return makeRangeResult(startStr, addOneDay(end.year, end.month, end.day), trimmed);
  }

  const multiYear =
    /^(?:(?:ca\s+\d+\s+nam|tu|from)\s+)?(?:nam\s+|year\s+)?(\d{4})\s*(?:-|–|—|den|toi|to|va|and)\s*(?:nam\s+|year\s+)?(\d{4})$/.exec(
      normalized,
    );
  if (multiYear) {
    const y1 = Number(multiYear[1]);
    const y2 = Number(multiYear[2]);
    if (!isPlausibleYear(y1) || !isPlausibleYear(y2) || y1 > y2) return { kind: "invalid" };
    return makeRangeResult(formatYmd(y1, 1, 1), formatYmd(y2 + 1, 1, 1), trimmed);
  }

  const singleYear =
    /^(?:(?:ca|toan|toan bo|tron|nguyen|trong|whole|full|entire|all of|in)\s+)?(?:(?:nam|year)\s+)?(\d{4})$/.exec(
      normalized,
    );
  if (singleYear) {
    const y = Number(singleYear[1]);
    if (!isPlausibleYear(y)) return { kind: "invalid" };
    return makeRangeResult(formatYmd(y, 1, 1), formatYmd(y + 1, 1, 1), trimmed);
  }

  const h1 =
    /^(?:h1\s*[-/]?\s*(\d{4})|(\d{4})\s*[-/]?\s*h1|(?:nua dau|6 thang dau|first half(?:\s+of)?)(?:\s+(?:nam|year))?\s*(\d{4}))$/.exec(
      normalized,
    );
  if (h1) {
    const y = Number(h1[1] ?? h1[2] ?? h1[3]);
    if (!isPlausibleYear(y)) return { kind: "invalid" };
    return makeRangeResult(formatYmd(y, 1, 1), formatYmd(y, 7, 1), trimmed);
  }

  const h2 =
    /^(?:h2\s*[-/]?\s*(\d{4})|(\d{4})\s*[-/]?\s*h2|(?:nua cuoi|6 thang cuoi|second half(?:\s+of)?)(?:\s+(?:nam|year))?\s*(\d{4}))$/.exec(
      normalized,
    );
  if (h2) {
    const y = Number(h2[1] ?? h2[2] ?? h2[3]);
    if (!isPlausibleYear(y)) return { kind: "invalid" };
    return makeRangeResult(formatYmd(y, 7, 1), formatYmd(y + 1, 1, 1), trimmed);
  }

  const quarter =
    /^(?:quy|q)\s*0?([1-4])\s*(?:\/|\s+(?:nam\s+)?|\s*-?\s*)(\d{4})$/.exec(normalized) ??
    /^(\d{4})\s*[/-]?\s*(?:quy|q)\s*0?([1-4])$/.exec(normalized);
  if (quarter) {
    const isYearFirst = quarter[1]!.length === 4;
    const y = Number(isYearFirst ? quarter[1] : quarter[2]);
    const q = Number(isYearFirst ? quarter[2] : quarter[1]);
    if (!isPlausibleYear(y)) return { kind: "invalid" };
    const startMonth = (q - 1) * 3 + 1;
    const endMonth = startMonth + 3;
    const endYmd =
      endMonth > 12 ? formatYmd(y + 1, endMonth - 12, 1) : formatYmd(y, endMonth, 1);
    return makeRangeResult(formatYmd(y, startMonth, 1), endYmd, trimmed);
  }

  const yearMonthRange =
    /^(\d{4})-(0[1-9]|1[0-2])\s*(?:to|den|toi|-|–|—)\s*(\d{4})-(0[1-9]|1[0-2])$/.exec(
      normalized,
    );
  if (yearMonthRange) {
    const y1 = Number(yearMonthRange[1]);
    const m1 = Number(yearMonthRange[2]);
    const y2 = Number(yearMonthRange[3]);
    const m2 = Number(yearMonthRange[4]);
    if (!isPlausibleYear(y1) || !isPlausibleYear(y2)) return { kind: "invalid" };
    return makeRangeResult(formatYmd(y1, m1, 1), nextMonthStart(y2, m2), trimmed);
  }

  const viMonthRange =
    /^(?:tu\s+)?(?:thang|t)\s*0?([1-9]|1[0-2])(?:\s*(?:\/|\s+nam\s+|\s+)(\d{4}))?\s*(?:-|–|—|den|toi|to)\s*(?:thang|t)\s*0?([1-9]|1[0-2])\s*(?:\/|\s+nam\s+|\s+)(\d{4})$/.exec(
      normalized,
    );
  if (viMonthRange) {
    const m1 = Number(viMonthRange[1]);
    const y2 = Number(viMonthRange[4]);
    const y1 = viMonthRange[2] ? Number(viMonthRange[2]) : y2;
    const m2 = Number(viMonthRange[3]);
    if (!isPlausibleYear(y1) || !isPlausibleYear(y2)) return { kind: "invalid" };
    return makeRangeResult(formatYmd(y1, m1, 1), nextMonthStart(y2, m2), trimmed);
  }

  const yearMonth = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(normalized);
  if (yearMonth) {
    const y = Number(yearMonth[1]);
    const m = Number(yearMonth[2]);
    if (!isPlausibleYear(y)) return { kind: "invalid" };
    return makeRangeResult(formatYmd(y, m, 1), nextMonthStart(y, m), trimmed);
  }

  const viMonth = /^(?:thang|t)\s*0?([1-9]|1[0-2])\s*(?:\/|\s+nam\s+|\s+)(\d{4})$/.exec(
    normalized,
  );
  if (viMonth) {
    const m = Number(viMonth[1]);
    const y = Number(viMonth[2]);
    if (!isPlausibleYear(y)) return { kind: "invalid" };
    return makeRangeResult(formatYmd(y, m, 1), nextMonthStart(y, m), trimmed);
  }

  const enMonth = /^([a-z]+)\s+(\d{4})$/.exec(normalized);
  if (enMonth) {
    const m = EN_MONTH_NUMBERS[enMonth[1]!];
    const y = Number(enMonth[2]);
    if (m !== undefined && isPlausibleYear(y)) {
      return makeRangeResult(formatYmd(y, m, 1), nextMonthStart(y, m), trimmed);
    }
  }

  const openSince =
    /^(?:tu\s+(?:nam\s+)?|since\s+(?:year\s+)?|from\s+(?:year\s+)?)(\d{4})(?:\s+(?:tro di|den nay|toi nay|onwards?))?$/.exec(
      normalized,
    );
  if (openSince) {
    const y = Number(openSince[1]);
    if (!isPlausibleYear(y)) return { kind: "invalid" };
    return {
      kind: "open_ended",
      value: `>=${formatYmd(y, 1, 1)}`,
      displayLabel: trimmed,
      isLarge: true,
    };
  }

  const openBefore = /^(?:truoc\s+(?:nam\s+)?|before\s+(?:year\s+)?)(\d{4})$/.exec(normalized);
  if (openBefore) {
    const y = Number(openBefore[1]);
    if (!isPlausibleYear(y)) return { kind: "invalid" };
    return {
      kind: "open_ended",
      value: `<${formatYmd(y, 1, 1)}`,
      displayLabel: trimmed,
      isLarge: true,
    };
  }

  return { kind: "invalid" };
}

export function isExplicitAllTimeRequest(
  question: string,
  timeRange?: string | null,
): boolean {
  if (timeRange?.trim()) {
    const parsed = parseTimeRangeClarification(timeRange);
    if (parsed.kind === "all_time") return true;
  }
  const normalized = foldAsciiLower(question).replace(/\s+/g, " ");
  return EXPLICIT_ALL_TIME_QUESTION_RE.test(normalized);
}

export function detectLargeQueryScope(
  question: string,
  timeRange?: string | null,
): LargeQueryScope | null {
  const vi = isVietnameseText(question);
  if (timeRange?.trim()) {
    const parsed = parseTimeRangeClarification(timeRange);
    if (parsed.kind === "all_time") {
      return { kind: "all_time", label: formatTimeRangeLabel(ALL_TIME_RANGE_TOKEN, vi) };
    }
    if (parsed.kind === "range" && !parsed.isLarge) {
      return null;
    }
  }

  if (isExplicitAllTimeRequest(question)) {
    return { kind: "all_time", label: formatTimeRangeLabel(ALL_TIME_RANGE_TOKEN, vi) };
  }

  const normalized = foldAsciiLower(question).replace(/\s+/g, " ");

  const slashRange = /\b(\d{4}-\d{2}-\d{2})\/(\d{4}-\d{2}-\d{2})\b/.exec(normalized);
  if (slashRange) {
    const start = parseCalendarDate(slashRange[1]!);
    const end = parseCalendarDate(slashRange[2]!);
    if (start && end) {
      const startYmd = formatYmd(start.year, start.month, start.day);
      const endYmd = formatYmd(end.year, end.month, end.day);
      if (startYmd < endYmd) {
        const spanDays = spanDaysBetween(startYmd, endYmd);
        if (spanDays > LARGE_TIME_RANGE_DAYS) {
          const value = `${startYmd}/${endYmd}`;
          return {
            kind: "wide_range",
            label: formatTimeRangeLabel(value, vi),
            spanDays,
          };
        }
      }
    }
  }

  const explicitDateRange = /\b(\d{4}-\d{2}-\d{2})\s*(?:to|den|toi|-|–|—)\s*(\d{4}-\d{2}-\d{2})\b/.exec(
    normalized,
  );
  if (explicitDateRange) {
    const start = parseCalendarDate(explicitDateRange[1]!);
    const end = parseCalendarDate(explicitDateRange[2]!);
    if (start && end) {
      const startYmd = formatYmd(start.year, start.month, start.day);
      const endExclusive = addOneDay(end.year, end.month, end.day);
      if (startYmd < endExclusive) {
        const spanDays = spanDaysBetween(startYmd, endExclusive);
        if (spanDays > LARGE_TIME_RANGE_DAYS) {
          const value = `${startYmd}/${endExclusive}`;
          return {
            kind: "wide_range",
            label: formatTimeRangeLabel(value, vi),
            spanDays,
          };
        }
      }
    }
  }

  const fromYear =
    /\b(?:tu\s+(?:nam\s+)?|since\s+(?:year\s+)?|from\s+(?:year\s+)?)(\d{4})\b(?![-/])/.exec(
      normalized,
    );
  if (fromYear) {
    const y = Number(fromYear[1]);
    const remaining = normalized.slice(fromYear.index + fromYear[0].length);
    if (isPlausibleYear(y) && !/\b(?:den|toi|to|until|through|thru)\b/.test(remaining)) {
      return {
        kind: "open_ended",
        label: formatTimeRangeLabel(`>=${formatYmd(y, 1, 1)}`, vi),
      };
    }
  }

  const beforeYear = /\b(?:truoc\s+(?:nam\s+)?|before\s+(?:year\s+)?)(\d{4})\b(?![-/])/.exec(
    normalized,
  );
  if (beforeYear) {
    const y = Number(beforeYear[1]);
    if (isPlausibleYear(y)) {
      return {
        kind: "open_ended",
        label: formatTimeRangeLabel(`<${formatYmd(y, 1, 1)}`, vi),
      };
    }
  }

  const multiYear =
    /\b(?:tu\s+)?(?:nam\s+|year\s+)?(\d{4})\s*(?:-|–|—|den|toi|to)\s*(?:nam\s+|year\s+)?(\d{4})\b/.exec(
      normalized,
    );
  if (multiYear) {
    const y1 = Number(multiYear[1]);
    const y2 = Number(multiYear[2]);
    if (isPlausibleYear(y1) && isPlausibleYear(y2) && y2 >= y1) {
      const start = formatYmd(y1, 1, 1);
      const end = formatYmd(y2 + 1, 1, 1);
      const spanDays = spanDaysBetween(start, end);
      if (spanDays > LARGE_TIME_RANGE_DAYS) {
        return {
          kind: "wide_range",
          label: formatTimeRangeLabel(`${start}/${end}`, vi),
          spanDays,
        };
      }
    }
  }

  const h1Match =
    /\b(?:h1\s*[-/]?\s*(\d{4})|(?:6\s*thang\s*dau|nua\s*dau|first\s*half(?:\s*of)?)(?:\s+(?:nam|year))?\s*(\d{4}))\b/.exec(
      normalized,
    );
  if (h1Match) {
    const y = Number(h1Match[1] ?? h1Match[2]);
    if (isPlausibleYear(y)) {
      const start = formatYmd(y, 1, 1);
      const end = formatYmd(y, 7, 1);
      return {
        kind: "wide_range",
        label: formatTimeRangeLabel(`${start}/${end}`, vi),
        spanDays: spanDaysBetween(start, end),
      };
    }
  }

  const h2Match =
    /\b(?:h2\s*[-/]?\s*(\d{4})|(?:6\s*thang\s*cuoi|nua\s*cuoi|second\s*half(?:\s*of)?)(?:\s+(?:nam|year))?\s*(\d{4}))\b/.exec(
      normalized,
    );
  if (h2Match) {
    const y = Number(h2Match[1] ?? h2Match[2]);
    if (isPlausibleYear(y)) {
      const start = formatYmd(y, 7, 1);
      const end = formatYmd(y + 1, 1, 1);
      return {
        kind: "wide_range",
        label: formatTimeRangeLabel(`${start}/${end}`, vi),
        spanDays: spanDaysBetween(start, end),
      };
    }
  }

  const explicitFullYear =
    /\b(?:(?:ca|toan|toan bo|tron|nguyen)\s+nam|(?:whole|full|entire)\s+(?:year\s+)?|all\s+of\s+)(\d{4})\b/.exec(
      normalized,
    );
  if (explicitFullYear) {
    const y = Number(explicitFullYear[1]);
    if (isPlausibleYear(y)) {
      const start = formatYmd(y, 1, 1);
      const end = formatYmd(y + 1, 1, 1);
      return {
        kind: "wide_range",
        label: formatTimeRangeLabel(`${start}/${end}`, vi),
        spanDays: spanDaysBetween(start, end),
      };
    }
  }

  for (const match of normalized.matchAll(/\bnam\s+(\d{4})\b/g)) {
    const y = Number(match[1]);
    if (!isPlausibleYear(y)) continue;
    const prefix = normalized.slice(0, match.index ?? 0).trimEnd();
    if (/(?:\b(?:thang|t|quy|q|tuan|ngay)\s*\d+|\b(?:truoc|tu|den|toi))$/.test(prefix)) {
      continue;
    }
    const start = formatYmd(y, 1, 1);
    const end = formatYmd(y + 1, 1, 1);
    return {
      kind: "wide_range",
      label: formatTimeRangeLabel(`${start}/${end}`, vi),
      spanDays: spanDaysBetween(start, end),
    };
  }

  return null;
}

export function buildLargeQueryWarningReason(input: {
  question: string;
  table?: string;
  scopeLabel?: string;
  estimatedCost?: number;
  estimatedRows?: number;
}): string {
  const vi = isVietnameseText(input.question);
  const scope = input.scopeLabel?.trim();
  const table = input.table?.trim();
  if (vi) {
    const scopePart = scope ? ` (${scope})` : "";
    const tablePart = table ? ` trên bảng ${table}` : "";
    const detail = `Truy vấn xử lý lượng dữ liệu lớn${tablePart}${scopePart} và có thể mất nhiều thời gian để phản hồi. Bạn có muốn tiếp tục chạy không?`;
    return detail.slice(0, 290);
  }
  const scopePart = scope ? ` (${scope})` : "";
  const tablePart = table ? ` on table ${table}` : "";
  const detail = `This query processes a large amount of data${tablePart}${scopePart} and may take a long time to respond. Do you want to run it?`;
  return detail.slice(0, 290);
}

export function buildLargeQueryCancelledMessage(question: string): string {
  return isVietnameseText(question)
    ? "Đã hủy chạy truy vấn dữ liệu lớn theo yêu cầu của bạn. Bạn có thể chọn khoảng thời gian hẹp hơn (ví dụ theo quý hoặc tháng) để có phản hồi nhanh hơn."
    : "Large query execution was cancelled. Please specify a narrower time range (for example, a quarter or month) for a faster response.";
}

export function hasUnexpectedYearUpperBound(question: string, sql: string): boolean {
  const normalized = question.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "d").toLowerCase();
  const fromYear = /\b(?:tu\s+(?:nam\s+)?|since\s+(?:year\s+)?|from\s+(?:year\s+)?)(\d{4})\b(?![-/])/.exec(normalized);
  if (!fromYear) return false;
  const remaining = normalized.slice(fromYear.index + fromYear[0].length);
  if (/\b(?:den|toi|to|until|through|thru)\b/.test(remaining)) return false;
  const query = sql.replace(/--[^\n]*/g, " ").replace(/\/\*[\s\S]*?\*\//g, " ");
  return /\bpurchase_date\s*(?:<|<=|between\b)/i.test(query) ||
    /(?:date\s*)?'\d{4}-\d{2}-\d{2}'\s*(?:>|>=)\s*(?:[\w]+\.)?purchase_date\b/i.test(query) ||
    /\bextract\s*\(\s*year\s+from\s+(?:[\w]+\.)?purchase_date\s*\)\s*(?:=|<|<=|between\b)/i.test(query);
}
