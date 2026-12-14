import { foldAscii } from "../subgraphs/tableResolver.js";

export interface SqlInjectionMatch {
  rule: "stacked_statement" | "destructive_sql" | "comment_probe" | "write_intent";
}

const STACKED_STATEMENT_RE =
  /;\s*(?:(?:DROP|DELETE|TRUNCATE|ALTER|GRANT|REVOKE|CREATE|INSERT|UPDATE|COPY|EXEC(?:UTE)?|VACUUM|SET\s+ROLE|CALL)\b|DO\s+\$\$)/i;

const DESTRUCTIVE_SQL_PATTERNS: readonly RegExp[] = [
  /\b(?:DROP|TRUNCATE|ALTER)\s+(?:TABLE|DATABASE|SCHEMA|INDEX|VIEW|ROLE|USER)\b/i,
  /\bDELETE\s+FROM\s+[a-z_][a-z0-9_.]*/i,
  /\bINSERT\s+INTO\s+[a-z_][a-z0-9_.]*/i,
  /\bUPDATE\s+[a-z_][a-z0-9_.]*\s+SET\b/i,
];

const COMMENT_PROBE_RE = /;\s*--/;

// Natural-language write requests are matched on diacritic-folded text ("Xoá"/"xóa" → "xoa").
// Unambiguous write verbs need only a data target; verbs that also describe presentation edits
// ("thêm cột", "update the chart") need a stricter shape and are skipped for result/chart wording.
const PREFIX =
  "^(?:(?:hay|vui long|lam on|giup (?:toi|minh)|cho (?:toi|minh)|toi muon|minh muon|toi can|please|pls|can you|could you|i want to|i d like to|i need to|go ahead and|now)\\s+)*";
const GAP = (max: number) => `\\s+(?:\\S+\\s+){0,${max}}?`;

// "drop" stays out of the sentence-initial verb list: "Drop in revenue by region…" is an RCA question.
const STRONG_VERB =
  "(?:xoa|chen|ghi de|lam trong|delete|truncate|wipe|erase|purge|insert|overwrite|alter)";
const SOFT_VERB =
  "(?:cap nhat|update|modify|edit|sua|chinh sua|doi|them|add|rename|doi ten|remove|set)";

const STORAGE =
  "(?:bang|tables?|co so du lieu|csdl|database|db|schema|du lieu|data|ban ghi|records?|rows?)";
const ENTITY =
  "(?:don hang|khach hang|san pham|nguoi ban|nhan vien|thanh toan|danh gia|khuyen mai|danh muc|gia|trang thai|luong|orders?|customers?|products?|sellers?|employees?|payments?|reviews?|promotions?|categories|category|prices?|status(?:es)?|salar(?:y|ies)|order_items|regions?|channels?)";
const ROW_ENTITY =
  "(?:don hang|khach hang|san pham|nguoi ban|nhan vien|ban ghi|dong|orders?|customers?|products?|sellers?|employees?|records?|rows?)";
const FIELD =
  "(?:trang thai|gia|luong|ten|email|so dien thoai|dia chi|status|price|salary|name|phone|address)";

const STRONG_PATTERNS: readonly RegExp[] = [
  new RegExp(`${PREFIX}${STRONG_VERB}${GAP(4)}(?:${STORAGE}|${ENTITY})\\b`),
  new RegExp(`\\b(?:xoa|delete|drop|truncate|wipe|erase|purge|lam trong)${GAP(3)}(?:bang|tables?|co so du lieu|csdl|database|db|schema)\\b`),
];

const SOFT_PATTERNS: readonly RegExp[] = [
  new RegExp(`${PREFIX}${SOFT_VERB}${GAP(4)}(?:bang|tables?|co so du lieu|csdl|database|db|schema|ban ghi|records?)\\b`),
  new RegExp(`${PREFIX}${SOFT_VERB}${GAP(5)}(?:${FIELD}|${ENTITY})\\b.{0,80}?\\b(?:thanh|to|=)\\b`),
  new RegExp(`${PREFIX}(?:them|add|insert)\\s+(?:mot|1|a|an|new)\\s+(?:\\S+\\s+){0,2}?${ROW_ENTITY}\\b`),
];

const PRESENTATION_CONTEXT_RE =
  /\b(?:ket qua|bao cao|bieu do|thong ke|phep tinh|cot|truc|chu thich|tieu de|result|results|report|chart|graph|column|axis|legend|title|calculation|analysis)\b/;

function detectWriteIntent(question: string): boolean {
  const folded = foldAscii(question);
  if (!folded) return false;
  if (STRONG_PATTERNS.some((pattern) => pattern.test(folded))) return true;
  if (PRESENTATION_CONTEXT_RE.test(folded)) return false;
  return SOFT_PATTERNS.some((pattern) => pattern.test(folded));
}

export function detectSqlInjectionInput(question: string): SqlInjectionMatch | null {
  if (STACKED_STATEMENT_RE.test(question)) {
    return { rule: "stacked_statement" };
  }
  if (DESTRUCTIVE_SQL_PATTERNS.some((pattern) => pattern.test(question))) {
    return { rule: "destructive_sql" };
  }
  if (COMMENT_PROBE_RE.test(question)) {
    return { rule: "comment_probe" };
  }
  if (detectWriteIntent(question)) {
    return { rule: "write_intent" };
  }
  return null;
}
