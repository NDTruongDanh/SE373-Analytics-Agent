export function matchesTopSegment(
  segment: string | undefined,
  dimensions: string[],
  rows: Record<string, unknown>[],
): boolean {
  const first = rows[0];
  if (!first || dimensions.length === 0) return false;
  const parts = dimensions.map((dim) => {
    const value = first[dim.split(".").at(-1) ?? ""];
    return value === undefined || value === null ? null : `${dim} = '${String(value)}'`;
  });
  return parts.every(Boolean) && segment === parts.join(" AND ");
}

export function meetsMinimumWowDrop(wowPercent: number | null | undefined, minimum: number): boolean {
  return wowPercent != null && wowPercent <= -minimum;
}
