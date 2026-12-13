import type { OpenuiChartSpec } from "@shared/contracts";
import { loadSqlIdentifierAliases } from "../semantic/catalog.js";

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
  mom_pct: "Tăng trưởng so với tháng trước (%)",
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

const ENUM_DISPLAY_MAP: Record<string, { display: string; aliases: string[] }> = {
  delivered: { display: "Đã giao hàng", aliases: ["delivered", "Đã giao hàng", "Đã giao"] },
  shipped: { display: "Đang giao hàng", aliases: ["shipped", "Đang giao hàng", "Đang giao"] },
  canceled: { display: "Đã hủy", aliases: ["canceled", "Đã hủy", "Đã huỷ", "Hủy", "Huỷ"] },
  cancelled: { display: "Đã hủy", aliases: ["cancelled", "Đã hủy", "Đã huỷ", "Hủy", "Huỷ"] },
  returned: { display: "Đã hoàn trả", aliases: ["returned", "Đã hoàn trả", "Hoàn trả", "Trả hàng"] },
  credit_card: { display: "Thẻ tín dụng", aliases: ["credit_card", "Thẻ tín dụng"] },
  debit_card: { display: "Thẻ ghi nợ", aliases: ["debit_card", "Thẻ ghi nợ"] },
  voucher: { display: "Voucher", aliases: ["voucher", "Voucher"] },
  boleto: { display: "Boleto", aliases: ["boleto", "Boleto", "Phiếu thanh toán (Boleto)"] },
  shopee: { display: "Shopee", aliases: ["shopee", "Shopee"] },
  lazada: { display: "Lazada", aliases: ["lazada", "Lazada"] },
  tiktok: { display: "TikTok Shop", aliases: ["tiktok", "TikTok Shop"] },
  website: { display: "Website", aliases: ["website", "Website"] },
  cuahang: { display: "Cửa hàng", aliases: ["cuahang", "Cửa hàng"] },
};

const REGION_DISPLAY_MAP: Record<string, { display: string; aliases: string[] }> = {
  "bắc": { display: "Miền Bắc", aliases: ["Bắc", "Miền Bắc"] },
  "bac": { display: "Miền Bắc", aliases: ["Bac", "Bắc", "Miền Bắc"] },
  "miền bắc": { display: "Miền Bắc", aliases: ["Miền Bắc", "Bắc"] },
  "trung": { display: "Miền Trung", aliases: ["Trung", "Miền Trung"] },
  "miền trung": { display: "Miền Trung", aliases: ["Miền Trung", "Trung"] },
  "nam": { display: "Miền Nam", aliases: ["Nam", "Miền Nam"] },
  "miền nam": { display: "Miền Nam", aliases: ["Miền Nam", "Nam"] },
};

const ISO_DATE_TIME_RE =
  /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:\s*(?:Z|[+-]\d{2}:?\d{2}|[+-]\d{2}))?)?$/;
const YEAR_MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const QUARTER_FIRST_RE = /^(?:Q|quy|quý)\s*([1-4])\s*[-/]?\s*(\d{4})$/i;
const YEAR_FIRST_QUARTER_RE = /^(\d{4})\s*[-/]?\s*(?:Q|quy|quý)\s*([1-4])$/i;
const TECHNICAL_ID_RE = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/;
const VIETNAMESE_CHAR_RE =
  /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/iu;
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

function lookupCatalogVietnameseAlias(columnName: string): string | null {
  try {
    const aliases = loadSqlIdentifierAliases();
    for (const tableCols of Object.values(aliases.columns ?? {})) {
      const candidates = tableCols[columnName];
      if (!candidates) continue;
      const vi = candidates.find((entry) => VIETNAMESE_CHAR_RE.test(entry));
      if (vi) return capitalizeFirst(vi);
    }
    const tableCandidates = aliases.tables?.[columnName];
    if (tableCandidates) {
      const vi = tableCandidates.find((entry) => VIETNAMESE_CHAR_RE.test(entry));
      if (vi) return capitalizeFirst(vi);
    }
  } catch {
    return null;
  }
  return null;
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

  const fromCatalog = lookupCatalogVietnameseAlias(shortKey);
  if (fromCatalog) return fromCatalog;

  const humanized = shortKey
    .replace(/(?:_vnd|_pct|_id)$/i, "")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return humanized ? capitalizeFirst(humanized) : raw;
}

function findSiblingNameColumn(
  idColumn: string,
  allColumns: readonly string[],
): string | null {
  const lower = idColumn.toLowerCase();
  if (!lower.endsWith("_id")) return null;
  const prefix = lower.slice(0, -3);
  const candidates = [`${prefix}_name`, `${prefix}_title`];
  if (prefix === "category") candidates.push("name_vi");
  const idCount = allColumns.filter((col) => col.toLowerCase().endsWith("_id")).length;
  if (idCount === 1) candidates.push("name", "name_vi");

  for (const candidate of candidates) {
    const found = allColumns.find((col) => col.toLowerCase() === candidate);
    if (found && found.toLowerCase() !== lower) return found;
  }
  return null;
}

