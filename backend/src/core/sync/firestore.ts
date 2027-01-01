/**
 * The exchange over the queue — protocol 2.
 *
 * Publish: each journal entry becomes one change document carrying the row, the base values its author saw and
 * the fields that actually changed. Firestore stamps the acceptance time in the same commit; a retry after a cut
 * finds the document already accepted and reuses that time, so nothing is ever published twice.
 *
 * Apply: only the authorised peer journal is read (the control record names it; old journals are fenced by the
 * rules on the write side and ignored here on the read side). Each document applies in one transaction together
 * with its applied-marker and the cursor, so a cut between save and ack re-delivers a document that is recognised
 * and never applied twice. Acknowledgements tell the sender which rows landed, so agreed baselines advance.
 *
 * The state machine around it (pairing, bootstrap, read-only phone) lives in protocol.ts; this file drives it
 * from the same tick the apps already run.
 */
import type { ADb } from '../database/adb';
import { txFor } from '../database/adb';
import { isSynced } from './transport';
import { ensureInstance } from './instance';
import { attachRefUids } from './refUids';
import { markSent, pendingChanges } from '../database/changeLog';
import {
  applyMergeBundle, applyRemoteDelete, drainDeferred, holdRejected, isConnectionFailure, setFieldState, snapshotOf,
  type MergeResult, type MergeTable, type Row,
} from './merge';
import {
  LEDGER_TABLES, MERGE_ORDER, POLYMORPHIC, TOMBSTONE_ONLY_TABLES, columnsOf, foreignKeys, isContentColumn, sameValue,
} from './canonical';
import type { ChangeDocument, FirestoreClient, HeadlineFigures } from './firestoreClient';
import { changeName } from './firestoreClient';
import { retryRejected } from './conflicts';
import { peerSyncVersion, recordHeartbeat, refreshPeerPresence, setReconcileState, storedPeerPresence } from './presence';
import { BATCH_MAX_BYTES, BATCH_MAX_CHANGES, SYNC_WIRE_VERSION, utf8Bytes } from './quota';
import { reportFilteredChanges } from './filterReports';
import { maybeReconcileOwing } from './reconcile';
import { owingDigest, syncDigest, PEER_OWING_KEYS } from './compare';
import {
  advanceBaselinesFromAck, adoptAuthorisedBootstrap, approvePairingIfAny, checkBootstrapAck,
  clearTransferProgress, downloadBootstrap, localBootstrap, recordLastExchange, noteAuthorisationCleared,
  pollPairingApproval, pruneQueue, publishBootstrap, readControl, readManifest,
  healStaleReplaceRefusal, queueDigestRecovery, resendTrapped, refreshPhoneProgress, withCoalescedSyncOperation, writeAck, writeControl,
  discardBootstrapWork, handleBootstrapRetryRequest, isBootstrapStalled, requestBootstrapRetry, writeBootstrapAckIfVerified,
  type AckRow, type BootstrapState, type ControlState, type DeviceRole,
} from './protocol';

export interface PublishFailure { tbl: string; rowId: number; why: string }

export interface FirestoreRunSummary {
  sent: number;
  received: number;
  acknowledged: number;
  applied: MergeResult | null;
  read: number;
  failed: PublishFailure[];
  /** Contained step failures (bootstrap/drain/ack): raw detail for the local log and backoff, never rendered. */
  errors: string[];
  state: BootstrapState;
  detail: string | null;
}

export interface ExchangeContext {
  role: DeviceRole;
  /** listener is live: peer changes arrive by push, no REST drain query */
  listenerLive?: boolean;
  /** client speaking as this device's identity, addressed at the linked shop */
  client: FirestoreClient;
  deviceUid: string;
  /** Current home-screen aggregate values, passed only to the existing heartbeat document. */
  headlineFigures?: () => Promise<HeadlineFigures>;
}

const quote = (s: string): string => `"${s.replace(/"/g, '""')}"`;

async function parentsFor(db: ADb, tbl: string, row: Row, depth = 3): Promise<Array<{ tbl: string; row: Row; uid: string | null }>> {
  const out: Array<{ tbl: string; row: Row; uid: string | null }> = [];
  const seen = new Set<string>();
  const add = async (t: string, id: number, left: number): Promise<void> => {
    const key = `${t}:${id}`;
    if (seen.has(key)) return;
    seen.add(key);
    const parent = await db.get<Row>(`SELECT * FROM ${quote(t)} WHERE id = ?`, id);
    if (!parent) return;
    const uid = (await db.get<{ uid: string }>('SELECT uid FROM sync_uid WHERE tbl = ? AND local_id = ?', t, id))?.uid ?? null;
    if (left > 0) {
      for (const fk of await foreignKeys(db, t)) {
        const value = parent[fk.column];
        if (value !== null && value !== undefined) await add(fk.target, Number(value), left - 1);
      }
    }
    await attachRefUids(db, t, parent);
    out.push({ tbl: t, row: parent, uid });
  };
  for (const fk of await foreignKeys(db, tbl)) {
    const value = row[fk.column];
    if (value !== null && value !== undefined) await add(fk.target, Number(value), depth - 1);
  }
  const poly = POLYMORPHIC[tbl];
  if (poly) {
    const target = poly.tables[String(row[poly.typeColumn] ?? '')];
    const value = row.ref_id;
    if (target && value !== null && value !== undefined) await add(target, Number(value), depth - 1);
  }
  return out;
}

/**
 * The base a change is judged against: the agreed baseline values, with references as uids. Changed fields are
 * the content columns that differ from that baseline — derived columns never count, so a quantity movement is
 * not a manual edit of the item.
 */
async function baseAndChanged(
  db: ADb, tbl: MergeTable, rowId: number, row: Row | null,
): Promise<{ base: { fields: Record<string, unknown>; deleted: boolean }; changed: string[] }> {
  const stored = await db.get<{ snapshot: string }>('SELECT snapshot FROM sync_row WHERE tbl = ? AND local_id = ?', tbl, rowId);
  let baseline: Record<string, unknown> = {};
  if (stored) {
    try { baseline = Object.fromEntries(JSON.parse(stored.snapshot) as Array<[string, unknown]>); } catch { baseline = {}; }
  }
  const fks = await foreignKeys(db, tbl);
  const fields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(baseline)) {
    if (!isContentColumn(tbl, k)) continue;
    const fk = fks.find((f) => f.column === k);
    const poly = POLYMORPHIC[tbl];
    if ((fk || (poly && k === 'ref_id')) && typeof v === 'number') {
      const target = fk?.target ?? poly!.tables[String(baseline[poly!.typeColumn] ?? '')];
      const uid = target
        ? (await db.get<{ uid: string }>('SELECT uid FROM sync_uid WHERE tbl = ? AND local_id = ?', target, v))?.uid
        : undefined;
      fields[k] = uid ?? v;
    } else fields[k] = v;
  }
  const deleted = !!(baseline.deleted_at);
  if (!row) return { base: { fields, deleted }, changed: ['deleted_at'] };
  const cols = await columnsOf(db, tbl);
  const changed = [...cols].filter((k) => isContentColumn(tbl, k)
    && (!(k in baseline) || !sameValue(row[k], baseline[k])));
  if (!!row.deleted_at !== deleted) changed.push('deleted_at');
  return { base: { fields, deleted }, changed };
}

