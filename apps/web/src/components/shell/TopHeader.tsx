import { Menu, PanelRight } from "lucide-react";
import { DialogTrigger } from "@/components/ui/dialog";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { cn } from "@/lib/utils";

export function TopHeader() {
  const {
    inspectorPayload,
    sidePanelOpen,
    openInspector,
    closeInspector,
  } = useWorkspace();

  function handleToggleInspector() {
    if (!inspectorPayload) return;
    if (sidePanelOpen) {
      closeInspector();
    } else {
      openInspector(inspectorPayload);
    }
  }

  return (
    <header
      className={cn(
        "relative sticky top-0 z-20 flex h-13 shrink-0 items-center justify-between gap-3 border-b border-border bg-background px-4",
        !inspectorPayload && "md:hidden",
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <DialogTrigger
          aria-label="Mở menu điều hướng"
          className="keyboard-focus flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground md:hidden"
        >
          <Menu className="size-4" aria-hidden="true" />
        </DialogTrigger>
      </div>

      <div className="flex shrink-0 items-center gap-2">

        {inspectorPayload && (
          <button
            type="button"
            onClick={handleToggleInspector}
            aria-label="Chi tiết"
            aria-pressed={sidePanelOpen}
            className={cn(
              "keyboard-focus inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors",
              sidePanelOpen
                ? "border-primary/40 bg-accent text-accent-foreground"
                : "border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            <PanelRight className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Chi tiết</span>
          </button>
        )}
      </div>

      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 -bottom-3 h-3 bg-gradient-to-b from-background/80 to-transparent"
      />
    </header>
  );
}
