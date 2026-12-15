import type { AnomalyAlert } from "@shared/contracts";

export const MAX_ALERT_NOTIFICATION_DAYS = 10;
const STORAGE_KEY = "se373.alertNotifications.v1";

export interface AlertNotificationDay {
  date: string;
  count: number;
  alerts?: AnomalyAlert[];
  updatedAt: string;
}

export function loadAlertNotificationDays(): AlertNotificationDay[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return normalizeNotificationDays(
      parsed.filter(
        (item): item is AlertNotificationDay =>
          Boolean(item) &&
          typeof item === "object" &&
          typeof (item as AlertNotificationDay).date === "string" &&
          typeof (item as AlertNotificationDay).count === "number" &&
          (item as AlertNotificationDay).count > 0,
      ),
    );
  } catch {
    return [];
  }
}

export function saveAlertNotificationDays(days: AlertNotificationDay[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(days));
  } catch {
    // ignore storage quota errors
  }
}

export function normalizeNotificationDays(
  days: AlertNotificationDay[],
): AlertNotificationDay[] {
  const byDate = new Map<string, AlertNotificationDay>();
  for (const day of days) {
    if (!day.date || day.count <= 0) continue;
    const existing = byDate.get(day.date);
    if (!existing || day.updatedAt >= existing.updatedAt) {
      byDate.set(day.date, day);
    }
  }
  return [...byDate.values()]
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, MAX_ALERT_NOTIFICATION_DAYS);
}

export function upsertAlertNotificationDay(
  current: AlertNotificationDay[],
  entry: {
    date: string;
    count: number;
    alerts?: AnomalyAlert[];
    updatedAt?: string;
  },
): AlertNotificationDay[] {
  if (!entry.date) return current;
  const filtered = current.filter((item) => item.date !== entry.date);
  if (entry.count <= 0) {
    const next = normalizeNotificationDays(filtered);
    saveAlertNotificationDays(next);
    return next;
  }

  const next = normalizeNotificationDays([
    {
      date: entry.date,
      count: entry.count,
      ...(entry.alerts ? { alerts: entry.alerts } : {}),
      updatedAt: entry.updatedAt ?? new Date().toISOString(),
    },
    ...filtered,
  ]);
  saveAlertNotificationDays(next);
  return next;
}
