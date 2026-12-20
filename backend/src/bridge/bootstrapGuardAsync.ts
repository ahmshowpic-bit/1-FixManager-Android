/**
 * The phone is read-only from the moment pairing starts until the first transfer from the computer is
 * downloaded and verified — then the lock lifts by itself, with no button and no question.
 *
 * Clone of licenseGuardAsync in shape: reads always pass; while bootstrap is pending only the moves that
 * pairing, sign-in, the app lock and taking a backup need are allowed. Everything that would change shop
 * data (including answering sync questions, restoring a backup over the half-arrived data, or deleting
 * ledger rows) is refused with BOOTSTRAP_PENDING, in his words.
 *
 * Standalone use is untouched: before pairing starts (state `unpaired`) and after verification
 * (state `verified`) this guard lets everything through, exactly as before protocol 2.
 */
import { AppError } from '../core/errors';
import type { ADb } from '../core/database/adb';
import { forgetDeviceToken } from '../core/sync/deviceAuth';
import type { MiniHandler } from './miniexpress';

const READ = new Set(['GET', 'HEAD', 'OPTIONS']);

/** States in which pairing has started but the snapshot is not verified yet (or this installation is fenced). */
export const BOOTSTRAP_PENDING_STATES = new Set(['pairing', 'bootstrapping', 'verifying', 'verify-failed', 'fenced']);

export async function bootstrapState(db: ADb): Promise<string> {
  try {
    const row = await db.get<{ state: string }>('SELECT state FROM sync_bootstrap WHERE id = 1');
    return row?.state ?? 'unpaired';
  } catch {
    return 'unpaired';   // a database from before migration 053: standalone, nothing to guard yet
  }
}

export async function hasVerifiedData(db: ADb): Promise<boolean> {
  try { const row = await db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'sync_bootstrap_verified_generation'"); return Number(row?.value ?? 0) > 0; } catch { return false; }
}
export const isBootstrapPending = async (db: ADb): Promise<boolean> =>
  BOOTSTRAP_PENDING_STATES.has(await bootstrapState(db)) && !(await hasVerifiedData(db));

/**
 * What may still move while the transfer is pending: the exchange itself and the pairing code, licence
 * activation, signing in/out, the app lock (verify/recover/set/disable), marking the review log seen,
 * and taking or checking a backup (never restoring/importing/deleting one over half-arrived data).
 */
const ALLOWED: Array<{ method: string; path: RegExp }> = [
  { method: 'POST', path: /^\/sync\/(run|watch)$/ },
  { method: 'POST', path: /^\/sync\/pairing(\/.*)?$/ },
  // the owner's confirmed replace of this phone's data with the computer's snapshot: the way out of
  // verify-failed/phone-has-data, so it must move while the transfer is pending
  { method: 'POST', path: /^\/sync\/replace-data$/ },
  { method: 'POST', path: /^\/sync\/review\/seen$/ },
  { method: 'POST', path: /^\/license(\/.*)?$/ },
  { method: 'POST', path: /^\/settings\/auth\/(login|logout)$/ },
  { method: 'POST', path: /^\/settings\/pin\/(verify|recover|disable)$/ },
  { method: 'PUT', path: /^\/settings\/pin$/ },
  { method: 'POST', path: /^\/settings\/backups$/ },
  { method: 'POST', path: /^\/settings\/backups\/[^/]+\/(verify|same)$/ },
];

export const bootstrapAllows = (method: string, path: string): boolean =>
  READ.has(method) || ALLOWED.some((a) => a.method === method && a.path.test(path));

export function bootstrapGuardAsync(db: ADb): MiniHandler {
  return (req, _res, next) => {
    void (async () => {
      if (bootstrapAllows(req.method, req.path)) return next();
      if (!(await isBootstrapPending(db))) return next();
      next(new AppError(
        'BOOTSTRAP_PENDING',
        'الهاتف للقراءة فقط حتى يكتمل النقل الأول من الكمبيوتر ويتم التحقق منه. انتظر اكتمال النقل، ثم سيعمل كل شيء تلقائيًا.',
        403,
      ));
    })().catch(next);
  };
}

/**
 * A restore replaced the database: whatever pairing state, device identity or applied-change markers
 * came inside the backup belong to another installation and must never be inherited. Back to unpaired —
 * syncing again means pairing again with a code from the computer. The journal instance rotation is
 * the existing restore logic's job (syncInstanceReset); this is its protocol-2 half.
 * Safe on a pre-053 database: missing tables are simply not there to reset.
 */
export async function resetBootstrapAfterRestore(db: ADb): Promise<void> {
  const quiet = async (sql: string): Promise<void> => { await db.run(sql).catch(() => undefined); };
  await quiet(`UPDATE sync_bootstrap
                  SET state = 'unpaired', generation = 0, shop_id = NULL, device_uid = NULL,
                      peer_uid = NULL, peer_instance = NULL, cutoff_seq = NULL,
                      manifest_digest = NULL, detail = 'restored',
                      at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
                WHERE id = 1`);
  await quiet('DELETE FROM sync_applied_change');
  await quiet('DELETE FROM sync_bootstrap_chunk');
  await quiet('DELETE FROM sync_bootstrap_stage');
  await quiet('DELETE FROM sync_cursor');
  await quiet(`DELETE FROM settings WHERE key IN (
    'sync_shop_id', 'sync_device_uid', 'sync_device_refresh',
    'sync_pairing_code', 'sync_pairing_expires', 'sync_pairing_attempts',
    'sync_bootstrap_chunks_total', 'sync_recovery_once')`);
  forgetDeviceToken();
}
