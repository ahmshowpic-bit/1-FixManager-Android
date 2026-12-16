import { onWriteSuccess } from '@/api/client';
import { isBackupPin } from '../../../shared/backupPin';
import { DriveBackup } from './driveBackup';
import { driveJobBusy, startDriveBackup } from './driveJob';
import { loadNudge } from './driveNudge';
import { SecretStore } from './secretStore';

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
const initial = (): AutoState => ({ dirtyAt: 0, lastOkStart: 0, lastOkAt: 0, failures: 0, nextTryAt: 0, failNoticeDay: '' });
export function loadAuto(): AutoState {
  try { return { ...initial(), ...(JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<AutoState> | null ?? {}) }; } catch { return initial(); }
}
export function saveAuto(s: AutoState): void { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* the rule then repeats at the next check */ } }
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

let running = false;
/** Called from the timer, from resume and from going to the background. Never throws. */
export async function maybeAutoBackup(onDone: () => void = () => undefined): Promise<void> {
  if (running || driveJobBusy()) return;
  running = true;
  try {
    if (!loadNudge().autoOn) return;
    let s = loadAuto();
    if (s.dirtyAt === 0) { s = { ...s, dirtyAt: Date.now() }; saveAuto(s); }
    if (!autoDue(s, Date.now())) return;
    if (!(await DriveBackup.status()).connected) return;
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

let installed = false;
/** Installs the write watcher, the 15-minute timer and the resume / background triggers (once). */
export function installAutoBackup(onDone: () => void): void {
  if (installed) return; installed = true;
  onWriteSuccess((_m, url) => { if (!url.startsWith('/settings/backups')) markDirty(); });
  const check = () => void maybeAutoBackup(onDone);
  setInterval(check, 15 * 60_000);
  document.addEventListener('visibilitychange', check);   // visible: catch up; hidden: last chance while the app is still alive
  void check();
}
