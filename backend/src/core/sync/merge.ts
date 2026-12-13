/**
 * Applying another device's rows into this database.
 *
 * The rule that shapes everything here: the two devices never share row ids. A row that arrives from the other device
 * gets a NEW id in this database, and every reference to it (declared foreign keys, and the polymorphic ref_id pairs in
 * the three ledger tables) is rewritten to the new id. `id_map` remembers the translation, so the same remote row is
 * recognised next time instead of being inserted twice.
 *
 * Nothing is applied while this device changed the same row since the last sync: those rows come back as conflicts for
 * the owner to choose between. Everything else goes in, in one transaction, with the change journal paused so the
 * incoming rows never bounce back as local changes.
 */
import type { ADb } from '../database/adb';
import { withJournalPaused } from '../database/changeLog';

/** Parents before children: a row's references are translated through the map, so the target must be there first. */
export const MERGE_ORDER = [
  'categories', 'device_models', 'items', 'customers', 'suppliers', 'technicians',
  'repairs', 'repair_items', 'repair_payments', 'repair_status_history',
  'supplier_purchases', 'supplier_payments', 'supplier_payment_allocations',
  'stock_movements', 'capital_transactions', 'profit_transactions',
] as const;
export type MergeTable = (typeof MERGE_ORDER)[number];

/**
 * Reference rows that exist on BOTH devices by construction (the migrations seed the same categories and device models
 * in the same order). They are matched by name instead of being inserted a second time; a row that differs is reported
 * as a conflict, never silently replaced.
 */
const NATURAL_KEY: Partial<Record<MergeTable, string>> = { categories: 'name', device_models: 'name', technicians: 'name' };

/**
 * Columns a trigger keeps up to date. They are never taken from the other device: its own movements arrive as rows and
 * the local triggers recompute the value, so copying it too would count the same stock twice.
 */
const DERIVED: Partial<Record<MergeTable, readonly string[]>> = { items: ['quantity'] };

/** The polymorphic reference columns: ref_type says which table ref_id points at. */
const POLYMORPHIC: Record<string, { typeColumn: string; tables: Record<string, string> }> = {
  stock_movements: { typeColumn: 'ref_type', tables: { repair: 'repairs', supplier_purchase: 'supplier_purchases' } },
  capital_transactions: { typeColumn: 'ref_type', tables: { repair: 'repairs', supplier_payment: 'supplier_payments', stock_movement: 'stock_movements', profit_transaction: 'profit_transactions' } },
  profit_transactions: { typeColumn: 'ref_type', tables: { repair: 'repairs', capital_transaction: 'capital_transactions' } },
};

export type Row = Record<string, unknown>;
export interface MergeBundle { from: string; rows: Partial<Record<MergeTable, Row[]>> }
export interface MergeConflict { tbl: MergeTable; remoteId: number; localId: number; reason: 'changed-here' | 'missing-reference'; column?: string }
export interface MergeResult { inserted: Record<string, number>; updated: Record<string, number>; unchanged: number; conflicts: MergeConflict[]; skipped: Array<{ tbl: string; remoteId: number; why: string }> }

const quote = (s: string): string => `"${s.replace(/"/g, '""')}"`;

/** Columns that record when/where, not what: two devices seeded from the same migration differ only in these. */
const NOT_CONTENT = new Set(['created_at', 'updated_at', 'updated_by']);

/** Do two rows say the same thing (ignoring when they were written)? */
export const sameContent = (x: Row, y: Row): boolean => {
  const keys = [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => !NOT_CONTENT.has(k)).sort();
  return keys.every((k) => String(x[k] ?? '') === String(y[k] ?? ''));
};

/** A row's content, order-independent, for "has this device changed it since the last apply?". */
export const snapshotOf = (row: Row): string =>
  JSON.stringify(Object.keys(row).sort().filter((k) => k !== 'snapshot').map((k) => [k, row[k] ?? null]));

async function foreignKeys(db: ADb, tbl: string): Promise<Array<{ column: string; target: string }>> {
  const rows = await db.all<{ table: string; from: string }>(`PRAGMA foreign_key_list(${quote(tbl)})`);
  return rows.map((r) => ({ column: r.from, target: r.table }));
}

