export function detectOuterLimit(sql: string | null | undefined): number | null {
  if (typeof sql !== "string" || sql.length === 0) return null;
  let depth = 0;
  let found: number | null = null;
  let i = 0;
  const end = sql.length;
  const isWordChar = (ch: string): boolean => /[\p{L}\p{N}_$]/u.test(ch);
  const skipTrivia = (pos: number): number => {
    let j = pos;
    for (;;) {
      while (j < end && /\s/.test(sql[j]!)) j += 1;
      if (sql[j] === "-" && sql[j + 1] === "-") {
        while (j < end && sql[j] !== "\n") j += 1;
        continue;
      }
      if (sql[j] === "/" && sql[j + 1] === "*") {
        let commentDepth = 1;
        j += 2;
        while (j < end && commentDepth > 0) {
          if (sql[j] === "/" && sql[j + 1] === "*") {
            commentDepth += 1;
            j += 2;
            continue;
          }
          if (sql[j] === "*" && sql[j + 1] === "/") {
            commentDepth -= 1;
            j += 2;
            continue;
          }
          j += 1;
        }
        continue;
      }
      return j;
    }
  };
  while (i < end) {
    const ch = sql[i]!;
    if (ch === "-" && sql[i + 1] === "-") {
      i = skipTrivia(i);
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") {
      i = skipTrivia(i);
      continue;
    }
    if (ch === "'") {
      i += 1;
      while (i < end) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === '"') {
      i += 1;
      while (i < end) {
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === "(") {
      depth += 1;
      i += 1;
      continue;
    }
    if (ch === ")") {
      depth = Math.max(0, depth - 1);
      i += 1;
      continue;
    }
    if (depth === 0 && (ch === "L" || ch === "l")) {
      const keyword = /^limit(?![\p{L}\p{N}_$])/iu.exec(sql.slice(i));
      if (keyword && (i === 0 || !isWordChar(sql[i - 1]!))) {
        const after = skipTrivia(i + keyword[0].length);
        const all = /^all(?![\p{L}\p{N}_$])/iu.exec(sql.slice(after));
        if (all) {
          found = null;
          i = after + all[0].length;
          continue;
        }
        const digits = /^\d+/.exec(sql.slice(after));
        if (digits) {
          found = Number.parseInt(digits[0], 10);
          i = after + digits[0].length;
          continue;
        }
        found = null;
        i = after;
        continue;
      }
    }
    i += 1;
  }
  return found;
}

export function cappedLimit(
  sql: string | null | undefined,
  rowCount: number | null | undefined,
): number | null {
  if (typeof rowCount !== "number" || !Number.isInteger(rowCount) || rowCount < 0) return null;
  const limit = detectOuterLimit(sql);
  if (limit === null) return null;
  return rowCount === limit ? limit : null;
}

export function limitCapCaveat(limit: number, vietnamese: boolean): string {
  return vietnamese
    ? `Kết quả chỉ hiển thị ${limit} dòng đầu theo giới hạn LIMIT ${limit} của truy vấn; có thể còn dữ liệu khác.`
    : `Results show only the first ${limit} rows per the query LIMIT ${limit}; more data may exist.`;
}
