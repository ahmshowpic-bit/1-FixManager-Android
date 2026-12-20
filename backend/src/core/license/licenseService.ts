import type { LicenseStatus } from '../../../../shared/types/license';
import {
  CLOCK_TOLERANCE_MS, daysBetween, evaluateLicense, judgeMarkers, LicenseError, licenseHashOf,
  featureEntitled, licenseKeyFingerprint, localDate, markerChecksum, markerChecksumOk, markerSlotValues, normDevice,
  serializeMarker, verifyLicenseText, type MarkerVerdict, type PublicJwk, type RawMarkerSlots,
} from './license';
import { LICENSE_PUBLIC_KEY } from './publicKey';

/** Expected fingerprint of the shipped verification key (also embedded in the web service and the guard). */
const EXPECTED_KEY_FINGERPRINT = 'c3df458d27200f29aeb01d3ef0a20dada42d3bda9b7c12135a275eb2df5693d0';
export const TAMPER_LOCK_MESSAGE = 'تعذّر التحقق من بيانات التفعيل على هذا الجهاز. البرنامج في وضع العرض فقط، ويمكنك أخذ نسخة احتياطية. صحّح تاريخ الجهاز ووقته، ثم أدخل كود تفعيل ساريًا من الإعدادات.';

/** Where the license text and the sealed last-use markers live (files in the user's data folder, in production). */
export interface LicenseStorage {
  readLicense(): string | null;
  writeLicense(text: string): void;
  readMarkers(): RawMarkerSlots;
  writeMarkers(values: { legacy: string; a: string; b: string }): void;
  /** Fail-closed wipe on tamper: delete the licence and session keys only — never shop data, markers, PIN or backups. */
  wipeLicenceAndSession?(): void;
}

const PERSIST_EVERY_MS = 10 * 60 * 1000;
const RECHECK_EVERY_MS = 10_000;
/** How far the PC clock may differ from a trusted internet server and still count as «correct». Generous on purpose: a wrong time zone / daylight-saving setting (an hour off, common in Egypt) is not tampering, and licenses are counted in whole days. */
export const ONLINE_CLOCK_TOLERANCE_MS = 3 * 3600 * 1000;

export class LicenseService {
  private text: string | null;
  private verdict: MarkerVerdict;
  private tamperLock = false;
  private fingerprintBad = false;
  private lastPersisted = 0;
  private lastCheck = 0;
  private readonly now: () => Date;

  constructor(private readonly deps: { deviceId: string; storage: LicenseStorage; pub: PublicJwk; now?: () => Date }) {
    this.now = deps.now ?? (() => new Date());
    this.text = deps.storage.readLicense() || null;
    this.verdict = this.judge(deps.storage.readMarkers());
    this.lastCheck = this.now().getTime();
    // startup integrity check: key fingerprint + sealed markers, fail closed on tamper
    if (licenseKeyFingerprint(LICENSE_PUBLIC_KEY) !== EXPECTED_KEY_FINGERPRINT) { this.fingerprintBad = true; this.wipeAndLock(); }
    else if (this.isTamper()) this.wipeAndLock();
    else this.tamperLock = this.text === null && this.verdict.kind !== 'none';
  }

  get deviceId(): string { return this.deps.deviceId; }

  private judge(raw: RawMarkerSlots): MarkerVerdict {
    return judgeMarkers(raw, this.text, markerChecksumOk(this.deps.deviceId),
      this.text === null ? null : licenseHashOf(this.text));
  }

  /** Tamper = markers failed verification, a licence with every marker deleted, or a stored older code (k below the sealed max). */
  private isTamper(): boolean {
    if (this.verdict.kind === 'tamper') return true;
    if (this.text !== null && this.verdict.kind === 'none') return true;
    if (this.text !== null && this.verdict.maxK > 0) {
      const v = verifyLicenseText(this.text, this.deps.pub);
      if (v.ok && v.payload.k < this.verdict.maxK) return true;
    }
    return false;
  }

