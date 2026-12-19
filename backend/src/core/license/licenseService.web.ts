/**
 * Async twin of licenseService.ts for the Android WebView (WebCrypto verify is async there).
 * Same decision logic, same storage shape, same Arabic messages; every method returns a Promise.
 * Loaded only by the Android bridge runtime; the desktop keeps the synchronous service.
 */
import type { LicenseStatus } from '../../../../shared/types/license';
import {
  CLOCK_TOLERANCE_MS, daysBetween, evaluateLicenseAsync, featureEntitled, judgeMarkersAsync, licenseHashOfAsync,
  licenseKeyFingerprintAsync, localDate, markerChecksumAsync, markerSlotValuesAsync, normDevice,
  verifyLicenseTextAsync, LicenseError, type MarkerVerdict, type PublicJwk, type RawMarkerSlots,
} from './licenseWeb';
import { LICENSE_PUBLIC_KEY } from './publicKey';

/** Expected fingerprint of the shipped verification key (also embedded in the node service and the guard). */
const EXPECTED_KEY_FINGERPRINT = 'c3df458d27200f29aeb01d3ef0a20dada42d3bda9b7c12135a275eb2df5693d0';
export const TAMPER_LOCK_MESSAGE = 'تعذّر التحقق من بيانات التفعيل على هذا الجهاز. البرنامج في وضع العرض فقط، ويمكنك أخذ نسخة احتياطية. صحّح تاريخ الجهاز ووقته، ثم أدخل كود تفعيل ساريًا من الإعدادات.';

/** Where the license text and the sealed last-use markers live (settings table on Android). */
export interface AsyncLicenseStorage {
  readLicense(): Promise<string | null>;
  writeLicense(text: string): Promise<void>;
  readMarkers(): Promise<RawMarkerSlots>;
  writeMarkers(values: { legacy: string; a: string; b: string }): Promise<void>;
  /** Fail-closed wipe on tamper: delete the licence and session keys only — never shop data, markers, PIN or backups. */
  wipeLicenceAndSession?(): Promise<void>;
}

const PERSIST_EVERY_MS = 10 * 60 * 1000;
const RECHECK_EVERY_MS = 10_000;
export const ONLINE_CLOCK_TOLERANCE_MS = 3 * 3600 * 1000;

export class AsyncLicenseService {
  private text: string | null = null;
  private verdict: MarkerVerdict = { kind: 'none', maxMs: null, maxCounter: 0, maxK: 0 };
  private tamperLock = false;
  private fingerprintBad = false;
  private lastPersisted = 0;
  private lastCheck = 0;
  private readonly now: () => Date;

  private constructor(private readonly deps: { deviceId: string; storage: AsyncLicenseStorage; pub: PublicJwk; now?: () => Date }) {
    this.now = deps.now ?? (() => new Date());
  }

  static async open(deps: { deviceId: string; storage: AsyncLicenseStorage; pub: PublicJwk; now?: () => Date }): Promise<AsyncLicenseService> {
    const s = new AsyncLicenseService(deps);
    s.text = (await deps.storage.readLicense()) || null;
    s.verdict = await judgeMarkersAsync(await deps.storage.readMarkers(), s.text, deps.deviceId);
    s.lastCheck = s.now().getTime();
    // startup integrity check: key fingerprint + sealed markers, fail closed on tamper
    if (await licenseKeyFingerprintAsync(LICENSE_PUBLIC_KEY) !== EXPECTED_KEY_FINGERPRINT) { s.fingerprintBad = true; await s.wipeAndLock(); }
    else if (await s.isTamper()) await s.wipeAndLock();
    else s.tamperLock = s.text === null && s.verdict.kind !== 'none';
    return s;
  }

  get deviceId(): string { return this.deps.deviceId; }

  /** Tamper = markers failed verification, a licence with every marker deleted, or a stored older code (k below the sealed max). */
  private async isTamper(): Promise<boolean> {
    if (this.verdict.kind === 'tamper') return true;
    if (this.text !== null && this.verdict.kind === 'none') return true;
    if (this.text !== null && this.verdict.maxK > 0) {
      const v = await verifyLicenseTextAsync(this.text, this.deps.pub);
      if (v.ok && v.payload.k < this.verdict.maxK) return true;
    }
    return false;
  }

  /**
   * Fail-closed self-protection: wipe the licence + session keys (shop data, PIN, backups and
   * the marker evidence stay), re-seal the markers as a lock record carrying maxMs/maxK, and
   * stay view-only until a valid code (k >= maxK, clock not behind the markers) is entered.
   */
  private async wipeAndLock(): Promise<void> {
    const wiped = this.text;
    let knownK = this.verdict.maxK;
    if (wiped !== null) {
      const v = await verifyLicenseTextAsync(wiped, this.deps.pub);
      if (v.ok) knownK = Math.max(knownK, v.payload.k);
    }
    this.text = null;
    this.tamperLock = true;
    try {
      if (this.deps.storage.wipeLicenceAndSession) await this.deps.storage.wipeLicenceAndSession();
      else await this.deps.storage.writeLicense('');
    } catch { /* the in-memory lock still holds */ }
    const ms = this.verdict.maxMs ?? this.now().getTime();
    const counter = this.verdict.maxCounter + 1;
    const licenseHash = await licenseHashOfAsync(wiped ?? '');
    const sealed = JSON.stringify({ ms, counter, licenseHash, k: knownK, checksum: await markerChecksumAsync(this.deps.deviceId, ms, counter, licenseHash, knownK) });
    try { await this.deps.storage.writeMarkers({ legacy: String(ms), a: sealed, b: sealed }); } catch { /* lock still holds in memory */ }
    this.verdict = { kind: 'ok', maxMs: ms, maxCounter: counter, maxK: knownK };
  }

