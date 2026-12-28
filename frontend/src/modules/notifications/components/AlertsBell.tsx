import { Bell } from 'lucide-react';
import { useEffect, useState } from 'react';
import { cn } from '@/lib/cn';
import { useSmartAlerts } from '../hooks/useSmartAlerts';
import { bellState } from '../lib/bellState';

/**
 * The alert bell. It used to sit in the app's top banner; the banner is gone, so the bell now floats over the page
 * content in the corner above the bottom bar: same count, same red/green meaning, one tap away on every screen, and it
 * takes no height away from the page.
 */
/**
 * True while anything is layered over the page: a Radix dialog, a bottom sheet, the alerts overlay — anything that
 * carries role="dialog". The bell floats at z-60, so without this it stays on top of an open sheet and gets cut by it.
 */
function useOverlayOpen(): boolean {
  const [over, setOver] = useState(false);
  useEffect(() => {
    const read = () => setOver(document.querySelector('[role="dialog"]') !== null);
    read();
    const mo = new MutationObserver(read);
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['role', 'aria-modal', 'data-state'] });
    return () => mo.disconnect();
  }, []);
  return over;
}

export function AlertsBell({ open = false, closing = false, onToggle }: { open?: boolean; closing?: boolean; onToggle: () => void }) {
  const { alerts, loaded, error } = useSmartAlerts();
  const covered = useOverlayOpen();
  // Nothing layered above the page? then the bell may float. A sheet, dialog or modal is open → the bell goes away
  // entirely (not just dimmed) and comes back the moment that closes.
  if (covered && !open) return null;
  const state = bellState(alerts);
  const label = open ? 'إغلاق الإشعارات' : !loaded ? 'التنبيهات، جارٍ التحقق' : error ? 'التنبيهات، تعذّر تحديث بعض البيانات' : state.count ? `${state.count} تنبيهات نشطة${state.attention ? '، تحتاج متابعة' : ''}` : 'لا توجد تنبيهات';
  return (
    <button type="button" onClick={onToggle} aria-label={label} title={label} aria-expanded={open} data-alert-bell data-open={open || undefined} data-closing={closing || undefined} data-count={loaded ? state.count : 0} data-state={!loaded ? 'loading' : state.tone} style={{ zIndex: 60 }}
      className={cn('absolute end-4 bottom-[74px] z-[60] flex h-12 w-12 items-center justify-center rounded-full border border-border bg-card shadow-lg transition-[transform,box-shadow] active:scale-95 md:hidden',
        open && 'ring-2 ring-primary ring-offset-2 ring-offset-background')}>
      <Bell size={22} className={!loaded || !state.count ? 'text-muted' : state.attention ? 'text-danger' : 'text-success'} />
      {loaded && state.count > 0 && (
        <span aria-hidden="true" className={cn('absolute -end-1 -top-1 flex min-h-5 min-w-5 items-center justify-center rounded-full border-2 border-card px-1 text-[10px] font-extrabold leading-none text-white', state.attention ? 'bg-danger' : 'bg-success')}>{state.count > 99 ? '99+' : state.count}</span>
      )}
    </button>
  );
}
