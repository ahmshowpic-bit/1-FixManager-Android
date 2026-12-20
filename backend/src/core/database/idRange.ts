/**
 * Per-device row-id ranges, so two devices can be merged without an integer id ever being allocated twice.
 *
 * Every table uses INTEGER PRIMARY KEY AUTOINCREMENT. Each install pins its AUTOINCREMENT counters to a block of
 * its own, derived from the device id it already has (the same id the licence uses), so the ids it allocates can
 * never fall in another device's block. Rows pulled from another device keep their own ids untouched.
 *
 * The one trap this module exists for: SQLite allocates max(sqlite_sequence, max(rowid)) + 1, so importing another
 * device's rows would silently move the local counter into that device's block. `ensureIdRange` re-pins it, and is
 * therefore run at every start AND after every import.
 *
 * Blocks: 80,000 blocks of 1e11 ids. The largest possible id (8e15) is below Number.MAX_SAFE_INTEGER (9.007e15),
 * so ids stay exact as JavaScript numbers.
 */
import type { ADb } from './adb';

export const ID_BLOCK = 1e11;
export const ID_BLOCKS = 80_000;

const hex = (b: ArrayBuffer): string => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');

/** The block this device owns. Stable for a device, different between devices. */
export async function idBaseFromDevice(deviceId: string): Promise<number> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(`fm-id-range:${deviceId.trim()}`));
  const block = 1 + (parseInt(hex(digest).slice(0, 8), 16) % ID_BLOCKS);
  return block * ID_BLOCK;
}

/** True when this id belongs to the device that owns `base`. */
export const inIdRange = (id: number, base: number): boolean => id >= base && id < base + ID_BLOCK;

export interface IdRangeReport { tables: string[]; pinned: number }

/**
 * AUTOINCREMENT tables that are merged between devices, discovered from the schema so a new table needs no change here.
 * A table without an `id` column is skipped: change_log has its own `seq` counter and is device-local (never merged),
 * so it must keep counting from 1 on every device.
 */
async function autoincrementTables(db: ADb): Promise<string[]> {
  const rows = await db.all<{ name: string }>(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE '%AUTOINCREMENT%' AND name NOT LIKE 'sqlite_%' ORDER BY name`);
  const out: string[] = [];
  for (const r of rows) {
    const cols = await db.all<{ name: string }>(`PRAGMA table_info("${r.name.replace(/"/g, '""')}")`);
    if (cols.some((c) => c.name === 'id')) out.push(r.name);
  }
  return out;
}

/**
 * Pins every AUTOINCREMENT counter so the next id this device allocates is inside its own block:
 *   seq = max(base, highest id already inside the block)
 * Ids from other blocks are ignored, and nothing already allocated inside the block is ever handed out again.
 * Safe to run at every start and after every import: it never lowers the counter below an id in use.
 */
export async function ensureIdRange(db: ADb, base: number): Promise<IdRangeReport> {
  if (!Number.isInteger(base) || base < ID_BLOCK || base >= ID_BLOCK * ID_BLOCKS + ID_BLOCK || base % ID_BLOCK !== 0) {
    throw new Error(`bad id base: ${base}`);
  }
  const tables = await autoincrementTables(db);
  let pinned = 0;
  for (const table of tables) {
    const q = `"${table.replace(/"/g, '""')}"`;
    const row = await db.get<{ hi: number | null }>(`SELECT MAX(id) AS hi FROM ${q} WHERE id >= ? AND id < ?`, base, base + ID_BLOCK);
    const seq = Math.max(base, row?.hi ?? 0);
    const updated = await db.run('UPDATE sqlite_sequence SET seq = ? WHERE name = ?', seq, table);
    if (updated.changes === 0) await db.run('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)', table, seq);
    pinned++;
  }
  return { tables, pinned };
}

/** The invariant a proof asserts: every id this device allocated landed inside its own block. */
export const rangeViolations = (base: number, ids: Array<{ table: string; id: number }>): Array<{ table: string; id: number }> =>
  ids.filter((r) => !inIdRange(r.id, base));
