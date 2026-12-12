import { Lock, LogIn, Menu, ShieldCheck, UserRound } from 'lucide-react';
import { useState } from 'react';
import { AppLink } from '@/components/AppLink';
import { cn } from '@/lib/cn';
import { SmartAlertsPanel } from '@/modules/notifications/components/SmartAlertsPanel';
import { UpdateNotice } from '@/modules/updates/components/UpdateNotice';
import { isSectionActive, MOBILE_PRIMARY, type NavItem } from './nav';

/** The phone's bottom bar: four primary sections, and a «المزيد» sheet with the rest. */
export function MobileNav({ nav, pathname }: { nav: NavItem[]; pathname: string }) {
  const [moreOpen, setMoreOpen] = useState(false);
  const ready = nav.filter((n) => n.ready);
  const primary = MOBILE_PRIMARY.map((p) => ready.find((n) => n.to === p)).filter((n): n is NavItem => Boolean(n));
  const rest = ready.filter((n) => !MOBILE_PRIMARY.includes(n.to));
  const isActive = (to: string) => isSectionActive(to, pathname);
  return (
    <>
      <nav className="fixed inset-x-0 bottom-0 z-40 flex border-t border-border bg-card md:hidden" aria-label="التنقل السفلي">
        {primary.map(({ to, label, icon: Icon }) => (
          <AppLink key={to} to={to} aria-current={isActive(to) ? 'page' : undefined}
            className={cn('flex flex-1 flex-col items-center justify-center gap-0.5 py-2 text-[10.5px] font-bold', isActive(to) ? 'text-primary' : 'text-muted')}>
            <Icon size={21} />{label}
          </AppLink>
        ))}
        <button type="button" onClick={() => setMoreOpen(true)} aria-expanded={moreOpen}
          className={cn('flex flex-1 flex-col items-center justify-center gap-0.5 py-2 text-[10.5px] font-bold', moreOpen || rest.some((n) => isActive(n.to)) ? 'text-primary' : 'text-muted')}>
          <Menu size={21} />المزيد
        </button>
      </nav>
      {moreOpen && (
        <div className="fixed inset-0 z-50 md:hidden" role="dialog" aria-modal="true" aria-label="المزيد من الأقسام">
          <div className="absolute inset-0 bg-black/40" onClick={() => setMoreOpen(false)} />
          <div className="absolute inset-x-0 bottom-0 max-h-[80%] overflow-y-auto rounded-t-3xl bg-card shadow-2xl">
            <div className="flex items-center justify-between border-b border-border px-4 py-3"><h2 className="font-bold">المزيد</h2><button type="button" onClick={() => setMoreOpen(false)} aria-label="إغلاق المزيد" className="rounded-lg px-3 py-1 text-sm">إغلاق</button></div>
            <div className="grid grid-cols-2 gap-2 p-4">
              {rest.map(({ to, label, icon: Icon }) => (
                <AppLink key={to} to={to} onClick={() => setMoreOpen(false)}
                  className={cn('flex items-center gap-2.5 rounded-xl border border-border px-3.5 py-3 text-sm font-bold', isActive(to) ? 'bg-primary text-white' : 'bg-card')}>
                  <Icon size={19} />{label}
                </AppLink>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** The desktop sidebar on the right (RTL): shop name, current mode, sections, updates, alerts and the lock. */
export function Sidebar({ nav, pathname, shopName, modeLabel, current, pinEnabled, onLock }: {
  nav: NavItem[]; pathname: string; shopName: string; modeLabel: string; current: 'manager' | 'technician'; pinEnabled: boolean; onLock: () => void;
}) {
  return (
    <aside className="hidden w-44 shrink-0 flex-col overflow-hidden bg-sidebar text-white md:flex" aria-label="التنقل الرئيسي">
      <div className="flex items-center gap-2.5 px-4 py-5 text-base font-extrabold whitespace-nowrap"><ShieldCheck size={20} className="shrink-0" /><span className="truncate" dir="auto" title={shopName}>{shopName}</span></div>
      <div className="mx-3 mb-3">
        <div className={cn('flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-bold', current === 'manager' ? 'bg-primary/25 text-white' : 'bg-warning/25 text-amber-200')} role="status" aria-label={`الوضع الحالي: ${modeLabel}`}>
          {current === 'manager' ? <ShieldCheck size={16} /> : <UserRound size={16} />}{modeLabel}
        </div>
      </div>
      <nav className="flex flex-col gap-1 px-3">
        {nav.map(({ to, label, icon: Icon, ready }, idx) =>
          ready ? (
            <AppLink key={to} to={to} aria-current={isSectionActive(to, pathname) ? 'page' : undefined}
              className={cn('flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-semibold transition-colors', isSectionActive(to, pathname) ? 'bg-primary' : 'hover:bg-sidebar-hover')}>
              <Icon size={18} />{label}
              {idx < 9 && <span className="ms-auto text-[10px] font-bold opacity-40" dir="ltr" title={`Ctrl+${idx + 1}`} aria-hidden="true">{idx + 1}</span>}
            </AppLink>
          ) : (
            <span key={to} aria-disabled="true" className="flex cursor-not-allowed items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-semibold opacity-45">
              <Icon size={18} />{label}<span className="ms-auto text-[10px] font-bold">قريباً</span>
            </span>
          ),
        )}
      </nav>
      <UpdateNotice />
      <SmartAlertsPanel />
      {pinEnabled && (
        <div className="mt-auto flex flex-col px-3 pb-4">
          <button type="button" onClick={onLock} className="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-semibold text-white/80 transition-colors hover:bg-sidebar-hover hover:text-white">
            {current === 'technician' ? <><LogIn size={18} />تبديل المستخدم</> : <><Lock size={18} />قفل البرنامج</>}
          </button>
        </div>
      )}
    </aside>
  );
}
