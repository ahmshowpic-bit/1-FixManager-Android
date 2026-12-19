import { Lock, Sparkles } from 'lucide-react';
import type { ReactNode } from 'react';
import { useLicense } from '../hooks/useLicense';

/** True when the signed licence carries a feature list that does not include this feature.
 *  Legacy licences (no list) include everything; only an active licence is gated. */
export function useFeatureLocked(feature: string): boolean {
  const q = useLicense();
  const s = q.data;
  return !!s && s.state === 'active' && s.features !== null && s.features !== undefined && !s.features.includes(feature);
}

/** Very small attractive upgrade banner: formal sales Arabic, no prices, not intrusive. */
export function FeatureLockedBanner() {
  return (
    <div
      data-feature-locked
      role="note"
      className="pointer-events-auto flex max-w-[92%] items-center gap-2.5 rounded-full bg-primary py-1.5 pe-4 ps-2 text-white shadow-lg shadow-primary/30 ring-1 ring-white/25"
    >
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/20">
        <Lock size={14} aria-hidden="true" />
      </span>
      <span className="min-w-0 leading-tight">
        <span className="flex items-center gap-1 text-[13px] font-extrabold">
          رقّي الاشتراك
          <Sparkles size={13} aria-hidden="true" className="opacity-80" />
        </span>
        <span className="block truncate text-[11px] text-white/85">
          هذه الميزة غير متاحة في خطتك الحالية — تواصل معنا لتفعيلها على هذا الجهاز.
        </span>
      </span>
    </div>
  );
}

/**
 * The feature stays visible underneath (dimmed, inert) with the small upgrade
 * banner floating over it, instead of replacing the screen.
 */
export function LockedFeature({ locked, children }: { locked: boolean; children: ReactNode }) {
  if (!locked) return <>{children}</>;
  return (
    <div className="relative">
      <div aria-hidden="true" className="pointer-events-none select-none opacity-55 blur-[1.5px]">
        {children}
      </div>
      <div className="absolute inset-x-0 top-3 z-10 flex justify-center px-3">
        <FeatureLockedBanner />
      </div>
    </div>
  );
}

/** A whole locked section: its title, a dimmed skeleton of what it holds, and the
 *  small «رقّي الاشتراك» banner. No data is fetched for a locked section. */
export function LockedSection({ title, hint }: { title: string; hint: string }) {
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-extrabold">{title}</h1>
      <LockedFeature locked>
        <div className="space-y-3 rounded-xl border border-border bg-card p-5" aria-label={title}>
          <p className="text-sm text-muted">{hint}</p>
          <div className="space-y-2" aria-hidden="true">
            <div className="h-3 w-2/3 rounded bg-muted/20" />
            <div className="h-3 w-1/2 rounded bg-muted/20" />
            <div className="h-3 w-3/5 rounded bg-muted/20" />
          </div>
        </div>
      </LockedFeature>
    </div>
  );
}
