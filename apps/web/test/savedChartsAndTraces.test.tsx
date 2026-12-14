// @vitest-environment jsdom
import type { InsightReport } from "@shared/contracts";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "@/app";
import { saveChart } from "@/stores/savedChartStore";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

function barReport(title: string): { title: string; report: InsightReport; lang: string } {
  return {
    title,
    report: {
      chartType: "bar",
      chartSpec: {
        chart: "BarChart",
        labels: ["Nam", "Bac"],
        series: [{ category: "revenue", values: [5200, 2800] }],
        variant: "grouped",
      },
      chartReason: "So sánh theo khu vực.",
      insights: [],
      caveats: [],
    },
    lang: [
      "root = Card([title, chart])",
      `title = TextContent(${JSON.stringify(title)}, "large-heavy")`,
      'chart = BarChart(labels, [s1], "grouped")',
      'labels = ["Nam","Bac"]',
      's1 = Series("revenue", [5200,2800])',
    ].join("\n"),
  };
}

function lineReport(title: string): { title: string; report: InsightReport; lang: string } {
  return {
    title,
    report: {
      chartType: "line",
      chartSpec: {
        chart: "LineChart",
        labels: ["T8", "T9"],
        series: [{ category: "orders", values: [100, 140] }],
        variant: "linear",
      },
      chartReason: "Xu hướng theo tháng.",
      insights: [],
      caveats: [],
    },
    lang: [
      "root = Card([title, chart])",
      `title = TextContent(${JSON.stringify(title)}, "large-heavy")`,
      'chart = LineChart(labels, [s1], "linear")',
      'labels = ["T8","T9"]',
      's1 = Series("orders", [100,140])',
    ].join("\n"),
  };
}

