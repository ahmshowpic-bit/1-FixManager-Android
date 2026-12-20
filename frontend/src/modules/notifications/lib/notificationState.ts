import type { SmartAlert } from './alerts';

export interface NotificationState {
  dismissed: Record<string, number>;
  firstSeen: Record<string, number>;
}

export const EMPTY_NOTIFICATION_STATE: NotificationState = { dismissed: {}, firstSeen: {} };
const STORAGE_KEY = 'fm-notification-state-v1';
const listeners = new Set<() => void>();
let cached: NotificationState | null = null;

const cleanRecord = (value: unknown): Record<string, number> => {
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1])));
};

export function loadNotificationState(): NotificationState {
  if (cached) return cached;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) as Partial<NotificationState> : {};
    cached = { dismissed: cleanRecord(parsed.dismissed), firstSeen: cleanRecord(parsed.firstSeen) };
  } catch {
    cached = { dismissed: {}, firstSeen: {} };
  }
  return cached;
}

export function saveNotificationState(next: NotificationState): void {
  cached = next;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* private mode: keep it for this session */ }
  listeners.forEach((listener) => listener());
}

export function subscribeNotificationState(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** A derived alert is the same notification only while its kind, count, tone and wording are unchanged. */
export const alertSignature = (alert: Pick<SmartAlert, 'id' | 'tone' | 'count' | 'title' | 'detail'>): string =>
  [alert.id, alert.tone, alert.count, alert.title, alert.detail].join('|');

export function visibleAlerts<T extends SmartAlert>(alerts: T[], state: NotificationState): T[] {
  return alerts.filter((alert) => !(alertSignature(alert) in state.dismissed));
}

/** Register first-seen times and forget signatures whose condition has gone, so a later return is new again. */
export function reconcileNotificationState(alerts: SmartAlert[], state: NotificationState, now = Date.now()): NotificationState {
  const current = new Set(alerts.map(alertSignature));
  const firstSeen = Object.fromEntries([...current].map((sig) => [sig, state.firstSeen[sig] ?? now]));
  const dismissed = Object.fromEntries(Object.entries(state.dismissed).filter(([sig]) => current.has(sig)));
  const same = JSON.stringify(firstSeen) === JSON.stringify(state.firstSeen)
    && JSON.stringify(dismissed) === JSON.stringify(state.dismissed);
  return same ? state : { firstSeen, dismissed };
}

export function dismissAlerts(alerts: SmartAlert[], state: NotificationState, now = Date.now()): NotificationState {
  const dismissed = { ...state.dismissed };
  alerts.forEach((alert) => { dismissed[alertSignature(alert)] = now; });
  return { ...state, dismissed };
}

export function relativeNotificationTime(firstSeenAt: number, now = Date.now()): string {
  const elapsed = Math.max(0, now - firstSeenAt);
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return 'الآن';
  if (minutes < 60) return `منذ ${minutes} د`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `منذ ${hours} س`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'أمس';
  if (days === 2) return 'منذ يومين';
  return days <= 10 ? `منذ ${days} أيام` : `منذ ${days} يومًا`;
}

export const STAGGER_MS = 45;
export const CARD_FLIGHT_MS = 520;

/** Opening delay in list order; closing delay in exact reverse order (bottom card first). */
export const staggerDelay = (index: number, renderedCount: number, closing: boolean): number =>
  (closing ? Math.max(0, renderedCount - 1 - index) : index) * STAGGER_MS;

export const closeDurationMs = (renderedCount: number): number =>
  renderedCount === 0 ? 220 : CARD_FLIGHT_MS + staggerDelay(0, renderedCount, true);

/**
 * Lists up to 20 render whole. Longer lists start with roughly one screenful
 * (capped at 20) and grow by a screenful as the sentinel is reached.
 */
export function initialRenderCount(total: number, viewportHeight: number): number {
  if (total <= 20) return total;
  const screenful = Math.ceil(Math.max(320, viewportHeight - 190) / 104) + 2;
  return Math.min(20, Math.max(6, screenful), total);
}

export function nextRenderCount(current: number, total: number, viewportHeight: number): number {
  if (total <= 20) return total;
  return Math.min(total, current + initialRenderCount(total, viewportHeight));
}
