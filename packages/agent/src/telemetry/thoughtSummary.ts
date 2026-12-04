import { redactPII } from "@shared/access-policy";
import type { SseThoughtSummaryData } from "@shared/contracts";

const THOUGHT_BLOCK_TYPES = new Set(["thinking", "reasoning", "thought"]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readSummaryArray(value: unknown): string {
  if (!Array.isArray(value)) return "";
  const parts: string[] = [];
  for (const entry of value) {
    const text = asRecord(entry)?.["text"];
    if (typeof text === "string" && text.length > 0) {
      parts.push(text);
    }
  }
  return parts.join(" ");
}

export function extractChunkThought(chunk: unknown): string {
  const rec = asRecord(chunk);
  if (!rec) return "";

  const parts: string[] = [];
  const kwargs = asRecord(rec["additional_kwargs"]);
  const meta = asRecord(rec["response_metadata"]);

  for (const candidate of [
    kwargs?.["reasoning_content"],
    kwargs?.["reasoning"],
    meta?.["reasoning_content"],
  ]) {
    if (typeof candidate === "string" && candidate.length > 0) {
      parts.push(candidate);
    }
  }

  const content = rec["content"];
  if (Array.isArray(content)) {
    for (const block of content) {
      const b = asRecord(block);
      const type = typeof b?.["type"] === "string" ? b["type"].toLowerCase() : "";
      if (!THOUGHT_BLOCK_TYPES.has(type)) continue;
      const text =
        (typeof b?.["thinking"] === "string" && b["thinking"]) ||
        (typeof b?.["reasoning"] === "string" && b["reasoning"]) ||
        (typeof b?.["text"] === "string" && b["text"]) ||
        readSummaryArray(b?.["summary"]);
      if (text) parts.push(text);
    }
  }

  return parts.join("");
}

const OPEN_TAG = "<think>";
const CLOSE_TAG = "</think>";

function trailingTagPrefixLength(text: string, tag: string): number {
  const maxCheck = Math.min(text.length, tag.length - 1);
  for (let len = maxCheck; len > 0; len -= 1) {
    if (tag.startsWith(text.slice(text.length - len).toLowerCase())) {
      return len;
    }
  }
  return 0;
}

/** Splits inline `<think>...</think>` regions from content across arbitrary chunk boundaries. */
export class ThinkTagSplitter {
  private insideThink = false;
  private carry = "";

  push(chunk: string): { content: string; thought: string } {
    if (!chunk) return { content: "", thought: "" };
    let buffer = this.carry + chunk;
    this.carry = "";
    let content = "";
    let thought = "";

    while (buffer.length > 0) {
      const lower = buffer.toLowerCase();
      if (this.insideThink) {
        const closeIdx = lower.indexOf(CLOSE_TAG);
        if (closeIdx >= 0) {
          thought += buffer.slice(0, closeIdx);
          buffer = buffer.slice(closeIdx + CLOSE_TAG.length);
          this.insideThink = false;
          continue;
        }
        const prefixLen = trailingTagPrefixLength(buffer, CLOSE_TAG);
        if (prefixLen > 0) {
          thought += buffer.slice(0, buffer.length - prefixLen);
          this.carry = buffer.slice(buffer.length - prefixLen);
        } else {
          thought += buffer;
        }
        buffer = "";
      } else {
        const openIdx = lower.indexOf(OPEN_TAG);
        if (openIdx >= 0) {
          content += buffer.slice(0, openIdx);
          buffer = buffer.slice(openIdx + OPEN_TAG.length);
          this.insideThink = true;
          continue;
        }
        const prefixLen = trailingTagPrefixLength(buffer, OPEN_TAG);
        if (prefixLen > 0) {
          content += buffer.slice(0, buffer.length - prefixLen);
          this.carry = buffer.slice(buffer.length - prefixLen);
        } else {
          content += buffer;
        }
        buffer = "";
      }
    }

    return { content, thought };
  }

  flush(): { content: string; thought: string } {
    const trailing = this.carry;
    this.carry = "";
    if (!trailing) return { content: "", thought: "" };
    return this.insideThink
      ? { content: "", thought: trailing }
      : { content: trailing, thought: "" };
  }
}

const BOLD_HEADING_RE = /^\s*(?:[-*•]\s+|\d+\.\s+)?\*\*([^*]{3,200})\*\*:?\s*$/;
const MD_HEADING_RE = /^\s*#{1,4}\s+(.{3,200})$/;
const BOLD_LEAD_RE = /^\s*\*\*([^*]{3,140})\*\*\s*[:—–-]\s+/;
const SQL_SNIPPET_RE = /\bSELECT\b[\s\S]*\bFROM\b|\bWITH\s+\w+\s+AS\s*\(/i;
const TITLE_MAX_CHARS = 140;
const FALLBACK_MAX_CHARS = 120;

export interface ThoughtSummaryExtractorOptions {
  prefix?: string;
  maxSections?: number;
  onSummary: (data: SseThoughtSummaryData) => void;
}

function sanitizeTitle(raw: string): string | null {
  const stripped = raw
    .replace(/<[^>]+>/g, " ")
    .replace(/[*_`~]/g, "")
    .replace(/^#+\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (stripped.length < 3) return null;
  if (stripped.startsWith("{") || stripped.startsWith("[")) return null;
  if (SQL_SNIPPET_RE.test(stripped)) return null;
  const redacted = redactPII(stripped).redacted.trim();
  if (redacted.length < 3) return null;
  if (redacted.length <= TITLE_MAX_CHARS) return redacted;
  const cut = redacted.slice(0, TITLE_MAX_CHARS);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace >= 40 ? cut.slice(0, lastSpace) : cut).trim();
}

function conciseClause(raw: string): string | null {
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (normalized.length < 10) return null;
  const sentenceEnd = normalized.search(/[.!?。](?:\s|$)/);
  const firstSentence =
    sentenceEnd >= 10 ? normalized.slice(0, sentenceEnd + 1) : normalized;
  const candidate =
    firstSentence.length <= FALLBACK_MAX_CHARS
      ? firstSentence
      : (() => {
          const slice = firstSentence.slice(0, FALLBACK_MAX_CHARS);
          const space = slice.lastIndexOf(" ");
          return `${(space >= 30 ? slice.slice(0, space) : slice).trim()}…`;
        })();
  return sanitizeTitle(candidate);
}

/** Extracts concise section headings/summaries from reasoning chunks without emitting full thought text. */
export class ThoughtSummaryExtractor {
  private readonly prefix: string;
  private readonly maxSections: number;
  private readonly onSummary: (data: SseThoughtSummaryData) => void;
  private readonly seenTitles = new Set<string>();
  private lineBuffer = "";
  private paragraphBuffer = "";
  private paragraphHasHeading = false;
  private activeSection: SseThoughtSummaryData | null = null;
  private nextIndex = 0;

  constructor(opts: ThoughtSummaryExtractorOptions) {
    this.prefix = opts.prefix ?? "thought";
    this.maxSections = opts.maxSections ?? 12;
    this.onSummary = opts.onSummary;
  }

  push(delta: string): void {
    if (!delta) return;
    this.lineBuffer += delta;
    let nl = this.lineBuffer.indexOf("\n");
    while (nl >= 0) {
      const line = this.lineBuffer.slice(0, nl);
      this.lineBuffer = this.lineBuffer.slice(nl + 1);
      this.processLine(line);
      nl = this.lineBuffer.indexOf("\n");
    }
    this.tryInlineFallback();
  }

  flush(): void {
    if (this.lineBuffer.length > 0) {
      const remaining = this.lineBuffer;
      this.lineBuffer = "";
      this.processLine(remaining);
    }
    this.flushParagraphFallback();
    if (this.activeSection && this.activeSection.phase !== "done") {
      this.activeSection = { ...this.activeSection, phase: "done" };
      this.onSummary(this.activeSection);
    }
  }

  private processLine(rawLine: string): void {
    const line = rawLine.trim();
    if (line.length === 0) {
      this.flushParagraphFallback();
      this.paragraphBuffer = "";
      this.paragraphHasHeading = false;
      return;
    }

    const explicit =
      line.match(BOLD_HEADING_RE)?.[1] ??
      line.match(MD_HEADING_RE)?.[1] ??
      line.match(BOLD_LEAD_RE)?.[1];
    if (explicit) {
      this.paragraphHasHeading = true;
      this.paragraphBuffer = "";
      this.emitTitle(explicit);
      return;
    }

    if (!this.paragraphHasHeading) {
      this.paragraphBuffer = this.paragraphBuffer
        ? `${this.paragraphBuffer} ${line}`
        : line;
      this.trySentenceFallback(this.paragraphBuffer);
    }
  }

  private tryInlineFallback(): void {
    if (this.paragraphHasHeading) return;
    const combined = this.paragraphBuffer
      ? `${this.paragraphBuffer} ${this.lineBuffer}`
      : this.lineBuffer;
    this.trySentenceFallback(combined);
  }

  private trySentenceFallback(text: string): void {
    const trimmed = text.trim();
    if (trimmed.length < 20) return;
    // Skip incomplete markdown headings or bold lead-ins so line parsing handles them cleanly.
    if (/^(?:[-*•]\s+|\d+\.\s+)?(?:\*\*|#)/.test(trimmed)) return;
    const match = trimmed.match(/^(.{20,}?[.!?。])(?:\s|$)/);
    if (!match) return;
    const title = conciseClause(match[1]);
    if (title) {
      this.paragraphHasHeading = true;
      this.paragraphBuffer = "";
      this.emitTitle(title);
    }
  }

  private flushParagraphFallback(): void {
    if (this.paragraphHasHeading || !this.paragraphBuffer.trim()) return;
    const title = conciseClause(this.paragraphBuffer);
    if (title) {
      this.paragraphHasHeading = true;
      this.emitTitle(title);
    }
  }

  private emitTitle(rawTitle: string): void {
    if (this.nextIndex >= this.maxSections) return;
    const title = sanitizeTitle(rawTitle);
    if (!title) return;
    const normalizedKey = title.toLowerCase();
    if (this.seenTitles.has(normalizedKey)) return;
    this.seenTitles.add(normalizedKey);

    if (this.activeSection && this.activeSection.phase !== "done") {
      this.onSummary({ ...this.activeSection, phase: "done" });
    }

    const index = this.nextIndex;
    this.nextIndex += 1;
    const section: SseThoughtSummaryData = {
      sectionId: `${this.prefix}-${index}`,
      title,
      index,
      phase: "streaming",
    };
    this.activeSection = section;
    this.onSummary(section);
  }
}
