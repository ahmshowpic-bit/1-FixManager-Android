import { useSyncExternalStore } from 'react';
import { customerError } from '@/lib/customerMessage';
import { toast } from 'sonner';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { settingsApi } from '@/api/settings';
import { DriveBackup, readDownloaded } from './driveBackup';
import { driveJobBusy } from './driveJob';
import { SecretStore } from './secretStore';
import { refreshAllQueries } from './queryClient';
import { canApplyNow, pullDue, runPull, type PullEvent, type PulledFile, type PullPorts } from './pcPull';

/**
 * DISABLED under protocol 2 — unreachable from production. Drive is backup only, never sync: nothing
 * installs this, nothing calls pullNow, and a persisted fm.pcPull.v1 switch can no longer auto-apply
 * a computer backup. The library stays only so its proofs keep describing the old behaviour.
 *
 * The phone side of «جلب أحدث نسخة من الكمبيوتر تلقائيًا»: the switch (device-local, never inside a backup), the one
 * secret it needs (the computer backup's password, which also protects the safety copy), the real ports for
 * {@link runPull}, and the moments a pull is attempted (app opened / back to the screen, and the owner switching it on).
 *
 * The switch is the consent: a newer computer backup is applied as soon as one is found (app open or resume), with a
 * safety copy of the live data taken first, so a wrong pull is undone by restoring that copy from the same list. Only a
 * backup already uploading, or the app being off screen, holds it back; a file that could not be applied then is applied
 * on the next check. `pulled` is the record that matters: a file in the backup list is only held, not applied.
 */
export interface PullState { on: boolean; lastTryAt: number; lastAdded: string; newestPcAt: number; lastApplied: string; safetyCopy: string; pulled: PulledFile[] }
const KEY = 'fm.pcPull.v1';
const CACHE = 'drive-restore.msbak';
/** SecretStore slot holding the computer backup's password (the 'pin' slot stays the phone's own backup number). */
const PC_SLOT = 'pc';

const empty = (): PullState => ({ on: false, lastTryAt: 0, lastAdded: '', newestPcAt: 0, lastApplied: '', safetyCopy: '', pulled: [] });
export const loadPull = (): PullState => {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<PullState> | null;
    if (!j) return empty();
    const s = { ...empty(), ...j };
    // A state written before holding and applying were told apart cannot be trusted about what was applied:
    // the next open checks again instead of waiting out the six-hour gap.
    if (!Array.isArray(j.pulled)) s.lastTryAt = 0;
    return s;
  } catch { return empty(); }
};
export const savePull = (s: PullState): void => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* the switch just repeats its old state */ } };

const discardCache = async (path: string = CACHE): Promise<void> => { await Filesystem.deleteFile({ path, directory: Directory.Cache }).catch(() => undefined); };

/** Turning it on stores the computer backup password, so the first automatic pull does not have to ask anything. */
export async function enablePull(pcPassword: string): Promise<void> {
  try { await SecretStore.set(pcPassword, PC_SLOT); }
  catch { throw new Error('تعذّر حفظ كلمة المرور على هذا الهاتف. حاول مرة أخرى.'); }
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
async function applyPulled(name: string): Promise<{ same: boolean; safetyCopy?: string }> {
  const pcPassword = await SecretStore.get(PC_SLOT);
  await settingsApi.verify(name, pcPassword);                        // wrong password -> throws, nothing replaced
  // Then compare the backup's tables with the live ones, so an identical backup is not applied again. A comparison that
  // cannot run for any reason falls back to applying: it must never be the reason a newer backup is not applied.
  let same = false;
  try { same = (await settingsApi.same(name, pcPassword)).same; } catch { same = false; }
  if (same) return { same: true };
  const safety = await settingsApi.createBackup(pcPassword);         // the undo copy, same password, same screen
  await settingsApi.restore(name, pcPassword);                       // replaces the live data in place
  return { same: false, safetyCopy: safety.name };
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

const canApply = (): boolean => canApplyNow({ driveJobBusy: driveJobBusy(), visible: typeof document === 'undefined' || document.visibilityState === 'visible' });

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
    const event = await runPull(ports(canApply), before.newestPcAt, before.pulled);
    const at = 'createdTime' in event ? Date.parse(event.createdTime) : NaN;
    // Holding a file is not applying it: every outcome that leaves a file on the phone records it as not applied,
    // and only `applied` marks the data as replaced.
    const record = (applied: boolean): PulledFile[] => {
      if (!('id' in event)) return before.pulled;
      const entry: PulledFile = { id: event.id, name: event.name, createdTime: event.createdTime, applied };
      return [...before.pulled.filter((p) => p.id !== event.id), entry];
    };
    const touched = event.kind === 'added' || event.kind === 'applied' || event.kind === 'same' || event.kind === 'kept' || event.kind === 'exists';
    savePull({
      ...before, lastTryAt: Date.now(),
      // `same` counts as handled: the phone already holds that data, so the same Drive file is not compared again
      ...(touched ? { lastAdded: event.name, pulled: record(event.kind === 'applied' || event.kind === 'same') } : {}),
      ...(event.kind === 'applied'
        ? { lastApplied: event.name, safetyCopy: event.safetyCopy, ...(Number.isFinite(at) ? { newestPcAt: Math.max(before.newestPcAt, at) } : {}) }
        : {}),
    });
    if (event.kind === 'applied') {
      // the backup was applied on the live connection: every screen re-reads it in place, no app restart
      toast.success('تم تطبيق نسخة الكمبيوتر. حُفظت نسخة أمان من بياناتك السابقة في القائمة.');
      onDone();
      await refreshAllQueries().catch(() => undefined);
    } else if (event.kind === 'same') {
      toast.success('نسخة الكمبيوتر مطابقة لبياناتك الحالية. لم يتغير شيء.');
      onDone();
    } else if (event.kind === 'added') {
      toast.success('وصلت نسخة الكمبيوتر الأحدث إلى القائمة. ستُطبق عند فتح التطبيق في المرة التالية.');
      onDone();
    } else if (event.kind === 'kept' && opts.announce) toast.error(customerError(event.message, 'تعذّر تطبيق نسخة الكمبيوتر. بياناتك الحالية لم تتغير.'));
    else if (event.kind === 'failed' && opts.announce) toast.error(customerError(event.message, 'تعذّر تطبيق نسخة الكمبيوتر. بياناتك الحالية لم تتغير.'));
    return event;
  } finally { running = false; setPulling(false); }
}

let installed = false;
/** App opened / came back to the screen: try a pull if the switch is on and the last check is old enough. */
export function installPcPull(onDone: () => void): void {
  if (installed) return; installed = true;
  // a file held but never applied is retried on every open (no network: it is already on the phone); otherwise the
  // 6-hour gap applies before Drive is asked again
  const check = () => { const s = loadPull(); if (s.pulled.some((p) => !p.applied) || pullDue(s, Date.now())) void pullNow(onDone); };
  document.addEventListener('visibilitychange', check);
  void check();
}
