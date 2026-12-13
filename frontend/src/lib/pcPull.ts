/**
 * «جلب أحدث نسخة من الكمبيوتر تلقائيًا»: the rules and the runner, with no imports at all so the node proof drives every
 * edge case (no computer backups, the newest already downloaded, a download that dies midway, the switch turned off
 * mid-pull, a wrong computer password, an apply that cannot run because the owner is working) without a phone, a Google
 * account or a database.
 *
 * What a pull does when the switch is on: download the newest computer backup that is strictly newer than the newest one
 * this phone already holds, take a safety copy of the live data, then replace the live data with the pulled backup. The
 * switch is the consent; the safety copy stays in the same list, so a wrong pull is undone from the same screen. Every
 * exit path removes the downloaded file from the private cache.
 *
 * Two rules learned the hard way. The app names an imported file from the backup's own header, which is NOT the Drive
 * name minus its platform prefix (the upload time differs from the time the backup was made), so everything downstream
 * uses the name the import returned. And a file that was downloaded while the owner was working is remembered as pending
 * and applied on the next check instead of being counted as handled.
 */

/** One entry of the Drive list (the fields the pull needs). */
export interface PullFile { id: string; localName: string; platform: string; createdTime: string; size: number }
/** One entry of the app's own backup list. */
export interface PullLocal { name: string }
/** A file that was downloaded and added to the list on an earlier check but never applied (the owner was working). */
export interface PullPending { name: string; createdTime: string }

export type PullReason = 'off' | 'no-pc' | 'have-newest' | 'ready';
export interface PullDecision { target: PullFile | null; reason: PullReason }

/** At most one automatic check every 6 hours: Drive is not asked on every glance at the app. */
export const PULL_GAP_MS = 6 * 3_600_000;
/** The switch state kept on the phone (never inside a backup). `newestPcAt` remembers the newest computer backup this
 *  phone has already held, so a copy the owner deleted from the list is not pulled back on the next check. */
export interface PullSwitch { on: boolean; lastTryAt: number; newestPcAt: number }
/**
 * Whether a replacement may start right now. The owner's switch is the consent, so having written something earlier in
 * this session is NOT a reason to refuse: opening the app is what lands the backup. Only two things hold it back — a
 * backup upload in flight (one Drive job at a time) and the app not being on screen.
 */
export const canApplyNow = (s: { driveJobBusy: boolean; visible: boolean }): boolean => !s.driveJobBusy && s.visible;

/** Should an app-open / resume check try a pull now? A clock moved backwards counts as due. */
export const pullDue = (s: PullSwitch, now: number): boolean => { const since = now - s.lastTryAt; return s.on && (since >= PULL_GAP_MS || since < 0); };

const time = (iso: string): number => { const t = Date.parse(iso); return Number.isFinite(t) ? t : 0; };

/**
 * What the switch's setup form refuses. Only an empty field: the password is whatever the computer backup itself uses,
 * a 4-digit number or a longer one, and the file decides whether it is right (verify proves it before anything moves).
 * Nothing on this path may be stricter than the backup that is being opened.
 */
export function pullSetupError(pcPassword: string): string | null {
  return pcPassword.trim() ? null : 'كلمة المرور مطلوبة';   // the same words the restore dialog uses for an empty field
}

/**
 * Which computer backup (if any) is worth pulling.
 * `have-newest` covers both «nothing missing» and «the missing ones are not newer than the newest one already held»,
 * so an old computer copy the owner deleted from the list is not pulled back on every check.
 */
export function decidePull(files: PullFile[], local: PullLocal[], enabled: boolean, knownPcAt = 0): PullDecision {
  if (!enabled) return { target: null, reason: 'off' };
  const held = new Set(local.map((l) => l.name));
  const pc = files.filter((f) => f.platform === 'pc');
  if (pc.length === 0) return { target: null, reason: 'no-pc' };
  const newestHeld = pc.filter((f) => held.has(f.localName)).reduce((max, f) => Math.max(max, time(f.createdTime)), knownPcAt);
  const missing = pc.filter((f) => !held.has(f.localName)).sort((a, b) => time(b.createdTime) - time(a.createdTime));
  const target = missing[0] ?? null;
  if (!target) return { target: null, reason: 'have-newest' };
  if (newestHeld > 0 && time(target.createdTime) <= newestHeld) return { target: null, reason: 'have-newest' };
  return { target, reason: 'ready' };
}

