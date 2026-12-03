import { Tag } from "@openuidev/react-ui";
import { BellRing } from "lucide-react";
import { AlertsView } from "@/components/AlertsView";

export function AlertsPage() {
  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 px-4 py-6 sm:px-6 lg:px-8">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-5">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <Tag
              variant="info"
              size="sm"
              icon={<BellRing className="size-3" aria-hidden="true" />}
              text="UC-10 · Proactive Monitoring"
            />
          </div>
          <h1 className="m-0 text-2xl font-semibold tracking-tight text-foreground">
            Cảnh báo bất thường
          </h1>
          <p className="m-0 text-sm text-muted-foreground">
            Theo dõi biến động chỉ số theo z-score &amp; WoW%, khoanh vùng phân đoạn và kích hoạt quét
            thủ công theo ngày.
          </p>
        </div>
      </header>

      <AlertsView />
    </div>
  );
}
