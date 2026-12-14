import {
  PlanStepSchema,
  RCA_DIMENSIONS,
  rcaFormulaFactors,
  readRcaRelativeChange,
  type AnalysisPlan,
  type PlanStep,
  type PlanStepAxis,
} from "@shared/contracts";
import {
  Button,
  Callout,
  Card,
  CardHeader,
  Input,
  MetricIndicatorInline,
  Tag,
} from "@openuidev/react-ui";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Clock,
  GitBranch,
  Layers,
  Plus,
  RotateCcw,
  SkipForward,
  Trash2,
  XCircle,
} from "lucide-react";
import { useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { FilterPicker } from "@/components/FilterPicker";
import { cn } from "@/lib/utils";
import { displayColumnLabel, formatClarificationQuestion } from "@/lib/vietnameseLabels";
import { StreamHttpError } from "@/stream";

const ROOT_PARENT_VALUE = "__root__";

export interface PlanResumeSubmission {
  action: "approve" | "modify" | "reject";
  plan: AnalysisPlan;
  steps: PlanStep[];
  checkpointId?: string;
  value: {
    action: "approve" | "modify" | "reject";
    plan: AnalysisPlan;
    currentPlan: AnalysisPlan;
    updated_plan: AnalysisPlan;
    steps: PlanStep[];
    checkpointId?: string;
  };
}

export interface PlanReviewPanelProps {
  plan: AnalysisPlan;
  runId?: string | null;
  threadId?: string | null;
  checkpointId?: string;
  asOf?: string;
  busy?: boolean;
  disabled?: boolean;
  conflictError?: string | null;
  error?: string | null;
  onResume?: (submission: PlanResumeSubmission) => void | Promise<void>;
  onSubmit?: (submission: PlanResumeSubmission) => void | Promise<void>;
}

const DIMENSION_LABELS: Record<string, string> = {
  region: "Khu vực",
  channel: "Kênh bán hàng",
  category: "Ngành hàng",
  product: "Sản phẩm",
  delivered_orders: "Số đơn giao thành công",
  delivered_aov: "Giá trị đơn giao trung bình (AOV)",
  return_deductions: "Khoản giảm trừ hoàn trả",
  delivered_revenue: "Doanh thu đơn giao thành công",
  returned_orders: "Số đơn bị hoàn trả",
  total_orders: "Tổng số đơn hàng",
};

const STEP_STATUS_LABELS: Record<string, string> = {
  todo: "Chờ chạy",
  skipped: "Đã bỏ qua",
  running: "Đang chạy",
  done: "Hoàn tất",
  failed: "Lỗi",
};

function formatPeriodDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!match) return iso;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

function formatAsOfLabel(asOf?: string): string {
  if (!asOf) return "Theo dữ liệu tại thời điểm khởi chạy";
  const parsed = new Date(asOf);
  if (Number.isNaN(parsed.getTime())) return asOf;
  const dd = String(parsed.getDate()).padStart(2, "0");
  const mm = String(parsed.getMonth() + 1).padStart(2, "0");
  const hh = String(parsed.getHours()).padStart(2, "0");
  const min = String(parsed.getMinutes()).padStart(2, "0");
  return `${dd}/${mm}/${parsed.getFullYear()} ${hh}:${min}`;
}

function formatHypothesisText(text: string): string {
  return formatClarificationQuestion(text).replace(/^Phân rã\s+/i, "Phân tích ");
}

function branchIds(steps: PlanStep[], rootId: string): Set<string> {
  const ids = new Set([rootId]);
  const queue = [rootId];
  for (const parentId of queue) {
    for (const step of steps) {
      if (step.parentId === parentId && !ids.has(step.stepId)) {
        ids.add(step.stepId);
        queue.push(step.stepId);
      }
    }
  }
  return ids;
}

function cloneSteps(steps: PlanStep[]): PlanStep[] {
  return steps.map((step) => ({
    ...step,
    dimensionPath: [...step.dimensionPath],
  }));
}

