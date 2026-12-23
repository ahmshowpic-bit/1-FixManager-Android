import { useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { settingsApi } from '@/api/settings';
import { backupKeepAlive } from './backupKeepAlive';
import { planDriveResume } from '../../../shared/driveResume';
import { clearsPending } from '../../../shared/driveFailure';
import { DriveBackup, driveErrorMessage } from './driveBackup';
import { afterBackupFail, afterBackupOk, bootstrapPending, failNoticeAllowed, loadAuto, saveAuto } from './autoBackup';
import { selectToDelete } from './backupRetention';
import { syncApi } from '@/api/sync';
import { backupDayOf } from '../../../shared/backupCoordination';
import { featureEntitledNow } from '@/modules/license/lib/entitlement';

/**
 * A Drive backup runs as a background job: the dialog closes at once, a small bar shows the progress, and the result
 * Routine background work is silent; only a failure (or a manual backup's result) surfaces. The encrypted file is first made on the phone and only then uploaded;
 * the old Drive copies are removed by the native side only AFTER the new upload is verified, so an interrupted upload never costs an older backup.
 * If the app is killed while uploading, the half-sent upload is simply repeated from the start on the next open (the file on the phone is kept until then).
 */
export type DriveJobState =
  | { phase: 'idle' }
  | { phase: 'creating'; auto?: boolean }
  | { phase: 'uploading'; percent: number; sent?: number; total?: number; auto?: boolean }
  | { phase: 'error'; message: string };

const PENDING_KEY = 'fm-drive-pending';
let state: DriveJobState = { phase: 'idle' };
const subs = new Set<() => void>();
const set = (s: DriveJobState) => { state = s; subs.forEach((f) => f()); };
export const getDriveJob = (): DriveJobState => state;
export const subscribeDriveJob = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const useDriveJob = (): DriveJobState => useSyncExternalStore(subscribeDriveJob, getDriveJob, getDriveJob);
export const dismissDriveJob = () => { if (state.phase === 'error') set({ phase: 'idle' }); };
export const driveJobBusy = (): boolean => state.phase === 'creating' || state.phase === 'uploading';

const readPending = (): string | null => { try { return localStorage.getItem(PENDING_KEY); } catch { return null; } };
const writePending = (name: string | null) => { try { if (name) localStorage.setItem(PENDING_KEY, name); else localStorage.removeItem(PENDING_KEY); } catch { /* ignore */ } };

export interface DriveJobOptions { /** a scheduled backup (not tapped by the owner): the local copy is removed after a good upload and the failure notice shows once a day */ auto?: boolean }

/** After a verified upload: keep only this copy (older android copies on Drive are removed one by one; PC copies are never touched). */
async function applyRetention(keepName: string): Promise<void> {
  // While the first transfer is pending, retention must not push older real copies out for a seed one.
  if (await bootstrapPending().catch(() => false)) return;
  try {
    const files = (await DriveBackup.list()).files;
    const keep = files.find((f) => f.localName === keepName);
    for (const id of selectToDelete(files, Date.now(), keep?.id)) { await DriveBackup.remove?.({ id }).catch(() => undefined); }
  } catch { /* retention is housekeeping: a failure only leaves an extra old copy */ }
}

async function upload(name: string, startedAt: number, onDone: () => void, opts: DriveJobOptions): Promise<void> {
  set({ phase: 'uploading', percent: 0, auto: !!opts.auto });
  writePending(name);
  const gate = failNoticeAllowed(loadAuto(), Date.now(), !!opts.auto);
  const sub = await DriveBackup.addListener('progress', (p) => { if (p.name === name) set({ phase: 'uploading', percent: Math.max(0, Math.min(100, Math.round(p.percent))), sent: p.sent, total: p.total, auto: !!opts.auto }); }).catch(() => null);
  try {
    await DriveBackup.backup({ name, notifyFail: gate.allowed });
    writePending(null);
    void DriveBackup.cancelUpload?.().catch(() => undefined);   // verified: nothing is owed any more
    saveAuto(afterBackupOk(loadAuto(), startedAt, Date.now()));
    await syncApi.backupState(true, backupDayOf(Date.now())).catch(() => undefined);
    set({ phase: 'idle' });                               // background success is silent; manual backup reports back
    if (!opts.auto) toast.success('تم حفظ النسخة الاحتياطية في Google Drive.');
    await applyRetention(name);
    if (opts.auto) await settingsApi.remove(name).catch(() => undefined);   // the Drive copy is the backup
    onDone();
  } catch (e) {
    // A transient failure keeps the debt (this marker and the native one), so it is retried on the next open; a
    // permanent refusal drops it instead of retrying forever, and the reason is what the card shows.
    if (clearsPending((e as { code?: string } | null)?.code)) writePending(null);
    saveAuto(afterBackupFail({ ...loadAuto(), failNoticeDay: gate.next.failNoticeDay }, Date.now()));
    const reason = driveErrorMessage(e);
    set({ phase: 'error', message: `لم يكتمل رفع النسخة. ${reason} النسخة المشفّرة موجودة داخل التطبيق.` });
    onDone();
  } finally { void sub?.remove(); }
}

/** Makes the encrypted copy on the phone, then uploads it. Returns at once; never throws. A short foreground service keeps Android from freezing the app meanwhile. */
export function startDriveBackup(pin: string, onDone: () => void, opts: DriveJobOptions = {}): boolean {
  if (driveJobBusy()) { if (!opts.auto) toast('يوجد رفع نسخة احتياطية جارٍ بالفعل.'); return false; }
  set({ phase: 'creating', auto: !!opts.auto });
  void (async () => {
    const startedAt = Date.now();
    if (!(await featureEntitledNow('backup'))) { set({ phase: 'idle' }); return; }
    await backupKeepAlive.begin();
    try {
      await DriveBackup.ensureNotifications?.().catch(() => undefined);   // system notification for progress/result when the app is closed
      let name: string;
      try {
        name = (await settingsApi.createBackup(pin)).name;
        // Marked the moment the file exists: a process killed between the copy and the upload must still finish that
        // upload on the next open, and the marker is the only thing that remembers it.
        writePending(name);
        // And handed to WorkManager as well, which is the only path that survives a reboot. Unique work with KEEP, so
        // this never queues a second upload over the one about to run here; it uploads the file that already exists.
        void DriveBackup.scheduleUpload?.({ name }).catch(() => undefined);
      }
      catch (e) {
        const m = (e as { message?: string } | null)?.message;
        saveAuto(afterBackupFail(loadAuto(), Date.now()));
        set({ phase: 'error', message: `تعذّر إنشاء النسخة. ${m && /[\u0600-\u06FF]/.test(m) ? m : 'بياناتك لم تتغير.'}` });
        return;
      }
      onDone();
      await upload(name, startedAt, onDone, opts);
    } finally { await backupKeepAlive.end(); }
  })();
  return true;
}

/** On app open: first check Drive. If the cut-off upload actually landed (native side finished while the app was gone) it is finished here: success toast, retention, notification cleared.
 *  Only when the file is not on Drive is it uploaded again from the copy kept on the phone (once per interruption). A stale progress notification is always cleared. */
export async function resumeDriveBackup(onDone: () => void): Promise<void> {
  if (!(await featureEntitledNow('backup'))) return;
  const name = readPending();
  const busy = driveJobBusy();
  // Drive is asked only when the answer can change what happens (shared/driveResume.ts holds the rule).
  const connected = name && !busy ? await DriveBackup.status().then((s) => s.connected).catch(() => false) : false;
  let landed = false;
  if (name && !busy && connected) { try { landed = !!(await DriveBackup.reconcile?.({ name }))?.found; } catch { landed = false; } }
  const action = planDriveResume({ pending: name, busy, connected: !!connected, found: landed });
  if (action === 'busy') return;
  if (action === 'nothing') { await DriveBackup.clearNotification?.().catch(() => undefined); return; }
  // The marker is kept while Drive is unlinked: the debt outlives the link, and linking again must finish it.
  if (action === 'wait-for-drive') { await DriveBackup.clearNotification?.().catch(() => undefined); return; }
  if (!name) return;
  if (action === 'finish') {
    writePending(null);
    void DriveBackup.cancelUpload?.().catch(() => undefined);
    await DriveBackup.clearNotification?.().catch(() => undefined);
    saveAuto(afterBackupOk(loadAuto(), Date.now(), Date.now()));
    await syncApi.backupState(true, backupDayOf(Date.now())).catch(() => undefined);
    set({ phase: 'idle' }); // resumed background backup finishes silently
    await applyRetention(name);
    onDone();
    return;
  }
  await DriveBackup.clearNotification?.().catch(() => undefined);
  await upload(name, Date.now(), onDone, { auto: true });
}
