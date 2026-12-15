const COLUMN_LABEL_MAP: Record<string, string> = {
  net_revenue: "Doanh thu thuần (VNĐ)",
  net_revenue_vnd: "Doanh thu thuần (VNĐ)",
  revenue: "Doanh thu (VNĐ)",
  revenue_vnd: "Doanh thu (VNĐ)",
  total_revenue: "Doanh thu (VNĐ)",
  doanh_thu: "Doanh thu (VNĐ)",
  gross_merchandise_value: "Tổng giá trị hàng hóa (GMV, VNĐ)",
  gmv: "Tổng giá trị hàng hóa (GMV, VNĐ)",
  gmv_vnd: "Tổng giá trị hàng hóa (GMV, VNĐ)",
  order_count: "Số đơn hàng",
  orders_count: "Số đơn hàng",
  total_orders: "Số đơn hàng",
  n_orders: "Số đơn hàng",
  so_don_hang: "Số đơn hàng",
  active_customers: "Khách hàng hoạt động",
  active_buyers: "Khách hàng hoạt động",
  new_customers: "Khách hàng mới",
  aov: "Giá trị đơn hàng trung bình (AOV, VNĐ)",
  aov_vnd: "Giá trị đơn hàng trung bình (AOV, VNĐ)",
  average_order_value: "Giá trị đơn hàng trung bình (AOV, VNĐ)",
  return_rate: "Tỷ lệ hoàn đơn",
  cancellation_rate: "Tỷ lệ hủy đơn",
  cancel_rate: "Tỷ lệ hủy đơn",
  repeat_customer_rate: "Tỷ lệ khách quay lại",
  retention_rate: "Tỷ lệ khách quay lại",
  on_time_delivery_rate: "Tỷ lệ giao hàng đúng hạn",
  delivery_rate: "Tỷ lệ giao hàng đúng hạn",
  revenue_per_seller: "Doanh thu trung bình mỗi nhà bán (VNĐ)",
  revenue_per_seller_vnd: "Doanh thu trung bình mỗi nhà bán (VNĐ)",
  compensation_cost: "Chi phí nhân sự (VNĐ)",
  compensation_cost_vnd: "Chi phí nhân sự (VNĐ)",
  price_vnd: "Giá bán (VNĐ)",
  price: "Giá bán (VNĐ)",
  total_price: "Giá bán (VNĐ)",
  item_price: "Giá bán (VNĐ)",
  freight_vnd: "Phí vận chuyển (VNĐ)",
  freight: "Phí vận chuyển (VNĐ)",
  value_vnd: "Giá trị thanh toán (VNĐ)",
  payment_value: "Giá trị thanh toán (VNĐ)",
  total_payment: "Giá trị thanh toán (VNĐ)",
  discount_pct: "Mức giảm giá (%)",
  score: "Điểm đánh giá",
  avg_score: "Điểm đánh giá",
  rating: "Điểm đánh giá",
  installments: "Số kỳ trả góp",
  quantity: "Số lượng",
  qty: "Số lượng",
  item_count: "Số lượng",
  items_count: "Số lượng",
  units: "Số lượng",
  share: "Tỷ trọng (%)",
  share_pct: "Tỷ trọng (%)",
  pct: "Tỷ trọng (%)",
  percent: "Tỷ trọng (%)",
  ratio: "Tỷ trọng (%)",
  proportion: "Tỷ trọng (%)",
  count: "Số lượng",
  total: "Số lượng",
  n: "Số lượng",
  month: "Tháng",
  order_month: "Tháng",
  purchase_month: "Tháng",
  thang: "Tháng",
  day: "Ngày",
  date: "Ngày",
  order_date: "Ngày",
  purchase_date: "Ngày",
  ngay: "Ngày",
  week: "Tuần",
  order_week: "Tuần",
  tuan: "Tuần",
  quarter: "Quý",
  quy: "Quý",
  year: "Năm",
  nam: "Năm",
  status: "Trạng thái đơn hàng",
  order_status: "Trạng thái đơn hàng",
  channel_name: "Kênh bán hàng",
  channel: "Kênh bán hàng",
  region_group: "Vùng miền",
  region: "Vùng miền",
  vung_mien: "Vùng miền",
  province: "Tỉnh/Thành phố",
  city: "Tỉnh/Thành phố",
  tinh_thanh: "Tỉnh/Thành phố",
  name_vi: "Ngành hàng",
  category: "Ngành hàng",
  category_name: "Ngành hàng",
  product_name: "Sản phẩm",
  product: "Sản phẩm",
  top_product: "Sản phẩm",
  seller_id: "Nhà bán hàng",
  seller: "Nhà bán hàng",
  customer_id: "Khách hàng",
  customer: "Khách hàng",
  customer_name: "Khách hàng",
  payment_type: "Phương thức thanh toán",
  payment_method: "Phương thức thanh toán",
  name: "Tên",
};

