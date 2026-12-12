import {
  Callout,
  CodeBlock,
  IconButton,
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
import { BarChart3, Code2, Database, FileSearch, ListChecks, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { useLocation } from "react-router";
import { InsightChart } from "@/charts";
import { RcaExecutionView } from "@/components/shell/RcaExecutionView";
import { useWorkspace, type InspectorTab } from "@/contexts/WorkspaceContext";
import { clampSidePanelWidth } from "@/stores/threadStore";

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value;
  return JSON.stringify(value) ?? String(value);
}

export function SidePanel() {
  const {
    sidePanelOpen,
    sidePanelWidth,
    setSidePanelWidth,
    inspectorTab,
    setInspectorTab,
    inspectorPayload,
    closeInspector,
  } = useWorkspace();

  const location = useLocation();
  const prevPathnameRef = useRef(location.pathname);
  const draggingRef = useRef(false);

  useEffect(() => {
    if (prevPathnameRef.current !== location.pathname) {
      prevPathnameRef.current = location.pathname;
      if (sidePanelOpen) {
        closeInspector();
      }
    }
  }, [closeInspector, location.pathname, sidePanelOpen]);

  useEffect(() => {
    if (!sidePanelOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        closeInspector();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeInspector, sidePanelOpen]);

  useEffect(() => {
    function onMouseMove(event: MouseEvent) {
      if (!draggingRef.current) return;
      const desired = window.innerWidth - event.clientX;
      setSidePanelWidth(clampSidePanelWidth(desired, window.innerWidth));
    }
    function onMouseUp() {
      draggingRef.current = false;
    }
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [setSidePanelWidth]);

  if (!sidePanelOpen || !inspectorPayload) {
    return null;
  }

  const rows = inspectorPayload.resultPreview ?? [];
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];

  return (
    <div
      data-testid="workspace-side-panel"
      className="fixed inset-0 z-40 flex bg-background/80 backdrop-blur-[1px] md:static md:inset-auto md:z-auto md:bg-transparent md:backdrop-blur-none"
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Thay đổi độ rộng bảng chi tiết"
        onMouseDown={(event) => {
          event.preventDefault();
          draggingRef.current = true;
        }}
        className="hidden w-1.5 shrink-0 cursor-ew-resize items-center justify-center transition-colors hover:bg-primary/20 md:flex"
      >
        <span className="h-10 w-0.5 rounded-full bg-border" aria-hidden="true" />
      </div>

      <aside
        style={{ width: undefined }}
        className="flex h-full w-full flex-col overflow-hidden bg-panel md:my-2 md:mr-2 md:h-auto md:rounded-l-3xl md:rounded-r-2xl md:border md:border-border md:shadow-lg"
      >
        <div
          className="flex h-full flex-col"
          style={{ width: typeof window !== "undefined" && window.innerWidth >= 768 ? sidePanelWidth : undefined }}
        >
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-5 py-3.5">
            <div className="min-w-0">
              <div className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">
                Inspector
              </div>
              <h2 className="truncate font-display text-sm font-semibold text-foreground">
                {inspectorPayload.title}
              </h2>
            </div>
            <IconButton
              variant="tertiary"
              size="small"
              shape="circle"
              aria-label="Đóng bảng chi tiết"
              onClick={closeInspector}
              icon={<X className="size-4" aria-hidden="true" />}
            />
          </div>

          <div className="flex min-h-0 flex-1 flex-col px-5 py-3">
            <Tabs
              value={inspectorTab}
              onValueChange={(value) => setInspectorTab(value as InspectorTab)}
              className="flex min-h-0 flex-1 flex-col"
            >
              <TabsList variant="iconTitle" className="shrink-0 flex-wrap">
                <TabsTrigger
                  value="sql"
                  text="SQL"
                  icon={<Code2 className="size-3.5" aria-hidden="true" />}
                />
                <TabsTrigger
                  value="data"
                  text="Dữ liệu"
                  icon={<Database className="size-3.5" aria-hidden="true" />}
                />
                <TabsTrigger
                  value="chart"
                  text="Biểu đồ"
                  icon={<BarChart3 className="size-3.5" aria-hidden="true" />}
                />
                <TabsTrigger
                  value="sources"
                  text="Nguồn & Trace"
                  icon={<FileSearch className="size-3.5" aria-hidden="true" />}
                />
                {inspectorPayload.execution && (
                  <TabsTrigger
                    value="execution"
                    text="Thực thi"
                    icon={<ListChecks className="size-3.5" aria-hidden="true" />}
                  />
                )}
              </TabsList>

              {inspectorPayload.execution && (
                <TabsContent value="execution" className="nao-scrollbar mt-3 min-h-0 flex-1 overflow-y-auto">
                  <RcaExecutionView
                    key={inspectorPayload.turnId}
                    execution={inspectorPayload.execution}
                    sqlWithheld={inspectorPayload.sqlWithheld}
                  />
                </TabsContent>
              )}

              <TabsContent value="sql" className="nao-scrollbar mt-3 min-h-0 flex-1 space-y-3 overflow-y-auto">
                {inspectorPayload.sqlWithheld ? (
                  <Callout
                    variant="warning"
                    title="SQL đã được ẩn"
                    description="Không hiển thị SQL vì có thể chứa giá trị nhạy cảm hoặc nằm ngoài phạm vi demo được hỗ trợ."
                  />
                ) : inspectorPayload.sql ? (
                  <>
                    <CodeBlock language="sql" codeString={inspectorPayload.sql} />
                    {inspectorPayload.sqlProposalNote && (
                      <Callout
                        variant="info"
                        title="Ghi chú truy vấn"
                        description={inspectorPayload.sqlProposalNote}
                      />
                    )}
                  </>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Chưa có câu lệnh SQL cho lượt phân tích này.
                  </p>
                )}
              </TabsContent>

              <TabsContent value="data" className="nao-scrollbar mt-3 min-h-0 flex-1 space-y-3 overflow-y-auto">
                {inspectorPayload.previewWithheld ? (
                  <Callout
                    variant="warning"
                    title="Dữ liệu xem trước đã được ẩn"
                    description="Dữ liệu xem trước đã được ẩn vì không thể hiển thị an toàn."
                  />
                ) : rows.length > 0 ? (
                  <>
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <span>Xem trước dữ liệu ({rows.length}/50 dòng)</span>
                      {inspectorPayload.resultTruncated && (
                        <Tag text="Đã cắt bớt" size="sm" variant="warning" />
                      )}
                    </div>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          {columns.map((column) => (
                            <TableHead key={column}>{column}</TableHead>
                          ))}
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {rows.slice(0, 50).map((row, rowIndex) => (
                          <TableRow key={rowIndex}>
                            {columns.map((column) => (
                              <TableCell key={column}>{formatCellValue(row[column])}</TableCell>
                            ))}
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                    {inspectorPayload.resultTruncated && (
                      <Callout
                        variant="info"
                        title="Kết quả đã được giới hạn"
                        description="Chỉ hiển thị tối đa 50 dòng xem trước để đảm bảo hiệu năng và an toàn dữ liệu."
                      />
                    )}
                  </>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Không có dòng dữ liệu xem trước cho lượt phân tích này.
                  </p>
                )}
              </TabsContent>

              <TabsContent value="chart" className="nao-scrollbar mt-3 min-h-0 flex-1 space-y-3 overflow-y-auto">
                {inspectorPayload.viz ? (
                  <>
                    <InsightChart
                      title={inspectorPayload.viz.title}
                      report={inspectorPayload.viz.report}
                      lang={inspectorPayload.viz.openuiLang}
                      streaming={false}
                    />
                    {inspectorPayload.viz.report.chartReason && (
                      <Callout
                        variant="neutral"
                        title="Lý do chọn biểu đồ"
                        description={inspectorPayload.viz.report.chartReason}
                      />
                    )}
                  </>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Lượt phân tích này chưa có biểu đồ đi kèm.
                  </p>
                )}
              </TabsContent>

              <TabsContent value="sources" className="nao-scrollbar mt-3 min-h-0 flex-1 space-y-4 overflow-y-auto">
                {(inspectorPayload.runId || inspectorPayload.threadId) && (
                  <div className="space-y-1 rounded-xl border border-border bg-card p-3 text-xs">
                    <div className="font-medium text-foreground">Định danh phiên</div>
                    {inspectorPayload.runId && (
                      <div className="font-mono text-[11px] text-muted-foreground">
                        runId: {inspectorPayload.runId}
                      </div>
                    )}
                    {inspectorPayload.threadId && (
                      <div className="font-mono text-[11px] text-muted-foreground">
                        threadId: {inspectorPayload.threadId}
                      </div>
                    )}
                  </div>
                )}

                <div className="space-y-2">
                  <div className="text-xs font-medium text-foreground">Bảng đã sử dụng</div>
                  {inspectorPayload.tablesUsed.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {inspectorPayload.tablesUsed.map((table) => (
                        <Tag key={table} text={table} size="sm" variant="neutral" />
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">Chưa ghi nhận bảng dữ liệu.</p>
                  )}
                </div>

                {inspectorPayload.toolsCalled && inspectorPayload.toolsCalled.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-medium text-foreground">Công cụ MCP đã gọi</div>
                    <div className="flex flex-wrap gap-1.5">
                      {inspectorPayload.toolsCalled.map((tool, index) => (
                        <Tag key={`${tool}-${index}`} text={tool} size="sm" variant="info" />
                      ))}
                    </div>
                  </div>
                )}

                <div className="space-y-2">
                  <div className="text-xs font-medium text-foreground">Nguồn tham chiếu</div>
                  {inspectorPayload.citations.length > 0 ? (
                    <ul className="space-y-2">
                      {inspectorPayload.citations.map((citation, index) => (
                        <li
                          key={`${citation.source}-${index}`}
                          className="rounded-xl border border-border bg-card p-3 text-xs"
                        >
                          <div className="font-mono font-medium text-foreground">
                            {citation.title ?? citation.source}
                          </div>
                          {citation.title && (
                            <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                              {citation.source}
                            </div>
                          )}
                          {citation.snippet && (
                            <p className="mt-1.5 text-muted-foreground">{citation.snippet}</p>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-xs text-muted-foreground">Không có nguồn tham chiếu.</p>
                  )}
                </div>
              </TabsContent>
            </Tabs>
          </div>
        </div>
      </aside>
    </div>
  );
}
