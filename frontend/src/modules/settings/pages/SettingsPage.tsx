import { PERSONAL_ANDROID, isPhoneBuild } from '@/lib/personalEdition';
import { ErrorState } from '@/components/ErrorState';
import { LicenseCard } from '@/modules/license/components/LicenseCard';
import { BackupActionsCard } from '../components/BackupActionsCard';
import { SyncCard } from '../components/SyncCard';
import { SyncDiagnosticsCard } from '../components/SyncDiagnosticsCard';
import { LockOptionsCard } from '../components/LockOptionsCard';
import { PinCard } from '../components/PinCard';
import { StaffCard } from '../components/StaffCard';
import { ShopInfoCard } from '../components/ShopInfoCard';
import { useSettings } from '../hooks/useSettings';

/**
 * One screen, two columns, no scrolling at the normal window size:
 * right = license + app lock, left = shop details + the sync card. (On a very small window the page just scrolls.)
 *
 * Nothing about backups is here any more, by his decision: the app takes its own daily copy, replaces the previous one, and
 * there is nothing to watch or configure. The way back is not a panel either — it is the screen that appears by itself when
 * the data cannot be opened (modules/recovery), so it is there exactly when it is needed and never as a chore to maintain.
 */
export function SettingsPage() {
  const q = useSettings();
  const loading = q.isError
    ? <div className="rounded-xl border border-border bg-card"><ErrorState title="تعذّر تحميل الإعدادات." error={q.error} onRetry={() => void q.refetch()} /></div>
    : <p className="rounded-xl border border-border bg-card p-6 text-center text-sm text-muted">جارٍ التحميل…</p>;
  return (
    <div className="space-y-3">
      <h1 className="text-xl font-extrabold">الإعدادات</h1>
      <div className="grid items-start gap-3 md:grid-cols-2">
        <div className="min-w-0 space-y-3">
          <LicenseCard />
          {q.data ? <><PinCard settings={q.data} />{!PERSONAL_ANDROID && <LockOptionsCard settings={q.data} />}{!PERSONAL_ANDROID && <StaffCard settings={q.data} />}</> : null}
        </div>
        <div className="min-w-0 space-y-3">
          {q.data
            ? <ShopInfoCard key={`${q.data.shopName}|${q.data.shopPhone}|${q.data.shopAddress}`} settings={q.data} />
            : loading}
          {/* Sync and backup do not depend on the settings read: hiding them behind it
              left no way to fix a link or take a copy exactly when something was wrong. */}
          {isPhoneBuild() && <SyncCard />}
          {isPhoneBuild() && <SyncDiagnosticsCard />}
          {isPhoneBuild() && <BackupActionsCard />}
        </div>
      </div>
    </div>
  );
}
