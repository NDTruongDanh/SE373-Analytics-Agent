import { useMutation } from "@tanstack/react-query";
import {
  Button,
  Callout,
  Card,
  CardHeader,
  CodeBlock,
  Input,
  MetricIndicatorInline,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Tag,
} from "@openuidev/react-ui";
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  Database,
  Gauge,
  RefreshCw,
  Search,
  Shield,
  Sparkles,
} from "lucide-react";
import { useMemo, useState } from "react";
import { z } from "zod";
import { useOptionalWorkspace } from "@/contexts/WorkspaceContext";
import { cn } from "@/lib/utils";

const ReindexResultSchema = z.object({
  added: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  deleted: z.number().int().nonnegative(),
});

type ReindexResult = z.infer<typeof ReindexResultSchema>;

export interface DictionaryPageProps {
  persona?: string;
}

type HubSectionId = "tables" | "metrics" | "policies" | "skills";

interface ContextHubField {
  name: string;
  type: string;
  role: string;
  notes: string;
}

interface ContextHubItem {
  id: string;
  section: HubSectionId;
  name: string;
  subtitle: string;
  badge: string;
  badgeVariant: "neutral" | "info" | "success" | "warning" | "danger";
  description: string;
  aliases: string[];
  grain?: string;
  sqlSnippet?: string;
  fields: ContextHubField[];
  accessSummary: string;
  accessRules: string[];
  restrictedNote?: string;
}

const HUB_SECTIONS: Array<{
  id: HubSectionId;
  label: string;
  icon: typeof Database;
}> = [
  { id: "tables", label: "Bảng dữ liệu", icon: Database },
  { id: "metrics", label: "Chỉ số & Định nghĩa", icon: Gauge },
  { id: "policies", label: "Quy tắc Join & Policy", icon: Shield },
  { id: "skills", label: "Kỹ năng", icon: Sparkles },
];