describe("SavedChartsPage, thread delete undo, and eval trace persistence", () => {
  it("filters saved charts, opens multiple charts simultaneously, and supports undo on delete", async () => {
    const user = userEvent.setup();
    await saveChart(barReport("Doanh thu theo khu vực"));
    await saveChart(lineReport("Số đơn theo tháng"));

    render(<App initialEntries={["/saved-charts"]} />);

    await user.click(screen.getByText("Số đơn theo tháng"));
    await user.click(screen.getByText("Doanh thu theo khu vực"));
    expect(screen.getAllByTestId("insight-chart")).toHaveLength(2);

    await user.type(screen.getByLabelText("Tìm biểu đồ đã lưu"), "khu vực");
    expect(screen.getAllByTestId("insight-chart")).toHaveLength(1);
    expect(screen.getByText("Doanh thu theo khu vực")).toBeInTheDocument();
    expect(screen.queryByText("Số đơn theo tháng")).not.toBeInTheDocument();

    await user.clear(screen.getByLabelText("Tìm biểu đồ đã lưu"));
    expect(screen.getAllByTestId("insight-chart")).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "Xóa biểu đồ Doanh thu theo khu vực" }));
    expect(screen.getByText("Đã xóa biểu đồ “Doanh thu theo khu vực”.")).toBeInTheDocument();
    expect(screen.queryByText("Doanh thu theo khu vực")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Hoàn tác" }));
    expect(await screen.findByText("Doanh thu theo khu vực")).toBeInTheDocument();
  });

  it("supports undo when deleting a conversation thread from the sidebar", async () => {
    const user = userEvent.setup();
    const ssePayload = [
      `event: completed\ndata: ${JSON.stringify({ event: "completed", runId: "run-u1", threadId: "chat:u1", data: { status: "ok", answerText: "Xong." } })}\n\n`,
    ].join("");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(ssePayload, { status: 200, headers: { "content-type": "text/event-stream" } }),
    );

    render(<App initialEntries={["/"]} />);
    await user.type(screen.getByLabelText("Câu hỏi"), "Tổng doanh thu?");
    await user.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));
    expect(await screen.findByText("Xong.")).toBeInTheDocument();

    const deleteBtn = screen.getByRole("button", { name: /Xóa cuộc hội thoại Tổng doanh thu\?/ });
    await user.click(deleteBtn);

    expect(screen.getByText("Đã xóa “Tổng doanh thu?”")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Hoàn tác" }));
    expect(await screen.findByRole("button", { name: /Xóa cuộc hội thoại Tổng doanh thu\?/ })).toBeInTheDocument();
  });

  it("persists eval traces in localStorage across app reloads (F5)", async () => {
    const user = userEvent.setup();
    const ssePayload = [
      `event: schema_retrieved\ndata: ${JSON.stringify({ event: "schema_retrieved", runId: "run-persist-1", threadId: "chat:p1", node: "describe", data: { tables: ["orders"] } })}\n\n`,
      `event: completed\ndata: ${JSON.stringify({ event: "completed", runId: "run-persist-1", threadId: "chat:p1", node: "answer", data: { status: "ok", answerText: "Đã lưu trace.", tablesUsed: ["orders"] } })}\n\n`,
    ].join("");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(ssePayload, { status: 200, headers: { "content-type": "text/event-stream" } }),
    );

    const firstMount = render(<App initialEntries={["/"]} />);
    await user.type(screen.getByLabelText("Câu hỏi"), "Kiểm tra lưu trace?");
    await user.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));
    expect(await screen.findByText("Đã lưu trace.")).toBeInTheDocument();

    firstMount.unmount();

    render(<App initialEntries={["/evals"]} />);
    const table = screen.getByRole("table");
    expect(within(table).getByText("run-persist-1")).toBeInTheDocument();
    expect(within(table).getByText("Kiểm tra lưu trace?")).toBeInTheDocument();
  });

  it("shows the agent outcome instead of 'completed' for a blocked run", async () => {
    const user = userEvent.setup();
    const ssePayload = [
      `event: completed\ndata: ${JSON.stringify({ event: "completed", runId: "run-blocked-1", threadId: "chat:b1", node: "answer", data: { status: "restricted", answerText: "Tôi chỉ có quyền đọc dữ liệu." } })}\n\n`,
    ].join("");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(ssePayload, { status: 200, headers: { "content-type": "text/event-stream" } }),
    );

    const firstMount = render(<App initialEntries={["/"]} />);
    await user.type(screen.getByLabelText("Câu hỏi"), "Xoá bảng orders đi");
    await user.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));
    expect(await screen.findByText("Tôi chỉ có quyền đọc dữ liệu.")).toBeInTheDocument();
    firstMount.unmount();

    render(<App initialEntries={["/evals"]} />);
    const row = within(screen.getByRole("table")).getByText("run-blocked-1").closest("tr")!;
    expect(within(row).getByText("restricted")).toBeInTheDocument();
    expect(within(row).queryByText("completed")).not.toBeInTheDocument();
    expect(screen.getByText("Bị chặn / Từ chối").previousElementSibling).toHaveTextContent("1");
  });

  it("keeps a streaming chat running in the background when switching to a new thread", async () => {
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
    await user.type(screen.getByLabelText("Câu hỏi"), "Câu hỏi luồng A?");
    await user.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));

    streamController.enqueue(
      new TextEncoder().encode(
        `event: answer_delta\ndata: ${JSON.stringify({
          event: "answer_delta",
          runId: "run-bg-1",
          threadId: "chat:bg-1",
          data: { delta: "Đang chạy nền..." },
        })}\n\n`,
      ),
    );
    expect(await screen.findByTestId("streaming-answer")).toHaveTextContent("Đang chạy nền...");

    await user.click(screen.getByRole("button", { name: "Cuộc hội thoại mới" }));
    expect(
      screen.getByRole("heading", { name: "Bạn muốn phân tích dữ liệu gì?" }),
    ).toBeInTheDocument();
    expect(aborted).toBe(false);
    expect(screen.getByRole("status", { name: "Đang phản hồi" })).toBeInTheDocument();

    streamController.enqueue(
      new TextEncoder().encode(
        `event: completed\ndata: ${JSON.stringify({
          event: "completed",
          runId: "run-bg-1",
          threadId: "chat:bg-1",
          data: { status: "ok", answerText: "Kết quả chạy nền hoàn tất." },
        })}\n\n`,
      ),
    );
    streamController.close();

    await user.click(
      await screen.findByRole("button", { name: /^(Đang phản hồi )?Câu hỏi luồng A\?$/ }),
    );
    expect(await screen.findByText("Kết quả chạy nền hoàn tất.")).toBeInTheDocument();
  });
});
