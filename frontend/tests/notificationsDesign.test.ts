import { readFileSync } from 'node:fs';
import type { RepairListRow } from '@shared/types/repairs';
import { describe, expect, it } from 'vitest';
import { buildAlerts } from '@/modules/notifications/lib/alerts';

const panel = readFileSync(new URL('../src/modules/notifications/components/NotificationsOverlay.tsx', import.meta.url), 'utf8');
const bell = readFileSync(new URL('../src/modules/notifications/components/AlertsBell.tsx', import.meta.url), 'utf8');
const layout = readFileSync(new URL('../src/layouts/AppLayout.tsx', import.meta.url), 'utf8');

const DAY = 86_400_000;
const row = (id: number, daysAgo: number, remaining = 0) =>
  ({ id, receivedAt: new Date(Date.now() - daysAgo * DAY).toISOString(), remaining }) as unknown as RepairListRow;

describe('approved alert wording (dynamic counts, amounts, ages; English numerals)', () => {
  const alerts = buildAlerts({
    inRepair: [row(1, 46), row(2, 10), row(3, 4)],
    ready: [row(4, 2, 70_000), row(5, 1, 50_000)],
    readyAllLoaded: true,
    debtors: { count: 3, total: 140_000 },
    stock: { out: 19, low: 63 },
    suppliers: { count: 1, total: 350_300 },
  });
  const byId = Object.fromEntries(alerts.map((a) => [a.id, a]));

  it('uses the formal concise titles and details', () => {
    expect(byId.stuck).toMatchObject({ title: '3 أجهزة تجاوزت موعد التسليم', detail: 'الأقدم منذ 46 يومًا' });
    expect(byId.ready).toMatchObject({ title: 'جهازان جاهزان للاستلام', detail: 'المبلغ المستحق 1,200 ج.م' });
    expect(byId.stock).toMatchObject({ title: '19 صنفًا غير متوفر', detail: 'و63 صنفًا قاربت على النفاد' });
    expect(byId.suppliers).toMatchObject({ title: 'مبلغ مستحق لمورد', detail: 'الإجمالي 3,503 ج.م' });
    expect(byId.debtors).toMatchObject({ title: 'مبالغ مستحقة على 3 عملاء', detail: 'الإجمالي 1,400 ج.م' });
  });

  it('keeps singular and dual forms correct', () => {
    const one = buildAlerts({ inRepair: [row(1, 5)], ready: [row(2, 0)], readyAllLoaded: true, debtors: { count: 1, total: 100 }, stock: { out: 1, low: 0 }, suppliers: { count: 2, total: 200 } });
    const m = Object.fromEntries(one.map((a) => [a.id, a.title]));
    expect(m).toMatchObject({
      stuck: 'جهاز واحد تجاوز موعد التسليم', ready: 'جهاز واحد جاهز للاستلام',
      stock: 'صنف واحد غير متوفر', suppliers: 'مبالغ مستحقة لموردين', debtors: 'مبلغ مستحق على عميل واحد',
    });
  });
});

describe('full-screen notifications overlay', () => {
  it('dims the app, flies cards from the measured bell with 45ms stagger, and retracts in reverse', () => {
    for (const shown of ['data-notifications-overlay', 'data-notifications-scrim', "background: 'rgba(0,0,0,0.35)'",
      "document.querySelector<HTMLElement>('[data-alert-bell]')", 'getBoundingClientRect()',
      'scale(0.16) rotate(-6deg)', 'staggerDelay(index, renderedCount, closing)',
      'الإشعارات', 'مسح الكل', 'إشعارات جديدة', 'data-notification-card', 'scale(1.02)']) {
      expect(panel).toContain(shown);
    }
    expect(layout).toContain('NotificationsOverlay');
    expect(layout).not.toContain('SmartAlertsPanel full');
    expect(bell).toContain('z-[60]');
    expect(bell).toContain('aria-expanded={open}');
    expect(bell).toContain('إغلاق الإشعارات');
  });
  it('keeps flat layering scrim 40 < panel 50 < bell 60, with no dimming ancestor over cards', () => {
    const scrimAt = panel.indexOf('data-notifications-scrim');
    const panelAt = panel.indexOf('data-notifications-panel');
    expect(scrimAt).toBeGreaterThan(-1);
    expect(panelAt).toBeGreaterThan(scrimAt); // scrim is a separate DOM sibling before the panel
    expect(panel).toContain('fixed inset-0 z-40');
    expect(panel).toContain('fixed inset-0 z-50');
    expect(bell).toContain('z-[60]');
    expect(panel).not.toContain('z-[80]');
    expect(panel).not.toContain('backdrop-filter');
    expect(panel).not.toContain('backdrop-blur');
    // Card ancestors (panel, scroll container, list) carry no opacity/filter/transform:
    // animation lives on each card's own style only.
    const panelTag = panel.slice(panelAt, panel.indexOf('>', panelAt));
    expect(panelTag).not.toMatch(/opacity|filter|transform/);
    const scrollTag = panel.slice(panel.indexOf('data-notifications-scroll'), panel.indexOf('onScroll'));
    expect(scrollTag).not.toMatch(/opacity|filter|transform|style=/);
    expect(panel).toContain('<div className="flex flex-col gap-2.5">');
    expect(panel).toContain('style={cardStyle(item, index)}');
    // Settled state must not change appearance after a moment: opaque panel from
    // first paint, no colour/opacity transition on ancestors, cards end at
    // transform none / opacity 1 with no transition or will-change layer.
    expect(panel).toContain('createPortal');
    expect(panel).toContain('document.body');
    expect(panel).toContain('bg-background pt-[env(safe-area-inset-top)]');
    expect(panel).not.toContain('transition-colors');
    expect(panel).not.toContain('bg-transparent');
    expect(panel).not.toContain('will-change-transform');
    expect(panel).toContain("atRest ? 'none'");
    expect(panel).toContain("transitionProperty: atRest ? 'none'");
    expect(bell).toContain('style={{ zIndex: 60 }}');
    expect(bell).not.toContain('opacity-80');
  });
  it('handles Back, clear-all, navigation after close, empty state and long-list windowing', () => {
    for (const shown of ['fmNotifications', "window.addEventListener('popstate', onPop)", 'clearAll()',
      'pendingAction.current', 'data-notifications-empty', 'initialRenderCount(items.length, window.innerHeight)',
      'nextRenderCount(current, items.length, window.innerHeight)', 'IntersectionObserver', 'overflow-y-auto']) {
      expect(panel).toContain(shown);
    }
  });
});