export function isRedundantIdColumn(
  column: string,
  allColumns: readonly string[],
  rows: readonly Record<string, unknown>[],
): boolean {
  if (rows.length === 0) return false;
  const sibling = findSiblingNameColumn(column, allColumns);
  if (!sibling) return false;
  const idToName = new Map<string, string>();
  const nameToId = new Map<string, string>();
  for (const row of rows) {
    const idVal = row[column];
    const nameVal = row[sibling];
    const idEmpty = idVal === null || idVal === undefined || idVal === "";
    const nameEmpty = nameVal === null || nameVal === undefined || nameVal === "";
    if (idEmpty && nameEmpty) continue;
    if (idEmpty !== nameEmpty) return false;
    const idStr = String(idVal);
    const nameStr = String(nameVal);
    if (idToName.has(idStr) && idToName.get(idStr) !== nameStr) return false;
    if (nameToId.has(nameStr) && nameToId.get(nameStr) !== idStr) return false;
    idToName.set(idStr, nameStr);
    nameToId.set(nameStr, idStr);
  }
  return idToName.size > 0;
}

export function buildColumnLabelMap(columns: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const col of columns) {
    out[col] = displayColumnLabel(col, {
      hasSiblingName: Boolean(findSiblingNameColumn(col, columns)),
    });
  }
  return out;
}

export function formatVietnameseNumber(value: number): string {
  const exact = String(value);
  if (!Number.isFinite(value) || /e/i.test(exact)) return exact;
  const [integer, fraction] = exact.split(".");
  const grouped = (integer ?? "").replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return fraction === undefined ? grouped : `${grouped},${fraction}`;
}

function normalizeTimeString(value: unknown): string | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  return typeof value === "string" ? value.trim() : null;
}

export function displayCellLabel(value: unknown, column?: string): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") return formatVietnameseNumber(value);
  if (typeof value === "boolean") return value ? "Có" : "Không";

  const text = normalizeTimeString(value);
  if (text === null) {
    try {
      return (JSON.stringify(value) ?? "—").slice(0, 256);
    } catch {
      return "—";
    }
  }
  if (!text) return "";

  const lower = text.toLowerCase();
  const enumHit = ENUM_DISPLAY_MAP[lower];
  if (enumHit) return enumHit.display;

  if (typeof column === "string" && /(region|vung|vùng)/i.test(column)) {
    const regionHit = REGION_DISPLAY_MAP[lower];
    if (regionHit) return regionHit.display;
  }

  const isoMatch = ISO_DATE_TIME_RE.exec(text);
  if (isoMatch) {
    const year = isoMatch[1]!;
    const monthPadded = isoMatch[2]!;
    const dayPadded = isoMatch[3]!;
    const monthNum = Number(monthPadded);
    const dayNum = Number(dayPadded);
    const isMidnight =
      isoMatch[4] === undefined ||
      (isoMatch[4] === "00" &&
        isoMatch[5] === "00" &&
        (isoMatch[6] === undefined || isoMatch[6] === "00"));
    const isMonthCol = typeof column === "string" && /(month|thang|tháng)/i.test(column);
    const isDayCol = typeof column === "string" && /(day|date|ngay|ngày)/i.test(column);
    if (isMonthCol || (!isDayCol && dayNum === 1 && isoMatch[4] !== undefined && isMidnight)) {
      return `Tháng ${monthNum}/${year}`;
    }
    return `${dayPadded}/${monthPadded}/${year}`;
  }

  const ymMatch = YEAR_MONTH_RE.exec(text);
  if (ymMatch) {
    return `Tháng ${Number(ymMatch[2]!)}/${ymMatch[1]!}`;
  }

  const qMatch = QUARTER_FIRST_RE.exec(text);
  if (qMatch) {
    return `Quý ${qMatch[1]!}/${qMatch[2]!}`;
  }
  const yqMatch = YEAR_FIRST_QUARTER_RE.exec(text);
  if (yqMatch) {
    return `Quý ${yqMatch[2]!}/${yqMatch[1]!}`;
  }

  const formattedNumber = formatVietnameseNumericString(text, column);
  if (formattedNumber !== null) return formattedNumber;

  return text.slice(0, 256);
}

