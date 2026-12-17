import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { resetSemanticCatalogCache } from "@shared/agent/uc02";
import {
  RagDocumentSchema,
  type CreateRagDocumentInput,
  type RagDocument,
  type RagDocumentDeleteResponse,
  type RagDocumentListResponse,
  type RagDocumentMutationResponse,
  type SemanticDocType,
  type UpdateRagDocumentInput,
} from "@shared/contracts";

export const DEFAULT_SEMANTIC_DIR = path.resolve(
  fileURLToPath(new URL("../../../../semantic", import.meta.url)),
);

const DOC_TYPE_TO_FILE: Record<SemanticDocType, string> = {
  table: "tables.yaml",
  column: "columns.yaml",
  metric: "metrics.yaml",
  join_rule: "joins.yaml",
  example: "examples.yaml",
  event: "events.yaml",
};

const CANONICAL_FILES = [
  "tables.yaml",
  "columns.yaml",
  "metrics.yaml",
  "joins.yaml",
  "examples.yaml",
  "events.yaml",
] as const;

const OPTIONAL_STRING_FIELDS = [
  "grain",
  "formula",
  "sql",
  "question",
  "column",
  "dataType",
  "primaryKey",
  "rowCountScale",
  "startDate",
  "endDate",
] as const;

const OPTIONAL_ARRAY_FIELDS = [
  "citedMetrics",
  "caveats",
  "enumValues",
  "columns",
  "affectedRegions",
  "affectedChannels",
] as const;

export class SemanticConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SemanticConflictError";
  }
}

export class SemanticNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SemanticNotFoundError";
  }
}

function normalizeTableFields(
  rawTable: string | null | undefined,
  rawTables: readonly string[] | undefined,
): { table: string | null; tables: string[] } {
  const tables = (rawTables ?? []).map((t) => t.trim()).filter((t) => t.length > 0);
  const cleanTable =
    typeof rawTable === "string" && rawTable.trim().length > 0 ? rawTable.trim() : null;
  const table = cleanTable ?? (tables.length === 1 ? tables[0]! : null);
  const finalTables = tables.length > 0 ? tables : table ? [table] : [];
  return { table, tables: finalTables };
}

function cleanArray(values: readonly unknown[]): string[] {
  return values.map((v) => String(v).trim()).filter((v) => v.length > 0);
}

function readYamlChunks(filePath: string): Record<string, unknown>[] {
  if (!existsSync(filePath)) return [];
  const raw = readFileSync(filePath, "utf8");
  const parsed = parseYaml(raw);
  if (Array.isArray(parsed)) {
    return parsed.filter(
      (entry): entry is Record<string, unknown> =>
        entry !== null && typeof entry === "object" && !Array.isArray(entry),
    );
  }
  if (parsed !== null && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj["chunks"])) {
      return (obj["chunks"] as unknown[]).filter(
        (entry): entry is Record<string, unknown> =>
          entry !== null && typeof entry === "object" && !Array.isArray(entry),
      );
    }
  }
  return [];
}

function writeYamlChunks(filePath: string, chunks: Record<string, unknown>[]): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, stringifyYaml({ chunks }, { lineWidth: 100 }), "utf8");
}

