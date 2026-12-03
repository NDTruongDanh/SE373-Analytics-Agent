import { QueryClientProvider } from "@tanstack/react-query";
import { useCallback, useMemo, useReducer, useState } from "react";
import { BrowserRouter, MemoryRouter, Route, Routes, useLocation } from "react-router";
import { chatReducer, initialChat } from "@/chat";
import { CommandMenu } from "@/components/shell/CommandMenu";
import { Sidebar } from "@/components/shell/Sidebar";
import { SidePanel } from "@/components/shell/SidePanel";
import { TopHeader } from "@/components/shell/TopHeader";
import { AppThemeProvider } from "@/contexts/ThemeContext";
import { WorkspaceProvider } from "@/contexts/WorkspaceContext";
import { createQueryClient } from "@/lib/queryClient";
import { AlertsPage } from "@/pages/AlertsPage";
import { ApprovalsPage } from "@/pages/ApprovalsPage";
import { ChatPage, type ChatMessageItem } from "@/pages/ChatPage";
import { DictionaryPage } from "@/pages/DictionaryPage";
import { EvalTracesPage } from "@/pages/EvalTracesPage";
import "@/styles.css";
import "@/progress.css";

const ROUTE_TITLES = [
  { to: "/", label: "Trợ lý phân tích", end: true },
  { to: "/alerts", label: "Cảnh báo", end: false },
  { to: "/dictionary", label: "Từ điển dữ liệu", end: false },
  { to: "/approvals", label: "Phê duyệt", end: false },
  { to: "/evals", label: "Trace & Eval", end: false },
];

export interface AppProps {
  initialEntries?: string[];
}

function isChatHistoryArray(value: unknown[] | null): value is ChatMessageItem[] {
  if (!Array.isArray(value)) return false;
  return value.every(
    (item) =>
      typeof item === "object" &&
      item !== null &&
      ((item as { role?: unknown }).role === "user" ||
        (item as { role?: unknown }).role === "assistant") &&
      typeof (item as { text?: unknown }).text === "string",
  );
}

function WorkspaceShell() {
  const [state, dispatch] = useReducer(chatReducer, initialChat);
  const [persona, setPersonaState] = useState("sales_south");
  const [history, setHistory] = useState<ChatMessageItem[]>([]);
  const location = useLocation();

  const busy = state.phase === "streaming";
  const personaSwitchDisabled = busy || state.phase === "waiting";
  const currentTitle =
    ROUTE_TITLES.find((item) =>
      item.end ? location.pathname === item.to : location.pathname.startsWith(item.to),
    )?.label ?? "Trợ lý phân tích";

  const handlePersonaChange = useCallback((next: string) => {
    setPersonaState(next);
    setHistory([]);
    dispatch({ type: "reset" });
  }, []);

  const handleSelectThread = useCallback((_id: string, restored: unknown[] | null) => {
    setHistory(isChatHistoryArray(restored) ? restored : []);
    dispatch({ type: "reset" });
  }, []);

  const handleStartNewChat = useCallback(() => {
    setHistory([]);
    dispatch({ type: "reset" });
  }, []);

  return (
    <WorkspaceProvider
      persona={persona}
      onPersonaChange={handlePersonaChange}
      onSelectThread={handleSelectThread}
      onStartNewChat={handleStartNewChat}
    >
      <div className="flex h-screen overflow-hidden bg-background text-foreground">
        <Sidebar />
        <CommandMenu personaSwitchDisabled={personaSwitchDisabled} />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <TopHeader
            currentTitle={currentTitle}
            personaSwitchDisabled={personaSwitchDisabled}
          />
          <div className="flex min-h-0 flex-1 overflow-hidden">
            <main className="nao-scrollbar min-h-0 min-w-0 flex-1 overflow-y-auto">
              <Routes>
                <Route
                  path="/"
                  element={
                    <ChatPage
                      persona={persona}
                      state={state}
                      dispatch={dispatch}
                      history={history}
                      setHistory={setHistory}
                    />
                  }
                />
                <Route path="/alerts" element={<AlertsPage />} />
                <Route path="/dictionary" element={<DictionaryPage persona={persona} />} />
                <Route path="/approvals" element={<ApprovalsPage />} />
                <Route path="/evals" element={<EvalTracesPage />} />
              </Routes>
            </main>
            <SidePanel />
          </div>
        </div>
      </div>
    </WorkspaceProvider>
  );
}

export { InsightChart } from "@/charts";
export { InsightPanel } from "@/components/InsightPanel";
export { PlanReviewPanel } from "@/components/PlanReviewPanel";
export { RootCauseView } from "@/components/RootCauseView";

export function App({ initialEntries }: AppProps = {}) {
  const client = useMemo(() => createQueryClient(), []);

  return (
    <AppThemeProvider>
      <QueryClientProvider client={client}>
        {initialEntries ? (
          <MemoryRouter initialEntries={initialEntries}>
            <WorkspaceShell />
          </MemoryRouter>
        ) : (
          <BrowserRouter>
            <WorkspaceShell />
          </BrowserRouter>
        )}
      </QueryClientProvider>
    </AppThemeProvider>
  );
}
