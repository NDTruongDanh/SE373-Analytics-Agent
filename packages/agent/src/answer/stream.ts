import type { StreamEmitter } from "../state.js";

type ExtractorPhase = "seek_key" | "seek_colon" | "seek_array" | "in_array" | "in_object" | "done";

/** Extracts completed JSON object literals from a streaming `{"claims":[...]}` response. */
export class IncrementalClaimsExtractor {
  private phase: ExtractorPhase = "seek_key";
  private rootDepth = 0;
  private inString = false;
  private escaped = false;
  private currentString = "";
  private objDepth = 0;
  private currentObj = "";

  push(delta: string): string[] {
    const completed: string[] = [];
    for (let i = 0; i < delta.length; i += 1) {
      const ch = delta[i]!;
      if (this.phase === "done") break;

      if (this.phase === "in_object") {
        this.currentObj += ch;
        if (this.inString) {
          if (this.escaped) {
            this.escaped = false;
          } else if (ch === "\\") {
            this.escaped = true;
          } else if (ch === '"') {
            this.inString = false;
          }
          continue;
        }
        if (ch === '"') {
          this.inString = true;
          continue;
        }
        if (ch === "{") {
          this.objDepth += 1;
        } else if (ch === "}") {
          this.objDepth -= 1;
          if (this.objDepth === 0) {
            completed.push(this.currentObj);
            this.currentObj = "";
            this.phase = "in_array";
          }
        }
        continue;
      }

      if (this.phase === "in_array") {
        if (ch === "{") {
          this.currentObj = "{";
          this.objDepth = 1;
          this.inString = false;
          this.escaped = false;
          this.phase = "in_object";
        } else if (ch === "]") {
          this.phase = "done";
        }
        continue;
      }

      if (this.phase === "seek_colon") {
        if (/\s/.test(ch)) continue;
        this.phase = ch === ":" ? "seek_array" : "seek_key";
        continue;
      }

      if (this.phase === "seek_array") {
        if (/\s/.test(ch)) continue;
        this.phase = ch === "[" ? "in_array" : "seek_key";
        continue;
      }

      // seek_key: look for top-level `"claims"` key inside the root JSON object.
      if (this.inString) {
        if (this.escaped) {
          this.escaped = false;
          this.currentString += ch;
        } else if (ch === "\\") {
          this.escaped = true;
          this.currentString += ch;
        } else if (ch === '"') {
          this.inString = false;
          if (this.rootDepth === 1 && this.currentString === "claims") {
            this.phase = "seek_colon";
          }
          this.currentString = "";
        } else {
          this.currentString += ch;
        }
        continue;
      }

      if (ch === '"') {
        this.inString = true;
        this.currentString = "";
      } else if (ch === "{") {
        this.rootDepth += 1;
      } else if (ch === "}" && this.rootDepth > 0) {
        this.rootDepth -= 1;
      }
    }
    return completed;
  }

  reset(): void {
    this.phase = "seek_key";
    this.rootDepth = 0;
    this.inString = false;
    this.escaped = false;
    this.currentString = "";
    this.objDepth = 0;
    this.currentObj = "";
  }
}

const DEFAULT_ANSWER_CHUNK_SIZE = 48;
const MAX_ANSWER_CHUNK_SIZE = 4000;

export function emitAnswerChunks(
  stream: StreamEmitter | undefined,
  node: string,
  text: string,
  opts?: { reset?: boolean; chunkSize?: number },
): void {
  if (!stream || text.length === 0) return;
  const maxChunk = Math.max(1, Math.min(MAX_ANSWER_CHUNK_SIZE, opts?.chunkSize ?? DEFAULT_ANSWER_CHUNK_SIZE));
  let pos = 0;
  let isFirst = true;

  while (pos < text.length) {
    let end: number;
    if (text.length - pos <= maxChunk) {
      end = text.length;
    } else {
      const slice = text.slice(pos, pos + maxChunk);
      let ws = -1;
      for (let i = slice.length - 1; i > 0; i -= 1) {
        if (/\s/.test(slice[i]!)) {
          ws = i;
          break;
        }
      }
      end = ws > 0 ? pos + ws + 1 : pos + maxChunk;
    }

    const delta = text.slice(pos, end);
    stream({
      type: "answer_delta",
      node,
      data: {
        delta,
        ...(isFirst && opts?.reset ? { reset: true } : {}),
      },
    });
    isFirst = false;
    pos = end;
  }
}