const HUB_ITEMS: ContextHubItem[] = [
  {
    id: "table:orders",
    section: "tables",
    name: "orders",
    subtitle: "Một dòng cho mỗi đơn hàng khách đặt",
    badge: "Fact",
    badgeVariant: "info",
    description:
      "Bảng sự kiện trung tâm lưu trạng thái vòng đời đơn hàng và ngày mua. Dùng bảng orders độc lập để đếm số đơn nhằm tránh nhân bản dòng khi join order_items hoặc payments.",
    aliases: ["đơn hàng", "order", "purchase"],
    grain: "1 dòng / order_id",
    sqlSnippet:
      "SELECT status, COUNT(*) AS order_count\nFROM orders\nWHERE purchase_date >= '2026-09-01'\nGROUP BY status\nORDER BY order_count DESC;",
    fields: [
      { name: "order_id", type: "TEXT (PK)", role: "Khóa chính", notes: "Định danh duy nhất của đơn hàng" },
      { name: "customer_id", type: "TEXT (FK)", role: "Join → customers", notes: "Truyền phạm vi hàng region_group qua khách hàng" },
      { name: "channel_id", type: "TEXT (FK)", role: "Join → channels", notes: "Kênh bán (Shopee, Lazada, TikTok, Website)" },
      { name: "status", type: "TEXT", role: "Dimension", notes: "Trạng thái đơn (delivered, returned, cancelled...)" },
      { name: "purchase_date", type: "DATE", role: "Time axis", notes: "Ngày phát sinh giao dịch" },
    ],
    accessSummary: "Phạm vi hàng (row_scope): gián tiếp qua customers.customer_id → region_group.",
    accessRules: [
      "Vai trò sales_south / regional_manager_south tự động giới hạn theo customers.region_group = 'Nam'.",
      "Chỉ cho phép SELECT / WITH qua role agent_ro với statement_timeout.",
      "Đếm số đơn dùng COUNT(DISTINCT order_id) khi đã join order_items hoặc payments.",
    ],
  },
  {
    id: "table:order_items",
    section: "tables",
    name: "order_items",
    subtitle: "Chi tiết từng dòng sản phẩm trong đơn hàng",
    badge: "Large",
    badgeVariant: "warning",
    description:
      "Bảng lớn nhất trong schema Chợ Sen (được đánh dấu large trong gateway catalog). Luôn lọc theo purchase_date hoặc phân đoạn trước khi quét toàn bảng.",
    aliases: ["dòng đơn hàng", "order line", "order item"],
    grain: "1..N dòng / order_id",
    sqlSnippet:
      "SELECT p.category_id, SUM(oi.price_vnd) AS revenue_vnd, SUM(oi.freight_vnd) AS freight_vnd\nFROM order_items oi\nJOIN orders o ON oi.order_id = o.order_id\nJOIN products p ON oi.product_id = p.product_id\nWHERE o.purchase_date >= '2026-09-01'\nGROUP BY p.category_id;",
    fields: [
      { name: "order_item_id", type: "TEXT (PK)", role: "Khóa chính", notes: "Định danh dòng hàng" },
      { name: "order_id", type: "TEXT (FK)", role: "Join → orders", notes: "Truyền row_scope từ orders → customers" },
      { name: "product_id", type: "TEXT (FK)", role: "Join → products", notes: "Liên kết SKU sản phẩm" },
      { name: "seller_id", type: "TEXT (FK)", role: "Join → sellers", notes: "Cửa hàng cung cấp" },
      { name: "price_vnd", type: "NUMERIC", role: "Measure", notes: "Giá trị hàng hóa (VNĐ)" },
      { name: "freight_vnd", type: "NUMERIC", role: "Measure", notes: "Phí vận chuyển dòng hàng (VNĐ)" },
    ],
    accessSummary: "Phạm vi hàng (row_scope): gián tiếp qua orders.order_id → customers.region_group.",
    accessRules: [
      "Bắt buộc có điều kiện lọc hoặc giới hạn khi quét bảng lớn (query_cost policy).",
      "Tổng doanh thu sản phẩm phải tính từ SUM(order_items.price_vnd), không nhân products.price_vnd với số đơn.",
    ],
  },
  {
    id: "table:products",
    section: "tables",
    name: "products",
    subtitle: "Danh mục SKU sản phẩm và thuộc tính vật lý",
    badge: "Global",
    badgeVariant: "success",
    description:
      "Bảng tra cứu dùng chung toàn hệ thống (global) chứa thông tin sản phẩm, ngành hàng và kích thước đóng gói.",
    aliases: ["sản phẩm", "product", "SKU"],
    grain: "1 dòng / product_id",
    sqlSnippet:
      "SELECT c.name_vi, COUNT(*) AS sku_count\nFROM products p\nJOIN categories c ON p.category_id = c.category_id\nGROUP BY c.name_vi;",
    fields: [
      { name: "product_id", type: "TEXT (PK)", role: "Khóa chính", notes: "Mã SKU sản phẩm" },
      { name: "category_id", type: "TEXT (FK)", role: "Join → categories", notes: "Ngành hàng tiếng Việt" },
      { name: "name", type: "TEXT", role: "Attribute", notes: "Tên sản phẩm" },
      { name: "price_vnd", type: "NUMERIC", role: "Catalog price", notes: "Giá niêm yết (không dùng thay order_items.price_vnd)" },
      { name: "weight_g", type: "INTEGER", role: "Attribute", notes: "Khối lượng đóng gói (gram)" },
    ],
    accessSummary: "Phạm vi hàng (row_scope): global — mọi persona được phép tra cứu.",
    accessRules: [
      "Bảng lookup dùng chung, không chứa cột PII.",
      "Doanh thu theo sản phẩm bắt buộc đi qua order_items.",
    ],
  },
  {
    id: "table:customers",
    section: "tables",
    name: "customers",
    subtitle: "Tài khoản người mua và phân vùng địa lý",
    badge: "PII Protected",
    badgeVariant: "danger",
    description:
      "Chứa thông tin khách hàng và cột region_group làm gốc cho chính sách row_scope. Các cột liên hệ nhạy cảm được che hoặc từ chối tùy phạm vi truy cập.",
    aliases: ["khách hàng", "customer", "buyer"],
    grain: "1 dòng / customer_id",
    sqlSnippet:
      "SELECT region_group, province, COUNT(*) AS customer_count\nFROM customers\nGROUP BY region_group, province\nORDER BY customer_count DESC;",
    fields: [
      { name: "customer_id", type: "TEXT (PK)", role: "Khóa chính", notes: "Mã tài khoản khách hàng" },
      { name: "province", type: "TEXT (FK)", role: "Join → regions", notes: "Tỉnh / thành phố trực thuộc TW" },
      { name: "region_group", type: "TEXT", role: "Row-scope key", notes: "Bắc / Trung / Nam (dùng ép predicate)" },
      { name: "name, phone, email, address", type: "TEXT", role: "Sensitive PII", notes: "Che khi chiếu (projection), chặn trong WHERE/GROUP BY" },
    ],
    accessSummary: "Phạm vi hàng (row_scope): direct trên cột region_group.",
    accessRules: [
      "4 cột nhạy cảm (name, phone, email, address) bị che tự động và chặn lọc/nhóm nếu thiếu quyền data:sensitive.",
      "Trace và câu trả lời luôn đi qua bộ quét PII trước khi phát SSE.",
    ],
    restrictedNote: "Không bao giờ xuất giá trị thô của phone, email, address ra giao diện hoặc trace.",
  },
  {
    id: "metric:revenue",
    section: "metrics",
    name: "revenue (revenue_vnd)",
    subtitle: "Tổng doanh thu hàng hóa theo VNĐ",
    badge: "Additive",
    badgeVariant: "success",
    description:
      "Tổng giá trị hàng hóa (GMV / net revenue) tính bằng tổng order_items.price_vnd trên tập đơn đã lọc. Bảo vệ chống fan-out bằng cách tổng hợp sau khi join order_items.",
    aliases: ["doanh thu", "revenue", "revenue_vnd", "GMV"],
    sqlSnippet:
      "SELECT c.region_group, SUM(oi.price_vnd) AS revenue_vnd\nFROM orders o\nJOIN customers c ON o.customer_id = c.customer_id\nJOIN order_items oi ON o.order_id = oi.order_id\nWHERE o.status = 'delivered'\nGROUP BY c.region_group;",
    fields: [
      { name: "Bảng nguồn", type: "orders, order_items", role: "Source", notes: "Join theo order_id" },
      { name: "Loại chỉ số", type: "Additive", role: "UC-05 RCA", notes: "Hỗ trợ Waterfall cộng tính & LMDI-I (Orders × AOV)" },
      { name: "Đơn vị", type: "VNĐ", role: "Format", notes: "Hiển thị triệu / tỷ VNĐ" },
    ],
    accessSummary: "Thừa hưởng row_scope từ orders → customers.region_group.",
    accessRules: [
      "Chống fan-out: không cộng lặp price_vnd khi join thêm bảng payments.",
      "Trong UC-05 RCA, biến động doanh thu phân rã theo chiều ngang (Region → Channel → Category → Product) và chiều dọc (Orders × AOV).",
    ],
  },
  {
    id: "metric:aov",
    section: "metrics",
    name: "aov (average_order_value)",
    subtitle: "Giá trị trung bình trên mỗi đơn hàng",
    badge: "Ratio",
    badgeVariant: "info",
    description:
      "Doanh thu hàng hóa chia cho số đơn hàng duy nhất (COUNT(DISTINCT o.order_id)) trên cùng một tập bộ lọc. Tử số và mẫu số bắt buộc dùng chung điều kiện lọc.",
    aliases: ["giá trị đơn trung bình", "AOV", "average basket", "average_order_value"],
    sqlSnippet:
      "SELECT\n  SUM(oi.price_vnd) / NULLIF(COUNT(DISTINCT o.order_id), 0) AS aov_vnd\nFROM orders o\nJOIN order_items oi ON o.order_id = oi.order_id\nWHERE o.status = 'delivered';",
    fields: [
      { name: "Tử số", type: "SUM(order_items.price_vnd)", role: "Numerator", notes: "Tổng doanh thu hàng hóa" },
      { name: "Mẫu số", type: "COUNT(DISTINCT orders.order_id)", role: "Denominator", notes: "Số đơn hàng duy nhất" },
      { name: "Loại chỉ số", type: "Ratio", role: "UC-05 RCA", notes: "Phân rã Rate + Mix Effects (chống nghịch lý Simpson)" },
    ],
    accessSummary: "Áp dụng đồng bộ row_scope cho cả tử số và mẫu số.",
    accessRules: [
      "Luôn dùng NULLIF(..., 0) để tránh chia cho 0.",
      "Không tính trung bình cộng của các AOV phân đoạn mà không có trọng số đơn hàng.",
    ],
  },
  {
    id: "metric:conversion_rate",
    section: "metrics",
    name: "conversion_rate & return_rate",
    subtitle: "Tỷ lệ chuyển đổi hoàn tất & tỷ lệ hoàn trả đơn",
    badge: "Ratio",
    badgeVariant: "warning",
    description:
      "Các chỉ số tỷ lệ theo vòng đời đơn hàng (delivered / total_orders hoặc returned / total_orders), được giám sát liên tục trong UC-10 Anomaly Detection.",
    aliases: ["conversion_rate", "tỷ lệ hoàn tất", "return_rate", "tỷ lệ hoàn trả"],
    sqlSnippet:
      "SELECT\n  AVG(CASE WHEN status = 'delivered' THEN 1.0 ELSE 0.0 END) AS conversion_rate,\n  AVG(CASE WHEN status = 'returned' THEN 1.0 ELSE 0.0 END) AS return_rate\nFROM orders\nWHERE purchase_date >= '2026-09-01';",
    fields: [
      { name: "Bảng nguồn", type: "orders", role: "Source", notes: "Dựa trên cột status và purchase_date" },
      { name: "Đơn vị", type: "Phần trăm (%)", role: "Format", notes: "Giá trị gốc [0, 1], hiển thị × 100%" },
      { name: "Ngưỡng giám sát", type: "z-score + WoW%", role: "UC-10", notes: "Yêu cầu min_support để tránh nhiễu mẫu nhỏ" },
    ],
    accessSummary: "Phạm vi hàng theo orders → customers.region_group.",
    accessRules: [
      "Kiểm tra min_support trước khi phát cảnh báo đột biến.",
      "Phân rã nguyên nhân bằng Rate + Mix Effects khi so sánh hai kỳ.",
    ],
  },
  {
    id: "policy:row_scope",
    section: "policies",
    name: "region_group Row-Scope",
    subtitle: "Chính sách phân vùng hàng theo vai trò MCP",
    badge: "AccessPolicy",
    badgeVariant: "danger",
    description:
      "Định nghĩa trong policies/row_scope.yaml: mọi bảng mà role bị giới hạn theo vùng đọc được phải có đường dẫn lineage tới region_group (direct, via, hoặc global), nếu không gateway sẽ chặn truy vấn (fail-closed).",
    aliases: ["row_scope", "region_group", "sales_south", "RLS"],
    sqlSnippet:
      "-- Ví dụ predicate do AccessPolicy tự động kiểm chứng / áp dụng:\nWHERE customers.region_group = 'Nam'",
    fields: [
      { name: "customers, sellers, regions", type: "direct", role: "Trực tiếp", notes: "Có sẵn cột region_group" },
      { name: "orders", type: "via customers", role: "Gián tiếp", notes: "orders.customer_id = customers.customer_id" },
      { name: "order_items, payments, reviews", type: "via orders", role: "Gián tiếp", notes: "Liên kết qua order_id → orders → customers" },
      { name: "products, categories, channels, promotions", type: "global", role: "Dùng chung", notes: "Bảng danh mục chung toàn quốc" },
    ],
    accessSummary: "Fail-closed tại mcp-server: auth → scope → zod → sqlGuard → AccessPolicy → executor → PII scan → audit.",
    accessRules: [
      "sales_south và regional_manager_south chỉ nhìn thấy dữ liệu region_group = 'Nam'.",
      "Bảng employees và cột customers PII bị chặn nếu thiếu quyền data:sensitive.",
      "Không bao giờ truy cập trực tiếp pg từ agent hoặc web; mọi truy vấn đi qua MCP run_query.",
    ],
  },
  {
    id: "skill:analytics_workflow",
    section: "skills",
    name: "Declarative UC Skills",
    subtitle: "Bộ kỹ năng khai báo trong skills/*/SKILL.md",
    badge: "Skills",
    badgeVariant: "success",
    description:
      "Các kỹ năng khai báo thuần Markdown/YAML hướng dẫn agent chọn bảng, chuẩn hóa công thức chỉ số, kiểm chứng biểu đồ UC-03 và quy trình phân rã nguyên nhân UC-05 mà không chứa mã thực thi hay thông tin xác thực.",
    aliases: ["SKILL.md", "UC-01", "UC-03", "UC-05", "UC-10"],
    fields: [
      { name: "UC-01 Text-to-SQL", type: "ValidatedQueryExecutor", role: "SQL", notes: "Describe chọn lọc → generate → pre-check → run_query → sửa lỗi ≤3 lần" },
      { name: "UC-02 Semantic Layer", type: "pgvector", role: "Retrieval", notes: "Đồng bộ chunk semantic/*.yaml qua POST /api/semantic/reindex" },
      { name: "UC-03 Chart & Verification", type: "InsightReport", role: "Viz", notes: "Xác minh số liệu và dẫn chứng từng ô trước khi hiển thị" },
      { name: "UC-05 Root Cause Analysis", type: "HITL Interrupt", role: "RCA", notes: "Duyệt kế hoạch, Waterfall K7, Rate+Mix và LMDI-I" },
    ],
    accessSummary: "Skills chỉ mang tính khai báo; mọi kiểm soát bảo mật thực thi bằng code trong harness.",
    accessRules: [
      "Không chứa script chạy trực tiếp, không kết nối DB, không chứa secret.",
      "Node tổng hợp kết quả chạy không gắn tool (structured output only) để tránh prompt injection từ nội dung reviews.",
    ],
  },
];

