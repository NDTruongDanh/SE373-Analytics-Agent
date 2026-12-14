// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { AnalysisPlan, PlanStep, RootCauseAnswer } from "@shared/contracts";
import { App } from "../src/app.js";
import { PlanReviewPanel } from "../src/components/PlanReviewPanel.js";
import { RootCauseView } from "../src/components/RootCauseView.js";
import { RcaExecutionView } from "../src/components/shell/RcaExecutionView.js";
import { buildInspectorExecution } from "../src/rcaPresentation.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function sse(event: string, data: unknown): Response {
  const envelope = { event, runId: "run-uc05", threadId: "chat:thread-uc05", data };
  return new Response(`event: ${event}\ndata: ${JSON.stringify(envelope)}\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}

function makeSamplePlan(overrides: Partial<AnalysisPlan> = {}): AnalysisPlan {
  const steps: PlanStep[] = [
    {
      stepId: "step_region_north",
      axis: "dimension",
      dimensionOrFactor: "region",
      dimensionValue: "Miền Bắc",
      dimensionPath: ["Miền Bắc"],
      parentId: null,
      depth: 0,
      status: "todo",
      delta: 0,
      contributionPct: 0,
      sql: null,
      retryCount: 0,
      hypothesis: "Phân rã biến động doanh thu tại khu vực Miền Bắc",
    },
    {
      stepId: "step_region_central",
      axis: "dimension",
      dimensionOrFactor: "region",
      dimensionValue: "Miền Trung",
      dimensionPath: ["Miền Trung"],
      parentId: null,
      depth: 0,
      status: "todo",
      delta: 0,
      contributionPct: 0,
      sql: null,
      retryCount: 0,
      hypothesis: "Phân rã biến động doanh thu tại khu vực Miền Trung",
    },
    {
      stepId: "step_factor_aov",
      axis: "formula",
      dimensionOrFactor: "aov",
      dimensionValue: null,
      dimensionPath: ["formula", "aov"],
      parentId: null,
      depth: 0,
      status: "todo",
      delta: 0,
      contributionPct: 0,
      sql: null,
      retryCount: 0,
      hypothesis: "Phân rã tác động theo công thức Orders × AOV",
    },
  ];
  return {
    question: "Vì sao doanh thu thuần tháng 9/2026 giảm so với tháng 8/2026?",
    metricName: "net_revenue",
    metricType: "additive",
    direction: "decrease",
    formulaComponents: {
      numerator: "net_revenue",
      denominator: "delivered_orders",
      formula: "Orders × AOV",
    },
    currentPeriod: { start: "2026-09-01", end: "2026-09-30" },
    baselinePeriod: { start: "2026-08-01", end: "2026-08-31" },
    baselineVal: 2_500_000_000,
    currentVal: 2_040_000_000,
    absDelta: -460_000_000,
    pctDelta: -18.4,
    isValidBaseline: true,
    steps,
    totalQueriesCount: 2,
    maxQueriesLimit: 20,
    maxDepthLimit: 4,
    drilldownThreshold: 30,
    unexploredBranches: [],
    residualOtherAbs: 0,
    ...overrides,
  };
}

function makeSampleRootCause(overrides: Partial<RootCauseAnswer> = {}): RootCauseAnswer {
  return {
    question: "Vì sao doanh thu thuần tháng 9/2026 giảm so với tháng 8/2026?",
    metricName: "net_revenue",
    metricType: "additive",
    currentPeriod: { start: "2026-09-01", end: "2026-09-30" },
    baselinePeriod: { start: "2026-08-01", end: "2026-08-31" },
    baselineVal: 2_500_000_000,
    currentVal: 2_040_000_000,
    absDelta: -460_000_000,
    pctDelta: -18.4,
    mathVerified: true,
    mathDiffRatio: 0.015,
    primaryCauses: [
      {
        stepId: "step_cat_gia_dung",
        axis: "dimension",
        dimensionOrFactor: "category",
        dimensionValue: "Đồ gia dụng",
        dimensionPath: ["Miền Trung", "Shopee", "Đồ gia dụng"],
        delta: -395_000_000,
        contributionPct: 85.87,
        sql: "SELECT COALESCE(SUM(i.price_vnd), 0) AS val FROM public.order_items i JOIN public.orders o USING (order_id) WHERE o.purchase_date >= '2026-09-01'",
        summaryVi: "Tổ hợp [Miền Trung > Shopee > Đồ gia dụng]: giảm 395 triệu VNĐ (85.9% tổng biến động).",
      },
      {
        stepId: "step_region_south",
        axis: "dimension",
        dimensionOrFactor: "region",
        dimensionValue: "Miền Nam",
        dimensionPath: ["Miền Nam"],
        delta: -60_000_000,
        contributionPct: 13.04,
        sql: "SELECT COALESCE(SUM(i.price_vnd), 0) AS val FROM public.orders o WHERE region = 'Nam'",
        summaryVi: "Tổ hợp [Miền Nam]: giảm 60 triệu VNĐ (13.0% tổng biến động).",
      },
    ],
    residualOtherAbs: 5_000_000,
    unexploredBranches: [
      {
        axis: "dimension",
        dimensionOrFactor: "region",
        dimensionValue: "Miền Bắc",
        parentId: null,
        reason: "PRUNED_BELOW_THRESHOLD",
      },
    ],
    totalQueriesCount: 10,
    finalReportMarkdown: "## 1. Hiện tượng & Mức biến động\nDoanh thu giảm 18.4% (-460 triệu VNĐ).",
    ...overrides,
  };
}

describe("PlanReviewPanel (UC-05 HITL plan review & editor)", () => {
  it("renders confirmed baseline delta, asOf snapshot, two-axis hierarchy, and approves as-is with checkpointId", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(sse("completed", { status: "ok", answerText: "Xong" }));

    render(
      <PlanReviewPanel
        plan={makeSamplePlan()}
        runId="run-uc05"
        threadId="chat:thread-uc05"
        checkpointId="ckpt-901"
        asOf="2026-10-01T07:00:00Z"
      />,
    );

    const baseline = screen.getByTestId("plan-review-baseline");
    expect(within(baseline).getByText("2.50 tỷ VNĐ")).toBeInTheDocument();
    expect(within(baseline).getByText("2.04 tỷ VNĐ")).toBeInTheDocument();
    expect(within(baseline).getByText(/-460 triệu VNĐ \(-18\.4%\)/)).toBeInTheDocument();
    expect(screen.getByTestId("plan-review-asof").textContent).toContain("01/10/2026");
    expect(screen.queryByTestId("plan-review-checkpoint")).not.toBeInTheDocument();
    expect(screen.getByText(/Khu vực → Kênh bán hàng → Ngành hàng → Sản phẩm/)).toBeInTheDocument();
    expect(screen.getAllByText(/Số đơn hàng × Giá trị đơn trung bình/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByTestId("plan-approve-btn"));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/runs/run-uc05/resume");
    const sentBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(sentBody.checkpointId).toBe("ckpt-901");
    expect(sentBody.value.action).toBe("approve");
    expect(sentBody.value.steps).toHaveLength(3);
  });

  it("supports toggling/skipping steps, reordering dimensions, removing and adding custom dimensions before submitting", async () => {
    const onResume = vi.fn().mockResolvedValue(undefined);
    render(
      <PlanReviewPanel
        plan={makeSamplePlan()}
        runId="run-uc05"
        checkpointId="ckpt-edit"
        onResume={onResume}
      />,
    );

    // Toggle/skip step_region_north
    fireEvent.click(screen.getByTestId("plan-step-toggle-step_region_north"));
    expect(screen.getByTestId("plan-step-row-step_region_north").getAttribute("data-step-status")).toBe("skipped");

    // Move step_region_central up to position 0
    fireEvent.click(screen.getByTestId("plan-step-up-step_region_central"));
    const rowsAfterReorder = within(screen.getByTestId("plan-steps-list")).getAllByRole("listitem");
    expect(rowsAfterReorder[0]?.getAttribute("data-testid")).toBe("plan-step-row-step_region_central");

    // Remove step_factor_aov
    fireEvent.click(screen.getByTestId("plan-step-remove-step_factor_aov"));
    expect(screen.queryByTestId("plan-step-row-step_factor_aov")).toBeNull();

    // Add a new custom dimension via the form
    expect(screen.queryByRole("option", { name: /payment/i })).not.toBeInTheDocument();
    expect(screen.getByTestId("plan-add-step-btn")).toBeDisabled();
    const dimSelect = screen.getByRole("combobox", { name: "Tiêu chí phân tích" });
    fireEvent.keyDown(dimSelect, { key: "ArrowDown" });
    fireEvent.click(screen.getByRole("option", { name: "Kênh bán hàng" }));

    const parentSelect = screen.getByRole("combobox", { name: "Nhánh cha" });
    fireEvent.keyDown(parentSelect, { key: "ArrowDown" });
    fireEvent.click(screen.getByRole("option", { name: "Miền Trung" }));
    fireEvent.change(screen.getByLabelText("Giá trị phân khúc"), {
      target: { value: "Shopee" },
    });
    fireEvent.click(screen.getByTestId("plan-add-step-btn"));
    expect(screen.getByText("Kênh bán hàng: Shopee")).toBeInTheDocument();

    // Submit modified plan
    fireEvent.click(screen.getByTestId("plan-approve-btn"));

    await waitFor(() => expect(onResume).toHaveBeenCalledTimes(1));
    const submission = onResume.mock.calls[0]?.[0];
    expect(submission.action).toBe("modify");
    expect(submission.checkpointId).toBe("ckpt-edit");
    expect(submission.steps.map((s: PlanStep) => s.dimensionOrFactor)).toEqual([
      "region",
      "region",
      "channel",
    ]);
    expect(submission.steps[2]).toMatchObject({ dimensionValue: "Shopee", parentId: "step_region_central" });
    expect(submission.steps[1]?.status).toBe("skipped");
    expect(submission.value.updated_plan.steps).toHaveLength(3);
  });

  it("handles 409 Conflict / stale-checkpoint responses cleanly without losing edited plan state", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({ code: "CONFLICT", message: "checkpointId ckpt-old is stale" }),
        { status: 409, headers: { "content-type": "application/json" } },
      ),
    );

    render(
      <PlanReviewPanel
        plan={makeSamplePlan()}
        runId="run-uc05"
        checkpointId="ckpt-old"
      />,
    );

    fireEvent.click(screen.getByTestId("plan-step-toggle-step_region_north"));
    fireEvent.click(screen.getByTestId("plan-approve-btn"));

    const conflictAlert = await screen.findByTestId("plan-review-conflict");
    expect(conflictAlert).toHaveAttribute("role", "alert");
    expect(conflictAlert.textContent).toContain("409");
    expect(conflictAlert.textContent).toContain("ckpt-old is stale");
    // Plan steps remain intact after 409 so analyst does not lose edits.
    expect(screen.getByTestId("plan-step-row-step_region_north").getAttribute("data-step-status")).toBe("skipped");
  });
});

describe("RootCauseView (UC-05 attribution, OpenUI chart, false_premise & SQL drawers)", () => {
  it("shows a zero-baseline increase in percentage points and keeps cause axes separate", () => {
    const baseCause = makeSampleRootCause().primaryCauses[0]!;
    const answer = makeSampleRootCause({
      question: "Vì sao tỷ lệ hoàn hàng tháng 9/2026 tăng so với tháng 8/2026?",
      metricName: "return_rate", metricType: "ratio", baselineVal: 0, currentVal: 0.015,
      absDelta: 0.015, pctDelta: 0,
      primaryCauses: [
        { ...baseCause, stepId: "returned-orders", axis: "formula", delta: 0.015, contributionPct: 100 },
        { ...baseCause, stepId: "central-region", delta: 0.015, contributionPct: 100 },
      ],
    });
    const exploratoryStep: PlanStep = {
      stepId: "exploratory-channel", axis: "dimension", dimensionOrFactor: "channel",
      dimensionValue: "Shopee", dimensionPath: ["Miền Trung", "Shopee"],
      parentId: "central-region", depth: 1, status: "done", delta: 0.072456, contributionPct: 483.04,
      sql: null, retryCount: 0,
    };
    render(<RootCauseView answer={answer} steps={[exploratoryStep]} />);
    expect(screen.getAllByText(/không xác định % tương đối/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/1\.50 điểm phần trăm/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/Không cộng tỷ lệ giữa hai nhóm/i)).toBeInTheDocument();
    const execution = buildInspectorExecution({
      answer, steps: [exploratoryStep], plan: null, status: "ok", falsePremise: false,
    });
    render(<RcaExecutionView execution={execution!} />);
    const branch = screen.getByTestId("rca-step-row-exploratory-channel");
    expect(branch).toHaveTextContent("Δ chỉ số trong nhánh");
    expect(branch).toHaveTextContent("tham khảo");
    expect(branch).not.toHaveTextContent("483.04%");
  });

  it("renders completed RootCauseAnswer with OpenUI BarChart/Table toggle, Contribution% bars, step statuses, and evidence SQL drawers", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const answer = makeSampleRootCause();
    const steps: PlanStep[] = [
      {
        stepId: "step_cat_gia_dung",
        axis: "dimension",
        dimensionOrFactor: "category",
        dimensionValue: "Đồ gia dụng",
        dimensionPath: ["Miền Trung", "Shopee", "Đồ gia dụng"],
        parentId: "step_channel_shopee",
        depth: 2,
        status: "done",
        delta: -395_000_000,
        contributionPct: 85.87,
        sql: answer.primaryCauses[0]!.sql,
        retryCount: 0,
      },
      {
        stepId: "step_region_north",
        axis: "dimension",
        dimensionOrFactor: "region",
        dimensionValue: "Miền Bắc",
        dimensionPath: ["Miền Bắc"],
        parentId: null,
        depth: 0,
        status: "skipped",
        delta: -5_000_000,
        contributionPct: 1.09,
        sql: "SELECT 1",
        retryCount: 0,
        hypothesis: "Dưới ngưỡng 30%",
      },
      {
        stepId: "step_channel_lazada",
        axis: "dimension",
        dimensionOrFactor: "channel",
        dimensionValue: "Lazada",
        dimensionPath: ["Miền Trung", "Lazada"],
        parentId: "step_region_central",
        depth: 1,
        status: "failed",
        delta: 0,
        contributionPct: 0,
        sql: "SELECT broken_col FROM orders",
        errorMessage: "Timeout after 30s",
        retryCount: 2,
      },
    ];

    render(<RootCauseView
      answer={answer}
      steps={steps}
      resultPreview={[{ month: "2025-01", net_revenue_vnd: "13152355000" }]}
    />);

    // OpenUI BarChart renders via <InsightChart />
    const chartEl = await screen.findByTestId("insight-chart");
    expect(chartEl.getAttribute("data-chart-type")).toBe("bar");
    expect(chartEl).toBeVisible();
    expect(screen.queryByTestId("insight-preview-table")).not.toBeInTheDocument();
    expect(screen.getByTestId("rca-attribution-list")).toBeVisible();
    const causalNarrative = screen.getByTestId("rca-causal-narrative");
    expect(causalNarrative.textContent).toContain("Doanh thu thuần giảm 460 triệu VNĐ (-18.4%, từ 2.50 tỷ VNĐ xuống 2.04 tỷ VNĐ).");
    expect(causalNarrative.textContent).not.toContain("giảm -");
    expect(causalNarrative.textContent).not.toContain("+85.9%");
    expect(screen.getByText("Đóng góp: 85.9%")).toBeInTheDocument();
    expect(screen.queryByText("Chi tiết kỹ thuật")).not.toBeInTheDocument();
    expect(screen.queryByTestId("rca-steps-tree")).not.toBeInTheDocument();
    expect(screen.queryByTestId("rca-unexplored-branches")).not.toBeInTheDocument();
    expect(within(screen.getByTestId("root-cause-view")).queryByText(/Xem bằng chứng/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Thanh ngang" }));
    expect(screen.getByRole("img", { name: "Horizontal bar chart" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Vành khuyên" }));
    expect(screen.getByTestId("insight-chart")).toHaveAttribute("data-chart-type", "pie");
    expect(screen.getByRole("img", { name: "Pie chart" })).toBeInTheDocument();
    expect(screen.getByText("Tỷ trọng tính trên các nguyên nhân hiển thị.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Đường so sánh hai kỳ" }));
    expect(screen.getByTestId("insight-chart")).toHaveAttribute("data-chart-type", "line");
    expect(screen.getByRole("img", { name: "Line chart" })).toBeInTheDocument();

    // Toggle to OpenUI Table mode
    fireEvent.click(screen.getByTestId("rca-chart-mode-table"));
    await waitFor(() =>
      expect(screen.getByTestId("insight-chart").getAttribute("data-chart-type")).toBe("table"),
    );
    const comparisonTable = within(screen.getByTestId("rca-openui-chart-section")).getByTestId("insight-preview-table");
    expect(within(comparisonTable).getByText("13.152.355.000")).toBeInTheDocument();

    // Contribution% bars
    const bars = screen.getAllByTestId("rca-contribution-bar");
    expect(bars.length).toBeGreaterThanOrEqual(2);
    expect(bars[0]).toHaveStyle({ width: "85.87%" });

    const execution = buildInspectorExecution({
      answer, steps, plan: null, status: "ok", falsePremise: false,
    });
    const inspector = render(<RcaExecutionView execution={execution!} />);

    // Step statuses: done, skipped, failed
    expect(screen.getByTestId("rca-step-status-step_cat_gia_dung").textContent).toContain("done");
    expect(screen.getByTestId("rca-step-status-step_region_north").textContent).toContain("skipped");
    expect(screen.getByTestId("rca-step-status-step_channel_lazada").textContent).toContain("failed");
    expect(screen.getByText(/Timeout after 30s/)).toBeInTheDocument();

    // Unexplored branches
    expect(screen.getByTestId("rca-unexplored-branches").textContent).toContain("PRUNED_BELOW_THRESHOLD");

    // Per-step SQL drawer toggles open and closed
    expect(screen.queryByTestId("rca-sql-drawer-step_cat_gia_dung")).toBeNull();
    fireEvent.click(screen.getByTestId("rca-sql-toggle-step_cat_gia_dung"));
    const drawer = screen.getByTestId("rca-sql-drawer-step_cat_gia_dung");
    expect(drawer.textContent).toContain("SELECT COALESCE(SUM(i.price_vnd), 0)");
    fireEvent.click(screen.getByTestId("rca-sql-toggle-step_cat_gia_dung"));
    expect(screen.queryByTestId("rca-sql-drawer-step_cat_gia_dung")).toBeNull();

    inspector.rerender(<RcaExecutionView execution={execution!} sqlWithheld />);
    expect(screen.queryByTestId("rca-sql-toggle-step_cat_gia_dung")).not.toBeInTheDocument();
    expect(screen.queryByText("Bằng chứng theo nguyên nhân")).not.toBeInTheDocument();
    expect(screen.getByTestId("rca-steps-tree")).toBeVisible();

    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("hides the OpenUI donut when causes offset each other", () => {
    const answer = makeSampleRootCause();
    const [first, second] = answer.primaryCauses;
    if (!first || !second) throw new Error("Expected two root causes");
    render(<RootCauseView answer={{
      ...answer,
      primaryCauses: [first, { ...second, delta: 60_000_000, contributionPct: -13.04 }],
    }} />);

    expect(screen.queryByRole("button", { name: "Vành khuyên" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Thanh ngang" })).toBeInTheDocument();
  });

  it("renders an offsetting-segment warning for a ratio metric", () => {
    const answer = makeSampleRootCause({
      metricName: "aov",
      metricType: "ratio",
      absDelta: -15_000,
      pctDelta: -4.2,
      primaryCauses: [
        {
          stepId: "step_south",
          axis: "dimension",
          dimensionOrFactor: "region",
          dimensionValue: "Miền Nam",
          dimensionPath: ["Miền Nam", "TikTok Shop"],
          delta: -45_000,
          contributionPct: 300,
          sql: "SELECT 1",
        },
        {
          stepId: "step_north",
          axis: "dimension",
          dimensionOrFactor: "region",
          dimensionValue: "Miền Bắc",
          dimensionPath: ["Miền Bắc", "Website"],
          delta: 30_000,
          contributionPct: -200,
          sql: "SELECT 2",
        },
      ],
    });

    render(<RootCauseView answer={answer} />);

    expect(screen.getByTestId("rca-offsetting-warning")).toBeInTheDocument();
  });

  it("prefers answer.narrativeVi when provided and formats formula factors with native units and axis tags", () => {
    const answer = makeSampleRootCause({
      baselineVal: 10_088_170_000,
      currentVal: 8_475_650_000,
      absDelta: -1_612_520_000,
      pctDelta: -15.98,
      narrativeVi: "Bản tóm tắt tự nhiên đã được xác minh.\n\nĐoạn giải thích thứ hai.",
      primaryCauses: [
        {
          stepId: "step_factor_delivered_orders",
          axis: "formula",
          dimensionOrFactor: "delivered_orders",
          dimensionValue: null,
          dimensionPath: ["formula", "delivered_orders"],
          delta: -689_248_718,
          contributionPct: 42.74,
          periodValues: { baseline: 16_519, current: 15_348 },
          sql: "SELECT 1",
          summaryVi: "Số lượng đơn giao thành công giảm từ 16.519 đơn xuống 15.348 đơn (-1.171 đơn, -7.1%), làm giảm 689.2 triệu VNĐ (chiếm 42.7% tổng biến động).",
        },
        {
          stepId: "step_factor_return_deductions",
          axis: "formula",
          dimensionOrFactor: "return_deductions",
          dimensionValue: null,
          dimensionPath: ["formula", "return_deductions"],
          delta: -219_107_000,
          contributionPct: 13.59,
          periodValues: { baseline: 0, current: 219_107_000 },
          sql: "SELECT 2",
          summaryVi: "Khoản khấu trừ do hoàn trả tăng từ 0 VNĐ lên 219.1 triệu VNĐ (+219.1 triệu VNĐ), làm giảm 219.1 triệu VNĐ (chiếm 13.6% tổng biến động).",
        },
        {
          stepId: "step_channel_cua_hang",
          axis: "dimension",
          dimensionOrFactor: "channel",
          dimensionValue: "Cửa hàng",
          dimensionPath: ["Miền Trung", "Cửa hàng"],
          delta: -245_369_000,
          contributionPct: 15.22,
          sql: "SELECT 3",
          summaryVi: "Tổ hợp [Miền Trung > Cửa hàng]: giảm 245.4 triệu VNĐ (15.2% tổng biến động).",
        },
      ],
    });

    render(<RootCauseView answer={answer} />);

    const narrative = screen.getByTestId("rca-causal-narrative");
    expect(narrative).toHaveTextContent("Bản tóm tắt tự nhiên đã được xác minh.");
    expect(narrative).toHaveTextContent("Đoạn giải thích thứ hai.");

    const ordersCard = screen.getByTestId("rca-cause-card-step_factor_delivered_orders");
    expect(ordersCard).toHaveTextContent("Yếu tố cấu thành");
    expect(ordersCard).toHaveTextContent("Tác động: -689.2 triệu VNĐ");
    expect(ordersCard).toHaveTextContent("Đóng góp: 42.7%");
    expect(ordersCard).toHaveTextContent("16.519 đơn xuống 15.348 đơn");

    const returnCard = screen.getByTestId("rca-cause-card-step_factor_return_deductions");
    expect(returnCard).toHaveTextContent("tăng từ 0 VNĐ lên 219.1 triệu VNĐ");
    expect(returnCard).not.toHaveTextContent("Giảm 219");

    const dimCard = screen.getByTestId("rca-cause-card-step_channel_cua_hang");
    expect(dimCard).toHaveTextContent("Phân khúc");
  });

  it("renders false_premise callout when actual delta contradicts the user's premise", () => {
    render(
      <RootCauseView
        status="false_premise"
        falsePremise={true}
        metricName="net_revenue"
        baselineVal={2_000_000_000}
        currentVal={2_300_000_000}
        absDelta={300_000_000}
        pctDelta={15.0}
        message="Tiền đề không chính xác: net_revenue thực tế TĂNG 15.0% trong kỳ phân tích."
        sql="SELECT SUM(price_vnd) AS val FROM orders"
      />,
    );

    const callout = screen.getByTestId("rca-false-premise-callout");
    expect(callout).toHaveAttribute("role", "alert");
    expect(callout.textContent).toContain("TĂNG 15.0%");
    expect(screen.getByText("+300 triệu VNĐ (+15.0%)")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("rca-sql-toggle-baseline"));
    expect(screen.getByTestId("rca-sql-drawer-baseline").textContent).toContain("SELECT SUM(price_vnd)");
  });
});

describe("App end-to-end UC-05 HITL flow", () => {
  it("pauses at review_analysis_plan, edits and submits plan with checkpointId, handles 409 then completes with RootCauseView", async () => {
    const plan = makeSamplePlan();
    const rcaAnswer = makeSampleRootCause();

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        sse("interrupt_waiting", {
          action: "review_analysis_plan",
          currentPlan: plan,
          asOf: "2026-10-01T07:00:00Z",
          checkpointId: "ckpt-e2e-1",
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: "INVALID_PARAMS", message: "Kiểm tra lại phân khúc" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: "CONFLICT", message: "try again" }), {
          status: 409,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        sse("completed", {
          status: "ok",
          answerText: "Đã hoàn tất phân tích nguyên nhân gốc rễ.",
          rootCauseAnswer: rcaAnswer,
          analysisPlan: {
            ...plan,
            steps: [
              { ...plan.steps[0]!, status: "skipped" },
              {
                ...plan.steps[1]!,
                status: "done",
                delta: -395_000_000,
                contributionPct: 85.87,
                sql: rcaAnswer.primaryCauses[0]!.sql,
              },
            ],
          },
        }),
      );

    render(<App />);

    fireEvent.change(screen.getByLabelText("Câu hỏi"), {
      target: { value: plan.question },
    });
    fireEvent.click(screen.getByRole("button", { name: "Gửi câu hỏi" }));

    // Interrupt panel appears
    await screen.findByTestId("plan-review-panel");
    expect(screen.getByTestId("plan-review-asof").textContent).toContain("01/10/2026");

    // Edit plan: skip north region
    fireEvent.click(screen.getByTestId("plan-step-toggle-step_region_north"));
    fireEvent.click(screen.getByTestId("plan-approve-btn"));

    const invalidPlan = await screen.findByTestId("plan-review-error");
    expect(invalidPlan.textContent).toContain("Kiểm tra lại phân khúc");
    expect(screen.getByTestId("plan-step-row-step_region_north").getAttribute("data-step-status")).toBe("skipped");
    fireEvent.click(screen.getByTestId("plan-approve-btn"));

    const conflict = await screen.findByTestId("plan-review-conflict");
    expect(conflict.textContent).toContain("409");
    expect(screen.getByTestId("plan-step-row-step_region_north").getAttribute("data-step-status")).toBe("skipped");

    // Second resume succeeds
    fireEvent.click(screen.getByTestId("plan-approve-btn"));

    await screen.findByTestId("root-cause-view");
    expect(screen.queryByText("Chi tiết kỹ thuật")).not.toBeInTheDocument();
    expect(screen.queryByTestId("rca-steps-tree")).not.toBeInTheDocument();
    expect(screen.queryByTestId("rca-unexplored-branches")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mở bảng chi tiết" })).not.toBeInTheDocument();
    expect(within(screen.getByTestId("root-cause-view")).queryByText(/Xem bằng chứng/)).not.toBeInTheDocument();
    const openInspector = within(screen.getByTestId("root-cause-view")).getByRole("button", { name: "Mở Inspector" });
    expect(screen.getAllByRole("button", { name: "Mở Inspector" })).toEqual([openInspector]);
    fireEvent.click(openInspector);
    const inspector = within(screen.getByTestId("workspace-side-panel"));
    expect(inspector.getByRole("tab", { name: "Thực thi" })).toHaveAttribute("aria-selected", "true");
    expect(inspector.getByTestId("rca-step-status-step_region_north")).toHaveTextContent("skipped");
    expect(inspector.getByTestId("rca-step-status-step_region_central")).toHaveTextContent("done");
    expect(inspector.getByTestId("rca-unexplored-branches")).toHaveTextContent("PRUNED_BELOW_THRESHOLD");
    fireEvent.click(inspector.getByTestId("rca-sql-toggle-step_region_central"));
    expect(inspector.getByTestId("rca-sql-drawer-step_region_central")).toBeVisible();
    const causeDetails = inspector.getByText("Xem bằng chứng (Miền Nam)").closest("details");
    expect(causeDetails).not.toBeNull();
    if (causeDetails) {
      expect(causeDetails).not.toHaveAttribute("open");
      fireEvent.click(within(causeDetails).getByText("Xem bằng chứng (Miền Nam)"));
      expect(causeDetails).toHaveAttribute("open");
      expect(causeDetails).toHaveTextContent(rcaAnswer.primaryCauses[1]!.sql!);
    }

    expect(fetchMock).toHaveBeenCalledTimes(4);
    const resumeCallBody = JSON.parse(String(fetchMock.mock.calls[3]?.[1]?.body));
    expect(fetchMock.mock.calls[3]?.[0]).toBe("/api/runs/run-uc05/resume");
    expect(resumeCallBody.checkpointId).toBe("ckpt-e2e-1");
    expect(resumeCallBody.value.action).toBe("modify");
  });
});