const SIBLING_AWARE_ID_LABELS: Record<string, { withSibling: string; standalone: string }> = {
  channel_id: { withSibling: "Mã kênh", standalone: "Kênh bán hàng" },
  category_id: { withSibling: "Mã ngành hàng", standalone: "Ngành hàng" },
  product_id: { withSibling: "Mã sản phẩm", standalone: "Sản phẩm" },
};

const ENUM_DISPLAY_MAP: Record<string, string> = {
  delivered: "Đã giao hàng",
  shipped: "Đang giao hàng",
  canceled: "Đã hủy",
  cancelled: "Đã hủy",
  returned: "Đã hoàn trả",
  credit_card: "Thẻ tín dụng",
  debit_card: "Thẻ ghi nợ",
  voucher: "Voucher",
  boleto: "Boleto",
  shopee: "Shopee",
  lazada: "Lazada",
  tiktok: "TikTok Shop",
  website: "Website",
  cuahang: "Cửa hàng",
};

const REGION_DISPLAY_MAP: Record<string, string> = {
  "bắc": "Miền Bắc",
  "bac": "Miền Bắc",
  "trung": "Miền Trung",
  "nam": "Miền Nam",
};

const DERIVATION_LABELS: Record<string, string> = {
  cell: "Số liệu trực tiếp",
  pct_change: "Biến động (%)",
  pp_change: "Chênh lệch điểm %",
  share_of_total: "Tỷ trọng (%)",
  sum: "Tổng cộng",
  mean: "Trung bình",
  rank: "Xếp hạng",
};

const ISO_DATE_TIME_RE =
  /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:\s*(?:Z|[+-]\d{2}:?\d{2}|[+-]\d{2}))?)?$/;
const YEAR_MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const QUARTER_FIRST_RE = /^(?:Q|quy|quý)\s*([1-4])\s*[-/]?\s*(\d{4})$/i;
const YEAR_FIRST_QUARTER_RE = /^(\d{4})\s*[-/]?\s*(?:Q|quy|quý)\s*([1-4])$/i;
const NUMERIC_STRING_RE = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?$/;
const NON_FORMATTED_NUMERIC_COLUMN_RE = /(?:^|_)(?:id|code|sku|zip|postal|phone|year|nam|năm)$/i;

function formatVietnameseNumericString(text: string, column?: string): string | null {
  if (typeof column === "string" && NON_FORMATTED_NUMERIC_COLUMN_RE.test(column.trim())) {
    return null;
  }
  const match = NUMERIC_STRING_RE.exec(text);
  if (!match) return null;
  const sign = match[1] ?? "";
  const intPart = match[2] ?? "";
  const fracPart = match[3];
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return fracPart === undefined ? `${sign}${grouped}` : `${sign}${grouped},${fracPart}`;
}

function capitalizeFirst(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  return trimmed[0]!.toUpperCase() + trimmed.slice(1);
}

export function formatVietnameseNumber(value: number): string {
  const exact = String(value);
  if (!Number.isFinite(value) || /e/i.test(exact)) return exact;
  const [integer, fraction] = exact.split(".");
  const grouped = (integer ?? "").replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return fraction === undefined ? grouped : `${grouped},${fraction}`;
}

export function displayColumnLabel(
  column: string,
  opts?: { hasSiblingName?: boolean },
): string {
  const raw = column.trim();
  if (!raw) return column;
  const cleaned = raw.toLowerCase().replace(/^public\./, "");
  const shortKey = cleaned.includes(".") ? cleaned.split(".").pop()! : cleaned;

  const siblingEntry = SIBLING_AWARE_ID_LABELS[shortKey];
  if (siblingEntry) {
    return opts?.hasSiblingName ? siblingEntry.withSibling : siblingEntry.standalone;
  }
  const direct = COLUMN_LABEL_MAP[shortKey];
  if (direct) return direct;

  const humanized = shortKey
    .replace(/(?:_vnd|_pct|_id)$/i, "")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return humanized ? capitalizeFirst(humanized) : raw;
}

export function displayCellValue(value: unknown, column?: string): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") return formatVietnameseNumber(value);
  if (typeof value === "boolean") return value ? "Có" : "Không";
  if (typeof value !== "string") return JSON.stringify(value) ?? String(value);

  const trimmed = value.trim();
  if (!trimmed) return value;

  const lower = trimmed.toLowerCase();
  if (ENUM_DISPLAY_MAP[lower]) return ENUM_DISPLAY_MAP[lower]!;
  if (typeof column === "string" && /(region|vung|vùng)/i.test(column) && REGION_DISPLAY_MAP[lower]) {
    return REGION_DISPLAY_MAP[lower]!;
  }

  const isoMatch = ISO_DATE_TIME_RE.exec(trimmed);
  if (isoMatch) {
    const year = isoMatch[1]!;
    const monthPadded = isoMatch[2]!;
    const dayPadded = isoMatch[3]!;
    const isMidnight =
      isoMatch[4] === undefined ||
      (isoMatch[4] === "00" &&
        isoMatch[5] === "00" &&
        (isoMatch[6] === undefined || isoMatch[6] === "00"));
    const isMonthCol = typeof column === "string" && /(month|thang|tháng)/i.test(column);
    if (isMonthCol || (Number(dayPadded) === 1 && isoMatch[4] !== undefined && isMidnight)) {
      return `Tháng ${Number(monthPadded)}/${year}`;
    }
    return `${dayPadded}/${monthPadded}/${year}`;
  }

  const ymMatch = YEAR_MONTH_RE.exec(trimmed);
  if (ymMatch) {
    return `Tháng ${Number(ymMatch[2]!)}/${ymMatch[1]!}`;
  }

  const qMatch = QUARTER_FIRST_RE.exec(trimmed);
  if (qMatch) return `Quý ${qMatch[1]!}/${qMatch[2]!}`;

  const yqMatch = YEAR_FIRST_QUARTER_RE.exec(trimmed);
  if (yqMatch) return `Quý ${yqMatch[2]!}/${yqMatch[1]!}`;

  const formattedNumber = formatVietnameseNumericString(trimmed, column);
  if (formattedNumber !== null) return formattedNumber;

  return trimmed;
}

