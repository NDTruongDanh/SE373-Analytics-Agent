// @vitest-environment jsdom
import type { InsightReport, SQLAnswer } from "@shared/contracts";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { focusManager, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { App } from "@/app";
import { createQueryClient } from "@/lib/queryClient";
import { DictionaryPage } from "@/pages/DictionaryPage";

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
        threadId: frame.threadId ?? "chat:thread-1",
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
    expect(within(nav).queryByRole("link", { name: /Từ điển dữ liệu/ })).not.toBeInTheDocument();
    expect(within(nav).queryByRole("link", { name: "Trợ lý phân tích" })).not.toBeInTheDocument();

    await user.click(within(nav).getByRole("link", { name: /Cảnh báo/ }));
    expect(screen.getByRole("heading", { name: "Cảnh báo bất thường" })).toBeInTheDocument();

    await user.click(within(nav).getByRole("link", { name: /Trace & Eval/ }));
    expect(screen.getByRole("heading", { name: /Trace & Đánh giá/i })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Analytics/ }));
    expect(
      screen.getByRole("heading", { name: "Bạn muốn phân tích dữ liệu gì?" }),
    ).toBeInTheDocument();
  });

  it("returns focus when mobile navigation closes", async () => {
    const user = userEvent.setup();
    render(<App initialEntries={["/"]} />);

    const trigger = screen.getByRole("button", { name: "Mở menu điều hướng" });
    trigger.focus();
    await user.keyboard("{Enter}");
    const navigation = await screen.findByRole("dialog", { name: "Menu điều hướng" });
    expect(navigation).toContainElement(document.activeElement as HTMLElement);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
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

  it("marks an invalid health response as unverified and checks again when the tab returns", async () => {
    vi.stubEnv("MODE", "development");
    let healthy = false;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      healthy ? Response.json({ ok: true }) : new Response("<!doctype html>"),
    );

    try {
      render(<App initialEntries={["/"]} />);
      const status = screen.getByRole("status");
      expect(status).toHaveTextContent("Đang kiểm tra API");
      await waitFor(() => expect(status).toHaveTextContent("Chưa xác minh được kết nối API"), {
        timeout: 3000,
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock).toHaveBeenCalledWith("/healthz", { cache: "no-store" });

      healthy = true;
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      await waitFor(() => expect(status).toHaveTextContent("API đã kết nối"));
    } finally {
      focusManager.setFocused(undefined);
      vi.unstubAllEnvs();
    }
  });

  it("filters saved conversations from the sidebar search tab without opening CommandMenu", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(
      "se373:workspace:threads:v1",
      JSON.stringify([
        {
          id: "thread-revenue",
          title: "Doanh thu theo khu vực",
          updatedAt: "2026-12-12T12:00:00.000Z",
          messageCount: 1,
          history: [{ role: "user", text: "Doanh thu theo khu vực", createdAt: "2026-12-12T12:00:00.000Z" }],
        },
        {
          id: "thread-orders",
          title: "Số lượng đơn hàng",
          updatedAt: "2026-12-12T11:00:00.000Z",
          messageCount: 1,
          history: [{ role: "user", text: "Số lượng đơn hàng", createdAt: "2026-12-12T11:00:00.000Z" }],
        },
      ]),
    );
    render(<App initialEntries={["/"]} />);

    expect(screen.queryByRole("button", { name: "Mở bảng lệnh" })).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Tìm kiếm" }));
    const searchInput = screen.getByRole("searchbox", { name: "Tìm cuộc hội thoại" });
    expect(searchInput).toHaveFocus();

    await user.type(searchInput, "doanh thu");
    expect(screen.getByRole("button", { name: "Doanh thu theo khu vực" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Số lượng đơn hàng" })).not.toBeInTheDocument();
  });

  it("orders saved conversations by their last message and leaves the order intact when opened", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem("se373:workspace:threads:v1", JSON.stringify([
      {
        id: "older",
        title: "Cuộc hội thoại cũ",
        updatedAt: "2001-12-12T12:00:00.000Z",
        messageCount: 1,
        history: [{ role: "user", text: "Cuộc hội thoại cũ", createdAt: "2001-12-02T10:00:00.000Z" }],
      },
      {
        id: "newer",
        title: "Cuộc hội thoại mới hơn",
        updatedAt: "2001-12-12T11:00:00.000Z",
        messageCount: 1,
        history: [{ role: "user", text: "Cuộc hội thoại mới hơn", createdAt: "2001-12-03T10:00:00.000Z" }],
      },
    ]));
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(sseResponse([
      { event: "completed", data: { status: "ok", answerText: "Đã trả lời câu hỏi tiếp theo." } },
    ]));

    render(<App initialEntries={["/"]} />);
    const sidebar = within(screen.getByRole("complementary"));
    const titles = () => sidebar.getAllByRole("button", { name: /^Cuộc hội thoại (cũ|mới hơn)$/ })
      .map((button) => button.textContent);
    const initialOrder = ["Cuộc hội thoại mới hơn", "Cuộc hội thoại cũ"];
    expect(titles()).toEqual(initialOrder);

    const older = sidebar.getByRole("button", { name: "Cuộc hội thoại cũ" });
    await user.click(older);
    expect(older).toHaveAttribute("aria-current", "true");
    expect(titles()).toEqual(initialOrder);

    await user.type(screen.getByLabelText("Câu hỏi"), "Câu hỏi tiếp theo");
    await user.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));
    expect(await screen.findByText("Đã trả lời câu hỏi tiếp theo.")).toBeInTheDocument();
    expect(titles()).toEqual([...initialOrder].reverse());
  });

  it("recalls sent prompts in the current thread and restores the draft at the end", async () => {
    window.localStorage.setItem("se373:workspace:threads:v1", JSON.stringify([{
      id: "thread-history",
      title: "Lịch sử câu hỏi",
      updatedAt: "2026-12-12T12:00:00.000Z",
      messageCount: 3,
      history: [
        { role: "user", text: "Câu hỏi đầu" },
        { role: "assistant", text: "Câu trả lời" },
        { role: "user", text: "Câu hỏi mới\nCó hai dòng" },
      ],
    }]));
    const user = userEvent.setup();
    render(<App initialEntries={["/"]} />);

    await user.click(screen.getByRole("button", { name: "Lịch sử câu hỏi" }));
    const composer = screen.getByLabelText<HTMLTextAreaElement>("Câu hỏi");
    await user.type(composer, "Bản nháp");
    await user.keyboard("{ArrowUp}");
    expect(composer).toHaveValue("Câu hỏi mới\nCó hai dòng");
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(composer).toHaveValue("Câu hỏi đầu");
    await user.keyboard("{ArrowDown}");
    expect(composer).toHaveValue("Câu hỏi mới\nCó hai dòng");
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(composer).toHaveValue("Bản nháp");

    fireEvent.change(composer, { target: { value: "Dòng một\nDòng hai" } });
    composer.setSelectionRange(composer.value.length, composer.value.length);
    expect(fireEvent.keyDown(composer, { key: "ArrowUp" })).toBe(true);
    expect(composer).toHaveValue("Dòng một\nDòng hai");

    await user.click(screen.getByRole("button", { name: "Cuộc hội thoại mới" }));
    const emptyComposer = screen.getByLabelText("Câu hỏi");
    fireEvent.keyDown(emptyComposer, { key: "ArrowUp" });
    expect(emptyComposer).toHaveValue("");
  });

  it("persists chat threads in sidebar, resets on new chat, and restores saved threads", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      sseResponse([
        {
          event: "completed",
          runId: "run-thread-1",
          threadId: "chat:t1",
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
          threadId: "chat:insp-1",
          node: "run",
          data: { phase: "display", sql: sqlText },
        },
        {
          event: "viz",
          runId: "run-insp-1",
          threadId: "chat:insp-1",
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
          threadId: "chat:insp-1",
          node: "answer",
          data: {
            answer,
            toolsCalled: ["describe_table", "run_query"],
            vizSpec: { kind: "insight_report", report, openuiLang, truncated: false },
          },
        },
      ]),
    );

    const app = render(<App initialEntries={["/"]} />);

    await user.type(screen.getByLabelText("Câu hỏi"), "Doanh thu theo khu vực?");
    await user.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));
    expect(await screen.findByTestId("insight-panel")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Lưu biểu đồ" }));
    expect(await screen.findByRole("button", { name: "Đã lưu biểu đồ" })).toHaveAttribute("aria-disabled", "true");

    expect(screen.queryByRole("button", { name: "Mở bảng chi tiết" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Chi tiết" }));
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
    expect(within(sidePanel).getByRole("button", { name: "Đã lưu biểu đồ" })).toHaveAttribute("aria-disabled", "true");
    expect(
      within(sidePanel).getByText("So sánh doanh thu theo khu vực bằng biểu đồ cột."),
    ).toBeInTheDocument();

    await user.click(within(sidePanel).getByRole("tab", { name: "Nguồn & Trace" }));
    expect(within(sidePanel).getByText("runId: run-insp-1")).toBeInTheDocument();
    expect(within(sidePanel).getByText("threadId: chat:insp-1")).toBeInTheDocument();
    expect(within(sidePanel).getByText("orders")).toBeInTheDocument();
    expect(within(sidePanel).getByText("run_query")).toBeInTheDocument();
    expect(within(sidePanel).getByText("metric:net_revenue")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("workspace-side-panel")).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole("link", { name: "Biểu đồ đã lưu" }));
    expect(screen.getByRole("heading", { name: "Biểu đồ đã lưu" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Xem biểu đồ" })).toHaveLength(1);
    app.unmount();

    render(<App initialEntries={["/saved-charts"]} />);
    await user.click(screen.getByRole("button", { name: "Xem biểu đồ" }));
    expect(screen.getByTestId("insight-chart")).toHaveAttribute("data-chart-type", "bar");
    expect(within(screen.getByRole("main")).getAllByText("Doanh thu theo khu vực?")).toHaveLength(1);
    expect(within(screen.getByTestId("insight-chart")).getByText("Khu vực Nam dẫn đầu với 5,200M VND.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Xóa biểu đồ Doanh thu theo khu vực?" }));
    expect(await screen.findByText(/Chưa có biểu đồ nào được lưu/)).toBeInTheDocument();
  });

  it("navigates Context Hub items and OpenUI tabs and triggers semantic reindex", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ added: 3, updated: 2, skipped: 4, deleted: 1 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    render(
      <QueryClientProvider client={createQueryClient()}>
        <DictionaryPage />
      </QueryClientProvider>,
    );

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
      within(detailSection).getByText(/SELECT \/ WITH qua role agent_ro/),
    ).toBeInTheDocument();

    const hubNav = screen.getByRole("complementary", { name: "Danh mục Context Hub" });
    await user.click(within(hubNav).getByRole("button", { name: /customers/ }));
    expect(
      within(detailSection).getByText("Tài khoản người mua và phân vùng địa lý"),
    ).toBeInTheDocument();
    expect(within(detailSection).getByText("Bảo vệ dữ liệu nhạy cảm (PII)")).toBeInTheDocument();

    await user.click(within(detailSection).getByRole("tab", { name: "Mô tả" }));
    expect(
      within(detailSection).getByText(/các cột liên hệ nhạy cảm được che hoặc từ chối/),
    ).toBeInTheDocument();

    const reindexBtn = screen.getByRole("button", { name: /Re-index Changed Chunks/i });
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
        body: JSON.stringify({}),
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
            threadId: "chat:hitl-1",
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
            threadId: "chat:hitl-1",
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
            threadId: "chat:hitl-1",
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
      approvalMode: "default",
    });

    await user.click(screen.getByTestId("operation-approve-btn"));
    expect(await screen.findByText("Đã thực thi sau khi phê duyệt.")).toBeInTheDocument();
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/runs/run-hitl-1/resume");
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      value: "approve",
      checkpointId: "cp-hitl-1",
    });

    await user.click(screen.getByRole("combobox", { name: "Chế độ phê duyệt" }));
    await user.click(screen.getByRole("option", { name: "YOLO" }));
    await user.type(screen.getByLabelText("Câu hỏi"), "Chạy ngay không cần hỏi");
    await user.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));
    expect(await screen.findByText("Đã chạy tự động ở chế độ YOLO.")).toBeInTheDocument();
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toMatchObject({
      question: "Chạy ngay không cần hỏi",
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
          threadId: "chat:trace-99",
          data: { phase: "starting" },
        },
        {
          event: "schema_retrieved",
          runId: "run-trace-99",
          threadId: "chat:trace-99",
          node: "describe",
          data: { tables: ["orders"], tableCount: 1 },
        },
        {
          event: "sql_generated",
          runId: "run-trace-99",
          threadId: "chat:trace-99",
          node: "run",
          data: { phase: "display", sql: sqlText },
        },
        {
          event: "completed",
          runId: "run-trace-99",
          threadId: "chat:trace-99",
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

  it("keeps SSE stream alive across route navigation and restores completed response when returning to /", async () => {
    const user = userEvent.setup();
    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    let aborted = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
      },
    });
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async (_url, init) => {
      init?.signal?.addEventListener("abort", () => {
        aborted = true;
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    });

    render(<App initialEntries={["/"]} />);

    await user.type(screen.getByLabelText("Câu hỏi"), "Doanh thu tháng này?");
    await user.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));

    streamController.enqueue(
      new TextEncoder().encode(
        `event: intent_parsed\ndata: ${JSON.stringify({
          event: "intent_parsed",
          runId: "run-nav-1",
          threadId: "chat:nav-1",
          data: { phase: "starting" },
        })}\n\n`,
      ),
    );

    const nav = screen.getByRole("navigation", { name: "Điều hướng chính" });
    await user.click(within(nav).getByRole("link", { name: /Cảnh báo/ }));
    expect(screen.getByRole("heading", { name: "Cảnh báo bất thường" })).toBeInTheDocument();
    expect(aborted).toBe(false);
    expect(screen.getByRole("status", { name: "Đang phản hồi" })).toBeInTheDocument();

    streamController.enqueue(
      new TextEncoder().encode(
        `event: completed\ndata: ${JSON.stringify({
          event: "completed",
          runId: "run-nav-1",
          threadId: "chat:nav-1",
          data: {
            status: "ok",
            answerText: "Doanh thu đạt 1,250M VND.",
            tablesUsed: ["orders"],
          },
        })}\n\n`,
      ),
    );
    streamController.close();

    await waitFor(() =>
      expect(screen.queryByRole("status", { name: "Đang phản hồi" })).not.toBeInTheDocument(),
    );

    await user.click(screen.getByRole("button", { name: /Analytics/ }));
    const chatRegion = await screen.findByRole("region", { name: "Cuộc trò chuyện" });
    expect(within(chatRegion).getByText("Doanh thu tháng này?")).toBeInTheDocument();
    expect(within(chatRegion).getByText("Doanh thu đạt 1,250M VND.")).toBeInTheDocument();
  });

  it("keeps SSE stream alive when returning to / mid-stream and still allows stopping", async () => {
    const user = userEvent.setup();
    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    let aborted = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
      },
    });
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async (_url, init) => {
      init?.signal?.addEventListener("abort", () => {
        aborted = true;
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    });

    render(<App initialEntries={["/"]} />);

    await user.type(screen.getByLabelText("Câu hỏi"), "Phân tích đơn hàng?");
    await user.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));

    streamController.enqueue(
      new TextEncoder().encode(
        `event: answer_delta\ndata: ${JSON.stringify({
          event: "answer_delta",
          runId: "run-nav-2",
          threadId: "chat:nav-2",
          data: { delta: "Đang tổng hợp dữ liệu..." },
        })}\n\n`,
      ),
    );
    expect(await screen.findByTestId("streaming-answer")).toHaveTextContent(
      "Đang tổng hợp dữ liệu...",
    );

    const nav = screen.getByRole("navigation", { name: "Điều hướng chính" });
    await user.click(within(nav).getByRole("link", { name: /Trace & Eval/ }));
    expect(screen.getByRole("heading", { name: /Trace & Đánh giá/i })).toBeInTheDocument();
    expect(aborted).toBe(false);

    await user.click(screen.getByRole("button", { name: /Analytics/ }));
    expect(await screen.findByTestId("streaming-answer")).toHaveTextContent(
      "Đang tổng hợp dữ liệu...",
    );

    await user.click(screen.getByRole("button", { name: "Dừng phân tích" }));
    expect(aborted).toBe(true);
    expect(await screen.findByText("Bạn đã dừng phiên phân tích.")).toBeInTheDocument();
  });

  it("restores the active conversation after a full page reload (F5)", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      sseResponse([
        {
          event: "completed",
          runId: "run-reload-1",
          threadId: "chat:reload-1",
          data: { status: "ok", answerText: "Có 350 đơn hàng hợp lệ." },
        },
      ]),
    );

    const firstRender = render(<App initialEntries={["/"]} />);
    await user.type(screen.getByLabelText("Câu hỏi"), "Tổng số đơn hợp lệ?");
    await user.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));
    expect(await screen.findByText("Có 350 đơn hàng hợp lệ.")).toBeInTheDocument();

    firstRender.unmount();

    const reloadedRender = render(<App initialEntries={["/"]} />);
    const chatRegion = await screen.findByRole("region", { name: "Cuộc trò chuyện" });
    expect(within(chatRegion).getByText("Tổng số đơn hợp lệ?")).toBeInTheDocument();
    expect(within(chatRegion).getByText("Có 350 đơn hàng hợp lệ.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Cuộc hội thoại mới" }));
    reloadedRender.unmount();

    render(<App initialEntries={["/"]} />);
    expect(
      screen.getByRole("heading", { name: "Bạn muốn phân tích dữ liệu gì?" }),
    ).toBeInTheDocument();
  });
});