/** Bounded re-journal of a frozen group blocked by an identity collision. */
async function recoverFrozenCollision(
  db: ADb, entries: Array<{ seq: number; tbl: string; rowId: number }>,
): Promise<number> {
  let recovered = 0;
  for (const e of entries) {
    const key = `sync_frozen_tries:${e.tbl}:${e.rowId}`;
    const tries = Number((await db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key).catch(() => null))?.value ?? 0) || 0;
    if (tries >= 3) continue;
    const atKey = `sync_frozen_at:${e.tbl}:${e.rowId}`;
    const lastAt = Date.parse((await db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', atKey).catch(() => null))?.value ?? '');
    if (tries > 0 && Number.isFinite(lastAt) && Date.now() - lastAt < 300_000) continue;
    const exists = await db.get<{ x: number }>(`SELECT 1 AS x FROM ${quote(e.tbl)} WHERE id = ?`, e.rowId).catch(() => undefined);
    await txFor(db).run(async () => {
      await db.run(`UPDATE change_log SET superseded_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
                    WHERE seq = ? AND sent_at IS NULL AND superseded_at IS NULL`, e.seq);
      await db.run('INSERT INTO change_log (tbl, row_id, op, actor) VALUES (?, ?, ?, ?)',
        e.tbl, e.rowId, exists ? 'update' : 'delete', 'sync-repair');
    });
    for (const [k, v] of [[key, String(tries + 1)], [atKey, new Date().toISOString()]] as const) {
      await db.run(`INSERT INTO settings (key, value) VALUES (?, ?)
                    ON CONFLICT(key) DO UPDATE SET value = excluded.value`, k, v).catch(() => undefined);
    }
    recovered += 1;
  }
  return recovered;
}

export async function publishPending(
  db: ADb, ctx: ExchangeContext, generation: number, budgetMs = 8000, failed: PublishFailure[] = [],
): Promise<number> {
  const local = await localBootstrap(db);
  // The send gate: a phone that has not verified its first transfer publishes nothing — not its seed, not edits
  // it should not have been able to make. The rules enforce the same gate; this keeps the journal honest.
  const waitingRecovery = ctx.role === 'android' && local.state === 'bootstrapping'
    && /^waiting-(phone|local)-changes$/.test(local.detail ?? '');
  if (ctx.role === 'android' && local.state !== 'verified' && !waitingRecovery) return 0;
  if (ctx.role === 'pc' && local.state === 'fenced') return 0;
  // «المصالحة التلقائية» re-journals the rows the peer lacks with actor 'sync-compare'. They are recovery work like any
  // other: while the queue is in waiting-recovery mode they must still publish, and they must travel as the FULL row with
  // every parent, never as a changed-fields partial — a partial says «only these fields moved», which is the opposite of
  // what a repair means, and it is why a re-sent row could reach the peer and change nothing there.
  const recoveryActor = (actor: string | null): boolean =>
    actor === 'sync-recovery' || actor === 'sync-repair' || actor === 'sync-compare';
  const entries = (await pendingChanges(db, 200)).filter((e) => isSynced(e.tbl)
    && (!waitingRecovery || recoveryActor(e.actor)));
  if (!entries.length) return 0;
  const instance = await ensureInstance(db);
  // Batch/partial wire forms only to a peer that announced it understands
  // them; an older peer keeps receiving one plain document per change.
  const canBatch = (await peerSyncVersion(db).catch(() => 0)) >= SYNC_WIRE_VERSION;
  const pendingKeys = new Set(entries.map((e) => `${e.tbl}:${e.rowId}`));
  const ackedBefore = async (tbl: string, rowId: number, beforeSeq: number): Promise<boolean> =>
    !!(await db.get<{ x: number }>(
      'SELECT 1 AS x FROM change_log WHERE tbl = ? AND row_id = ? AND seq < ? AND acked_at IS NOT NULL LIMIT 1',
      tbl, rowId, beforeSeq).catch(() => null));

  interface Built { e: (typeof entries)[number]; doc: ChangeDocument; fullRow: Row | null; fullBase: string }
  const build = async (e: (typeof entries)[number]): Promise<Built> => {
    const uid = (await db.get<{ uid: string }>('SELECT uid FROM sync_uid WHERE tbl = ? AND local_id = ?', e.tbl, e.rowId))?.uid ?? null;
    let row: Row | null;
    let base: { fields: Record<string, unknown>; deleted: boolean };
    let changed: string[];
    if (e.docId && e.baseJson) {
      // A retry republishes exactly what was frozen before the first attempt,
      // never a newer edit wearing an older seq.
      row = e.rowJson ? JSON.parse(e.rowJson) as Row : null;
      base = JSON.parse(e.baseJson) as { fields: Record<string, unknown>; deleted: boolean };
      const cols = await columnsOf(db, e.tbl);
      changed = row
        ? [...cols].filter((k) => isContentColumn(e.tbl, k)
          && (!(k in base.fields) || !sameValue(row![k], base.fields[k])))
        : ['deleted_at'];
      if (row && !!row.deleted_at !== base.deleted) changed.push('deleted_at');
    } else {
      row = await db.get<Row>(`SELECT * FROM ${quote(e.tbl)} WHERE id = ?`, e.rowId) ?? null;
      ({ base, changed } = await baseAndChanged(db, e.tbl as MergeTable, e.rowId, row));
    }
    if (row) await attachRefUids(db, e.tbl, row);
    // Parents are reference context. A parent the peer already acked, or whose
    // own change travels in this same journal prefix, needs no second copy.
    const parents = row ? await parentsFor(db, e.tbl, row) : [];
    const keptParents: typeof parents = [];
    const recovery = recoveryActor(e.actor);
    for (const p of parents) {
      const pid = Number(p.row.id);
      // Recovery republishes a row the peer may never have landed despite a
      // false ack: full row AND every parent travel, ackedBefore or not.
      if (!recovery && pendingKeys.has(`${p.tbl}:${pid}`)) continue;
      if (!recovery && await ackedBefore(p.tbl, pid, e.seq)) continue;
      keptParents.push(p);
    }
    // Changed-fields only where safe: an update to a row the peer already
    // acked once, never a ledger/tombstone row, never an insert/delete.
    const partial = !recovery && canBatch && !!row && !!uid && e.op === 'update'
      && !LEDGER_TABLES.has(e.tbl as MergeTable) && !TOMBSTONE_ONLY_TABLES.has(e.tbl as MergeTable)
      && Object.keys(base.fields).length > 0
      && await ackedBefore(e.tbl, e.rowId, e.seq);
    let wireRow: Row | null = row;
    let wireBase = base;
    if (partial && row) {
      const fks = await foreignKeys(db, e.tbl);
      const keep = new Set(['id', 'deleted_at', '__refs', ...changed, ...fks.map((f) => f.column)]);
      const poly = POLYMORPHIC[e.tbl];
      if (poly) { keep.add(poly.typeColumn); keep.add('ref_id'); }
      wireRow = Object.fromEntries(Object.entries(row).filter(([k]) => keep.has(k)));
      wireBase = {
        deleted: base.deleted,
        fields: Object.fromEntries(Object.entries(base.fields).filter(([k]) => keep.has(k))),
      };
    }
    const doc: ChangeDocument = {
      id: changeName(ctx.role, instance, e.seq), protocol: 2, generation, authorUid: ctx.deviceUid,
      instance, seq: e.seq, device: ctx.role, tbl: e.tbl, rowId: e.rowId,
      op: row ? e.op : 'delete', at: e.at,
      row: wireRow ? JSON.stringify(wireRow) : null, uid, agreed: false,
      parents: JSON.stringify(keptParents),
      base: JSON.stringify(wireBase), changed: JSON.stringify(changed),
      tombstone: !row || !!row.deleted_at, acceptedAt: '', partial,
    };
    return { e, doc, fullRow: row, fullBase: JSON.stringify(base) };
  };

  const done: number[] = [];
  const until = Date.now() + budgetMs;
  let index = 0;
  while (index < entries.length) {
    const group: Built[] = [];
    let groupBytes = 2;
    let buildFailure: PublishFailure | null = null;
    let outer: ChangeDocument | null = null;
    // Complete wire document frozen before first publish: a retry republishes
    // it byte-identical (parents/partial/changed included), never recomputed.
    const head = entries[index]!;
    if (head.wireJson) {
      try {
        outer = JSON.parse(head.wireJson) as ChangeDocument;
        const batchItems = outer.batch
          ? JSON.parse(outer.batch) as Array<Record<string, unknown>> : null;
        for (let j = index; j < entries.length; j++) {
          const e = entries[j]!;
          if (j > index && e.docId !== head.docId) break;
          const item = batchItems?.find((b) => Number(b.seq) === e.seq);
          const doc = (item ? { ...outer, ...item, batch: undefined } : outer) as ChangeDocument;
          group.push({
            e, doc,
            fullRow: e.rowJson ? JSON.parse(e.rowJson) as Row : null,
            fullBase: e.baseJson ?? '',
          });
          if (!batchItems) break;
        }
      } catch { outer = null; group.length = 0; }
    }
    if (!outer) {
    // A frozen batch (doc_id already assigned) retries as exactly that batch.
    const frozenId = canBatch ? entries[index]!.docId : null;
    while (index + group.length < entries.length && group.length < (canBatch ? BATCH_MAX_CHANGES : 1)) {
      const e = entries[index + group.length]!;
      if (frozenId && e.docId !== frozenId) break;
      if (!frozenId && group.length && e.docId) break;
      let built: Built;
      try { built = await build(e); } catch (err) {
        buildFailure = { tbl: e.tbl, rowId: e.rowId, why: err instanceof Error ? err.message : String(err) };
        break; // never publish past a hole: the peer cursor would jump it
      }
      const size = utf8Bytes(JSON.stringify(built.doc)) + 1;
      if (!frozenId && group.length && groupBytes + size > BATCH_MAX_BYTES) break;
      group.push(built);
      groupBytes += size;
      if (!canBatch) break;
    }
    if (!group.length) {
      if (buildFailure) failed.push(buildFailure);
      break;
    }
    const firstDoc = group[0]!.doc;
    const lastDoc = group[group.length - 1]!.doc;
    outer = group.length === 1 ? firstDoc : {
      id: changeName(ctx.role, instance, lastDoc.seq), protocol: 2, generation, authorUid: ctx.deviceUid,
      instance, seq: lastDoc.seq, seqStart: firstDoc.seq, device: ctx.role, tbl: '__batch__', rowId: 0,
      op: 'batch', at: lastDoc.at, row: null, uid: null, agreed: false, parents: '[]', base: '',
      changed: '[]', tombstone: false, acceptedAt: '',
      batch: JSON.stringify(group.map(({ doc }) => ({
        id: doc.id, seq: doc.seq, tbl: doc.tbl, rowId: doc.rowId, op: doc.op, at: doc.at,
        row: doc.row, uid: doc.uid, parents: doc.parents, base: doc.base,
        changed: doc.changed, tombstone: doc.tombstone, partial: doc.partial === true,
      }))),
    };
    // Freeze the COMPLETE wire document locally before it leaves: a cut after
    // Firestore accepts retries the identical document and finds it accepted.
    const wireJson = JSON.stringify(outer);
    await txFor(db).run(async () => {
      for (const { e, fullRow, fullBase } of group) {
        await db.run(`UPDATE change_log SET doc_id = ?, row_json = ?, base_json = ?, wire_json = ?,
                        frozen_at = COALESCE(frozen_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE seq = ?`,
          outer!.id, fullRow ? JSON.stringify(fullRow) : null, fullBase, wireJson, e.seq);
      }
    });
    }
    const first = group[0]!.doc;
    try {
      const { acceptedAt } = await ctx.client.publish(outer);
      for (const { e, doc, fullRow } of group) {
        await db.run('UPDATE change_log SET accepted_at = ? WHERE seq = ?', acceptedAt, e.seq);
        const changedCols = JSON.parse(doc.changed) as string[];
        if (fullRow && changedCols.length) {
          await setFieldState(db, e.tbl, e.rowId, changedCols, ctx.role, e.seq, acceptedAt || null);
        }
        if (fullRow) {
          await db.run('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO NOTHING',
            e.tbl, e.rowId, snapshotOf(fullRow, e.tbl));
        }
        done.push(e.seq);
      }
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      failed.push({ tbl: first.tbl, rowId: first.rowId, why });
      if (/already exists with different content/.test(why)) {
        // Bounded recovery for a frozen head whose document name is held by a
        // different identity: re-journal the group under fresh sequences
        // (tries/spacing bounded per row, like resendTrapped) instead of
        // wedging head-of-line for ever with sent_at still NULL.
        await recoverFrozenCollision(db, group.map(({ e }) => e)).catch(() => 0);
      }
      break; // head-of-line: later seqs wait, so no edit is stranded behind the peer cursor
    }
    index += group.length;
    if (buildFailure) { failed.push(buildFailure); break; }
    if (Date.now() > until) break;
  }
  await markSent(db, done);
  return done.length;
}

export async function readCursor(db: ADb, peer: string, instance?: string): Promise<number | null> {
  if (instance !== undefined) {
    return (await db.get<{ seq: number }>('SELECT seq FROM sync_cursor WHERE peer = ? AND instance = ?', peer, instance))?.seq ?? null;
  }
  return (await db.get<{ seq: number }>('SELECT seq FROM sync_cursor WHERE peer = ? ORDER BY at DESC LIMIT 1', peer))?.seq ?? null;
}

async function writeCursor(db: ADb, peer: string, instance: string, seq: number): Promise<void> {
  await db.run(`INSERT INTO sync_cursor (peer, instance, seq, at) VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
                ON CONFLICT(peer, instance) DO UPDATE SET seq = MAX(seq, excluded.seq), at = excluded.at`, peer, instance, seq);
  await db.run(`INSERT INTO sync_remote (device, last_seen_at) VALUES (?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
                ON CONFLICT(device) DO UPDATE SET last_seen_at = excluded.last_seen_at`, peer);
}

async function localIdOf(db: ADb, tbl: string, uid: string | null, remoteId: number): Promise<number | null> {
  if (uid) {
    const byUid = await db.get<{ local_id: number }>('SELECT local_id FROM sync_uid WHERE tbl = ? AND uid = ?', tbl, uid)
      ?? await db.get<{ local_id: number }>('SELECT local_id FROM sync_uid_peer WHERE tbl = ? AND uid = ?', tbl, uid).catch(() => undefined);
    if (byUid) return byUid.local_id;
  }
  const mapped = await db.get<{ local_id: number }>('SELECT local_id FROM id_map WHERE tbl = ? AND remote_id = ?', tbl, remoteId)
    ?? await db.get<{ local_id: number }>('SELECT local_id FROM sync_alias WHERE tbl = ? AND remote_id = ?', tbl, remoteId).catch(() => undefined);
  if (!mapped) return null;
  if (uid) {
    const mappedUid = (await db.get<{ uid: string }>('SELECT uid FROM sync_uid WHERE tbl = ? AND local_id = ?', tbl, mapped.local_id))?.uid;
    if (mappedUid && mappedUid !== uid) return null; // stale numeric alias, different row
  }
  return mapped.local_id;
}

function mergeInto(total: MergeResult, one: MergeResult): void {
  for (const [k, v] of Object.entries(one.inserted)) total.inserted[k] = (total.inserted[k] ?? 0) + v;
  for (const [k, v] of Object.entries(one.updated)) total.updated[k] = (total.updated[k] ?? 0) + v;
  for (const [k, v] of Object.entries(one.deduped)) total.deduped[k] = (total.deduped[k] ?? 0) + v;
  total.unchanged += one.unchanged;
  total.conflicts.push(...one.conflicts);
  total.skipped.push(...one.skipped);
  total.deferred.push(...one.deferred);
  total.reviewed = (total.reviewed ?? 0) + (one.reviewed ?? 0);
  if (one.rejected?.length) total.rejected = [...(total.rejected ?? []), ...one.rejected];
  if (one.waiting?.length) total.waiting = [...(total.waiting ?? []), ...one.waiting];
}

/**
 * The ack/prune watermark: the last sequence the peer can safely be told about, moved over a contiguous run of rows
 * that either landed or were parked waiting for a parent. A gap stops it — that is what keeps a rejected row from
 * being acked as if it had applied.
 */
/** When the snapshot was last published and how many times in a row it failed to stand: the growing wait between tries. */
/** One setting, read the way the rest of this file reads them: a plain row, null when it was never written. */
const setting = async (db: ADb, key: string): Promise<string | null> =>
  (await db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key).catch(() => null))?.value ?? null;