  /**
   * Distributed integrity check, re-reading storage: called at startup, by the guard
   * (forced before mutations, throttled for reads), on refresh and before activation.
   */
  async recheck(force = false): Promise<LicenseStatus> {
    const t = this.now().getTime();
    if (!force && t - this.lastCheck < RECHECK_EVERY_MS) return this.status();
    this.lastCheck = t;
    if (await licenseKeyFingerprintAsync(LICENSE_PUBLIC_KEY) !== EXPECTED_KEY_FINGERPRINT) {
      if (!this.fingerprintBad) { this.fingerprintBad = true; await this.wipeAndLock(); }
      return this.status();
    }
    this.text = (await this.deps.storage.readLicense()) || null;
    this.verdict = await judgeMarkersAsync(await this.deps.storage.readMarkers(), this.text, this.deps.deviceId);
    if (await this.isTamper()) await this.wipeAndLock();
    else this.tamperLock = this.text === null && this.verdict.kind !== 'none';
    return this.status();
  }

  /** Signed feature entitlement (legacy licence = all features; only while active). */
  async entitled(feature: string): Promise<boolean> { return featureEntitled(await this.status(), feature); }

  /** No activation code on this device: locked from the first run, with no free days. */
  async status(): Promise<LicenseStatus> {
    if (this.tamperLock || this.fingerprintBad) {
      return {
        state: 'clock', message: TAMPER_LOCK_MESSAGE, deviceId: this.deps.deviceId,
        owner: null, expiresAt: null, daysLeft: null,
        activations: this.verdict.maxK > 0 ? this.verdict.maxK : null,
      };
    }
    return evaluateLicenseAsync({
      licenseText: this.text, deviceId: this.deps.deviceId, now: this.now(),
      lastSeenMs: this.verdict.maxMs, pub: this.deps.pub,
      markerTamper: this.verdict.kind === 'tamper',
      maxActivationsSeen: this.verdict.maxK,
    });
  }

  /** status() + remembers "the app ran at this time" in all three sealed slots. A legacy-only marker is sealed here on the first refresh. */
  async refresh(): Promise<LicenseStatus> {
    await this.recheck();
    const s = await this.status();
    if (s.state === 'active' || s.state === 'expired') {
      const t = this.now().getTime();
      const seeding = this.verdict.kind === 'legacy';
      if (seeding || this.verdict.maxMs === null || t > this.verdict.maxMs) {
        const ms = Math.max(t, this.verdict.maxMs ?? t);
        // in-memory high-water mark: a clock set back during this session is caught at once,
        // even before the next throttled persist reaches the slots
        if (this.verdict.maxMs === null || t > this.verdict.maxMs) this.verdict = { ...this.verdict, maxMs: t } as MarkerVerdict;
        if (seeding || ms - this.lastPersisted >= PERSIST_EVERY_MS) await this.persistSeen(ms, s.activations ?? this.verdict.maxK);
      }
    }
    return s;
  }

  /**
   * Accepts a pasted code: genuine, for THIS device, not already expired, and not older than
   * the highest activation number already sealed. It clears a tamper/clock lock only with a
   * clock that is not behind the last recorded use.
   */
  async activate(input: string): Promise<LicenseStatus> {
    await this.recheck(true);
    if (this.fingerprintBad) throw new LicenseError('تعذّر التحقق من سلامة البرنامج على هذا الجهاز. تواصل معنا.');
    const v = await verifyLicenseTextAsync(input, this.deps.pub);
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
    await this.deps.storage.writeLicense(v.text);
    this.text = v.text;
    this.tamperLock = false;
    await this.persistSeen(Math.max(t, this.verdict.maxMs ?? t), v.payload.k);
    return this.status();
  }

  /** Opportunistic trusted-time remedy (see the desktop service): never requires being online, never clears a tamper lock. */
  async recoverClock(trustedTime: () => Promise<number | null>): Promise<boolean> {
    if (this.tamperLock || this.fingerprintBad || (await this.status()).state !== 'clock' || this.text === null) return false;
    let server: number | null = null;
    try { server = await trustedTime(); } catch { return false; }
    const now = this.now().getTime();
    if (server === null || !Number.isFinite(server) || Math.abs(server - now) > ONLINE_CLOCK_TOLERANCE_MS) return false;
    await this.persistSeen(now, (await this.status()).activations ?? this.verdict.maxK);
    return true;
  }

  /** One persist step: counter +1, all three slots re-sealed for the current licence. */
  private async persistSeen(ms: number, k: number): Promise<void> {
    if (this.text === null) return;
    this.lastPersisted = ms;
    const counter = this.verdict.maxCounter + 1;
    const maxK = Math.max(k, this.verdict.maxK);
    try { await this.deps.storage.writeMarkers(await markerSlotValuesAsync(this.deps.deviceId, ms, counter, this.text, maxK)); }
    catch { /* a failed marker write must never stop the app */ return; }
    this.verdict = { kind: 'ok', maxMs: ms, maxCounter: counter, maxK };
  }
}
