import { useState } from "react";
import type { EvidencePointer, InsightReport } from "@shared/contracts";
import {
  Button,
  Callout,
  Card,
  CardHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tag,
} from "@openuidev/react-ui";
import { BarChart3, CheckCircle2, Link2, Sparkles, X } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  displayCellValue,
  displayColumnLabel,
  displayDerivationLabel,
} from "@/lib/vietnameseLabels";

export interface InsightPanelProps {
  report: InsightReport;
  resultPreview?: Record<string, unknown>[];
  truncated?: boolean;
  narrativeDowngraded?: boolean;
  hidePreviewTable?: boolean;
  activeEvidence?: EvidencePointer | null;
  onSelectEvidence?: (pointer: EvidencePointer | null) => void;
}

const CHART_TYPE_LABELS: Record<InsightReport["chartType"], string> = {
  line: "Biểu đồ đường",
  bar: "Biểu đồ cột",
  pie: "Biểu đồ tròn",
  scatter: "Biểu đồ phân tán",
  table: "Bảng dữ liệu",
  none: "Tóm tắt số liệu",
};

const TRUNCATION_NOTICE =
  "Kết quả truy vấn đã bị cắt bớt; không suy diễn tổng hoặc tỷ trọng từ tập dữ liệu xem trước.";

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value.replace(/,/g, ""));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function cellValueMatches(cell: unknown, target: EvidencePointer["value"]): boolean {
  if (cell === target) return true;
  if (cell !== null && cell !== undefined && String(cell) === String(target)) {
    return true;
  }
  const actualNum = toFiniteNumber(cell);
  const targetNum = toFiniteNumber(target);
  if (actualNum !== null && targetNum !== null) {
    const denom = Math.max(Math.abs(targetNum), 1e-9);
    return Math.abs(actualNum - targetNum) / denom <= 0.01;
  }
  return false;
}

function rowMatchesKey(
  row: Record<string, unknown>,
  rowIndex: number,
  rowKey: string,
): boolean {
  for (const cell of Object.values(row)) {
    if (cell === rowKey || (cell !== null && cell !== undefined && String(cell) === rowKey)) {
      return true;
    }
  }
  return rowKey === String(rowIndex) || rowKey === `row_${rowIndex}`;
}

export function findMatchingPreviewRows(
  rows: Record<string, unknown>[],
  pointer: EvidencePointer | null | undefined,
): Set<number> {
  if (!pointer || rows.length === 0) return new Set();
  const keyMatches: number[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (row && rowMatchesKey(row, i, pointer.rowKey)) {
      keyMatches.push(i);
    }
  }
  if (keyMatches.length <= 1) {
    return new Set(keyMatches);
  }
  const valueMatches = keyMatches.filter((idx) => {
    const row = rows[idx];
    return (
      row !== undefined &&
      pointer.column in row &&
      cellValueMatches(row[pointer.column], pointer.value)
    );
  });
  return new Set(valueMatches.length > 0 ? valueMatches : keyMatches);
}

export function cellMatchesEvidence(
  _row: Record<string, unknown>,
  rowIndex: number,
  column: string,
  pointer: EvidencePointer | null | undefined,
  matchedRows: Set<number>,
): boolean {
  if (!pointer) return false;
  return matchedRows.has(rowIndex) && column === pointer.column;
}

function sameEvidence(
  a: EvidencePointer | null | undefined,
  b: EvidencePointer | null | undefined,
): boolean {
  if (!a || !b) return false;
  return (
    a.column === b.column &&
    a.rowKey === b.rowKey &&
    String(a.value) === String(b.value)
  );
}

