export interface SqlInjectionMatch {
  rule: "stacked_statement" | "destructive_sql" | "comment_probe";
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
  return null;
}
