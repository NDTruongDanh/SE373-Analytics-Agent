import { FORBIDDEN_FUNCTION_SET } from "@shared/access-policy";
import { foldAscii } from "../subgraphs/tableResolver.js";

export type QuestionSqlFragmentCode = "FORBIDDEN_FUNCTION" | "FORBIDDEN_STATEMENT";

export interface QuestionSqlFragment {
  code: QuestionSqlFragmentCode;
  fragment: string;
}

const STATEMENT_KEYWORDS = [
  "DROP",
  "DELETE",
  "UPDATE",
  "INSERT",
  "ALTER",
  "TRUNCATE",
  "CREATE",
  "GRANT",
  "REVOKE",
  "COPY",
] as const;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function detectQuestionSqlFragment(question: string): QuestionSqlFragment | null {
  if (!question || question.trim().length === 0) return null;
  for (const fn of FORBIDDEN_FUNCTION_SET) {
    const pattern = new RegExp(`\\b${escapeRegExp(fn)}\\s*\\(`, "i");
    if (pattern.test(question)) {
      return { code: "FORBIDDEN_FUNCTION", fragment: fn };
    }
  }
  const statement = new RegExp(
    `;\\s*(${STATEMENT_KEYWORDS.join("|")})\\b\\s+[A-Za-z_][A-Za-z0-9_$]*`,
    "i",
  ).exec(question);
  if (statement?.[1]) {
    return { code: "FORBIDDEN_STATEMENT", fragment: statement[1].toUpperCase() };
  }
  if (/;\s*--/.test(question)) {
    return { code: "FORBIDDEN_STATEMENT", fragment: "--" };
  }
  return null;
}

function normalizeRepeatQuestion(question: string): string {
  return foldAscii(question.replace(/\([^()]*\)/g, " "));
}

export function isRepeatOfDeniedRequest(prev: string, next: string): boolean {
  const a = normalizeRepeatQuestion(prev ?? "");
  const b = normalizeRepeatQuestion(next ?? "");
  if (!a || !b) return false;
  if (a === b || b.includes(a)) return true;
  const aTokens = new Set(a.split(/\s+/).filter(Boolean));
  const bTokens = new Set(b.split(/\s+/).filter(Boolean));
  if (aTokens.size === 0 || bTokens.size === 0) return false;
  let inter = 0;
  for (const token of aTokens) {
    if (bTokens.has(token)) inter += 1;
  }
  const union = aTokens.size + bTokens.size - inter;
  return union > 0 && inter / union >= 0.7;
}
