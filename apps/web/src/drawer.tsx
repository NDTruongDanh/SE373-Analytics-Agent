import type { EvidencePointer, SQLAnswer, SseProgressEvent } from "@shared/contracts";
import {
  Callout,
  Card,
  CodeBlock,
  MetricIndicatorInline,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tag,
} from "@openuidev/react-ui";
import { ChevronDown, ChevronRight, Code2, Database, FileText, Gauge } from "lucide-react";
import { useState } from "react";
import { CitationLink } from "@/components/CitationLink";
import {
  cellMatchesEvidence,
  findMatchingPreviewRows,
} from "@/components/InsightPanel";
import { extractAnswerArtifacts } from "@/chat";
import { cn } from "@/lib/utils";

interface Props {
  answer?: SQLAnswer;
  events: SseProgressEvent[];
  highlightedEvidence?: EvidencePointer | null;
  id?: string;
}

function valueText(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value;
  return JSON.stringify(value) ?? String(value);
}

function PreviewRows({
  rows,
  highlightedEvidence,
}: {
  rows: Record<string, unknown>[];
  highlightedEvidence: EvidencePointer | null;
}) {
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const matchedRows = findMatchingPreviewRows(rows, highlightedEvidence);
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="m-0 flex items-center gap-2 text-xs font-semibold text-foreground">
          <Database className="size-3.5 text-primary" aria-hidden="true" />
          <span>
            Dữ liệu xem trước <small className="font-normal text-muted-foreground tabular-nums">({rows.length}/50 dòng)</small>
          </span>
        </h3>
      </div>
      {rows.length > 0 ? (
        <div className="table-wrap">
          <Table>
            <TableHeader>
              <TableRow>
                {columns.map((column) => (
                  <TableHead key={column}>{column}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.slice(0, 50).map((row, i) => {
                const rowHighlighted = matchedRows.has(i);
                return (
                  <TableRow
                    key={i}
                    data-highlighted-row={rowHighlighted ? "true" : undefined}
                    className={rowHighlighted ? "bg-accent/60" : undefined}
                  >
                    {columns.map((column) => {
                      const cellHighlighted = cellMatchesEvidence(
                        row,
                        i,
                        column,
                        highlightedEvidence,
                        matchedRows,
                      );
                      return (
                        <TableCell
                          key={column}
                          data-highlighted-cell={cellHighlighted ? "true" : undefined}
                          className={cn(
                            "tabular-nums",
                            cellHighlighted &&
                              "bg-primary/15 font-semibold text-accent-foreground ring-1 ring-inset ring-primary/40",
                          )}
                        >
                          {valueText(row[column])}
                        </TableCell>
                      );
                    })}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      ) : (
        <p className="m-0 text-xs text-muted-foreground">Không có dòng dữ liệu.</p>
      )}
    </div>
  );
}

// Text-only line diff so SQL text is never interpreted as HTML.
function changes(before: string, after: string): string {
  const oldLines = before.split("\n");
  const newLines = after.split("\n");
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - suffix - 1] === newLines[newLines.length - suffix - 1]
  ) {
    suffix++;
  }
  return [
    ...oldLines.slice(0, prefix).map((line) => `  ${line}`),
    ...oldLines.slice(prefix, oldLines.length - suffix).map((line) => `- ${line}`),
    ...newLines.slice(prefix, newLines.length - suffix).map((line) => `+ ${line}`),
    ...oldLines.slice(oldLines.length - suffix).map((line) => `  ${line}`),
  ].join("\n");
}

function SqlCodeView({ code }: { code: string }) {
  return (
    <div>
      <CodeBlock language="sql" codeString={code} />
      <span className="sr-only">{code}</span>
    </div>
  );
}

function attemptVariant(validation: string): "success" | "warning" | "danger" | "neutral" {
  if (validation === "ok") return "success";
  if (validation.includes("repair")) return "warning";
  if (validation.includes("fail") || validation.includes("error")) return "danger";
  return "neutral";
}

export function ResultDrawer({
  answer,
  events,
  highlightedEvidence = null,
  id = "result-details",
}: Props) {
  const [open, setOpen] = useState(false);
  const sqlEvent = [...events]
    .reverse()
    .find(
      (event) =>
        event.event === "sql_generated" &&
        event.data &&
        typeof event.data === "object" &&
        "sql" in event.data,
    );
  const metadataEvent = [...events]
    .reverse()
    .find(
      (event) =>
        event.event === "sql_generated" &&
        event.data &&
        typeof event.data === "object" &&
        "statementType" in event.data,
    );
  const sqlData =
    sqlEvent?.data && typeof sqlEvent.data === "object"
      ? (sqlEvent.data as Record<string, unknown>)
      : null;
  const metadata =
    metadataEvent?.data && typeof metadataEvent.data === "object"
      ? (metadataEvent.data as Record<string, unknown>)
      : null;
  const tables = Array.isArray(metadata?.tablesUsed)
    ? metadata.tablesUsed.filter((value): value is string => typeof value === "string")
    : [];
  const withheld = events.some(
    (event) =>
      event.event === "sql_generated" &&
      event.data &&
      typeof event.data === "object" &&
      "withheld" in event.data &&
      event.data.withheld === true,
  );
  const completed = [...events].reverse().find((event) => event.event === "completed");
  const artifacts = extractAnswerArtifacts(completed?.data);
  const effectiveTables = artifacts?.tablesUsed.length ? artifacts.tablesUsed : tables;

  return (
    <section className="details min-w-0 overflow-hidden rounded-xl border border-border bg-card">
      <button
        className="details-toggle keyboard-focus flex min-h-11 w-full flex-wrap items-center justify-between gap-2 bg-transparent px-4 py-3 text-left text-xs font-semibold text-foreground transition-colors hover:bg-muted/50"
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls={id}
      >
        <span className="inline-flex items-center gap-2">
          {open ? (
            <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
          ) : (
            <ChevronRight className="size-3.5 text-muted-foreground" aria-hidden="true" />
          )}
          <Code2 className="size-3.5 text-primary" aria-hidden="true" />
          <span>SQL &amp; nguồn tham chiếu</span>
        </span>
        <span className="flex items-center gap-2">
          {effectiveTables.length > 0 && (
            <Tag size="sm" variant="neutral" text={`${effectiveTables.length} bảng`} />
          )}
          <span aria-hidden="true" className="text-muted-foreground">
            {open ? "−" : "+"}
          </span>
        </span>
      </button>

      {open && (
        <div
          id={id}
          className="details-body flex flex-col gap-6 border-t border-border p-4 text-xs text-muted-foreground"
        >
          {!answer ? (
            <>
              {typeof sqlData?.sql === "string" && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="m-0 text-base font-semibold text-foreground">SQL đề xuất</h3>
                    {typeof metadata?.statementType === "string" && (
                      <Tag size="sm" variant="info" text={metadata.statementType} />
                    )}
                  </div>
                  <SqlCodeView code={sqlData.sql} />
                  <Callout
                    variant="info"
                    description="SQL do model đề xuất; truy vấn thực tế có thể được chính sách truy cập điều chỉnh."
                  />
                </div>
              )}

              {withheld && (
                <Callout
                  variant="warning"
                  title="SQL đã được ẩn"
                  description="Không hiển thị SQL vì có thể chứa giá trị nhạy cảm hoặc nằm ngoài phạm vi demo được hỗ trợ."
                />
              )}

              {!artifacts && (
                <p className="m-0 text-xs text-muted-foreground">
                  Chi tiết kết quả khác chưa được API cung cấp.
                </p>
              )}

              {(typeof metadata?.statementType === "string" || effectiveTables.length > 0) && (
                <div className="flex flex-wrap items-center gap-2">
                  {typeof metadata?.statementType === "string" && (
                    <span className="inline-flex items-center gap-2">
                      <span>Loại truy vấn:</span>
                      <Tag size="sm" variant="info" text={metadata.statementType} />
                    </span>
                  )}
                  {effectiveTables.length > 0 && (
                    <span className="inline-flex flex-wrap items-center gap-2">
                      <span>Bảng:</span>
                      {effectiveTables.map((table) => (
                        <Tag key={table} size="sm" variant="neutral" text={table} />
                      ))}
                    </span>
                  )}
                </div>
              )}

              {artifacts && (
                <>
                  <div className="space-y-2">
                    <h3 className="m-0 flex items-center gap-2 text-xs font-semibold text-foreground">
                      <FileText className="size-3.5 text-primary" aria-hidden="true" />
                      <span>Nguồn tham chiếu</span>
                    </h3>
                    {artifacts.citations.length > 0 ? (
                      <div className="flex flex-wrap gap-2">
                        {artifacts.citations.map((citation) => (
                          <CitationLink key={citation} chunkId={citation} className="inline-flex">
                            <Tag size="sm" variant="success" text={citation} />
                          </CitationLink>
                        ))}
                      </div>
                    ) : (
                      <p className="m-0 text-xs text-muted-foreground">
                        Không có nguồn tham chiếu.
                      </p>
                    )}
                  </div>

                  {artifacts.previewWithheld ? (
                    <Callout
                      variant="warning"
                      title="Dữ liệu xem trước bị giới hạn"
                      description="Dữ liệu xem trước đã được ẩn vì không thể hiển thị an toàn."
                    />
                  ) : (
                    <PreviewRows
                      rows={artifacts.resultPreview}
                      highlightedEvidence={highlightedEvidence}
                    />
                  )}

                  {artifacts.resultTruncated && (
                    <Callout
                      variant="info"
                      description="Kết quả đã bị cắt; tổng số dòng chưa xác định."
                    />
                  )}
                </>
              )}
            </>
          ) : (
            <>
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="m-0 text-base font-semibold text-foreground">SQL</h3>
                  {answer.tablesUsed.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1">
                      {answer.tablesUsed.map((table) => (
                        <Tag key={table} size="sm" variant="neutral" text={table} />
                      ))}
                    </div>
                  )}
                </div>
                {answer.sql ? (
                  <SqlCodeView code={answer.sql} />
                ) : (
                  <p className="m-0 text-xs text-muted-foreground">Không có SQL.</p>
                )}
              </div>

              <div className="space-y-2">
                <h3 className="m-0 text-xs font-semibold text-foreground">Các lần thực thi</h3>
                {answer.attempts.length === 0 && (
                  <p className="m-0 text-xs text-muted-foreground">Không có lần thực thi.</p>
                )}
                {answer.attempts.map((attempt, index) => (
                  <Card
                    key={attempt.attemptNo}
                    variant="sunk"
                    width="full"
                    className="attempt space-y-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <strong className="text-foreground">Lần {attempt.attemptNo}</strong>
                        <Tag
                          size="sm"
                          variant={attemptVariant(attempt.validation)}
                          text={attempt.validation}
                        />
                      </div>
                      <span className="tabular-nums text-muted-foreground">
                        {attempt.durationMs} ms
                      </span>
                    </div>
                    {attempt.repairReason && (
                      <p className="m-0 text-foreground">{attempt.repairReason}</p>
                    )}
                    {attempt.sql && <SqlCodeView code={attempt.sql} />}
                    {index > 0 && attempt.sql && answer.attempts[index - 1]?.sql && (
                      <details className="rounded-lg border border-border bg-card p-2">
                        <summary className="cursor-pointer font-medium text-foreground">
                          So sánh với lần trước
                        </summary>
                        <pre className="mt-2 overflow-x-auto wrap-anywhere whitespace-pre-wrap font-mono text-sm text-foreground">
                          {changes(answer.attempts[index - 1]!.sql!, attempt.sql)}
                        </pre>
                      </details>
                    )}
                  </Card>
                ))}
              </div>

              <div className="space-y-2">
                <h3 className="m-0 flex items-center gap-2 text-xs font-semibold text-foreground">
                  <FileText className="size-3.5 text-primary" aria-hidden="true" />
                  <span>Nguồn tham chiếu</span>
                </h3>
                {answer.citations.length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {answer.citations.map((citation, i) => (
                      <CitationLink key={`${citation}-${i}`} chunkId={citation} className="inline-flex">
                        <Tag size="sm" variant="success" text={citation} />
                      </CitationLink>
                    ))}
                  </div>
                ) : (
                  <p className="m-0 text-xs text-muted-foreground">Không có nguồn tham chiếu.</p>
                )}
              </div>

              <PreviewRows
                rows={answer.resultPreview}
                highlightedEvidence={highlightedEvidence}
              />

              <div className="space-y-2">
                <h3 className="m-0 flex items-center gap-2 text-xs font-semibold text-foreground">
                  <Gauge className="size-3.5 text-primary" aria-hidden="true" />
                  <span>Thống kê</span>
                </h3>
                <div className="grid gap-2 sm:grid-cols-3">
                  <Card variant="sunk" width="full">
                    <MetricIndicatorInline
                      value={`${answer.telemetry.latencyMs} ms`}
                      subtext="Độ trễ thực thi"
                    />
                  </Card>
                  <Card variant="sunk" width="full">
                    <MetricIndicatorInline
                      value={`${answer.telemetry.promptTokens + answer.telemetry.completionTokens}`}
                      subtext={`${answer.telemetry.promptTokens} in · ${answer.telemetry.completionTokens} out · ${answer.telemetry.embeddingTokens} emb`}
                    />
                  </Card>
                  <Card variant="sunk" width="full">
                    <MetricIndicatorInline
                      value={`$${answer.telemetry.estimatedCostUsd.toFixed(4)}`}
                      subtext="Chi phí ước tính"
                    />
                  </Card>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
