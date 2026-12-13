import { useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { settingsApi } from '@/api/settings';
import { onWriteSuccess } from '@/api/client';
import { DriveBackup, readDownloaded } from './driveBackup';
import { driveJobBusy } from './driveJob';
import { loadNudge } from './driveNudge';
import { SecretStore } from './secretStore';
import { isBackupPin } from '../../../shared/backupPin';
import { pullDue, runPull, type PullEvent, type PullPorts } from './pcPull';

/**
 * The phone side of «جلب أحدث نسخة من الكمبيوتر تلقائيًا»: the switch (device-local, never inside a backup), the two
 * secrets it needs (the computer backup's password, and the phone's own 4-digit number for the safety copy), the real
 * ports for {@link runPull}, and the moments a pull is attempted (app opened / back to the screen, and the owner
 * switching it on).
 *
 * Replacing the live data only happens on a clean app session: the moment anything is written this session the pull
 * still downloads the backup into the list but never applies it. A safety copy of the live data is taken first, so a
 * wrong pull is undone by restoring it from the same list.
 */
export interface PullState { on: boolean; lastTryAt: number; lastAdded: string; newestPcAt: number; lastApplied: string; safetyCopy: string }
const KEY = 'fm.pcPull.v1';
const CACHE = 'drive-restore.msbak';
/** SecretStore slot holding the computer backup's password (the 'pin' slot stays the phone's own backup number). */
const PC_SLOT = 'pc';

const empty = (): PullState => ({ on: false, lastTryAt: 0, lastAdded: '', newestPcAt: 0, lastApplied: '', safetyCopy: '' });
export const loadPull = (): PullState => {
  try { const j = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<PullState> | null; return { ...empty(), ...(j ?? {}) }; }
  catch { return empty(); }
};
export const savePull = (s: PullState): void => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* the switch just repeats its old state */ } };

const discardCache = async (path: string = CACHE): Promise<void> => { await Filesystem.deleteFile({ path, directory: Directory.Cache }).catch(() => undefined); };

/** True when this phone already holds the 4-digit number used for the safety copy. */
export const pullPinStored = (): Promise<boolean> => SecretStore.has().catch(() => false);

/**
 * Turning it on stores both secrets first, so the first automatic pull does not have to ask anything.
 * `pin` is only needed when the phone has no number yet (the daily auto-backup stores the same one).
 */
export async function enablePull(opts: { pcPassword: string; pin?: string }): Promise<void> {
  if (opts.pin !== undefined) await SecretStore.set(opts.pin);
  await SecretStore.set(opts.pcPassword, PC_SLOT);
  savePull({ ...loadPull(), on: true, lastTryAt: 0 });
}
/** Turning it off forgets the computer password. The phone's number is only removed when the daily backup is off too. */
export async function disablePull(): Promise<void> {
  savePull({ ...loadPull(), on: false });
  await SecretStore.clear(PC_SLOT).catch(() => undefined);
  if (!loadNudge().autoOn) await SecretStore.clear().catch(() => undefined);
}

/**
 * Safety copy, then replace. The pulled file's password is proven first (a wrong one stops here with the live data
 * untouched), the safety copy is a normal phone backup in the same list, and only then is the backup applied.
 */
async function applyPulled(name: string): Promise<{ safetyCopy: string }> {
  const pcPassword = await SecretStore.get(PC_SLOT);
  await settingsApi.verify(name, pcPassword);                        // wrong password -> throws, nothing replaced
  const pin = await SecretStore.get().catch(() => '');
  if (!isBackupPin(pin)) throw new Error('محتاج رقم النسخة (٤ أرقام) على التليفون عشان تتاخد نسخة أمان قبل التبديل. افتح الإعداد وأدخله.');
  const safety = await settingsApi.createBackup(pin);                // the undo copy, listed on the same screen
  await settingsApi.restore(name, pcPassword);                       // replaces the live data in place
  return { safetyCopy: safety.name };
}

/** The real ports: Drive list, private cache, the backup list, and the replace step above. */
const ports = (canApply: () => boolean): PullPorts => ({
  isEnabled: () => loadPull().on,
  listDrive: async () => (await DriveBackup.list()).files,
  listLocal: async () => (await settingsApi.backups()).map((b) => ({ name: b.name })),
  download: async (f) => { const d = await DriveBackup.download({ id: f.id }); return { cachePath: d.cachePath }; },
  readAndDelete: (cachePath) => readDownloaded(cachePath),
  discard: (cachePath) => discardCache(cachePath),
  importFile: async (name, bytes) => { const r = await settingsApi.importFile(new File([bytes as BlobPart], name)); return { name: r.name }; },
  canApply,
  apply: applyPulled,
});

let running = false;
let pulling = false;
const subs = new Set<() => void>();
const setPulling = (v: boolean) => { pulling = v; subs.forEach((f) => f()); };
export const pcPullBusy = (): boolean => pulling;
export const subscribePcPull = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const usePcPull = (): boolean => useSyncExternalStore(subscribePcPull, pcPullBusy, pcPullBusy);

/** Anything written since the app opened means the owner is working: a pull may add the file, never replace the data. */
let wroteThisSession = false;
const canApply = (): boolean => !wroteThisSession && !driveJobBusy() && (typeof document === 'undefined' || document.visibilityState === 'visible');

/**
 * One attempt. Returns null when there was nothing to do (switch off, no Drive link, a backup already running, or a pull
 * already running). Failures are returned, not thrown, and only announced when `announce` is set.
 */
export async function pullNow(onDone: () => void, opts: { announce?: boolean } = {}): Promise<PullEvent | null> {
  if (running || driveJobBusy() || !loadPull().on) return null;
  running = true; setPulling(true);
  try {
    const { connected } = await DriveBackup.status().catch(() => ({ connected: false }));
    if (!connected) return null;
    const before = loadPull();
    const event = await runPull(ports(canApply), before.newestPcAt);
    const at = 'createdTime' in event ? Date.parse(event.createdTime) : NaN;
    savePull({
      ...before, lastTryAt: Date.now(),
      ...(event.kind === 'added' || event.kind === 'applied' ? { lastAdded: event.name } : {}),
      ...(Number.isFinite(at) ? { newestPcAt: Math.max(before.newestPcAt, at) } : {}),
      ...(event.kind === 'applied' ? { lastApplied: event.name, safetyCopy: event.safetyCopy } : {}),
    });
    if (event.kind === 'applied') {
      toast.success(`تم تطبيق نسخة الكمبيوتر. نسخة أمان من بياناتك القديمة محفوظة في القايمة باسم ${event.safetyCopy}.`);
      onDone();
      setTimeout(() => window.location.reload(), 3000);   // every screen re-reads the replaced data
    } else if (event.kind === 'added') {
      toast.success('نسخة الكمبيوتر الأحدث نزلت للقايمة. ما اتطبقتش لأن فيه شغل بدأ على التطبيق؛ هتتطبق أول ما تفتحه.');
      onDone();
    } else if (event.kind === 'kept' && opts.announce) toast.error(event.message);
    else if (event.kind === 'failed' && opts.announce) toast.error(event.message);
    return event;
  } finally { running = false; setPulling(false); }
}

let installed = false;
/** App opened / came back to the screen: try a pull if the switch is on and the last check is old enough. */
export function installPcPull(onDone: () => void): void {
  if (installed) return; installed = true;
  onWriteSuccess((_m, url) => { if (!url.startsWith('/settings/backups')) wroteThisSession = true; });
  const check = () => { if (pullDue(loadPull(), Date.now())) void pullNow(onDone); };
  document.addEventListener('visibilitychange', check);
  void check();
}
