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
