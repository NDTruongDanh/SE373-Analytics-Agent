export interface SimpleRegionCount {
  table: "customers" | "sellers";
  region: "Bắc" | "Trung" | "Nam" | "Tây" | "Đông";
  sql: string;
}

export function compileSimpleRegionCount(question: string): SimpleRegionCount | undefined {
  const normalized = question.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const match = /^(?:co bao nhieu|dem|tong so|so luong|so) (khach hang|nguoi ban|nha ban hang) (?:thuoc|o|tai|trong) (?:vung|mien) (bac|trung|nam|tay|dong)$/.exec(normalized);
  if (!match) return undefined;
  const table = match[1] === "khach hang" ? "customers" : "sellers";
  const regions = { bac: "Bắc", trung: "Trung", nam: "Nam", tay: "Tây", dong: "Đông" } as const;
  const region = regions[match[2] as keyof typeof regions];
  return { table, region, sql: `SELECT COUNT(*) AS n FROM public.${table} WHERE region_group = '${region}'` };
}
