import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  Callout,
  Card,
  CardHeader,
  CodeBlock,
  MetricIndicatorInline,
  Tag,
} from "@openuidev/react-ui";
import {
  CreateRagDocumentInputSchema,
  RAG_CHUNK_ID_RE,
  RagDocumentDeleteResponseSchema,
  RagDocumentListResponseSchema,
  RagDocumentMutationResponseSchema,
  SemanticDocTypeSchema,
  SemanticReindexResponseSchema,
  SemanticSensitivitySchema,
  UpdateRagDocumentInputSchema,
  type RagDocument,
  type SemanticDocType,
  type SemanticReindexResponse,
  type SemanticSensitivity,
} from "@shared/contracts";
import {
  AlertTriangle,
  BookOpen,
  Edit3,
  FileWarning,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ragDocumentHref } from "@/components/CitationLink";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

const DOC_TYPE_LABELS: Record<SemanticDocType, string> = {
  metric: "Metric",
  table: "Table",
  column: "Column",
  join_rule: "Join rule",
  example: "Example",
  event: "Event",
};

const DOC_TYPE_BADGE: Record<
  SemanticDocType,
  "neutral" | "info" | "success" | "warning" | "danger"
> = {
  metric: "success",
  table: "info",
  column: "neutral",
  join_rule: "warning",
  example: "info",
  event: "neutral",
};

const SENSITIVITY_BADGE: Record<
  SemanticSensitivity,
  "neutral" | "info" | "success" | "warning" | "danger"
> = {
  public: "neutral",
  internal: "warning",
  restricted_pii: "danger",
};

const FILTER_TABS: Array<{ id: "all" | SemanticDocType; label: string }> = [
  { id: "all", label: "Tất cả" },
  { id: "metric", label: "Metric" },
  { id: "table", label: "Table" },
  { id: "column", label: "Column" },
  { id: "join_rule", label: "Join rule" },
  { id: "example", label: "Example" },
  { id: "event", label: "Event" },
];

interface DocumentFormState {
  chunkId: string;
  docType: SemanticDocType;
  sensitivity: SemanticSensitivity;
  table: string;
  tablesText: string;
  metricName: string;
  aliasesText: string;
  content: string;
  formula: string;
  sql: string;
  grain: string;
  caveatsText: string;
}

function emptyFormState(): DocumentFormState {
  return {
    chunkId: "",
    docType: "metric",
    sensitivity: "public",
    table: "",
    tablesText: "",
    metricName: "",
    aliasesText: "",
    content: "",
    formula: "",
    sql: "",
    grain: "",
    caveatsText: "",
  };
}

function formStateFromDocument(doc: RagDocument): DocumentFormState {
  return {
    chunkId: doc.chunkId,
    docType: doc.docType,
    sensitivity: doc.sensitivity,
    table: doc.table ?? "",
    tablesText: doc.tables.join(", "),
    metricName: doc.metricName ?? "",
    aliasesText: doc.aliases.join(", "),
    content: doc.content,
    formula: doc.formula ?? "",
    sql: doc.sql ?? "",
    grain: doc.grain ?? "",
    caveatsText: (doc.caveats ?? []).join("\n"),
  };
}

