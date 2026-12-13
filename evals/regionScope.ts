import { parse } from "@shared/access-policy";

type Node = Record<string, unknown>;

function object(value: unknown): Node | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Node : undefined;
}

function stringNode(value: unknown): string | undefined {
  const text = object(object(value)?.["String"])?.["sval"];
  return typeof text === "string" ? text : undefined;
}

function rangeAliases(value: unknown, aliases: Map<string, string>): void {
  if (Array.isArray(value)) {
    for (const item of value) rangeAliases(item, aliases);
    return;
  }
  const node = object(value);
  if (!node) return;
  const range = object(node["RangeVar"]);
  if (range && typeof range["relname"] === "string" &&
      (range["schemaname"] === undefined || range["schemaname"] === "public")) {
    const table = range["relname"].toLowerCase();
    const alias = object(range["alias"])?.["aliasname"];
    aliases.set(typeof alias === "string" ? alias.toLowerCase() : table, table);
  }
  const join = object(node["JoinExpr"]);
  if (join) {
    rangeAliases(join["larg"], aliases);
    rangeAliases(join["rarg"], aliases);
  }
}

function directColumn(value: unknown): { name: string; qualifier?: string } | undefined {
  const fields = object(object(value)?.["ColumnRef"])?.["fields"];
  if (!Array.isArray(fields) || fields.length < 1 || fields.length > 3) return undefined;
  const names = fields.map(stringNode);
  if (names.some((name) => name === undefined)) return undefined;
  return { name: names.at(-1)!.toLowerCase(), ...(names.length > 1 ? { qualifier: names.at(-2)!.toLowerCase() } : {}) };
}

function directString(value: unknown): string | undefined {
  const literal = object(object(object(value)?.["A_Const"])?.["sval"])?.["sval"];
  return typeof literal === "string" ? literal : undefined;
}

function conjunctContainsRegion(value: unknown, expected: string, aliases: Map<string, string>, sourceTable: string): boolean {
  const node = object(value);
  const boolean = object(node?.["BoolExpr"]);
  if (boolean) {
    return boolean["boolop"] === "AND_EXPR" && Array.isArray(boolean["args"]) &&
      boolean["args"].some((arg) => conjunctContainsRegion(arg, expected, aliases, sourceTable));
  }
  const expr = object(node?.["A_Expr"]);
  const operator = expr?.["name"];
  if (!expr || expr["kind"] !== "AEXPR_OP" || !Array.isArray(operator) ||
      operator.length !== 1 || stringNode(operator[0]) !== "=") return false;
  const left = directColumn(expr["lexpr"]);
  const right = directColumn(expr["rexpr"]);
  const column = left && directString(expr["rexpr"]) === expected ? left
    : right && directString(expr["lexpr"]) === expected ? right : undefined;
  if (!column || column.name !== "region_group") return false;
  if (!column.qualifier) return aliases.size === 1 && [...aliases.values()][0] === sourceTable;
  const table = aliases.get(column.qualifier);
  return table === sourceTable || table === "regions";
}

export async function hasRequiredRegionScope(sql: string | null | undefined, sourceTable: string, region: string): Promise<boolean> {
  if (!sql) return false;
  try {
    const ast = await parse(sql);
    if (ast.stmts.length !== 1) return false;
    const root = object(object(ast.stmts[0]?.stmt)?.["SelectStmt"]);
    if (!root || (root["op"] !== undefined && root["op"] !== "SETOP_NONE" && root["op"] !== 0)) return false;
    const aliases = new Map<string, string>();
    rangeAliases(root["fromClause"], aliases);
    return [...aliases.values()].includes(sourceTable) && conjunctContainsRegion(root["whereClause"], region, aliases, sourceTable);
  } catch {
    return false;
  }
}
