import {
  Button,
  Callout,
  Card,
  CodeBlock,
  Steps,
  StepsItem,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Tag,
} from "@openuidev/react-ui";
import { Code2, Eye, Terminal, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  useOptionalWorkspace,
  type SessionTraceEntry,
} from "@/contexts/WorkspaceContext";

type TagVariant = "success" | "warning" | "danger" | "info";

const OUTCOME_TAGS: Record<NonNullable<SessionTraceEntry["outcome"]>, TagVariant> = {
  ok: "success",
  no_data: "info",
  restricted: "danger",
  cannot_answer: "warning",
  needs_clarification: "warning",
  false_premise: "warning",
  error: "danger",
};

const BLOCKED_OUTCOMES = new Set<SessionTraceEntry["outcome"]>([
  "restricted",
  "cannot_answer",
  "false_premise",
]);

// A finished stream only means the run ended; the agent's own answer status says whether it was blocked.
function traceStatusTag(trace: SessionTraceEntry): { variant: TagVariant; label: string } {
  if (trace.status === "completed" && trace.outcome) {
    return { variant: OUTCOME_TAGS[trace.outcome], label: trace.outcome };
  }
  switch (trace.status) {
    case "completed":
      return { variant: "success", label: "completed" };
    case "waiting":
      return { variant: "warning", label: "waiting" };
    case "failed":
      return { variant: "danger", label: "failed" };
    case "streaming":
      return { variant: "info", label: "streaming" };
  }
}

