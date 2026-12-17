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
import { useEffect, useRef, type CSSProperties } from "react";
import { useLocation } from "react-router";
import { InsightChart } from "@/charts";
import { CitationLink } from "@/components/CitationLink";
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
  const panelRef = useRef<HTMLElement>(null);
  const dragStart = useRef<{ x: number; width: number } | null>(null);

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
      if (!dragStart.current) return;
      const desired = dragStart.current.width + dragStart.current.x - event.clientX;
      setSidePanelWidth(clampSidePanelWidth(desired, window.innerWidth));
    }
    function onMouseUp() {
      dragStart.current = null;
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
      className="fixed inset-0 z-40 flex bg-background/80 backdrop-blur-[1px] lg:static lg:max-w-[calc(100%-20rem)] lg:shrink-0 lg:inset-auto lg:z-auto lg:bg-transparent lg:backdrop-blur-none"
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Thay đổi độ rộng bảng chi tiết"
        onMouseDown={(event) => {
          event.preventDefault();
          const width = panelRef.current?.getBoundingClientRect().width;
          if (width) dragStart.current = { x: event.clientX, width };
        }}
        className="hidden w-2 shrink-0 cursor-ew-resize items-center justify-center transition-colors hover:bg-primary/20 lg:flex"
      >
        <span className="h-10 w-0.5 rounded-full bg-border" aria-hidden="true" />
      </div>

      <aside
        ref={panelRef}
        aria-label="Bảng chi tiết"
        style={{ "--inspector-width": sidePanelWidth + "px" } as CSSProperties}
        className="flex h-full w-full flex-col overflow-hidden bg-panel lg:my-2 lg:me-2 lg:h-auto lg:w-(--inspector-width) lg:rounded-l-3xl lg:rounded-r-2xl lg:border lg:border-border lg:shadow-lg"
      >
        <div
          className="flex h-full min-w-0 flex-col"
        >
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-3">
            <div className="flex min-w-0 flex-col gap-1">
              <div className="text-xs font-medium text-muted-foreground">
                Chi tiết phân tích
              </div>
              <h2 className="wrap-anywhere font-display text-base font-semibold text-foreground">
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

          <div className="flex min-h-0 min-w-0 flex-1 flex-col px-4 py-3">
            <Tabs
              value={inspectorTab}
              onValueChange={(value) => setInspectorTab(value as InspectorTab)}
              className="flex min-h-0 min-w-0 flex-1 flex-col"
            >
              <TabsList variant="iconTitle" className="shrink-0 flex-nowrap">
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
                <TabsContent value="execution" className="nao-scrollbar min-h-0 flex-1 overflow-y-auto">
                  <RcaExecutionView
                    key={inspectorPayload.turnId}
                    execution={inspectorPayload.execution}
                    sqlWithheld={inspectorPayload.sqlWithheld}
                  />
                </TabsContent>
              )}

              <TabsContent value="sql" className="nao-scrollbar min-h-0 flex-1 space-y-3 overflow-y-auto">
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

              <TabsContent value="data" className="nao-scrollbar min-h-0 flex-1 space-y-3 overflow-y-auto">
                {inspectorPayload.previewWithheld ? (
                  <Callout
                    variant="warning"
                    title="Dữ liệu xem trước đã được ẩn"
                    description="Dữ liệu xem trước đã được ẩn vì không thể hiển thị an toàn."
                  />
                ) : rows.length > 0 ? (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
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

              <TabsContent value="chart" className="nao-scrollbar min-h-0 flex-1 space-y-3 overflow-y-auto">
                {inspectorPayload.viz ? (
                  <>
                    <InsightChart
                      title={inspectorPayload.viz.title}
                      report={inspectorPayload.viz.report}
                      lang={inspectorPayload.viz.openuiLang}
                      streaming={false}
                      saveable={!inspectorPayload.viz.streaming}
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

              <TabsContent value="sources" className="nao-scrollbar min-h-0 flex-1 space-y-4 overflow-y-auto">
                {(inspectorPayload.runId || inspectorPayload.threadId) && (
                  <div className="flex min-w-0 flex-col gap-1 rounded-xl border border-border bg-card p-3 text-sm wrap-anywhere">
                    <div className="font-medium text-foreground">Định danh phiên</div>
                    {inspectorPayload.runId && (
                      <div className="font-mono text-xs wrap-anywhere text-muted-foreground">
                        runId: {inspectorPayload.runId}
                      </div>
                    )}
                    {inspectorPayload.threadId && (
                      <div className="font-mono text-xs wrap-anywhere text-muted-foreground">
                        threadId: {inspectorPayload.threadId}
                      </div>
                    )}
                  </div>
                )}

                <div className="space-y-2">
                  <div className="text-xs font-medium text-foreground">Bảng đã sử dụng</div>
                  {inspectorPayload.tablesUsed.length > 0 ? (
                    <div className="flex flex-wrap gap-2">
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
                    <div className="flex flex-wrap gap-2">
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
                        <li key={`${citation.source}-${index}`}>
                          <CitationLink
                            chunkId={citation.source}
                            className="keyboard-focus flex min-w-0 flex-col gap-1 rounded-xl border border-border bg-card p-3 text-sm wrap-anywhere transition-colors hover:border-primary/50 hover:bg-accent/50"
                          >
                            <div className="font-mono font-medium text-foreground">
                              {citation.title ?? citation.source}
                            </div>
                            {citation.title && (
                              <div className="font-mono text-xs wrap-anywhere text-muted-foreground">
                                {citation.source}
                              </div>
                            )}
                            {citation.snippet && (
                              <p className="text-muted-foreground">{citation.snippet}</p>
                            )}
                          </CitationLink>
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