/** …and written the same way, so the publish clock survives a restart instead of starting over. */
const putSetting = async (db: ADb, key: string, value: string): Promise<void> => {
  await db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
};

export const BOOTSTRAP_PUBLISH_AT_KEY = 'sync_bootstrap_publish_at';
export const BOOTSTRAP_PUBLISH_TRIES_KEY = 'sync_bootstrap_publish_tries';

export const advanceThrough = (from: number, landed: ReadonlySet<number>, parked: ReadonlySet<number> = new Set()): number => {
  let t = from;
  while (landed.has(t + 1) || parked.has(t + 1)) t += 1;
  return t;
};

/**
 * Apply change documents in order. Each document, its applied-marker and the cursor commit in ONE transaction:
 * a cut after save and before ack re-delivers the document, the marker recognises it, and nothing applies twice.
 * Returns the rows that landed, for the acknowledgement.
 */
export async function applyDocuments(
  db: ADb, peer: DeviceRole, docs: ChangeDocument[],
): Promise<{ result: MergeResult; ackRows: AckRow[]; throughSeq: number; held: Array<{ tbl: string; uid: string }> }> {
  const total: MergeResult = { inserted: {}, updated: {}, deduped: {}, unchanged: 0, conflicts: [], skipped: [], deferred: [], rejected: [], reviewed: 0 };
  const ackRows: AckRow[] = [];
  const landedSeqs = new Set<number>();
  // Rows that were processed and deliberately parked waiting for a parent that has not arrived. They are not failures
  // and they must not hold the watermark: one of them at the head kept every later change unacked on the phone for
  // ever, and an unacked change keeps that phone's reconcile gate shut.
  const parkedSeqs = new Set<number>();
  const heldRows: Array<{ tbl: string; uid: string }> = [];
  const startSeq = docs.length ? ((await readCursor(db, peer, docs[0]!.instance || '')) ?? 0) : 0;
  let throughSeq = startSeq;
  const orderedDocs = [...docs].sort((a, b) => {
    const ao = MERGE_ORDER.indexOf(a.tbl as MergeTable); const bo = MERGE_ORDER.indexOf(b.tbl as MergeTable);
    return (ao < 0 ? 999 : ao) - (bo < 0 ? 999 : bo) || a.seq - b.seq;
  });
  // The database driver is synchronous and this loop runs inside the process that also serves the window, so a long
  // exchange used to freeze the screen (Windows went to Not Responding while he edited a record). One event-loop turn
  // every few rows keeps the window answering; nothing about the order or the result changes.
  let yieldEvery = 0;
  for (const d of orderedDocs) {
    if (++yieldEvery % 25 === 0) await new Promise<void>((r) => setTimeout(r, 0));
    const instance = d.instance || '';
    const already = await db.get<{ x: number }>('SELECT 1 AS x FROM sync_applied_change WHERE change_id = ?', d.id);
    if (already) {
      await writeCursor(db, peer, instance, d.seq);
      const held = await db.get<{ x: number }>(
        `SELECT 1 AS x FROM sync_waiting WHERE tbl = ? AND remote_id = ?
         UNION ALL SELECT 1 FROM sync_deferred WHERE tbl = ? AND remote_id = ?
         UNION ALL SELECT 1 FROM sync_conflict WHERE tbl = ? AND remote_id = ? AND resolved_at IS NULL LIMIT 1`,
        d.tbl, d.rowId, d.tbl, d.rowId, d.tbl, d.rowId).catch(() => undefined);
      const present = d.op === 'delete' || !d.row || (await localIdOf(db, d.tbl, d.uid, d.rowId)) !== null;
      if (!held && present) {
        landedSeqs.add(d.seq);
        if (d.uid) ackRows.push({ tbl: d.tbl, uid: d.uid, seq: d.seq });
      }
      continue;
    }
    let landed = false;
    let reviewedBefore = total.reviewed ?? 0;
    try {
      await txFor(db).run(async () => {
        if (d.op === 'delete' || !d.row) {
          const known = await localIdOf(db, d.tbl, d.uid, d.rowId);
          await applyRemoteDelete(db, d.tbl as MergeTable, d.rowId, known, {
            __base: d.base ? JSON.parse(d.base) as { fields: Record<string, unknown>; deleted: boolean } : null,
            __author: peer, __seq: d.seq, __acceptedAt: d.acceptedAt || null, __changeId: d.id,
          });
          landed = true;
        } else {
          const row = JSON.parse(d.row) as Row;
          for (const p of JSON.parse(d.parents || '[]') as Array<{ tbl: string; row: Row; uid: string | null }>) {
            if (!p?.tbl || !p.row) continue;
            // A parent row is context so references resolve; it is not itself a change and must never overwrite
            // fields (its own edit travels as its own document). __changed: [] says exactly that.
            const one = await applyMergeBundle(db, {
              from: peer,
              rows: { [p.tbl]: [{ ...p.row, __uid: p.uid, __author: peer, __seq: d.seq, __acceptedAt: d.acceptedAt || null, __changed: [] }] },
            } as Parameters<typeof applyMergeBundle>[1]);
            mergeInto(total, one);
            if (p.tbl === 'items' && p.row.internal_code) {
              const landedItem = await localIdOf(db, 'items', p.uid, Number(p.row.id));
              if (landedItem === null) {
                const forced = await applyMergeBundle(db, {
                  from: peer,
                  rows: { items: [{ ...p.row, internal_code: null, __uid: p.uid, __author: peer, __seq: d.seq, __acceptedAt: d.acceptedAt || null, __changed: [] }] },
                } as Parameters<typeof applyMergeBundle>[1]);
                mergeInto(total, forced);
                await db.run(`UPDATE sync_conflict SET resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), resolution = 'remote'
                              WHERE tbl = 'items' AND remote_id = ? AND resolved_at IS NULL`, Number(p.row.id));
              }
            }
          }
          const bundle = {
            from: peer,
            rows: {
              [d.tbl]: [{
                ...row, __uid: d.uid, __author: peer, __seq: d.seq, __acceptedAt: d.acceptedAt || null,
                __base: d.base ? JSON.parse(d.base) : null,
                __changed: d.changed ? JSON.parse(d.changed) as string[] : undefined,
                __changeId: d.id, __partial: d.partial === true,
              }],
            },
          } as Parameters<typeof applyMergeBundle>[1];
          reviewedBefore = total.reviewed ?? 0;
          const one = await applyMergeBundle(db, bundle);
          mergeInto(total, one);
          landed = !(one.waiting?.length) && !(one.rejected?.length) && !(one.deferred?.length)
            && !(one.skipped?.length) && !(one.conflicts?.length);
        }
        await db.run('INSERT OR IGNORE INTO sync_applied_change (change_id, peer, instance, seq) VALUES (?, ?, ?, ?)',
          d.id, peer, instance, d.seq);
        const applied = await localIdOf(db, d.tbl, d.uid, d.rowId);
        if (applied !== null) {
          await db.run('UPDATE sync_row SET peer = ?, peer_instance = ?, peer_seq = ? WHERE tbl = ? AND local_id = ?',
            peer, instance, d.seq, d.tbl, applied);
        }
        await writeCursor(db, peer, instance, d.seq);
      });
    } catch (e) {
      if (isConnectionFailure(e)) throw e;
      const raw = e instanceof Error ? e.message : String(e);
      // Poison isolation: a malformed row must never re-throw in the handler and block the queue.
      let row: Row = {}; try { row = d.row ? (JSON.parse(d.row) as Row) : {}; } catch { row = {}; }
      const detail = await holdRejected(db, { tbl: d.tbl as MergeTable, remoteId: d.rowId, peer, row, message: raw })
        .catch(() => `${d.tbl}#${d.rowId}: ${raw}`);
      total.rejected = [...(total.rejected ?? []), { tbl: d.tbl, remoteId: d.rowId, why: detail }];
      await txFor(db).run(async () => {
        await db.run('INSERT OR IGNORE INTO sync_applied_change (change_id, peer, instance, seq) VALUES (?, ?, ?, ?)',
          d.id, peer, instance, d.seq);
        await writeCursor(db, peer, instance, d.seq);
      });
    }
    if (!landed && d.uid) {
      const waiting = await db.get<{ x: number }>(
        'SELECT 1 AS x FROM sync_waiting WHERE tbl = ? AND remote_id = ? LIMIT 1', d.tbl, d.rowId).catch(() => undefined);
      if (waiting) { parkedSeqs.add(d.seq); heldRows.push({ tbl: d.tbl, uid: d.uid }); }
    }
    // A value that lost a conflict was processed, but it did not become the agreed state: acking it would move
    // the sender's baseline onto the losing value and turn the next sequential edit into a false conflict.
    if (landed && (total.reviewed ?? 0) === reviewedBefore) {
      landedSeqs.add(d.seq);
      if (d.uid) ackRows.push({ tbl: d.tbl, uid: d.uid, seq: d.seq });
    }
  }
  // Ack/prune watermark advances only over a contiguous run of landed seqs — or of rows the merge parked waiting for a
  // parent, which are accounted for by name in `held` so the sender keeps them and stops counting them.
  // A rejected or conflict-reviewed row in the middle must never be acked or pruned just because a later row landed.
  throughSeq = advanceThrough(throughSeq, landedSeqs, parkedSeqs);
  return { result: total, ackRows, throughSeq, held: heldRows };
}

