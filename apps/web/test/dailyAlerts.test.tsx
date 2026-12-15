// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { AlertsView } from "../src/components/AlertsView.js";
import { DailyAlertBanner } from "../src/components/shell/DailyAlertBanner.js";
import { NotificationBell } from "../src/components/shell/NotificationBell.js";
import { MobileNavigation, Sidebar } from "../src/components/shell/Sidebar.js";
import { AppThemeProvider } from "../src/contexts/ThemeContext.js";
import { WorkspaceProvider, type DailyAlertSummary } from "../src/contexts/WorkspaceContext.js";
import { createQueryClient } from "../src/lib/queryClient.js";
import {
  upsertAlertNotificationDay,
  type AlertNotificationDay,
} from "../src/stores/alertNotificationStore.js";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const SAMPLE_DAILY_ALERTS: DailyAlertSummary = {
  date: "2026-12-14",
  checkedAt: "2026-12-14T08:00:00.000Z",
  anomaliesDetected: 1,
  alertsSent: 1,
  alerts: [
    {
      subscriptionId: "sub-return-rate",
      metric: "metric:return_rate",
      currentValue: 0.185,
      expectedValue: 0.042,
      deviation: "z=+3.40, WoW=+28.5%",
      drilldownSegment: "regions.province = 'Hà Nội'",
      evidenceSql: "SELECT region, return_rate FROM orders",
      recipientId: "ops_lead",
      recipientRole: "operations",
      severity: "critical",
      direction: "spike",
      date: "2026-12-14",
      fingerprint: "fp-auto-1",
      message: "Tỷ lệ hoàn trả tăng bất thường tại Miền Bắc.",
    },
  ],
};

function renderShellWithDailyAlerts(initialPath = "/") {
  const client = createQueryClient();
  return render(
    <AppThemeProvider>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[initialPath]}>
          <WorkspaceProvider initialDailyAlerts={SAMPLE_DAILY_ALERTS}>
            <MobileNavigation>
              <div className="flex">
                <Sidebar />
                <div className="flex-1">
                  <DailyAlertBanner />
                  <Routes>
                    <Route path="/" element={<div>Trang trò chuyện</div>} />
                    <Route path="/alerts" element={<AlertsView />} />
                  </Routes>
                </div>
              </div>
            </MobileNavigation>
          </WorkspaceProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </AppThemeProvider>,
  );
}

describe("Daily automatic alert notifications", () => {
  it("shows banner and sidebar badge on home route, then opens and auto-populates AlertsView", async () => {
    const user = userEvent.setup();
    renderShellWithDailyAlerts("/");

    const banner = screen.getByTestId("daily-alert-banner");
    expect(banner).toHaveTextContent("Ngày 14/12/2026 có 1 cảnh báo bất thường tự động phát hiện");
    expect(banner).toHaveTextContent("Tỷ lệ hoàn trả tăng bất thường tại Miền Bắc.");
    expect(screen.getByTestId("sidebar-alert-badge")).toHaveTextContent("1");

    await user.click(screen.getByRole("button", { name: /Xem cảnh báo/ }));

    expect(screen.queryByTestId("daily-alert-banner")).not.toBeInTheDocument();
    expect(screen.getByText("metric:return_rate")).toBeInTheDocument();
  });

  it("dismisses daily alert banner for the current date and persists in localStorage", async () => {
    const user = userEvent.setup();
    renderShellWithDailyAlerts("/");

    expect(screen.getByTestId("daily-alert-banner")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Đóng thông báo cảnh báo hôm nay" }));

    expect(screen.queryByTestId("daily-alert-banner")).not.toBeInTheDocument();
    expect(window.localStorage.getItem("se373.dailyAlertDismissed.2026-12-14")).toBe("1");
  });

  it("keeps only days with alerts and trims history to the 10 most recent alert days", () => {
    let days: AlertNotificationDay[] = [];
    for (let i = 1; i <= 12; i += 1) {
      const dd = String(i).padStart(2, "0");
      days = upsertAlertNotificationDay(days, {
        date: `2026-12-${dd}`,
        count: i,
      });
    }
    days = upsertAlertNotificationDay(days, {
      date: "2026-12-13",
      count: 0,
    });

    expect(days).toHaveLength(10);
    expect(days.map((d) => d.date)).toEqual([
      "2026-12-12",
      "2026-12-11",
      "2026-12-10",
      "2026-12-09",
      "2026-12-08",
      "2026-12-07",
      "2026-12-06",
      "2026-12-05",
      "2026-12-04",
      "2026-12-03",
    ]);
    expect(days.some((d) => d.date === "2026-12-13")).toBe(false);
    expect(days.some((d) => d.date === "2026-12-01")).toBe(false);
  });

  it("opens notification bell popover, lists alert days with counts, and navigates to /alerts on click", async () => {
    const user = userEvent.setup();
    const client = createQueryClient();
    const initialDays: AlertNotificationDay[] = [
      {
        date: "2026-12-14",
        count: 2,
        alerts: SAMPLE_DAILY_ALERTS.alerts,
        updatedAt: "2026-12-14T10:00:00.000Z",
      },
      {
        date: "2026-12-12",
        count: 1,
        alerts: SAMPLE_DAILY_ALERTS.alerts,
        updatedAt: "2026-12-12T10:00:00.000Z",
      },
    ];

    render(
      <AppThemeProvider>
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={["/"]}>
            <WorkspaceProvider initialNotificationDays={initialDays}>
              <NotificationBell />
              <Routes>
                <Route path="/" element={<div>Trang trò chuyện</div>} />
                <Route path="/alerts" element={<AlertsView />} />
              </Routes>
            </WorkspaceProvider>
          </MemoryRouter>
        </QueryClientProvider>
      </AppThemeProvider>,
    );

    expect(screen.getByTestId("notification-bell-badge")).toHaveTextContent("2");
    await user.click(screen.getByTestId("notification-bell-button"));

    const popover = screen.getByTestId("notification-bell-popover");
    expect(popover).toHaveTextContent("14/12/2026");
    expect(popover).toHaveTextContent("2 cảnh báo");
    expect(popover).toHaveTextContent("12/12/2026");
    expect(popover).toHaveTextContent("1 cảnh báo");

    await user.click(screen.getByRole("button", { name: /12\/12\/2026/ }));
    expect(screen.queryByTestId("notification-bell-popover")).not.toBeInTheDocument();
    expect(screen.getByText("metric:return_rate")).toBeInTheDocument();
  });
});