function formatMetricValue(
  value: number,
  metricName: string,
  metricType: AnalysisPlan["metricType"],
): string {
  if (!Number.isFinite(value)) return "—";
  const lower = metricName.toLowerCase();
  if (lower.includes("rate") || lower.includes("ratio") || lower.includes("pct")) {
    const pct = Math.abs(value) <= 1 ? value * 100 : value;
    return `${pct.toFixed(2)}%`;
  }
  if (lower.includes("order") && !lower.includes("aov") && metricType === "additive") {
    return `${value.toLocaleString("vi-VN")} đơn`;
  }
  if (Math.abs(value) >= 1_000_000_000) {
    return `${(value / 1_000_000_000).toFixed(2)} tỷ VNĐ`;
  }
  if (Math.abs(value) >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")} triệu VNĐ`;
  }
  return `${value.toLocaleString("vi-VN")} VNĐ`;
}

function formatSignedDelta(
  absDelta: number,
  metricName: string,
  metricType: AnalysisPlan["metricType"],
): string {
  if (!Number.isFinite(absDelta)) return "—";
  const sign = absDelta > 0 ? "+" : absDelta < 0 ? "-" : "";
  if (metricName === "return_rate") return `${sign}${(Math.abs(absDelta) * 100).toFixed(2)} điểm phần trăm`;
  return `${sign}${formatMetricValue(Math.abs(absDelta), metricName, metricType)}`;
}

function formatSignedPct(pctDelta: number): string {
  if (!Number.isFinite(pctDelta)) return "0.0%";
  const sign = pctDelta > 0 ? "+" : "";
  return `${sign}${pctDelta.toFixed(1)}%`;
}

