import crypto from 'node:crypto';
import type { SettingsRepository } from '../../core/database/coreRepositories';
import { AppError } from '../../core/errors';

/** Keys start with "pin_": SettingsRepository.allPublic() never returns them and the shop-info API refuses to write them. */
const PIN_KEY = 'pin_hash';
const RECOVERY_KEY = 'pin_recovery_hash';
const MAX_FAILS = 5;
const LOCKOUT_MS = 30_000;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';        // no 0/O/1/I: easy to copy by hand

const scrypt = (secret: string, salt: Buffer): Buffer => crypto.scryptSync(secret, salt, 32);
export function seal(secret: string): string {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${scrypt(secret, salt).toString('hex')}`;
}
export function matches(secret: string, stored: string | undefined): boolean {
  if (!stored) return false;
  const [s, h] = stored.split(':');
  if (!s || !h) return false;
  const expected = Buffer.from(h, 'hex');
  const actual = scrypt(secret, Buffer.from(s, 'hex'));
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}
export const normalizeRecoveryKey = (k: string): string => k.toUpperCase().replace(/[^A-Z0-9]/g, '');
function newRecoveryKey(): string {
  const bytes = crypto.randomBytes(16);
  const chars = Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]!).join('');
  return chars.match(/.{4}/g)!.join('-');
}

/**
 * Optional 4-digit app lock. Only salted scrypt hashes are stored (PIN and recovery key). Wrong attempts are throttled
 * in memory (5 misses -> 30 s pause) so the keypad cannot be brute-forced by a script in the UI.
 */
export class PinService {
  private fails = 0;
  private blockedUntil = 0;
  constructor(private readonly settings: SettingsRepository) {}

  async isEnabled(): Promise<boolean> { return !!(await this.settings.get(PIN_KEY)); }

  private async guard(): Promise<void>{
    const wait = this.blockedUntil - Date.now();
    if (wait > 0) throw new AppError('UNAUTHORIZED', `محاولات كثيرة خاطئة. انتظر ${Math.ceil(wait / 1000)} ثانية ثم حاول مرة أخرى`, 429);
  }
  private async miss(message: string): Promise<never>{
    this.fails += 1;
    if (this.fails >= MAX_FAILS) { this.fails = 0; this.blockedUntil = Date.now() + LOCKOUT_MS; }
    throw new AppError('UNAUTHORIZED', message, 401);
  }
  private async pass(): Promise<void>{ this.fails = 0; this.blockedUntil = 0; }

  private async requirePin(pin: string | undefined): Promise<void>{
    await this.guard();
    if (!pin || !matches(pin, await this.settings.get(PIN_KEY))) await this.miss('الرمز غير صحيح');
    await this.pass();
  }

  async verify(pin: string): Promise<{ ok: true }>{ await this.requirePin(pin); return { ok: true }; }

  /** First activation needs no current PIN; changing it does. Returns a NEW recovery key (shown once, only its hash is kept). */
  async set(pin: string, currentPin?: string): Promise<{ recoveryKey: string }>{
    if (await this.isEnabled()) await this.requirePin(currentPin);
    const recoveryKey = newRecoveryKey();
    await this.settings.set(PIN_KEY, seal(pin));
    await this.settings.set(RECOVERY_KEY, seal(normalizeRecoveryKey(recoveryKey)));
    return { recoveryKey };
  }

  async disable(pin: string): Promise<{ disabled: true }>{
    await this.requirePin(pin);
    await this.clear();
    return { disabled: true };
  }

  /** Forgot the PIN: the saved recovery key removes the lock (the owner then sets a new PIN if wanted). */
  async recover(key: string): Promise<{ disabled: true }>{
    await this.guard();
    if (!matches(normalizeRecoveryKey(key), await this.settings.get(RECOVERY_KEY))) await this.miss('مفتاح الاسترجاع غير صحيح');
    await this.pass();
    await this.clear();
    return { disabled: true };
  }

  private async clear(): Promise<void>{ await this.settings.set(PIN_KEY, ''); await this.settings.set(RECOVERY_KEY, ''); }
}
