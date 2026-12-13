import { ThinkingGlyph } from "@openuidev/react-ui";
import { ChevronRight } from "lucide-react";
import type { ThoughtSection } from "@/chat";
import { cn } from "@/lib/utils";

export interface ThoughtSummaryPanelProps {
  sections: ThoughtSection[];
  thinking: boolean;
}

export function ThoughtSummaryPanel({
  sections,
  thinking,
}: ThoughtSummaryPanelProps) {
  if (sections.length === 0) return null;

  return (
    <details
      data-testid="thought-summary-panel"
      className="group rounded-xl border border-border/60 bg-muted/20 px-3 py-2 text-xs transition-colors open:bg-muted/30"
    >
      <summary className="keyboard-focus flex cursor-pointer list-none items-center justify-between gap-2 rounded-sm select-none [&::-webkit-details-marker]:hidden">
        <div className="flex min-w-0 items-center gap-2">
          <ChevronRight
            className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-open:rotate-90"
            strokeWidth={2.5}
            aria-hidden="true"
          />
          <span
            className={cn(
              "flex shrink-0 items-center",
              thinking ? "text-primary" : "text-muted-foreground",
            )}
          >
            <ThinkingGlyph size={14} animate={thinking} strokeWidth={1.8} />
          </span>
          <span className="shrink-0 text-[11px] font-medium text-muted-foreground">
            {thinking ? "Đang suy luận" : "Quá trình suy luận"}
          </span>
          <span className="text-muted-foreground/50" aria-hidden="true">
            ·
          </span>
          <span
            className={cn(
              "truncate text-xs",
              thinking
                ? "text-shimmer font-medium text-foreground"
                : "text-muted-foreground tabular-nums",
            )}
          >
            {`${sections.length} mục`}
          </span>
        </div>
      </summary>

      <div className="mt-2 ml-1.5 border-l border-border/80 pl-3.5">
        <ol className="m-0 list-none space-y-1.5 p-0">
          {sections.map((section) => {
            const isActive = thinking && section.phase === "streaming";
            return (
              <li
                key={section.sectionId}
                className="flex items-start gap-2 text-xs leading-relaxed"
              >
                <span
                  className={cn(
                    "mt-1.5 size-1.5 shrink-0 rounded-full",
                    isActive
                      ? "bg-primary animate-pulse"
                      : "bg-muted-foreground/45",
                  )}
                  aria-hidden="true"
                />
                <span
                  className={cn(
                    isActive
                      ? "font-medium text-foreground"
                      : "text-muted-foreground",
                  )}
                >
                  {section.title}
                </span>
              </li>
            );
          })}
        </ol>
      </div>
    </details>
  );
}
