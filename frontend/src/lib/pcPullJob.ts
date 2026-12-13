import { useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { settingsApi } from '@/api/settings';
import { onWriteSuccess } from '@/api/client';
import { DriveBackup, readDownloaded } from './driveBackup';
import { driveJobBusy } from './driveJob';
import { SecretStore } from './secretStore';
import { pullDue, runPull, type PullEvent, type PullPorts } from './pcPull';

/**
 * The phone side of «جلب أحدث نسخة من الكمبيوتر تلقائيًا»: the switch (device-local, never inside a backup), the one
 * secret it needs (the computer backup's password, which also protects the safety copy), the real ports for
 * {@link runPull}, and the moments a pull is attempted (app opened / back to the screen, and the owner switching it on).
 *
 * Replacing the live data only happens on a clean app session: the moment anything is written this session the pull
 * still downloads the backup into the list but never applies it. A safety copy of the live data is taken first, so a
 * wrong pull is undone by restoring it from the same list.
 */
export interface PullState { on: boolean; lastTryAt: number; lastAdded: string; newestPcAt: number; lastApplied: string; safetyCopy: string; pendingName: string; pendingAt: string }
const KEY = 'fm.pcPull.v1';
const CACHE = 'drive-restore.msbak';
/** SecretStore slot holding the computer backup's password (the 'pin' slot stays the phone's own backup number). */
const PC_SLOT = 'pc';

const empty = (): PullState => ({ on: false, lastTryAt: 0, lastAdded: '', newestPcAt: 0, lastApplied: '', safetyCopy: '', pendingName: '', pendingAt: '' });
export const loadPull = (): PullState => {
  try { const j = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<PullState> | null; return { ...empty(), ...(j ?? {}) }; }
  catch { return empty(); }
};
export const savePull = (s: PullState): void => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* the switch just repeats its old state */ } };

const discardCache = async (path: string = CACHE): Promise<void> => { await Filesystem.deleteFile({ path, directory: Directory.Cache }).catch(() => undefined); };

/** Turning it on stores the computer backup password, so the first automatic pull does not have to ask anything. */
export async function enablePull(pcPassword: string): Promise<void> {
  try { await SecretStore.set(pcPassword, PC_SLOT); }
  catch { throw new Error('تعذّر حفظ كلمة المرور على هذا التليفون. جرّب تاني.'); }
  savePull({ ...loadPull(), on: true, lastTryAt: 0 });
}
/** Turning it off forgets the computer password. The daily backup's own number is never touched here. */
export async function disablePull(): Promise<void> {
  savePull({ ...loadPull(), on: false });
  await SecretStore.clear(PC_SLOT).catch(() => undefined);
}

/**
 * Safety copy, then replace. The pulled file's password is proven first (a wrong one stops here with the live data
 * untouched), the safety copy is a normal phone backup in the same list protected by that same password, and only then
 * is the backup applied.
 */
async function applyPulled(name: string): Promise<{ safetyCopy: string }> {
  const pcPassword = await SecretStore.get(PC_SLOT);
  await settingsApi.verify(name, pcPassword);                        // wrong password -> throws, nothing replaced
  const safety = await settingsApi.createBackup(pcPassword);         // the undo copy, same password, same screen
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
    const pending = before.pendingName ? { name: before.pendingName, createdTime: before.pendingAt } : null;
    const event = await runPull(ports(canApply), before.newestPcAt, pending);
    const at = 'createdTime' in event ? Date.parse(event.createdTime) : NaN;
    savePull({
      ...before, lastTryAt: Date.now(),
      // a file that was only added waits for the next check: it must not be counted as handled, or it would sit unapplied
      ...(event.kind === 'added' ? { lastAdded: event.name, pendingName: event.name, pendingAt: event.createdTime } : {}),
      ...(event.kind === 'applied'
        ? { lastAdded: event.name, lastApplied: event.name, safetyCopy: event.safetyCopy, pendingName: '', pendingAt: '', ...(Number.isFinite(at) ? { newestPcAt: Math.max(before.newestPcAt, at) } : {}) }
        : {}),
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
  // a parked file is retried on every open (it costs no network until it is applied); otherwise the 6-hour gap applies
  const check = () => { const s = loadPull(); if (s.pendingName || pullDue(s, Date.now())) void pullNow(onDone); };
  document.addEventListener('visibilitychange', check);
  void check();
}
