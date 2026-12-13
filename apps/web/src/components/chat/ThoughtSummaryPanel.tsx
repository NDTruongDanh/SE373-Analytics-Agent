/* Lucian UX/UI Thinking Text · MIT License (c) 2026 Seokwoooo */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import type { ThoughtSection } from "@/chat";
import { cn } from "@/lib/utils";
import "./ThoughtSummaryPanel.css";

export interface ThoughtSummaryPanelProps {
  sections: ThoughtSection[];
  thinking: boolean;
}

const STAR_SPIN_MS = 2400;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function ThoughtLine({ title }: { title: string }) {
  const [visible, setVisible] = useState(() => prefersReducedMotion());

  useEffect(() => {
    if (visible) return;
    const frame = window.requestAnimationFrame(() => setVisible(true));
    return () => window.cancelAnimationFrame(frame);
  }, [visible]);

  return (
    <p className={cn("u453-ln", visible && "is-on")}>
      <span>
        <span>{title}</span>
      </span>
    </p>
  );
}

export function ThoughtSummaryPanel({
  sections,
  thinking,
}: ThoughtSummaryPanelProps) {
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState<number | null>(null);

  const starRef = useRef<SVGSVGElement>(null);
  const spinAnimRef = useRef<Animation | null>(null);
  const startedAtRef = useRef<number | null>(thinking ? Date.now() : null);
  const wasThinkingRef = useRef(thinking);

  useEffect(() => {
    if (thinking && startedAtRef.current === null) {
      startedAtRef.current = Date.now();
    }
    if (!thinking && wasThinkingRef.current) {
      const startedAt = startedAtRef.current;
      if (startedAt !== null) {
        setElapsedSeconds(Math.max(1, Math.round((Date.now() - startedAt) / 1000)));
      }
      setOpen(false);
    }
    wasThinkingRef.current = thinking;
  }, [thinking]);

  useEffect(() => {
    const icon = starRef.current;
    if (!icon || typeof icon.animate !== "function" || prefersReducedMotion()) return;

    if (thinking) {
      spinAnimRef.current?.cancel();
      spinAnimRef.current = icon.animate(
        [
          { transform: "rotate(0deg) scale(1)" },
          { transform: "rotate(180deg) scale(.78)" },
          { transform: "rotate(360deg) scale(1)" },
        ],
        { duration: STAR_SPIN_MS, iterations: Infinity },
      );
      return () => {
        spinAnimRef.current?.cancel();
        spinAnimRef.current = null;
      };
    }

    const activeSpin = spinAnimRef.current;
    if (activeSpin) {
      const currentTime = typeof activeSpin.currentTime === "number" ? activeSpin.currentTime : 0;
      const progress = (currentTime % STAR_SPIN_MS) / STAR_SPIN_MS;
      const deg = progress * 360;
      const scale = progress < 0.5 ? 1 - 0.44 * progress : 0.78 + 0.44 * (progress - 0.5);
      activeSpin.cancel();
      spinAnimRef.current = null;
      icon.animate(
        [
          { transform: `rotate(${deg}deg) scale(${scale})` },
          { transform: `rotate(${Math.ceil((deg + 25) / 90) * 90}deg) scale(1)` },
        ],
        { duration: 750, easing: "cubic-bezier(.3,1.45,.5,1)", fill: "forwards" },
      );
    }
    return undefined;
  }, [thinking]);

  if (!thinking && sections.length === 0) return null;

  const doneLabel =
    elapsedSeconds !== null
      ? `Đã suy luận trong ${elapsedSeconds}s`
      : "Đã suy luận";

  const displaySections =
    sections.length > 0
      ? sections
      : [{ sectionId: "thinking-init", title: "Đang tiếp nhận và phân tích câu hỏi...", index: 0, phase: "streaming" as const }];

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  }

  return (
    <div
      data-testid="thought-summary-panel"
      className={cn("u453", !thinking && "is-done")}
    >
      <div className="u453-w">
        <button
          type="button"
          className="u453-h"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((prev) => !prev)}
          onKeyDown={handleKeyDown}
        >
          <span className="u453-ic" aria-hidden="true">
            <svg ref={starRef} viewBox="0 0 24 24">
              <path d="M12 1.6c.8 5.3 5.1 9.6 10.4 10.4-5.3.8-9.6 5.1-10.4 10.4C11.2 17.1 6.9 12.8 1.6 12 6.9 11.2 11.2 6.9 12 1.6Z" />
            </svg>
          </span>
          <span className="u453-tx">
            <span className="u453-a" aria-hidden={!thinking || undefined}>
              Đang suy luận…
            </span>
            <span className="u453-b" aria-hidden={thinking || undefined}>
              {doneLabel}
            </span>
          </span>
          <svg className="u453-cv" viewBox="0 0 24 24" aria-hidden="true">
            <path d="m9.5 6 6 6-6 6" />
          </svg>
        </button>

        <div id={panelId} className="u453-pn" aria-hidden={!open}>
          <div className="u453-in">
            <div className="u453-ls">
              {displaySections.map((section) => (
                <ThoughtLine key={section.sectionId} title={section.title} />
              ))}
            </div>
          </div>
        </div>
      </div>
      <p className="u453-live" role="status">
        {!thinking ? doneLabel : ""}
      </p>
    </div>
  );
}
