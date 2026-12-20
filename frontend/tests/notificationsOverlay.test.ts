import { describe, expect, it } from 'vitest';
import type { SmartAlert } from '@/modules/notifications/lib/alerts';
import {
  alertSignature, closeDurationMs, dismissAlerts, initialRenderCount, nextRenderCount,
  reconcileNotificationState, relativeNotificationTime, staggerDelay, visibleAlerts,
} from '@/modules/notifications/lib/notificationState';

const alert = (patch: Partial<SmartAlert> = {}): SmartAlert => ({
  id: 'stuck', tone: 'danger', title: '3 أجهزة تجاوزت موعد التسليم', label: 'تجاوزت موعد التسليم',
  detail: 'الأقدم منذ 46 يومًا', to: '/repairs', count: 3, ...patch,
});

describe('notification clear-all state', () => {
  it('hides the exact cleared alert and its badge source, then returns when it worsens', () => {
    const state = dismissAlerts([alert()], { dismissed: {}, firstSeen: {} }, 1000);
    expect(visibleAlerts([alert()], state)).toEqual([]);
    expect(visibleAlerts([alert({ count: 4, title: '4 أجهزة تجاوزت موعد التسليم' })], state)).toHaveLength(1);
  });
  it('forgets a cleared signature after the condition goes away, so a return is new', () => {
    const cleared = dismissAlerts([alert()], { dismissed: {}, firstSeen: { [alertSignature(alert())]: 10 } }, 1000);
    const gone = reconcileNotificationState([], cleared, 2000);
    expect(gone).toEqual({ dismissed: {}, firstSeen: {} });
    expect(visibleAlerts([alert()], gone)).toHaveLength(1);
  });
  it('keeps the first-seen time stable across refreshes', () => {
    const first = reconcileNotificationState([alert()], { dismissed: {}, firstSeen: {} }, 5000);
    const later = reconcileNotificationState([alert()], first, 9000);
    expect(later.firstSeen[alertSignature(alert())]).toBe(5000);
  });
});

describe('notification time and motion', () => {
  it('formats Arabic relative times with English numerals', () => {
    const now = 10 * 86_400_000;
    expect(relativeNotificationTime(now - 30_000, now)).toBe('الآن');
    expect(relativeNotificationTime(now - 3 * 3_600_000, now)).toBe('منذ 3 س');
    expect(relativeNotificationTime(now - 86_400_000, now)).toBe('أمس');
    expect(relativeNotificationTime(now - 2 * 86_400_000, now)).toBe('منذ يومين');
  });
  it('staggers opening in order and closing bottom-to-top', () => {
    expect([0, 1, 2, 3].map((i) => staggerDelay(i, 4, false))).toEqual([0, 45, 90, 135]);
    expect([0, 1, 2, 3].map((i) => staggerDelay(i, 4, true))).toEqual([135, 90, 45, 0]);
    expect(closeDurationMs(0)).toBe(220);
    expect(closeDurationMs(4)).toBe(655);
  });
});

describe('long notification lists', () => {
  it('renders lists up to 20 whole and windows longer lists by screenful', () => {
    expect(initialRenderCount(0, 800)).toBe(0);
    expect(initialRenderCount(20, 800)).toBe(20);
    const first = initialRenderCount(60, 800);
    expect(first).toBeGreaterThanOrEqual(6);
    expect(first).toBeLessThanOrEqual(20);
    expect(nextRenderCount(first, 60, 800)).toBe(first * 2);
    expect(nextRenderCount(55, 60, 800)).toBe(60);
  });
});
