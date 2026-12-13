/**
 * «جلب أحدث نسخة من الكمبيوتر تلقائيًا»: the rules and the runner, with no imports at all so the node proof drives every
 * edge case (no computer backups, the newest already downloaded, a download that dies midway, the switch turned off
 * mid-pull, a wrong computer password, a file that could not be applied yet) without a phone, a Google account or a
 * database.
 *
 * What a pull does when the switch is on: find the newest computer backup this phone should have, take a safety copy of
 * the live data, then replace the live data with that backup. The switch is the consent; the safety copy stays in the
 * same list, so a wrong pull is undone from the same screen. Every exit path removes the downloaded file from the private
 * cache.
 *
 * Two rules learned the hard way:
 *  - The app names an imported file from the backup's own header, which is NOT the Drive name minus its platform prefix
 *    (the upload time differs from the time the backup was made), so everything downstream uses the name the import
 *    returned.
 *  - Holding a file is not the same as having applied it. A file that was imported but never applied is applied next,
 *    whatever its date says and however the local list looks, and it is never downloaded a second time. The local list
 *    proves only that a file exists on the phone, never that the data was replaced.
 */

/** One entry of the Drive list (the fields the pull needs). */
export interface PullFile { id: string; localName: string; platform: string; createdTime: string; size: number }
/** One entry of the app's own backup list. */
export interface PullLocal { name: string }
/** A Drive file this phone has already downloaded, and whether its data was actually applied. */
export interface PulledFile { id: string; name: string; createdTime: string; applied: boolean }

export type PullReason = 'off' | 'no-pc' | 'have-newest' | 'ready';
export interface PullDecision { target: PullFile | null; reason: PullReason; mode: 'download' | 'apply'; name: string }

/** At most one automatic check every 6 hours: Drive is not asked on every glance at the app. */
export const PULL_GAP_MS = 6 * 3_600_000;
/** The switch state kept on the phone (never inside a backup). `newestPcAt` remembers the newest computer backup this
 *  phone has already held, so a copy the owner deleted from the list is not pulled back on the next check. */
export interface PullSwitch { on: boolean; lastTryAt: number; newestPcAt: number }
/** Should an app-open / resume check try a pull now? A clock moved backwards counts as due. */
export const pullDue = (s: PullSwitch, now: number): boolean => { const since = now - s.lastTryAt; return s.on && (since >= PULL_GAP_MS || since < 0); };

/**
 * Whether a replacement may start right now. The owner's switch is the consent, so having written something earlier in
 * this session is NOT a reason to refuse: opening the app is what lands the backup. Only two things hold it back — a
 * backup upload in flight (one Drive job at a time) and the app not being on screen.
 */
export const canApplyNow = (s: { driveJobBusy: boolean; visible: boolean }): boolean => !s.driveJobBusy && s.visible;

/**
 * What the switch's setup form refuses. Only an empty field: the password is whatever the computer backup itself uses,
 * a 4-digit number or a longer one, and the file decides whether it is right (verify proves it before anything moves).
 * Nothing on this path may be stricter than the backup that is being opened.
 */
export function pullSetupError(pcPassword: string): string | null {
  return pcPassword.trim() ? null : 'كلمة المرور مطلوبة';   // the same words the restore dialog uses for an empty field
}

const time = (iso: string): number => { const t = Date.parse(iso); return Number.isFinite(t) ? t : 0; };

/**
 * Which computer backup (if any) is worth working on, and whether it needs downloading or only applying.
 * 1. A file this phone holds but never applied comes first, whatever its date: the data was never replaced.
 * 2. Otherwise the newest file the phone does not hold yet, and only when it is newer than everything it holds.
 * 3. Otherwise nothing: `have-newest` also covers a copy the owner deleted from the list.
 */
