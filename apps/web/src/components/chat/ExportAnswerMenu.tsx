import {
  Check,
  ChevronDown,
  Download,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Printer,
  Table2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  exportAnswerAsync,
  type AnswerExportFormat,
  type ExportableAnswer,
} from "@/lib/exportAnswer";
import { cn } from "@/lib/utils";

interface ExportOption {
  format: AnswerExportFormat;
  label: string;
  description: string;
  doneLabel: string;
  icon: typeof FileText;
}

const EXPORT_OPTIONS: ExportOption[] = [
  {
    format: "pdf",
    label: "Xuất PDF",
    description: "In hoặc lưu báo cáo PDF",
    doneLabel: "Đã mở in PDF",
    icon: Printer,
  },
  {
    format: "doc",
    label: "Xuất Word (.doc)",
    description: "Tài liệu Docs có định dạng",
    doneLabel: "Đã xuất .doc",
    icon: FileText,
  },
  {
    format: "xlsx",
    label: "Xuất Excel (.xlsx)",
    description: "Báo cáo nhiều sheet",
    doneLabel: "Đã xuất .xlsx",
    icon: FileSpreadsheet,
  },
  {
    format: "csv",
    label: "Xuất CSV (.csv)",
    description: "Bảng dữ liệu UTF-8",
    doneLabel: "Đã xuất .csv",
    icon: Table2,
  },
  {
    format: "md",
    label: "Xuất Markdown (.md)",
    description: "Văn bản có định dạng",
    doneLabel: "Đã xuất .md",
    icon: FileCode2,
  },
];

export interface ExportAnswerMenuProps {
  answer: ExportableAnswer;
  onExport?: (
    answer: ExportableAnswer,
    format: AnswerExportFormat,
    sourceElement?: HTMLElement | null,
  ) => boolean | Promise<boolean>;
}

export function ExportAnswerMenu({ answer, onExport }: ExportAnswerMenuProps) {
  const [open, setOpen] = useState(false);
  const [exportedLabel, setExportedLabel] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    function handlePointerDown(event: MouseEvent) {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
      }
    }

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (!exportedLabel) return;
    const timer = window.setTimeout(() => setExportedLabel(null), 2000);
    return () => window.clearTimeout(timer);
  }, [exportedLabel]);

  async function handleSelect(option: ExportOption) {
    setOpen(false);
    const sourceElement = containerRef.current?.closest<HTMLElement>(
      '[data-message-role="assistant"]',
    ) ?? null;
    const ok = onExport
      ? await onExport(answer, option.format, sourceElement)
      : await exportAnswerAsync(answer, option.format, sourceElement);
    if (ok) {
      setExportedLabel(option.doneLabel);
    }
  }

  return (
    <div ref={containerRef} className="relative inline-flex">
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Xuất báo cáo câu trả lời"
        className="keyboard-focus inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        {exportedLabel ? (
          <>
            <Check className="size-3.5 text-success" aria-hidden="true" />
            <span>{exportedLabel}</span>
          </>
        ) : (
          <>
            <Download className="size-3.5" aria-hidden="true" />
            <span>Xuất báo cáo</span>
            <ChevronDown
              className={cn("size-3 transition-transform", open && "rotate-180")}
              aria-hidden="true"
            />
          </>
        )}
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Chọn định dạng xuất báo cáo"
          className="absolute bottom-full left-0 z-30 mb-1.5 w-60 rounded-xl border border-border bg-card p-1.5 shadow-lg"
        >
          {EXPORT_OPTIONS.map((option) => {
            const Icon = option.icon;
            return (
              <button
                key={option.format}
                type="button"
                role="menuitem"
                onClick={() => void handleSelect(option)}
                className="keyboard-focus flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-muted"
              >
                <Icon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                <span className="flex min-w-0 flex-col">
                  <span className="text-xs font-medium text-foreground">{option.label}</span>
                  <span className="text-[11px] text-muted-foreground">{option.description}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
