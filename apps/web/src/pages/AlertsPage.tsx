import { AlertsView } from "@/components/AlertsView";

export function AlertsPage() {
  return (
    <div className="workspace-page">
      <header className="workspace-page-header">
        <div className="flex flex-col gap-2">
          <h1 className="workspace-page-title">
            Cảnh báo bất thường
          </h1>
          <p className="m-0 max-w-[72ch] text-base text-muted-foreground">
            Theo dõi biến động chỉ số theo z-score &amp; WoW%, khoanh vùng phân đoạn và kích hoạt quét
            thủ công theo ngày.
          </p>
        </div>
      </header>

      <AlertsView />
    </div>
  );
}