async function columnsOf(db: ADb, tbl: string): Promise<Set<string>> {
  const rows = await db.all<{ name: string }>(`PRAGMA table_info(${quote(tbl)})`);
  return new Set(rows.map((r) => r.name));
}

/**
 * Files a row that both devices changed, so the owner decides. One question per row: re-applying refreshes it, and a NEW
 * disagreement after he already decided reopens it (his old answer was about the old values).
 */
async function holdConflict(db: ADb, a: { tbl: MergeTable; remoteId: number; localId: number; reason: MergeConflict['reason']; column?: string; localRow: Row | null; remoteRow: Row }): Promise<void> {
  await db.run(
    `INSERT INTO sync_conflict (tbl, remote_id, local_id, reason, column_name, local_row, remote_row)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(tbl, remote_id) DO UPDATE SET local_id = excluded.local_id, reason = excluded.reason, column_name = excluded.column_name,
       local_row = excluded.local_row, remote_row = excluded.remote_row, at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
       resolved_at = NULL, resolution = NULL`,
    a.tbl, a.remoteId, a.localId, a.reason, a.column ?? null,
    a.localRow ? JSON.stringify(a.localRow) : null, JSON.stringify(a.remoteRow));
}

export async function applyMergeBundle(db: ADb, bundle: MergeBundle): Promise<MergeResult> {
  const result: MergeResult = { inserted: {}, updated: {}, unchanged: 0, conflicts: [], skipped: [] };
  const touched = new Map<string, Set<number>>();   // rows this run wrote, re-snapshotted at the end
  const map = new Map<string, Map<number, number>>();      // table -> remote id -> local id

  const lookup = async (tbl: string, remoteId: number): Promise<number | undefined> => {
    const cached = map.get(tbl)?.get(remoteId);
    if (cached !== undefined) return cached;
    const row = await db.get<{ local_id: number }>('SELECT local_id FROM id_map WHERE tbl = ? AND remote_id = ?', tbl, remoteId);
    if (row) { if (!map.has(tbl)) map.set(tbl, new Map()); map.get(tbl)!.set(remoteId, row.local_id); }
    return row?.local_id;
  };
  const remember = async (tbl: string, remoteId: number, localId: number): Promise<void> => {
    if (!map.has(tbl)) map.set(tbl, new Map());
    map.get(tbl)!.set(remoteId, localId);
    await db.run('INSERT INTO id_map (tbl, remote_id, local_id) VALUES (?, ?, ?) ON CONFLICT(tbl, remote_id) DO UPDATE SET local_id = excluded.local_id', tbl, remoteId, localId);
  };

  await withJournalPaused(db, async () => {
    for (const tbl of MERGE_ORDER) {
      const rows = bundle.rows[tbl];
      if (!rows?.length) continue;
      const cols = await columnsOf(db, tbl);
      const fks = await foreignKeys(db, tbl);
      const poly = POLYMORPHIC[tbl];
      for (const remote of rows) {
        const remoteId = Number(remote.id);
        if (!Number.isInteger(remoteId)) { result.skipped.push({ tbl, remoteId, why: 'no id' }); continue; }

        // translate every reference to a local id; a reference we have not seen yet blocks the row
        const values: Row = {};
        let missing: string | undefined;
        for (const [key, value] of Object.entries(remote)) {
          if (key === 'id' || !cols.has(key) || DERIVED[tbl]?.includes(key)) continue;
          const fk = fks.find((f) => f.column === key);
          if (fk && value !== null) {
            const mapped = await lookup(fk.target, Number(value));
            if (mapped === undefined) { missing = key; break; }
            values[key] = mapped;
          } else if (poly && key === 'ref_id' && value !== null) {
            const type = String(remote[poly.typeColumn] ?? '');
            const target = poly.tables[type];
            const mapped = target ? await lookup(target, Number(value)) : undefined;
            if (mapped === undefined) { missing = key; break; }
            values[key] = mapped;
          } else values[key] = value;
        }
        if (missing) {
          await holdConflict(db, { tbl, remoteId, localId: 0, reason: 'missing-reference', column: missing, localRow: null, remoteRow: values });
          result.conflicts.push({ tbl, remoteId, localId: 0, reason: 'missing-reference', column: missing });
          continue;
        }

        let known = await lookup(tbl, remoteId);
        if (known === undefined) {
          const natural = NATURAL_KEY[tbl];
          const value = natural ? values[natural] : undefined;
          if (natural && value !== undefined && value !== null) {
            const same = await db.get<{ id: number }>(`SELECT id FROM ${quote(tbl)} WHERE ${quote(natural)} = ?`, value as never);
            if (same) {
              await remember(tbl, remoteId, same.id);
              const local = await db.get<Row>(`SELECT * FROM ${quote(tbl)} WHERE id = ?`, same.id);
              const identical = !!local && sameContent(local, { ...values, id: same.id });
              if (identical) {
                await db.run('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot', tbl, same.id, snapshotOf(local));
                result.unchanged++;
              } else {
                await holdConflict(db, { tbl, remoteId, localId: same.id, reason: 'changed-here', column: natural, localRow: local ?? null, remoteRow: values });
                result.conflicts.push({ tbl, remoteId, localId: same.id, reason: 'changed-here', column: natural });
              }
              continue;
            }
          }
        }
        if (known === undefined) {
          const keys = Object.keys(values);
          const info = await db.run(`INSERT INTO ${quote(tbl)} (${keys.map(quote).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, ...keys.map((k) => values[k] as never));
          const localId = Number(info.lastId);
          await remember(tbl, remoteId, localId);
          // snapshot the row as it really is here, including columns a trigger filled in
          const inserted = await db.get<Row>(`SELECT * FROM ${quote(tbl)} WHERE id = ?`, localId);
          await db.run('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot, synced_at = strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\')', tbl, localId, snapshotOf(inserted ?? values));
          result.inserted[tbl] = (result.inserted[tbl] ?? 0) + 1;
          if (!touched.has(tbl)) touched.set(tbl, new Set());
          touched.get(tbl)!.add(localId);
          continue;
        }

        // the row exists here: has this device changed it since the last apply?
        const current = await db.get<Row>(`SELECT * FROM ${quote(tbl)} WHERE id = ?`, known);
        if (!current) { result.skipped.push({ tbl, remoteId, why: 'mapped row is gone' }); continue; }
        const stored = await db.get<{ snapshot: string }>('SELECT snapshot FROM sync_row WHERE tbl = ? AND local_id = ?', tbl, known);
        if (stored && stored.snapshot !== snapshotOf(current)) {
          await holdConflict(db, { tbl, remoteId, localId: known, reason: 'changed-here', localRow: current, remoteRow: values });
          result.conflicts.push({ tbl, remoteId, localId: known, reason: 'changed-here' });
          continue;
        }
        const changedHere = stored === undefined;   // never synced before: treat as a conflict only if it differs
        const keys = Object.keys(values).filter((k) => String(current[k] ?? '') !== String(values[k] ?? ''));
        if (!changedHere && keys.length === 0) { result.unchanged++; continue; }
        if (changedHere) {
          await holdConflict(db, { tbl, remoteId, localId: known, reason: 'changed-here', localRow: current, remoteRow: values });
          result.conflicts.push({ tbl, remoteId, localId: known, reason: 'changed-here' });
          continue;
        }
        await db.run(`UPDATE ${quote(tbl)} SET ${keys.map((k) => `${quote(k)} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => values[k] as never), known);
        const after = await db.get<Row>(`SELECT * FROM ${quote(tbl)} WHERE id = ?`, known);
        await db.run('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot, synced_at = strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\')', tbl, known, snapshotOf(after ?? {}));
        result.updated[tbl] = (result.updated[tbl] ?? 0) + 1;
        if (!touched.has(tbl)) touched.set(tbl, new Set());
        touched.get(tbl)!.add(known);
      }
    }
    // Columns a trigger maintains (items.quantity) change again when the movement rows land, so the snapshot is taken
    // once the whole bundle is in: that is the state this device and the other one now agree on.
    for (const [tbl, ids] of touched) {
      for (const id of ids) {
        const row = await db.get<Row>(`SELECT * FROM ${quote(tbl)} WHERE id = ?`, id);
        if (!row) continue;
        await db.run('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot, synced_at = strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\')', tbl, id, snapshotOf(row));
      }
    }
  });
  return result;
}