function slugifyId(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function stepDisplayLabel(step: PlanStep): string {
  const dimLabel =
    DIMENSION_LABELS[step.dimensionOrFactor as keyof typeof DIMENSION_LABELS] ??
    displayColumnLabel(step.dimensionOrFactor);
  if (step.dimensionValue) {
    return `${dimLabel}: ${step.dimensionValue}`;
  }
  return dimLabel;
}

export function PlanReviewPanel({
  plan,
  runId,
  checkpointId,
  asOf,
  busy = false,
  disabled = false,
  conflictError = null,
  error = null,
  onResume,
  onSubmit,
}: PlanReviewPanelProps) {
  const [steps, setSteps] = useState<PlanStep[]>(() => cloneSteps(plan.steps));
  const [isModified, setIsModified] = useState(false);
  const [newAxis, setNewAxis] = useState<PlanStepAxis>("dimension");
  const [newDimension, setNewDimension] = useState("channel");
  const [newParentId, setNewParentId] = useState("");
  const [newValue, setNewValue] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [internalConflict, setInternalConflict] = useState<string | null>(null);
  const [internalError, setInternalError] = useState<string | null>(null);

  const axisSelectId = useId();
  const dimInputId = useId();
  const valInputId = useId();
  const parentInputId = useId();

  useEffect(() => {
    setSteps(cloneSteps(plan.steps));
    setIsModified(false);
    setInternalConflict(null);
    setInternalError(null);
  }, [plan]);

  const activeStepCount = useMemo(
    () => steps.filter((step) => step.status !== "skipped").length,
    [steps],
  );
  const skippedStepCount = useMemo(
    () => steps.filter((step) => step.status === "skipped").length,
    [steps],
  );

  const isDisabled = busy || disabled || submitting;
  const effectiveConflict = conflictError ?? internalConflict;
  const effectiveError = error ?? internalError;
  const formulaLabel = plan.formulaComponents?.formula ?? "Orders × AOV";
  const relativeChange = readRcaRelativeChange(plan);
  const dimensionOptions = RCA_DIMENSIONS.filter((dimension) => !plan.scopedFilters?.[dimension]);
  const factorOptions = rcaFormulaFactors(plan.metricName);
  const stepOptions: readonly string[] = newAxis === "dimension" ? dimensionOptions : factorOptions;
  const selectedStep = stepOptions.includes(newDimension) ? newDimension : stepOptions[0] ?? "";
  const dimensionPosition = RCA_DIMENSIONS.findIndex((dimension) => dimension === selectedStep);
  const possibleParents = newAxis === "formula" ? [] : steps.filter((step) =>
    step.axis === "dimension" && step.status !== "skipped" && step.dimensionValue &&
    step.depth < Math.min(4, plan.maxDepthLimit) &&
    RCA_DIMENSIONS.findIndex((dimension) => dimension === step.dimensionOrFactor) < dimensionPosition,
  );
  const selectedParent = possibleParents.find((step) => step.stepId === newParentId);

  function handleToggleStep(stepId: string) {
    setSteps((prev) => {
      const target = prev.find((step) => step.stepId === stepId);
      if (!target) return prev;
      if (target.status === "skipped" && prev.some((step) => step.stepId === target.parentId && step.status === "skipped")) {
        return prev;
      }
      const affected = target.status === "skipped" ? new Set([stepId]) : branchIds(prev, stepId);
      return prev.map((step) => affected.has(step.stepId)
        ? { ...step, status: target.status === "skipped" ? "todo" : "skipped" }
        : step);
    });
    setIsModified(true);
  }

  function handleMoveStep(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= steps.length) return;
    setSteps((prev) => {
      const next = [...prev];
      const current = next[index];
      const swap = next[target];
      if (!current || !swap) return prev;
      next[index] = swap;
      next[target] = current;
      return next;
    });
    setIsModified(true);
  }

  function handleRemoveStep(stepId: string) {
    setSteps((prev) => {
      const removed = branchIds(prev, stepId);
      return prev.filter((step) => !removed.has(step.stepId));
    });
    setIsModified(true);
  }

  function appendStep(
    axis: PlanStepAxis,
    dimensionOrFactor: string,
    dimensionValue: string | null,
  ) {
    const cleanDim = dimensionOrFactor.trim();
    const cleanVal = axis === "dimension" ? dimensionValue?.trim() || null : null;
    if (!stepOptions.includes(cleanDim) || (axis === "dimension" && cleanVal === null)) return;
    const parentId = selectedParent?.stepId ?? null;
    const related = steps.filter((step) => step.axis === axis && step.parentId === parentId && step.status !== "skipped");
    if (related.some((step) => step.dimensionOrFactor === cleanDim && step.dimensionValue === cleanVal) ||
      (axis === "dimension" && related.some((step) => step.dimensionOrFactor !== cleanDim || step.dimensionValue === null))) {
      setInternalError("Các bước cùng nhánh phải thuộc cùng một chiều và có giá trị riêng.");
      return;
    }
    const baseSlug = slugifyId(`${axis}_${cleanDim}_${cleanVal ?? "all"}`) || "custom";
    let candidateId = `step_${baseSlug}`;
    const existingIds = new Set(steps.map((s) => s.stepId));
    let suffix = 2;
    while (existingIds.has(candidateId)) {
      candidateId = `step_${baseSlug}_${suffix}`;
      suffix += 1;
    }

    const stepPath =
      axis === "formula"
        ? ["formula", cleanDim]
        : [...(selectedParent?.dimensionPath ?? []), cleanVal!];

    const parsedStep = PlanStepSchema.parse({
      stepId: candidateId,
      axis,
      dimensionOrFactor: cleanDim,
      dimensionValue: cleanVal,
      dimensionPath: stepPath,
      parentId,
      depth: selectedParent ? selectedParent.depth + 1 : 0,
      status: "todo",
      delta: 0,
      contributionPct: 0,
      sql: null,
      retryCount: 0,
      hypothesis: axis === "formula"
        ? `Phân rã theo nhân tử ${cleanDim}`
        : `Phân rã theo ${cleanDim} = ${cleanVal}`,
    });

    setInternalError(null);
    setSteps((prev) => [...prev, parsedStep]);
    setIsModified(true);
  }

  function handleAddStepForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    appendStep(newAxis, selectedStep, newValue || null);
    setNewValue("");
  }

  function handleReset() {
    setSteps(cloneSteps(plan.steps));
    setIsModified(false);
    setInternalConflict(null);
    setInternalError(null);
  }

  async function submitDecision(requestedAction?: "approve" | "modify" | "reject") {
    if (isDisabled) return;
    const action: "approve" | "modify" | "reject" =
      requestedAction ?? (isModified ? "modify" : "approve");
    const updatedPlan: AnalysisPlan = {
      ...plan,
      steps: cloneSteps(steps),
    };
    const submission: PlanResumeSubmission = {
      action,
      plan: updatedPlan,
      steps: updatedPlan.steps,
      ...(checkpointId ? { checkpointId } : {}),
      value: {
        action,
        plan: updatedPlan,
        currentPlan: updatedPlan,
        updated_plan: updatedPlan,
        steps: updatedPlan.steps,
        ...(checkpointId ? { checkpointId } : {}),
      },
    };

    setInternalConflict(null);
    setInternalError(null);

    const handler = onResume ?? onSubmit;
    if (handler) {
      setSubmitting(true);
      try {
        await handler(submission);
      } catch (err) {
        if (
          (err instanceof StreamHttpError && err.status === 409) ||
          (err instanceof Error && /(?:409|conflict|stale)/i.test(err.message))
        ) {
          setInternalConflict(
            err instanceof Error
              ? err.message
              : "Checkpoint đã cũ hoặc có phiên xử lý khác đang hoạt động (409 Conflict).",
          );
        } else {
          setInternalError(
            err instanceof Error ? err.message : "Không thể gửi quyết định duyệt kế hoạch.",
          );
        }
      } finally {
        setSubmitting(false);
      }
      return;
    }

    const targetRunId = runId && runId.trim().length > 0 ? runId : "run-1";
    setSubmitting(true);
    try {
      const response = await fetch(`/api/runs/${encodeURIComponent(targetRunId)}/resume`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
        },
        body: JSON.stringify({
          value: submission.value,
          ...(checkpointId ? { checkpointId } : {}),
        }),
      });
      if (response.status === 409) {
        let serverDetail = "";
        try {
          const parsed: unknown = await response.json();
          if (parsed && typeof parsed === "object" && "message" in parsed) {
            const msg = (parsed as { message?: unknown }).message;
            if (typeof msg === "string" && msg.trim()) {
              serverDetail = ` ${msg.trim()}`;
            }
          }
        } catch {
          serverDetail = "";
        }
        setInternalConflict(
          `Checkpoint đã cũ hoặc phiên phân tích đang bị xung đột (HTTP 409 Conflict).${serverDetail}`,
        );
        return;
      }
      if (!response.ok) {
        setInternalError(`Không thể tiếp tục kế hoạch (HTTP ${response.status}).`);
      }
    } catch (err) {
      setInternalError(
        err instanceof Error ? err.message : "Không thể kết nối máy chủ để duyệt kế hoạch.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card
      variant="card"
      width="full"
      className="@container flex min-w-0 flex-col gap-4 rounded-2xl border border-primary/30 bg-card/85 p-4 text-sm shadow-sm"
      data-testid="plan-review-panel"
      aria-label="Kiểm duyệt kế hoạch phân tích nguyên nhân gốc rễ"
    >
      <div className="space-y-3 border-b border-border pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Tag
              variant="success"
              size="sm"
              icon={<GitBranch className="size-3" aria-hidden="true" />}
              text="Duyệt kế hoạch phân tích"
            />
            <Tag variant="neutral" size="sm" text={displayColumnLabel(plan.metricName)} />
            {plan.direction && (
              <Tag
                variant={plan.direction === "decrease" ? "danger" : "success"}
                size="sm"
                text={plan.direction === "decrease" ? "Xu hướng giảm" : "Xu hướng tăng"}
              />
            )}
            {isModified && <Tag variant="warning" size="sm" text="Đã chỉnh sửa" />}
          </div>
        </div>

        <CardHeader
          title={<span className="text-base font-semibold text-foreground">{plan.question}</span>}
          subtitle={
            <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1" data-testid="plan-review-asof">
                <Clock className="size-3.5" aria-hidden="true" />
                Dữ liệu tính đến: <strong>{formatAsOfLabel(asOf)}</strong>
              </span>
            </div>
          }
        />
      </div>

      <div
        className="grid gap-3 @xl:grid-cols-3"
        data-testid="plan-review-baseline"
      >
        <Card variant="sunk" width="full" className="flex min-w-0 flex-col gap-2">
          <span className="text-xs font-semibold text-muted-foreground">Kỳ cơ sở</span>
          <MetricIndicatorInline
            value={formatMetricValue(plan.baselineVal, plan.metricName, plan.metricType)}
            subtext={`${formatPeriodDate(plan.baselinePeriod.start)} → ${formatPeriodDate(plan.baselinePeriod.end)}`}
          />
        </Card>
        <Card variant="sunk" width="full" className="flex min-w-0 flex-col gap-2">
          <span className="text-xs font-semibold text-muted-foreground">Kỳ phân tích</span>
          <MetricIndicatorInline
            value={formatMetricValue(plan.currentVal, plan.metricName, plan.metricType)}
            subtext={`${formatPeriodDate(plan.currentPeriod.start)} → ${formatPeriodDate(plan.currentPeriod.end)}`}
          />
        </Card>
        <Card variant="sunk" width="full" className="flex min-w-0 flex-col gap-2">
          <span className="text-xs font-semibold text-muted-foreground">
            Biến động xác nhận
          </span>
          <MetricIndicatorInline
            className={plan.absDelta < 0 ? "text-destructive" : "text-primary"}
            value={`${formatSignedDelta(plan.absDelta, plan.metricName, plan.metricType)} (${relativeChange === null ? "không xác định % tương đối" : formatSignedPct(relativeChange)})`}
            subtext={`Tối đa ${plan.maxDepthLimit} cấp · Ngưỡng đóng góp ≥ ${plan.drilldownThreshold}%`}
          />
        </Card>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-foreground">
        <div className="flex flex-wrap items-center gap-2">
          <Layers className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
          <span>
            <strong>Theo phân khúc:</strong> Khu vực → Kênh bán hàng → Ngành hàng → Sản phẩm
          </span>
          <span className="text-muted-foreground">·</span>
          <span>
            <strong>Theo công thức:</strong>{" "}
            {formulaLabel === "Orders × AOV"
              ? "Số đơn hàng × Giá trị đơn trung bình (AOV)"
              : formulaLabel}
          </span>
        </div>
        <span className="font-medium tabular-nums text-muted-foreground">
          {activeStepCount} bước chạy · {skippedStepCount} bỏ qua
        </span>
      </div>

      {effectiveConflict && (
        <Callout
          variant="warning"
          role="alert"
          data-testid="plan-review-conflict"
          title="Xung đột trạng thái / Checkpoint đã cũ (409 Conflict)"
          description={effectiveConflict}
        />
      )}

      {effectiveError && !effectiveConflict && (
        <Callout
          variant="danger"
          role="alert"
          data-testid="plan-review-error"
          title="Lỗi phê duyệt kế hoạch"
          description={effectiveError}
        />
      )}

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <strong className="text-foreground">Danh sách các bước phân tích</strong>
          <span className="tabular-nums text-muted-foreground">Tổng: {steps.length} bước</span>
        </div>

        {steps.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border p-4 text-center text-muted-foreground">
            Chưa có bước phân tích nào. Thêm tiêu chí bên dưới hoặc khôi phục kế hoạch mặc định.
          </div>
        ) : (
          <ul className="m-0 list-none space-y-2 p-0" data-testid="plan-steps-list">
            {steps.map((step, index) => {
              const isSkipped = step.status === "skipped";
              const label = stepDisplayLabel(step);
              return (
                <li
                  key={step.stepId}
                  data-testid={`plan-step-row-${step.stepId}`}
                  data-step-status={step.status}
                  className={cn(
                    "flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 p-3 shadow-xs transition-all duration-200 motion-reduce:transition-none",
                    isSkipped ? "bg-muted/50 opacity-75" : "bg-background/75 hover:border-border hover:bg-card hover:shadow-sm",
                  )}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Tag
                        variant="neutral"
                        size="sm"
                        text={`#${index + 1}`}
                        styles={{ fontFamily: "var(--openui-font-code, monospace)" }}
                      />
                      <Tag
                        variant={step.axis === "formula" ? "warning" : "info"}
                        size="sm"
                        text={
                          step.axis === "formula"
                            ? "Theo công thức"
                            : "Theo phân khúc"
                        }
                      />
                      <Tag
                        variant={isSkipped ? "neutral" : "success"}
                        size="sm"
                        text={
                          isSkipped
                            ? STEP_STATUS_LABELS["skipped"]!
                            : (STEP_STATUS_LABELS[step.status] ?? step.status)
                        }
                      />
                      <span className="font-semibold text-foreground">{label}</span>
                      {step.dimensionPath.length > 0 &&
                        !(
                          step.dimensionPath.length === 1 &&
                          step.dimensionPath[0] === step.dimensionValue
                        ) && (
                          <span className="text-muted-foreground">
                            ({step.dimensionPath.join(" → ")})
                          </span>
                        )}
                    </div>
                    {step.hypothesis && (
                      <p className="m-0 text-muted-foreground">
                        {formatHypothesisText(step.hypothesis)}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    <Button
                      type="button"
                      variant="secondary"
                      size="extra-small"
                      disabled={isDisabled || index === 0}
                      onClick={() => handleMoveStep(index, -1)}
                      data-testid={`plan-step-up-${step.stepId}`}
                      aria-label={`Di chuyển bước ${label} lên`}
                    >
                      <ArrowUp className="size-3.5" aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="extra-small"
                      disabled={isDisabled || index === steps.length - 1}
                      onClick={() => handleMoveStep(index, 1)}
                      data-testid={`plan-step-down-${step.stepId}`}
                      aria-label={`Di chuyển bước ${label} xuống`}
                    >
                      <ArrowDown className="size-3.5" aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant={isSkipped ? "primary" : "secondary"}
                      size="extra-small"
                      disabled={isDisabled}
                      onClick={() => handleToggleStep(step.stepId)}
                      data-testid={`plan-step-toggle-${step.stepId}`}
                      aria-label={isSkipped ? `Kích hoạt bước ${label}` : `Bỏ qua bước ${label}`}
                      iconLeft={<SkipForward className="size-3.5" aria-hidden="true" />}
                    >
                      {isSkipped ? "Kích hoạt" : "Bỏ qua"}
                    </Button>
                    <Button
                      type="button"
                      variant="tertiary"
                      buttonType="destructive"
                      size="extra-small"
                      disabled={isDisabled}
                      onClick={() => handleRemoveStep(step.stepId)}
                      data-testid={`plan-step-remove-${step.stepId}`}
                      aria-label={`Xóa bước ${label}`}
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <Card variant="sunk" width="full" className="space-y-3">
        <form
          onSubmit={handleAddStepForm}
          className="grid gap-4 @lg:grid-cols-2 @3xl:grid-cols-4 @lg:items-end"
          aria-label="Thêm chiều phân tích tùy chỉnh"
        >
          <div className="flex min-w-0 flex-col gap-2">
            <label htmlFor={axisSelectId} className="block font-semibold text-foreground">
              Cách phân tích
            </label>
            <FilterPicker
              id={axisSelectId}
              ariaLabel="Cách phân tích"
              value={newAxis}
              disabled={isDisabled}
              options={[
                { value: "dimension", label: "Theo phân khúc" },
                {
                  value: "formula",
                  label: "Theo công thức chỉ số",
                  disabled: factorOptions.length === 0,
                },
              ]}
              onValueChange={(nextAxis) => {
                setNewAxis(nextAxis as PlanStepAxis);
                setNewParentId("");
              }}
            />
          </div>

          <div className="flex min-w-0 flex-col gap-2">
            <label htmlFor={dimInputId} className="block font-semibold text-foreground">
              Tiêu chí phân tích
            </label>
            <FilterPicker
              id={dimInputId}
              ariaLabel="Tiêu chí phân tích"
              value={selectedStep}
              disabled={isDisabled || stepOptions.length === 0}
              options={stepOptions.map((option) => ({
                value: option,
                label: DIMENSION_LABELS[option] ?? displayColumnLabel(option),
              }))}
              onValueChange={(nextDim) => {
                setNewDimension(nextDim);
                setNewParentId("");
              }}
            />
          </div>

          {newAxis === "dimension" && <div className="flex min-w-0 flex-col gap-2">
            <label htmlFor={valInputId} className="block font-semibold text-foreground">
              Giá trị phân khúc
            </label>
            <Input
              id={valInputId}
              size="small"
              value={newValue}
              required
              disabled={isDisabled}
              onChange={(event) => setNewValue(event.target.value)}
              placeholder="VD: Shopee, Miền Nam"
            />
          </div>}

          {possibleParents.length > 0 && <div className="flex min-w-0 flex-col gap-2">
            <label htmlFor={parentInputId} className="block font-semibold text-foreground">Nhánh cha</label>
            <FilterPicker
              id={parentInputId}
              ariaLabel="Nhánh cha"
              value={selectedParent?.stepId ?? ROOT_PARENT_VALUE}
              disabled={isDisabled}
              options={[
                { value: ROOT_PARENT_VALUE, label: "Cấp gốc" },
                ...possibleParents.map((parent) => ({
                  value: parent.stepId,
                  label: parent.dimensionPath.join(" → "),
                })),
              ]}
              onValueChange={(nextParent) =>
                setNewParentId(nextParent === ROOT_PARENT_VALUE ? "" : nextParent)
              }
            />
          </div>}

          <div className="flex min-w-0 flex-col gap-2">
            <Button
              type="submit"
              variant="secondary"
              size="small"
              disabled={isDisabled || !selectedStep || (newAxis === "dimension" && !newValue.trim())}
              data-testid="plan-add-step-btn"
              iconLeft={<Plus className="size-3.5" aria-hidden="true" />}
              className="w-full"
            >
              Thêm bước phân tích
            </Button>
          </div>
        </form>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="small"
            disabled={isDisabled || !isModified}
            onClick={handleReset}
            data-testid="plan-reset-btn"
            iconLeft={<RotateCcw className="size-3.5" aria-hidden="true" />}
          >
            Khôi phục mặc định
          </Button>
          <Button
            type="button"
            variant="tertiary"
            buttonType="destructive"
            size="small"
            disabled={isDisabled}
            onClick={() => void submitDecision("reject")}
            data-testid="plan-reject-btn"
            iconLeft={<XCircle className="size-3.5" aria-hidden="true" />}
          >
            Từ chối kế hoạch
          </Button>
        </div>

        <Button
          type="button"
          variant="primary"
          size="small"
          disabled={isDisabled || activeStepCount === 0}
          onClick={() => void submitDecision()}
          data-testid="plan-approve-btn"
          iconLeft={<Check className="size-4" aria-hidden="true" />}
        >
          {submitting || busy
            ? "Đang tiếp tục phân tích..."
            : isModified
              ? "Lưu chỉnh sửa & Chạy kế hoạch"
              : "Phê duyệt & Chạy kế hoạch"}
        </Button>
      </div>
    </Card>
  );
}
