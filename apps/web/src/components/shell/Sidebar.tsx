import { TooltipWrapper } from "@openuidev/react-ui";
import {
  Activity,
  BellRing,
  BookOpen,
  Bookmark,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  Loader2,
  PanelLeft,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { NavLink, useLocation, useNavigate } from "react-router";
import { DayNightToggle } from "@/components/shell/DayNightToggle";
import { Dialog, DialogClose, DialogOverlay, DialogPortal, DialogTitle } from "@/components/ui/dialog";
import { useAppTheme } from "@/contexts/ThemeContext";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { cn } from "@/lib/utils";

const NAV_ITEMS = [
  { to: "/saved-charts", label: "Biểu đồ đã lưu", icon: Bookmark },
  { to: "/documents", label: "Tài liệu RAG", icon: BookOpen },
  { to: "/alerts", label: "Cảnh báo", icon: BellRing },
  { to: "/evals", label: "Trace & Eval", icon: Activity },
];

function SidebarContent({ collapsed, mobile }: { collapsed: boolean; mobile?: boolean }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { mode, toggleMode } = useAppTheme();
  const {
    toggleSidebar,
    setMobileNavOpen,
    threads,
    activeThreadKey,
    streamingThreadKeys,
    selectThread,
    startNewChat,
    deleteThread,
    lastDeletedThread,
    undoDeleteThread,
    dismissDeletedThread,
    apiHealthy,
    dailyAlertCount,
  } = useWorkspace();

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (searchOpen && !collapsed) {
      searchInputRef.current?.focus();
    }
  }, [searchOpen, collapsed]);

  useEffect(() => {
    if (!lastDeletedThread) return;
    const timer = window.setTimeout(() => dismissDeletedThread(), 8000);
    return () => window.clearTimeout(timer);
  }, [dismissDeletedThread, lastDeletedThread]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredThreads = normalizedQuery
    ? threads.filter((thread) => thread.title.toLowerCase().includes(normalizedQuery))
    : threads;

  const themeLabel = mode === "dark" ? "Chuyển sang giao diện sáng" : "Chuyển sang giao diện tối";
  const apiStatus =
    apiHealthy === false
      ? { label: "Chưa xác minh được kết nối API", icon: CircleAlert, color: "text-warning" }
      : apiHealthy === true
        ? { label: "API đã kết nối", icon: CircleCheck, color: "text-success" }
        : { label: "Đang kiểm tra API", icon: CircleHelp, color: "text-muted-foreground" };
  const ApiStatusIcon = apiStatus.icon;

  function handleNewChat() {
    startNewChat();
    navigate("/");
  }

  function handleSelectThread(id: string) {
    selectThread(id);
    navigate("/");
  }

  return (
    <div className="nao-scrollbar flex h-full flex-col overflow-y-auto">
      <div
        className={cn(
          "flex min-h-14 shrink-0 items-center gap-2 border-b-2 border-sidebar-border px-3 py-1",
          collapsed ? "justify-center" : "justify-between",
        )}
      >
        {!collapsed && (
          <button
            type="button"
            onClick={() => {
              setMobileNavOpen(false);
              navigate("/");
            }}
            className="keyboard-focus flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-left transition-colors hover:bg-sidebar-accent"
          >
            <img
              src={mode === "dark" ? "/logo-dark.jpg" : "/logo-light.jpg"}
              alt=""
              aria-hidden="true"
              className="size-7 shrink-0 rounded-lg object-cover"
            />
            <span className="text-sm font-semibold text-sidebar-foreground">
              Analytics
            </span>
          </button>
        )}

        {mobile ? (
          <DialogClose
            aria-label="Đóng menu điều hướng"
            className="keyboard-focus flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground"
          >
            <X className="size-4" aria-hidden="true" />
          </DialogClose>
        ) : (
          <button
            type="button"
            onClick={toggleSidebar}
            aria-label={collapsed ? "Mở rộng thanh bên" : "Thu gọn thanh bên"}
            title={collapsed ? "Mở rộng thanh bên" : "Thu gọn thanh bên"}
            className="keyboard-focus flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground"
          >
            <PanelLeft className="size-4" strokeWidth={2} aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="flex shrink-0 flex-col gap-1 p-2">
        <button
          type="button"
          onClick={handleNewChat}
          aria-label="Cuộc hội thoại mới"
          title={collapsed ? "Cuộc hội thoại mới" : undefined}
          className={cn(
            "keyboard-focus flex min-h-11 cursor-pointer items-center rounded-lg border-2 border-sidebar-border bg-background/80 text-sm font-semibold text-sidebar-foreground shadow-xs transition-colors hover:border-sidebar-foreground/30 hover:bg-background",
            collapsed ? "justify-center p-2" : "justify-between px-3 py-2",
          )}
        >
          <span className="flex items-center gap-3 truncate">
            <Plus className="size-4 shrink-0 text-primary" strokeWidth={2.25} aria-hidden="true" />
            {!collapsed && <span className="truncate">Cuộc hội thoại mới</span>}
          </span>
        </button>
      </div>

      <nav className="flex shrink-0 flex-col gap-1 px-2 pb-2" aria-label="Điều hướng chính">
        {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            onClick={() => setMobileNavOpen(false)}
            aria-label={label}
            title={collapsed ? label : undefined}
            className={({ isActive }) =>
              cn(
                "keyboard-focus group relative flex min-h-11 items-center rounded-lg text-sm font-medium transition-colors",
                collapsed ? "justify-center p-2" : "justify-between px-3 py-2",
                isActive
                  ? "bg-sidebar-accent font-semibold text-sidebar-accent-foreground shadow-xs"
                  : "text-sidebar-foreground/80 hover:bg-sidebar-accent/70 hover:text-sidebar-foreground",
              )
            }
          >
            {({ isActive }) => (
              <>
                <span className="flex min-w-0 items-center gap-3">
                  <Icon
                    className={cn("size-4 shrink-0", isActive && "text-primary")}
                    strokeWidth={isActive ? 2.25 : 2}
                    aria-hidden="true"
                  />
                  {!collapsed && <span className="truncate">{label}</span>}
                </span>
                {to === "/alerts" && dailyAlertCount > 0 && (
                  <span
                    aria-label={`${dailyAlertCount} cảnh báo hôm nay`}
                    data-testid="sidebar-alert-badge"
                    className={cn(
                      "inline-flex min-w-5 items-center justify-center rounded-full bg-warning px-1.5 py-0.5 text-[11px] font-semibold text-warning-foreground tabular-nums",
                      collapsed && "absolute top-1.5 right-1.5 min-w-4 px-1 text-[10px]",
                    )}
                  >
                    {dailyAlertCount}
                  </span>
                )}
              </>
            )}
          </NavLink>
        ))}
      </nav>

      {!collapsed && (
        <div className="flex min-h-24 flex-1 flex-col gap-2 border-t-2 border-sidebar-border px-2 pt-3">
          <div className="flex min-h-11 items-center justify-between gap-2 px-2">
            <div
              className={cn(
                "flex min-w-0 cursor-default items-center gap-2 overflow-hidden select-none transition-all duration-250 ease-out motion-reduce:transition-none",
                searchOpen ? "max-w-0 opacity-0" : "max-w-48 opacity-100",
              )}
            >
              <span className="truncate text-xs font-semibold tracking-wider text-sidebar-foreground/70 uppercase">
                Cuộc hội thoại
              </span>
              {filteredThreads.length > 0 && (
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {filteredThreads.length}
                </span>
              )}
            </div>

            <div
              className={cn(
                "flex min-h-11 items-center gap-2 rounded-lg transition-all duration-300 ease-out motion-reduce:transition-none",
                searchOpen
                  ? "min-w-0 flex-1 border-2 border-border bg-background px-2 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30"
                  : "w-11 shrink-0 justify-center",
              )}
            >
              {searchOpen ? (
                <>
                  <Search
                    className="size-3.5 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <input
                    ref={searchInputRef}
                    type="search"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        setSearchQuery("");
                        setSearchOpen(false);
                      }
                    }}
                    aria-label="Tìm cuộc hội thoại"
                    placeholder="Tìm cuộc hội thoại..."
                    className="min-w-0 flex-1 bg-transparent text-base text-foreground md:text-sm outline-none placeholder:text-muted-foreground"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery("");
                      setSearchOpen(false);
                    }}
                    aria-label="Đóng tìm kiếm"
                    className="keyboard-focus flex size-8 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
                  >
                    <X className="size-3" aria-hidden="true" />
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setSearchOpen(true)}
                  aria-label="Tìm kiếm"
                  title="Tìm kiếm cuộc hội thoại"
                  className="keyboard-focus flex size-11 cursor-pointer items-center justify-center rounded-lg text-sidebar-foreground/75 transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground"
                >
                  <Search className="size-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
          <div className="nao-scrollbar flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto pb-2">
            {threads.length === 0 ? (
              <p className="px-2 py-2 text-sm text-muted-foreground">
                Chưa có lịch sử hội thoại.
              </p>
            ) : filteredThreads.length === 0 ? (
              <p className="px-2 py-2 text-sm text-muted-foreground">
                Không tìm thấy cuộc hội thoại phù hợp.
              </p>
            ) : (
              filteredThreads.map((thread) => {
                const isCurrent = pathname === "/" && thread.id === activeThreadKey;
                const isLoading = streamingThreadKeys.includes(thread.id);
                return (
                  <div
                    key={thread.id}
                    className={cn(
                      "group flex shrink-0 items-center justify-between gap-1 rounded-lg px-2 text-sm font-medium transition-colors has-[button:first-child:focus-visible]:ring-2 has-[button:first-child:focus-visible]:ring-ring",
                      isCurrent
                        ? "bg-sidebar-accent font-semibold text-sidebar-accent-foreground shadow-xs"
                        : "text-sidebar-foreground/80 hover:bg-sidebar-accent/70 hover:text-sidebar-foreground",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectThread(thread.id)}
                      aria-current={isCurrent ? "true" : undefined}
                      className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-sm text-left focus:outline-none"
                      title={thread.title}
                    >
                      {isLoading && (
                        <Loader2
                          className="size-3.5 shrink-0 animate-spin text-primary motion-reduce:animate-none"
                          role="status"
                          aria-label="Đang phản hồi"
                        />
                      )}
                      <span className="min-w-0 flex-1 truncate">{thread.title}</span>
                    </button>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        deleteThread(thread.id);
                      }}
                      aria-label={`Xóa cuộc hội thoại ${thread.title}`}
                      className="keyboard-focus inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-destructive pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 pointer-fine:group-focus-within:opacity-100"
                    >
                      <Trash2 className="size-3" aria-hidden="true" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
          {lastDeletedThread && (
            <div
              role="status"
              className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-sidebar-border bg-background/90 px-3 py-2 text-xs shadow-xs"
            >
              <span className="min-w-0 truncate text-sidebar-foreground">
                Đã xóa “{lastDeletedThread.title}”
              </span>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={undoDeleteThread}
                  className="keyboard-focus inline-flex min-h-8 cursor-pointer items-center gap-1 rounded px-2 font-medium text-primary hover:bg-sidebar-accent"
                >
                  <RotateCcw className="size-3" aria-hidden="true" />
                  Hoàn tác
                </button>
                <button
                  type="button"
                  onClick={dismissDeletedThread}
                  aria-label="Đóng thông báo xóa hội thoại"
                  className="keyboard-focus inline-flex size-7 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="mt-auto shrink-0 border-t-2 border-sidebar-border p-2">
        {!collapsed ? (
          <div className="space-y-2">
            <div className="flex cursor-default items-center justify-between gap-2 rounded-lg px-2 py-2 select-none">
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold text-sidebar-foreground">
                  Trợ lý phân tích Chợ Sen
                </div>
              </div>
              <TooltipWrapper tooltipContent={themeLabel} side="top" align="end">
                <DayNightToggle mode={mode} label={themeLabel} onToggle={toggleMode} />
              </TooltipWrapper>
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 py-1">
            <TooltipWrapper tooltipContent={themeLabel} side="right" align="center">
              <DayNightToggle mode={mode} label={themeLabel} compact onToggle={toggleMode} />
            </TooltipWrapper>
          </div>
        )}
        <div
          role="status"
          title={collapsed ? apiStatus.label : undefined}
          className={cn(
            "mt-2 flex cursor-default items-center gap-2 text-xs text-muted-foreground select-none",
            collapsed ? "justify-center" : "px-2",
          )}
        >
          <ApiStatusIcon className={cn("size-3.5 shrink-0", apiStatus.color)} aria-hidden="true" />
          <span className={collapsed ? "sr-only" : undefined}>{apiStatus.label}</span>
        </div>
      </div>
    </div>
  );
}

export function MobileNavigation({ children }: { children: ReactNode }) {
  const { mobileNavOpen, setMobileNavOpen } = useWorkspace();

  useEffect(() => {
    if (!mobileNavOpen) return;
    const desktop = window.matchMedia("(min-width: 48rem)");
    function closeOnDesktop() {
      if (desktop.matches) setMobileNavOpen(false);
    }
    closeOnDesktop();
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, [mobileNavOpen, setMobileNavOpen]);

  return <Dialog open={mobileNavOpen} onOpenChange={setMobileNavOpen}>{children}</Dialog>;
}

export function Sidebar() {
  const { sidebarCollapsed } = useWorkspace();

  return (
    <>
      <aside
        data-collapsed={sidebarCollapsed ? "true" : "false"}
        className={cn(
          "nao-sidebar-transition relative z-10 hidden shrink-0 flex-col border-r-2 border-sidebar-border bg-sidebar text-sidebar-foreground shadow-[4px_0_24px_-6px_rgba(0,0,0,0.08)] dark:shadow-[6px_0_28px_-6px_rgba(0,0,0,0.55)] md:flex",
          sidebarCollapsed ? "w-16" : "w-72",
        )}
      >
        <SidebarContent collapsed={sidebarCollapsed} />
      </aside>

      <DialogPortal>
        <DialogOverlay className="backdrop-blur-none motion-reduce:animate-none md:hidden" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="fixed inset-y-0 left-0 z-50 w-72 max-w-full overflow-y-auto overscroll-y-none border-r-2 border-sidebar-border bg-sidebar text-sidebar-foreground shadow-xl md:hidden"
        >
          <DialogTitle className="sr-only">Menu điều hướng</DialogTitle>
          <SidebarContent collapsed={false} mobile />
        </DialogPrimitive.Content>
      </DialogPortal>
    </>
  );
}
