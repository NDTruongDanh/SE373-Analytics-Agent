import {
  Button,
  Callout,
  Card,
  CardHeader,
  Steps,
  StepsItem,
  Tag,
} from "@openuidev/react-ui";
import { ArrowRight, CheckCircle2, Clock, ShieldCheck, UserCheck } from "lucide-react";
import { useInRouterContext, useNavigate } from "react-router";
import { useOptionalWorkspace } from "@/contexts/WorkspaceContext";

const FALLBACK_SCOPE_NOTES: Record<string, { label: string; scopeNote: string }> = {
  sales_south: {
    label: "Kinh doanh miền Nam",
    scopeNote: "Giới hạn dữ liệu theo region_group = 'Nam'; ẩn cột PII khách hàng & lương nhân sự.",
  },
  marketing: {
    label: "Marketing",
    scopeNote: "Truy cập chỉ số kênh bán, khuyến mãi và chuyển đổi; ẩn cột PII khách hàng.",
  },
  hr: {
    label: "Nhân sự",
    scopeNote: "Phạm vi dữ liệu nhân sự theo chính sách vai trò; tuân thủ kiểm soát PII và audit.",
  },
  data_admin: {
    label: "Quản trị dữ liệu",
    scopeNote: "Toàn quyền đọc phân tích qua agent_ro và đồng bộ Semantic Vector Index.",
  },
};

function OpenApprovalButton() {
  const navigate = useNavigate();
  return (
    <Button
      type="button"
      variant="primary"
      size="small"
      iconRight={<ArrowRight className="size-3.5" aria-hidden="true" />}
      onClick={() => navigate("/")}
    >
      Mở phiên phê duyệt
    </Button>
  );
}