export function EvalTracesPage() {
  const workspace = useOptionalWorkspace();
  const traces = workspace?.sessionTraces ?? [];
  const clearSessionTraces = workspace?.clearSessionTraces;
  const [activeTab, setActiveTab] = useState<string>("session");
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);

  const summary = useMemo(() => {
    let completed = 0;
    let blocked = 0;
    let waitingOrFailed = 0;
    const uniqueTables = new Set<string>();
    for (const trace of traces) {
      if (trace.status === "completed" && BLOCKED_OUTCOMES.has(trace.outcome)) blocked += 1;
      else if (trace.status === "completed" && trace.outcome === "error") waitingOrFailed += 1;
      else if (trace.status === "completed") completed += 1;
      if (trace.status === "waiting" || trace.status === "failed") waitingOrFailed += 1;
      for (const table of trace.tablesUsed) {
        uniqueTables.add(table);
      }
    }
    return {
      total: traces.length,
      completed,
      blocked,
      waitingOrFailed,
      uniqueTablesCount: uniqueTables.size,
    };
  }, [traces]);

  const selectedTrace =
    traces.find((t) => t.runId === selectedRunId) ?? traces[0] ?? null;

  function inspectTrace(runId: string) {
    setSelectedRunId(runId);
    setActiveTab("detail");
  }

  return (
    <div className="workspace-page">
      <header className="workspace-page-header flex-col items-stretch gap-2">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h1 className="workspace-page-title">
            Trace &amp; Đánh giá
          </h1>
          {traces.length > 0 && clearSessionTraces && (
            <Button
              variant="secondary"
              size="small"
              onClick={() => {
                clearSessionTraces();
                setSelectedRunId(null);
              }}
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
              Xóa lịch sử trace
            </Button>
          )}
        </div>
        <p className="m-0 max-w-[72ch] text-base text-muted-foreground">
          Theo dõi dấu vết thực thi trực tiếp từ luồng SSE (được lưu cục bộ qua các lần tải lại
          trang), bảng dữ liệu đã truy cập và truy vấn SQL đề xuất đã ẩn PII.
        </p>
      </header>

      <div className="grid gap-3 @md:grid-cols-2 @3xl:grid-cols-5 @3xl:gap-4">
        <div className="flex items-center gap-3 rounded-xl border border-info/30 bg-info-surface/40 px-4 py-3">
          <span className="text-lg font-bold text-info tabular-nums">{summary.total}</span>
          <span className="text-xs font-medium text-foreground/85">Phiên chạy</span>
        </div>
        <div className="flex items-center gap-3 rounded-xl border border-success/35 bg-success-surface/40 px-4 py-3">
          <span className="text-lg font-bold text-success tabular-nums">{summary.completed}</span>
          <span className="text-xs font-medium text-success">Hoàn tất</span>
        </div>
        <div className="flex items-center gap-3 rounded-xl border border-destructive/40 bg-destructive-surface/50 px-4 py-3">
          <span className="text-lg font-bold text-destructive tabular-nums">{summary.blocked}</span>
          <span className="text-xs font-medium text-destructive">Bị chặn / Từ chối</span>
        </div>
        <div className="flex items-center gap-3 rounded-xl border border-warning/40 bg-warning-surface/50 px-4 py-3">
          <span className="text-lg font-bold text-warning tabular-nums">{summary.waitingOrFailed}</span>
          <span className="text-xs font-medium text-warning">Chờ duyệt / Lỗi</span>
        </div>
        <div className="flex items-center gap-3 rounded-xl border border-primary/30 bg-accent/40 px-4 py-3">
          <span className="text-lg font-bold text-primary tabular-nums">{summary.uniqueTablesCount}</span>
          <span className="text-xs font-medium text-foreground/85">Bảng đã truy cập</span>
        </div>
      </div>

      <Card variant="card" width="full" className="workspace-card text-sm">
        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList className="keyboard-focus">
            <TabsTrigger value="session" text="Danh sách phiên" />
            <TabsTrigger value="detail" text="Chi tiết Trace" />
          </TabsList>

          <TabsContent value="session" className="keyboard-focus">
            {traces.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border px-4 py-8 text-center text-muted-foreground">
                <Terminal className="size-5 text-primary" aria-hidden="true" />
                <p className="m-0 text-sm font-medium text-foreground">
                  Chưa có trace nào trong phiên làm việc này
                </p>
                <p className="m-0 max-w-md text-xs text-muted-foreground">
                  Hãy gửi một câu hỏi ở màn hình Trợ lý phân tích để ghi nhận chuỗi sự kiện SSE, bảng
                  truy cập và SQL theo thời gian thực.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-36 whitespace-nowrap">Run ID</TableHead>
                      <TableHead>Câu hỏi</TableHead>
                      <TableHead className="whitespace-nowrap">Trạng thái</TableHead>
                      <TableHead>Bảng sử dụng</TableHead>
                      <TableHead align="right" className="whitespace-nowrap">
                        Số bước
                      </TableHead>
                      <TableHead align="center" className="whitespace-nowrap">
                        <div className="flex justify-center">Chi tiết</div>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {traces.map((trace) => {
                      const badge = traceStatusTag(trace);
                      return (
                        <TableRow key={trace.runId}>
                          <TableCell
                            title={trace.runId}
                            className="max-w-36 truncate font-mono text-xs text-foreground"
                          >
                            {trace.runId}
                          </TableCell>
                          <TableCell className="max-w-xs truncate font-medium text-foreground">
                            {trace.question}
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            <Tag variant={badge.variant} size="sm" text={badge.label} />
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-wrap gap-1">
                              {trace.tablesUsed.length > 0 ? (
                                trace.tablesUsed.map((table) => (
                                  <Tag key={table} variant="neutral" size="sm" text={table} />
                                ))
                              ) : (
                                <span className="text-muted-foreground">—</span>
                              )}
                            </div>
                          </TableCell>
                          <TableCell align="right" className="whitespace-nowrap tabular-nums">
                            {trace.steps.length}
                          </TableCell>
                          <TableCell align="center" className="whitespace-nowrap">
                            <div className="flex justify-center">
                              <Button
                                type="button"
                                variant="secondary"
                                size="extra-small"
                                iconLeft={<Eye className="size-3" aria-hidden="true" />}
                                onClick={() => inspectTrace(trace.runId)}
                              >
                                Xem
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </TabsContent>

          <TabsContent value="detail" className="keyboard-focus space-y-4">
            {!selectedTrace ? (
              <p className="m-0 py-8 text-center text-muted-foreground">
                Chưa có trace nào để hiển thị chi tiết.
              </p>
            ) : (
              <div className="space-y-4">
                {traces.length > 1 && (
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="text-muted-foreground">Chọn phiên chạy:</span>
                    <Select value={selectedTrace.runId} onValueChange={setSelectedRunId}>
                      <SelectTrigger
                        aria-label="Chọn phiên chạy"
                        className="min-h-11 w-full max-w-sm font-mono text-xs"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {traces.map((trace) => (
                          <SelectItem key={trace.runId} value={trace.runId} className="font-mono text-xs">
                            {trace.runId}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                {selectedTrace.outcome && BLOCKED_OUTCOMES.has(selectedTrace.outcome) && (
                  <Callout
                    variant="warning"
                    title="Yêu cầu bị chặn"
                    description={`Trợ lý đã từ chối yêu cầu này (trạng thái: ${selectedTrace.outcome}).`}
                  />
                )}

                {selectedTrace.errorCode && (
                  <Callout
                    variant="danger"
                    title="Mã lỗi ghi nhận"
                    description={selectedTrace.errorCode}
                  />
                )}

                <div className="flex flex-col gap-4">
                  <div className="space-y-1">
                    <span className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Bảng đã truy cập
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {selectedTrace.tablesUsed.length > 0 ? (
                        selectedTrace.tablesUsed.map((table) => (
                          <Tag key={table} variant="info" size="sm" text={table} />
                        ))
                      ) : (
                        <span className="text-muted-foreground">Không có dữ liệu bảng.</span>
                      )}
                    </div>
                  </div>

                  <div className="space-y-1">
                    <span className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Công cụ đã gọi
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {selectedTrace.toolsCalled.length > 0 ? (
                        selectedTrace.toolsCalled.map((tool) => (
                          <Tag key={tool} variant="neutral" size="sm" text={tool} />
                        ))
                      ) : (
                        <span className="text-muted-foreground">Chưa ghi nhận công cụ.</span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="space-y-2">
                  <span className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Dòng thời gian sự kiện SSE ({selectedTrace.steps.length})
                  </span>
                  {selectedTrace.steps.length > 0 ? (
                    <Steps>
                      {selectedTrace.steps.map((step, index) => (
                        <StepsItem
                          key={`${step.event}-${step.timestamp}-${index}`}
                          title={`${step.event} · ${step.timestamp}`}
                          details={step.label}
                        />
                      ))}
                    </Steps>
                  ) : (
                    <p className="m-0 text-muted-foreground">Chưa có sự kiện nào được ghi nhận.</p>
                  )}
                </div>

                {selectedTrace.sql && (
                  <div className="space-y-2">
                    <span className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      <Code2 className="size-3.5 text-primary" aria-hidden="true" />
                      SQL ghi nhận
                    </span>
                    <CodeBlock language="sql" codeString={selectedTrace.sql} />
                  </div>
                )}
              </div>
            )}
          </TabsContent>
        </Tabs>
      </Card>
    </div>
  );
}
