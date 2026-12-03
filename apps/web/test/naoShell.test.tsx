// @vitest-environment jsdom
import type { InsightReport, SQLAnswer } from "@shared/contracts";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { App } from "@/app";

beforeAll(() => {
  if (typeof Element !== "undefined" && typeof Element.prototype.scrollTo !== "function") {
    Element.prototype.scrollTo = () => {};
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  document.documentElement.classList.remove("dark");
  document.documentElement.removeAttribute("data-openui-theme");
  document.documentElement.style.colorScheme = "";
});

interface SseFrame {
  event: string;
  runId?: string;
  threadId?: string;
  checkpointId?: string;
  node?: string;
  data?: unknown;
}

function sseResponse(frames: SseFrame[]): Response {
  const payload = frames
    .map((frame) => {
      const envelope = {
        event: frame.event,
        runId: frame.runId ?? "run-1",
        threadId: frame.threadId ?? "chat:sales_south:thread-1",
        ...(frame.checkpointId ? { checkpointId: frame.checkpointId } : {}),
        ...(frame.node ? { node: frame.node } : {}),
        data: frame.data,
      };
      return `event: ${frame.event}\ndata: ${JSON.stringify(envelope)}\n\n`;
    })
    .join("");
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function buildSampleReport(): { report: InsightReport; openuiLang: string } {
  const report: InsightReport = {
    chartType: "bar",
    chartSpec: {
      chart: "BarChart",
      labels: ["Nam", "Bac"],
      series: [{ category: "revenue", values: [5200, 2800] }],
      variant: "grouped",
    },
    chartReason: "So sánh doanh thu theo khu vực bằng biểu đồ cột.",
    insights: [
      {
        claim: "Khu vực Nam dẫn đầu với 5,200M VND.",
        derivation: "cell",
        evidence: [{ column: "revenue", rowKey: "Nam", value: 5200 }],
      },
    ],
    caveats: ["Dữ liệu tháng 10 mới ghi nhận 6 ngày."],
  };

  const openuiLang = [
    "root = Card([title, chart, notes])",
    'title = TextContent("Doanh thu theo khu vực?", "large-heavy")',
    'chart = BarChart(labels, [s1], "grouped")',
    'labels = ["Nam","Bac"]',
    's1 = Series("revenue", [5200,2800])',
    'notes = TextContent("Khu vực Nam dẫn đầu với 5,200M VND.", "default")',
  ].join("\n");

  return { report, openuiLang };
}

describe("nao-style OpenUI workspace shell", () => {
  it("toggles collapsible sidebar state and navigates across all workspace routes", async () => {
    const user = userEvent.setup();
    render(<App initialEntries={["/"]} />);

    const desktopSidebar = document.querySelector("aside[data-collapsed]");
    expect(desktopSidebar).not.toBeNull();
    expect(desktopSidebar?.getAttribute("data-collapsed")).toBe("false");
    expect(screen.getByText("Cuộc hội thoại")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Thu gọn thanh bên" }));
    expect(desktopSidebar?.getAttribute("data-collapsed")).toBe("true");
    expect(screen.queryByText("Cuộc hội thoại")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Mở rộng thanh bên" }));
    expect(desktopSidebar?.getAttribute("data-collapsed")).toBe("false");
    expect(screen.getByText("Cuộc hội thoại")).toBeInTheDocument();

    const nav = screen.getByRole("navigation", { name: "Điều hướng chính" });
    expect(within(nav).queryByRole("link", { name: /Phê duyệt/ })).not.toBeInTheDocument();

    await user.click(within(nav).getByRole("link", { name: /Cảnh báo/ }));
    expect(screen.getByRole("heading", { name: "Cảnh báo bất thường" })).toBeInTheDocument();

    await user.click(within(nav).getByRole("link", { name: /Từ điển dữ liệu/ }));
    expect(screen.getByRole("heading", { name: /Từ điển dữ liệu/i })).toBeInTheDocument();

    await user.click(within(nav).getByRole("link", { name: /Trace & Eval/ }));
    expect(screen.getByRole("heading", { name: /Trace & Đánh giá/i })).toBeInTheDocument();

    await user.click(within(nav).getByRole("link", { name: /Trợ lý phân tích/ }));
    expect(
      screen.getByRole("heading", { name: "Bạn muốn phân tích dữ liệu gì?" }),
    ).toBeInTheDocument();
  });

  it("switches theme cleanly between light and dark modes", async () => {
    const user = userEvent.setup();
    render(<App initialEntries={["/"]} />);

    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.getAttribute("data-openui-theme")).toBeNull();
    expect(document.documentElement.style.colorScheme).toBe("light");

    await user.click(screen.getByRole("button", { name: "Chuyển sang giao diện tối" }));
    await waitFor(() => {
      expect(document.documentElement.classList.contains("dark")).toBe(true);
      expect(document.documentElement.getAttribute("data-openui-theme")).toBe("dark");
      expect(document.documentElement.style.colorScheme).toBe("dark");
    });

    await user.click(screen.getByRole("button", { name: "Chuyển sang giao diện sáng" }));
    await waitFor(() => {
      expect(document.documentElement.classList.contains("dark")).toBe(false);
      expect(document.documentElement.getAttribute("data-openui-theme")).toBe("light");
      expect(document.documentElement.style.colorScheme).toBe("light");
    });
  });

  it("opens CommandMenu via keyboard shortcut and header button, filters items, navigates, and drafts starter prompts", async () => {
    const user = userEvent.setup();
    render(<App initialEntries={["/"]} />);

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Bảng lệnh nhanh")).toBeInTheDocument();

    const searchInput = within(dialog).getByLabelText("Tìm kiếm nhanh");
    await user.type(searchInput, "Từ điển");
    expect(within(dialog).getByText("Từ điển dữ liệu")).toBeInTheDocument();
    expect(within(dialog).queryByText("Cảnh báo")).not.toBeInTheDocument();

    await user.click(within(dialog).getByText("Từ điển dữ liệu"));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(screen.getByRole("heading", { name: /Từ điển dữ liệu/i })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Mở bảng lệnh" }));
    const reopenedDialog = await screen.findByRole("dialog");
    const reopenedSearch = within(reopenedDialog).getByLabelText("Tìm kiếm nhanh");
    await user.type(reopenedSearch, "trạng thái");

    const starterPrompt = "Số lượng đơn hàng theo trạng thái là bao nhiêu?";
    await user.click(within(reopenedDialog).getByText(starterPrompt));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    const questionInput = await screen.findByLabelText<HTMLTextAreaElement>("Câu hỏi");
    expect(questionInput.value).toBe(starterPrompt);
  });

  it("persists chat threads in sidebar, resets on new chat, and restores saved threads", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      sseResponse([
        {
          event: "completed",
          runId: "run-thread-1",
          threadId: "chat:sales_south:t1",
          data: { status: "ok", answerText: "Tổng cộng có 42 đơn hàng khu vực miền Nam." },
        },
      ]),
    );

    render(<App initialEntries={["/"]} />);

    const questionText = "Tổng số đơn hàng tháng 9?";
    await user.type(screen.getByLabelText("Câu hỏi"), questionText);
    await user.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));

    expect(
      await screen.findByText("Tổng cộng có 42 đơn hàng khu vực miền Nam."),
    ).toBeInTheDocument();

    const sidebar = document.querySelector("aside[data-collapsed]") as HTMLElement;
    const savedThreadButton = await within(sidebar).findByRole("button", { name: questionText });
    expect(savedThreadButton).toBeInTheDocument();

    await user.click(within(sidebar).getByRole("button", { name: /Cuộc hội thoại mới/ }));
    expect(
      await screen.findByRole("heading", { name: "Bạn muốn phân tích dữ liệu gì?" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Tổng cộng có 42 đơn hàng khu vực miền Nam.")).not.toBeInTheDocument();

    await user.click(within(sidebar).getByRole("button", { name: questionText }));
    expect(
      await screen.findByText("Tổng cộng có 42 đơn hàng khu vực miền Nam."),
    ).toBeInTheDocument();
  });

  it("opens Inspector SidePanel for a completed turn, switches across all four OpenUI tabs, and closes on Escape", async () => {
    const user = userEvent.setup();
    const { report, openuiLang } = buildSampleReport();
    const sqlText = "SELECT region, revenue FROM orders_summary";
    const previewRows = [
      { region: "Nam", revenue: 5200 },
      { region: "Bac", revenue: 2800 },
    ];
    const answer: SQLAnswer = {
      intent: { metric: "net_revenue", dimensions: ["region"], filters: [], timeRange: null },
      sql: sqlText,
      tablesUsed: ["orders"],
      citations: ["metric:net_revenue"],
      attempts: [{ attemptNo: 1, sql: sqlText, schemaRefs: [], validation: "ok", durationMs: 12 }],
      resultPreview: previewRows,
      answerText: "Khu vực Nam dẫn đầu với 5,200M VND.",
      status: "ok",
      telemetry: {
        promptTokens: 10,
        completionTokens: 20,
        embeddingTokens: 0,
        estimatedCostUsd: 0.001,
        latencyMs: 35,
      },
    };

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      sseResponse([
        {
          event: "sql_generated",
          runId: "run-insp-1",
          threadId: "chat:sales_south:insp-1",
          node: "run",
          data: { phase: "display", sql: sqlText },
        },
        {
          event: "viz",
          runId: "run-insp-1",
          threadId: "chat:sales_south:insp-1",
          node: "viz",
          data: {
            kind: "insight_report",
            title: "Doanh thu theo khu vực?",
            report,
            openuiLang,
            truncated: false,
            resultPreview: previewRows,
          },
        },
        {
          event: "completed",
          runId: "run-insp-1",
          threadId: "chat:sales_south:insp-1",
          node: "answer",
          data: {
            answer,
            toolsCalled: ["describe_table", "run_query"],
            vizSpec: { kind: "insight_report", report, openuiLang, truncated: false },
          },
        },
      ]),
    );

    render(<App initialEntries={["/"]} />);

    await user.type(screen.getByLabelText("Câu hỏi"), "Doanh thu theo khu vực?");
    await user.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));
    expect(await screen.findByTestId("insight-panel")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Mở bảng chi tiết" }));
    const sidePanel = await screen.findByTestId("workspace-side-panel");
    expect(sidePanel.textContent).toContain(sqlText);

    await user.click(within(sidePanel).getByRole("tab", { name: "Dữ liệu" }));
    expect(within(sidePanel).getByText("Xem trước dữ liệu (2/50 dòng)")).toBeInTheDocument();
    const dataTable = within(sidePanel).getByRole("table");
    expect(within(dataTable).getByText("Nam")).toBeInTheDocument();
    expect(within(dataTable).getByText("5200")).toBeInTheDocument();
    expect(within(dataTable).getByText("Bac")).toBeInTheDocument();

    await user.click(within(sidePanel).getByRole("tab", { name: "Biểu đồ" }));
    expect(within(sidePanel).getByTestId("insight-chart")).toBeInTheDocument();
    expect(
      within(sidePanel).getByText("So sánh doanh thu theo khu vực bằng biểu đồ cột."),
    ).toBeInTheDocument();

    await user.click(within(sidePanel).getByRole("tab", { name: "Nguồn & Trace" }));
    expect(within(sidePanel).getByText("runId: run-insp-1")).toBeInTheDocument();
    expect(within(sidePanel).getByText("threadId: chat:sales_south:insp-1")).toBeInTheDocument();
    expect(within(sidePanel).getByText("orders")).toBeInTheDocument();
    expect(within(sidePanel).getByText("run_query")).toBeInTheDocument();
    expect(within(sidePanel).getByText("metric:net_revenue")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("workspace-side-panel")).not.toBeInTheDocument();
    });
  });

  it("navigates Context Hub items and OpenUI tabs and triggers semantic reindex as data_admin", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ added: 3, updated: 2, skipped: 4, deleted: 1 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    render(<App initialEntries={["/dictionary"]} />);

    const detailSection = screen.getByRole("region", { name: "Chi tiết mục ngữ nghĩa" });
    expect(
      within(detailSection).getByText("Một dòng cho mỗi đơn hàng khách đặt"),
    ).toBeInTheDocument();
    expect(within(detailSection).getByText("đơn hàng")).toBeInTheDocument();

    await user.click(within(detailSection).getByRole("tab", { name: "Cấu trúc & Cột" }));
    expect(within(detailSection).getByText("order_id")).toBeInTheDocument();
    expect(within(detailSection).getByText("purchase_date")).toBeInTheDocument();

    await user.click(within(detailSection).getByRole("tab", { name: "Quy tắc truy cập" }));
    expect(within(detailSection).getByText("Tóm tắt phạm vi truy cập")).toBeInTheDocument();
    expect(
      within(detailSection).getByText(/customers\.region_group = 'Nam'/),
    ).toBeInTheDocument();

    const hubNav = screen.getByRole("complementary", { name: "Danh mục Context Hub" });
    await user.click(within(hubNav).getByRole("button", { name: /customers/ }));
    expect(
      within(detailSection).getByText("Tài khoản người mua và phân vùng địa lý"),
    ).toBeInTheDocument();
    expect(within(detailSection).getByText("Bảo vệ dữ liệu nhạy cảm (PII)")).toBeInTheDocument();

    await user.click(within(detailSection).getByRole("tab", { name: "Mô tả" }));
    expect(
      within(detailSection).getByText(/region_group làm gốc cho chính sách row_scope/),
    ).toBeInTheDocument();

    const reindexBtn = screen.getByRole("button", { name: /Re-index Changed Chunks/i });
    expect(reindexBtn).toBeDisabled();

    await user.selectOptions(screen.getByLabelText("Vai trò"), "data_admin");
    expect(reindexBtn).toBeEnabled();

    await user.click(reindexBtn);
    expect(await screen.findByText("Added: 3")).toBeInTheDocument();
    expect(screen.getByText("Updated: 2")).toBeInTheDocument();
    expect(screen.getByText("Skipped: 4")).toBeInTheDocument();
    expect(screen.getByText("Deleted: 1")).toBeInTheDocument();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/semantic/reindex",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ persona: "data_admin" }),
      }),
    );
  });

  it("approves an operation inline in chat under default mode and supports toggling YOLO mode", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        sseResponse([
          {
            event: "interrupt_waiting",
            runId: "run-hitl-1",
            threadId: "chat:sales_south:hitl-1",
            checkpointId: "cp-hitl-1",
            node: "answer",
            data: {
              action: "review_sql",
              sql: "SELECT 1",
              reason: "Cần phê duyệt truy vấn trước khi chạy.",
              checkpointId: "cp-hitl-1",
            },
          },
        ]),
      )
      .mockResolvedValueOnce(
        sseResponse([
          {
            event: "completed",
            runId: "run-hitl-1",
            threadId: "chat:sales_south:hitl-1",
            node: "answer",
            data: { status: "ok", answerText: "Đã thực thi sau khi phê duyệt." },
          },
        ]),
      )
      .mockResolvedValueOnce(
        sseResponse([
          {
            event: "completed",
            runId: "run-yolo-1",
            threadId: "chat:sales_south:hitl-1",
            node: "answer",
            data: { status: "ok", answerText: "Đã chạy tự động ở chế độ YOLO." },
          },
        ]),
      );

    render(<App initialEntries={["/"]} />);

    await user.type(screen.getByLabelText("Câu hỏi"), "Chạy kiểm tra dữ liệu?");
    await user.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));

    const panel = await screen.findByTestId("operation-approval-panel");
    expect(panel).toBeInTheDocument();
    expect(within(panel).getByText("SELECT 1")).toBeInTheDocument();
    expect(within(panel).getByText("Cần phê duyệt truy vấn trước khi chạy.")).toBeInTheDocument();
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      question: "Chạy kiểm tra dữ liệu?",
      persona: "sales_south",
      approvalMode: "default",
    });

    await user.click(screen.getByTestId("operation-approve-btn"));
    expect(await screen.findByText("Đã thực thi sau khi phê duyệt.")).toBeInTheDocument();
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/runs/run-hitl-1/resume");
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      value: "approve",
      persona: "sales_south",
      checkpointId: "cp-hitl-1",
    });

    await user.click(screen.getByRole("button", { name: "YOLO" }));
    await user.type(screen.getByLabelText("Câu hỏi"), "Chạy ngay không cần hỏi");
    await user.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));
    expect(await screen.findByText("Đã chạy tự động ở chế độ YOLO.")).toBeInTheDocument();
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toMatchObject({
      question: "Chạy ngay không cần hỏi",
      persona: "sales_south",
      approvalMode: "yolo",
    });
  });

  it("captures a completed SSE chat run and makes it inspectable in /evals", async () => {
    const user = userEvent.setup();
    const sqlText = "SELECT status, COUNT(*) AS n FROM orders GROUP BY status";

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      sseResponse([
        {
          event: "intent_parsed",
          runId: "run-trace-99",
          threadId: "chat:sales_south:trace-99",
          data: { phase: "starting" },
        },
        {
          event: "schema_retrieved",
          runId: "run-trace-99",
          threadId: "chat:sales_south:trace-99",
          node: "describe",
          data: { tables: ["orders"], tableCount: 1 },
        },
        {
          event: "sql_generated",
          runId: "run-trace-99",
          threadId: "chat:sales_south:trace-99",
          node: "run",
          data: { phase: "display", sql: sqlText },
        },
        {
          event: "completed",
          runId: "run-trace-99",
          threadId: "chat:sales_south:trace-99",
          node: "answer",
          data: {
            status: "ok",
            answerText: "Có 120 đơn đã giao.",
            tablesUsed: ["orders"],
            toolsCalled: ["describe_table", "run_query"],
          },
        },
      ]),
    );

    render(<App initialEntries={["/"]} />);

    const prompt = "Thống kê đơn hàng theo trạng thái?";
    await user.type(screen.getByLabelText("Câu hỏi"), prompt);
    await user.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));
    expect(await screen.findByText("Có 120 đơn đã giao.")).toBeInTheDocument();

    const nav = screen.getByRole("navigation", { name: "Điều hướng chính" });
    await user.click(within(nav).getByRole("link", { name: /Trace & Eval/ }));

    expect(screen.getByRole("heading", { name: /Trace & Đánh giá/i })).toBeInTheDocument();
    const table = screen.getByRole("table");
    expect(within(table).getByText("run-trace-99")).toBeInTheDocument();
    expect(within(table).getByText(prompt)).toBeInTheDocument();
    expect(within(table).getByText("completed")).toBeInTheDocument();
    expect(within(table).getByText("orders")).toBeInTheDocument();

    await user.click(within(table).getByRole("button", { name: /Xem/ }));

    expect(await screen.findByText(/runId: run-trace-99/)).toBeInTheDocument();
    expect(screen.getByText("describe_table")).toBeInTheDocument();
    expect(screen.getByText("run_query")).toBeInTheDocument();
    expect(screen.getByText("Dòng thời gian sự kiện SSE (4)")).toBeInTheDocument();
    expect(document.body.textContent).toContain(sqlText);
  });
});