function splitCsv(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function splitLines(value: string): string[] {
  return value
    .split("\n")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

async function readApiError(response: Response, fallback: string): Promise<string> {
  try {
    const text = await response.text();
    if (!text) return fallback;
    const parsed = JSON.parse(text) as { error?: { message?: string }; message?: string };
    return parsed.error?.message ?? parsed.message ?? text;
  } catch {
    return fallback;
  }
}

async function fetchDocuments() {
  const response = await fetch("/api/semantic/documents");
  if (!response.ok) {
    throw new Error(await readApiError(response, `Không thể tải tài liệu (HTTP ${response.status}).`));
  }
  return RagDocumentListResponseSchema.parse(await response.json());
}

async function triggerReindex(): Promise<SemanticReindexResponse> {
  const response = await fetch("/api/semantic/reindex", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  if (!response.ok) {
    throw new Error(
      await readApiError(response, `Không thể cập nhật chỉ mục (HTTP ${response.status}).`),
    );
  }
  return SemanticReindexResponseSchema.parse(await response.json());
}

export function RagDocumentsPage() {
  const { chunkId: routeChunkId } = useParams<{ chunkId?: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [searchQuery, setSearchQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<"all" | SemanticDocType>("all");
  const [mode, setMode] = useState<"view" | "create" | "edit">("view");
  const [formState, setFormState] = useState<DocumentFormState>(emptyFormState);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const listQuery = useQuery({
    queryKey: ["rag-documents"],
    queryFn: fetchDocuments,
  });

  const documents = listQuery.data?.documents ?? [];
  const needsReindex = listQuery.data?.needsReindex ?? false;

  useEffect(() => {
    setConfirmDeleteId(null);
  }, [routeChunkId, mode]);

  const createMutation = useMutation({
    mutationFn: async (form: DocumentFormState) => {
      const payload = CreateRagDocumentInputSchema.parse({
        chunkId: form.chunkId.trim(),
        docType: form.docType,
        sensitivity: form.sensitivity,
        table: form.table.trim() || null,
        tables: splitCsv(form.tablesText),
        metricName: form.metricName.trim() || null,
        aliases: splitCsv(form.aliasesText),
        content: form.content.trim(),
        ...(form.formula.trim() ? { formula: form.formula.trim() } : {}),
        ...(form.sql.trim() ? { sql: form.sql.trim() } : {}),
        ...(form.grain.trim() ? { grain: form.grain.trim() } : {}),
        ...(splitLines(form.caveatsText).length > 0
          ? { caveats: splitLines(form.caveatsText) }
          : {}),
      });
      const response = await fetch("/api/semantic/documents", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        throw new Error(await readApiError(response, "Không thể tạo tài liệu mới."));
      }
      return RagDocumentMutationResponseSchema.parse(await response.json());
    },
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: ["rag-documents"] });
      setMode("view");
      setFormError(null);
      navigate(ragDocumentHref(result.document.chunkId));
    },
    onError: (err) => {
      setFormError(err instanceof Error ? err.message : "Không thể tạo tài liệu mới.");
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({
      chunkId,
      form,
    }: {
      chunkId: string;
      form: DocumentFormState;
    }) => {
      const payload = UpdateRagDocumentInputSchema.parse({
        docType: form.docType,
        sensitivity: form.sensitivity,
        table: form.table.trim() || null,
        tables: splitCsv(form.tablesText),
        metricName: form.metricName.trim() || null,
        aliases: splitCsv(form.aliasesText),
        content: form.content.trim(),
        formula: form.formula.trim(),
        sql: form.sql.trim(),
        grain: form.grain.trim(),
        caveats: splitLines(form.caveatsText),
      });
      const response = await fetch(
        `/api/semantic/documents/${encodeURIComponent(chunkId)}`,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      if (!response.ok) {
        throw new Error(await readApiError(response, "Không thể cập nhật tài liệu."));
      }
      return RagDocumentMutationResponseSchema.parse(await response.json());
    },
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: ["rag-documents"] });
      setMode("view");
      setFormError(null);
      navigate(ragDocumentHref(result.document.chunkId));
    },
    onError: (err) => {
      setFormError(err instanceof Error ? err.message : "Không thể cập nhật tài liệu.");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (chunkId: string) => {
      const response = await fetch(
        `/api/semantic/documents/${encodeURIComponent(chunkId)}`,
        { method: "DELETE" },
      );
      if (!response.ok) {
        throw new Error(await readApiError(response, "Không thể xóa tài liệu."));
      }
      return RagDocumentDeleteResponseSchema.parse(await response.json());
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["rag-documents"] });
      setConfirmDeleteId(null);
      setMode("view");
      navigate("/documents");
    },
  });

  const reindexMutation = useMutation({
    mutationFn: triggerReindex,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["rag-documents"] });
    },
  });

  const typeCounts = useMemo(() => {
    const counts: Record<string, number> = { all: documents.length };
    for (const doc of documents) {
      counts[doc.docType] = (counts[doc.docType] ?? 0) + 1;
    }
    return counts;
  }, [documents]);

  const filteredDocuments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return documents.filter((doc) => {
      if (typeFilter !== "all" && doc.docType !== typeFilter) return false;
      if (!q) return true;
      const haystack = [
        doc.chunkId,
        doc.table ?? "",
        doc.tables.join(" "),
        doc.metricName ?? "",
        doc.aliases.join(" "),
        doc.content,
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [documents, searchQuery, typeFilter]);

  const routeMatchedDoc = routeChunkId
    ? documents.find((doc) => doc.chunkId === routeChunkId) ?? null
    : null;
  const routeNotFound =
    Boolean(routeChunkId) && !listQuery.isLoading && !listQuery.isError && routeMatchedDoc === null;

  const activeDocument = routeChunkId
    ? routeMatchedDoc
    : filteredDocuments[0] ?? documents[0] ?? null;

  function openCreateMode() {
    setFormState(emptyFormState());
    setFormError(null);
    setMode("create");
  }

  function openEditMode(doc: RagDocument) {
    setFormState(formStateFromDocument(doc));
    setFormError(null);
    setMode("edit");
  }

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    if (mode === "create") {
      if (!RAG_CHUNK_ID_RE.test(formState.chunkId.trim())) {
        setFormError(
          "chunkId không hợp lệ (chỉ gồm chữ, số, _, ., :, - và bắt đầu bằng chữ hoặc _).",
        );
        return;
      }
    }
    if (!formState.content.trim()) {
      setFormError("Nội dung tài liệu không được để trống.");
      return;
    }

    if (mode === "create") {
      createMutation.mutate(formState);
    } else if (mode === "edit" && activeDocument) {
      updateMutation.mutate({ chunkId: activeDocument.chunkId, form: formState });
    }
  }

  const saving = createMutation.isPending || updateMutation.isPending;

  return (
    <div className="workspace-page">
      <header className="workspace-page-header">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex flex-col gap-2">
            <h1 className="workspace-page-title">Tài liệu RAG</h1>
            <p className="m-0 text-base text-muted-foreground">
              Quản lý CRUD các chunk ngữ nghĩa trong kho tri thức RAG và đồng bộ lại chỉ mục vector
              khi có thay đổi.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="small"
              iconLeft={<Plus className="size-3.5" aria-hidden="true" />}
              onClick={openCreateMode}
            >
              Thêm tài liệu
            </Button>
            <Button
              type="button"
              variant="primary"
              size="small"
              disabled={reindexMutation.isPending}
              iconLeft={
                <RefreshCw
                  className={cn("size-3.5", reindexMutation.isPending && "animate-spin")}
                  aria-hidden="true"
                />
              }
              onClick={() => reindexMutation.mutate()}
            >
              {reindexMutation.isPending ? "Đang re-index…" : "Re-index RAG"}
            </Button>
          </div>
        </div>
      </header>

      {(needsReindex || reindexMutation.isError || reindexMutation.isSuccess) && (
        <Card variant="card" width="full" className="workspace-card gap-3">
          {needsReindex && (
            <Callout
              variant="warning"
              title="Có thay đổi chưa được đánh chỉ mục"
              description="Kho tài liệu đã được chỉnh sửa. Nhấn Re-index RAG để đồng bộ embeddings và BM25."
            />
          )}

          {reindexMutation.isError && (
            <Callout
              variant="danger"
              role="alert"
              title="Lỗi đồng bộ chỉ mục"
              description={
                reindexMutation.error instanceof Error
                  ? reindexMutation.error.message
                  : "Lỗi đồng bộ chỉ mục."
              }
            />
          )}

          {reindexMutation.isSuccess && (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2">
                <Tag variant="success" size="sm" text={`Added: ${reindexMutation.data.added}`} />
                <Tag variant="info" size="sm" text={`Updated: ${reindexMutation.data.updated}`} />
                <Tag variant="neutral" size="sm" text={`Skipped: ${reindexMutation.data.skipped}`} />
                <Tag variant="warning" size="sm" text={`Deleted: ${reindexMutation.data.deleted}`} />
              </div>
              <div className="grid gap-3 @md:grid-cols-2 @3xl:grid-cols-4">
                <Card variant="sunk" width="full">
                  <MetricIndicatorInline
                    value={String(reindexMutation.data.added)}
                    subtext="Chunks mới"
                  />
                </Card>
                <Card variant="sunk" width="full">
                  <MetricIndicatorInline
                    value={String(reindexMutation.data.updated)}
                    subtext="Chunks cập nhật"
                  />
                </Card>
                <Card variant="sunk" width="full">
                  <MetricIndicatorInline
                    value={String(reindexMutation.data.skipped)}
                    subtext="Không đổi"
                  />
                </Card>
                <Card variant="sunk" width="full">
                  <MetricIndicatorInline
                    value={String(reindexMutation.data.deleted)}
                    subtext="Đã xóa"
                  />
                </Card>
              </div>
            </div>
          )}
        </Card>
      )}

      {listQuery.isError && (
        <Callout
          variant="danger"
          role="alert"
          title="Không tải được danh sách tài liệu RAG"
          description={
            listQuery.error instanceof Error
              ? listQuery.error.message
              : "Lỗi tải danh sách tài liệu."
          }
        />
      )}

      <div className="flex flex-col gap-6 @4xl:flex-row @4xl:items-start">
        <aside className="w-full shrink-0 @4xl:w-80" aria-label="Danh sách tài liệu RAG">
          <Card variant="card" width="full" className="gap-3 p-4">
            <div className="relative">
              <label htmlFor="rag-doc-search" className="sr-only">
                Tìm kiếm tài liệu RAG
              </label>
              <Input
                id="rag-doc-search"
                type="search"
                placeholder="Tìm chunkId, nội dung, alias..."
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
              />
            </div>

            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Lọc theo loại tài liệu">
              {FILTER_TABS.map((tab) => {
                const active = typeFilter === tab.id;
                const count = typeCounts[tab.id] ?? 0;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setTypeFilter(tab.id)}
                    aria-pressed={active}
                    className={cn(
                      "keyboard-focus inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                      active
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground",
                    )}
                  >
                    <span>{tab.label}</span>
                    <span className="tabular-nums opacity-80">{count}</span>
                  </button>
                );
              })}
            </div>

            <div className="nao-scrollbar max-h-[34rem] space-y-1.5 overflow-y-auto pr-1">
              {listQuery.isLoading ? (
                <p className="py-4 text-center text-xs text-muted-foreground">
                  Đang tải tài liệu…
                </p>
              ) : filteredDocuments.length === 0 ? (
                <div className="flex flex-col items-center gap-2 py-6 text-center text-xs text-muted-foreground">
                  <Search className="size-4" aria-hidden="true" />
                  <span>Không tìm thấy tài liệu phù hợp.</span>
                </div>
              ) : (
                filteredDocuments.map((doc) => {
                  const isSelected = mode === "view" && activeDocument?.chunkId === doc.chunkId;
                  return (
                    <button
                      key={doc.chunkId}
                      type="button"
                      onClick={() => {
                        setMode("view");
                        navigate(ragDocumentHref(doc.chunkId));
                      }}
                      className={cn(
                        "keyboard-focus flex w-full flex-col gap-1 rounded-lg border px-3 py-2 text-left transition-colors",
                        isSelected
                          ? "border-primary/40 bg-accent text-accent-foreground"
                          : "border-transparent hover:bg-muted/60",
                      )}
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <span className="truncate font-mono text-xs font-semibold">
                          {doc.chunkId}
                        </span>
                        <Tag
                          variant={DOC_TYPE_BADGE[doc.docType]}
                          size="sm"
                          text={DOC_TYPE_LABELS[doc.docType]}
                        />
                      </div>
                      <p className="m-0 line-clamp-2 text-xs text-muted-foreground">
                        {doc.content}
                      </p>
                    </button>
                  );
                })
              )}
            </div>
          </Card>
        </aside>

        <section className="min-w-0 flex-1" aria-label="Chi tiết tài liệu RAG">
          {mode === "create" || mode === "edit" ? (
            <Card variant="card" width="full" className="workspace-card gap-4">
              <CardHeader
                icon={<BookOpen className="size-4 text-primary" aria-hidden="true" />}
                title={
                  <span className="text-base font-semibold text-foreground">
                    {mode === "create" ? "Thêm tài liệu RAG mới" : `Chỉnh sửa ${activeDocument?.chunkId}`}
                  </span>
                }
                subtitle="Thay đổi sẽ được lưu vào semantic/*.yaml và đánh dấu cần re-index."
              />

              {formError && (
                <Callout
                  variant="danger"
                  role="alert"
                  title="Không thể lưu tài liệu"
                  description={formError}
                />
              )}

              <form onSubmit={handleFormSubmit} className="space-y-4">
                <div className="grid gap-4 @lg:grid-cols-2">
                  <div className="space-y-1.5">
                    <label htmlFor="rag-chunk-id" className="block text-xs font-semibold text-foreground">
                      Chunk ID
                    </label>
                    <Input
                      id="rag-chunk-id"
                      value={formState.chunkId}
                      disabled={mode === "edit"}
                      placeholder="metric:custom_kpi"
                      onChange={(event) =>
                        setFormState((prev) => ({ ...prev, chunkId: event.target.value }))
                      }
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label htmlFor="rag-doc-type" className="block text-xs font-semibold text-foreground">
                        Loại tài liệu
                      </label>
                      <select
                        id="rag-doc-type"
                        value={formState.docType}
                        onChange={(event) => {
                          const parsed = SemanticDocTypeSchema.safeParse(event.target.value);
                          if (parsed.success) {
                            setFormState((prev) => ({ ...prev, docType: parsed.data }));
                          }
                        }}
                        className="flex min-h-11 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-foreground shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <option value="metric">metric</option>
                        <option value="table">table</option>
                        <option value="column">column</option>
                        <option value="join_rule">join_rule</option>
                        <option value="example">example</option>
                        <option value="event">event</option>
                      </select>
                    </div>

                    <div className="space-y-1.5">
                      <label htmlFor="rag-sensitivity" className="block text-xs font-semibold text-foreground">
                        Độ nhạy cảm
                      </label>
                      <select
                        id="rag-sensitivity"
                        value={formState.sensitivity}
                        onChange={(event) => {
                          const parsed = SemanticSensitivitySchema.safeParse(event.target.value);
                          if (parsed.success) {
                            setFormState((prev) => ({ ...prev, sensitivity: parsed.data }));
                          }
                        }}
                        className="flex min-h-11 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-foreground shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <option value="public">public</option>
                        <option value="internal">internal</option>
                        <option value="restricted_pii">restricted_pii</option>
                      </select>
                    </div>
                  </div>
                </div>

                <div className="grid gap-4 @lg:grid-cols-3">
                  <div className="space-y-1.5">
                    <label htmlFor="rag-table" className="block text-xs font-semibold text-foreground">
                      Bảng chính
                    </label>
                    <Input
                      id="rag-table"
                      value={formState.table}
                      placeholder="orders"
                      onChange={(event) =>
                        setFormState((prev) => ({ ...prev, table: event.target.value }))
                      }
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="rag-tables" className="block text-xs font-semibold text-foreground">
                      Danh sách bảng (phẩy)
                    </label>
                    <Input
                      id="rag-tables"
                      value={formState.tablesText}
                      placeholder="orders, order_items"
                      onChange={(event) =>
                        setFormState((prev) => ({ ...prev, tablesText: event.target.value }))
                      }
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="rag-metric-name" className="block text-xs font-semibold text-foreground">
                      Tên chỉ số
                    </label>
                    <Input
                      id="rag-metric-name"
                      value={formState.metricName}
                      placeholder="net_revenue"
                      onChange={(event) =>
                        setFormState((prev) => ({ ...prev, metricName: event.target.value }))
                      }
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="rag-aliases" className="block text-xs font-semibold text-foreground">
                    Từ đồng nghĩa / Aliases (phẩy)
                  </label>
                  <Input
                    id="rag-aliases"
                    value={formState.aliasesText}
                    placeholder="doanh thu thuần, net revenue"
                    onChange={(event) =>
                      setFormState((prev) => ({ ...prev, aliasesText: event.target.value }))
                    }
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="rag-content" className="block text-xs font-semibold text-foreground">
                    Nội dung tài liệu (RAG Chunk Content)
                  </label>
                  <Textarea
                    id="rag-content"
                    rows={5}
                    value={formState.content}
                    placeholder="Mô tả chi tiết định nghĩa, quy tắc tính toán, điều kiện lọc..."
                    onChange={(event) =>
                      setFormState((prev) => ({ ...prev, content: event.target.value }))
                    }
                  />
                </div>

                <div className="grid gap-4 @lg:grid-cols-2">
                  <div className="space-y-1.5">
                    <label htmlFor="rag-formula" className="block text-xs font-semibold text-foreground">
                      Công thức (tùy chọn)
                    </label>
                    <Input
                      id="rag-formula"
                      value={formState.formula}
                      onChange={(event) =>
                        setFormState((prev) => ({ ...prev, formula: event.target.value }))
                      }
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="rag-grain" className="block text-xs font-semibold text-foreground">
                      Grain (tùy chọn)
                    </label>
                    <Input
                      id="rag-grain"
                      value={formState.grain}
                      onChange={(event) =>
                        setFormState((prev) => ({ ...prev, grain: event.target.value }))
                      }
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="rag-sql" className="block text-xs font-semibold text-foreground">
                    SQL tham khảo (tùy chọn)
                  </label>
                  <Textarea
                    id="rag-sql"
                    rows={3}
                    className="font-mono text-xs"
                    value={formState.sql}
                    onChange={(event) =>
                      setFormState((prev) => ({ ...prev, sql: event.target.value }))
                    }
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="rag-caveats" className="block text-xs font-semibold text-foreground">
                    Lưu ý / Caveats (mỗi dòng 1 ý, tùy chọn)
                  </label>
                  <Textarea
                    id="rag-caveats"
                    rows={3}
                    value={formState.caveatsText}
                    onChange={(event) =>
                      setFormState((prev) => ({ ...prev, caveatsText: event.target.value }))
                    }
                  />
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="small"
                    disabled={saving}
                    onClick={() => {
                      setMode("view");
                      setFormError(null);
                    }}
                  >
                    Hủy
                  </Button>
                  <Button type="submit" variant="primary" size="small" disabled={saving}>
                    {saving
                      ? "Đang lưu…"
                      : mode === "create"
                        ? "Tạo tài liệu"
                        : "Lưu thay đổi"}
                  </Button>
                </div>
              </form>
            </Card>
          ) : routeNotFound ? (
            <Card variant="card" width="full" className="workspace-card gap-4">
              <div className="flex flex-col items-start gap-3 py-4">
                <div className="inline-flex items-center gap-2 text-sm font-semibold text-foreground">
                  <FileWarning className="size-4 text-warning" aria-hidden="true" />
                  <span>Không tìm thấy tài liệu "{routeChunkId}"</span>
                </div>
                <p className="m-0 text-sm text-muted-foreground">
                  Tài liệu này có thể đã bị xóa hoặc chưa được khai báo trong kho tri thức RAG.
                </p>
                <Link
                  to="/documents"
                  className="keyboard-focus inline-flex min-h-10 items-center rounded-lg border border-border bg-card px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-muted"
                >
                  Quay lại danh sách tài liệu
                </Link>
              </div>
            </Card>
          ) : activeDocument ? (
            <Card variant="card" width="full" className="workspace-card gap-4 text-sm">
              <CardHeader
                title={
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-base font-semibold wrap-anywhere text-foreground">
                      {activeDocument.chunkId}
                    </span>
                    <Tag
                      variant={DOC_TYPE_BADGE[activeDocument.docType]}
                      size="sm"
                      text={DOC_TYPE_LABELS[activeDocument.docType]}
                    />
                    <Tag
                      variant={SENSITIVITY_BADGE[activeDocument.sensitivity]}
                      size="sm"
                      text={activeDocument.sensitivity}
                    />
                    <Tag variant="neutral" size="sm" text={activeDocument.sourceFile} />
                  </div>
                }
                subtitle={
                  activeDocument.tables.length > 0
                    ? `Tables: ${activeDocument.tables.join(", ")}`
                    : activeDocument.table
                      ? `Table: ${activeDocument.table}`
                      : undefined
                }
                actions={
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      size="small"
                      iconLeft={<Edit3 className="size-3.5" aria-hidden="true" />}
                      onClick={() => openEditMode(activeDocument)}
                    >
                      Chỉnh sửa
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="small"
                      iconLeft={<Trash2 className="size-3.5 text-danger" aria-hidden="true" />}
                      onClick={() => setConfirmDeleteId(activeDocument.chunkId)}
                    >
                      Xóa
                    </Button>
                  </div>
                }
              />

              {confirmDeleteId === activeDocument.chunkId && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/30 bg-danger/5 px-4 py-3">
                  <div className="flex items-center gap-2 text-sm text-foreground">
                    <AlertTriangle className="size-4 text-danger" aria-hidden="true" />
                    <span>
                      Xóa tài liệu <code className="font-mono">{activeDocument.chunkId}</code>?
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      size="small"
                      disabled={deleteMutation.isPending}
                      onClick={() => setConfirmDeleteId(null)}
                    >
                      Hủy
                    </Button>
                    <Button
                      type="button"
                      variant="primary"
                      size="small"
                      disabled={deleteMutation.isPending}
                      onClick={() => deleteMutation.mutate(activeDocument.chunkId)}
                    >
                      {deleteMutation.isPending ? "Đang xóa…" : "Xác nhận xóa"}
                    </Button>
                  </div>
                </div>
              )}

              {deleteMutation.isError && (
                <Callout
                  variant="danger"
                  role="alert"
                  title="Không thể xóa tài liệu"
                  description={
                    deleteMutation.error instanceof Error
                      ? deleteMutation.error.message
                      : "Lỗi xóa tài liệu."
                  }
                />
              )}

              <div className="space-y-2">
                <span className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Nội dung tài liệu
                </span>
                <p className="m-0 whitespace-pre-wrap text-sm leading-relaxed text-foreground">
                  {activeDocument.content}
                </p>
              </div>

              {activeDocument.question && (
                <div className="space-y-1">
                  <span className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Câu hỏi mẫu
                  </span>
                  <p className="m-0 text-sm text-foreground">{activeDocument.question}</p>
                </div>
              )}

              {activeDocument.formula && (
                <div className="space-y-1">
                  <span className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Công thức
                  </span>
                  <code className="block rounded-lg border border-border bg-muted/40 px-3 py-2 font-mono text-xs text-foreground">
                    {activeDocument.formula}
                  </code>
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {activeDocument.metricName && (
                  <div className="rounded-lg border border-border bg-card px-3 py-2">
                    <div className="text-xs text-muted-foreground">Metric</div>
                    <div className="font-mono text-xs font-semibold text-foreground">
                      {activeDocument.metricName}
                    </div>
                  </div>
                )}
                {activeDocument.grain && (
                  <div className="rounded-lg border border-border bg-card px-3 py-2">
                    <div className="text-xs text-muted-foreground">Grain</div>
                    <div className="text-xs font-medium text-foreground">
                      {activeDocument.grain}
                    </div>
                  </div>
                )}
                {activeDocument.cardinality && (
                  <div className="rounded-lg border border-border bg-card px-3 py-2">
                    <div className="text-xs text-muted-foreground">Cardinality</div>
                    <div className="font-mono text-xs font-semibold text-foreground">
                      {activeDocument.cardinality}
                    </div>
                  </div>
                )}
                {activeDocument.additive !== undefined && (
                  <div className="rounded-lg border border-border bg-card px-3 py-2">
                    <div className="text-xs text-muted-foreground">Additive</div>
                    <div className="font-mono text-xs font-semibold text-foreground">
                      {activeDocument.additive ? "true" : "false"}
                    </div>
                  </div>
                )}
                {activeDocument.column && (
                  <div className="rounded-lg border border-border bg-card px-3 py-2">
                    <div className="text-xs text-muted-foreground">Column</div>
                    <div className="font-mono text-xs font-semibold text-foreground">
                      {activeDocument.column}
                    </div>
                  </div>
                )}
                {activeDocument.dataType && (
                  <div className="rounded-lg border border-border bg-card px-3 py-2">
                    <div className="text-xs text-muted-foreground">Data type</div>
                    <div className="font-mono text-xs font-semibold text-foreground">
                      {activeDocument.dataType}
                    </div>
                  </div>
                )}
                {activeDocument.primaryKey && (
                  <div className="rounded-lg border border-border bg-card px-3 py-2">
                    <div className="text-xs text-muted-foreground">Primary key</div>
                    <div className="font-mono text-xs font-semibold text-foreground">
                      {activeDocument.primaryKey}
                    </div>
                  </div>
                )}
                {activeDocument.rowCountScale && (
                  <div className="rounded-lg border border-border bg-card px-3 py-2">
                    <div className="text-xs text-muted-foreground">Quy mô</div>
                    <div className="text-xs font-medium text-foreground">
                      {activeDocument.rowCountScale}
                    </div>
                  </div>
                )}
                {(activeDocument.startDate || activeDocument.endDate) && (
                  <div className="rounded-lg border border-border bg-card px-3 py-2">
                    <div className="text-xs text-muted-foreground">Khoảng thời gian</div>
                    <div className="font-mono text-xs font-semibold text-foreground">
                      {activeDocument.startDate ?? "—"} → {activeDocument.endDate ?? "—"}
                    </div>
                  </div>
                )}
              </div>

              {activeDocument.aliases.length > 0 && (
                <div className="space-y-2">
                  <span className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Aliases
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {activeDocument.aliases.map((alias) => (
                      <Tag key={alias} variant="neutral" size="sm" text={alias} />
                    ))}
                  </div>
                </div>
              )}

              {activeDocument.sql && (
                <div className="space-y-2">
                  <span className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    SQL tham khảo
                  </span>
                  <CodeBlock language="sql" codeString={activeDocument.sql} />
                </div>
              )}

              {activeDocument.caveats && activeDocument.caveats.length > 0 && (
                <div className="space-y-2">
                  <span className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Lưu ý
                  </span>
                  <ul className="m-0 list-disc space-y-1 pl-5 text-sm text-foreground">
                    {activeDocument.caveats.map((caveat) => (
                      <li key={caveat}>{caveat}</li>
                    ))}
                  </ul>
                </div>
              )}
            </Card>
          ) : (
            <Card variant="card" width="full" className="workspace-card">
              <p className="m-0 text-sm text-muted-foreground">
                Chọn một tài liệu từ danh sách hoặc nhấn Thêm tài liệu để bắt đầu.
              </p>
            </Card>
          )}
        </section>
      </div>
    </div>
  );
}
