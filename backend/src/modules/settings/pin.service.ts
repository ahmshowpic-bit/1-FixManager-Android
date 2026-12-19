import crypto from 'node:crypto';
import type { SettingsRepository } from '../../core/database/coreRepositories';
import { AppError } from '../../core/errors';

/** Keys start with "pin_": SettingsRepository.allPublic() never returns them and the shop-info API refuses to write them. */
const PIN_KEY = 'pin_hash';
const RECOVERY_KEY = 'pin_recovery_hash';
const MAX_FAILS = 5;
/** Escalating lockout: 5 misses -> 30 s, next lockout 2 min, then 10 min (the cap). Persisted in
 *  settings (pin_lockout_state) so restarting the app does not reset the wait or the level. */
export const LOCKOUT_STEPS_MS = [30_000, 120_000, 600_000] as const;
const LOCKOUT_KEY = 'pin_lockout_state';

export interface LockoutState { fails: number; blockedUntil: number; level: number }
type LockoutBook = Record<string, LockoutState>;
const cleanLockout = (v: unknown): LockoutState => {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<LockoutState>;
  const n = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? Math.floor(x) : 0);
  return { fails: n(o.fails), blockedUntil: n(o.blockedUntil), level: Math.min(n(o.level), LOCKOUT_STEPS_MS.length - 1) };
};
async function readBook(settings: SettingsRepository): Promise<LockoutBook> {
  try {
    const raw = await settings.get(LOCKOUT_KEY);
    const o = raw ? JSON.parse(raw) as Record<string, unknown> : {};
    return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, cleanLockout(v)]));
  } catch { return {}; }
}
async function writeBook(settings: SettingsRepository, book: LockoutBook): Promise<void> {
  await settings.set(LOCKOUT_KEY, JSON.stringify(book));
}
/** Milliseconds left on who's lockout (0 = may try now). */
export async function lockoutWaitMs(settings: SettingsRepository, who: string): Promise<number> {
  const st = (await readBook(settings))[who];
  return st ? Math.max(0, st.blockedUntil - Date.now()) : 0;
}
/** Records one wrong attempt; reaching MAX_FAILS starts the next escalating wait. */
export async function lockoutMiss(settings: SettingsRepository, who: string): Promise<void> {
  const book = await readBook(settings);
  const st = book[who] ?? { fails: 0, blockedUntil: 0, level: 0 };
  st.fails += 1;
  if (st.fails >= MAX_FAILS) {
    st.fails = 0;
    st.blockedUntil = Date.now() + LOCKOUT_STEPS_MS[Math.min(st.level, LOCKOUT_STEPS_MS.length - 1)]!;
    st.level = Math.min(st.level + 1, LOCKOUT_STEPS_MS.length - 1);
  }
  book[who] = st;
  await writeBook(settings, book);
}
/** A correct PIN (or a PIN change/removal) clears fails, wait and escalation level. */
export async function lockoutPass(settings: SettingsRepository, who: string): Promise<void> {
  const book = await readBook(settings);
  if (!(who in book)) return;
  delete book[who];
  await writeBook(settings, book);
}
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
 * with a persisted escalating lockout (5 misses -> 30 s, then 2 min, then 10 min) that survives restarting the app,
 * so the keypad cannot be brute-forced by a script in the UI or by relaunching.
 */
export class PinService {
  constructor(private readonly settings: SettingsRepository) {}

  async isEnabled(): Promise<boolean> { return !!(await this.settings.get(PIN_KEY)); }

  private async guard(): Promise<void>{
    const wait = await lockoutWaitMs(this.settings, 'manager');
    if (wait > 0) throw new AppError('UNAUTHORIZED', `محاولات كثيرة خاطئة. انتظر ${Math.ceil(wait / 1000)} ثانية ثم حاول مرة أخرى`, 429);
  }
  private async miss(message: string): Promise<never>{
    await lockoutMiss(this.settings, 'manager');
    throw new AppError('UNAUTHORIZED', message, 401);
  }
  private async pass(): Promise<void>{ await lockoutPass(this.settings, 'manager'); }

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
    await lockoutPass(this.settings, 'manager');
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

  private async clear(): Promise<void>{ await this.settings.set(PIN_KEY, ''); await this.settings.set(RECOVERY_KEY, ''); await lockoutPass(this.settings, 'manager'); }
}
