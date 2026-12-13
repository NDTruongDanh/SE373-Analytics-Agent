import { QueryClientProvider } from "@tanstack/react-query";
import { useCallback, useMemo, useReducer, useState } from "react";
import { BrowserRouter, MemoryRouter, Route, Routes } from "react-router";
import { chatReducer, initialChat } from "@/chat";
import { MobileNavigation, Sidebar } from "@/components/shell/Sidebar";
import { SidePanel } from "@/components/shell/SidePanel";
import { TopHeader } from "@/components/shell/TopHeader";
import { AppThemeProvider } from "@/contexts/ThemeContext";
import { WorkspaceProvider } from "@/contexts/WorkspaceContext";
import { createQueryClient } from "@/lib/queryClient";
import { AlertsPage } from "@/pages/AlertsPage";
import { ChatPage, type ChatMessageItem } from "@/pages/ChatPage";
import { EvalTracesPage } from "@/pages/EvalTracesPage";
import "@/styles.css";
import "@/progress.css";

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
  const [history, setHistory] = useState<ChatMessageItem[]>([]);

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
      onSelectThread={handleSelectThread}
      onStartNewChat={handleStartNewChat}
    >
      <MobileNavigation>
        <div className="flex h-full overflow-clip bg-background text-foreground">
          <Sidebar />
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <TopHeader />
            <div className="flex min-h-0 flex-1 overflow-clip">
              <main className="nao-scrollbar min-h-0 min-w-0 flex-1 overflow-y-auto">
                <Routes>
                  <Route
                    path="/"
                    element={
                      <ChatPage
                        state={state}
                        dispatch={dispatch}
                        history={history}
                        setHistory={setHistory}
                      />
                    }
                  />
                  <Route path="/alerts" element={<AlertsPage />} />
                  <Route path="/evals" element={<EvalTracesPage />} />
                </Routes>
              </main>
              <SidePanel />
            </div>
          </div>
        </div>
      </MobileNavigation>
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
