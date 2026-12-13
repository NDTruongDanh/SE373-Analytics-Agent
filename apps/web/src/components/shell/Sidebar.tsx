import { TooltipWrapper } from "@openuidev/react-ui";
import {
  Activity,
  BellRing,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  Moon,
  PanelLeft,
  Plus,
  Search,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import {
  forwardRef,
  useEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from "react";
import { NavLink, useNavigate } from "react-router";
import { Dialog, DialogClose, DialogOverlay, DialogPortal, DialogTitle } from "@/components/ui/dialog";
import { useAppTheme, type ThemeTransitionOrigin } from "@/contexts/ThemeContext";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { cn } from "@/lib/utils";

const NAV_ITEMS = [
  { to: "/alerts", label: "Cảnh báo", icon: BellRing },
  { to: "/evals", label: "Trace & Eval", icon: Activity },
];

interface ThemeToggleProps
  extends Omit<ComponentPropsWithoutRef<"button">, "type"> {
  mode: "light" | "dark";
  label: string;
  onToggle: (origin?: ThemeTransitionOrigin) => void;
}

const ThemeToggle = forwardRef<HTMLButtonElement, ThemeToggleProps>(
  function ThemeToggle({ mode, label, onToggle, onClick, className, ...props }, ref) {
    const isDark = mode === "dark";

    return (
      <button
        ref={ref}
        type="button"
        aria-label={label}
        aria-pressed={isDark}
        {...props}
        onClick={(event) => {
          onClick?.(event);
          const rect = event.currentTarget.getBoundingClientRect();
          const hasPointerCoords = event.clientX !== 0 || event.clientY !== 0;
          onToggle({
            x: hasPointerCoords ? event.clientX : rect.left + rect.width / 2,
            y: hasPointerCoords ? event.clientY : rect.top + rect.height / 2,
          });
        }}
        className={cn(
          "keyboard-focus relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border p-0.5 transition-colors duration-300 ease-out motion-reduce:transition-none",
          isDark
            ? "border-primary/40 bg-primary/20"
            : "border-border bg-muted hover:bg-muted/80",
          className,
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            "relative flex size-5 items-center justify-center rounded-full bg-background shadow-xs transition-transform duration-300 ease-out motion-reduce:transition-none",
            isDark ? "translate-x-5" : "translate-x-0",
          )}
        >
          <Sun
            className={cn(
              "absolute size-3 text-amber-500 transition-all duration-300 motion-reduce:transition-none",
              isDark ? "scale-0 -rotate-90 opacity-0" : "scale-100 rotate-0 opacity-100",
            )}
          />
          <Moon
            className={cn(
              "absolute size-3 text-primary transition-all duration-300 motion-reduce:transition-none",
              isDark ? "scale-100 rotate-0 opacity-100" : "scale-0 rotate-90 opacity-0",
            )}
          />
        </span>
      </button>
    );
  },
);

function SidebarContent({ collapsed, mobile }: { collapsed: boolean; mobile?: boolean }) {
  const navigate = useNavigate();
  const { mode, toggleMode } = useAppTheme();
  const {
    toggleSidebar,
    setMobileNavOpen,
    threads,
    activeThreadKey,
    selectThread,
    startNewChat,
    deleteThread,
    apiHealthy,
  } = useWorkspace();

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (searchOpen && !collapsed) {
      searchInputRef.current?.focus();
    }
  }, [searchOpen, collapsed]);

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
            className="keyboard-focus flex items-center gap-2.5 rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-sidebar-accent"
          >
            <img
              src={mode === "dark" ? "/logo-dark.jpg" : "/logo-light.jpg"}
              alt=""
              aria-hidden="true"
              className="size-7 shrink-0 rounded-lg object-cover"
            />
            <span className="flex flex-col">
              <span className="text-sm/5 font-semibold text-sidebar-foreground">
                Analytics
              </span>
              <span className="text-xs/4 text-muted-foreground">
                SE373
              </span>
            </span>
          </button>
        )}

        {mobile ? (
          <DialogClose
            aria-label="Đóng menu điều hướng"
            className="keyboard-focus flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground"
          >
            <X className="size-4" aria-hidden="true" />
          </DialogClose>
        ) : (
          <button
            type="button"
            onClick={toggleSidebar}
            aria-label={collapsed ? "Mở rộng thanh bên" : "Thu gọn thanh bên"}
            title={collapsed ? "Mở rộng thanh bên" : "Thu gọn thanh bên"}
            className="keyboard-focus flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground"
          >
            <PanelLeft className="size-4" strokeWidth={2} aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="flex shrink-0 flex-col gap-0.5 p-2">
        <button
          type="button"
          onClick={handleNewChat}
          aria-label="Cuộc hội thoại mới"
          title={collapsed ? "Cuộc hội thoại mới" : undefined}
          className={cn(
            "keyboard-focus flex items-center rounded-lg text-sm/5 font-semibold text-sidebar-foreground transition-colors hover:bg-sidebar-accent",
            collapsed ? "justify-center p-2" : "justify-between px-2.5 py-2",
          )}
        >
          <span className="flex items-center gap-2.5 truncate">
            <Plus className="size-4 shrink-0 text-primary" strokeWidth={2.25} aria-hidden="true" />
            {!collapsed && <span className="truncate">Cuộc hội thoại mới</span>}
          </span>
        </button>
      </div>

      <nav className="flex shrink-0 flex-col gap-0.5 px-2 pb-2" aria-label="Điều hướng chính">
        {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            onClick={() => setMobileNavOpen(false)}
            aria-label={label}
            title={collapsed ? label : undefined}
            className={({ isActive }) =>
              cn(
                "keyboard-focus group relative flex items-center rounded-lg text-sm/5 font-medium transition-colors",
                collapsed ? "justify-center p-2" : "justify-between px-2.5 py-2",
                isActive
                  ? "bg-sidebar-accent font-semibold text-sidebar-accent-foreground"
                  : "text-muted-foreground hover:bg-sidebar-accent/70 hover:text-sidebar-foreground",
              )
            }
          >
            {({ isActive }) => (
              <span className="flex min-w-0 items-center gap-2.5">
                <Icon
                  className={cn("size-4 shrink-0", isActive && "text-primary")}
                  strokeWidth={isActive ? 2.25 : 2}
                  aria-hidden="true"
                />
                {!collapsed && <span className="truncate">{label}</span>}
              </span>
            )}
          </NavLink>
        ))}
      </nav>

      {!collapsed && (
        <div className="flex min-h-0 flex-1 flex-col border-t border-sidebar-border px-2 pt-3">
          <div className="flex h-8 items-center justify-between gap-1.5 overflow-hidden px-2 pb-1.5">
            <div
              className={cn(
                "flex min-w-0 items-center gap-1.5 overflow-hidden transition-all duration-250 ease-out motion-reduce:transition-none",
                searchOpen ? "max-w-0 opacity-0" : "max-w-48 opacity-100",
              )}
            >
              <span className="truncate text-sm/5 font-semibold text-muted-foreground">
                Cuộc hội thoại
              </span>
              {filteredThreads.length > 0 && (
                <span className="shrink-0 text-xs/4 text-muted-foreground tabular-nums">
                  {filteredThreads.length}
                </span>
              )}
            </div>

            <div
              className={cn(
                "flex h-7 items-center overflow-hidden rounded-lg transition-all duration-300 ease-out motion-reduce:transition-none",
                searchOpen
                  ? "min-w-0 flex-1 border border-border bg-background pr-1 pl-2 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30"
                  : "w-7 shrink-0 justify-center border border-transparent",
              )}
            >
              {searchOpen ? (
                <>
                  <Search
                    className="mr-1.5 size-3.5 shrink-0 text-muted-foreground"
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
                    className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery("");
                      setSearchOpen(false);
                    }}
                    aria-label="Đóng tìm kiếm"
                    className="keyboard-focus ml-1 flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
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
                  className="keyboard-focus flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
                >
                  <Search className="size-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
          <div className="nao-scrollbar flex-1 space-y-0.5 overflow-y-auto pb-2">
            {threads.length === 0 ? (
              <p className="px-2 py-2 text-sm/5 text-muted-foreground">
                Chưa có lịch sử hội thoại.
              </p>
            ) : filteredThreads.length === 0 ? (
              <p className="px-2 py-2 text-sm/5 text-muted-foreground">
                Không tìm thấy cuộc hội thoại phù hợp.
              </p>
            ) : (
              filteredThreads.map((thread) => {
                const isCurrent = thread.id === activeThreadKey;
                return (
                  <div
                    key={thread.id}
                    className={cn(
                      "group flex items-center justify-between gap-1 rounded-lg px-2 py-1.5 text-sm/5 font-medium transition-colors",
                      isCurrent
                        ? "bg-sidebar-accent font-semibold text-sidebar-accent-foreground"
                        : "text-muted-foreground hover:bg-sidebar-accent/70 hover:text-sidebar-foreground",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectThread(thread.id)}
                      aria-current={isCurrent ? "true" : undefined}
                      className="keyboard-focus min-h-6 min-w-0 flex-1 truncate rounded-sm text-left"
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
                      className="keyboard-focus inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-destructive pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 pointer-fine:group-focus-within:opacity-100"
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
                <div className="truncate text-sm/5 font-semibold text-sidebar-foreground">
                  Trợ lý phân tích Chợ Sen
                </div>
                <div className="truncate text-xs/4 text-muted-foreground">
                  MCP read-only · agent_ro
                </div>
              </div>
              <TooltipWrapper tooltipContent={themeLabel} side="top" align="end">
                <ThemeToggle mode={mode} label={themeLabel} onToggle={toggleMode} />
              </TooltipWrapper>
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 py-1">
            <TooltipWrapper tooltipContent={themeLabel} side="right" align="center">
              <ThemeToggle mode={mode} label={themeLabel} onToggle={toggleMode} />
            </TooltipWrapper>
          </div>
        )}
        <div
          role="status"
          title={collapsed ? apiStatus.label : undefined}
          className={cn(
            "mt-2 flex items-center gap-2 text-xs/4 text-muted-foreground",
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
          "nao-sidebar-transition hidden shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground md:flex",
          sidebarCollapsed ? "w-13" : "w-72",
        )}
      >
        <SidebarContent collapsed={sidebarCollapsed} />
      </aside>

      <DialogPortal>
        <DialogOverlay className="backdrop-blur-none motion-reduce:animate-none md:hidden" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="fixed inset-y-0 left-0 z-50 w-72 max-w-full overflow-y-auto overscroll-y-none border-r border-sidebar-border bg-sidebar text-sidebar-foreground shadow-xl md:hidden"
        >
          <DialogTitle className="sr-only">Menu điều hướng</DialogTitle>
          <SidebarContent collapsed={false} mobile />
        </DialogPrimitive.Content>
      </DialogPortal>
    </>
  );
}