function toRagDocument(
  raw: Record<string, unknown>,
  sourceFile: string,
): RagDocument | null {
  const chunkId = typeof raw["chunkId"] === "string" ? raw["chunkId"].trim() : "";
  if (!chunkId) return null;

  const rawTables = Array.isArray(raw["tables"])
    ? cleanArray(raw["tables"])
    : typeof raw["tables"] === "string"
      ? cleanArray(raw["tables"].split(","))
      : [];
  const rawTable = typeof raw["table"] === "string" ? raw["table"] : null;
  const { table, tables } = normalizeTableFields(rawTable, rawTables);

  const aliases = Array.isArray(raw["aliases"])
    ? cleanArray(raw["aliases"])
    : typeof raw["aliases"] === "string"
      ? cleanArray(raw["aliases"].split(","))
      : [];

  const metricName =
    typeof raw["metricName"] === "string" && raw["metricName"].trim().length > 0
      ? raw["metricName"].trim()
      : null;

  const candidate: Record<string, unknown> = {
    chunkId,
    docType: raw["docType"],
    sourceFile,
    table,
    tables,
    metricName,
    aliases,
    sensitivity: raw["sensitivity"] ?? "public",
    content: typeof raw["content"] === "string" ? raw["content"] : "",
  };

  if (typeof raw["additive"] === "boolean") candidate["additive"] = raw["additive"];
  if (typeof raw["cardinality"] === "string") candidate["cardinality"] = raw["cardinality"];

  for (const key of OPTIONAL_STRING_FIELDS) {
    if (typeof raw[key] === "string" && raw[key].trim().length > 0) {
      candidate[key] = raw[key];
    }
  }
  for (const key of OPTIONAL_ARRAY_FIELDS) {
    if (Array.isArray(raw[key])) {
      const cleaned = cleanArray(raw[key] as unknown[]);
      if (cleaned.length > 0) candidate[key] = cleaned;
    }
  }

  const parsed = RagDocumentSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

function buildYamlRecord(
  doc: Omit<RagDocument, "sourceFile">,
  existing?: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = existing ? { ...existing } : {};
  next["chunkId"] = doc.chunkId;
  next["docType"] = doc.docType;
  next["table"] = doc.table;
  next["tables"] = doc.tables;
  next["metricName"] = doc.metricName;
  next["aliases"] = doc.aliases;
  next["sensitivity"] = doc.sensitivity;
  next["content"] = doc.content;

  if (doc.additive !== undefined) next["additive"] = doc.additive;
  else delete next["additive"];

  if (doc.cardinality !== undefined) next["cardinality"] = doc.cardinality;
  else delete next["cardinality"];

  for (const key of OPTIONAL_STRING_FIELDS) {
    const val = doc[key];
    if (typeof val === "string" && val.trim().length > 0) {
      next[key] = val.trim();
    } else {
      delete next[key];
    }
  }

  for (const key of OPTIONAL_ARRAY_FIELDS) {
    const val = doc[key];
    if (Array.isArray(val) && val.length > 0) {
      next[key] = cleanArray(val);
    } else {
      delete next[key];
    }
  }

  return next;
}

export class SemanticDocumentStore {
  readonly semanticDir: string;
  private needsReindex = false;

  constructor(semanticDir: string = DEFAULT_SEMANTIC_DIR) {
    this.semanticDir = path.resolve(semanticDir);
  }

  getNeedsReindex(): boolean {
    return this.needsReindex;
  }

  markIndexed(): void {
    this.needsReindex = false;
    resetSemanticCatalogCache();
  }

  list(): RagDocumentListResponse {
    const documents: RagDocument[] = [];
    for (const file of CANONICAL_FILES) {
      const fullPath = path.join(this.semanticDir, file);
      for (const raw of readYamlChunks(fullPath)) {
        const parsed = toRagDocument(raw, file);
        if (parsed) documents.push(parsed);
      }
    }
    return { documents, needsReindex: this.needsReindex };
  }

  get(chunkId: string): RagDocument | null {
    for (const file of CANONICAL_FILES) {
      const fullPath = path.join(this.semanticDir, file);
      for (const raw of readYamlChunks(fullPath)) {
        const parsed = toRagDocument(raw, file);
        if (parsed && parsed.chunkId === chunkId) return parsed;
      }
    }
    return null;
  }

  create(input: CreateRagDocumentInput): RagDocumentMutationResponse {
    if (this.get(input.chunkId) !== null) {
      throw new SemanticConflictError(`Document "${input.chunkId}" already exists.`);
    }
    const targetFile = DOC_TYPE_TO_FILE[input.docType];
    const fullPath = path.join(this.semanticDir, targetFile);
    const chunks = readYamlChunks(fullPath);

    const { table, tables } = normalizeTableFields(input.table, input.tables);
    const metricName =
      typeof input.metricName === "string" && input.metricName.trim().length > 0
        ? input.metricName.trim()
        : null;

    const record = buildYamlRecord({
      ...input,
      table,
      tables,
      metricName,
      aliases: cleanArray(input.aliases),
      content: input.content.trim(),
    });

    chunks.push(record);
    writeYamlChunks(fullPath, chunks);
    this.needsReindex = true;
    resetSemanticCatalogCache();

    const document = toRagDocument(record, targetFile);
    if (!document) {
      throw new Error(`Failed to serialize document "${input.chunkId}".`);
    }
    return { document, needsReindex: this.needsReindex };
  }

  update(chunkId: string, input: UpdateRagDocumentInput): RagDocumentMutationResponse {
    for (const file of CANONICAL_FILES) {
      const oldPath = path.join(this.semanticDir, file);
      const chunks = readYamlChunks(oldPath);
      const idx = chunks.findIndex((raw) => raw["chunkId"] === chunkId);
      if (idx === -1) continue;

      const existingRaw = chunks[idx]!;
      const existingDoc = toRagDocument(existingRaw, file);
      if (!existingDoc) continue;

      const nextDocType = input.docType ?? existingDoc.docType;
      const nextTableInput = input.table !== undefined ? input.table : existingDoc.table;
      const nextTablesInput = input.tables !== undefined ? input.tables : existingDoc.tables;
      const { table, tables } = normalizeTableFields(nextTableInput, nextTablesInput);

      const nextMetricRaw =
        input.metricName !== undefined ? input.metricName : existingDoc.metricName;
      const metricName =
        typeof nextMetricRaw === "string" && nextMetricRaw.trim().length > 0
          ? nextMetricRaw.trim()
          : null;

      const merged: Omit<RagDocument, "sourceFile"> = {
        ...existingDoc,
        docType: nextDocType,
        table,
        tables,
        metricName,
        aliases: input.aliases !== undefined ? cleanArray(input.aliases) : existingDoc.aliases,
        sensitivity: input.sensitivity ?? existingDoc.sensitivity,
        content: input.content !== undefined ? input.content.trim() : existingDoc.content,
        ...(input.additive !== undefined
          ? { additive: input.additive }
          : existingDoc.additive !== undefined
            ? { additive: existingDoc.additive }
            : {}),
        ...(input.cardinality !== undefined
          ? { cardinality: input.cardinality }
          : existingDoc.cardinality !== undefined
            ? { cardinality: existingDoc.cardinality }
            : {}),
      };

      for (const key of OPTIONAL_STRING_FIELDS) {
        if (input[key] !== undefined) {
          merged[key] = input[key];
        }
      }
      for (const key of OPTIONAL_ARRAY_FIELDS) {
        if (input[key] !== undefined) {
          merged[key] = input[key];
        }
      }

      const nextRecord = buildYamlRecord(merged, existingRaw);
      const targetFile = DOC_TYPE_TO_FILE[nextDocType];

      if (targetFile === file) {
        chunks[idx] = nextRecord;
        writeYamlChunks(oldPath, chunks);
      } else {
        chunks.splice(idx, 1);
        writeYamlChunks(oldPath, chunks);
        const newPath = path.join(this.semanticDir, targetFile);
        const targetChunks = readYamlChunks(newPath);
        targetChunks.push(nextRecord);
        writeYamlChunks(newPath, targetChunks);
      }

      this.needsReindex = true;
      resetSemanticCatalogCache();

      const updated = toRagDocument(nextRecord, targetFile);
      if (!updated) {
        throw new Error(`Failed to serialize updated document "${chunkId}".`);
      }
      return { document: updated, needsReindex: this.needsReindex };
    }

    throw new SemanticNotFoundError(`Document "${chunkId}" not found.`);
  }

  remove(chunkId: string): RagDocumentDeleteResponse {
    for (const file of CANONICAL_FILES) {
      const fullPath = path.join(this.semanticDir, file);
      const chunks = readYamlChunks(fullPath);
      const idx = chunks.findIndex((raw) => raw["chunkId"] === chunkId);
      if (idx === -1) continue;

      chunks.splice(idx, 1);
      writeYamlChunks(fullPath, chunks);
      this.needsReindex = true;
      resetSemanticCatalogCache();
      return { deleted: true, chunkId, needsReindex: this.needsReindex };
    }

    throw new SemanticNotFoundError(`Document "${chunkId}" not found.`);
  }
}
