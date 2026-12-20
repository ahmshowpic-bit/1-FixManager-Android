import { onWriteSuccess } from '@/api/client';
import { settingsApi } from '@/api/settings';
import { isBackupPin } from '../../../shared/backupPin';
import { selectLocalCopiesToDelete } from './backupRetention';
import { DriveBackup } from './driveBackup';
import { driveJobBusy, startDriveBackup } from './driveJob';
import { loadNudge, saveNudge, shouldRunDailyDriveBackup } from './driveNudge';
import { syncApi } from '@/api/sync';
import { backupDayOf, decideDailyBackup, emptyBackupCoordination } from '../../../shared/backupCoordination';
import { SecretStore } from './secretStore';
import { featureEntitledNow } from '@/modules/license/lib/entitlement';

/**
 * Daily automatic Drive backup, only when data changed. It runs while the app is open OR in the background (not killed):
 * a 15-minute timer, coming back to the screen, and going to the background all ask «is a backup due?». No change = no upload.
 * If Android kills the app, the next opening catches up. State lives on the device (never inside a backup).
 */
export const DAY_MS = 86_400_000;

/** «the daily copy needs its four-digit number»: set the first time a backup is due with none stored, cleared when he picks one. */
const PIN_NEEDED = 'fm.backupPin.needed';
export const markBackupPinNeeded = (): void => { try { localStorage.setItem(PIN_NEEDED, '1'); } catch { /* the prompt then waits for the next open */ } };
export const clearBackupPinNeeded = (): void => { try { localStorage.removeItem(PIN_NEEDED); } catch { /* nothing to clear */ } };
export const backupPinNeeded = (): boolean => { try { return localStorage.getItem(PIN_NEEDED) === '1'; } catch { return false; } };
export interface AutoState { dirtyAt: number; lastOkStart: number; lastOkAt: number; failures: number; nextTryAt: number; failNoticeDay: string }
const KEY = 'fm.autoBackup.v1';
/** The phone's own copy keeps its own schedule: it must never wait for Drive, and it must not spend the Drive attempt's state. */
const LOCAL_KEY = 'fm.localBackup.v1';
const initial = (): AutoState => ({ dirtyAt: 0, lastOkStart: 0, lastOkAt: 0, failures: 0, nextTryAt: 0, failNoticeDay: '' });
const readState = (key: string): AutoState => {
  try { return { ...initial(), ...(JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<AutoState> | null ?? {}) }; } catch { return initial(); }
};
const writeState = (key: string, s: AutoState): void => { try { localStorage.setItem(key, JSON.stringify(s)); } catch { /* the rule then repeats at the next check */ } };
export function loadAuto(): AutoState { return readState(KEY); }
export function saveAuto(s: AutoState): void { writeState(KEY, s); }
export function loadLocal(): AutoState { return readState(LOCAL_KEY); }
export function saveLocal(s: AutoState): void { writeState(LOCAL_KEY, s); }
export const markDirty = (now = Date.now()): void => { const s = loadAuto(); saveAuto({ ...s, dirtyAt: now }); };
const dayOf = (t: number): string => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };

/** Daily + changed + not retrying too soon. A device with no record yet counts as «changed» (data from before this feature exists). */
export function autoDue(s: AutoState, now: number): boolean {
  const changed = s.dirtyAt === 0 || s.dirtyAt > s.lastOkStart;
  return changed && now - s.lastOkAt >= DAY_MS && now >= s.nextTryAt;
}
/** Retry gap after consecutive failures: 15 min, 30 min, then hourly. */
export const retryGap = (failures: number): number => [15, 30][failures - 1] ? [15, 30][failures - 1]! * 60_000 : 3_600_000;

export const afterBackupOk = (s: AutoState, startedAt: number, now: number): AutoState => ({ ...s, lastOkStart: startedAt, lastOkAt: now, failures: 0, nextTryAt: 0 });
export const afterBackupFail = (s: AutoState, now: number): AutoState => ({ ...s, failures: s.failures + 1, nextTryAt: now + retryGap(s.failures + 1) });
/** The system «could not upload» notice shows once per day for automatic runs (the manual one always shows). */
export function failNoticeAllowed(s: AutoState, now: number, auto: boolean): { allowed: boolean; next: AutoState } {
  if (!auto) return { allowed: true, next: s };
  const today = dayOf(now);
  return s.failNoticeDay === today ? { allowed: false, next: s } : { allowed: true, next: { ...s, failNoticeDay: today } };
}

/**
 * While the first transfer from the computer is still pending, the phone holds seed or half-arrived
 * data: an automatic backup would upload that as «the newest copy» and retention could push the real
 * one out. Automatic copies (Drive and local) wait until verification; a manual copy stays available.
 */
export async function bootstrapPending(): Promise<boolean> {
  const st = await syncApi.status().catch(() => null);
  const state = st?.bootstrap?.state;
  return !!state && state !== 'unpaired' && state !== 'verified';
}

