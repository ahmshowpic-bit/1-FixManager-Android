import { BadgeCheck, Boxes, Monitor, PackageCheck, Truck, Users, Wrench, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { cn } from '@/lib/cn';
import { useStatusBarTone, type StatusBarTone } from '@/lib/statusBarTone';
import { useAppUpdate } from '@/modules/updates/hooks/useAppUpdate';
import { useUpdateState } from '@/modules/updates/hooks/useUpdateState';
import { openUpdateDialog } from '@/modules/updates/lib/updates';
import { useSmartAlerts } from '../hooks/useSmartAlerts';
import type { SmartAlert } from '../lib/alerts';
import {
  CARD_FLIGHT_MS, closeDurationMs, initialRenderCount, nextRenderCount,
  relativeNotificationTime, staggerDelay,
} from '../lib/notificationState';

type Phase = 'open' | 'closing';

interface Notice {
  key: string;
  icon: LucideIcon;
  tile: string;
  title: string;
  detail: string;
  firstSeenAt: number;
  to?: string;
  onClick?: () => void;
}

const ICON: Record<SmartAlert['id'], LucideIcon> = {
  stuck: Wrench, ready: PackageCheck, stock: Boxes, suppliers: Truck, debtors: Users,
};
const TILE: Record<string, string> = {
  stuck: 'bg-danger-soft text-danger',
  ready: 'bg-[#ffedd5] text-[#ea580c]',
  stock: 'bg-warning-soft text-warning',
  suppliers: 'bg-info-soft text-info',
  debtors: 'bg-[#ede9fe] text-[#7c3aed]',
  update: 'bg-primary-soft text-primary',
};
const UPDATE_DISMISSED_KEY = 'fm-notification-update-dismissed';
const UPDATE_SEEN_KEY = 'fm-notification-update-seen';

/**
 * The panel's backdrop is the app itself, dimmed until it is context rather than content: nothing behind the panel is meant to
 * be read. The scrim does the dimming on its own - no backdrop-filter, because
 * a filter samples the backdrop on every frame while the cards fly in and while the list scrolls, which is the one way
 * this change could cost a mid-range phone its smoothness. The stops are dark enough that the white cards own the
 * screen (that was the point of his choice) and light enough at the bottom that the cards keep a floor under them.
 */
const SCRIM = 'linear-gradient(180deg, rgba(9,11,22,.96) 0%, rgba(9,11,22,.94) 42%, rgba(9,11,22,.90) 100%)';
/**
 * White cards on a dark scrim: a drop shadow all but disappears into the dark, so the edge is a 1px ring that stays
 * crisp where a lighter patch of the app shows through, and the shadow is only there to darken the few pixels under the
 * card. (On the old light panel the shadow itself was what separated the cards; here the dark does that job.)
 */
const CARD_SHADOW = '0 0 0 1px rgba(10,12,24,.10), 0 10px 20px -10px rgba(0,0,0,.90)';
const CARD_SHADOW_PRESSED = '0 0 0 2px rgba(179,169,255,.55), 0 14px 26px -12px rgba(0,0,0,.95)';
/**
 * The strip behind the status bar is painted with what this screen paints along its very top edge: the scrim's first
 * stop over the app's own page surface (#FAFBFE) = #13151F. The icons have to go light, or the clock and the battery
 * turn dark-on-dark and disappear.
 */
const NOTIF_TONE: StatusBarTone = { color: '#13151F', darkIcons: false };

const stored = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };
const store = (key: string, value: string): void => { try { localStorage.setItem(key, value); } catch { /* session only */ } };

const countLine = (n: number): string =>
  n === 0 ? 'لا توجد إشعارات جديدة' : n === 1 ? 'إشعار جديد واحد' : n === 2 ? 'إشعاران جديدان' : `${n} إشعارات جديدة`;

/**
 * Full-screen notifications over the dimmed app. Cards start at the bell's own
 * point (measured, never assumed), small and tilted, then fly into the list;
 * closing reverses the stagger so the bottom card returns into the bell first.
 * The bell itself stays mounted above this layer in AppLayout as the close button.
 */
