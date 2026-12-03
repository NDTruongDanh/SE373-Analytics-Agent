import { Card, Tag } from "@openuidev/react-ui";
import type { ApprovalMode } from "@shared/contracts";
import { BarChart3, CornerDownRight, Database, GitBranch, MessageSquare, Shield } from "lucide-react";
import type { RefObject } from "react";
import { ChatComposer } from "@/components/chat/ChatComposer";

export interface EmptyChatHomeProps {
  persona: string;
  personaLabel: string;
  scopeNote: string;
  approvalMode?: ApprovalMode;
  onApprovalModeChange?: (mode: ApprovalMode) => void;
  question: string;
  onQuestionChange: (value: string) => void;
  onSubmit: () => void;
  onSelectSuggestion: (prompt: string, autoSubmit?: boolean) => void;
  busy: boolean;
  waiting: boolean;
  textareaRef?: RefObject<HTMLTextAreaElement>;
}

const PERSONA_SUGGESTIONS: Record<string, string[]> = {
  sales_south: [
    "Số lượng đơn hàng theo trạng thái trong khu vực miền Nam là bao nhiêu?",
    "Doanh thu thuần theo từng kênh bán trong quý gần nhất như thế nào?",
    "Vì sao doanh thu thuần tháng 9/2026 giảm so với tháng 8/2026?",
    "Top 5 ngành hàng có giá trị đơn hàng cao nhất và tỷ lệ hoàn trả tương ứng?",
  ],
  marketing: [
    "Doanh thu và số đơn hàng theo từng kênh marketing trong 6 tháng gần đây?",
    "Tỷ lệ chuyển đổi và giá trị đơn hàng trung bình (AOV) giữa Shopee và Website chênh lệch ra sao?",
    "Vì sao tỷ lệ hoàn trả đơn hàng tăng đột biến trong tháng vừa qua?",
    "Ngành hàng nào đóng góp tăng trưởng đơn hàng mới tốt nhất theo tháng?",
  ],
  hr: [
    "Thống kê số lượng đơn hàng được xử lý theo nhóm vận hành và trạng thái giao hàng?",
    "Tỷ lệ giao hàng đúng hạn theo khu vực trong quý gần nhất là bao nhiêu?",
    "So sánh khối lượng xử lý đơn hàng giữa các tháng gần đây?",
    "Phân bổ trạng thái đơn hàng theo từng kênh bán hiện nay?",
  ],
  data_admin: [
    "So sánh tổng doanh thu thuần giữa các khu vực Bắc, Trung, Nam theo tháng?",
    "Số lượng đơn hàng theo trạng thái trên toàn hệ thống hiện nay là bao nhiêu?",
    "Vì sao doanh thu thuần tháng 9/2026 giảm so với tháng 8/2026?",
    "Top 10 sản phẩm có doanh thu cao nhất và tỷ trọng đóng góp toàn sàn?",
  ],
};

const CAPABILITIES = [
  {
    id: "sql",
    tag: "SQL Q&A",
    variant: "info" as const,
    icon: Database,
    title: "Truy vấn có kiểm chứng",
    description: "Sinh SQL read-only an toàn, tự sửa lỗi và gắn nguồn bảng/chỉ số.",
    starter: "Số lượng đơn hàng theo trạng thái là bao nhiêu?",
  },
  {
    id: "viz",
    tag: "Biểu đồ OpenUI",
    variant: "success" as const,
    icon: BarChart3,
    title: "Trực quan & đối chiếu",
    description: "Biểu đồ tự động theo loại dữ liệu, bấm dẫn chứng để tô sáng dòng.",
    starter: "Doanh thu theo từng khu vực như thế nào?",
  },
  {
    id: "rca",
    tag: "Phân tích RCA",
    variant: "warning" as const,
    icon: GitBranch,
    title: "Nguyên nhân gốc HITL",
    description: "Phân rã hai chiều ngang-dọc với bước duyệt kế hoạch trước khi chạy.",
    starter: "Vì sao doanh thu thuần tháng 9/2026 giảm so với tháng 8/2026?",
  },
  {
    id: "multiturn",
    tag: "Đa lượt",
    variant: "neutral" as const,
    icon: MessageSquare,
    title: "So sánh theo mạch hỏi",
    description: "Giữ nguyên ngữ cảnh hội thoại để đào sâu từng phân khúc liên tiếp.",
    starter: "So sánh doanh thu và số đơn hàng theo kênh bán hàng trong tháng gần nhất?",
  },
];