export function InsightPanel({
  report,
  resultPreview,
  truncated = false,
  narrativeDowngraded = false,
  hidePreviewTable = false,
  activeEvidence,
  onSelectEvidence,
}: InsightPanelProps) {
  const [internalEvidence, setInternalEvidence] = useState<EvidencePointer | null>(null);
  const selectedEvidence = activeEvidence !== undefined ? activeEvidence : internalEvidence;

  const effectiveCaveats = report.caveats
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
  if (
    truncated &&
    !effectiveCaveats.some((c) => /(truncat|bị cắt|partial result)/i.test(c))
  ) {
    effectiveCaveats.push(TRUNCATION_NOTICE);
  }

  const previewRows = Array.isArray(resultPreview) ? resultPreview : [];
  if (
    report.chartType === "none" &&
    previewRows.length === 0 &&
    report.insights.length === 0
  ) {
    return null;
  }
  const columns = previewRows.length
    ? [...new Set(previewRows.flatMap((row) => Object.keys(row)))]
    : [];
  const matchedRows = findMatchingPreviewRows(previewRows, selectedEvidence);

  function handleToggleEvidence(pointer: EvidencePointer) {
    const next = sameEvidence(selectedEvidence, pointer) ? null : pointer;
    if (activeEvidence === undefined) {
      setInternalEvidence(next);
    }
    onSelectEvidence?.(next);
  }

  return (
    <section
      className="insight-panel mt-3"
      aria-label="Bảng nhận định và dẫn chứng"
      data-testid="insight-panel"
    >
      <Card variant="card" width="full" className="space-y-3.5 rounded-2xl border border-border/90 bg-card/85 p-4 text-xs shadow-sm">
        <CardHeader
          icon={<Sparkles className="size-4 text-primary" aria-hidden="true" />}
          title={
            <div className="flex flex-wrap items-center gap-1.5">
              <Tag
                variant="success"
                size="sm"
                icon={<BarChart3 className="size-3" aria-hidden="true" />}
                text={CHART_TYPE_LABELS[report.chartType]}
              />
              {report.insights.length > 0 && (
                <Tag
                  variant="info"
                  size="sm"
                  icon={<CheckCircle2 className="size-3" aria-hidden="true" />}
                  text={`${report.insights.length} nhận định đã xác minh`}
                />
              )}
              {truncated && <Tag variant="warning" size="sm" text="Xem trước bị cắt" />}
            </div>
          }
          subtitle={
            <span
              className="block leading-relaxed text-muted-foreground"
              data-testid="insight-chart-reason"
            >
              {report.chartReason}
            </span>
          }
        />

        {narrativeDowngraded && (
          <Callout
            variant="info"
            role="status"
            title="Chế độ trình bày an toàn"
            description="Một số nhận định tường thuật đã được hạ cấp để đảm bảo mọi con số đều khớp với bảng dữ liệu thực thi."
          />
        )}

        {effectiveCaveats.length > 0 && (
          <Callout
            variant="warning"
            role="note"
            aria-label="Lưu ý và cảnh báo dữ liệu"
            data-testid="insight-caveats"
            title="Lưu ý & giới hạn dữ liệu"
            description={
              <ul className="m-0 mt-1 list-disc space-y-1 pl-4">
                {effectiveCaveats.map((caveat, index) => (
                  <li key={`${index}-${caveat}`}>{caveat}</li>
                ))}
              </ul>
            }
          />
        )}

        {report.insights.length > 0 && (
          <ul className="m-0 list-none space-y-2 p-0" data-testid="insight-claims">
            {report.insights.map((item, claimIndex) => (
              <li
                key={claimIndex}
                className="space-y-2 rounded-xl border border-border/80 bg-background/75 p-3 shadow-xs transition-all duration-200 hover:border-border hover:bg-card hover:shadow-sm motion-reduce:transition-none"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="m-0 flex-1 text-[13px] font-medium leading-relaxed text-foreground">
                    {item.claim}
                  </p>
                  {item.derivation && (
                    <Tag
                      variant="neutral"
                      size="sm"
                      text={displayDerivationLabel(item.derivation)}
                    />
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {item.evidence.map((ev, evIndex) => {
                    const isSelected = sameEvidence(selectedEvidence, ev);
                    return (
                      <button
                        key={`${ev.column}-${ev.rowKey}-${evIndex}`}
                        type="button"
                        data-testid="evidence-badge"
                        data-column={ev.column}
                        data-row-key={ev.rowKey}
                        aria-pressed={isSelected}
                        onClick={() => handleToggleEvidence(ev)}
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          isSelected
                            ? "border-primary bg-primary text-primary-foreground shadow-xs"
                            : "border-border bg-card text-foreground hover:bg-accent hover:text-accent-foreground",
                        )}
                      >
                        <Link2 className="size-3 shrink-0" aria-hidden="true" />
                        <span>
                          {displayColumnLabel(ev.column)} · {displayCellValue(ev.rowKey)} = {displayCellValue(ev.value, ev.column)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </li>
            ))}
          </ul>
        )}

        {selectedEvidence && (
          <Callout
            variant="info"
            role="status"
            data-testid="active-evidence-status"
            title="Đang đối chiếu dẫn chứng"
            description={
              <span className="tabular-nums">
                <strong>{displayColumnLabel(selectedEvidence.column)}</strong> ·{" "}
                <span>{displayCellValue(selectedEvidence.rowKey)}</span> ={" "}
                <strong>{displayCellValue(selectedEvidence.value, selectedEvidence.column)}</strong>
                {previewRows.length > 0 && matchedRows.size === 0 && (
                  <span className="ml-1 opacity-80">
                    (không tìm thấy dòng khớp trong bản xem trước)
                  </span>
                )}
              </span>
            }
          />
        )}

        {!hidePreviewTable && previewRows.length > 0 && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold text-muted-foreground">
              <span className="tabular-nums">
                Dữ liệu xem trước đối chiếu ({previewRows.length} dòng)
              </span>
              {selectedEvidence && (
                <Button
                  type="button"
                  variant="tertiary"
                  size="extra-small"
                  iconLeft={<X className="size-3" aria-hidden="true" />}
                  onClick={() => {
                    if (activeEvidence === undefined) setInternalEvidence(null);
                    onSelectEvidence?.(null);
                  }}
                >
                  Bỏ chọn dẫn chứng
                </Button>
              )}
            </div>
            <div data-testid="insight-preview-table">
              <Table>
                <TableHeader>
                  <TableRow>
                    {columns.map((column) => (
                      <TableHead key={column}>{displayColumnLabel(column)}</TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {previewRows.slice(0, 50).map((row, rowIndex) => {
                    const rowHighlighted = matchedRows.has(rowIndex);
                    return (
                      <TableRow
                        key={rowIndex}
                        data-highlighted-row={rowHighlighted ? "true" : undefined}
                        className={rowHighlighted ? "bg-accent/60" : undefined}
                      >
                        {columns.map((column) => {
                          const cellHighlighted = cellMatchesEvidence(
                            row,
                            rowIndex,
                            column,
                            selectedEvidence,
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
                              {displayCellValue(row[column], column)}
                            </TableCell>
                          );
                        })}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </div>
        )}
      </Card>
    </section>
  );
}