  /**
   * Fail-closed self-protection: wipe the licence + session keys (shop data, PIN, backups and
   * the marker evidence stay), re-seal the markers as a lock record carrying maxMs/maxK, and
   * stay view-only until a valid code (k >= maxK, clock not behind the markers) is entered.
   */
  private wipeAndLock(): void {
    const wiped = this.text;
    let knownK = this.verdict.maxK;
    if (wiped !== null) {
      const v = verifyLicenseText(wiped, this.deps.pub);
      if (v.ok) knownK = Math.max(knownK, v.payload.k);
    }
    this.text = null;
    this.tamperLock = true;
    try {
      if (this.deps.storage.wipeLicenceAndSession) this.deps.storage.wipeLicenceAndSession();
      else this.deps.storage.writeLicense('');
    } catch { /* the in-memory lock still holds */ }
    const ms = this.verdict.maxMs ?? this.now().getTime();
    const counter = this.verdict.maxCounter + 1;
    const licenseHash = licenseHashOf(wiped ?? '');
    const sealed = serializeMarker({ ms, counter, licenseHash, k: knownK, checksum: markerChecksum(this.deps.deviceId, ms, counter, licenseHash, knownK) });
    try { this.deps.storage.writeMarkers({ legacy: String(ms), a: sealed, b: sealed }); } catch { /* lock still holds in memory */ }
    this.verdict = { kind: 'ok', maxMs: ms, maxCounter: counter, maxK: knownK };
  }

  /**
   * Distributed integrity check, re-reading storage: called at startup, by the guard
   * (forced before mutations, throttled for reads), on refresh and before activation.
   */
  recheck(force = false): LicenseStatus {
    const t = this.now().getTime();
    if (!force && t - this.lastCheck < RECHECK_EVERY_MS) return this.status();
    this.lastCheck = t;
    if (licenseKeyFingerprint(LICENSE_PUBLIC_KEY) !== EXPECTED_KEY_FINGERPRINT) {
      if (!this.fingerprintBad) { this.fingerprintBad = true; this.wipeAndLock(); }
      return this.status();
    }
    this.text = this.deps.storage.readLicense() || null;
    this.verdict = this.judge(this.deps.storage.readMarkers());
    if (this.isTamper()) this.wipeAndLock();
    else this.tamperLock = this.text === null && this.verdict.kind !== 'none';
    return this.status();
  }

  /** Signed feature entitlement (legacy licence = all features; only while active). */
  entitled(feature: string): boolean { return featureEntitled(this.status(), feature); }

  /** Cheap and side-effect free: safe to call on every API request. */
  status(): LicenseStatus {
    if (this.tamperLock || this.fingerprintBad) {
      return {
        state: 'clock', message: TAMPER_LOCK_MESSAGE, deviceId: this.deps.deviceId,
        owner: null, expiresAt: null, daysLeft: null,
        activations: this.verdict.maxK > 0 ? this.verdict.maxK : null,
      };
    }
    return evaluateLicense({
      licenseText: this.text, deviceId: this.deps.deviceId, now: this.now(),
      lastSeenMs: this.verdict.maxMs, pub: this.deps.pub,
      markerTamper: this.verdict.kind === 'tamper',
      maxActivationsSeen: this.verdict.maxK,
    });
  }

  /** status() + remembers "the app ran at this time" in all three sealed slots (the clock-rollback check). A legacy-only marker is sealed here on the first refresh. Called at startup, hourly, on focus and by the status route. */
  refresh(): LicenseStatus {
    this.recheck();
    const s = this.status();
    if (s.state === 'active' || s.state === 'expired') {
      const t = this.now().getTime();
      const seeding = this.verdict.kind === 'legacy';
      if (seeding || this.verdict.maxMs === null || t > this.verdict.maxMs) {
        const ms = Math.max(t, this.verdict.maxMs ?? t);
        // in-memory high-water mark: a clock set back during this session is caught at once,
        // even before the next throttled persist reaches the slots
        if (this.verdict.maxMs === null || t > this.verdict.maxMs) this.verdict = { ...this.verdict, maxMs: t } as MarkerVerdict;
        if (seeding || ms - this.lastPersisted >= PERSIST_EVERY_MS) this.persistSeen(ms, s.activations ?? this.verdict.maxK);
      }
    }
    return s;
  }

