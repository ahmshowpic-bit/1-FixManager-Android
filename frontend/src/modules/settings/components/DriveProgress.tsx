import { formatBytes } from '../lib/backupForm';

/**
 * Honest progress for the Drive card. `value` (0-100) is real bytes done / bytes total; without it the bar is an
 * indeterminate stripe with a stage label (used only for steps whose size is not known in advance).
 */
export function DriveProgress({ title, value, done, total }: { title: string; value?: number | null; done?: number; total?: number }) {
  const known = typeof value === 'number';
  const pct = known ? Math.max(0, Math.min(100, Math.round(value))) : null;
  return (
    <div data-drive-progress role="status" className="rounded-lg border border-border bg-card px-3 py-2.5">
      <div className="text-sm font-bold">{title}</div>
      <div role="progressbar" aria-label={title} aria-valuemin={0} aria-valuemax={100} {...(pct !== null ? { 'aria-valuenow': pct } : {})} className="relative mt-2 h-2 overflow-hidden rounded-full bg-border">
        {pct !== null
          ? <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${pct}%` }} />
          : <div className="absolute inset-y-0 w-1/3 animate-pulse rounded-full bg-primary" style={{ insetInlineStart: '33%' }} />}
      </div>
      {pct !== null && (
        <div className="mt-1.5 flex justify-between text-xs font-semibold text-muted">
          <span>{pct}%</span>
          {typeof done === 'number' && typeof total === 'number' && total > 0 && <span dir="rtl">{formatBytes(done)} من {formatBytes(total)}</span>}
        </div>
      )}
    </div>
  );
}