export function EmptyChatHome({
  persona,
  personaLabel,
  scopeNote,
  approvalMode,
  onApprovalModeChange,
  question,
  onQuestionChange,
  onSubmit,
  onSelectSuggestion,
  busy,
  waiting,
  textareaRef,
}: EmptyChatHomeProps) {
  const suggestions = PERSONA_SUGGESTIONS[persona] ?? PERSONA_SUGGESTIONS.sales_south;
  const isAdmin = persona === "data_admin";

  return (
    <div className="nao-scrollbar relative flex min-h-full flex-1 flex-col items-center overflow-x-hidden overflow-y-auto px-4 py-8 md:py-14">
      <svg
        aria-hidden="true"
        viewBox="0 0 360 360"
        className="pointer-events-none absolute top-1/2 left-1/2 size-[340px] -translate-x-1/2 -translate-y-[64%] text-foreground opacity-[0.035] dark:opacity-[0.055]"
      >
        <g fill="none" stroke="currentColor" strokeWidth="1">
          <rect x="70" y="70" width="220" height="220" rx="44" transform="rotate(45 180 180)" />
          <rect x="108" y="108" width="144" height="144" rx="28" transform="rotate(45 180 180)" />
          <circle cx="180" cy="180" r="138" strokeDasharray="4 8" />
          <line x1="180" y1="24" x2="180" y2="336" />
          <line x1="24" y1="180" x2="336" y2="180" />
        </g>
      </svg>

      <div className="relative z-10 mx-auto my-auto flex w-full max-w-3xl flex-col items-center">
        <Tag
          size="sm"
          variant={isAdmin ? "warning" : "info"}
          icon={<Shield className="size-3" aria-hidden="true" />}
          text={`${personaLabel} · ${scopeNote}`}
        />

        <h1 className="mt-4 mb-6 text-center font-display text-2xl font-semibold tracking-tight text-foreground md:text-3xl">
          Bạn muốn phân tích dữ liệu gì?
        </h1>

        <ChatComposer
          value={question}
          onChange={onQuestionChange}
          onSubmit={onSubmit}
          persona={persona}
          personaLabel={personaLabel}
          approvalMode={approvalMode}
          onApprovalModeChange={onApprovalModeChange}
          busy={busy}
          waiting={waiting}
          docked={false}
          textareaRef={textareaRef}
        />

        <div className="mt-7 w-full">
          <p className="mb-2 px-1 text-xs font-medium text-muted-foreground">
            Gợi ý phân tích từ dữ liệu của bạn
          </p>
          <div className="stagger-children flex flex-col gap-0.5">
            {suggestions.map((prompt) => (
              <button
                key={prompt}
                type="button"
                disabled={busy || waiting}
                onClick={() => onSelectSuggestion(prompt, true)}
                className="group flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              >
                <CornerDownRight
                  className="size-3.5 shrink-0 text-muted-foreground/70 transition-transform group-hover:translate-x-0.5 group-hover:text-primary"
                  aria-hidden="true"
                />
                <span className="truncate">{prompt}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="mt-8 grid w-full grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {CAPABILITIES.map((cap) => {
            const Icon = cap.icon;
            return (
              <button
                key={cap.id}
                type="button"
                disabled={busy || waiting}
                onClick={() => onSelectSuggestion(cap.starter, false)}
                className="text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-xl"
              >
                <Card
                  variant="sunk"
                  width="full"
                  className="h-full border border-border/80 p-3 transition-colors hover:border-primary/40 hover:bg-card"
                >
                  <div className="flex items-center justify-between gap-2">
                    <Tag
                      size="sm"
                      variant={cap.variant}
                      icon={<Icon className="size-3" aria-hidden="true" />}
                      text={cap.tag}
                    />
                  </div>
                  <p className="mt-2.5 text-xs font-semibold text-foreground">{cap.title}</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    {cap.description}
                  </p>
                </Card>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
