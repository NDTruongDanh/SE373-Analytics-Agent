import {
  Button,
  Callout,
  Card,
  CardHeader,
  CodeBlock,
  MetricIndicatorInline,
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
import { Activity, Code2, Eye, Layers, Terminal } from "lucide-react";
import { useMemo, useState } from "react";
import {
  useOptionalWorkspace,
  type SessionTraceEntry,
} from "@/contexts/WorkspaceContext";

function traceStatusTag(status: SessionTraceEntry["status"]): {
  variant: "success" | "warning" | "danger" | "info";
  label: string;
} {
  switch (status) {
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
  const [activeTab, setActiveTab] = useState<string>("session");
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);

  const summary = useMemo(() => {
    let completed = 0;
    let waitingOrFailed = 0;
    const uniqueTables = new Set<string>();
    for (const trace of traces) {
      if (trace.status === "completed") completed += 1;
      if (trace.status === "waiting" || trace.status === "failed") waitingOrFailed += 1;
      for (const table of trace.tablesUsed) {
        uniqueTables.add(table);
      }
    }
    return {
      total: traces.length,
      completed,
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
    <div className="mx-auto w-full max-w-6xl space-y-6 px-4 py-6 sm:px-6 lg:px-8">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-5">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <Tag
              variant="info"
              size="sm"
              className="w-fit"
              icon={<Activity className="size-3" aria-hidden="true" />}
              text="Observability · Live Session Traces"
            />
          </div>
          <h1 className="m-0 text-2xl font-semibold tracking-tight text-foreground">
            Trace &amp; Đánh giá
          </h1>
          <p className="m-0 text-sm text-muted-foreground">
            Theo dõi dấu vết thực thi trực tiếp từ luồng SSE trong phiên hiện tại, bảng dữ liệu đã
            truy cập và truy vấn SQL đề xuất đã ẩn PII.
          </p>
        </div>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card variant="card" width="full">
          <MetricIndicatorInline value={String(summary.total)} subtext="Phiên chạy (Session Runs)" />
        </Card>
        <Card variant="card" width="full">
          <MetricIndicatorInline
            value={String(summary.completed)}
            subtext="Hoàn tất (Completed)"
          />
        </Card>
        <Card variant="card" width="full">
          <MetricIndicatorInline
            value={String(summary.waitingOrFailed)}
            subtext="Chờ duyệt / Lỗi"
          />
        </Card>
        <Card variant="card" width="full">
          <MetricIndicatorInline
            value={String(summary.uniqueTablesCount)}
            subtext="Bảng đã truy cập"
          />
        </Card>
      </div>

      <Callout
        variant="info"
        title="Lưu trữ Trace & Bộ benchmark ngoại tuyến"
        description={
          <span>
            Trang này hiển thị các phiên chạy thực tế thu thập từ luồng SSE trên trình duyệt hiện
            tại. Nhật ký trace dài hạn đã che PII được lưu phía máy chủ tại{" "}
            <code>traces/*.jsonl</code> và chỉ số đánh giá chuẩn (Execution Accuracy EX, độ trễ, chi
            phí) được chạy bằng <code>pnpm eval</code>.
          </span>
        }
      />

      <Card variant="card" width="full" className="space-y-4 text-xs">
        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList>
            <TabsTrigger value="session" text="Phiên hiện tại" />
            <TabsTrigger value="detail" text="Chi tiết Trace" />
          </TabsList>

          <TabsContent value="session" className="pt-4">
            {traces.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border py-12 text-center text-muted-foreground">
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
              <div className="overflow-hidden rounded-lg border border-border bg-card">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Run ID</TableHead>
                      <TableHead>Vai trò</TableHead>
                      <TableHead>Câu hỏi</TableHead>
                      <TableHead>Trạng thái</TableHead>
                      <TableHead>Bảng sử dụng</TableHead>
                      <TableHead align="right">Số bước</TableHead>
                      <TableHead align="right">Chi tiết</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {traces.map((trace) => {
                      const badge = traceStatusTag(trace.status);
                      return (
                        <TableRow key={trace.runId}>
                          <TableCell className="font-mono text-[11px] text-foreground">
                            {trace.runId}
                          </TableCell>
                          <TableCell>
                            <Tag variant="neutral" size="sm" text={trace.persona} />
                          </TableCell>
                          <TableCell className="max-w-xs truncate font-medium text-foreground">
                            {trace.question}
                          </TableCell>
                          <TableCell>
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
                          <TableCell align="right" className="tabular-nums">
                            {trace.steps.length}
                          </TableCell>
                          <TableCell align="right">
                            <Button
                              type="button"
                              variant="secondary"
                              size="extra-small"
                              iconLeft={<Eye className="size-3" aria-hidden="true" />}
                              onClick={() => inspectTrace(trace.runId)}
                            >
                              Xem
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </TabsContent>

          <TabsContent value="detail" className="space-y-4 pt-4">
            {!selectedTrace ? (
              <p className="m-0 py-8 text-center text-muted-foreground">
                Chưa có trace nào để hiển thị chi tiết.
              </p>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
                  <CardHeader
                    icon={<Layers className="size-4 text-primary" aria-hidden="true" />}
                    title={
                      <span className="text-sm font-semibold text-foreground">
                        {selectedTrace.question}
                      </span>
                    }
                    subtitle={
                      <span className="font-mono text-[11px] text-muted-foreground">
                        runId: {selectedTrace.runId}
                        {selectedTrace.threadId ? ` · threadId: ${selectedTrace.threadId}` : ""} ·
                        bắt đầu: {selectedTrace.startedAt}
                      </span>
                    }
                  />
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Tag
                      variant={traceStatusTag(selectedTrace.status).variant}
                      size="sm"
                      text={traceStatusTag(selectedTrace.status).label}
                    />
                    <Tag variant="neutral" size="sm" text={selectedTrace.persona} />
                  </div>
                </div>

                {traces.length > 1 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-muted-foreground">Chọn phiên chạy:</span>
                    {traces.map((trace) => (
                      <Button
                        key={trace.runId}
                        type="button"
                        variant={trace.runId === selectedTrace.runId ? "primary" : "secondary"}
                        size="extra-small"
                        onClick={() => setSelectedRunId(trace.runId)}
                      >
                        {trace.runId}
                      </Button>
                    ))}
                  </div>
                )}

                {selectedTrace.errorCode && (
                  <Callout
                    variant="danger"
                    title="Mã lỗi ghi nhận"
                    description={selectedTrace.errorCode}
                  />
                )}

                <div className="flex flex-wrap gap-4">
                  <div className="space-y-1">
                    <span className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                      Bảng đã truy cập
                    </span>
                    <div className="flex flex-wrap gap-1.5">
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
                    <span className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                      Công cụ đã gọi (Tools)
                    </span>
                    <div className="flex flex-wrap gap-1.5">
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
                  <span className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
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
                  <div className="space-y-1.5">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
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
