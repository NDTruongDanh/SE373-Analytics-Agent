import { QueryClientProvider } from "@tanstack/react-query";
import { useCallback, useMemo, useRef, type MutableRefObject } from "react";
import { BrowserRouter, MemoryRouter, Route, Routes, useMatch } from "react-router";
import { DailyAlertBanner } from "@/components/shell/DailyAlertBanner";
import { MobileNavigation, Sidebar } from "@/components/shell/Sidebar";
import { SidePanel } from "@/components/shell/SidePanel";
import { TopHeader } from "@/components/shell/TopHeader";
import { AppThemeProvider } from "@/contexts/ThemeContext";
import { WorkspaceProvider } from "@/contexts/WorkspaceContext";
import { useChatSession } from "@/hooks/useChatSession";
import { createQueryClient } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import { AlertsPage } from "@/pages/AlertsPage";
import { ChatPage } from "@/pages/ChatPage";
import { EvalTracesPage } from "@/pages/EvalTracesPage";
import { RagDocumentsPage } from "@/pages/RagDocumentsPage";
import { SavedChartsPage } from "@/pages/SavedChartsPage";
import "@/styles.css";

export interface AppProps {
  initialEntries?: string[];
}

interface ThreadActions {
  onSelectThread: (id: string, restored: unknown[] | null) => void;
  onStartNewChat: (newThreadKey?: string) => void;
}

function WorkspaceContent({
  threadActionsRef,
}: {
  threadActionsRef: MutableRefObject<ThreadActions | null>;
}) {
  const chat = useChatSession();
  const isChat = useMatch("/") !== null;
  threadActionsRef.current = {
    onSelectThread: chat.handleSelectThread,
    onStartNewChat: chat.handleStartNewChat,
  };

  return (
    <MobileNavigation>
      <div className="flex h-full overflow-clip bg-background text-foreground">
        <Sidebar />
        <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", isChat && "chat-canvas")}>
          <TopHeader overChat={isChat} />
          <DailyAlertBanner />
          <div className="flex min-h-0 flex-1 overflow-clip">
            <main className="nao-scrollbar min-h-0 min-w-0 flex-1 overflow-y-auto">
              <Routes>
                <Route path="/" element={<ChatPage session={chat} />} />
                <Route path="/alerts" element={<AlertsPage />} />
                <Route path="/documents" element={<RagDocumentsPage />} />
                <Route path="/documents/:chunkId" element={<RagDocumentsPage />} />
                <Route path="/saved-charts" element={<SavedChartsPage />} />
                <Route path="/evals" element={<EvalTracesPage />} />
              </Routes>
            </main>
            <SidePanel />
          </div>
        </div>
      </div>
    </MobileNavigation>
  );
}

function WorkspaceShell() {
  const threadActionsRef = useRef<ThreadActions | null>(null);

  const handleSelectThread = useCallback((id: string, restored: unknown[] | null) => {
    threadActionsRef.current?.onSelectThread(id, restored);
  }, []);

  const handleStartNewChat = useCallback((newThreadKey?: string) => {
    threadActionsRef.current?.onStartNewChat(newThreadKey);
  }, []);

  return (
    <WorkspaceProvider
      onSelectThread={handleSelectThread}
      onStartNewChat={handleStartNewChat}
    >
      <WorkspaceContent threadActionsRef={threadActionsRef} />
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