export function labelAliasesForCell(value: unknown, column?: string): string[] {
  const out = new Set<string>();
  const text = normalizeTimeString(value);
  if (text === null) {
    if (typeof value === "number" && Number.isFinite(value)) {
      out.add(String(value));
      out.add(formatVietnameseNumber(value));
    }
    return [...out];
  }
  if (!text) return [];
  out.add(text);
  out.add(displayCellLabel(value, column));

  const lower = text.toLowerCase();
  const enumHit = ENUM_DISPLAY_MAP[lower];
  if (enumHit) {
    for (const alias of enumHit.aliases) out.add(alias);
  }
  const regionHit = REGION_DISPLAY_MAP[lower];
  if (regionHit) {
    for (const alias of regionHit.aliases) out.add(alias);
  }

  const isoMatch = ISO_DATE_TIME_RE.exec(text);
  if (isoMatch) {
    const year = isoMatch[1]!;
    const monthPadded = isoMatch[2]!;
    const dayPadded = isoMatch[3]!;
    const monthNum = Number(monthPadded);
    const dayNum = Number(dayPadded);
    const isMidnight =
      isoMatch[4] === undefined ||
      (isoMatch[4] === "00" &&
        isoMatch[5] === "00" &&
        (isoMatch[6] === undefined || isoMatch[6] === "00"));
    const isMonthCol = typeof column === "string" && /(month|thang|tháng)/i.test(column);
    out.add(`${dayPadded}/${monthPadded}/${year}`);
    out.add(`${dayNum}/${monthNum}/${year}`);
    out.add(`${year}-${monthPadded}-${dayPadded}`);
    if (isMonthCol || (dayNum === 1 && isMidnight)) {
      out.add(`Tháng ${monthNum}/${year}`);
      out.add(`Tháng ${monthPadded}/${year}`);
      out.add(`T${monthNum}/${year}`);
      out.add(`T${monthPadded}/${year}`);
      out.add(`T ${monthNum}/${year}`);
      out.add(`${monthPadded}/${year}`);
      out.add(`${monthNum}/${year}`);
      out.add(`${year}-${monthPadded}`);
    }
  }

  const ymMatch = YEAR_MONTH_RE.exec(text);
  if (ymMatch) {
    const year = ymMatch[1]!;
    const monthPadded = ymMatch[2]!;
    const monthNum = Number(monthPadded);
    out.add(`Tháng ${monthNum}/${year}`);
    out.add(`Tháng ${monthPadded}/${year}`);
    out.add(`T${monthNum}/${year}`);
    out.add(`T${monthPadded}/${year}`);
    out.add(`T ${monthNum}/${year}`);
    out.add(`${monthPadded}/${year}`);
    out.add(`${monthNum}/${year}`);
  }

  const qMatch = QUARTER_FIRST_RE.exec(text);
  const yqMatch = YEAR_FIRST_QUARTER_RE.exec(text);
  const quarter = qMatch ? qMatch[1] : yqMatch?.[2];
  const quarterYear = qMatch ? qMatch[2] : yqMatch?.[1];
  if (quarter && quarterYear) {
    out.add(`Quý ${quarter}/${quarterYear}`);
    out.add(`Quý ${quarter} ${quarterYear}`);
    out.add(`Q${quarter}/${quarterYear}`);
    out.add(`Q${quarter} ${quarterYear}`);
    out.add(`${quarterYear}-Q${quarter}`);
  }

  return [...out];
}

export function looksTechnicalIdentifier(text: string): boolean {
  return TECHNICAL_ID_RE.test(text.trim());
}

function humanizeAxisOrMetric(raw: string | undefined, columns: readonly string[]): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const columnMatch = columns.find((col) => col.toLowerCase() === trimmed.toLowerCase());
  if (columnMatch) return displayColumnLabel(columnMatch);
  if (looksTechnicalIdentifier(trimmed)) return displayColumnLabel(trimmed);
  return trimmed;
}

export function buildVietnameseChartTitle(
  question: string,
  spec: OpenuiChartSpec,
  columns: readonly string[],
): string {
  const cleanQuestion = question.replace(/[?!.]+$/g, "").trim();
  if (cleanQuestion && VIETNAMESE_CHAR_RE.test(cleanQuestion) && !looksTechnicalIdentifier(cleanQuestion)) {
    return cleanQuestion.slice(0, 200);
  }

  const labelMap = buildColumnLabelMap(columns);
  if (spec.chart === "LineChart" || spec.chart === "BarChart") {
    const yName =
      humanizeAxisOrMetric(spec.yLabel, columns) ||
      humanizeAxisOrMetric(spec.series[0]?.category, columns);
    const xName = humanizeAxisOrMetric(spec.xLabel, columns);
    if (yName && xName) return `Biểu đồ ${yName} theo ${xName}`.slice(0, 200);
    if (yName) return `Biểu đồ ${yName}`.slice(0, 200);
  } else if (spec.chart === "ScatterChart") {
    const yName = humanizeAxisOrMetric(spec.yLabel, columns);
    const xName = humanizeAxisOrMetric(spec.xLabel, columns);
    if (yName && xName) return `Biểu đồ tương quan giữa ${yName} và ${xName}`.slice(0, 200);
  } else if (spec.chart === "Table") {
    const names = spec.columns
      .map((col) => humanizeAxisOrMetric(col.label, columns))
      .filter(Boolean)
      .slice(0, 3);
    if (names.length > 0) return `Bảng ${names.join(", ")}`.slice(0, 200);
  }

  const colNames = columns
    .map((col) => labelMap[col] ?? displayColumnLabel(col))
    .filter(Boolean)
    .slice(0, 2);
  if (colNames.length >= 2) {
    return `Phân tích ${colNames[1]} theo ${colNames[0]}`.slice(0, 200);
  }
  if (colNames.length === 1) {
    return `Kết quả ${colNames[0]}`.slice(0, 200);
  }
  return "Kết quả phân tích";
}