export function NotificationsOverlay({ phase, onRequestClose, onClosed }: {
  phase: Phase;
  onRequestClose: () => void;
  onClosed: () => void;
}) {
  const navigate = useNavigate();
  const { alerts, clearAll, loaded, error } = useSmartAlerts();
  const update = useAppUpdate();
  const up = useUpdateState();
  const [updateDismissed, setUpdateDismissed] = useState(() => stored(UPDATE_DISMISSED_KEY));
  const [entered, setEntered] = useState(false);
  const [pressedKey, setPressedKey] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [offsets, setOffsets] = useState<Record<string, { x: number; y: number }>>({});
  const [settled, setSettled] = useState(false);
  const cardRefs = useRef(new Map<string, HTMLButtonElement>());
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const initialKeys = useRef<Set<string> | null>(null);
  const pendingAction = useRef<(() => void) | null>(null);
  const historyPushed = useRef(false);
  const historyPopped = useRef(false);
  const suppressPop = useRef(false);
  const closing = phase === 'closing';
  const phaseRef = useRef(phase); phaseRef.current = phase;
  // Newest claim wins in statusBarTone, so the strip goes dark for as long as the panel is up and hands the screen
  // below it back when the panel unmounts.
  useStatusBarTone('notifications', NOTIF_TONE);

  const items = useMemo<Notice[]>(() => {
    const list: Notice[] = alerts.map((alert) => ({
      key: alert.id, icon: ICON[alert.id], tile: TILE[alert.id]!, title: alert.title,
      detail: alert.detail, firstSeenAt: alert.firstSeenAt ?? Date.now(), to: alert.to,
    }));
    if (update && updateDismissed !== update.version) {
      const seenRaw = stored(UPDATE_SEEN_KEY);
      const seen = seenRaw?.startsWith(`${update.version}|`) ? Number(seenRaw.split('|')[1]) : NaN;
      const firstSeenAt = Number.isFinite(seen) ? seen : Date.now();
      if (!Number.isFinite(seen)) store(UPDATE_SEEN_KEY, `${update.version}|${firstSeenAt}`);
      list.push({
        key: 'update', icon: Monitor, tile: TILE.update!,
        title: up.phase === 'ready' ? 'التحديث جاهز للتثبيت' : up.phase === 'downloading' ? 'جارٍ تنزيل التحديث' : 'تحديث جديد',
        detail: up.phase === 'ready' ? `الإصدار ${update.version} · اضغط للتثبيت الآن`
          : up.phase === 'downloading' ? `الإصدار ${update.version} · ${up.pct}% · يكتمل تلقائيًا`
          : `الإصدار ${update.version} · اضغط لعرض التفاصيل`,
        firstSeenAt, onClick: openUpdateDialog,
      });
    }
    return list;
  }, [alerts, update, updateDismissed, up.phase, up.pct]);

  const [renderCount, setRenderCount] = useState(() => initialRenderCount(items.length, window.innerHeight));
  const rendered = items.slice(0, renderCount);
  const renderedCount = rendered.length;

  // First render decides the screenful; >20 grows by screenfuls while scrolling.
  useLayoutEffect(() => {
    setRenderCount((current) => {
      const initial = initialRenderCount(items.length, window.innerHeight);
      if (current === 0) return initial;
      return Math.min(items.length, Math.max(current, Math.min(initial, items.length)));
    });
  }, [items.length]);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    const root = scrollRef.current;
    if (!sentinel || !root || renderCount >= items.length) return;
    const grow = () => setRenderCount((current) => nextRenderCount(current, items.length, window.innerHeight));
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) grow(); }, { root, rootMargin: '240px' });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [items.length, renderCount]);

  // Measure each opening card against the bell before paint, then release the flight.
  useLayoutEffect(() => {
    if (closing || entered) return;
    const bell = document.querySelector<HTMLElement>('[data-alert-bell]');
    if (!bell) { setEntered(true); return; }
    const bellRect = bell.getBoundingClientRect();
    const bellX = bellRect.left + bellRect.width / 2;
    const bellY = bellRect.top + bellRect.height / 2;
    const next: Record<string, { x: number; y: number }> = {};
    rendered.forEach((item) => {
      const el = cardRefs.current.get(item.key);
      if (!el) return;
      const rect = el.getBoundingClientRect();
      next[item.key] = { x: bellX - (rect.left + rect.width / 2), y: bellY - (rect.top + rect.height / 2) };
    });
    if (initialKeys.current === null) initialKeys.current = new Set(rendered.map((item) => item.key));
    setOffsets(next);
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => setEntered(true)));
    return () => cancelAnimationFrame(frame);
    // rendered is intentionally read once for the opening flight
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [closing, entered, renderedCount]);

  const finishClose = useCallback(() => {
    const action = pendingAction.current;
    pendingAction.current = null;
    if (historyPushed.current && !historyPopped.current) {
      historyPushed.current = false;
      suppressPop.current = true;
      try { window.history.back(); } catch { suppressPop.current = false; }
      // Let the consumed entry settle before navigating, or Back would pop the destination.
      window.setTimeout(() => { suppressPop.current = false; onClosed(); action?.(); }, 40);
      return;
    }
    onClosed();
    action?.();
  }, [onClosed]);

  // Android Back: one history entry for the panel, the same pattern the wizards use.
  useEffect(() => {
    const push = window.setTimeout(() => {
      try { window.history.pushState({ fmNotifications: true }, ''); historyPushed.current = true; } catch { /* Back keeps its normal behaviour */ }
    }, 0);
    const onPop = () => {
      if (suppressPop.current) { suppressPop.current = false; return; }
      historyPopped.current = true;
      historyPushed.current = false;
      onRequestClose();
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.clearTimeout(push);
      window.removeEventListener('popstate', onPop);
      if (historyPushed.current && !historyPopped.current) {
        historyPushed.current = false;
        try { window.history.back(); } catch { /* ignore */ }
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!entered || closing) return;
    const timer = window.setTimeout(() => setSettled(true), CARD_FLIGHT_MS + staggerDelay(Math.max(0, renderedCount - 1), renderedCount, false));
    return () => window.clearTimeout(timer);
  }, [entered, closing, renderedCount]);

  useEffect(() => {
    if (!closing) return;
    setEntered(false);
    const timer = window.setTimeout(finishClose, closeDurationMs(renderedCount));
    return () => window.clearTimeout(timer);
  }, [closing, finishClose, renderedCount]);

  const pick = (item: Notice) => {
    if (closing || clearing || pressedKey) return;
    setPressedKey(item.key);
    window.setTimeout(() => {
      if (phaseRef.current !== 'open') { setPressedKey(null); return; }
      pendingAction.current = item.to ? () => navigate(item.to!) : item.onClick ?? null;
      onRequestClose();
    }, 170);
  };

  const clear = () => {
    if (closing || clearing || items.length === 0) return;
    setClearing(true);
    window.setTimeout(() => {
      clearAll();
      if (update) { store(UPDATE_DISMISSED_KEY, update.version); setUpdateDismissed(update.version); }
      setClearing(false);
    }, 230);
  };

  const cardStyle = (item: Notice, index: number): CSSProperties => {
    const fromBell = initialKeys.current?.has(item.key) ?? true;
    const offset = offsets[item.key];
    const atBell = !entered && fromBell && offset;
    const pressed = pressedKey === item.key;
    const atRest = settled && !closing && !pressed && !clearing;
    return {
      transform: pressed ? 'scale(1.02)' : atBell ? `translate(${offset.x}px, ${offset.y}px) scale(0.16) rotate(-6deg)` : atRest ? 'none' : 'translate(0, 0) scale(1) rotate(0deg)',
      opacity: clearing || atBell ? 0 : 1,
      boxShadow: pressed ? CARD_SHADOW_PRESSED : CARD_SHADOW,
      transitionProperty: atRest ? 'none' : 'transform, opacity, box-shadow',
      transitionDuration: atRest ? '0ms' : pressed ? '160ms' : `${CARD_FLIGHT_MS}ms`,
      transitionTimingFunction: 'cubic-bezier(0.22, 0.9, 0.28, 1)',
      transitionDelay: atRest || pressed || clearing ? '0ms' : `${staggerDelay(index, renderedCount, closing)}ms`,
      zIndex: pressed ? 2 : 1,
    };
  };

  return createPortal(
    <>
      {/* Layering is explicit and flat: scrim 40, panel 50, bell 60 (AppLayout).
          No wrapper with z-index/transform/opacity/filter may wrap these siblings,
          or the scrim can paint over the cards once its fade settles. */}
      <div aria-hidden="true" data-notifications-scrim
        className="fixed inset-0 z-40 md:hidden"
        style={{ zIndex: 40, background: SCRIM, opacity: closing ? 0 : 1, transitionProperty: closing ? 'opacity' : 'none', transitionDuration: closing ? '180ms' : '0ms', transitionDelay: closing ? `${Math.max(0, closeDurationMs(renderedCount) - 180)}ms` : '0ms' }} />
      <section dir="rtl" role="dialog" aria-modal="true" aria-label="الإشعارات" data-notifications-overlay data-notifications-panel
        style={{ zIndex: 50 }}
        className="fixed inset-0 z-50 flex flex-col pt-[env(safe-area-inset-top)] md:hidden">
        <header className="relative flex items-start justify-between gap-3 px-5 pb-3 pt-5"
          style={{ opacity: 1, pointerEvents: closing ? 'none' : 'auto' }}>
          <div>
            <h2 className="text-[27px] font-black leading-tight text-[#F4F6FB]">الإشعارات</h2>
            <p className="mt-0.5 text-[13px] font-semibold text-[#C7CBD8]" aria-live="polite">{countLine(items.length)}</p>
          </div>
          <button type="button" onClick={clear} disabled={items.length === 0 || clearing || closing}
            className="shrink-0 rounded-full px-2 py-1 text-[13px] font-bold text-[#B3A9FF] transition-opacity disabled:opacity-35">
            مسح الكل
          </button>
        </header>

        <div ref={scrollRef} data-notifications-scroll
          className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[150px]"
          onScroll={(event) => {
            const el = event.currentTarget;
            if (renderCount < items.length && el.scrollTop + el.clientHeight >= el.scrollHeight - 240) {
              setRenderCount((current) => nextRenderCount(current, items.length, window.innerHeight));
            }
          }}>
          {!loaded ? (
            <div className="rounded-2xl bg-card p-5 text-sm font-bold text-muted" style={{ boxShadow: CARD_SHADOW }} role="status">جارٍ التحقق من الإشعارات…</div>
          ) : items.length === 0 ? (
            <div className="flex items-center gap-3 rounded-2xl bg-card p-5" style={{ boxShadow: CARD_SHADOW }} data-notifications-empty>
              <span className="grid size-11 shrink-0 place-items-center rounded-[13px] bg-success-soft text-success"><BadgeCheck size={21} /></span>
              <span>
                <span className="block text-[16px] font-extrabold">لا توجد إشعارات جديدة</span>
                <span className="mt-0.5 block text-[13px] text-muted">{error ? 'تعذّر تحديث بعض البيانات، وستظهر الإشعارات عند عودة الاتصال.' : 'كل شيء تحت السيطرة الآن.'}</span>
              </span>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {rendered.map((item, index) => {
                const Icon = item.icon;
                return (
                  <button key={item.key} type="button" data-notification-card={item.key}
                    ref={(el) => { if (el) cardRefs.current.set(item.key, el); else cardRefs.current.delete(item.key); }}
                    onClick={() => pick(item)} disabled={closing}
                    style={cardStyle(item, index)}
                    className={cn('relative flex w-full items-center gap-3 rounded-2xl bg-card p-3.5 text-start')}>
                    <span className={cn('grid size-11 shrink-0 place-items-center rounded-[13px]', item.tile)} aria-hidden="true">
                      <Icon size={21} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[16px] font-extrabold leading-snug text-foreground">{item.title}</span>
                      <span className="mt-0.5 block text-[13px] leading-snug text-muted">{item.detail}</span>
                    </span>
                    <span className="shrink-0 self-start pt-0.5 text-[11px] font-semibold text-muted">
                      {relativeNotificationTime(item.firstSeenAt)}
                    </span>
                  </button>
                );
              })}
              {renderCount < items.length && <div ref={sentinelRef} aria-hidden="true" className="h-2" />}
            </div>
          )}
        </div>
      </section>
    </>,
    document.body,
  );
}
