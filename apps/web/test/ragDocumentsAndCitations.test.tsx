// @vitest-environment jsdom
import type { RagDocument } from "@shared/contracts";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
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
});

function createInitialDocs(): RagDocument[] {
  return [
    {
      chunkId: "metric:net_revenue",
      docType: "metric",
      sourceFile: "metrics.yaml",
      table: "order_items",
      tables: ["orders", "order_items"],
      metricName: "net_revenue",
      aliases: ["doanh thu thuần", "net revenue"],
      sensitivity: "public",
      content: "Tổng doanh thu thuần của đơn hàng đã giao trừ đơn hoàn trả.",
      formula: "SUM(order_items.price_vnd)",
      caveats: ["Không bao gồm phí vận chuyển."],
    },
    {
      chunkId: "table:orders",
      docType: "table",
      sourceFile: "tables.yaml",
      table: "orders",
      tables: ["orders"],
      metricName: null,
      aliases: ["đơn hàng", "orders"],
      sensitivity: "public",
      content: "Bảng sự kiện trung tâm lưu trạng thái vòng đời đơn hàng.",
      grain: "1 row per order_id",
    },
  ];
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function sseResponse(frames: Array<{ event: string; data: unknown }>): Response {
  const payload = frames
    .map((frame) => {
      const envelope = {
        event: frame.event,
        runId: "run-rag-1",
        threadId: "chat:rag-1",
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

function installWorkspaceFetchMock(options: {
  initialDocs?: RagDocument[];
  onAsk?: () => Response;
} = {}) {
  let docs = [...(options.initialDocs ?? createInitialDocs())];
  let needsReindex = false;

  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();

    if (url === "/healthz") {
      return jsonResponse({ ok: true });
    }
    if (url.startsWith("/api/alerts/")) {
      return jsonResponse({ alerts: [], days: [], checkedAt: new Date().toISOString() });
    }
    if (url === "/api/semantic/documents" && method === "GET") {
      return jsonResponse({ documents: docs, needsReindex });
    }
    if (url === "/api/semantic/documents" && method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      const created: RagDocument = {
        chunkId: String(body.chunkId),
        docType: body.docType as RagDocument["docType"],
        sourceFile: "metrics.yaml",
        table: typeof body.table === "string" ? body.table : null,
        tables: Array.isArray(body.tables) ? (body.tables as string[]) : [],
        metricName: typeof body.metricName === "string" ? body.metricName : null,
        aliases: Array.isArray(body.aliases) ? (body.aliases as string[]) : [],
        sensitivity: (body.sensitivity as RagDocument["sensitivity"]) ?? "public",
        content: String(body.content),
        ...(typeof body.formula === "string" ? { formula: body.formula } : {}),
      };
      docs = [...docs, created];
      needsReindex = true;
      return jsonResponse({ document: created, needsReindex }, 201);
    }
    if (url.startsWith("/api/semantic/documents/") && method === "PUT") {
      const id = decodeURIComponent(url.slice("/api/semantic/documents/".length));
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      const idx = docs.findIndex((d) => d.chunkId === id);
      if (idx === -1) return jsonResponse({ error: { message: "Not found" } }, 404);
      const updated: RagDocument = {
        ...docs[idx]!,
        ...(typeof body.content === "string" ? { content: body.content } : {}),
        ...(typeof body.formula === "string" ? { formula: body.formula } : {}),
      };
      docs = docs.map((d, i) => (i === idx ? updated : d));
      needsReindex = true;
      return jsonResponse({ document: updated, needsReindex });
    }
    if (url.startsWith("/api/semantic/documents/") && method === "DELETE") {
      const id = decodeURIComponent(url.slice("/api/semantic/documents/".length));
      docs = docs.filter((d) => d.chunkId !== id);
      needsReindex = true;
      return jsonResponse({ deleted: true, chunkId: id, needsReindex });
    }
    if (url === "/api/semantic/reindex" && method === "POST") {
      needsReindex = false;
      return jsonResponse({ added: 1, updated: 1, skipped: 80, deleted: 0 });
    }
    if (url === "/api/ask" && method === "POST" && options.onAsk) {
      return options.onAsk();
    }
    return jsonResponse({ error: { message: `Unhandled ${method} ${url}` } }, 404);
  });
}

describe("RAG documents CRUD page and clickable citations", () => {
  it("lists, filters, creates, edits, deletes documents and re-indexes on change", async () => {
    const user = userEvent.setup();
    const fetchMock = installWorkspaceFetchMock();

    render(<App initialEntries={["/documents"]} />);

    expect(await screen.findByRole("heading", { name: "Tài liệu RAG" })).toBeInTheDocument();
    const detailSection = screen.getByRole("region", { name: "Chi tiết tài liệu RAG" });
    expect(await within(detailSection).findByText("metric:net_revenue")).toBeInTheDocument();

    const searchInput = screen.getByLabelText("Tìm kiếm tài liệu RAG");
    await user.type(searchInput, "table:orders");
    const listAside = screen.getByRole("complementary", { name: "Danh sách tài liệu RAG" });
    expect(within(listAside).getByText("table:orders")).toBeInTheDocument();
    expect(within(listAside).queryByText("metric:net_revenue")).not.toBeInTheDocument();
    await user.clear(searchInput);

    await user.click(screen.getByRole("button", { name: /Thêm tài liệu/i }));
    await user.type(screen.getByLabelText("Chunk ID"), "metric:gross_margin");
    await user.type(screen.getByLabelText("Tên chỉ số"), "gross_margin");
    await user.type(
      screen.getByLabelText("Nội dung tài liệu (RAG Chunk Content)"),
      "Biên lợi nhuận gộp tính theo doanh thu thuần.",
    );
    await user.click(screen.getByRole("button", { name: "Tạo tài liệu" }));

    expect(await within(detailSection).findByText("metric:gross_margin")).toBeInTheDocument();
    expect(await screen.findByText("Có thay đổi chưa được đánh chỉ mục")).toBeInTheDocument();

    await user.click(within(detailSection).getByRole("button", { name: /Chỉnh sửa/i }));
    const contentBox = screen.getByLabelText("Nội dung tài liệu (RAG Chunk Content)");
    await user.clear(contentBox);
    await user.type(contentBox, "Biên lợi nhuận gộp đã cập nhật.");
    await user.click(screen.getByRole("button", { name: "Lưu thay đổi" }));

    expect(
      await within(detailSection).findByText("Biên lợi nhuận gộp đã cập nhật."),
    ).toBeInTheDocument();

    const reindexBtn = screen.getByRole("button", { name: /Re-index RAG/i });
    await user.click(reindexBtn);

    expect(await screen.findByText("Added: 1")).toBeInTheDocument();
    expect(screen.getByText("Updated: 1")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByText("Có thay đổi chưa được đánh chỉ mục")).not.toBeInTheDocument();
    });

    await user.click(within(detailSection).getByRole("button", { name: /Xóa/i }));
    await user.click(within(detailSection).getByRole("button", { name: "Xác nhận xóa" }));

    await waitFor(() => {
      expect(within(listAside).queryByText("metric:gross_margin")).not.toBeInTheDocument();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/semantic/reindex",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("opens the document directly from URL and navigates when clicking a RAG citation in chat", async () => {
    const user = userEvent.setup();
    installWorkspaceFetchMock({
      onAsk: () =>
        sseResponse([
          {
            event: "completed",
            data: {
              status: "ok",
              answerText: "Doanh thu thuần được tính từ giá trị hàng hóa đơn đã giao trừ đơn hoàn trả.",
              toolsCalled: ["search_semantic_layer"],
              total: 0,
              citations: ["metric:net_revenue"],
              tablesUsed: [],
              resultPreview: [],
              resultTruncated: false,
            },
          },
        ]),
    });

    render(<App initialEntries={["/"]} />);

    const composer = screen.getByRole("textbox");
    await user.type(composer, "Doanh thu thuần là gì?{enter}");

    const citationsContainer = await screen.findByTestId("message-citations");
    const citationLink = within(citationsContainer).getByRole("link", {
      name: "metric:net_revenue",
    });
    expect(citationLink).toHaveAttribute("href", "/documents/metric%3Anet_revenue");

    await user.click(citationLink);

    expect(await screen.findByRole("heading", { name: "Tài liệu RAG" })).toBeInTheDocument();
    const detailSection = screen.getByRole("region", { name: "Chi tiết tài liệu RAG" });
    expect(await within(detailSection).findByText("metric:net_revenue")).toBeInTheDocument();
    expect(
      within(detailSection).getByText("Tổng doanh thu thuần của đơn hàng đã giao trừ đơn hoàn trả."),
    ).toBeInTheDocument();
  });

  it("renders direct deep link /documents/metric%3Anet_revenue", async () => {
    installWorkspaceFetchMock();
    render(<App initialEntries={["/documents/metric%3Anet_revenue"]} />);

    const detailSection = await screen.findByRole("region", { name: "Chi tiết tài liệu RAG" });
    expect(await within(detailSection).findByText("metric:net_revenue")).toBeInTheDocument();
    expect(
      within(detailSection).getByText("SUM(order_items.price_vnd)"),
    ).toBeInTheDocument();
  });
});
