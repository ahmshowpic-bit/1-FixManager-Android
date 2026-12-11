/**
 * Async twin of licenseService.ts for the Android WebView (WebCrypto verify is async there).
 * Same decision logic, same storage shape, same Arabic messages; every method returns a Promise.
 * Loaded only by the Android bridge runtime; the desktop keeps the synchronous service.
 */
import type { LicenseStatus } from '../../../../shared/types/license';
import { daysBetween, evaluateLicenseAsync, localDate, normDevice, verifyLicenseTextAsync, LicenseError, type PublicJwk } from './licenseWeb';

/** Where the license text and the "last time the app ran" marker live (settings table on Android). */
export interface AsyncLicenseStorage {
  readLicense(): Promise<string | null>;
  writeLicense(text: string): Promise<void>;
  readLastSeen(): Promise<number | null>;
  writeLastSeen(ms: number): Promise<void>;
}

const PERSIST_EVERY_MS = 10 * 60 * 1000;
export const ONLINE_CLOCK_TOLERANCE_MS = 3 * 3600 * 1000;

export class AsyncLicenseService {
  private text: string | null = null;
  private lastSeen: number | null = null;
  private lastPersisted = 0;
  private readonly now: () => Date;

  private constructor(private readonly deps: { deviceId: string; storage: AsyncLicenseStorage; pub: PublicJwk; now?: () => Date }) {
    this.now = deps.now ?? (() => new Date());
  }

  static async open(deps: { deviceId: string; storage: AsyncLicenseStorage; pub: PublicJwk; now?: () => Date }): Promise<AsyncLicenseService> {
    const s = new AsyncLicenseService(deps);
    s.text = await deps.storage.readLicense();
    s.lastSeen = await deps.storage.readLastSeen();
    return s;
  }

  get deviceId(): string { return this.deps.deviceId; }

  /** No activation code on this device: locked from the first run, with no free days. */
  async status(): Promise<LicenseStatus> {
    return evaluateLicenseAsync({ licenseText: this.text, deviceId: this.deps.deviceId, now: this.now(), lastSeenMs: this.lastSeen, pub: this.deps.pub });
  }

  async refresh(): Promise<LicenseStatus> {
    const s = await this.status();
    if (s.state !== 'clock') {
      const t = this.now().getTime();
      if (this.lastSeen === null || t > this.lastSeen) {
        this.lastSeen = t;
        if (t - this.lastPersisted >= PERSIST_EVERY_MS) await this.persistSeen(t);
      }
    }
    return s;
  }

  async activate(input: string): Promise<LicenseStatus> {
    const v = await verifyLicenseTextAsync(input, this.deps.pub);
    if (!v.ok) throw new LicenseError(v.reason === 'format' ? 'الكود غير مكتمل أو مكتوب بشكل خاطئ. انسخه كاملًا كما وصلك.' : 'كود التفعيل غير صحيح أو تم تعديله.');
    if (normDevice(v.payload.d) !== normDevice(this.deps.deviceId)) throw new LicenseError('هذا الكود مخصص لجهاز آخر. تأكد أنك أرسلت كود هذا الجهاز.');
    if (daysBetween(localDate(this.now()), v.payload.e) <= 0) throw new LicenseError(`هذا الكود منتهي بتاريخ ${v.payload.e}. اطلب كودًا جديدًا.`);
    await this.deps.storage.writeLicense(v.text);
    this.text = v.text;
    const t = this.now().getTime();
    await this.persistSeen(t);
    this.lastSeen = t;
    return this.status();
  }

  async recoverClock(trustedTime: () => Promise<number | null>): Promise<boolean> {
    if ((await this.status()).state !== 'clock') return false;
    let server: number | null = null;
    try { server = await trustedTime(); } catch { return false; }
    const now = this.now().getTime();
    if (server === null || !Number.isFinite(server) || Math.abs(server - now) > ONLINE_CLOCK_TOLERANCE_MS) return false;
    this.lastSeen = now;
    await this.persistSeen(now);
    return true;
  }

  private async persistSeen(ms: number): Promise<void> {
    this.lastPersisted = ms;
    try { await this.deps.storage.writeLastSeen(ms); } catch { /* a failed marker write must never stop the app */ }
  }
}
