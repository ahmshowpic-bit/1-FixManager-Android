/**
 * Moving one device's changes to the other.
 *
 * The journal (change_log) says what this device wrote since the last exchange; this module turns that into a packet of
 * the rows involved (plus the rows they point at, so the other side can translate every reference), hands it to a
 * packet store, and applies whatever the other device left there. Applying is applyMergeBundle, so the two gates hold
 * here too: a packet applied twice inserts nothing, and a row both devices changed becomes a question for the owner.
 *
 * A packet is only marked delivered when the other device says it applied it (its ack), never when it is merely
 * uploaded: an upload the other side never reads must not lose the change.
 */
import type { ADb } from '../database/adb';
import { markSent, pendingChanges } from '../database/changeLog';
import { applyMergeBundle, MERGE_ORDER, POLYMORPHIC, noteDeletedElsewhere, snapshotOf, type MergeResult, type MergeTable, type Row } from './merge';

export interface SyncPacket {
  v: 1;
  device: string;
  /** which database this journal belongs to: an ack that names a different one is from before a reinstall */
  instance: string;
  at: string;
  /** the last journal entry this packet covers: the other device acks it back, and only then is it marked sent */
  throughSeq: number;
  rows: Partial<Record<MergeTable, Row[]>>;
  /** rows this device deleted for real: named, never silently deleted on the other side */
  deletes: Array<{ tbl: string; rowId: number }>;
}

export interface PacketStore {
  put(name: string, body: string): Promise<void>;
  get(name: string): Promise<string | null>;
}

export interface SyncSummary {
  sent: number;
  deletes: number;
  applied: MergeResult | null;
  acknowledged: number;
  packet: SyncPacket | null;
}

const quote = (s: string): string => `"${s.replace(/"/g, '""')}"`;
const SYNCED = new Set<string>(MERGE_ORDER);

/** Tables this device keeps to itself (settings, activity log, photos) are never shipped. */
export const isSynced = (tbl: string): boolean => SYNCED.has(tbl);

const packetName = (device: string): string => `sync/packet-${device}.json`;
const ackName = (device: string): string => `sync/ack-${device}.json`;

/**
 * What to send: every pending journal entry, the row it names, and the rows that row points at. Parents are followed
 * one hop at a time so a repair arrives with its customer and an item with its category, which is what lets the other
 * device rewrite the references instead of holding the row aside.
 */