let running = false;
/** Called from the timer, from resume and from going to the background. Never throws. */
export async function maybeAutoBackup(onDone: () => void = () => undefined): Promise<void> {
  if (running || driveJobBusy()) return;
  if (!(await featureEntitledNow('backup'))) return; // locked: no copy, no PIN prompt, no sync backup claim
  running = true;
  try {
    // Daily Drive backup is on by default once Drive is linked: linking is the consent, and there is
    // no separate switch to forget. (It used to wait for an autoOn flag nothing ever set, so the daily
    // copy silently never ran.) The flag is still recorded so the reminder knows it is handled.
    let s = loadAuto();
    if (s.dirtyAt === 0) { s = { ...s, dirtyAt: Date.now() }; saveAuto(s); }
    const due = autoDue(s, Date.now());
    if (!due) return;
    const connected = (await DriveBackup.status()).connected;
    if (!shouldRunDailyDriveBackup({ connected, due, bootstrapPending: await bootstrapPending() })) return;
    // One daily copy per account: the computer uploads while present; the phone
    // covers only when it is absent or its copy went stale, and never over a
    // fresh claim or a copy already done today by either device.
    const boot = (await syncApi.status().catch(() => null))?.bootstrap;
    if (boot?.state === 'verified') {
      const decision = decideDailyBackup({ role: 'android', nowMs: Date.now(), peerOnline: boot.peerOnline ?? null, state: boot.backup ?? emptyBackupCoordination() });
      if (decision.action === 'skip') {
        if (decision.reason === 'done-today') saveAuto(afterBackupOk(loadAuto(), Date.now(), Date.now()));
        return;
      }
      await syncApi.backupState(false, backupDayOf(Date.now())).catch(() => undefined);
    }
    if (!loadNudge().autoOn) saveNudge({ ...loadNudge(), autoOn: true });
    let pin: string;
    try { pin = await SecretStore.get(); if (!isBackupPin(pin)) throw new Error('bad'); }
    catch {
      // No number yet, and no backup card to set one in any more: the app asks ONCE, at the moment it first needs it, and the
      // daily copy keeps its schedule instead of switching itself off for good.
      markBackupPinNeeded();
      return;
    }
    startDriveBackup(pin, onDone, { auto: true });
  } catch { /* never block the app */ }
  finally { running = false; }
}

/**
 * The phone's own daily copy, in the app's backups folder, the previous one replaced.
 *
 * The card promises this, and it was not true: the only automatic copy was a Drive upload, so with Drive not linked nothing
 * was ever taken by itself. This asks the same question the Drive job asks (a day has passed and something changed), reads
 * the same four-digit number, writes the copy where Restore looks for it, and never asks whether Drive is connected.
 * The number is only read here: nothing in this path can set or change it.
 */
export interface LocalCopyDeps {
  now: number;
  load: () => AutoState;
  save: (s: AutoState) => void;
  pin: () => Promise<string>;
  create: (pin: string) => Promise<{ name: string }>;
  list: () => Promise<Array<{ name: string; createdAt: string }>>;
  remove: (name: string) => Promise<void>;
}
export type LocalCopyOutcome = 'made' | 'not-due' | 'no-pin' | 'failed';

export async function runLocalCopy(d: LocalCopyDeps): Promise<LocalCopyOutcome> {
  let s = d.load();
  if (s.dirtyAt === 0) { s = { ...s, dirtyAt: d.now }; d.save(s); }        // a device with no record yet counts as «changed»
  if (!autoDue(s, d.now)) return 'not-due';
  let pin: string;
  try { pin = await d.pin(); if (!isBackupPin(pin)) throw new Error('no number'); } catch { return 'no-pin'; }
  const startedAt = d.now;
  try {
    const created = await d.create(pin);
    // one copy: whatever was there before is replaced by this one
    const list = await d.list().catch(() => [] as Array<{ name: string; createdAt: string }>);
    for (const name of selectLocalCopiesToDelete(list, created.name, d.now)) await d.remove(name).catch(() => undefined);
    d.save(afterBackupOk(d.load(), startedAt, d.now));
    return 'made';
  } catch {
    d.save(afterBackupFail(d.load(), d.now));
    return 'failed';
  }
}

let localRunning = false;
/** Never throws. Says nothing to him: the card states the rule, and a failure simply retries on the backoff. */
export async function maybeLocalCopy(now = Date.now()): Promise<LocalCopyOutcome | 'busy'> {
  if (localRunning) return 'busy';
  if (!(await featureEntitledNow('backup'))) return 'not-due';
  if (await bootstrapPending()) return 'not-due';   // seed/half-arrived data must not replace the previous copy
  localRunning = true;
  try {
    const out = await runLocalCopy({
      now, load: loadLocal, save: saveLocal,
      pin: () => SecretStore.get(),
      create: (pin) => settingsApi.createBackup(pin),
      list: () => settingsApi.backups(),
      remove: (name) => settingsApi.remove(name),
    });
    if (out === 'no-pin') markBackupPinNeeded();
    return out;
  } catch { return 'failed'; }
  finally { localRunning = false; }
}

let installed = false;
/** Installs the write watcher, the 15-minute timer and the resume / background triggers (once). */
export function installAutoBackup(onDone: () => void): void {
  if (installed) return; installed = true;
  onWriteSuccess((_m, url) => { if (!url.startsWith('/settings/backups')) markDirty(); });
  const check = () => { void maybeLocalCopy(); void maybeAutoBackup(onDone); };
  setInterval(check, 15 * 60_000);
  document.addEventListener('visibilitychange', check);   // visible: catch up; hidden: last chance while the app is still alive
  void check();
}
