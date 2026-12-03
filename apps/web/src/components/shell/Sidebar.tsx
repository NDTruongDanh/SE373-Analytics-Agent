import { IconButton, Tag, TooltipWrapper } from "@openuidev/react-ui";
import {
  Activity,
  BellRing,
  BookOpen,
  MessageSquare,
  Moon,
  PanelLeft,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { NavLink, useNavigate } from "react-router";
import { useAppTheme } from "@/contexts/ThemeContext";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { cn } from "@/lib/utils";

const NAV_ITEMS = [
  { to: "/", label: "Trợ lý phân tích", icon: MessageSquare, end: true },
  { to: "/alerts", label: "Cảnh báo", icon: BellRing, end: false, hasAlertDot: true },
  { to: "/dictionary", label: "Từ điển dữ liệu", icon: BookOpen, end: false },
  { to: "/approvals", label: "Phê duyệt", icon: ShieldCheck, end: false, isApprovals: true },
  { to: "/evals", label: "Trace & Eval", icon: Activity, end: false },
];

function SidebarContent({ collapsed, mobile }: { collapsed: boolean; mobile?: boolean }) {
  const navigate = useNavigate();
  const { mode, toggleMode } = useAppTheme();
  const {
    persona,
    personas,
    toggleSidebar,
    setMobileNavOpen,
    setCommandMenuOpen,
    threads,
    activeThreadKey,
    selectThread,
    startNewChat,
    deleteThread,
    pendingApproval,
    apiHealthy,
  } = useWorkspace();

  const activePersona = personas.find((item) => item.value === persona) ?? personas[0]!;
  const themeLabel = mode === "dark" ? "Chuyển sang giao diện sáng" : "Chuyển sang giao diện tối";
  const statusDotClass =
    apiHealthy === false
      ? "bg-amber-500"
      : apiHealthy === true
        ? "bg-emerald-500"
        : "bg-emerald-500/80";

  function handleNewChat() {
    startNewChat();
    navigate("/");
  }

  function handleSelectThread(id: string) {
    selectThread(id);
    navigate("/");
  }

  return (
    <div className="flex h-full flex-col">
      <div
        className={cn(
          "flex h-13 shrink-0 items-center border-b border-sidebar-border px-2.5",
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
            className="flex items-center gap-2.5 rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-sidebar-accent"
          >
            <span className="nao-brand-gradient flex size-7 shrink-0 items-center justify-center rounded-lg text-white shadow-xs">
              <Sparkles className="size-3.5" strokeWidth={2.25} aria-hidden="true" />
            </span>
            <span className="flex flex-col leading-none">
              <span className="font-display text-xs font-bold tracking-tight text-sidebar-foreground">
                Analytics
              </span>
              <span className="mt-0.5 text-[10px] font-medium tracking-wider text-muted-foreground">
                SE373
              </span>
            </span>
          </button>
        )}

        {mobile ? (
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            aria-label="Đóng menu điều hướng"
            className="flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        ) : (
          <button
            type="button"
            onClick={toggleSidebar}
            aria-label={collapsed ? "Mở rộng thanh bên" : "Thu gọn thanh bên"}
            title={collapsed ? "Mở rộng thanh bên" : "Thu gọn thanh bên"}
            className="flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground"
          >
            <PanelLeft className="size-4" strokeWidth={2} aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="flex shrink-0 flex-col gap-0.5 p-2">
        <button
          type="button"
          onClick={handleNewChat}
          title={collapsed ? "Cuộc hội thoại mới" : undefined}
          className={cn(
            "group flex items-center rounded-lg text-sm font-medium text-sidebar-foreground transition-colors hover:bg-sidebar-accent",
            collapsed ? "justify-center p-2" : "justify-between px-2.5 py-2",
          )}
        >
          <span className="flex items-center gap-2.5 truncate">
            <Plus className="size-4 shrink-0 text-primary" strokeWidth={2.25} aria-hidden="true" />
            {!collapsed && <span className="truncate">Cuộc hội thoại mới</span>}
          </span>
          {!collapsed && (
            <kbd className="rounded border border-border bg-background/80 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100">
              N
            </kbd>
          )}
        </button>

        <button
          type="button"
          onClick={() => setCommandMenuOpen(true)}
          title={collapsed ? "Tìm kiếm (⌘K)" : undefined}
          className={cn(
            "group flex items-center rounded-lg text-sm font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground",
            collapsed ? "justify-center p-2" : "justify-between px-2.5 py-2",
          )}
        >
          <span className="flex items-center gap-2.5 truncate">
            <Search className="size-4 shrink-0" strokeWidth={2} aria-hidden="true" />
            {!collapsed && <span className="truncate">Tìm kiếm</span>}
          </span>
          {!collapsed && (
            <kbd className="rounded border border-border bg-background/80 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground opacity-70 transition-opacity group-hover:opacity-100">
              ⌘K
            </kbd>
          )}
        </button>
      </div>

      <nav className="flex shrink-0 flex-col gap-0.5 px-2 pb-2" aria-label="Điều hướng chính">
        {NAV_ITEMS.map(({ to, label, icon: Icon, end, hasAlertDot, isApprovals }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            onClick={() => setMobileNavOpen(false)}
            title={collapsed ? label : undefined}
            className={({ isActive }) =>
              cn(
                "group relative flex items-center rounded-lg text-sm font-medium transition-colors",
                collapsed ? "justify-center p-2" : "justify-between px-2.5 py-2",
                isActive
                  ? "bg-sidebar-accent text-sidebar-accent-foreground"
                  : "text-muted-foreground hover:bg-sidebar-accent/70 hover:text-sidebar-foreground",
              )
            }
          >
            {({ isActive }) => (
              <>
                <span className="flex min-w-0 items-center gap-2.5">
                  <span className="relative flex shrink-0 items-center justify-center">
                    <Icon
                      className={cn("size-4", isActive && "text-primary")}
                      strokeWidth={isActive ? 2.25 : 2}
                      aria-hidden="true"
                    />
                    {hasAlertDot && (
                      <span
                        className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-primary"
                        aria-hidden="true"
                      />
                    )}
                  </span>
                  {!collapsed && <span className="truncate">{label}</span>}
                </span>
                {!collapsed && isApprovals && pendingApproval && (
                  <Tag text="1" size="sm" variant="warning" />
                )}
              </>
            )}
          </NavLink>
        ))}
      </nav>

      {!collapsed && (
        <div className="flex min-h-0 flex-1 flex-col border-t border-sidebar-border px-2 pt-3">
          <div className="flex items-center justify-between px-2 pb-1.5">
            <span className="text-[11px] font-semibold tracking-wide text-muted-foreground">
              Cuộc hội thoại
            </span>
            {threads.length > 0 && (
              <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                {threads.length}
              </span>
            )}
          </div>
          <div className="nao-scrollbar flex-1 space-y-0.5 overflow-y-auto pb-2">
            {threads.length === 0 ? (
              <p className="px-2 py-2 text-xs text-muted-foreground/80">
                Chưa có lịch sử hội thoại cho vai trò này.
              </p>
            ) : (
              threads.map((thread) => {
                const isCurrent = thread.id === activeThreadKey;
                return (
                  <div
                    key={thread.id}
                    className={cn(
                      "group flex items-center justify-between gap-1 rounded-lg px-2 py-1.5 text-xs transition-colors",
                      isCurrent
                        ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                        : "text-muted-foreground hover:bg-sidebar-accent/70 hover:text-sidebar-foreground",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectThread(thread.id)}
                      className="min-w-0 flex-1 truncate text-left"
                      title={thread.title}
                    >
                      {thread.title}
                    </button>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        deleteThread(thread.id);
                      }}
                      aria-label={`Xóa cuộc hội thoại ${thread.title}`}
                      className="shrink-0 rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-background hover:text-destructive group-hover:opacity-100 focus-visible:opacity-100"
                    >
                      <Trash2 className="size-3" aria-hidden="true" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {collapsed && <div className="flex-1" />}

      <div className="shrink-0 border-t border-sidebar-border p-2">
        {!collapsed ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 rounded-lg border border-sidebar-border bg-background/60 px-2.5 py-2">
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-sidebar-foreground">
                  {activePersona.label}
                </div>
                <div className="truncate text-[11px] text-muted-foreground">
                  {activePersona.scopeNote}
                </div>
              </div>
              <TooltipWrapper tooltipContent={themeLabel} side="top" align="end">
                <IconButton
                  variant="tertiary"
                  size="extra-small"
                  shape="circle"
                  aria-label={themeLabel}
                  onClick={toggleMode}
                  icon={
                    mode === "dark" ? (
                      <Sun className="size-3.5" aria-hidden="true" />
                    ) : (
                      <Moon className="size-3.5" aria-hidden="true" />
                    )
                  }
                />
              </TooltipWrapper>
            </div>
            <div className="flex items-center gap-2 px-2 py-0.5 text-[11px] text-muted-foreground">
              <span className={cn("size-1.5 shrink-0 rounded-full", statusDotClass)} />
              <span className="truncate">SE373 · Analytics Agent</span>
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 py-1">
            <TooltipWrapper tooltipContent={themeLabel} side="right" align="center">
              <IconButton
                variant="tertiary"
                size="extra-small"
                shape="circle"
                aria-label={themeLabel}
                onClick={toggleMode}
                icon={
                  mode === "dark" ? (
                    <Sun className="size-3.5" aria-hidden="true" />
                  ) : (
                    <Moon className="size-3.5" aria-hidden="true" />
                  )
                }
              />
            </TooltipWrapper>
            <span
              className={cn("size-2 rounded-full", statusDotClass)}
              title="SE373 · Analytics Agent"
              aria-hidden="true"
            />
          </div>
        )}
      </div>
    </div>
  );
}

export function Sidebar() {
  const { sidebarCollapsed, mobileNavOpen, setMobileNavOpen } = useWorkspace();

  return (
    <>
      <aside
        data-collapsed={sidebarCollapsed ? "true" : "false"}
        className={cn(
          "nao-sidebar-transition hidden shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground md:flex",
          sidebarCollapsed ? "w-13" : "w-72",
        )}
      >
        <SidebarContent collapsed={sidebarCollapsed} />
      </aside>

      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <button
            type="button"
            aria-label="Đóng thanh điều hướng"
            onClick={() => setMobileNavOpen(false)}
            className="fixed inset-0 bg-black/50 backdrop-blur-[1px]"
          />
          <aside className="relative z-10 flex h-full w-72 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground shadow-xl">
            <SidebarContent collapsed={false} mobile />
          </aside>
        </div>
      )}
    </>
  );
}
