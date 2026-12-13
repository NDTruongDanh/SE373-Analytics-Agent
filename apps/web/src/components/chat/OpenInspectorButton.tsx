import { PanelRightOpen } from "lucide-react";

export function OpenInspectorButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="keyboard-focus inline-flex min-h-11 items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs font-medium text-foreground hover:bg-accent"
    >
      <PanelRightOpen className="size-4 shrink-0" aria-hidden="true" />
      Mở Inspector
    </button>
  );
}
