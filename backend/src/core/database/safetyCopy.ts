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

/** Names to delete so only the newest `keep` copies remain (pure: the caller deletes the files).
 *
 * Only files that look like a copy are counted — the old version counted every entry in the directory, so a stray
 * file changed how many copies were kept. `protect` is never in the answer: the copy the owner is about to restore
 * (and the one a migration just wrote) cannot be pruned away by the same pass that lists it.
 */
export const safetyCopiesToPrune = (names: string[], keep = SAFETY_COPY_KEEP, protect: string[] = []): string[] => {
  const copies = names.filter((n) => n.startsWith(`${SAFETY_COPY_PREFIX}-`) && n.endsWith('.db')).sort();
  const keepSet = new Set(protect.filter((n) => copies.includes(n)));
  const newest = copies.slice(Math.max(0, copies.length - keep));
  const kept = new Set([...newest, ...keepSet]);
  return copies.filter((n) => !kept.has(n));
};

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
  const v = await inspectSafetyCopy(db, path);
  return { ok: v.ok, tables: v.tables };
}

/**
 * What a copy actually is, asked of SQLite rather than of its name and byte count.
 *
 * `bad` is a verdict about the FILE: it is not a database this key can read (an interrupted VACUUM INTO leaves one),
 * or quick_check reports damage, or it holds no tables at all. `unknown` means the check could not run — the live
 * connection itself is in trouble — and says nothing about the copy, so nothing may be deleted on that answer.
 */
export type SafetyCopyVerdict = { ok: boolean; tables: number; reason: 'ok' | 'bad' | 'unknown'; detail: string };

const short = (e: unknown): string => String((e as Error)?.message ?? e).replace(/\s+/g, ' ').slice(0, 200);

export async function inspectSafetyCopy(db: ADb, path: string): Promise<SafetyCopyVerdict> {
  const alias = 'msbak_safety';
  try {
    await db.exec(`ATTACH DATABASE '${quote(path)}' AS ${alias}`);
  } catch (e) {
    // A live connection that cannot even run ATTACH says nothing about this file.
    try { await db.get<{ one: number }>('SELECT 1 AS one'); } catch { return { ok: false, tables: 0, reason: 'unknown', detail: `attach: ${short(e)}` }; }
    return { ok: false, tables: 0, reason: 'bad', detail: `attach: ${short(e)}` };
  }
  try {
    const rows = await db.all<Record<string, unknown>>(`PRAGMA ${alias}.quick_check(20)`);
    const verdicts = rows.map((r) => String(Object.values(r ?? {})[0] ?? ''));
    const intact = verdicts.length === 1 && String(verdicts[0] ?? '').toLowerCase() === 'ok';
    let tables = 0;
    try { tables = (await userTables(db, alias)).length; } catch (e) { return { ok: false, tables: 0, reason: 'bad', detail: `tables: ${short(e)}` }; }
    if (!intact) return { ok: false, tables, reason: 'bad', detail: `quick_check: ${verdicts.slice(0, 3).join(' | ') || 'no answer'}` };
    if (tables === 0) return { ok: false, tables, reason: 'bad', detail: 'no user tables' };
    return { ok: true, tables, reason: 'ok', detail: 'ok' };
  } catch (e) {
    return { ok: false, tables: 0, reason: 'bad', detail: `quick_check: ${short(e)}` };
  } finally { await db.exec('DETACH DATABASE msbak_safety').catch(() => undefined); }
}

/** The live database, asked the same question the copy is asked. */
export async function inspectLiveDatabase(db: ADb): Promise<SafetyCopyVerdict> {
  try {
    const rows = await db.all<Record<string, unknown>>('PRAGMA quick_check(20)');
    const verdicts = rows.map((r) => String(Object.values(r ?? {})[0] ?? ''));
    const intact = verdicts.length === 1 && String(verdicts[0] ?? '').toLowerCase() === 'ok';
    const tables = (await userTables(db, 'main')).length;
    if (!intact) return { ok: false, tables, reason: 'bad', detail: `quick_check: ${verdicts.slice(0, 3).join(' | ') || 'no answer'}` };
    if (tables === 0) return { ok: false, tables, reason: 'bad', detail: 'no user tables' };
    return { ok: true, tables, reason: 'ok', detail: 'ok' };
  } catch (e) {
    return { ok: false, tables: 0, reason: 'bad', detail: `quick_check: ${short(e)}` };
  }
}

/**
 * Recovery is a FILE swap, not a row copy: the copy is the whole database at the pre-migration schema, so it is put
 * back the same way the desktop restore swaps a database file (core/database/restore.ts): close the app, move
 * shop.db aside, move the copy into its place, start the app. The copy carries this device's own key, so it opens
 * exactly as the live file did and no password is involved. (Copying rows instead would fail whenever the schema
 * has moved on, which is precisely the case a safety copy exists for.)
 */
