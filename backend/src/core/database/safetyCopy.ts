/**
 * Pre-migration safety copy. Before a schema migration touches an install that already holds data, one encrypted
 * copy of the database is written next to the app's data. It needs no password: VACUUM INTO writes it with the
 * connection's own key, so the copy opens only with the key that device already has, and an attached copy with no
 * KEY clause inherits that key. A migration that goes wrong can therefore be undone on the device itself.
 *
 *   PC      <data>/premigration/pre-migration-v<from>-to-v<to>-<stamp>.db
 *   Android <app files>/premigration/pre-migration-v<from>-to-v<to>-<stamp>.db
 *
 * The newest SAFETY_COPY_KEEP copies are kept; older ones are removed by the caller (it owns the filesystem).
 */
import type { ADb } from './adb';
import { userTables } from '../../modules/settings/backupCopy';

export const SAFETY_COPY_PREFIX = 'pre-migration';
export const SAFETY_COPY_KEEP = 3;
export const SAFETY_COPY_DIR = 'premigration';

export const safetyCopyName = (a: { from: number; to: number; now?: Date }): string =>
  `${SAFETY_COPY_PREFIX}-v${a.from}-to-v${a.to}-${(a.now ?? new Date()).toISOString().slice(0, 19).replace(/:/g, '-')}.db`;

/** Names to delete so only the newest `keep` copies remain (pure: the caller deletes the files). */
export const safetyCopiesToPrune = (names: string[], keep = SAFETY_COPY_KEEP): string[] =>
  names.filter((n) => n.startsWith(`${SAFETY_COPY_PREFIX}-`) && n.endsWith('.db')).sort().slice(0, Math.max(0, names.length - keep));

const quote = (p: string): string => p.replace(/'/g, "''");

/** Writes the copy. SQL only, so the same call works on the PC and inside the Android WebView. */
export async function takeSafetyCopy(db: ADb, a: { dir: string; from: number; to: number; now?: Date }): Promise<{ name: string; path: string }> {
  const name = safetyCopyName(a);
  const path = `${a.dir.replace(/[\\/]+$/, '')}/${name}`;
  await db.exec(`VACUUM INTO '${quote(path)}'`);
  return { name, path };
}

/** Same copy for the desktop's synchronous migrator hook (better-sqlite3 `exec` is synchronous). */
export function takeSafetyCopySync(db: { exec(sql: string): void }, a: { dir: string; from: number; to: number; now?: Date }): { name: string; path: string } {
  const name = safetyCopyName(a);
  const path = `${a.dir.replace(/[\\/]+$/, '')}/${name}`;
  db.exec(`VACUUM INTO '${quote(path)}'`);
  return { name, path };
}

/** Opens the copy with this device's key (ATTACH without a KEY clause) and proves it is intact. */
export async function verifySafetyCopy(db: ADb, path: string): Promise<{ ok: boolean; tables: number }> {
  await db.exec(`ATTACH DATABASE '${quote(path)}' AS msbak_safety`);
  try {
    const rows = await db.all<Record<string, unknown>>('PRAGMA msbak_safety.quick_check');
    const ok = rows.length === 1 && Object.values(rows[0] ?? {})[0] === 'ok';
    return { ok, tables: (await userTables(db, 'msbak_safety')).length };
  } finally { await db.exec('DETACH DATABASE msbak_safety').catch(() => undefined); }
}

/**
 * Recovery is a FILE swap, not a row copy: the copy is the whole database at the pre-migration schema, so it is put
 * back the same way the desktop restore swaps a database file (core/database/restore.ts): close the app, move
 * shop.db aside, move the copy into its place, start the app. The copy carries this device's own key, so it opens
 * exactly as the live file did and no password is involved. (Copying rows instead would fail whenever the schema
 * has moved on, which is precisely the case a safety copy exists for.)
 */
