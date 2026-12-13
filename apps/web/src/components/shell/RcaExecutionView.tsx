import { Button, Callout, Card, CodeBlock, Tag } from "@openuidev/react-ui";
import type { PlanStep } from "@shared/contracts";
import { ChevronDown, ChevronRight, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import {
  formatSignedDelta,
  formatSignedPct,
  unexploredReasonLabel,
  type InspectorExecution,
} from "@/rcaPresentation";

function stepStatusTag(status: PlanStep["status"]): {
  variant: "success" | "neutral" | "danger" | "warning" | "info";
  label: string;
} {
  switch (status) {
    case "done":
      return { variant: "success", label: "done · Hoàn thành" };
    case "skipped":
      return { variant: "neutral", label: "skipped · Bỏ qua" };
    case "failed":
      return { variant: "danger", label: "failed · Lỗi" };
    case "doing":
      return { variant: "warning", label: "doing · Đang chạy" };
    case "todo":
      return { variant: "info", label: "todo · Chờ chạy" };
  }
}

export function RcaExecutionView({
  execution,
  sqlWithheld,
}: {
  execution: InspectorExecution;
  sqlWithheld?: boolean;
}) {
  const { steps, unexploredBranches, metricType, metricName, verifiedStepIds, causeEvidence } = execution;
  const [openSqlSteps, setOpenSqlSteps] = useState<string[]>([]);

  return (
    <div className="flex min-w-0 flex-col gap-4 text-sm wrap-anywhere">
      {!sqlWithheld && causeEvidence.length > 0 && (
        <section className="flex flex-col gap-2">
          <h3 className="font-semibold text-foreground">Bằng chứng theo nguyên nhân</h3>
          <ul className="flex list-none flex-col gap-2">
            {causeEvidence.map(({ stepId, label, sql }) => (
              <li key={stepId} className="min-w-0 rounded-xl border border-border bg-card p-3">
                <details>
                  <summary className="keyboard-focus cursor-pointer rounded-sm font-medium text-foreground">
                    Xem bằng chứng ({label})
                  </summary>
                  <div className="mt-2">
                    <CodeBlock language="sql" codeString={sql} />
                  </div>
                </details>
              </li>
            ))}
          </ul>
        </section>
      )}
      {steps.length > 0 && (
        <div className="space-y-2" data-testid="rca-steps-tree">
          <h3 className="font-semibold text-foreground">
            Chi tiết thực thi từng bước ({steps.length})
          </h3>
          <ul className="m-0 list-none space-y-2 p-0">
            {steps.map((step) => {
              const badge = stepStatusTag(step.status);
              const stepLabel =
                step.dimensionPath.length > 0
                  ? step.dimensionPath.join(" → ")
                  : (step.dimensionValue ?? step.dimensionOrFactor);
              const sqlOpen = openSqlSteps.includes(step.stepId);
              const exploratory = metricType === "ratio" && step.axis === "dimension" &&
                (step.parentId !== null || !verifiedStepIds.includes(step.stepId));

              return (
                <li
                  key={step.stepId}
                  data-testid={`rca-step-row-${step.stepId}`}
                  data-step-status={step.status}
                  className="space-y-2 rounded-xl border border-border bg-card p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span data-testid={`rca-step-status-${step.stepId}`}>
                        <Tag variant={badge.variant} size="sm" text={badge.label} />
                      </span>
                      <Tag variant="neutral" size="sm" text={`Tầng ${step.depth}`} />
                      <Tag variant="info" size="sm" text={step.dimensionOrFactor} />
                      <strong className="text-foreground">{stepLabel}</strong>
                    </div>
                    {step.status === "done" && (
                      <span
                        className={cn(
                          "font-semibold tabular-nums",
                          step.delta < 0 ? "text-destructive" : "text-primary",
                        )}
                      >
                        {exploratory && "Δ chỉ số trong nhánh "}
                        {formatSignedDelta(step.delta, metricName, metricType)}{" "}
                        ({exploratory ? "tham khảo" : formatSignedPct(step.contributionPct)})
                      </span>
                    )}
                  </div>

                  {step.status === "failed" && step.errorMessage && (
                    <Callout
                      variant="danger"
                      role="status"
                      title={
                        <span className="inline-flex items-center gap-2">
                          <ShieldAlert className="size-3.5" aria-hidden="true" />
                          Bước thực thi thất bại
                        </span>
                      }
                      description={`${step.errorMessage}${
                        step.retryCount > 0 ? ` (đã thử lại ${step.retryCount} lần)` : ""
                      }`}
                    />
                  )}

                  {step.hypothesis && (
                    <p className="m-0 text-muted-foreground">{step.hypothesis}</p>
                  )}

                  {step.sql && !sqlWithheld && (
                    <div className="space-y-2">
                      <Button
                        type="button"
                        variant="secondary"
                        size="extra-small"
                        aria-expanded={sqlOpen}
                        aria-controls={`rca-sql-drawer-${step.stepId}`}
                        data-testid={`rca-sql-toggle-${step.stepId}`}
                        iconLeft={
                          sqlOpen ? (
                            <ChevronDown className="size-3.5" aria-hidden="true" />
                          ) : (
                            <ChevronRight className="size-3.5" aria-hidden="true" />
                          )
                        }
                        onClick={() =>
                          setOpenSqlSteps((current) => current.includes(step.stepId)
                            ? current.filter((stepId) => stepId !== step.stepId)
                            : [...current, step.stepId])
                        }
                      >
                        {sqlOpen ? `Ẩn SQL bước ${stepLabel}` : `Xem SQL bước ${stepLabel}`}
                      </Button>
                      {sqlOpen && (
                        <div
                          id={`rca-sql-drawer-${step.stepId}`}
                          data-testid={`rca-sql-drawer-${step.stepId}`}
                        >
                          <CodeBlock language="sql" codeString={step.sql} />
                        </div>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {unexploredBranches.length > 0 && (
        <Card
          variant="sunk"
          width="full"
          className="space-y-2"
          data-testid="rca-unexplored-branches"
        >
          <h3 className="font-semibold text-foreground">
            Nhánh chưa đào sâu / Giới hạn dừng ({unexploredBranches.length})
          </h3>
          <ul className="m-0 list-disc space-y-1 pl-4 text-muted-foreground">
            {unexploredBranches.map((branch, idx) => (
              <li
                key={`${branch.dimensionOrFactor}-${branch.dimensionValue}-${idx}`}
                className="leading-relaxed"
              >
                <span className="font-medium text-foreground">
                  {branch.dimensionOrFactor}
                  {branch.dimensionValue ? ` = ${branch.dimensionValue}` : ""}
                </span>
                {": "}
                <span>{unexploredReasonLabel(branch.reason)}</span>{" "}
                <Tag
                  variant="neutral"
                  size="sm"
                  text={branch.reason}
                  styles={{
                    display: "inline-flex",
                    fontFamily: "var(--openui-font-code, monospace)",
                  }}
                />
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
