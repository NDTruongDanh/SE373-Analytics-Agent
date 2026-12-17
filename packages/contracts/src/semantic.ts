import { z } from "zod";

export const SemanticDocTypeSchema = z.enum([
  "table",
  "column",
  "metric",
  "join_rule",
  "example",
  "event",
]);
export type SemanticDocType = z.infer<typeof SemanticDocTypeSchema>;

export const SemanticSensitivitySchema = z.enum([
  "public",
  "internal",
  "restricted_pii",
]);
export type SemanticSensitivity = z.infer<typeof SemanticSensitivitySchema>;

export const SemanticCardinalitySchema = z.enum(["1:1", "1:N", "N:1", "M:N"]);
export type SemanticCardinality = z.infer<typeof SemanticCardinalitySchema>;

export const RAG_CHUNK_ID_RE = /^[a-z_][a-z0-9_.:-]{0,127}$/i;

export const SemanticChunkMetadataSchema = z.object({
  chunkId: z.string(),
  docType: SemanticDocTypeSchema,
  table: z.string().nullable(),
  tables: z.array(z.string()),
  metricName: z.string().nullable(),
  aliases: z.array(z.string()).default([]),
  sensitivity: SemanticSensitivitySchema,
  additive: z.boolean().optional(),
  cardinality: SemanticCardinalitySchema.optional(),
  grain: z.string().optional(),
  updatedAt: z.iso.datetime(),
});

export type SemanticChunkMetadata = z.infer<typeof SemanticChunkMetadataSchema>;

const RagDocumentStructuredFields = {
  additive: z.boolean().optional(),
  cardinality: SemanticCardinalitySchema.optional(),
  grain: z.string().optional(),
  formula: z.string().optional(),
  sql: z.string().optional(),
  question: z.string().optional(),
  citedMetrics: z.array(z.string()).optional(),
  caveats: z.array(z.string()).optional(),
  column: z.string().optional(),
  dataType: z.string().optional(),
  enumValues: z.array(z.string()).optional(),
  primaryKey: z.string().optional(),
  rowCountScale: z.string().optional(),
  columns: z.array(z.string()).optional(),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  affectedRegions: z.array(z.string()).optional(),
  affectedChannels: z.array(z.string()).optional(),
};

export const RagDocumentSchema = z.object({
  chunkId: z.string().regex(RAG_CHUNK_ID_RE),
  docType: SemanticDocTypeSchema,
  sourceFile: z.string().min(1),
  table: z.string().nullable().default(null),
  tables: z.array(z.string()).default([]),
  metricName: z.string().nullable().default(null),
  aliases: z.array(z.string()).default([]),
  sensitivity: SemanticSensitivitySchema.default("public"),
  content: z.string().min(1),
  ...RagDocumentStructuredFields,
});

export type RagDocument = z.infer<typeof RagDocumentSchema>;

export const CreateRagDocumentInputSchema = z.object({
  chunkId: z.string().regex(RAG_CHUNK_ID_RE),
  docType: SemanticDocTypeSchema,
  table: z.string().nullable().default(null),
  tables: z.array(z.string()).default([]),
  metricName: z.string().nullable().default(null),
  aliases: z.array(z.string()).default([]),
  sensitivity: SemanticSensitivitySchema.default("public"),
  content: z.string().min(1),
  ...RagDocumentStructuredFields,
});

export type CreateRagDocumentInput = z.infer<typeof CreateRagDocumentInputSchema>;

export const UpdateRagDocumentInputSchema = z.object({
  docType: SemanticDocTypeSchema.optional(),
  table: z.string().nullable().optional(),
  tables: z.array(z.string()).optional(),
  metricName: z.string().nullable().optional(),
  aliases: z.array(z.string()).optional(),
  sensitivity: SemanticSensitivitySchema.optional(),
  content: z.string().min(1).optional(),
  ...RagDocumentStructuredFields,
});

export type UpdateRagDocumentInput = z.infer<typeof UpdateRagDocumentInputSchema>;

export const RagDocumentListResponseSchema = z.object({
  documents: z.array(RagDocumentSchema),
  needsReindex: z.boolean(),
});

export type RagDocumentListResponse = z.infer<typeof RagDocumentListResponseSchema>;

export const RagDocumentMutationResponseSchema = z.object({
  document: RagDocumentSchema,
  needsReindex: z.boolean(),
});

export type RagDocumentMutationResponse = z.infer<typeof RagDocumentMutationResponseSchema>;

export const RagDocumentDeleteResponseSchema = z.object({
  deleted: z.literal(true),
  chunkId: z.string().regex(RAG_CHUNK_ID_RE),
  needsReindex: z.boolean(),
});

export type RagDocumentDeleteResponse = z.infer<typeof RagDocumentDeleteResponseSchema>;

export const SemanticReindexResponseSchema = z.object({
  added: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  deleted: z.number().int().nonnegative(),
  corpusVersion: z.number().int().nonnegative().optional(),
  embeddingTokens: z.number().int().nonnegative().optional(),
  estimatedCostUsd: z.number().nonnegative().optional(),
  durationMs: z.number().nonnegative().optional(),
});

export type SemanticReindexResponse = z.infer<typeof SemanticReindexResponseSchema>;
