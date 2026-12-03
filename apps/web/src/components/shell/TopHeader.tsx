import { Tag } from "@openuidev/react-ui";
import { Menu, PanelRight, Search } from "lucide-react";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { cn } from "@/lib/utils";

export interface TopHeaderProps {
  currentTitle: string;
  personaSwitchDisabled: boolean;
}

export function TopHeader({ currentTitle, personaSwitchDisabled }: TopHeaderProps) {
  const {
    persona,
    setPersona,
    personas,
    setMobileNavOpen,
    setCommandMenuOpen,
    inspectorPayload,
    sidePanelOpen,
    openInspector,
    closeInspector,
    threads,
    activeThreadKey,
  } = useWorkspace();

  const activePersona = personas.find((item) => item.value === persona) ?? personas[0]!;
  const activeThread = threads.find((item) => item.id === activeThreadKey);
  const headingText =
    currentTitle === "Trợ lý phân tích" && activeThread ? activeThread.title : currentTitle;

  function handleToggleInspector() {
    if (!inspectorPayload) return;
    if (sidePanelOpen) {
      closeInspector();
    } else {
      openInspector(inspectorPayload);
    }
  }

  return (
    <header className="relative sticky top-0 z-20 flex h-13 shrink-0 items-center justify-between gap-3 border-b border-border/70 bg-background/95 px-4 backdrop-blur-sm">
      <div className="flex min-w-0 items-center gap-2.5">
        <button
          type="button"
          onClick={() => setMobileNavOpen(true)}
          aria-label="Mở menu điều hướng"
          className="flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground md:hidden"
        >
          <Menu className="size-4" aria-hidden="true" />
        </button>

        <div className="flex min-w-0 items-center gap-2">
          <span className="hidden text-[11px] font-medium text-muted-foreground sm:inline">
            Workspace
          </span>
          <span className="hidden text-muted-foreground/50 sm:inline">/</span>
          <span className="truncate text-sm font-medium text-foreground">{headingText}</span>
        </div>

        <div className="hidden shrink-0 sm:block">
          <Tag text={activePersona.shortLabel} size="sm" variant="info" />
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="hidden sm:inline">Vai trò</span>
          <select
            value={persona}
            disabled={personaSwitchDisabled}
            onChange={(event) => setPersona(event.target.value)}
            aria-label="Vai trò"
            className="h-8 rounded-lg border border-border bg-card px-2.5 text-xs font-medium text-foreground shadow-2xs transition-colors hover:border-ring focus:border-primary focus:outline-none disabled:opacity-50"
          >
            {personas.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>

        {inspectorPayload && (
          <button
            type="button"
            onClick={handleToggleInspector}
            aria-pressed={sidePanelOpen}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors",
              sidePanelOpen
                ? "border-primary/40 bg-accent text-accent-foreground"
                : "border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            <PanelRight className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Chi tiết</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => setCommandMenuOpen(true)}
          aria-label="Mở bảng lệnh"
          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-card px-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <Search className="size-3.5" aria-hidden="true" />
          <kbd className="hidden font-mono text-[10px] sm:inline">⌘K</kbd>
        </button>
      </div>

      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 -bottom-3 h-3 bg-gradient-to-b from-background/80 to-transparent"
      />
    </header>
  );
}