export async function buildPacket(db: ADb, device: string, limit = 500): Promise<SyncPacket | null> {
  const entries = await pendingChanges(db, limit);
  if (!entries.length) return null;
  const instance = (await db.get<{ instance: string | null }>('SELECT instance FROM sync_state WHERE id = 1'))?.instance
    ?? 'unknown';
  const throughSeq = entries.reduce((max, e) => Math.max(max, e.seq), 0);
  const rows = new Map<string, Map<number, Row>>();
  const deletes: SyncPacket['deletes'] = [];
  const seen = new Set<string>();
  const queue: Array<{ tbl: string; rowId: number }> = entries.map((e) => ({ tbl: e.tbl, rowId: e.rowId }));

  while (queue.length) {
    const next = queue.shift()!;
    if (!SYNCED.has(next.tbl)) continue;
    const key = `${next.tbl}:${next.rowId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const row = await db.get<Row>(`SELECT * FROM ${quote(next.tbl)} WHERE id = ?`, next.rowId);
    if (!row) { deletes.push({ tbl: next.tbl, rowId: next.rowId }); continue; }
    const uid = await db.get<{ uid: string }>('SELECT uid FROM sync_uid WHERE tbl = ? AND local_id = ?', next.tbl, next.rowId);
    if (!rows.has(next.tbl)) rows.set(next.tbl, new Map());
    rows.get(next.tbl)!.set(next.rowId, { ...row, __uid: uid?.uid ?? null });
    // A row that has never been agreed gets a baseline here, so a change the other device makes from now on is an
    // ordinary apply. An EXISTING baseline is the last state both devices agreed on and is never overwritten here:
    // doing that would claim agreement on an edit the other device has not seen, and its own edit would then overwrite
    // ours without ever asking him.
    await db.run('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO NOTHING',
      next.tbl, next.rowId, snapshotOf(row));
    for (const fk of await db.all<{ table: string; from: string }>(`PRAGMA foreign_key_list(${quote(next.tbl)})`)) {
      const value = row[fk.from];
      if (value !== null && value !== undefined && SYNCED.has(fk.table)) queue.push({ tbl: fk.table, rowId: Number(value) });
    }
    const poly = POLYMORPHIC[next.tbl];
    if (poly) {
      const target = poly.tables[String(row[poly.typeColumn] ?? '')];
      const value = row.ref_id;
      if (target && value !== null && value !== undefined) queue.push({ tbl: target, rowId: Number(value) });
    }
  }

  const out: SyncPacket['rows'] = {};
  for (const tbl of MERGE_ORDER) {
    const found = rows.get(tbl);
    if (found?.size) out[tbl] = [...found.values()];
  }
  return { v: 1, device, instance, at: new Date().toISOString(), throughSeq, rows: out, deletes };
}

/**
 * Apply what the other device sent. Its deletes are reported as notices, never acted on: deleting here is the owner's
 * call, and the notice is what he sees.
 */
export async function applyPacket(db: ADb, packet: SyncPacket): Promise<MergeResult> {
  const result = await applyMergeBundle(db, { from: packet.device, rows: packet.rows });
  for (const d of packet.deletes ?? []) {
    const mapped = await db.get<{ local_id: number }>('SELECT local_id FROM id_map WHERE tbl = ? AND remote_id = ?', d.tbl, d.rowId);
    await noteDeletedElsewhere(db, d.tbl, d.rowId, mapped?.local_id ?? null);
    result.skipped.push({ tbl: d.tbl, remoteId: d.rowId, why: 'deleted on the other device' });
  }
  return result;
}

/**
 * One exchange with the other device: take its ack, apply its packet, ack it back, then leave this device's packet for
 * it. Safe to run as often as you like; running it twice in a row sends nothing the second time.
 */
export async function syncOnce(db: ADb, opts: { device: string; peer: string; store: PacketStore }): Promise<SyncSummary> {
  const { device, peer, store } = opts;
  const summary: SyncSummary = { sent: 0, deletes: 0, applied: null, acknowledged: 0, packet: null };

  // 1. the other device says it applied our entries: those can stop being pending
  const ack = await store.get(ackName(device));
  if (ack) {
    const parsed = JSON.parse(ack) as { throughSeq?: number; instance?: string };
    const mine = (await db.get<{ instance: string | null }>('SELECT instance FROM sync_state WHERE id = 1'))?.instance;
    // an ack for a different database (before a reinstall) says nothing about this journal
    const sameJournal = !parsed.instance || !mine || parsed.instance === mine;
    if (sameJournal) {
      const through = Number(parsed.throughSeq ?? 0);
      const entries = (await pendingChanges(db, 5000)).filter((e) => e.seq <= through);
      summary.acknowledged = await markSent(db, entries.map((e) => e.seq));
    }
  }

  // 2. take its packet, apply it, and tell it how far we got
  const theirs = await store.get(packetName(peer));
  if (theirs) {
    const packet = JSON.parse(theirs) as SyncPacket;
    summary.applied = await applyPacket(db, packet);
    await store.put(ackName(peer), JSON.stringify({ throughSeq: packet.throughSeq, instance: packet.instance ?? null, at: new Date().toISOString() }));
  }

  // 3. leave our own packet for it
  const mine = await buildPacket(db, device);
  if (mine) {
    await store.put(packetName(device), JSON.stringify(mine));
    summary.packet = mine;
    summary.sent = Object.values(mine.rows).reduce((s, r) => s + (r?.length ?? 0), 0);
    summary.deletes = mine.deletes.length;
  }
  return summary;
}

/** A packet store that keeps everything in memory: the shape the phone fills with Google Drive. */
export function memoryStore(initial: Record<string, string> = {}): PacketStore & { files: Record<string, string> } {
  const files: Record<string, string> = { ...initial };
  return {
    files,
    async put(name, body) { files[name] = body; },
    async get(name) { return files[name] ?? null; },
  };
}