export type PullEvent =
  | { kind: 'skip'; reason: PullReason }
  /** downloaded and in the list, but not applied (the owner is working right now, so nothing may be replaced) */
  | { kind: 'added'; name: string; createdTime: string }
  | { kind: 'exists'; name: string; createdTime: string }
  /** downloaded, a safety copy of the live data was taken, and the live data now holds the pulled backup */
  | { kind: 'applied'; name: string; createdTime: string; safetyCopy: string }
  /** downloaded and in the list, but the replacement did not happen; the live data is untouched */
  | { kind: 'kept'; name: string; createdTime: string; message: string }
  | { kind: 'cancelled' }
  | { kind: 'failed'; message: string };

/** Everything the runner touches, injected: the phone, Drive, the backup list and the replace step are the caller's. */
export interface PullPorts {
  /** Read at the start and again after the download: switching the switch off mid-pull cancels it. */
  isEnabled(): boolean;
  listDrive(): Promise<PullFile[]>;
  listLocal(): Promise<PullLocal[]>;
  download(file: PullFile): Promise<{ cachePath: string }>;
  /** Reads the downloaded file and removes it from the private cache. */
  readAndDelete(cachePath: string): Promise<Uint8Array>;
  /** Removes a downloaded or half-written copy from the private cache. No argument: whatever the last download left. */
  discard(cachePath?: string): Promise<void>;
  /** Adds the file to the backup list and returns the name it was stored under (from the file's own header). */
  importFile(name: string, bytes: Uint8Array): Promise<{ name: string }>;
  /** True when a replacement may start now: no backup is running and the screen is on (see {@link canApplyNow}). */
  canApply(): boolean;
  /** Checks the pulled file's password, takes a safety copy of the live data, then replaces it. Throws on any failure. */
  apply(name: string): Promise<{ safetyCopy: string }>;
}

const messageOf = (e: unknown): string => {
  const m = (e as { message?: string } | null)?.message;
  return m && /[\u0600-\u06FF]/.test(m) ? m : 'تعذّر تنزيل نسخة الكمبيوتر. بياناتك على الجهاز لم تتغير.';
};
const alreadyThere = (e: unknown): boolean => /موجودة بالفعل/.test((e as { message?: string } | null)?.message ?? '');

/**
 * Runs one pull attempt. Never throws. Every exit path that has a downloaded copy removes it, and the live data is only
 * replaced through {@link PullPorts.apply} — which itself takes the safety copy first.
 */
export async function runPull(ports: PullPorts, knownPcAt = 0, pending: PullPending | null = null): Promise<PullEvent> {
  if (!ports.isEnabled()) return { kind: 'skip', reason: 'off' };

  // An earlier check downloaded this one while the owner was working. Apply it now, without downloading it again.
  if (pending) {
    if (!ports.canApply()) return { kind: 'added', name: pending.name, createdTime: pending.createdTime };
    try { const r = await ports.apply(pending.name); return { kind: 'applied', name: pending.name, createdTime: pending.createdTime, safetyCopy: r.safetyCopy }; }
    catch (e) { return { kind: 'kept', name: pending.name, createdTime: pending.createdTime, message: messageOf(e) }; }
  }

  let decision: PullDecision;
  try { decision = decidePull(await ports.listDrive(), await ports.listLocal(), true, knownPcAt); }
  catch (e) { return { kind: 'failed', message: messageOf(e) }; }
  const file = decision.target;
  if (!file) return { kind: 'skip', reason: decision.reason };

  let cachePath: string;
  try { cachePath = (await ports.download(file)).cachePath; }
  catch (e) { await ports.discard().catch(() => undefined); return { kind: 'failed', message: messageOf(e) }; }

  if (!ports.isEnabled()) { await ports.discard(cachePath).catch(() => undefined); return { kind: 'cancelled' }; }

  let bytes: Uint8Array;
  try { bytes = await ports.readAndDelete(cachePath); }
  catch (e) { await ports.discard(cachePath).catch(() => undefined); return { kind: 'failed', message: messageOf(e) }; }

  // the cache copy is gone by now, so a switch-off here leaves nothing behind and changes nothing
  if (!ports.isEnabled()) return { kind: 'cancelled' };

  let stored: { name: string };
  try { stored = await ports.importFile(file.localName, bytes); }
  catch (e) { return alreadyThere(e) ? { kind: 'exists', name: file.localName, createdTime: file.createdTime } : { kind: 'failed', message: messageOf(e) }; }

  // The app stores an imported file under the name in the backup's own header, which can differ from the Drive name:
  // verify and restore must look for the name that exists, not for the one Drive used.
  const localName = stored.name;

  // the file is in the list; replacing the live data waits until the owner is not working
  if (!ports.canApply()) return { kind: 'added', name: localName, createdTime: file.createdTime };
  try { const r = await ports.apply(localName); return { kind: 'applied', name: localName, createdTime: file.createdTime, safetyCopy: r.safetyCopy }; }
  catch (e) { return { kind: 'kept', name: localName, createdTime: file.createdTime, message: messageOf(e) }; }
}