export function ApprovalsPage() {
  const workspace = useOptionalWorkspace();
  const inRouter = useInRouterContext();
  const pendingApproval = workspace?.pendingApproval ?? null;
  const activePersona = workspace?.persona ?? "sales_south";
  const personaMeta =
    workspace?.personas.find((p) => p.value === activePersona) ??
    FALLBACK_SCOPE_NOTES[activePersona] ??
    FALLBACK_SCOPE_NOTES["sales_south"]!;

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 px-4 py-6 sm:px-6 lg:px-8">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-5">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <Tag
              variant="info"
              size="sm"
              className="w-fit"
              icon={<ShieldCheck className="size-3" aria-hidden="true" />}
              text="UC-05 · UC-07 · Human-in-the-Loop"
            />
          </div>
          <h1 className="m-0 text-2xl font-semibold tracking-tight text-foreground">
            Phê duyệt truy vấn &amp; Kế hoạch
          </h1>
          <p className="m-0 text-sm text-muted-foreground">
            Hàng đợi kiểm duyệt kế hoạch phân tích nguyên nhân gốc rễ (RCA), câu hỏi làm rõ và truy
            vấn chi phí cao trước khi thực thi.
          </p>
        </div>
      </header>

      {pendingApproval ? (
        <Card variant="card" width="full" className="space-y-4 border-primary/35 text-xs">
          <CardHeader
            icon={<Clock className="size-4 text-primary" aria-hidden="true" />}
            title={
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-foreground">
                  Yêu cầu đang chờ phê duyệt
                </span>
                <Tag
                  variant="warning"
                  size="sm"
                  text={
                    pendingApproval.kind === "plan"
                      ? "Duyệt kế hoạch UC-05"
                      : "Làm rõ ngữ cảnh"
                  }
                />
                <Tag variant="neutral" size="sm" text={`Persona: ${pendingApproval.persona}`} />
              </div>
            }
            subtitle={pendingApproval.question}
            actions={
              inRouter ? (
                <OpenApprovalButton />
              ) : (
                <Button
                  type="button"
                  variant="primary"
                  size="small"
                  iconRight={<ArrowRight className="size-3.5" aria-hidden="true" />}
                >
                  Mở phiên phê duyệt
                </Button>
              )
            }
          />

          <Callout
            variant="warning"
            title="Phiên phân tích đang tạm dừng tại LangGraph interrupt()"
            description={
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px]">
                <span>runId: {pendingApproval.runId}</span>
                {pendingApproval.checkpointId && (
                  <span>checkpointId: {pendingApproval.checkpointId}</span>
                )}
                {pendingApproval.threadId && <span>threadId: {pendingApproval.threadId}</span>}
                <span>tạo lúc: {pendingApproval.createdAt}</span>
              </div>
            }
          />
        </Card>
      ) : (
        <Card variant="card" width="full" className="space-y-4 text-xs">
          <CardHeader
            icon={<CheckCircle2 className="size-4 text-primary" aria-hidden="true" />}
            title={<span className="text-sm font-semibold text-foreground">Hàng đợi phê duyệt</span>}
            subtitle="Khi LangGraph tạm dừng tại interrupt() cho UC-05 hoặc UC-07, yêu cầu cần duyệt sẽ xuất hiện ngay tại đây."
          />

          <Callout
            variant="info"
            title="Hàng đợi đang trống"
            description="Chưa có yêu cầu nào đang chờ phê duyệt trong phiên hiện tại. Khi bạn đặt câu hỏi phân tích nguyên nhân (RCA) hoặc gặp truy vấn cần làm rõ ở Trợ lý phân tích, trạng thái chờ duyệt sẽ tự động đồng bộ vào trang này."
          />
        </Card>
      )}

      <div className="grid gap-5 lg:grid-cols-3">
        <Card variant="card" width="full" className="space-y-4 text-xs lg:col-span-2">
          <CardHeader
            icon={<ShieldCheck className="size-4 text-primary" aria-hidden="true" />}
            title={
              <span className="text-sm font-semibold text-foreground">
                Quy trình kiểm duyệt HITL (3 bước)
              </span>
            }
            subtitle="Mô hình bảo đảm độ tin cậy: LLM đề xuất, harness và con người kiểm soát thực thi."
          />

          <Steps>
            <StepsItem
              title="1. Đề xuất kế hoạch (Plan Proposal)"
              details="Agent xác nhận biến động kỳ cơ sở, lập cây phân rã chiều ngang (Region → Channel → Category → Product) và chiều dọc (Orders × AOV), rồi tạm dừng tại checkpoint."
            />
            <StepsItem
              title="2. Con người kiểm duyệt & chỉnh sửa (Human Review / Edit)"
              details="Chuyên viên xem xét kỳ mốc, bật/tắt nhánh, sắp xếp ưu tiên hoặc bổ sung phân đoạn tùy chỉnh. Khóa checkpointId ngăn xung đột 409 khi có phiên chạy song song."
            />
            <StepsItem
              title="3. Thực thi có kiểm toán (Audited Execution)"
              details="Mọi truy vấn SQL sau duyệt đi qua sqlGuard → AccessPolicy (row_scope & PII) → agent_ro → kiểm chứng K7 Waterfall và lưu vết ẩn PII vào traces/*.jsonl."
            />
          </Steps>
        </Card>

        <Card variant="card" width="full" className="space-y-3.5 text-xs">
          <CardHeader
            icon={<UserCheck className="size-4 text-primary" aria-hidden="true" />}
            title={
              <span className="text-sm font-semibold text-foreground">
                Phạm vi vai trò hiện tại
              </span>
            }
            subtitle="Áp dụng tự động bởi MCP AccessPolicy."
          />

          <div className="space-y-2 rounded-lg border border-border bg-muted/35 p-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <Tag variant="success" size="sm" text={personaMeta.label} />
              <Tag
                variant="neutral"
                size="sm"
                text={activePersona}
                styles={{ fontFamily: "var(--openui-font-code, monospace)" }}
              />
            </div>
            <p className="m-0 leading-relaxed text-muted-foreground">{personaMeta.scopeNote}</p>
          </div>

          <ul className="m-0 list-disc space-y-1.5 pl-4 text-muted-foreground">
            <li>Chỉ cho phép truy vấn đọc (SELECT / WITH) qua vai trò agent_ro.</li>
            <li>Cột PII nhạy cảm bị che tự động và chặn dùng trong điều kiện lọc.</li>
            <li>Dữ liệu phản hồi được rà soát PII trước khi gửi qua SSE.</li>
          </ul>
        </Card>
      </div>
    </div>
  );
}