  /**
   * Accepts a pasted code: must be genuine, for THIS device, not already expired, and not
   * older than the highest activation number already sealed. It clears a tamper/clock lock
   * only with a clock that is not behind the last recorded use — otherwise a rolled-back
   * clock plus a fresh code would launder the markers.
   */
  activate(input: string): LicenseStatus {
    this.recheck(true);
    if (this.fingerprintBad) throw new LicenseError('تعذّر التحقق من سلامة البرنامج على هذا الجهاز. تواصل معنا.');
    const v = verifyLicenseText(input, this.deps.pub);
    if (!v.ok) throw new LicenseError(v.reason === 'format' ? 'الكود غير مكتمل أو مكتوب بشكل خاطئ. انسخه كاملًا كما وصلك.' : 'كود التفعيل غير صحيح أو تم تعديله.');
    if (normDevice(v.payload.d) !== normDevice(this.deps.deviceId)) throw new LicenseError('هذا الكود مخصص لجهاز آخر. تأكد أنك أرسلت كود هذا الجهاز.');
    if (v.payload.pl !== 'lifetime' && daysBetween(localDate(this.now()), v.payload.e) <= 0) throw new LicenseError(`هذا الكود منتهي بتاريخ ${v.payload.e}. اطلب كودًا جديدًا.`);
    if (v.payload.k < this.verdict.maxK) {
      throw new LicenseError('هذا الكود أقدم من آخر كود تفعيل استُخدم على هذا الجهاز. أدخل أحدث كود تفعيل وصلك.');
    }
    const t = this.now().getTime();
    if (this.verdict.maxMs !== null && t < this.verdict.maxMs - CLOCK_TOLERANCE_MS) {
      throw new LicenseError('تاريخ الجهاز أقدم من آخر استخدام للبرنامج. صحّح التاريخ والوقت أولًا ثم أدخل كود التفعيل.');
    }
    this.deps.storage.writeLicense(v.text);
    this.text = v.text;
    this.tamperLock = false;
    this.persistSeen(Math.max(t, this.verdict.maxMs ?? t), v.payload.k);
    return this.status();
  }

  /**
   * Clock-rollback remedy that needs no code. The marker says «the app already ran at a LATER time», so either the clock was set
   * back (cheating) or it was once set forward (and the marker followed it). A trusted server tells them apart: if it agrees with
   * the PC's clock now, the clock is right and the marker is the wrong one, so it is re-sealed at the current time (the counter
   * still only moves forward). If the PC is offline, or the server disagrees (the clock really is wrong), nothing changes and the
   * app stays read-only. Fetching the time is the caller's job; online access is never required.
   * A tamper lock is never cleared this way — only a valid activation clears it.
   */
  async recoverClock(trustedTime: () => Promise<number | null>): Promise<boolean> {
    if (this.tamperLock || this.fingerprintBad || this.status().state !== 'clock' || this.text === null) return false;
    let server: number | null = null;
    try { server = await trustedTime(); } catch { return false; }
    const now = this.now().getTime();
    if (server === null || !Number.isFinite(server) || Math.abs(server - now) > ONLINE_CLOCK_TOLERANCE_MS) return false;
    this.persistSeen(now, this.status().activations ?? this.verdict.maxK);
    return true;
  }

  /** One persist step: counter +1, all three slots re-sealed for the current licence. */
  private persistSeen(ms: number, k: number): void {
    if (this.text === null) return;
    this.lastPersisted = ms;
    const counter = this.verdict.maxCounter + 1;
    const maxK = Math.max(k, this.verdict.maxK);
    try { this.deps.storage.writeMarkers(markerSlotValues(this.deps.deviceId, ms, counter, this.text, maxK)); }
    catch { /* a failed marker write must never stop the app */ return; }
    this.verdict = { kind: 'ok', maxMs: ms, maxCounter: counter, maxK };
  }
}

/** The app may open its data (read-only if expired) once a genuine license for this device exists. */
export const hasUsableLicense = (s: LicenseStatus): boolean => s.state === 'active' || s.state === 'expired' || s.state === 'clock';