async function triggerReindex(persona: string): Promise<ReindexResult> {
  const response = await fetch("/api/semantic/reindex", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ persona }),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(body || `Không thể cập nhật chỉ mục (HTTP ${response.status}).`);
  }
  return ReindexResultSchema.parse(await response.json());
}

export function DictionaryPage({ persona: personaProp }: DictionaryPageProps) {
  const workspace = useOptionalWorkspace();
  const persona = personaProp ?? workspace?.persona ?? "sales_south";
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string>(HUB_ITEMS[0]!.id);
  const [collapsedSections, setCollapsedSections] = useState<Record<HubSectionId, boolean>>({
    tables: false,
    metrics: false,
    policies: false,
    skills: false,
  });

  const reindex = useMutation({
    mutationFn: () => triggerReindex(persona),
  });

  const isAdmin = persona === "data_admin";

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return HUB_ITEMS;
    return HUB_ITEMS.filter((item) => {
      const haystack = `${item.name} ${item.subtitle} ${item.description} ${item.aliases.join(" ")}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [searchQuery]);

  const activeItem =
    filteredItems.find((item) => item.id === selectedId) ??
    filteredItems[0] ??
    HUB_ITEMS[0]!;

  function toggleSection(sectionId: HubSectionId) {
    setCollapsedSections((prev) => ({
      ...prev,
      [sectionId]: !prev[sectionId],
    }));
  }

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 px-4 py-6 sm:px-6 lg:px-8">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-5">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <Tag
              variant="info"
              size="sm"
              className="w-fit"
              icon={<BookOpen className="size-3" aria-hidden="true" />}
              text="UC-02 · Context Hub & Semantic Layer"
            />
          </div>
          <h1 className="m-0 text-2xl font-semibold tracking-tight text-foreground">
            Từ điển dữ liệu &amp; Chỉ số
          </h1>
          <p className="m-0 text-sm text-muted-foreground">
            Khám phá bảng dữ liệu, định nghĩa chỉ số, quy tắc nối bảng, chính sách row-scope và đồng bộ
            chỉ mục vector ngữ nghĩa.
          </p>
        </div>
      </header>

      <Card variant="card" width="full" className="space-y-4">
        <CardHeader
          icon={<RefreshCw className="size-4 text-primary" aria-hidden="true" />}
          title={
            <span className="text-sm font-semibold text-foreground">
              Semantic Vector Index (Đồng bộ kho tri thức)
            </span>
          }
          subtitle={
            <span>
              Chỉ vai trò Quản trị dữ liệu (<code>data_admin</code>) mới có quyền gọi{" "}
              <code>POST /api/semantic/reindex</code>.
            </span>
          }
          actions={
            <Button
              type="button"
              variant={isAdmin ? "primary" : "secondary"}
              size="small"
              disabled={!isAdmin || reindex.isPending}
              iconLeft={
                <RefreshCw
                  className={cn("size-3.5", reindex.isPending && "animate-spin")}
                  aria-hidden="true"
                />
              }
              onClick={() => reindex.mutate()}
            >
              {reindex.isPending ? "Đang đồng bộ…" : "Re-index Changed Chunks"}
            </Button>
          }
        />

        {!isAdmin && (
          <Callout
            variant="info"
            title="Cần quyền Quản trị dữ liệu"
            description="Hãy chuyển vai trò ở góc trên bên phải sang Quản trị dữ liệu (data_admin) để kích hoạt đồng bộ chỉ mục ngữ nghĩa."
          />
        )}

        {reindex.isError && (
          <Callout
            variant="danger"
            role="alert"
            title="Lỗi đồng bộ chỉ mục"
            description={
              reindex.error instanceof Error ? reindex.error.message : "Lỗi đồng bộ chỉ mục."
            }
          />
        )}

        {reindex.isSuccess && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <Tag variant="success" size="sm" text={`Added: ${reindex.data.added}`} />
              <Tag variant="info" size="sm" text={`Updated: ${reindex.data.updated}`} />
              <Tag variant="neutral" size="sm" text={`Skipped: ${reindex.data.skipped}`} />
              <Tag variant="warning" size="sm" text={`Deleted: ${reindex.data.deleted}`} />
            </div>
            <div className="grid gap-2.5 sm:grid-cols-4">
              <Card variant="sunk" width="full">
                <MetricIndicatorInline value={String(reindex.data.added)} subtext="Chunks mới" />
              </Card>
              <Card variant="sunk" width="full">
                <MetricIndicatorInline
                  value={String(reindex.data.updated)}
                  subtext="Chunks cập nhật"
                />
              </Card>
              <Card variant="sunk" width="full">
                <MetricIndicatorInline value={String(reindex.data.skipped)} subtext="Không đổi" />
              </Card>
              <Card variant="sunk" width="full">
                <MetricIndicatorInline value={String(reindex.data.deleted)} subtext="Đã xóa" />
              </Card>
            </div>
          </div>
        )}
      </Card>

      <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
        <aside className="w-full shrink-0 lg:w-72" aria-label="Danh mục Context Hub">
          <Card variant="card" width="full" className="space-y-3">
            <div className="relative">
              <label htmlFor="context-hub-search" className="sr-only">
                Tìm kiếm bảng, chỉ số hoặc quy tắc
              </label>
              <Input
                id="context-hub-search"
                type="search"
                size="small"
                placeholder="Tìm bảng, chỉ số, policy..."
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
              />
            </div>

            <nav className="space-y-2 text-xs">
              {HUB_SECTIONS.map((section) => {
                const sectionItems = filteredItems.filter((item) => item.section === section.id);
                const isCollapsed = collapsedSections[section.id];
                const Icon = section.icon;
                return (
                  <div key={section.id} className="space-y-1">
                    <button
                      type="button"
                      onClick={() => toggleSection(section.id)}
                      aria-expanded={!isCollapsed}
                      className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left font-semibold text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        {isCollapsed ? (
                          <ChevronRight className="size-3.5" aria-hidden="true" />
                        ) : (
                          <ChevronDown className="size-3.5" aria-hidden="true" />
                        )}
                        <Icon className="size-3.5 text-primary" aria-hidden="true" />
                        <span>{section.label}</span>
                      </span>
                      <span className="tabular-nums text-[11px]">{sectionItems.length}</span>
                    </button>

                    {!isCollapsed && sectionItems.length > 0 && (
                      <ul className="m-0 list-none space-y-0.5 pl-3">
                        {sectionItems.map((item) => {
                          const isSelected = activeItem.id === item.id;
                          return (
                            <li key={item.id}>
                              <button
                                type="button"
                                onClick={() => setSelectedId(item.id)}
                                className={cn(
                                  "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors",
                                  isSelected
                                    ? "bg-accent font-semibold text-accent-foreground"
                                    : "text-foreground hover:bg-muted/50",
                                )}
                              >
                                <span className="truncate font-mono text-[12px]">{item.name}</span>
                                <Tag variant={item.badgeVariant} size="sm" text={item.badge} />
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                );
              })}

              {filteredItems.length === 0 && (
                <div className="flex flex-col items-center gap-1.5 py-6 text-center text-muted-foreground">
                  <Search className="size-4" aria-hidden="true" />
                  <span>Không tìm thấy mục nào khớp từ khóa.</span>
                </div>
              )}
            </nav>
          </Card>
        </aside>

        <section className="min-w-0 flex-1" aria-label="Chi tiết mục ngữ nghĩa">
          <Card variant="card" width="full" className="space-y-4 text-xs">
            <CardHeader
              title={
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-base font-semibold text-foreground">
                    {activeItem.name}
                  </span>
                  <Tag variant={activeItem.badgeVariant} size="sm" text={activeItem.badge} />
                  {activeItem.grain && (
                    <Tag variant="neutral" size="sm" text={`Grain: ${activeItem.grain}`} />
                  )}
                </div>
              }
              subtitle={activeItem.subtitle}
            />

            <Tabs defaultValue="description">
              <TabsList>
                <TabsTrigger value="description" text="Mô tả" />
                <TabsTrigger value="schema" text="Cấu trúc & Cột" />
                <TabsTrigger value="access" text="Quy tắc truy cập" />
              </TabsList>

              <TabsContent value="description" className="space-y-4 pt-3">
                <p className="m-0 text-sm leading-relaxed text-foreground">
                  {activeItem.description}
                </p>

                {activeItem.aliases.length > 0 && (
                  <div className="space-y-1.5">
                    <span className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                      Tên gọi &amp; từ đồng nghĩa (Aliases)
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {activeItem.aliases.map((alias) => (
                        <Tag key={alias} variant="neutral" size="sm" text={alias} />
                      ))}
                    </div>
                  </div>
                )}

                {activeItem.sqlSnippet && (
                  <div className="space-y-1.5">
                    <span className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                      Mẫu SQL chuẩn tham khảo
                    </span>
                    <CodeBlock language="sql" codeString={activeItem.sqlSnippet} />
                  </div>
                )}
              </TabsContent>

              <TabsContent value="schema" className="space-y-3 pt-3">
                <div className="overflow-hidden rounded-lg border border-border bg-card">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Tên trường / Thành phần</TableHead>
                        <TableHead>Kiểu / Nguồn</TableHead>
                        <TableHead>Vai trò</TableHead>
                        <TableHead>Ghi chú ngữ nghĩa</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {activeItem.fields.map((field) => (
                        <TableRow key={field.name}>
                          <TableCell className="font-mono font-medium text-foreground">
                            {field.name}
                          </TableCell>
                          <TableCell className="font-mono text-muted-foreground">
                            {field.type}
                          </TableCell>
                          <TableCell>
                            <Tag variant="neutral" size="sm" text={field.role} />
                          </TableCell>
                          <TableCell className="text-muted-foreground">{field.notes}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </TabsContent>

              <TabsContent value="access" className="space-y-3 pt-3">
                <Callout
                  variant="info"
                  title="Tóm tắt phạm vi truy cập"
                  description={activeItem.accessSummary}
                />

                {activeItem.restrictedNote && (
                  <Callout
                    variant="warning"
                    title="Bảo vệ dữ liệu nhạy cảm (PII)"
                    description={activeItem.restrictedNote}
                  />
                )}

                <ul className="m-0 list-disc space-y-1.5 pl-4 text-foreground">
                  {activeItem.accessRules.map((rule) => (
                    <li key={rule} className="leading-relaxed">
                      {rule}
                    </li>
                  ))}
                </ul>
              </TabsContent>
            </Tabs>
          </Card>
        </section>
      </div>
    </div>
  );
}
