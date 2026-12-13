// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { SQLAnswer } from "@shared/contracts";
import { App } from "../src/app.js";
import { ResultDrawer } from "../src/drawer.js";

afterEach(() => { cleanup(); vi.restoreAllMocks(); window.localStorage.clear(); });

function sse(event: string, data: unknown): Response {
  const envelope = { event, runId: "run-1", threadId: "chat:thread-1", data };
  return new Response(`event: ${event}\ndata: ${JSON.stringify(envelope)}\n\n`, { headers: { "content-type": "text/event-stream" } });
}

describe("chat interface", () => {
  it("streams and completes an answer without showing the progress accordion", async () => {
    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({ start(controller) { streamController = controller; } });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(stream, { headers: { "content-type": "text/event-stream" } }));
    render(<App />);
    fireEvent.change(screen.getByLabelText("Câu hỏi"), { target: { value: "Số đơn?" } });
    fireEvent.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));
    const event = { event: "intent_parsed", runId: "run-1", threadId: "thread-1", data: { phase: "starting" } };
    streamController.enqueue(new TextEncoder().encode(`event: intent_parsed\ndata: ${JSON.stringify(event)}\n\n`));
    const delta = { ...event, event: "answer_delta", data: { delta: "Đang trả lời" } };
    streamController.enqueue(new TextEncoder().encode(`event: answer_delta\ndata: ${JSON.stringify(delta)}\n\n`));
    expect(await screen.findByTestId("streaming-answer")).toHaveTextContent("Đang trả lời");
    expect(screen.queryByText(/tiến trình phân tích/i)).not.toBeInTheDocument();
    const completed = { ...event, event: "completed", data: { answerText: "Xong" } };
    streamController.enqueue(new TextEncoder().encode(`event: completed\ndata: ${JSON.stringify(completed)}\n\n`));
    streamController.close();
    expect(await screen.findByText("Xong")).toBeTruthy();
    expect(screen.queryByText(/tiến trình (phân tích|lượt này)/i)).not.toBeInTheDocument();
  });

  it("shows the available SQL proposal while the response is still streaming", async () => {
    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({ start(controller) { streamController = controller; } });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(stream, { headers: { "content-type": "text/event-stream" } }));
    render(<App />);
    fireEvent.change(screen.getByLabelText("Câu hỏi"), { target: { value: "Số đơn?" } });
    fireEvent.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));
    const event = { event: "sql_generated", runId: "run-1", threadId: "thread-1", data: { phase: "display", sql: "SELECT status FROM orders" } };
    streamController.enqueue(new TextEncoder().encode(`event: sql_generated\ndata: ${JSON.stringify(event)}\n\n`));
    expect(screen.queryByRole("button", { name: /SQL & nguồn tham chiếu/ })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Chi tiết" }));
    expect(screen.getByTestId("workspace-side-panel")).toHaveTextContent("SELECT status FROM orders");
    expect(screen.queryByText("Đã hoàn tất câu trả lời.")).toBeNull();
    const completed = { ...event, event: "completed", data: { answerText: "Xong" } };
    streamController.enqueue(new TextEncoder().encode(`event: completed\ndata: ${JSON.stringify(completed)}\n\n`));
    streamController.close();
    expect(await screen.findByText("Xong")).toBeTruthy();
  });

  it("sends a question and resumes a clarification on the same run", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(sse("interrupt_waiting", { pendingClarification: { question: "Chọn vùng?", options: ["Nam", "Bắc"] } }))
      .mockResolvedValueOnce(sse("completed", { status: "ok", answerText: "Có 12 đơn hàng." }));
    render(<App />);
    fireEvent.change(screen.getByLabelText("Câu hỏi"), { target: { value: "Có bao nhiêu đơn?" } });
    fireEvent.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));
    expect(await screen.findByText("Chọn vùng?")).toBeTruthy();
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/ask");
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({ question: "Có bao nhiêu đơn?", approvalMode: "default" });
    fireEvent.click(screen.getByRole("button", { name: "Nam" }));
    expect(await screen.findByText("Có 12 đơn hàng.")).toBeTruthy();
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/runs/run-1/resume");
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({ value: "Nam" });
  });

  it.each(["completed", "failed", "interrupt_waiting"])("releases an open stream on %s before the next action", async (terminal) => {
    let close!: () => void;
    let signal!: AbortSignal;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        close = () => controller.close();
        const data = terminal === "interrupt_waiting"
          ? { pendingClarification: { question: "Chọn vùng?", options: ["Nam", "Bắc"] } }
          : { answerText: "Xong", message: "Failed" };
        controller.enqueue(new TextEncoder().encode(`event: ${terminal}\ndata: ${JSON.stringify({ event: terminal, runId: "run-1", threadId: "chat:thread-1", data })}\n\n`));
      },
    });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementationOnce(async (_url, init) => {
      signal = init!.signal as AbortSignal;
      signal.addEventListener("abort", close);
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    }).mockResolvedValueOnce(sse("completed", { answerText: "Next" }));
    render(<App />);
    fireEvent.change(screen.getByLabelText("Câu hỏi"), { target: { value: "First?" } });
    fireEvent.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));
    await waitFor(() => expect(signal.aborted).toBe(true));
    if (terminal === "interrupt_waiting") {
      fireEvent.click(await screen.findByRole("button", { name: "Nam" }));
    } else {
      fireEvent.change(screen.getByLabelText("Câu hỏi"), { target: { value: "Next?" } });
      fireEvent.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));
    }
    expect(await screen.findByText("Next")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    if (terminal !== "interrupt_waiting") expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)).threadId).toBe("chat:thread-1");
  });

  it("shows API failures without inventing results", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("error", { status: 503 }));
    render(<App />);
    fireEvent.change(screen.getByLabelText("Câu hỏi"), { target: { value: "Số đơn?" } });
    fireEvent.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));
    expect((await screen.findByRole("alert")).textContent).toContain("503");
  });

  it("streams viz chart preview and renders verified InsightPanel with evidence highlighting on completion", async () => {
    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
      },
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(stream, { headers: { "content-type": "text/event-stream" } }),
    );
    render(<App />);
    fireEvent.change(screen.getByLabelText("Câu hỏi"), {
      target: { value: "Doanh thu theo khu vực?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));

    const report = {
      chartType: "bar" as const,
      chartSpec: {
        chart: "BarChart" as const,
        labels: ["Nam", "Bac"],
        series: [{ category: "revenue", values: [5200, 2800] }],
        variant: "grouped" as const,
      },
      chartReason: "So sánh doanh thu theo khu vực bằng biểu đồ cột.",
      insights: [
        {
          claim: "Khu vực Nam dẫn đầu với 5,200M VND.",
          derivation: "cell" as const,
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

    const vizEvent = {
      event: "viz",
      runId: "run-1",
      threadId: "chat:thread-1",
      data: {
        kind: "insight_report",
        title: "Doanh thu theo khu vực?",
        report,
        openuiLang,
        truncated: true,
        resultPreview: [
          { region: "Nam", revenue: 5200 },
          { region: "Bac", revenue: 2800 },
        ],
      },
    };
    streamController.enqueue(
      new TextEncoder().encode(`event: viz\ndata: ${JSON.stringify(vizEvent)}\n\n`),
    );

    const streamingTurn = await screen.findByTestId("streaming-viz-turn");
    expect(
      within(streamingTurn).getByTestId("insight-chart").getAttribute("data-streaming"),
    ).toBe("true");
    expect(await within(streamingTurn).findByText("Doanh thu theo khu vực?")).toBeInTheDocument();

    const answer: SQLAnswer = {
      intent: { metric: "net_revenue", dimensions: ["region"], filters: [], timeRange: null },
      sql: "SELECT region, revenue FROM orders_summary",
      tablesUsed: ["orders"],
      citations: ["metric:net_revenue"],
      attempts: [{ attemptNo: 1, sql: "SELECT region, revenue FROM orders_summary", schemaRefs: [], validation: "ok", durationMs: 12 }],
      resultPreview: [
        { region: "Nam", revenue: 5200 },
        { region: "Bac", revenue: 2800 },
      ],
      answerText: "Khu vực Nam dẫn đầu với 5,200M VND.",
      status: "ok",
      telemetry: { promptTokens: 10, completionTokens: 20, embeddingTokens: 0, estimatedCostUsd: 0.001, latencyMs: 35 },
    };
    const completedEvent = {
      event: "completed",
      runId: "run-1",
      threadId: "chat:thread-1",
      data: { answer, vizSpec: { kind: "insight_report", report, openuiLang, truncated: true } },
    };
    streamController.enqueue(
      new TextEncoder().encode(`event: completed\ndata: ${JSON.stringify(completedEvent)}\n\n`),
    );
    streamController.close();

    await waitFor(() => expect(screen.queryByTestId("streaming-viz-turn")).toBeNull());
    const chartEl = await screen.findByTestId("insight-chart");
    expect(chartEl.getAttribute("data-streaming")).toBe("false");
    expect(screen.getByTestId("insight-panel")).toBeInTheDocument();
    expect(screen.queryByTestId("insight-chart-reason")).not.toBeInTheDocument();
    const caveats = screen.getByTestId("insight-caveats");
    expect(within(caveats).getByText(/6 ngày/)).toBeInTheDocument();
    expect(within(caveats).getByText(/đã bị cắt bớt/i)).toBeInTheDocument();

    expect(screen.queryByTestId("insight-preview-table")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Bảng số liệu" }));
    expect(screen.getByTestId("insight-preview-table")).toBeInTheDocument();
    expect(screen.queryByTestId("insight-chart")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Biểu đồ" }));
    const badge = screen.getByTestId("evidence-badge");
    fireEvent.click(badge);
    const previewTable = screen.getByTestId("insight-preview-table");
    expect(previewTable.querySelectorAll('tr[data-highlighted-row="true"]')).toHaveLength(1);
    expect(previewTable.querySelectorAll('td[data-highlighted-cell="true"]')).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /SQL & nguồn tham chiếu/ })).toBeNull();
  });

  it("shows Phase 1 text, lets user stop Phase 2 visualization, and renders a raw data table fallback", async () => {
    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
      },
    });
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(stream, { headers: { "content-type": "text/event-stream" } }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, runId: "run-1", cancelled: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );

    render(<App />);
    fireEvent.change(screen.getByLabelText("Câu hỏi"), {
      target: { value: "Doanh thu theo tháng?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));

    const enc = new TextEncoder();
    streamController.enqueue(
      enc.encode(
        `event: answer_delta\ndata: ${JSON.stringify({
          event: "answer_delta",
          runId: "run-1",
          threadId: "chat:thread-1",
          data: { delta: "Doanh thu tháng 9 đạt 1.200." },
        })}\n\n`,
      ),
    );
    expect(await screen.findByText("Doanh thu tháng 9 đạt 1.200.")).toBeInTheDocument();

    streamController.enqueue(
      enc.encode(
        `event: viz\ndata: ${JSON.stringify({
          event: "viz",
          runId: "run-1",
          threadId: "chat:thread-1",
          data: { phase: "starting" },
        })}\n\n`,
      ),
    );
    const cancelBtn = await screen.findByTestId("cancel-viz-btn");
    const streamingAnswer = screen.getByTestId("streaming-answer");
    const vizCreatingPanel = screen.getByTestId("viz-creating-panel");
    expect(streamingAnswer).toContainElement(vizCreatingPanel);
    expect(within(streamingAnswer).getByTestId("cancel-viz-btn")).toBe(cancelBtn);
    const composerStopBtn = screen.getByRole("button", { name: "Dừng tạo biểu đồ" });
    expect(composerStopBtn).toBeInTheDocument();

    fireEvent.click(cancelBtn);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/runs/run-1/cancel-viz");
    expect(cancelBtn).toBeDisabled();
    expect(cancelBtn).toHaveTextContent("Đang dừng...");
    const cancellingComposerBtn = screen.getByRole("button", { name: "Đang dừng tạo biểu đồ" });
    expect(cancellingComposerBtn).toBeDisabled();
    expect(cancellingComposerBtn).toHaveTextContent("Đang dừng...");

    const tableReport = {
      chartType: "table" as const,
      chartSpec: {
        chart: "Table" as const,
        columns: [
          { label: "month", data: ["2026-08", "2026-09"] },
          { label: "revenue", data: [1000, 1200] },
        ],
      },
      chartReason: "Hiển thị dữ liệu thô dạng bảng theo yêu cầu của bạn.",
      insights: [],
      caveats: ["Đã dừng tạo biểu đồ; hiển thị bảng dữ liệu thô."],
    };
    const openuiLang = [
      'root = Card([t1, chart])',
      't1 = TextContent("Doanh thu theo tháng?")',
      'c0 = Col("month", ["2026-08", "2026-09"])',
      'c1 = Col("revenue", [1000, 1200])',
      'chart = Table([c0, c1])',
    ].join("\n");

    streamController.enqueue(
      enc.encode(
        `event: viz\ndata: ${JSON.stringify({
          event: "viz",
          runId: "run-1",
          threadId: "chat:thread-1",
          data: {
            title: "Doanh thu theo tháng?",
            report: tableReport,
            openuiLang,
            resultPreview: [
              { month: "2026-08", revenue: 1000 },
              { month: "2026-09", revenue: 1200 },
            ],
            resultTruncated: false,
          },
        })}\n\n`,
      ),
    );
    streamController.enqueue(
      enc.encode(
        `event: completed\ndata: ${JSON.stringify({
          event: "completed",
          runId: "run-1",
          threadId: "chat:thread-1",
          data: {
            status: "ok",
            answerText: "Doanh thu tháng 9 đạt 1.200.",
            toolsCalled: ["run_query"],
            total: 2,
            citations: ["metric:net_revenue"],
            tablesUsed: ["orders"],
            resultPreview: [
              { month: "2026-08", revenue: 1000 },
              { month: "2026-09", revenue: 1200 },
            ],
            resultTruncated: false,
          },
        })}\n\n`,
      ),
    );
    streamController.close();

    const chartEl = await screen.findByTestId("insight-chart");
    expect(chartEl.getAttribute("data-chart-type")).toBe("table");
    expect(screen.queryByTestId("viz-creating-panel")).toBeNull();
    expect(screen.queryByTestId("insight-preview-table")).toBeNull();
    expect(screen.getByTestId("insight-caveats")).toHaveTextContent("Đã dừng tạo biểu đồ");
  });

  it("stops Phase 2 visualization via the companion composer stop button without aborting the stream", async () => {
    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
      },
    });
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(stream, { headers: { "content-type": "text/event-stream" } }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, runId: "run-1", cancelled: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );

    render(<App />);
    fireEvent.change(screen.getByLabelText("Câu hỏi"), {
      target: { value: "Doanh thu theo tháng?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));

    const enc = new TextEncoder();
    streamController.enqueue(
      enc.encode(
        `event: answer_delta\ndata: ${JSON.stringify({
          event: "answer_delta",
          runId: "run-1",
          threadId: "chat:thread-1",
          data: { delta: "Doanh thu tháng 9 đạt 1.200." },
        })}\n\n`,
      ),
    );
    expect(await screen.findByText("Doanh thu tháng 9 đạt 1.200.")).toBeInTheDocument();

    streamController.enqueue(
      enc.encode(
        `event: viz\ndata: ${JSON.stringify({
          event: "viz",
          runId: "run-1",
          threadId: "chat:thread-1",
          data: { phase: "starting" },
        })}\n\n`,
      ),
    );

    const composerStopBtn = await screen.findByRole("button", { name: "Dừng tạo biểu đồ" });
    fireEvent.click(composerStopBtn);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/runs/run-1/cancel-viz");

    const cancellingComposerBtn = screen.getByRole("button", { name: "Đang dừng tạo biểu đồ" });
    expect(cancellingComposerBtn).toBeDisabled();
    expect(screen.getByTestId("cancel-viz-btn")).toBeDisabled();
    fireEvent.click(cancellingComposerBtn);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();

    const tableReport = {
      chartType: "table" as const,
      chartSpec: {
        chart: "Table" as const,
        columns: [
          { label: "month", data: ["2026-08", "2026-09"] },
          { label: "revenue", data: [1000, 1200] },
        ],
      },
      chartReason: "Hiển thị dữ liệu thô dạng bảng theo yêu cầu của bạn.",
      insights: [],
      caveats: ["Đã dừng tạo biểu đồ; hiển thị bảng dữ liệu thô."],
    };
    const openuiLang = [
      'root = Card([t1, chart])',
      't1 = TextContent("Doanh thu theo tháng?")',
      'c0 = Col("month", ["2026-08", "2026-09"])',
      'c1 = Col("revenue", [1000, 1200])',
      'chart = Table([c0, c1])',
    ].join("\n");

    streamController.enqueue(
      enc.encode(
        `event: viz\ndata: ${JSON.stringify({
          event: "viz",
          runId: "run-1",
          threadId: "chat:thread-1",
          data: {
            title: "Doanh thu theo tháng?",
            report: tableReport,
            openuiLang,
            resultPreview: [
              { month: "2026-08", revenue: 1000 },
              { month: "2026-09", revenue: 1200 },
            ],
            resultTruncated: false,
          },
        })}\n\n`,
      ),
    );
    streamController.enqueue(
      enc.encode(
        `event: completed\ndata: ${JSON.stringify({
          event: "completed",
          runId: "run-1",
          threadId: "chat:thread-1",
          data: {
            status: "ok",
            answerText: "Doanh thu tháng 9 đạt 1.200.",
            toolsCalled: ["run_query"],
            total: 2,
            citations: ["metric:net_revenue"],
            tablesUsed: ["orders"],
            resultPreview: [
              { month: "2026-08", revenue: 1000 },
              { month: "2026-09", revenue: 1200 },
            ],
            resultTruncated: false,
          },
        })}\n\n`,
      ),
    );
    streamController.close();

    const chartEl = await screen.findByTestId("insight-chart");
    expect(chartEl.getAttribute("data-chart-type")).toBe("table");
    expect(screen.queryByTestId("viz-creating-panel")).toBeNull();
    expect(screen.getByTestId("insight-caveats")).toHaveTextContent("Đã dừng tạo biểu đồ");
  });
});

describe("result drawer", () => {
  it("renders SQLAnswer details as text and a bounded preview", async () => {
    const answer: SQLAnswer = {
      intent: { metric: null, dimensions: [], filters: [], timeRange: null },
      sql: "SELECT 1", tablesUsed: ["orders"], citations: ["metric:orders"],
      attempts: [{ attemptNo: 1, sql: "SELECT 1", schemaRefs: [], validation: "ok", durationMs: 5 }],
      resultPreview: [{ name: "<img src=x onerror=alert(1)>" }], answerText: "Done", status: "ok",
      telemetry: { promptTokens: 2, completionTokens: 3, embeddingTokens: 0, estimatedCostUsd: 0, latencyMs: 10 },
    };
    const { container } = render(<ResultDrawer events={[]} answer={answer} />);
    fireEvent.click(screen.getByRole("button", { name: /SQL & nguồn tham chiếu/ }));
    expect(screen.getAllByText("SELECT 1").length).toBeGreaterThan(0);
    expect(screen.getByText("metric:orders")).toBeTruthy();
    expect(within(screen.getByRole("table")).getByText("<img src=x onerror=alert(1)>")).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
    await waitFor(() => expect(screen.getByText(/1\/50 dòng/)).toBeTruthy());
  });

  it("shows an honest empty state without a result payload", () => {
    render(<ResultDrawer events={[]} />);
    fireEvent.click(screen.getByRole("button", { name: /SQL & nguồn tham chiếu/ }));
    expect(screen.getByText("Chi tiết kết quả khác chưa được API cung cấp.")).toBeTruthy();
  });

  it("shows verified citations and masked preview from the completed SSE payload", () => {
    render(<ResultDrawer events={[{
      event: "completed", runId: "r", threadId: "t",
      data: {
        status: "ok", answerText: "Có 12 đơn.", citations: ["metric:orders_count"],
        tablesUsed: ["orders"], resultPreview: [{ n: 12 }], resultTruncated: true,
      },
    }]} />);
    fireEvent.click(screen.getByRole("button", { name: /SQL & nguồn tham chiếu/ }));
    expect(screen.getByText("metric:orders_count")).toBeTruthy();
    expect(within(screen.getByRole("table")).getByText("12")).toBeTruthy();
    expect(screen.getByText(/Kết quả đã bị cắt/)).toBeTruthy();
  });

  it("explains when the API withholds an unsafe preview", () => {
    render(<ResultDrawer events={[{
      event: "completed", runId: "r", threadId: "t",
      data: { status: "ok", answerText: "Đã có kết quả.", citations: [], tablesUsed: ["orders"], resultTruncated: false, previewWithheld: true },
    }]} />);
    fireEvent.click(screen.getByRole("button", { name: /SQL & nguồn tham chiếu/ }));
    expect(screen.getByText(/Dữ liệu xem trước đã được ẩn/)).toBeTruthy();
    expect(screen.queryByText("Không có dòng dữ liệu.")).toBeNull();
  });

  it("displays a SQL proposal as soon as its safe progress event arrives", () => {
    render(<ResultDrawer events={[{ event: "sql_generated", runId: "r", threadId: "t", data: { phase: "display", sql: "SELECT status FROM orders" } }]} />);
    fireEvent.click(screen.getByRole("button", { name: /SQL & nguồn tham chiếu/ }));
    expect(screen.getByText("SELECT status FROM orders")).toBeTruthy();
    expect(screen.getByText(/SQL do model đề xuất/)).toBeTruthy();
  });

  it("explains when a SQL proposal is withheld", () => {
    render(<ResultDrawer events={[{ event: "sql_generated", runId: "r", threadId: "t", data: { phase: "display", withheld: true } }]} />);
    fireEvent.click(screen.getByRole("button", { name: /SQL & nguồn tham chiếu/ }));
    expect(screen.getByText(/Không hiển thị SQL vì có thể chứa/)).toBeTruthy();
  });
});
