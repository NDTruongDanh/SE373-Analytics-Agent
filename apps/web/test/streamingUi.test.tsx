// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { App } from "@/app";
import { chatReducer, initialChat } from "@/chat";
import type { SseProgressEvent } from "@shared/contracts";

beforeAll(() => {
  if (typeof Element !== "undefined" && typeof Element.prototype.scrollTo !== "function") {
    Element.prototype.scrollTo = () => {};
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

function encodeFrame(event: SseProgressEvent): Uint8Array {
  return new TextEncoder().encode(
    `event: ${event.event}\ndata: ${JSON.stringify(event)}\n\n`,
  );
}

describe("streaming thought summaries and answer deltas", () => {
  it("updates chatReducer cleanly for thought_summary and answer_delta without polluting events", () => {
    let state = chatReducer(initialChat, { type: "start" });
    state = chatReducer(state, {
      type: "event",
      event: {
        event: "thought_summary",
        runId: "run-1",
        threadId: "thread-1",
        node: "understand",
        data: { sectionId: "s-0", title: "Analyzing revenue metric", index: 0, phase: "streaming" },
      },
    });
    expect(state.events).toHaveLength(0);
    expect(state.thoughtSections).toHaveLength(1);
    expect(state.thoughtSections[0]?.phase).toBe("streaming");

    state = chatReducer(state, {
      type: "event",
      event: {
        event: "answer_delta",
        runId: "run-1",
        threadId: "thread-1",
        node: "answer",
        data: { delta: "Doanh thu " },
      },
    });
    state = chatReducer(state, {
      type: "event",
      event: {
        event: "answer_delta",
        runId: "run-1",
        threadId: "thread-1",
        node: "answer",
        data: { delta: "đạt 5.200." },
      },
    });
    expect(state.streamingAnswer).toBe("Doanh thu đạt 5.200.");
    expect(state.thoughtSections[0]?.phase).toBe("done");
    expect(state.events).toHaveLength(0);

    state = chatReducer(state, {
      type: "event",
      event: {
        event: "answer_delta",
        runId: "run-1",
        threadId: "thread-1",
        node: "answer",
        data: { delta: "Kết quả đã xác minh: 5.200.", reset: true },
      },
    });
    expect(state.streamingAnswer).toBe("Kết quả đã xác minh: 5.200.");
  });

  it("streams collapsible thought section summaries and live answer text, then preserves collapsed thought history", async () => {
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
      target: { value: "Doanh thu theo vùng?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));

    streamController.enqueue(
      encodeFrame({
        event: "thought_summary",
        runId: "run-1",
        threadId: "thread-1",
        node: "understand",
        data: { sectionId: "understand-0", title: "Phân tích chỉ số doanh thu", index: 0, phase: "streaming" },
      }),
    );

    const thoughtPanel = await screen.findByTestId("thought-summary-panel");
    const toggleBtn = within(thoughtPanel).getByRole("button");
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");
    expect(within(thoughtPanel).getByText("Phân tích chỉ số doanh thu")).toBeVisible();
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");

    streamController.enqueue(
      encodeFrame({
        event: "thought_summary",
        runId: "run-1",
        threadId: "thread-1",
        node: "propose",
        data: { sectionId: "propose-1", title: "Kiểm tra bảng orders", index: 1, phase: "streaming" },
      }),
    );
    expect((await screen.findAllByText("Kiểm tra bảng orders")).length).toBeGreaterThan(0);

    streamController.enqueue(
      encodeFrame({
        event: "answer_delta",
        runId: "run-1",
        threadId: "thread-1",
        node: "answer",
        data: { delta: "Khu vực Nam đạt " },
      }),
    );
    streamController.enqueue(
      encodeFrame({
        event: "answer_delta",
        runId: "run-1",
        threadId: "thread-1",
        node: "answer",
        data: { delta: "5.200." },
      }),
    );

    const streamingAnswer = await screen.findByTestId("streaming-answer");
    expect(streamingAnswer.textContent).toContain("Khu vực Nam đạt 5.200.");
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");

    streamController.enqueue(
      encodeFrame({
        event: "completed",
        runId: "run-1",
        threadId: "thread-1",
        node: "answer",
        data: { status: "ok", answerText: "Khu vực Nam đạt 5.200." },
      }),
    );
    streamController.close();

    expect(await screen.findByText("Khu vực Nam đạt 5.200.")).toBeTruthy();
    const persistedPanel = screen.getByTestId("thought-summary-panel");
    const persistedToggle = within(persistedPanel).getByRole("button");
    expect(persistedToggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(persistedToggle);
    expect(persistedToggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Phân tích chỉ số doanh thu")).toBeTruthy();
    expect(screen.getByText("Kiểm tra bảng orders")).toBeTruthy();
  });
});
