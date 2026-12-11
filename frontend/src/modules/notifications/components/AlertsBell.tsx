import { Bell } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useSmartAlerts } from '../hooks/useSmartAlerts';
import { bellState } from '../lib/bellState';

/**
 * The alert bell. It used to sit in the app's top banner; the banner is gone, so the bell now floats over the page
 * content in the corner above the bottom bar: same count, same red/green meaning, one tap away on every screen, and it
 * takes no height away from the page.
 */
export function AlertsBell({ onOpen }: { onOpen: () => void }) {
  const { alerts, loaded, error } = useSmartAlerts();
  const state = bellState(alerts);
  const label = !loaded ? 'التنبيهات، جارٍ التحقق' : error ? 'التنبيهات، تعذّر تحديث بعض البيانات' : state.count ? `${state.count} تنبيهات نشطة${state.attention ? '، تحتاج متابعة' : ''}` : 'لا توجد تنبيهات';
  return (
    <button type="button" onClick={onOpen} aria-label={label} title={label} data-alert-bell data-count={loaded ? state.count : 0} data-state={!loaded ? 'loading' : state.tone}
      className="absolute end-4 bottom-[74px] z-40 flex h-12 w-12 items-center justify-center rounded-full border border-border bg-card shadow-lg transition-transform active:scale-95 md:hidden">
      <Bell size={22} className={!loaded || !state.count ? 'text-muted' : state.attention ? 'text-danger' : 'text-success'} />
      {loaded && state.count > 0 && (
        <span aria-hidden="true" className={cn('absolute -end-1 -top-1 flex min-h-5 min-w-5 items-center justify-center rounded-full border-2 border-card px-1 text-[10px] font-extrabold leading-none text-white', state.attention ? 'bg-danger' : 'bg-success')}>{state.count > 99 ? '99+' : state.count}</span>
      )}
    </button>
  );
}