export function displayDerivationLabel(derivation: string): string {
  return DERIVATION_LABELS[derivation] ?? derivation;
}

const TABLE_LABEL_MAP: Record<string, string> = {
  orders: "Đơn hàng",
  order_items: "Chi tiết đơn hàng",
  customers: "Khách hàng",
  sellers: "Nhà bán hàng",
  products: "Sản phẩm",
  categories: "Ngành hàng",
  payments: "Thanh toán",
  reviews: "Đánh giá",
  channels: "Kênh bán hàng",
};

const DATE_RANGE_SLASH_RE = /^(\d{4})-(\d{2})-(\d{2})\/(\d{4})-(\d{2})-(\d{2})$/;
const DATE_OPEN_GTE_RE = /^>=(\d{4})-(\d{2})-(\d{2})$/;
const DATE_OPEN_LT_RE = /^<(\d{4})-(\d{2})-(\d{2})$/;
const TECHNICAL_CLARIFICATION_OPTION_RE = /^(?:[a-z]+_[a-z_]+|gmv|aov)$/;

export function formatClarificationOption(option: string): string {
  const trimmed = option.trim();
  if (trimmed === "ALL_TIME") {
    return "Toàn bộ dữ liệu";
  }
  const openGte = DATE_OPEN_GTE_RE.exec(trimmed);
  if (openGte) {
    return `Từ ${openGte[3]}/${openGte[2]}/${openGte[1]}`;
  }
  const openLt = DATE_OPEN_LT_RE.exec(trimmed);
  if (openLt) {
    return `Trước ${openLt[3]}/${openLt[2]}/${openLt[1]}`;
  }
  const rangeMatch = DATE_RANGE_SLASH_RE.exec(trimmed);
  if (rangeMatch) {
    return `${rangeMatch[3]}/${rangeMatch[2]}/${rangeMatch[1]} – ${rangeMatch[6]}/${rangeMatch[5]}/${rangeMatch[4]}`;
  }
  const lower = trimmed.toLowerCase();
  if (TABLE_LABEL_MAP[lower]) return TABLE_LABEL_MAP[lower]!;
  if (TECHNICAL_CLARIFICATION_OPTION_RE.test(trimmed) && COLUMN_LABEL_MAP[lower]) {
    return COLUMN_LABEL_MAP[lower]!;
  }
  return trimmed;
}

export function formatClarificationQuestion(question: string): string {
  let text = question.trim();
  text = text.replace(
    /Truy vấn bảng lớn\s+(\S+)\s+cần một khoảng thời gian theo\s+[\w.]+\.\s*Bạn muốn xem khoảng nào\?(?:\s*Mỗi lựa chọn có dạng \[bắt_đầu\/kết_thúc\)\.)?/gi,
    (_, table: string) => {
      const label = TABLE_LABEL_MAP[table.toLowerCase()]?.toLowerCase() ?? table;
      return `Dữ liệu ${label} khá lớn. Bạn muốn xem theo khoảng thời gian đặt hàng nào?`;
    },
  );
  text = text.replace(/\borders\.purchase_date\b/gi, "ngày đặt hàng");
  text = text.replace(/\b(?:public\.)?([a-z_]+)\.([a-z_]+)\b/g, (full, _tbl: string, col: string) => {
    const mapped = COLUMN_LABEL_MAP[col.toLowerCase()];
    return mapped ? mapped.toLowerCase() : full;
  });
  text = text.replace(/\b[a-z]+(?:_[a-z]+)+\b/g, (token) => {
    const lower = token.toLowerCase();
    return TABLE_LABEL_MAP[lower]?.toLowerCase() ?? COLUMN_LABEL_MAP[lower] ?? token;
  });
  return text;
}

export function formatDisplayTitle(title: string): string {
  return title
    .replace(
      /(?:\\n|\s)*Clarification\s*\(([^)]+)\):\s*([^\n"\\]+)/gi,
      (_, _field: string, value: string) => ` (${formatClarificationOption(value.trim())})`,
    )
    .trim();
}
