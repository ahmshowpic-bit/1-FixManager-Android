import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Swipe down at the top of a screen to refresh it, the way phone apps people already use do it. The gesture only starts
 * when the page is scrolled to the very top, so normal scrolling is never taken away; the indicator grows with the
 * finger, and letting go past the threshold runs the refresh and keeps the spinner until it finishes.
 */
const THRESHOLD = 60;
const MAX = 90;

export interface PullToRefresh {
  /** Put on the page's outer element: the scroll container is found above it. */
  rootRef: React.RefObject<HTMLDivElement | null>;
  /** How far the indicator is open, in px. */
  distance: number;
  /** Past the threshold: letting go refreshes. */
  armed: boolean;
  /** The refresh is running. */
  busy: boolean;
}

export function usePullToRefresh(onRefresh: () => Promise<unknown> | void, enabled = true): PullToRefresh {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [distance, setDistance] = useState(0);
  const [busy, setBusy] = useState(false);
  const refresh = useRef(onRefresh);
  refresh.current = onRefresh;

  const scroller = useCallback((): HTMLElement | null => {
    let el: HTMLElement | null = rootRef.current?.parentElement ?? null;
    while (el) {
      const style = getComputedStyle(el).overflowY;
      if (style === 'auto' || style === 'scroll') return el;
      el = el.parentElement;
    }
    return null;
  }, []);

  useEffect(() => {
    const root = rootRef.current;
    if (!enabled || !root) return;
    let startY = 0;
    let active = false;
    let travelled = 0;
    let running = false;

    const onStart = (e: TouchEvent) => {
      const sc = scroller();
      active = !running && !!sc && sc.scrollTop <= 0 && e.touches.length === 1;
      if (!active) return;
      startY = e.touches[0]!.clientY;
      travelled = 0;
    };
    const onMove = (e: TouchEvent) => {
      if (!active) return;
      const sc = scroller();
      const dy = e.touches[0]!.clientY - startY;
      if (!sc || sc.scrollTop > 0 || dy <= 0) { travelled = 0; setDistance(0); return; }
      travelled = Math.min(MAX, dy / 2);
      setDistance(travelled);
      if (e.cancelable) e.preventDefault();   // hold the page still while the finger is down
    };
    const finish = () => {
      if (!active) return;
      active = false;
      const reached = travelled;
      travelled = 0;
      if (reached < THRESHOLD) { setDistance(0); return; }
      running = true; setBusy(true); setDistance(THRESHOLD);
      void Promise.resolve(refresh.current()).catch(() => undefined).finally(() => { running = false; setBusy(false); setDistance(0); });
    };

    root.addEventListener('touchstart', onStart, { passive: true });
    root.addEventListener('touchmove', onMove, { passive: false });
    root.addEventListener('touchend', finish);
    root.addEventListener('touchcancel', finish);
    return () => {
      root.removeEventListener('touchstart', onStart);
      root.removeEventListener('touchmove', onMove);
      root.removeEventListener('touchend', finish);
      root.removeEventListener('touchcancel', finish);
    };
  }, [enabled, scroller]);

  return { rootRef, distance, armed: distance >= THRESHOLD, busy };
}
