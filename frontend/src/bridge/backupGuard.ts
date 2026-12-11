import { AppError } from '../../../backend/src/core/errors';

/**
 * Wrong backup passwords are throttled like the app lock: 5 misses -> 30 s pause (in memory, shared by "check" and "restore").
 * It stops guessing from inside the app; a copied file is protected only by its number, which is documented.
 */
export const BACKUP_MAX_FAILS = 5;
export const BACKUP_LOCKOUT_MS = 30_000;
export const WRONG_BACKUP_PASSWORD = 'كلمة مرور النسخة الاحتياطية غير صحيحة';

export class BackupAttemptGuard {
  private fails = 0;
  private blockedUntil = 0;
  constructor(private readonly now: () => number = Date.now) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    const wait = this.blockedUntil - this.now();
    if (wait > 0) throw new AppError('VALIDATION_ERROR', `محاولات كثيرة خاطئة. انتظر ${Math.ceil(wait / 1000)} ثانية ثم حاول مرة أخرى.`, 429);
    try {
      const r = await fn();
      this.fails = 0;
      return r;
    } catch (e) {
      if (e instanceof AppError && e.message === WRONG_BACKUP_PASSWORD) {
        this.fails += 1;
        if (this.fails >= BACKUP_MAX_FAILS) { this.fails = 0; this.blockedUntil = this.now() + BACKUP_LOCKOUT_MS; }
      }
      throw e;
    }
  }
}

/** One guard for the whole app run, whichever object asks. */
export const sharedAttempts = new BackupAttemptGuard();
