import { Input, ListBlock, ListItem, Tag } from "@openuidev/react-ui";
import {
  Activity,
  BellRing,
  BookOpen,
  CornerDownRight,
  MessageSquare,
  Plus,
  ShieldCheck,
  Sparkles,
  UserCheck,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { useWorkspace } from "@/contexts/WorkspaceContext";

export interface CommandMenuProps {
  personaSwitchDisabled: boolean;
}

const ROUTE_COMMANDS = [
  { id: "route-chat", to: "/", title: "Trợ lý phân tích", subtitle: "Hỏi dữ liệu bằng ngôn ngữ tự nhiên", icon: MessageSquare },
  { id: "route-alerts", to: "/alerts", title: "Cảnh báo", subtitle: "Theo dõi biến động bất thường", icon: BellRing },
  { id: "route-dictionary", to: "/dictionary", title: "Từ điển dữ liệu", subtitle: "Chỉ số, bảng và đồng bộ semantic", icon: BookOpen },
  { id: "route-approvals", to: "/approvals", title: "Phê duyệt", subtitle: "Hàng đợi duyệt kế hoạch phân tích", icon: ShieldCheck },
  { id: "route-evals", to: "/evals", title: "Trace & Eval", subtitle: "Nhật ký phiên và đánh giá độ chính xác", icon: Activity },
];

const STARTER_PROMPTS = [
  "Số lượng đơn hàng theo trạng thái là bao nhiêu?",
  "Doanh thu thuần theo từng khu vực trong tháng gần nhất?",
  "Vì sao doanh thu thuần tháng này biến động so với tháng trước?",
  "Top 5 danh mục sản phẩm có tỷ lệ hoàn trả cao nhất?",
];

export function CommandMenu({ personaSwitchDisabled }: CommandMenuProps) {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const {
    commandMenuOpen,
    setCommandMenuOpen,
    persona,
    setPersona,
    personas,
    threads,
    selectThread,
    startNewChat,
    setActivePromptDraft,
  } = useWorkspace();

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandMenuOpen(!commandMenuOpen);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [commandMenuOpen, setCommandMenuOpen]);

  useEffect(() => {
    if (!commandMenuOpen) {
      setQuery("");
    }
  }, [commandMenuOpen]);

  const normalized = query.trim().toLowerCase();

  const filteredRoutes = useMemo(
    () =>
      ROUTE_COMMANDS.filter(
        (item) =>
          !normalized ||
          item.title.toLowerCase().includes(normalized) ||
          item.subtitle.toLowerCase().includes(normalized),
      ),
    [normalized],
  );

  const filteredThreads = useMemo(
    () =>
      threads.filter(
        (item) => !normalized || item.title.toLowerCase().includes(normalized),
      ),
    [normalized, threads],
  );

  const filteredPersonas = useMemo(
    () =>
      personas.filter(
        (item) =>
          !normalized ||
          item.label.toLowerCase().includes(normalized) ||
          item.scopeNote.toLowerCase().includes(normalized) ||
          item.value.toLowerCase().includes(normalized),
      ),
    [normalized, personas],
  );

  const filteredPrompts = useMemo(
    () =>
      STARTER_PROMPTS.filter(
        (prompt) => !normalized || prompt.toLowerCase().includes(normalized),
      ),
    [normalized],
  );

  const showNewChat =
    !normalized || "cuộc hội thoại mới new chat".includes(normalized);
  const hasAnyResults =
    showNewChat ||
    filteredRoutes.length > 0 ||
    filteredThreads.length > 0 ||
    filteredPersonas.length > 0 ||
    filteredPrompts.length > 0;

  return (
    <Dialog open={commandMenuOpen} onOpenChange={setCommandMenuOpen}>
      <DialogContent className="max-w-xl gap-3 overflow-hidden p-0">
        <div className="border-b border-border px-4 pb-3 pt-4">
          <DialogTitle className="text-sm font-semibold text-foreground">
            Bảng lệnh nhanh
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            Chuyển trang, mở cuộc hội thoại, đổi vai trò hoặc chọn câu hỏi mẫu.
          </DialogDescription>
          <div className="mt-3">
            <Input
              autoFocus
              size="small"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Tìm trang, cuộc hội thoại, vai trò hoặc câu hỏi..."
              aria-label="Tìm kiếm nhanh"
            />
          </div>
        </div>

        <div className="nao-scrollbar max-h-[60vh] space-y-4 overflow-y-auto px-4 pb-4">
          {showNewChat && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Thao tác nhanh
              </div>
              <ListBlock variant="icon" size="small">
                <ListItem
                  title="Cuộc hội thoại mới"
                  subtitle="Bắt đầu phiên phân tích mới cho vai trò hiện tại"
                  icon={<Plus className="size-4 text-primary" aria-hidden="true" />}
                  onClick={() => {
                    startNewChat();
                    setCommandMenuOpen(false);
                    navigate("/");
                  }}
                />
              </ListBlock>
            </div>
          )}

          {filteredRoutes.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Điều hướng
              </div>
              <ListBlock variant="icon" size="small">
                {filteredRoutes.map((item) => {
                  const Icon = item.icon;
                  return (
                    <ListItem
                      key={item.id}
                      title={item.title}
                      subtitle={item.subtitle}
                      icon={<Icon className="size-4" aria-hidden="true" />}
                      onClick={() => {
                        setCommandMenuOpen(false);
                        navigate(item.to);
                      }}
                    />
                  );
                })}
              </ListBlock>
            </div>
          )}

          {filteredThreads.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Cuộc hội thoại gần đây
              </div>
              <ListBlock variant="icon" size="small">
                {filteredThreads.slice(0, 6).map((thread) => (
                  <ListItem
                    key={thread.id}
                    title={thread.title}
                    subtitle={`${thread.messageCount} tin nhắn`}
                    icon={<MessageSquare className="size-4" aria-hidden="true" />}
                    onClick={() => {
                      selectThread(thread.id);
                      setCommandMenuOpen(false);
                      navigate("/");
                    }}
                  />
                ))}
              </ListBlock>
            </div>
          )}

          {filteredPersonas.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Chuyển vai trò
                </span>
                {personaSwitchDisabled && (
                  <Tag text="Đang xử lý" size="sm" variant="warning" />
                )}
              </div>
              <ListBlock variant="icon" size="small">
                {filteredPersonas.map((option) => (
                  <ListItem
                    key={option.value}
                    title={
                      <span className="flex items-center gap-2">
                        <span>{option.label}</span>
                        {option.value === persona && (
                          <Tag text="Đang chọn" size="sm" variant="info" />
                        )}
                      </span>
                    }
                    subtitle={option.scopeNote}
                    icon={<UserCheck className="size-4" aria-hidden="true" />}
                    onClick={() => {
                      if (personaSwitchDisabled) return;
                      setPersona(option.value);
                      setCommandMenuOpen(false);
                    }}
                  />
                ))}
              </ListBlock>
            </div>
          )}

          {filteredPrompts.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Câu hỏi gợi ý
              </div>
              <ListBlock variant="icon" size="small">
                {filteredPrompts.map((prompt) => (
                  <ListItem
                    key={prompt}
                    title={prompt}
                    icon={<CornerDownRight className="size-3.5 text-primary" aria-hidden="true" />}
                    actionIcon={<Sparkles className="size-3.5" aria-hidden="true" />}
                    onClick={() => {
                      setActivePromptDraft(prompt);
                      setCommandMenuOpen(false);
                      navigate("/");
                    }}
                  />
                ))}
              </ListBlock>
            </div>
          )}

          {!hasAnyResults && (
            <p className="py-6 text-center text-xs text-muted-foreground">
              Không tìm thấy kết quả phù hợp với &ldquo;{query}&rdquo;.
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