/** Read and apply the authorised peer journal after our cursor. Old journals are never read. */
export async function applyRemote(
  db: ADb, ctx: ExchangeContext, peer: DeviceRole, peerInstance: string, generation: number, peerUid: string, limit = 200,
): Promise<{ read: number; applied: MergeResult | null; ackRows: AckRow[]; throughSeq: number; held: Array<{ tbl: string; uid: string }> }> {
  if (!peerInstance) return { read: 0, applied: null, ackRows: [], throughSeq: 0, held: [] };
  const cursor = await readCursor(db, peer, peerInstance);
  const fetched = await ctx.client.changes(peer, peerInstance, cursor, limit);
  const docs = fetched.filter((d) => d.protocol === 2 && d.generation <= generation && (!peerUid || d.authorUid === peerUid));
  await reportFilteredChanges(db, peer, fetched, generation, peerUid);
  const { result, ackRows, throughSeq, held } = await applyDocuments(db, peer, docs);
  await retryRejected(db, peer);
  return { read: docs.length, applied: docs.length ? result : null, ackRows, throughSeq, held };
}


/** Ack outbox: listener-applied rows wait here for the next exchange to write
 *  ONE ack document, instead of re-reading the peer journal to ack it. */
const ackOutboxKey = (peer: string): string => `sync_ack_outbox:${peer}`;
export async function queueAckOutbox(db: ADb, peer: string, throughSeq: number, rows: AckRow[]): Promise<void> {
  if (!throughSeq && !rows.length) return;
  const prev = await readAckOutbox(db, peer);
  const bySeq = new Map(prev.rows.map((r) => [r.seq, r]));
  for (const r of rows) bySeq.set(r.seq, r);
  const merged = [...bySeq.values()].sort((a, b) => a.seq - b.seq).slice(-1000);
  await db.run(`INSERT INTO settings (key, value) VALUES (?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    ackOutboxKey(peer), JSON.stringify({ throughSeq: Math.max(prev.throughSeq, throughSeq), rows: merged }));
}
export async function readAckOutbox(db: ADb, peer: string): Promise<{ throughSeq: number; rows: AckRow[] }> {
  const raw = (await db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', ackOutboxKey(peer)).catch(() => null))?.value;
  if (!raw) return { throughSeq: 0, rows: [] };
  try {
    const parsed = JSON.parse(raw) as { throughSeq?: number; rows?: AckRow[] };
    return { throughSeq: Number(parsed.throughSeq ?? 0), rows: Array.isArray(parsed.rows) ? parsed.rows : [] };
  } catch { return { throughSeq: 0, rows: [] }; }
}
export async function quotaSupervisorState(db: ADb, peer: string): Promise<{ ackOutboxPending: boolean; frozenBatchPending: number }> {
  const ack = await readAckOutbox(db, peer).catch(() => ({ throughSeq: 0, rows: [] as AckRow[] }));
  const frozen = (await db.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM change_log WHERE doc_id IS NOT NULL AND sent_at IS NULL AND superseded_at IS NULL").catch(() => null))?.n ?? 0;
  return { ackOutboxPending: ack.throughSeq > 0 || ack.rows.length > 0, frozenBatchPending: frozen };
}
export async function clearAckOutbox(db: ADb, peer: string, throughSeq: number): Promise<void> {
  const prev = await readAckOutbox(db, peer);
  if (prev.throughSeq > throughSeq) return; // newer rows queued while the ack wrote
  await db.run('DELETE FROM settings WHERE key = ?', ackOutboxKey(peer)).catch(() => undefined);
}

/**
 * One exchange tick. Drives pairing/bootstrap when they are in flight; otherwise publishes ours, applies the
 * authorised peer's, acks, advances baselines and prunes. Safe to run as often as the apps like.
 */
export async function firestoreExchange(db: ADb, ctx: ExchangeContext): Promise<FirestoreRunSummary> {
  // Single-flight coalescing scheduler for every caller (auto-run, REST
  // feed, supervisor, instant nudge, card): one exchange in flight and at
  // most one shared rerun queued, never an unbounded FIFO of stale ticks.
  return withCoalescedSyncOperation(`exchange:${ctx.role}:${ctx.deviceUid}`, () => firestoreExchangeLocked(db, ctx));
}

async function firestoreExchangeLocked(db: ADb, ctx: ExchangeContext): Promise<FirestoreRunSummary> {
  const failed: PublishFailure[] = [];
  const errors: string[] = [];
  const local = await localBootstrap(db);
  const summary = (partial: Partial<FirestoreRunSummary>): FirestoreRunSummary => ({
    sent: 0, received: 0, acknowledged: 0, applied: null, read: 0, failed, errors,
    state: local.state, detail: local.detail, ...partial,
  });
  // Steady publish/drain/ack is decoupled from every bootstrap/reconcile step:
  // a step that throws is contained, named in `errors` (local log + backoff)
  // and marked on the reconcile state, and the exchange still reaches the
  // queue below. One wedged snapshot step must never again starve the
  // ordinary changes behind it tick after tick (live 120/0.5.215).
  const contain = async <T>(label: string, fn: () => Promise<T>, fallback: T): Promise<T> => {
    try { return await fn(); } catch (e) {
      errors.push(`${label}: ${e instanceof Error ? e.message : String(e)}`);
      if (/bootstrap|reconcile/.test(label)
          || (await localBootstrap(db).catch(() => null))?.detail === 'owing-reconcile') {
        await setReconcileState(db, 'error').catch(() => undefined);
      }
      return fallback;
    }
  };

  // Presence, both ways, change-driven (60s refresh / 30s read): this device is open,
  // and the peer's heartbeat says whether it is. Runs before the bootstrap
  // early returns below — a phone mid-transfer must still heartbeat, and must
  // learn the computer closed instead of spinning «جارٍ الاستلام» at a shut PC.
  const presenceEligible = ctx.role === 'pc'
    ? !['unpaired', 'fenced'].includes(local.state)
    : ['pairing', 'bootstrapping', 'verifying', 'verified', 'verify-failed'].includes(local.state)
      || (local.state === 'unpaired' && !!local.device_uid);
  if (presenceEligible) {
    await recordHeartbeat(db, ctx.client, ctx.role, Date.now(), ctx.headlineFigures).catch(() => undefined);
    // Fresh fingerprint read on a work-triggered tick (idle ticks never
    // reach here: scheduler + idle gate + backoff bound the frequency).
    await refreshPeerPresence(db, ctx.client, ctx.role, local.peer_instance, Date.now(), ['verified','bootstrapping'].includes(local.state)).catch(() => undefined);
  }

  // A phone that verified once may always drain/publish steady changes even
  // while a reconcile snapshot is wedged; a first-transfer phone may not
  // (steady rows into a half-transferred phone pollute the snapshot count).
  const verifiedBefore = Number((await db.get<{ value: string }>(
    "SELECT value FROM settings WHERE key = 'sync_bootstrap_verified_generation'").catch(() => null))?.value ?? 0) > 0;
  let steadyPublishDone = false;
  let preSent = 0;
  if (ctx.role === 'android') {
    // Ack baselines advance once per tick in the steady section below.
    const recovered = await queueDigestRecovery(db).catch(() => 0);
    // Delivered-and-never-confirmed entries are re-journalled here, before any publish: a document the peer could not
    // apply is never re-read behind its cursor, so a fresh sequence is the only way it can land.
    const repaired = await resendTrapped(db).catch(() => 0);
    if (recovered > 0 || repaired > 0) await recordHeartbeat(db, ctx.client, ctx.role, Date.now(), ctx.headlineFigures).catch(() => undefined);
    if (local.state === 'verified') await contain('bootstrap-ack', () => writeBootstrapAckIfVerified(db, ctx.client, ctx.deviceUid), undefined);
    if (local.state === 'fenced') return summary({});
    // Stale phone-has-data refusal over an already-replaced (seed-only) phone: heal to
    // unpaired so the authorised-bootstrap adoption below runs in this same tick.
    if (await healStaleReplaceRefusal(db).catch(() => false)) {
      const adopted = (await localBootstrap(db)).device_uid
        ? await contain('bootstrap-adopt', () => adoptAuthorisedBootstrap(db, ctx.client, ctx.deviceUid), false)
        : false;
      if (!adopted) return summary({ state: 'unpaired', detail: 'replaced' });
    }
    if (local.state === 'unpaired') {
      // Normally an unpaired phone touches nothing. The one exception: it paired, the computer
      // authorised this identity and staged the snapshot, and a confirmed replace then reset the
      // local state to unpaired — adopt that authorised bootstrap instead of waiting for a code
      // the computer will never show again. A phone that never submitted pairing (no device_uid
      // recorded) does not even read the control record.
      const adopted = local.device_uid
        ? await contain('bootstrap-adopt', () => adoptAuthorisedBootstrap(db, ctx.client, ctx.deviceUid), false)
        : false;
      if (!adopted) return summary({});
    }
    if (local.state === 'pairing') {
      const approved = await pollPairingApproval(db, ctx.client, ctx.deviceUid).catch(() => false);
      if (!approved) {
        const fresh = await localBootstrap(db);
        return summary({ state: 'pairing', detail: fresh.detail });
      }
    }
    // Reconcile with the control record before downloading anything: the local generation
    // can be stale (owner re-paired on the PC while this phone sat in verify-failed, PC
    // updated/restarted mid-bootstrap, made-up code then real code). Downloading the old
    // generation's manifest — or refusing phone-has-data against it — while the PC
    // bootstraps a newer generation with its pairing button disabled was the live stall.
    if (['bootstrapping', 'verifying', 'verify-failed'].includes((await localBootstrap(db)).state)) {
      const parked = await contain('bootstrap-control-reconcile', async (): Promise<FirestoreRunSummary | null> => {
      const control = await readControl(ctx.client).catch((e: unknown) => {
        if (e instanceof Error && /403|PERMISSION_DENIED/.test(e.message)) return null;
        throw e;
      });
      const here = await localBootstrap(db);
      if (!control || control.phoneUid !== ctx.deviceUid || control.phoneState === 'pairing' || control.phoneState === 'none') {
        await clearTransferProgress(db);
        await noteAuthorisationCleared(db);
        return summary({ state: 'pairing', detail: 'awaiting-approval' });
      }
      if (control.generation < here.generation) {
        // Local state is from a generation the computer no longer authorises: stale, never apply it.
        await clearTransferProgress(db);
        await noteAuthorisationCleared(db);
        return summary({ state: 'pairing', detail: 'awaiting-approval' });
      }
      if (control.phoneState === 'verified' && (here.state !== 'verified' || here.generation !== control.generation)
          && (Number((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM change_log WHERE acked_at IS NULL AND superseded_at IS NULL').catch(() => null))?.n ?? 0) > 0
            || /^waiting-(phone|local)-changes$/.test(here.detail ?? ''))) {
        // Computer reopened verified sync so unsent phone work can publish
        // before reconcile: abandon the stale snapshot, keep every change.
        await discardBootstrapWork(db);
        await db.run(`UPDATE sync_bootstrap SET state = 'verified', generation = ?, detail = NULL,
          peer_uid = ?, peer_instance = ? WHERE id = 1`, control.generation, control.pcUid, control.pcInstance);
      } else if ((control.phoneState === 'bootstrapping' || control.phoneState === 'verified') && control.generation !== here.generation) {
        await discardBootstrapWork(db);
        await db.run('UPDATE sync_state SET instance = ? WHERE id = 1', control.phoneInstance).catch(() => undefined);
        await db.run(`UPDATE sync_bootstrap SET state = 'bootstrapping', generation = ?, detail = NULL,
          peer_uid = ?, peer_instance = ? WHERE id = 1`,
          control.generation, control.pcUid, control.pcInstance);
      }
      return null;
      }, null);
      if (parked) return parked;
    }
    const afterPairing = await localBootstrap(db);
    // Automatic clean recovery: a bounded stall discards the attempt and requests a
    // fresh generation, exactly as manual retry does — no owner press required.
    if (await isBootstrapStalled(db).catch(() => false)) {
      const requested = await contain('bootstrap-retry', () => requestBootstrapRetry(db, ctx.client, ctx.deviceUid).then(() => true), false);
      if (requested) return summary({ state: 'bootstrapping', detail: 'retry-requested' });
      // retry request itself failed: fall through to download/steady below
    }
    // The computer republishes by moving the control to a new generation, and the transfer below reads the manifest of
    // THIS device's generation - so a phone that has not adopted the new one publishes under the old one (every document
    // refused on the generation) and cannot see the snapshot it asked for. Adopt forwards, and only for the phone the
    // control names. Re-read after the write: the publish below reads the local row, not this variable.
    let adopted = afterPairing;
    const ctlNow = await contain('bootstrap-generation', () => readControl(ctx.client), null);
    if (ctlNow && ctlNow.phoneUid === ctx.deviceUid && ctlNow.generation > afterPairing.generation) {
      await db.run("UPDATE sync_bootstrap SET state = 'bootstrapping', detail = NULL, generation = ? WHERE id = 1", ctlNow.generation);
      await db.run('DELETE FROM sync_bootstrap_chunk WHERE generation <> ?', ctlNow.generation).catch(() => undefined);
      await putSetting(db, 'sync_bootstrap_chunks_done', '0').catch(() => undefined);
      adopted = await localBootstrap(db).catch(() => afterPairing);
    }
    if (afterPairing.state === 'bootstrapping' && /^waiting-(phone|local)-changes$/.test(afterPairing.detail ?? '')) {
      const sent = await contain('publish', () => publishPending(db, ctx, adopted.generation, 8000, failed), 0);
      steadyPublishDone = true; preSent = sent;
      if (sent > 0) await recordHeartbeat(db, ctx.client, ctx.role, Date.now(), ctx.headlineFigures).catch(() => undefined);
      // Previously-verified phone: still drain/ack steady changes this tick.
      if (!verifiedBefore) return summary({ sent, state: afterPairing.state, detail: afterPairing.detail });
    } else if (afterPairing.state === 'bootstrapping' || afterPairing.state === 'verifying' || afterPairing.state === 'verify-failed') {
      try {
        const progress = await downloadBootstrap(db, ctx.client, ctx.deviceUid);
        if (progress.state !== 'verified' && !verifiedBefore) return summary({ state: progress.state, detail: progress.detail });
        // verifiedBefore + wedged/waiting snapshot: fall through to steady drain/ack
      } catch (e) {
        // The computer cleared this phone's authorisation underneath the transfer (owner pressed
        // «ربط موبايل جديد» on the PC while an adopted bootstrap was still arriving): chunk reads
        // 403. That is not an expired Google session and must not surface as one. If a newer
        // approval already landed, take it and download under the new generation (partial
        // snapshot data restarts cleanly there); otherwise park in pairing awaiting the code.
        if (!(e instanceof Error) || !/403|PERMISSION_DENIED/.test(e.message)) {
          errors.push(`bootstrap-download: ${e instanceof Error ? e.message : String(e)}`);
          await setReconcileState(db, 'error').catch(() => undefined);
          if (!verifiedBefore) {
            const fresh = await localBootstrap(db).catch(() => afterPairing);
            return summary({ state: fresh.state, detail: fresh.detail });
          }
          // previously verified: steady drain/ack below still runs this tick
        } else {
        const approved = await pollPairingApproval(db, ctx.client, ctx.deviceUid).catch(() => false);
        if (approved) {
          const progress = await contain('bootstrap-download', () => downloadBootstrap(db, ctx.client, ctx.deviceUid), null);
          if (progress && progress.state !== 'verified' && !verifiedBefore) return summary({ state: progress.state, detail: progress.detail });
        } else {
          await noteAuthorisationCleared(db);
          return summary({ state: 'pairing', detail: 'awaiting-approval' });
        }
        }
      }
    }
  }

  let control: ControlState | null = null;
  try {
    control = await readControl(ctx.client);
  } catch (e) {
    // The rules refuse even reading the control record: this installation is not the authorised one.
    if (e instanceof Error && /403|PERMISSION_DENIED/.test(e.message)) {
      await db.run("UPDATE sync_bootstrap SET state = 'fenced', detail = 'not-authorised' WHERE id = 1");
      return summary({ state: 'fenced', detail: 'not-authorised' });
    }
    // Any other control-read failure must not block the queue: with pairing
    // evidence already stored locally, publish/drain under the known
    // generation and peer journal; the rules still fence a wrong writer and
    // that denial surfaces in `failed`. No evidence = nothing to publish to.
    errors.push(`read-control: ${e instanceof Error ? e.message : String(e)}`);
    const here = await localBootstrap(db).catch(() => local);
    if (!here.generation || !here.peer_instance
        || !['verified', 'bootstrapping', 'verifying'].includes(here.state)) {
      return summary({ state: here.state, detail: here.detail });
    }
    control = {
      protocol: 2, generation: here.generation,
      pcUid: ctx.role === 'pc' ? ctx.deviceUid : (here.peer_uid ?? ''),
      pcInstance: ctx.role === 'pc' ? await ensureInstance(db) : here.peer_instance,
      phoneUid: ctx.role === 'android' ? ctx.deviceUid : (here.peer_uid ?? ''),
      phoneInstance: ctx.role === 'android' ? await ensureInstance(db) : here.peer_instance,
      phoneState: here.state === 'verified' ? 'verified' : 'bootstrapping',
      pairingCodeHash: '', pairingExpiresAt: '', recoveryHash: '', updatedAt: '',
    };
  }
  if (!control) return summary({ state: 'unpaired', detail: 'no-control' });

  const mine = ctx.role === 'pc' ? control.pcUid : control.phoneUid;
  if (mine !== ctx.deviceUid) {
    await db.run("UPDATE sync_bootstrap SET state = 'fenced', detail = 'not-authorised', generation = ? WHERE id = 1", control.generation);
    return summary({ state: 'fenced', detail: 'not-authorised' });
  }
  await db.run('UPDATE sync_bootstrap SET generation = ? WHERE id = 1', control.generation);
  if (ctx.role === 'android' && (control.phoneState === 'pairing' || control.phoneState === 'none')) {
    await noteAuthorisationCleared(db).catch(() => undefined);
    return summary({ state: 'pairing', detail: 'awaiting-approval' });
  }
  if (ctx.role === 'android' && local.state === 'verified' && control.phoneState === 'bootstrapping') {
    // Reconcile snapshot for a verified phone: adopt it here (the one control
    // read above), deferring inside downloadBootstrap while phone work is
    // unacked. Without this the verified phone never downloads it.
    const verifiedGen = Number((await db.get<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'sync_bootstrap_verified_generation'").catch(() => null))?.value ?? 0) || 0;
    if (verifiedGen !== control.generation) {
      await db.run("UPDATE sync_bootstrap SET state = 'bootstrapping', generation = ?, peer_uid = ?, peer_instance = ? WHERE id = 1",
        control.generation, control.pcUid, control.pcInstance);
      const progress = await contain('bootstrap-download', () => downloadBootstrap(db, ctx.client, ctx.deviceUid), null);
      // Wedged/waiting reconcile snapshot never blocks steady drain/ack below.
      if (progress && progress.state === 'verified') { /* verified: steady continues */ }
    }
  }

  // A rotated journal instance (restore/reinstall on the same identity) is a new epoch: sequence numbers restart,
  // so the generation increments and the phone pairs again instead of reading a journal that no longer means
  // what its cursor thinks. The computer writes this itself; a rotated phone is simply fenced until re-pairing.
  const myInstance = await ensureInstance(db);
  if (ctx.role === 'pc' && control.pcInstance !== myInstance) {
    const { writeControlEpoch } = await import('./protocol');
    control = await contain('bootstrap-epoch', () => writeControlEpoch(db, ctx.client, control!, myInstance), control);
  }
  if (ctx.role === 'android' && control.phoneInstance !== myInstance) {
    await db.run("UPDATE sync_bootstrap SET state = 'fenced', detail = 'instance-rotated' WHERE id = 1");
    return summary({ state: 'fenced', detail: 'instance-rotated' });
  }

  if (ctx.role === 'pc') {
    if (control.phoneState === 'pairing') {
      const outcome = await contain('bootstrap-approve-pairing', () => approvePairingIfAny(db, ctx.client), 'none' as const);
      if (outcome === 'approved') {
        const fresh = await contain('bootstrap-read-control', () => readControl(ctx.client), null);
        if (fresh) control = fresh;
      }
    }
    if (control.phoneState === 'bootstrapping') {
      // A phone that has work of its own can never be locked out by a reconcile. The rules refuse phone writes while
      // the control says bootstrapping unless the phone has acked THIS generation, and the phone will not ack a
      // snapshot while it still holds work it could not publish. That is a circular wait — the computer waits for the
      // phone's snapshot ack, the phone waits to be allowed to publish — and it is what kept the supplier invoice off
      // the computer while both cards said «جارٍ المزامنة». Reopen verified sync at the same generation so the work can
      // travel; the reconcile stays visible as waiting and is redone with that work included once the queue is empty.
      await refreshPeerPresence(db, ctx.client, ctx.role, control.phoneInstance, Date.now(), true).catch(() => null);
      const phoneWork = Number((await db.get<{ value: string }>(
        'SELECT value FROM settings WHERE key = ?', PEER_OWING_KEYS.pending).catch(() => null))?.value ?? 0);
      let reopened = false;
      if (phoneWork > 0) {
        reopened = await contain('reconcile-reopen', async () => {
          control = { ...control!, phoneState: 'verified' };
          await writeControl(ctx.client, control);
          await db.run("UPDATE sync_bootstrap SET state = 'verified', detail = 'owing-reconcile' WHERE id = 1");
          await setReconcileState(db, 'waiting');
          await db.run("DELETE FROM settings WHERE key IN ('sync_owing_reconcile_at','sync_owing_reconcile_pair')").catch(() => undefined);
          return true;
        }, false);
      }
      if (await contain('bootstrap-retry-request', () => handleBootstrapRetryRequest(db, ctx.client), false)) {
        const fresh = await contain('bootstrap-read-control', () => readControl(ctx.client), null);
        if (fresh) control = fresh;
      }
      // Reconcile must never overtake phone-origin steady-state work. Drain
      // the authorised phone journal first (including documents published
      // under the previous generation), ack what landed, and only then let
      // a snapshot stand. If anything landed after this snapshot was made,
      // publish a fresh generation containing it; the phone defers applying
      // until its own changes are acknowledged, so nothing is silently lost.
      const reconciling = (await localBootstrap(db)).detail === 'owing-reconcile';
      let drained = 0; let held = false;
      if (control.phoneUid && control.phoneInstance) {
        const ackRows: AckRow[] = [];
        const heldRows: Array<{ tbl: string; uid: string }> = [];
        let throughSeq = 0;
        for (;;) {
          const one = await contain('drain', () => applyRemote(db, ctx, 'android', control!.phoneInstance, control!.generation, control!.phoneUid), null);
          if (!one) break;
          drained += one.read; ackRows.push(...one.ackRows); heldRows.push(...one.held);
          throughSeq = Math.max(throughSeq, one.throughSeq);
          const a = one.applied;
          if (a && ((a.waiting?.length ?? 0) || (a.rejected?.length ?? 0) || a.deferred.length || a.conflicts.length)) held = true;
          if (one.read === 0 || held) break;
        }
        if (drained > 0 || throughSeq > 0) {
          await contain('ack', () => writeAck(ctx.client, 'pc', control!.generation, control!.phoneInstance, throughSeq, ackRows, heldRows), undefined);
        }
      }
      const manifest = await contain('bootstrap-manifest', () => readManifest(ctx.client, control!.generation), null);
      if (!manifest) {
        // A publish that does not stand used to be retried on every tick, and each retry rewrites the whole snapshot —
        // the one thing here that can spend a day's write allowance in an hour. One a minute, then doubling.
        const due = Number(await setting(db, BOOTSTRAP_PUBLISH_AT_KEY).catch(() => null) ?? 0);
        const tries = Number(await setting(db, BOOTSTRAP_PUBLISH_TRIES_KEY).catch(() => null) ?? 0);
        const wait = Math.min(10 * 60_000, 60_000 * 2 ** Math.min(4, Math.max(0, tries)));
        if (!due || Date.now() - due >= wait) {
          await putSetting(db, BOOTSTRAP_PUBLISH_AT_KEY, String(Date.now())).catch(() => undefined);
          await putSetting(db, BOOTSTRAP_PUBLISH_TRIES_KEY, String(tries + 1)).catch(() => undefined);
          await contain('bootstrap-publish', () => publishBootstrap(db, ctx.client, control!.generation, control!.phoneInstance), null);
        }
      } else {
        await contain('bootstrap-ack-check', () => checkBootstrapAck(db, ctx.client), undefined);
      }
      await contain('bootstrap-progress', () => refreshPhoneProgress(db, ctx.client, control!.generation), undefined);
      const fresh = await contain('bootstrap-read-control', () => readControl(ctx.client), null);
      if (fresh) control = fresh;
      if (!reopened && reconciling && drained > 0 && !held) {
        const generation = control.generation + 1;
        control = { ...control, generation, phoneState: 'bootstrapping' };
        await contain('reconcile-republish', async () => {
          await writeControl(ctx.client, control!);
          await db.run("UPDATE sync_bootstrap SET state = 'bootstrapping', generation = ?, detail = 'owing-reconcile' WHERE id = 1", generation);
          await setReconcileState(db, 'running');
          await publishBootstrap(db, ctx.client, generation, control!.phoneInstance);
        }, undefined);
      } else if (!reopened && reconciling && held) {
        await setReconcileState(db, 'waiting');
      } else if (!reopened && reconciling && drained === 0) {
        // Published work is drained. Anything the phone still reports pending
        // is unsent, and the rules rightly refuse phone writes while
        // bootstrapping: reopen verified sync (same generation) so it can
        // publish, then reconcile again once acknowledged. Visible waiting,
        // never a snapshot over unsent work.
        await refreshPeerPresence(db, ctx.client, ctx.role, control.phoneInstance, Date.now(), true).catch(() => null);
        const peerPending = Number((await db.get<{ value: string }>(
          'SELECT value FROM settings WHERE key = ?', PEER_OWING_KEYS.pending).catch(() => null))?.value ?? 0);
        if (peerPending > 0 && control.phoneState === 'bootstrapping') {
          await contain('reconcile-reopen', async () => {
            control = { ...control!, phoneState: 'verified' };
            await writeControl(ctx.client, control);
            await db.run("UPDATE sync_bootstrap SET state = 'verified', detail = 'owing-reconcile' WHERE id = 1");
            await setReconcileState(db, 'waiting');
            await db.run("DELETE FROM settings WHERE key IN ('sync_owing_reconcile_at','sync_owing_reconcile_pair')").catch(() => undefined);
          }, undefined);
        }
      }
    }
  }

  const peer: DeviceRole = ctx.role === 'pc' ? 'android' : 'pc';
  const peerInstance = ctx.role === 'pc' ? control.phoneInstance : control.pcInstance;
  const peerUid = ctx.role === 'pc' ? control.phoneUid : control.pcUid;
  const peerReady = ctx.role === 'android' || control.phoneState === 'verified';

  const ackAdvanced = await advanceBaselinesFromAck(db, ctx.client, ctx.role).catch(() => 0);

  if (ctx.role === 'pc') {
    const repairedPc = await resendTrapped(db).catch(() => 0);
    if (repairedPc > 0) await recordHeartbeat(db, ctx.client, ctx.role, Date.now(), ctx.headlineFigures).catch(() => undefined);
  }

  let sent = preSent;
  const budget = Date.now() + 15_000;
  for (; !steadyPublishDone;) {
    const before = failed.length;
    const n = await contain('publish', () => publishPending(db, ctx, control!.generation, 6000, failed), 0);
    sent += n;
    if (n === 0 || failed.length > before || Date.now() > budget) break;
  }

  let read = 0;
  let ackedPeer = 0;
  let applied: MergeResult | null = null;
  if (peerReady && peerInstance) {
    const outbox = await readAckOutbox(db, peer);
    const ackRows: AckRow[] = [...outbox.rows];
    let throughSeq = outbox.throughSeq;
    // Listener live = peer changes arrive by push and ack via the outbox.
    // A REST drain query (minimum one billed read, even empty) runs only as
    // a rare safety net, or whenever the listener is not live.
    const lastDrainAt = Number((await db.get<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'sync_last_rest_drain_at'").catch(() => null))?.value ?? 0) || 0;
    const peerPendingNow = Number((await db.get<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'sync_peer_pending'").catch(() => null))?.value ?? 0);
    const heldNow = Number((await db.get<{ n: number }>(
      'SELECT (SELECT COUNT(*) FROM sync_waiting) + (SELECT COUNT(*) FROM sync_deferred) AS n').catch(() => null))?.n ?? 0);
    // Interval-gated REST drain: listener live = 10min safety net (push
    // carries changes); listener dead = this work-triggered tick drains.
    // Frequency is bounded by the coalescing scheduler, idle gate and
    // failure backoff — not by delaying catch-up inside the exchange.
    const drainDue = !ctx.listenerLive || peerPendingNow > 0 || heldNow > 0 || Date.now() - lastDrainAt > 600_000;
    if (drainDue) {
      await db.run(`INSERT INTO settings (key, value) VALUES ('sync_last_rest_drain_at', ?)
                    ON CONFLICT(key) DO UPDATE SET value = excluded.value`, String(Date.now())).catch(() => undefined);
      for (;;) {
        const one = await contain('drain', () => applyRemote(db, ctx, peer, peerInstance, control!.generation, peerUid), null);
        if (!one) break;
        read += one.read;
        ackRows.push(...one.ackRows);
        throughSeq = Math.max(throughSeq, one.throughSeq);
        if (one.applied) {
          if (!applied) applied = one.applied;
          else mergeInto(applied, one.applied);
        }
        if (one.read === 0 || Date.now() > budget) break;
      }
    }
    if (drainDue) {
      await db.run(`INSERT INTO settings (key, value) VALUES ('sync_last_rest_drain_read', ?)
                    ON CONFLICT(key) DO UPDATE SET value = excluded.value`, String(read)).catch(() => undefined);
    }
    const heldAfter = Number((await db.get<{ n: number }>(
      'SELECT (SELECT COUNT(*) FROM sync_waiting) + (SELECT COUNT(*) FROM sync_deferred) AS n').catch(() => null))?.n ?? 0);
    if (heldAfter > 0) {
      // Older builds may have parked work behind a parent or a question. Retry a
      // bounded slice each tick; untouched rows remain in their tables for the next pass.
      let retryBudget = 20;
      const deferredRows = await db.all<{ id: number; parent_tbl: string; parent_local_id: number }>(
        'SELECT id, parent_tbl, parent_local_id FROM sync_deferred ORDER BY id LIMIT ?', retryBudget).catch(() => []);
      const byParent = new Map<string, { parent_tbl: string; parent_local_id: number; ids: number[] }>();
      for (const row of deferredRows) {
        const key = `${row.parent_tbl}:${row.parent_local_id}`;
        const group = byParent.get(key) ?? { parent_tbl: row.parent_tbl, parent_local_id: row.parent_local_id, ids: [] };
        group.ids.push(row.id);
        byParent.set(key, group);
      }
      for (const parent of byParent.values()) {
        const selected = parent.ids.slice(0, retryBudget);
        if (!selected.length) break;
        const drained = await drainDeferred(db, parent.parent_tbl, parent.parent_local_id, selected).catch(() => null);
        retryBudget -= selected.length;
        if (drained) { if (!applied) applied = drained; else mergeInto(applied, drained); }
      }
      const waitingBefore = retryBudget > 0
        ? await db.all<{ tbl: string; remote_id: number; row: string }>(
          'SELECT tbl, remote_id, row FROM sync_waiting ORDER BY id LIMIT ?', retryBudget).catch(() => [])
        : [];
      const retry = waitingBefore.length
        ? await applyMergeBundle(db, { from: peer, rows: {}, waitingLimit: waitingBefore.length }).catch(() => null)
        : null;
      if (retry) {
        if (!applied) applied = retry; else mergeInto(applied, retry);
        const stillRows = await db.all<{ tbl: string; remote_id: number }>(
          `SELECT tbl, remote_id FROM sync_waiting WHERE ${waitingBefore.map(() => '(tbl = ? AND remote_id = ?)').join(' OR ')}`,
          ...waitingBefore.flatMap((w) => [w.tbl, w.remote_id])).catch(() => []);
        const stillWaiting = new Set(stillRows.map((w) => `${w.tbl}:${w.remote_id}`));
        for (const w of waitingBefore) {
          try {
            const row = JSON.parse(w.row) as Record<string, unknown>;
            const uid = typeof row.__uid === 'string' ? row.__uid : '';
            const seq = Number(row.__seq ?? 0);
            // Waiting rows retain their merge meta; ack only rows from this batch that left the waiting table.
            if (uid && seq && !stillWaiting.has(`${w.tbl}:${w.remote_id}`)) ackRows.push({ tbl: w.tbl, uid, seq });
          } catch { /* held row remains for next exchange */ }
        }
      }
    }
    ackedPeer = ackRows.length;
    if (ctx.role === 'android' && control.phoneState === 'bootstrapping' && (ackRows.length || throughSeq > 0)) {
      // Rules refuse phone ack writes while bootstrapping (no snapshot ack
      // yet): queue in the outbox for the verified tick instead of a 403
      // failure on every drain.
      await queueAckOutbox(db, peer, throughSeq, ackRows).catch(() => undefined);
      ackedPeer = 0;
    } else if (read > 0 || ackRows.length || outbox.throughSeq > 0) {
      const acked = await contain('ack', () => writeAck(ctx.client, ctx.role, control!.generation, peerInstance, throughSeq, ackRows).then(() => true), false);
      if (acked) await clearAckOutbox(db, peer, outbox.throughSeq);
      else ackedPeer = 0;
    }
  }

  if (ctx.role === 'pc') await pruneQueue(db, ctx.client, control).catch(() => 0);
  // Owing anti-entropy: settled verified exchange, yet the debtor lists differ
  // (bootstrap-era residue / a change that never landed) — publish a fresh
  // snapshot generation from the reference; the phone adopts it automatically.
  if (ctx.role === 'pc' && control.phoneState === 'verified') {
    // Force one fresh peer-heartbeat read whenever the stored fingerprint is
    // missing, stale-pending, or already differs: the bounded 15s read must
    // not be the reason a known mismatch waits. Then reconcile on this same
    // tick even if it sent/read — decideReconcile re-checks both queues.
    const peerDigest = await db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', PEER_OWING_KEYS.digest)
      .then((row) => row?.value ?? null).catch(() => null);
    const peerPending = await db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', PEER_OWING_KEYS.pending)
      .then((row) => row?.value ?? null).catch(() => null);
    const mine = await syncDigest(db).catch(() => owingDigest([]));
    let presence = await storedPeerPresence(db).catch(() => null);
    if (!peerDigest || peerPending === null || peerPending === '' || Number(peerPending) > 0 || peerDigest !== mine) {
      presence = await refreshPeerPresence(db, ctx.client, ctx.role, control.phoneInstance, Date.now(), true)
        .catch(() => presence);
    }
    await contain('reconcile-owing', () => maybeReconcileOwing(db, ctx.client, control!, presence?.peerOnline ?? null), false);
    await recordHeartbeat(db, ctx.client, ctx.role, Date.now(), ctx.headlineFigures).catch(() => undefined);
  }

  const after = await localBootstrap(db);
  const sum = (m: Record<string, number> | undefined): number => Object.values(m ?? {}).reduce((s, n) => s + n, 0);
  const received = sum(applied?.inserted) + sum(applied?.updated);
  // «آخر مزامنة» is a successful actual exchange/ack with the peer only:
  // publishing while peer offline, a local cycle, or an attempt never counts.
  if (read > 0 || ackedPeer > 0 || ackAdvanced > 0 || (local.state !== 'verified' && after.state === 'verified')) {
    await recordLastExchange(db).catch(() => undefined);
  }
  return {
    sent, received, acknowledged: ackAdvanced + ackedPeer, applied, read, failed, errors,
    state: after.state, detail: after.detail,
  };
}

/**
 * The old one-time queue seed is gone: filling an empty phone is the bootstrap's job, with a manifest and
 * verification, and seeding rows the computer received from elsewhere was exactly the gap that left phones empty.
 * Kept as a no-op so older callers fail safe instead of publishing seed data.
 */
export async function seedQueueOnce(_db: ADb, _device: string): Promise<number> {
  return 0;
}

export { MERGE_ORDER };
