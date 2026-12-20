/** When to remind the owner about Google Drive backup. Pure rules + a tiny device-local store (never part of a backup). */
export const DAY = 86_400_000;
export interface NudgeState { step: number; nextAt: number; never: boolean; lastWeeklyAt: number; autoOn: boolean; lastAutoTry: number }
export const initialNudge = (): NudgeState => ({ step: 0, nextAt: 0, never: false, lastWeeklyAt: 0, autoOn: false, lastAutoTry: 0 });

/** Gaps between «link Drive» reminders: 3, 10, 30 days, then every 90. */
export const gapDays = (step: number): number => [3, 10, 30][step] ?? 90;

export type Nudge = 'link' | 'weekly' | null;
/** Called when the app is opened. Linked: only the weekly «last backup» reminder. Not linked: the link suggestion on its schedule, unless refused for good. */
export function decideNudge(s: NudgeState, now: number, linked: boolean, lastBackupAt: number | null): Nudge {
  if (linked) {
    if (s.autoOn) return null;                                      // automatic backup handles it
    const stale = lastBackupAt === null || now - lastBackupAt >= 7 * DAY;
    return stale && now - s.lastWeeklyAt >= 7 * DAY ? 'weekly' : null;
  }
  if (s.never) return null;
  return now >= s.nextAt ? 'link' : null;
}
export const afterLinkDismissed = (s: NudgeState, now: number): NudgeState => ({ ...s, step: s.step + 1, nextAt: now + gapDays(s.step) * DAY });
export const afterNever = (s: NudgeState): NudgeState => ({ ...s, never: true });
export const afterWeekly = (s: NudgeState, now: number): NudgeState => ({ ...s, lastWeeklyAt: now });
/** Automatic backup runs only when the app is opened and 7 days have passed since the newest Drive backup. */
export const autoBackupDue = (s: NudgeState, now: number, lastBackupAt: number | null): boolean =>
  s.autoOn && (lastBackupAt === null || now - lastBackupAt >= 7 * DAY) && now - s.lastAutoTry >= 6 * 3_600_000;

/** Daily Drive backup is on by default once Drive is linked — linking is the consent, no separate switch.
 *  It only waits for its day, for a change, and for the first transfer from the computer to verify. */
export const shouldRunDailyDriveBackup = (a: { connected: boolean; due: boolean; bootstrapPending: boolean }): boolean =>
  a.connected && a.due && !a.bootstrapPending;

const KEY = 'fm.driveNudge.v1';
export function loadNudge(): NudgeState {
  try { const j = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<NudgeState> | null; return { ...initialNudge(), ...(j ?? {}) }; } catch { return initialNudge(); }
}
export function saveNudge(s: NudgeState): void { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode: reminders just repeat */ } }
export const daysAgo = (at: number, now: number): number => Math.max(0, Math.floor((now - at) / DAY));