export function decidePull(files: PullFile[], local: PullLocal[], enabled: boolean, knownPcAt = 0, pulled: PulledFile[] = []): PullDecision {
  const none = (reason: PullReason): PullDecision => ({ target: null, reason, mode: 'download', name: '' });
  if (!enabled) return none('off');
  const held = new Set(local.map((l) => l.name));
  const pc = files.filter((f) => f.platform === 'pc');
  if (pc.length === 0) return none('no-pc');
  const byId = new Map(pulled.map((p) => [p.id, p]));
  const isHeld = (f: PullFile): boolean => byId.has(f.id) || held.has(f.localName);
  const isApplied = (f: PullFile): boolean => byId.get(f.id)?.applied === true;
  const newestFirst = [...pc].sort((a, b) => time(b.createdTime) - time(a.createdTime));

  const parked = newestFirst.find((f) => isHeld(f) && !isApplied(f));
  if (parked) return { target: parked, reason: 'ready', mode: 'apply', name: byId.get(parked.id)?.name ?? parked.localName };

  const newestHeld = pc.filter(isHeld).reduce((max, f) => Math.max(max, time(f.createdTime)), knownPcAt);
  const fresh = newestFirst.find((f) => !isHeld(f) && !isApplied(f) && (newestHeld === 0 || time(f.createdTime) > newestHeld));
  if (fresh) return { target: fresh, reason: 'ready', mode: 'download', name: fresh.localName };

  return none('have-newest');
}

export type PullEvent =
  | { kind: 'skip'; reason: PullReason }
  /** in the list but not applied yet (a backup is uploading, or the app is off screen); applied on the next check */
  | { kind: 'added'; id: string; name: string; createdTime: string }
  | { kind: 'exists'; id: string; name: string; createdTime: string }
  /** a safety copy of the live data was taken and the live data now holds the pulled backup */
  | { kind: 'applied'; id: string; name: string; createdTime: string; safetyCopy: string }
  /** the backup holds exactly the data already on the phone: nothing was replaced and nothing was copied */
  | { kind: 'same'; id: string; name: string; createdTime: string }
  /** in the list but the replacement did not happen; the live data is untouched */
  | { kind: 'kept'; id: string; name: string; createdTime: string; message: string }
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
  /** Proves the pulled file's password, compares its data with the live data, and only then takes a safety copy and
   *  replaces the live data. `same` means nothing was replaced because the contents already match. Throws on failure. */
  apply(name: string): Promise<{ same: boolean; safetyCopy?: string }>;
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
export async function runPull(ports: PullPorts, knownPcAt = 0, pulled: PulledFile[] = []): Promise<PullEvent> {
  if (!ports.isEnabled()) return { kind: 'skip', reason: 'off' };
  let decision: PullDecision;
  try { decision = decidePull(await ports.listDrive(), await ports.listLocal(), true, knownPcAt, pulled); }
  catch (e) { return { kind: 'failed', message: messageOf(e) }; }
  const file = decision.target;
  if (!file) return { kind: 'skip', reason: decision.reason };

  // already on the phone, never applied: apply it now, with no second download
  if (decision.mode === 'apply') {
    if (!ports.canApply()) return { kind: 'added', id: file.id, name: decision.name, createdTime: file.createdTime };
    try {
      const r = await ports.apply(decision.name);
      return r.same
        ? { kind: 'same', id: file.id, name: decision.name, createdTime: file.createdTime }
        : { kind: 'applied', id: file.id, name: decision.name, createdTime: file.createdTime, safetyCopy: r.safetyCopy ?? '' };
    } catch (e) { return { kind: 'kept', id: file.id, name: decision.name, createdTime: file.createdTime, message: messageOf(e) }; }
  }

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
  catch (e) { return alreadyThere(e) ? { kind: 'exists', id: file.id, name: file.localName, createdTime: file.createdTime } : { kind: 'failed', message: messageOf(e) }; }

  // The app stores an imported file under the name in the backup's own header, which can differ from the Drive name:
  // verify and restore must look for the name that exists, not for the one Drive used.
  const localName = stored.name;

  if (!ports.canApply()) return { kind: 'added', id: file.id, name: localName, createdTime: file.createdTime };
  try {
    const r = await ports.apply(localName);
    return r.same
      ? { kind: 'same', id: file.id, name: localName, createdTime: file.createdTime }
      : { kind: 'applied', id: file.id, name: localName, createdTime: file.createdTime, safetyCopy: r.safetyCopy ?? '' };
  } catch (e) { return { kind: 'kept', id: file.id, name: localName, createdTime: file.createdTime, message: messageOf(e) }; }
}
