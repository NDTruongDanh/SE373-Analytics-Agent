import { IconButton } from "@openuidev/react-ui";
import type { EvidencePointer } from "@shared/contracts";
import { BarChart3, Table2 } from "lucide-react";
import { useState } from "react";
import { InsightChart, buildChartView } from "@/charts";
import type { ChatVizState } from "@/chat";
import { InsightPanel, InsightPreviewTable } from "@/components/InsightPanel";
import { OpenInspectorButton } from "@/components/chat/OpenInspectorButton";
import { formatDisplayTitle } from "@/lib/vietnameseLabels";

export function ChatInsightResult({
  viz,
  resultPreview,
  activeEvidence,
  onSelectEvidence,
  onOpenInspector,
}: {
  viz: ChatVizState;
  resultPreview?: Record<string, unknown>[];
  activeEvidence: EvidencePointer | null;
  onSelectEvidence: (pointer: EvidencePointer | null) => void;
  onOpenInspector?: () => void;
}) {
  const [tableSelected, setTableSelected] = useState(false);
  const { title, report, openuiLang } = viz;
  const rows = resultPreview ?? viz.resultPreview ?? [];
  const renderable = buildChartView(title, report, openuiLang).renderable;
  const hasPreview = rows.length > 0 && (
    !renderable || report.chartType !== "table" || report.insights.length > 0
  );
  const showTable = hasPreview && (tableSelected || !renderable);
  const toggleLabel = showTable ? "Biểu đồ" : "Bảng số liệu";

  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-xl border border-border/80 bg-card/60 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2">
        <span className="inline-flex min-w-0 items-center gap-2 text-sm font-semibold wrap-anywhere text-foreground">
          <BarChart3 className="size-4 shrink-0 text-primary" aria-hidden="true" />
          {title}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          {renderable && hasPreview && (
            <IconButton
              type="button"
              size="small"
              variant={showTable ? "primary" : "secondary"}
              title={toggleLabel}
              aria-label={toggleLabel}
              icon={showTable ? <BarChart3 aria-hidden="true" /> : <Table2 aria-hidden="true" />}
              onClick={() => setTableSelected((current) => !current)}
            />
          )}
          {onOpenInspector && <OpenInspectorButton onClick={onOpenInspector} />}
        </div>
      </div>
      {showTable ? (
        <InsightPreviewTable previewRows={rows} activeEvidence={activeEvidence} onClearEvidence={() => onSelectEvidence(null)} />
      ) : (
        <InsightChart title={formatDisplayTitle(title)} report={report} lang={openuiLang} saveable />
      )}
      <InsightPanel
        report={report}
        resultPreview={rows}
        truncated={viz.truncated}
        narrativeDowngraded={viz.narrativeDowngraded}
        hidePreviewTable
        activeEvidence={activeEvidence}
        onSelectEvidence={(pointer) => {
          if (pointer && hasPreview) setTableSelected(true);
          onSelectEvidence(pointer);
        }}
      />
    </div>
  );
}
