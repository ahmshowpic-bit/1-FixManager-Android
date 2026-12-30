/**
 * Protocol 2: who may write, how a new phone is paired, and how it receives the whole shop.
 *
 * The model, in plain terms:
 *  - The shop account (Google) names the shop. It can claim the shop once and recover it with the recovery code.
 *    It cannot write shop data.
 *  - Each installation has its own anonymous Firebase identity. The control record (shops/{shop}/control/state)
 *    names the ONE computer identity and the ONE phone identity allowed to write, with their journal instances
 *    and a generation that increments whenever authorisation changes. The Firestore rules enforce exactly that:
 *    an old installation, however it presents itself, is rejected by the rules, not by politeness.
 *  - Pairing needs a proof only the owner holds at that moment: a short-lived code shown on the computer and
 *    typed on the phone. The computer verifies it (hash, expiry, single use, attempt limit) and only then writes
 *    the phone's identity into the control record. Steady-state sync has no pairing steps.
 *  - First transfer: the computer stages a coherent snapshot at a journal cutoff (post-cutoff edits cannot leak
 *    in), publishes it in chunks with a manifest (per-table counts + canonical digests) written last, and the
 *    phone — read-only until then — applies chunk by chunk (interrupt/resume without duplication), verifies
 *    records, values, references and derived sums record by record, acks, and only then lifts the lock and takes
 *    post-cutoff changes. The phone's seed rows never publish and never overwrite the computer's data.
 *  - Recovery: a formatted computer signs in as the shop, presents the offline recovery code, and the rules
 *    themselves verify it against the stored hash while rotating authority to the new identity and fencing the
 *    old computer and phone. The presented code is burnt in the same write (the hash rotates), so the copy that
 *    lands in the document is worthless to anyone who reads it later.
 *
 * No Cloud Functions anywhere: identities + rules only, sized for the Spark plan (chunked snapshot, pruned queue).
 */
import type { ADb } from '../database/adb';
import { txFor } from '../database/adb';
import { pendingCount, withJournalPaused } from '../database/changeLog';
import {
  DERIVED, MERGE_ORDER, POLYMORPHIC, canonicalRow, canonicalTable, columnsOf, digestDatabase, foreignKeys, isContentColumn, referenceFailures,
  type MergeTable, type Row, type TableDigest,
} from './canonical';
import { snapshotOf, withBalanceGuardsLifted } from './merge';
import { ensureInstance, rotateInstance } from './instance';
import { createHash } from 'node:crypto';
import { sha256Hex } from './sha256';
import type { FirestoreClient } from './firestoreClient';
import { peerLastExchangeAt, sharedLastExchangeAt, peerSyncVersion, recordHeartbeat, storedBackupCoordination, storedPeerPresence, storedReconcileStatus } from './presence';
import { CHUNK_MAX_STORED_BYTES, CHUNK_PLAIN_TARGET_BYTES, CHUNK_RAW_TARGET_BYTES, SYNC_WIRE_VERSION, decodeChunkBody, encodeChunkBody, utf8Bytes } from './quota';
import type { BackupCoordinationState } from './backupCoordination';
import { PEER_OWING_KEYS, syncDigest } from './compare';

export type DeviceRole = 'pc' | 'android';
export type PhoneState = 'none' | 'pairing' | 'bootstrapping' | 'verified';
export type BootstrapState = 'unpaired' | 'pairing' | 'bootstrapping' | 'verifying' | 'verified' | 'verify-failed' | 'fenced';

export interface ControlState {
  protocol: number;
  generation: number;
  pcUid: string;
  pcInstance: string;
  phoneUid: string;
  phoneInstance: string;
  phoneState: PhoneState;
  pairingCodeHash: string;
  pairingExpiresAt: string;
  recoveryHash: string;
  updatedAt: string;
}

export interface BootstrapStatus {
  state: BootstrapState;
  generation: number;
  detail: string | null;
  chunksDone: number;
  chunksTotal: number;
  /** peer heartbeat last seen (server-stamped); progress activity is NOT presence */
  peerLastSeenAt?: string | null;
  /** true = peer heartbeat fresh, false = expired (peer closed/offline), null = never seen */
  peerOnline?: boolean | null;
  /** last successful actual exchange/ack with peer; attempts never advance it */
  lastExchangeAt?: string | null;
  /** the one time both devices show: the later of this device's last exchange and the peer's */
  sharedLastExchangeAt?: string | null;
  /** the PEER's own last successful exchange, from its presence document: with lastExchangeAt this makes one shared
   *  number both screens can show, instead of two local ones that never agree */
  peerLastExchangeAt?: string | null;
  /** transfer waiting on an offline peer: paused, not receiving; resumes by itself on return */
  transferPaused?: boolean;
  reconciling?: boolean;
  reconcileState?: string | null;
  /** Why it is in that state — «mismatch-waiting:30m», «publish-failed» — so the card can say it. */
  reconcileReason?: string | null;
  /** daily-backup coordination: who claimed/finished today's one copy */
  backup?: BackupCoordinationState;
  /** computer only: the pairing code currently on screen, while it is valid */
  pairingCode: string | null;
  pairingExpiresAt: string | null;
  /** shown once after claim/recovery, until the owner confirms he wrote it down */
  recoveryCodeOnce: string | null;
  /** phone only: this phone holds shop data of its own, so a first transfer would refuse (phone-has-data) */
  phoneHasData: boolean;
  everVerified?: boolean;
  /** phone only: the owner may confirm replacing this phone's shop data with the computer's snapshot */
  canReplace: boolean;
  /** phone only: visible-first transfer sections with done/current/pending, once a manifest is known */
  sections: BootstrapSectionProgress[];
  /** transfer in flight but no chunk/state progress for over 90s: the card says so and offers retry */
  stalled: boolean;
}

const quote = (s: string): string => `"${s.replace(/"/g, '""')}"`;
/** No chunk/state progress for this long while bootstrapping = stalled, said out loud on the card. */
export const STALL_MS = 60_000;
const PROGRESS_AT_KEY = 'sync_bootstrap_progress_at';
const PROGRESS_SIG_KEY = 'sync_bootstrap_progress_sig';
const nowIso = (): string => new Date().toISOString();

const setting = async (db: ADb, key: string): Promise<string | null> =>
  (await db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key))?.value ?? null;
const putSetting = async (db: ADb, key: string, value: string): Promise<void> => {
  await db.run(`INSERT INTO settings (key, value) VALUES (?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`, key, value);
};
const dropSetting = async (db: ADb, key: string): Promise<void> => { await db.run('DELETE FROM settings WHERE key = ?', key); };

/** Record transfer progress; the timestamp moves only when the signature changes, so a
 *  waiting-manifest loop cannot keep itself looking fresh forever. */
async function noteProgress(db: ADb, signature: string): Promise<void> {
  if ((await setting(db, PROGRESS_SIG_KEY)) === signature) return;
  await putSetting(db, PROGRESS_SIG_KEY, signature);
  await putSetting(db, PROGRESS_AT_KEY, nowIso());
}
/** Drop a previous generation's progress so no card renders it beside a new state. */
export async function clearTransferProgress(db: ADb): Promise<void> {
  for (const key of ['sync_bootstrap_sections', 'sync_bootstrap_applied_rows',
    'sync_bootstrap_chunks_total', PROGRESS_SIG_KEY]) await dropSetting(db, key);
  await putSetting(db, PROGRESS_AT_KEY, nowIso());
}


const RETRY_PENDING_KEY = 'sync_bootstrap_retry_pending';
export interface BootstrapRetryPending { generation: number; nonce: string; at: string }

/** Owner rule: retry cancels ALL completed/partial bootstrap work and starts clean.
 *  Staged rows, chunk markers, section progress and totals from the cancelled attempt
 *  are discarded, so no card can keep showing the old 100% beside empty live data. */
export async function discardBootstrapWork(db: ADb): Promise<void> {
  // Preserve provenance before deleting markers: partial live rows that came from a
  // PC snapshot must still be recognised as snapshot-derived on the fresh generation,
  // or the clean retry would refuse phone-has-data and ask replace again.
  if (await snapshotDerivedOnly(db).catch(() => false)) {
    await putSetting(db, 'sync_bootstrap_snapshot_derived', '1');
  }
  await txFor(db).run(async () => {
    await db.run('DELETE FROM sync_bootstrap_stage').catch(() => undefined);
    await db.run('DELETE FROM sync_bootstrap_chunk').catch(() => undefined);
    await db.run("DELETE FROM settings WHERE key LIKE 'sync_bootstrap_auto_restarts_%'").catch(() => undefined);
  });
  await clearTransferProgress(db);
}

export async function pendingBootstrapRetry(db: ADb): Promise<BootstrapRetryPending | null> {
  try {
    const raw = await setting(db, RETRY_PENDING_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as BootstrapRetryPending;
    return parsed && Number(parsed.generation) > 0 && typeof parsed.nonce === 'string' ? parsed : null;
  } catch { return null; }
}
export async function clearPendingBootstrapRetry(db: ADb): Promise<void> {
  await dropSetting(db, RETRY_PENDING_KEY);
}

/**
 * Discard the current attempt and ask the computer for a FRESH generation/snapshot.
 * The request rides bootstrap/{generation}/meta/retry-request, which the published
 * rules already allow the authorised phone to write; the computer increments the
 * generation and republishes, and this phone adopts it with no code/replace prompt.
 * Caller must hold the sync-operation lock (exchange tick / manual retry wrapper).
 */
export async function requestBootstrapRetry(
  db: ADb, phoneClient: FirestoreClient, phoneUid: string,
): Promise<boolean> {
  const local = await localBootstrap(db);
  if (!local.generation || !['bootstrapping', 'verifying', 'verify-failed'].includes(local.state)) return false;
  if (local.detail === 'phone-has-data') return false;
  const existing = await pendingBootstrapRetry(db);
  const pending: BootstrapRetryPending = existing && existing.generation === local.generation
    ? existing
    : { generation: local.generation, nonce: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`, at: nowIso() };
  await putSetting(db, RETRY_PENDING_KEY, JSON.stringify(pending));
  await discardBootstrapWork(db);
  await setLocal(db, { state: 'bootstrapping', detail: 'retry-requested' });
  await phoneClient.patchDoc(`bootstrap/${local.generation}/meta/retry-request`, {
    generation: local.generation, phoneUid, nonce: pending.nonce, requestedAt: pending.at,
  }).catch(() => undefined); // pending locally; next tick re-sends until PC increments generation
  await writeBootstrapProgress(phoneClient, local.generation, phoneUid, 0, 0, [], 'retry-requested');
  return true;
}

/** Bounded stall: no recorded progress for STALL_MS while a transfer should be moving. */
export async function isBootstrapStalled(db: ADb): Promise<boolean> {
  const local = await localBootstrap(db);
  if (!local.generation || local.detail === 'phone-has-data' || local.detail === 'retry-requested'
    || local.detail === 'waiting-manifest' || local.detail === 'waiting-chunk') return false;
  if (!['bootstrapping', 'verifying', 'verify-failed'].includes(local.state)) return false;
  // A closed computer is a pause, not a stall: discarding staged work because the
  // owner shut the PC would restart the transfer from zero on every reopen.
  if ((await storedPeerPresence(db).catch(() => null))?.peerOnline === false) return false;
  const progressAt = await setting(db, PROGRESS_AT_KEY);
  return !!progressAt && Date.now() - Date.parse(progressAt) > STALL_MS;
}

/**
 * Computer side of a clean retry: a new nonce under the current generation means the
 * phone discarded that attempt. Increment the generation (same authorised phone, no
 * code), clear phone-confirmed progress, and publish a fresh snapshot. Idempotent:
 * the nonce is remembered, and once generation moves the old request is never read.
 */
export async function handleBootstrapRetryRequest(db: ADb, pcClient: FirestoreClient): Promise<boolean> {
  const control = await readControl(pcClient);
  if (!control || control.phoneState !== 'bootstrapping' || !control.phoneUid) return false;
  const doc = await pcClient.getDoc(`bootstrap/${control.generation}/meta/retry-request`).catch(() => null);
  if (!doc || Number(doc.fields.generation ?? 0) !== control.generation
    || String(doc.fields.phoneUid ?? '') !== control.phoneUid) return false;
  const nonce = String(doc.fields.nonce ?? '');
  if (!nonce || (await setting(db, 'sync_bootstrap_retry_handled_nonce')) === nonce) return false;
  await putSetting(db, 'sync_bootstrap_retry_handled_nonce', nonce);
  const generation = control.generation + 1;
  await writeControl(pcClient, { ...control, generation, phoneState: 'bootstrapping' });
  await setLocal(db, { state: 'bootstrapping', generation, detail: null });
  await clearTransferProgress(db);
  await putSetting(db, 'sync_bootstrap_chunks_done', '0');
  await publishBootstrap(db, pcClient, generation, control.phoneInstance);
  return true;
}

export const LAST_EXCHANGE_KEY = 'sync_last_exchange_at';
export async function recordLastExchange(db: ADb, at: string = nowIso()): Promise<void> { await putSetting(db, LAST_EXCHANGE_KEY, at); }
export async function lastExchangeAt(db: ADb): Promise<string | null> { return setting(db, LAST_EXCHANGE_KEY); }
export async function linkedShopId(db: ADb): Promise<string | null> {
  return await setting(db, 'sync_shop_id');
}
export async function linkShop(db: ADb, shopId: string): Promise<void> {
  await putSetting(db, 'sync_shop_id', shopId);
  await db.run('UPDATE sync_bootstrap SET shop_id = ?, at = ? WHERE id = 1', shopId, nowIso());
}

interface LocalRow {
  state: BootstrapState; generation: number; shop_id: string | null; device_uid: string | null;
  peer_uid: string | null; peer_instance: string | null; cutoff_seq: number | null;
  manifest_digest: string | null; detail: string | null;
}
export async function localBootstrap(db: ADb): Promise<LocalRow> {
  const row = await db.get<LocalRow>('SELECT state, generation, shop_id, device_uid, peer_uid, peer_instance, cutoff_seq, manifest_digest, detail FROM sync_bootstrap WHERE id = 1');
  return row ?? { state: 'unpaired', generation: 0, shop_id: null, device_uid: null, peer_uid: null, peer_instance: null, cutoff_seq: null, manifest_digest: null, detail: null };
}
/**
 * An update/kill mid-apply leaves state 'verifying' with an applying:/verifying: stage
 * detail, and the apply transaction rolled back by SQLite itself. On restart clear the
 * stale stage so the next exchange simply re-applies the intact staged batch (or, if the
 * transaction had in fact committed, the staged-count check clean-restarts) — automatically,
 * no dead-end screen, no code, no replace confirmation. Live v86.
 */
export async function recoverInterruptedApply(db: ADb): Promise<boolean> {
  try {
    const local = await localBootstrap(db);
    if (local.state !== 'verifying' || !/^(applying|verifying):/.test(local.detail ?? '')) return false;
    await setLocal(db, { detail: null });
    return true;
  } catch { return false; }
}

async function setLocal(db: ADb, patch: Partial<LocalRow>): Promise<void> {
  const cols = Object.keys(patch);
  if (!cols.length) return;
  await db.run(`UPDATE sync_bootstrap SET ${cols.map((c) => `${c} = ?`).join(', ')}, at = ? WHERE id = 1`,
    ...cols.map((c) => (patch as Record<string, unknown>)[c] as never), nowIso());
}

/**
 * One sync operation at a time on this device: an exchange tick and the owner-confirmed
 * replace must never interleave. Live v82 loop: a tick that had read the pre-replace data
 * wrote verify-failed/phone-has-data back AFTER the wipe, so the same replace message
 * returned over an empty phone. Serialising both ends that race at its root.
 */
let syncOperation: Promise<unknown> = Promise.resolve();
export function withSyncOperationLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = syncOperation.then(fn, fn);
  syncOperation = run.catch(() => undefined);
  return run;
}

/**
 * Single-flight coalescing for exchange ticks: one run in flight, at most
 * ONE queued rerun shared by every caller who arrives during it. The old
 * unbounded FIFO let 5s ticks stack behind a slow exchange and then run
 * back-to-back forever, burning quota (presence/ack/control/changes reads
 * per queued tick) long after the work was done.
 */
const coalescedFlights = new Map<string, { current: Promise<unknown>; queued: Promise<unknown> | null }>();
export function withCoalescedSyncOperation<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const flight = coalescedFlights.get(key);
  if (!flight) {
    const current = withSyncOperationLock(fn);
    const entry = { current: current as Promise<unknown>, queued: null as Promise<unknown> | null };
    coalescedFlights.set(key, entry);
    void current.catch(() => undefined).finally(() => {
      if (coalescedFlights.get(key) === entry && !entry.queued) coalescedFlights.delete(key);
    });
    return current;
  }
  if (!flight.queued) {
    const queued = flight.current.catch(() => undefined).then(() => {
      flight.queued = null;
      const next = withSyncOperationLock(fn);
      flight.current = next as Promise<unknown>;
      void next.catch(() => undefined).finally(() => {
        if (coalescedFlights.get(key) === flight && !flight.queued) coalescedFlights.delete(key);
      });
      return next;
    });
    flight.queued = queued as Promise<unknown>;
  }
  return flight.queued as Promise<T>;
}

/**
 * A verify-failed/phone-has-data refusal over a seed-only phone is stale state (written by a
 * tick that raced the confirmed replace, or left by an older build): the data it refused is
 * already gone. Heal it to unpaired/replaced so the card never asks replace twice and the
 * next tick adopts the authorised bootstrap automatically. Genuine owner data is untouched.
 */
export async function healStaleReplaceRefusal(db: ADb): Promise<boolean> {
  const local = await localBootstrap(db);
  if (local.state !== 'verify-failed' || local.detail !== 'phone-has-data') return false;
  if (!(await isSeedOnly(db).catch(() => false))) return false;
  await setLocal(db, { state: 'unpaired', generation: 0, detail: 'replaced' });
  return true;
}

export async function bootstrapStatus(db: ADb, role: DeviceRole): Promise<BootstrapStatus> {
  if (role === 'android') await healStaleReplaceRefusal(db).catch(() => false);
  const local = await localBootstrap(db);
  const appliedChunks = local.generation
    ? (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_bootstrap_chunk WHERE generation = ?', local.generation))?.n ?? 0
    : 0;
  // One source of truth: on the computer chunksDone is what the PHONE confirmed it
  // received (meta/progress, mirrored by refreshPhoneProgress), not what was uploaded.
  const chunksDone = role === 'pc'
    ? Number(await setting(db, 'sync_bootstrap_chunks_done') ?? 0) || 0
    : appliedChunks;
  const chunksTotal = Number(await setting(db, 'sync_bootstrap_chunks_total') ?? 0) || 0;
  const pairingCode = role === 'pc' ? await setting(db, 'sync_pairing_code') : null;
  const pairingExpiresAt = role === 'pc' ? await setting(db, 'sync_pairing_expires') : null;
  const valid = pairingCode && pairingExpiresAt && pairingExpiresAt > nowIso();
  // One number both screens can show: his requirement «وقت واحد لآخر تبادل ناجح على الجهازين».
  // Each side reads the other's copy off the presence document it already writes, so no extra write and no extra quota.
  const ownExchangeAt = await lastExchangeAt(db);
  const peerExchangeAt = await peerLastExchangeAt(db).catch(() => null);
  const phoneHasData = role === 'android' ? !(await isSeedOnly(db).catch(() => true)) : false;
  // Replace is offered only before pairing starts or after a refusal — never while a transfer is
  // in flight, and never for partial snapshot data (that restarts cleanly on the next pairing;
  // offering replace there is what looped the owner through replace -> partial -> replace).
  const snapshotPartial = role === 'android' && phoneHasData
    ? await snapshotDerivedOnly(db).catch(() => false)
    : false;
  const progressAt = await setting(db, PROGRESS_AT_KEY);
  const presence = await storedPeerPresence(db).catch(() => ({ peerOnline: null, peerLastSeenAt: null }));
  // Paused = waiting on a peer whose heartbeat expired. Chunks already in the
  // cloud still download and a staged batch still applies/verifies locally, so
  // only the states that genuinely need the computer read as paused.
  const transferPaused = presence.peerOnline === false && (
    local.state === 'pairing'
    || (role === 'pc' && local.state === 'bootstrapping')
    || (local.state === 'bootstrapping' && (chunksTotal === 0
      || ['waiting-manifest', 'waiting-chunk', 'retry-requested', 'awaiting-approval'].includes(local.detail ?? '')))
    || local.state === 'verify-failed');
  const stalled = !transferPaused && presence.peerOnline !== false
    && (local.state === 'bootstrapping' || local.state === 'verifying')
    && !!progressAt && Date.now() - Date.parse(progressAt) > STALL_MS;
  return {
    state: local.state, generation: local.generation, detail: local.detail,
    chunksDone, chunksTotal, stalled, peerLastSeenAt: presence.peerLastSeenAt,
    peerLastExchangeAt: peerExchangeAt,
    peerOnline: presence.peerOnline, transferPaused, lastExchangeAt: ownExchangeAt,
    sharedLastExchangeAt: sharedLastExchangeAt(ownExchangeAt, peerExchangeAt),
    ...(await storedReconcileStatus(db, role).catch(() => ({ reconciling: false, reconcileState: null, reconcileReason: null }))),
    backup: await storedBackupCoordination(db).catch(() => undefined),
    pairingCode: valid ? pairingCode : null,
    pairingExpiresAt: valid ? pairingExpiresAt : null,
    recoveryCodeOnce: await setting(db, 'sync_recovery_once'),
    phoneHasData, everVerified: (Number(await setting(db, 'sync_bootstrap_verified_generation') ?? 0) || 0) > 0,
    canReplace: phoneHasData && !snapshotPartial
      && ['unpaired', 'verify-failed', 'fenced'].includes(local.state)
      && replaceAllowed(local.state, chunksDone),
    // Section progress belongs to a transfer in flight only. Rendering a previous
    // generation's sections beside a verify-failed refusal is the flip-flop the owner
    // saw live (receiving… / phone-has-data, alternating on every poll).
    sections: (local.state === 'bootstrapping' || local.state === 'verifying' || local.state === 'verified')
      ? await storedSectionProgress(db) : [],
  };
}

/**
 * Replace is a pre-pairing reset, never a mid-sync wipe: a verified phone (active sync) and a transfer
 * already applying chunks are refused. Unpaired, pairing, fenced and verify-failed (including
 * phone-has-data) phones may be reset to empty and pair again as a fresh phone.
 */
export function replaceAllowed(state: BootstrapState, chunksDone: number): boolean {
  if (state === 'verified') return false;
  if ((state === 'bootstrapping' || state === 'verifying') && chunksDone > 0) return false;
  return true;
}

/**
 * A transfer the phone has already finished must not pin the computer in «bootstrapping» for ever.
 *
 * The phone marks the pairing verified in the control record the moment it applies the snapshot, and the computer's ack
 * document may be swept by its own prune before the computer reads it. When the control record says the phone is verified
 * at this generation, the transfer is done from the phone's side: the computer adopts it instead of waiting for an ack that
 * will never be written again. Without this, a stranded «bootstrapping» also stops the reconcile pass (it only runs on a
 * verified device) and makes every exchange take the transfer path, which moves nothing.
 */
export async function adoptVerifiedBootstrap(db: ADb, pcClient: FirestoreClient): Promise<boolean> {
  const local = await localBootstrap(db);
  if (local.state !== 'bootstrapping' && local.state !== 'verifying') return false;
  const control = await readControl(pcClient).catch(() => null);
  if (!control || control.phoneState !== 'verified') return false;
  if (Number(control.generation) !== Number(local.generation)) return false;
  await setLocal(db, { state: 'verified', detail: null });
  // No transfer is running any more, so the per-section bar must go with it: it was the phone's download progress mirrored
  // onto this device, and left behind it says «الرئيسية والدرج والأرباح — جارٍ الآن» for ever while the phone's own screen
  // says every section finished. Two screens disagreeing about reality is worse than one bar that is simply absent.
  await dropSetting(db, SECTIONS_KEY).catch(() => undefined);
  await putSetting(db, CHUNKS_DONE_KEY, '0').catch(() => undefined);
  await dropSetting(db, 'sync_bootstrap_chunks_total').catch(() => undefined);
  return true;
}

/** The owner wrote the recovery code down: stop showing it. */
export async function confirmRecoverySaved(db: ADb): Promise<void> {
  await dropSetting(db, 'sync_recovery_once');
}

function randomCode(groups: number, groupLen: number): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // no look-alikes: it is copied by hand, offline
  const bytes = new Uint8Array(groups * groupLen);
  globalThis.crypto.getRandomValues(bytes);
  const chars = [...bytes].map((b) => alphabet[b % alphabet.length]);
  return Array.from({ length: groups }, (_, i) => chars.slice(i * groupLen, (i + 1) * groupLen).join('')).join('-');
}
const normaliseRecovery = (code: string): string => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

export async function readControl(client: FirestoreClient): Promise<ControlState | null> {
  const doc = await client.getDoc('control/state');
  if (!doc) return null;
  const f = doc.fields;
  return {
    protocol: Number(f.protocol ?? 0), generation: Number(f.generation ?? 0),
    pcUid: String(f.pcUid ?? ''), pcInstance: String(f.pcInstance ?? ''),
    phoneUid: String(f.phoneUid ?? ''), phoneInstance: String(f.phoneInstance ?? ''),
    phoneState: (String(f.phoneState ?? 'none') as PhoneState),
    pairingCodeHash: String(f.pairingCodeHash ?? ''), pairingExpiresAt: String(f.pairingExpiresAt ?? ''),
    recoveryHash: String(f.recoveryHash ?? ''), updatedAt: String(f.updatedAt ?? ''),
  };
}

export async function writeControl(client: FirestoreClient, control: ControlState, recoveryProof = ''): Promise<void> {
  await client.patchDoc('control/state', {
    protocol: control.protocol, generation: control.generation,
    pcUid: control.pcUid, pcInstance: control.pcInstance,
    phoneUid: control.phoneUid, phoneInstance: control.phoneInstance, phoneState: control.phoneState,
    pairingCodeHash: control.pairingCodeHash, pairingExpiresAt: control.pairingExpiresAt,
    recoveryHash: control.recoveryHash, recoveryProof, updatedAt: nowIso(),
  });
}

/**
 * The computer claims the shop (first link), or recognises itself in an existing control record. `shopClient`
 * speaks as the Google account; `deviceUid` is this installation's identity. If another computer identity holds
 * the shop, this device is fenced until the owner recovers with the offline code.
 */
export async function claimShop(
  db: ADb, shopClient: FirestoreClient, deviceUid: string,
): Promise<{ state: BootstrapState; generation: number; recoveryCodeOnce: string | null }> {
  const instance = await ensureInstance(db);
  const existing = await readControl(shopClient);
  if (!existing) {
    const recoveryCode = randomCode(4, 4);
    const control: ControlState = {
      protocol: 2, generation: 1, pcUid: deviceUid, pcInstance: instance,
      phoneUid: '', phoneInstance: '', phoneState: 'none',
      pairingCodeHash: '', pairingExpiresAt: '',
      recoveryHash: sha256Hex(normaliseRecovery(recoveryCode)), updatedAt: nowIso(),
    };
    await writeControl(shopClient, control);
    await putSetting(db, 'sync_recovery_once', recoveryCode);
    await setLocal(db, { state: 'verified', generation: 1, device_uid: deviceUid, peer_uid: null, peer_instance: null, detail: null });
    return { state: 'verified', generation: 1, recoveryCodeOnce: recoveryCode };
  }
  if (existing.pcUid === deviceUid) {
    // our own shop. A rotated journal instance (after a restore) is handled in the exchange, where the computer
    // identity itself writes the new epoch into the control record.
    await setLocal(db, {
      state: 'verified', generation: existing.generation, device_uid: deviceUid,
      peer_uid: existing.phoneUid || null, peer_instance: existing.phoneInstance || null, detail: null,
    });
    return { state: 'verified', generation: existing.generation, recoveryCodeOnce: await setting(db, 'sync_recovery_once') };
  }
  await setLocal(db, { state: 'fenced', generation: existing.generation, device_uid: deviceUid, detail: 'another-computer' });
  return { state: 'fenced', generation: existing.generation, recoveryCodeOnce: null };
}

/**
 * Recovery after a format/reinstall: the shop account plus the offline code rotates authority to this computer.
 * The rules verify the code against the stored hash and require the hash to rotate in the same write, so the
 * presented code is burnt. The old computer and the old phone are fenced; the phone pairs again afterwards.
 */
export async function recoverShop(
  db: ADb, shopClient: FirestoreClient, deviceUid: string, code: string,
): Promise<{ generation: number; recoveryCodeOnce: string }> {
  const instance = await ensureInstance(db);
  const existing = await readControl(shopClient);
  if (!existing) throw new Error('NO_CONTROL_RECORD');
  const recoveryCode = randomCode(4, 4);
  const control: ControlState = {
    protocol: 2, generation: existing.generation + 1, pcUid: deviceUid, pcInstance: instance,
    phoneUid: '', phoneInstance: '', phoneState: 'none',
    pairingCodeHash: '', pairingExpiresAt: '',
    recoveryHash: sha256Hex(normaliseRecovery(recoveryCode)), updatedAt: nowIso(),
  };
  await writeControl(shopClient, control, normaliseRecovery(code));
  await putSetting(db, 'sync_recovery_once', recoveryCode);
  await setLocal(db, {
    state: 'verified', generation: control.generation, device_uid: deviceUid,
    peer_uid: null, peer_instance: null, detail: null,
  });
  return { generation: control.generation, recoveryCodeOnce: recoveryCode };
}

export const PAIRING_CODE_TTL_MS = 10 * 60_000;
export const PAIRING_MAX_ATTEMPTS = 5;

/**
 * The computer opens a pairing window: a fresh code on screen, the old phone fenced immediately. Re-pairing is
 * therefore also how a lost phone is cut off — the moment the code is shown, the old identity stops writing.
 */
export async function startPairing(db: ADb, pcClient: FirestoreClient): Promise<{ code: string; expiresAt: string }> {
  const control = await readControl(pcClient);
  if (!control) throw new Error('NO_CONTROL_RECORD');
  const bytes = new Uint8Array(4);
  globalThis.crypto.getRandomValues(bytes);
  const code = String((bytes[0]! * 65536 + bytes[1]! * 256 + bytes[2]!) % 1_000_000).padStart(6, '0');
  const expiresAt = new Date(Date.now() + PAIRING_CODE_TTL_MS).toISOString();
  await writeControl(pcClient, {
    ...control, phoneUid: '', phoneInstance: '', phoneState: 'pairing',
    pairingCodeHash: sha256Hex(code), pairingExpiresAt: expiresAt,
  });
  await putSetting(db, 'sync_pairing_code', code);
  await putSetting(db, 'sync_pairing_expires', expiresAt);
  await putSetting(db, 'sync_pairing_attempts', '0');
  await setLocal(db, { state: 'pairing', peer_uid: null, peer_instance: null, detail: null });
  return { code, expiresAt };
}

/** The phone presents the code from the computer's screen. Approval is the computer's write, never the phone's. */
export async function submitPairingRequest(
  db: ADb, phoneClient: FirestoreClient, phoneUid: string, code: string,
): Promise<void> {
  const instance = await ensureInstance(db);
  await phoneClient.patchDoc(`pairingRequests/${phoneUid}`, {
    code: code.trim(), instance, device: 'android', at: nowIso(), state: 'pending', approvedGeneration: 0,
  });
  await clearTransferProgress(db);
  await setLocal(db, { state: 'pairing', device_uid: phoneUid, detail: null });
}

/** Has the computer approved this phone yet? Polls the phone's own request document. */
export async function pollPairingApproval(db: ADb, phoneClient: FirestoreClient, phoneUid: string): Promise<boolean> {
  const doc = await phoneClient.getDoc(`pairingRequests/${phoneUid}`);
  const generation = Number(doc?.fields.approvedGeneration ?? 0);
  // Only a NEWER approval counts: the request document keeps the last approval forever, and
  // re-reading it after the computer cleared authorisation (owner pressed «ربط موبايل جديد»
  // mid-bootstrap) would resurrect the dead generation and 403 again instead of waiting.
  const local = await localBootstrap(db);
  if (doc?.fields.state === 'approved' && generation > local.generation) {
    await setLocal(db, { state: 'bootstrapping', generation, detail: null });
    return true;
  }
  if (doc?.fields.state === 'rejected') {
    await setLocal(db, { state: 'pairing', detail: 'pairing-rejected' });
  }
  return false;
}

/**
 * Deadlock recovery: the owner typed the pairing code, the computer authorised this installation and
 * staged the snapshot — and only then did he confirm replacing the phone's data, which reset the local
 * state to unpaired. The computer is already bootstrapping and shows no new code, so waiting for one
 * would wait forever. If the control record already authorises THIS installation's identity for the
 * current generation and the staged manifest for that generation exists, adopt that authorised state
 * and let the normal download/verify run, exactly as if pairing had just been approved.
 *
 * Fencing is untouched: authorisation is still the computer's write, checked here against the control
 * record and enforced by the rules on every read/write. An identity the control record does not name
 * (never paired, superseded by a newer phone, or an old generation's manifest) adopts nothing and
 * still needs a pairing code. Read failures (the rules refuse even reading the control record to an
 * unauthorised identity; a network cut) simply mean "not adopted this tick" — the next tick retries.
 *
 * The replace rotated the journal instance; the control record and manifest name the instance the
 * computer authorised, and the rules accept this phone's writes only under that instance, so adoption
 * restores it. That is safe here: the journal itself was dropped by the replace, and change_log seq is
 * AUTOINCREMENT, so sequence numbers continue past every entry the old journal ever published — no
 * change document id is ever reused, and pre-authorisation documents carry an older generation and
 * are filtered out on read.
 */
export async function adoptAuthorisedBootstrap(
  db: ADb, phoneClient: FirestoreClient, phoneUid: string,
): Promise<boolean> {
  const local = await localBootstrap(db);
  if (local.state !== 'unpaired') return false;
  let control: ControlState | null;
  try {
    control = await readControl(phoneClient);
  } catch {
    return false;
  }
  if (!control || control.generation <= 0) return false;
  if (control.phoneUid !== phoneUid || control.phoneState !== 'bootstrapping') return false;
  let manifest: BootstrapManifest | null;
  try {
    manifest = await readManifest(phoneClient, control.generation);
  } catch {
    return false;
  }
  if (!manifest || manifest.phoneInstance !== control.phoneInstance) return false;
  await txFor(db).run(async () => {
    await db.run('UPDATE sync_state SET instance = ? WHERE id = 1', control.phoneInstance);
    await setLocal(db, {
      state: 'bootstrapping', generation: control.generation, device_uid: phoneUid,
      peer_uid: control.pcUid, peer_instance: control.pcInstance, detail: null,
    });
  });
  await putSetting(db, 'sync_bootstrap_chunks_total', String(manifest.chunks.length));
  return true;
}

/**
 * The computer's side of pairing, run inside its normal exchange tick: look for a pending request, verify the
 * code (hash, expiry, single use, attempt limit), authorise exactly that phone identity, then stage and publish
 * the snapshot. Returns what happened so the card can say it.
 */
export async function approvePairingIfAny(
  db: ADb, pcClient: FirestoreClient,
): Promise<'none' | 'approved' | 'rejected' | 'expired'> {
  const control = await readControl(pcClient);
  if (!control || control.phoneState !== 'pairing' || !control.pairingCodeHash) return 'none';
  if (control.pairingExpiresAt <= nowIso()) {
    await writeControl(pcClient, { ...control, pairingCodeHash: '', pairingExpiresAt: '', phoneState: 'none' });
    await dropSetting(db, 'sync_pairing_code');
    await setLocal(db, { state: 'verified', detail: 'pairing-expired' });
    return 'expired';
  }
  const requests = await pcClient.listDocs('pairingRequests').catch(() => []);
  const pending = requests.filter((r) => r.fields.state === 'pending');
  if (!pending.length) return 'none';
  let attempts = Number(await setting(db, 'sync_pairing_attempts') ?? 0) || 0;
  for (const request of pending) {
    const code = String(request.fields.code ?? '');
    if (sha256Hex(code) !== control.pairingCodeHash) {
      attempts += 1;
      await putSetting(db, 'sync_pairing_attempts', String(attempts));
      await pcClient.patchDoc(`pairingRequests/${request.id}`, { state: 'rejected' }).catch(() => undefined);
      if (attempts >= PAIRING_MAX_ATTEMPTS) {
        // the window closes: guessing stops here, the owner shows a fresh code when he is ready
        await writeControl(pcClient, { ...control, pairingCodeHash: '', pairingExpiresAt: '', phoneState: 'none' });
        await dropSetting(db, 'sync_pairing_code');
        await setLocal(db, { state: 'verified', detail: 'pairing-attempts' });
      }
      continue;
    }
    const generation = control.generation + 1;
    const phoneUid = request.id;
    const phoneInstance = String(request.fields.instance ?? '');
    await writeControl(pcClient, {
      ...control, generation, phoneUid, phoneInstance, phoneState: 'bootstrapping',
      pairingCodeHash: '', pairingExpiresAt: '',
    });
    await dropSetting(db, 'sync_pairing_code');
    await pcClient.patchDoc(`pairingRequests/${phoneUid}`, { state: 'approved', approvedGeneration: generation });
    await setLocal(db, { state: 'bootstrapping', generation, peer_uid: phoneUid, peer_instance: phoneInstance, detail: null });
    await publishBootstrap(db, pcClient, generation, phoneInstance);
    return 'approved';
  }
  return 'rejected';
}


/**
 * Visible-first transfer sections (owner direction): the home screen's figures land first
 * (shop profile, drawer, profit), then inventory/parts, then customers, then repairs, then
 * suppliers. FK-safe: every parent table precedes its children (stock movements after items,
 * repairs after customers and items, supplier money after suppliers). Chunk packing follows
 * this order and each chunk names its sections in the manifest, so the phone can apply in
 * section order and the card can say what is arriving and what remains, by name.
 * NOTE: publishBootstrap runs on the PC — the Windows copy needs this same section packing
 * for the live order to change; the phone falls back to manifest order for older manifests
 * and still derives section progress from the rows it applies.
 */
export interface BootstrapSection { key: string; label: string; tables: MergeTable[] }
export const BOOTSTRAP_SECTIONS: BootstrapSection[] = [
  { key: 'home', label: 'الرئيسية والدرج والأرباح', tables: ['shop_profile', 'capital_transactions', 'profit_transactions'] },
  { key: 'inventory', label: 'المخزون وقطع الغيار', tables: ['categories', 'device_models', 'items', 'item_compatible_models', 'stock_movements'] },
  { key: 'customers', label: 'العملاء', tables: ['customers'] },
  { key: 'repairs', label: 'الصيانة', tables: ['repairs', 'repair_items', 'repair_payments', 'repair_status_history'] },
  { key: 'suppliers', label: 'الموردين', tables: ['suppliers', 'supplier_purchases', 'supplier_returns', 'supplier_payments', 'supplier_payment_allocations'] },
];
const SECTION_OF = new Map<MergeTable, number>(
  BOOTSTRAP_SECTIONS.flatMap((s, i) => s.tables.map((t) => [t, i] as [MergeTable, number])));
export type BootstrapSectionState = 'done' | 'current' | 'pending';
export interface BootstrapSectionProgress { key: string; label: string; state: BootstrapSectionState }

export interface BootstrapManifest {
  generation: number;
  cutoffSeq: number;
  pcInstance: string;
  phoneInstance: string;
  ready: boolean;
  createdAt: string;
  chunks: Array<{ id: string; digest: string; rows: number; sections?: string[]; encoding?: string }>;
  tables: Record<string, TableDigest>;
}

/**
 * Stage the snapshot at a journal cutoff, then publish chunks and finally the manifest. Staging is the coherence
 * guarantee: rows are copied exactly as they stand at the cutoff into local staging, so an edit made while chunks
 * upload travels later as an ordinary post-cutoff change and cannot leak into the snapshot. The computer's shop
 * rows are only read, never written.
 */

/**
 * The same digest as digestCanonical, over lines that were already stringified (so no row objects are held), hashed in
 * chunks that yield: joining 45,000 lines and hashing 25 MB in one go was a 380 ms freeze on his database.
 */
async function digestLines(lines: string[]): Promise<string> {
  const sorted = [...lines].sort();
  const hash = createHash('sha256');
  const step = 5000;
  for (let i = 0; i < sorted.length; i += step) {
    const part = sorted.slice(i, i + step).join('\n');
    hash.update(i + step < sorted.length ? `${part}\n` : part);
    if (i + step < sorted.length) await breathe();
  }
  return hash.digest('hex');
}

/** Lets the event loop breathe: this backend shares its only thread with the window it serves. */
const breathe = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
/**
 * Set when the program is closing. A staging pass that is only half done is safe to abandon: staging is generation-scoped
 * and the manifest is written last, so the next publish starts clean. Without this the app could not close until a full
 * snapshot of the shop had been written.
 */
let publishInterrupted = false;
export function interruptBootstrapPublish(): void { publishInterrupted = true; }
/**
 * Build the snapshot the phone receives: every synced row in canonical form, staged, digested, packed and published.
 *
 * The staging touches every row of the shop, and it used to run inside ONE transaction. On his database that is seconds of
 * a frozen window — measured 3.6 s of staging plus 3.1 s of digest over 184,000 rows, inside the only thread that serves
 * the screen — which is the «Not Responding» he sees every few minutes. It now runs in pages with a yield to the event
 * loop between them, and it can be interrupted when the program closes. A half-done stage is safe: staging is
 * generation-scoped, the manifest is written last, and an interrupted publish is simply redone.
 */
export async function publishBootstrap(
  db: ADb, pcClient: FirestoreClient, generation: number, phoneInstance: string,
): Promise<BootstrapManifest> {
  const pcInstance = await ensureInstance(db);
  const cutoff = (await db.get<{ seq: number | null }>('SELECT MAX(seq) AS seq FROM change_log'))?.seq ?? 0;
  await db.run('DELETE FROM sync_bootstrap_stage WHERE generation = ?', generation);
  const batch = async (sql: string, rows: unknown[][], width: number): Promise<void> => {
    for (let i = 0; i < rows.length; i += 200) {
      const part = rows.slice(i, i + 200);
      await db.run(sql.replace('VALUES ?', `VALUES ${part.map(() => `(${Array(width).fill('?').join(',')})`).join(',')}`),
        ...part.flat());
    }
  };
  // A row that lost its uid (an old wipe dropped the mapping) gets one DERIVED from its own identity in this database,
  // never a fresh random value: the same row must come back with the same uid, or every snapshot would publish it to the
  // other device under a new identity and the movement would be booked again.
  for (const tbl of MERGE_ORDER) {
    // Two index counts before any scan: on a healthy database every row has its uid, and scanning 60,000 rows to discover
    // that was itself a 400 ms block.
    const counts = await db.get<{ rows: number; uids: number }>(
      `SELECT (SELECT COUNT(*) FROM ${quote(tbl)}) AS rows, (SELECT COUNT(*) FROM sync_uid WHERE tbl = ?) AS uids`, tbl);
    if ((counts?.rows ?? 0) === (counts?.uids ?? 0)) { await breathe(); continue; }
    for (;;) {
      const missing = await db.all<{ id: number }>(`SELECT id FROM ${quote(tbl)} t
        WHERE NOT EXISTS (SELECT 1 FROM sync_uid u WHERE u.tbl = ? AND u.local_id = t.id) LIMIT 2000`, tbl);
      if (!missing.length) break;
      await txFor(db).run(async () => {
        for (const row of missing) {
          // Seeded with this device's instance as well as the row's own id: stable for every retry here, and never the
          // same value the other device would derive for its row with the same local id (that would merge two real rows).
          await db.run('INSERT OR IGNORE INTO sync_uid (tbl, local_id, uid) VALUES (?, ?, ?)',
            tbl, row.id, `l-${sha256Hex(`${pcInstance}:${tbl}:${row.id}`).slice(0, 32)}`);
        }
      });
      await breathe();
      if (publishInterrupted) throw new Error('BOOTSTRAP_INTERRUPTED');
    }
  }
  const uidOf = new Map<string, string>();
  for (const u of await db.all<{ tbl: string; local_id: number; uid: string }>('SELECT tbl, local_id, uid FROM sync_uid')) {
    uidOf.set(`${u.tbl}:${u.local_id}`, u.uid);
  }
  // One short transaction per page: no page holds the database long enough to stop the window answering.
  for (const tbl of MERGE_ORDER) {
    const fks = await foreignKeys(db, tbl);
    const poly = POLYMORPHIC[tbl];
    let lastId = 0;
    for (;;) {
      const rows = await db.all<Row>(`SELECT t.* FROM ${quote(tbl)} t WHERE t.id > ? ORDER BY t.id LIMIT 1000`, lastId);
      if (!rows.length) break;
      lastId = Number(rows[rows.length - 1]!.id);
      const stageRows: unknown[][] = [];
      const baseRows: unknown[][] = [];
      for (const row of rows) {
        row.__uid = uidOf.get(`${tbl}:${Number(row.id)}`) ?? null;
        if (!row.__uid) throw new Error(`row without uid in ${tbl}#${String(row.id)}`);
        const refs: Record<string, string> = {};
        for (const fk of fks) {
          const v = row[fk.column];
          if (typeof v !== 'number') continue;
          const uid = uidOf.get(`${fk.target}:${v}`);
          if (uid) refs[fk.column] = uid;
        }
        if (poly && typeof row.ref_id === 'number') {
          const target = poly.tables[String(row[poly.typeColumn] ?? '')];
          const uid = target ? uidOf.get(`${target}:${row.ref_id}`) : undefined;
          if (uid) refs.ref_id = uid;
        }
        if (Object.keys(refs).length) row.__refs = refs;
        stageRows.push([generation, tbl, String(row.__uid), JSON.stringify(row)]);
        // The staged row is the agreed baseline at the cutoff (see the sync_row upsert below).
        baseRows.push([tbl, Number(row.id), snapshotOf(row, tbl)]);
      }
      await txFor(db).run(async () => {
        await batch('INSERT INTO sync_bootstrap_stage (generation, tbl, uid, row) VALUES ?', stageRows, 4);
        await batch(`INSERT INTO sync_row (tbl, local_id, snapshot) VALUES ?
           ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot, synced_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`, baseRows, 3);
      });
      await breathe();
      if (publishInterrupted) throw new Error('BOOTSTRAP_INTERRUPTED');
    }
  }
  await setLocal(db, { cutoff_seq: cutoff });
  await db.run("UPDATE change_log SET acked_at = COALESCE(acked_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE seq <= ? AND superseded_at IS NULL", cutoff).catch(() => undefined);

  // manifest digests over the STAGED rows, in the same canonical form the phone recomputes after applying. Read back in
  // pages too: parsing and canonicalising 184,000 rows in one go is the same freeze in another coat.
  const tables: Record<string, TableDigest> = {};
  // The staged rows are kept as their JSON text, not as parsed objects: 184,000 live objects made one garbage collection
  // show up as a half-second freeze in the middle of the publish.
  const staged: Array<{ tbl: MergeTable; json: string }> = [];
  for (const tbl of MERGE_ORDER) {
    const fks = await foreignKeys(db, tbl);
    const fkColumns = new Set(fks.map((f) => f.column));
    const dcols = DERIVED[tbl] ?? [];
    // Kept as their JSON lines, never as live objects: the digest sorts lines anyway, and holding 60,000 parsed rows made
    // one garbage collection show up as a half-second freeze.
    const canonical: string[] = [];
    const derived: string[] = [];
    // Paged by uid: (generation, tbl, uid) is the staging table's primary key, so every page is an index seek. Paging by
    // rowid looked tidier and scanned the whole staging table per page, because rowid is not the key of this table.
    let lastUid = '';
    for (;;) {
      const rows = await db.all<{ uid: string; row: string }>(
        'SELECT uid, row FROM sync_bootstrap_stage WHERE generation = ? AND tbl = ? AND uid > ? ORDER BY uid LIMIT 2000',
        generation, tbl, lastUid);
      if (!rows.length) break;
      lastUid = rows[rows.length - 1]!.uid;
      for (const { row: json } of rows) {
        const row = JSON.parse(json) as Row;
        staged.push({ tbl, json });
        const refs = (row.__refs ?? {}) as Record<string, string>;
        canonical.push(JSON.stringify(canonicalRow(tbl, String(row.__uid), row, (column) => refs[column] ?? null, fkColumns)));
        if (dcols.length) {
          const d: Row = { uid: String(row.__uid) };
          for (const c of dcols) d[c] = row[c] ?? null;
          derived.push(JSON.stringify(d));
        }
      }
      await breathe();
    }
    tables[tbl] = { count: canonical.length, digest: await digestLines(canonical), derivedDigest: await digestLines(derived) };
  }

  // pack chunks in visible-first section order, each well under Firestore's 1 MiB document
  // limit; every chunk names its sections so the phone applies in section order and both
  // cards can say what is arriving and what remains, by name
  const ordered = [...staged].sort((a, b) => (SECTION_OF.get(a.tbl) ?? 99) - (SECTION_OF.get(b.tbl) ?? 99));
  const compress = (await peerSyncVersion(db).catch(() => 0)) >= SYNC_WIRE_VERSION;
  const rawTarget = compress ? CHUNK_RAW_TARGET_BYTES : CHUNK_PLAIN_TARGET_BYTES;
  type Packed = { id: string; body: string; digest: string; rows: number; sections: string[]; encoding: string };
  const chunks: Packed[] = [];
  const pack = async (entries: Array<{ tbl: MergeTable; json: string }>): Promise<void> => {
    if (!entries.length) return;
    await breathe();                       // one compression at a time, with the loop free in between
    const raw = `[${entries.map((e) => `{"tbl":${JSON.stringify(e.tbl)},"row":${e.json}}`).join(',')}]`;
    const enc = await encodeChunkBody(raw, compress);
    if (utf8Bytes(enc.body) > CHUNK_MAX_STORED_BYTES && entries.length > 1) {
      const half = Math.ceil(entries.length / 2);
      await pack(entries.slice(0, half)); await pack(entries.slice(half)); return;
    }
    const sections = [...new Set(entries.map((e) => BOOTSTRAP_SECTIONS[SECTION_OF.get(e.tbl) ?? 0]!.key))];
    chunks.push({ id: `c${String(chunks.length).padStart(4, '0')}`, body: enc.body,
      digest: sha256Hex(enc.body), rows: entries.length, sections, encoding: enc.encoding });
  };
  let current: Array<{ tbl: MergeTable; json: string }> = []; let currentBytes = 2;
  let sized = 0;
  for (const entry of ordered) {
    const size = utf8Bytes(entry.json) + entry.tbl.length + 24;
    if (current.length && currentBytes + size > rawTarget) { await pack(current); current = []; currentBytes = 2; }
    current.push(entry); currentBytes += size;
    if (++sized % 1000 === 0) await breathe();
  }
  await pack(current);
  if (!chunks.length) chunks.push({ id: 'c0000', body: '[]', digest: sha256Hex('[]'), rows: 0, sections: [], encoding: '' });

  await putSetting(db, 'sync_bootstrap_chunks_total', String(chunks.length));
  // The bar shows phone-confirmed receipt only; until the phone writes meta/progress
  // it honestly reads 0 received, however much has been uploaded.
  await putSetting(db, 'sync_bootstrap_chunks_done', '0');
  await dropSetting(db, SECTIONS_KEY);
  for (const chunk of chunks) {
    const sentKey = `sync_chunk_sent:${generation}:${chunk.id}`;
    if (await setting(db, sentKey).catch(() => null) === chunk.digest) continue;
    await pcClient.patchDoc(`bootstrap/${generation}/chunks/${chunk.id}`, {
      generation, index: Number(chunk.id.slice(1)), body: chunk.body, digest: chunk.digest, rows: chunk.rows, encoding: chunk.encoding,
    });
    await putSetting(db, sentKey, chunk.digest).catch(() => undefined);
  }
  const manifest: BootstrapManifest = {
    generation, cutoffSeq: cutoff, pcInstance, phoneInstance, ready: true, createdAt: nowIso(),
    chunks: chunks.map(({ id, digest, rows, sections, encoding }) => ({ id, digest, rows, sections, encoding })), tables,
  };
  // the manifest goes last, ready: a phone that sees it can rely on every chunk already being there
  await pcClient.patchDoc(`bootstrap/${generation}`, {
    generation, cutoffSeq: cutoff, pcInstance, phoneInstance, ready: true, createdAt: manifest.createdAt,
    chunks: JSON.stringify(manifest.chunks), tables: JSON.stringify(tables),
  });
  await putSetting(db, 'sync_bootstrap_chunks_total', String(chunks.length));
  await setLocal(db, { manifest_digest: sha256Hex(JSON.stringify(tables)) });
  return manifest;
}

export async function readManifest(client: FirestoreClient, generation: number): Promise<BootstrapManifest | null> {
  const doc = await client.getDoc(`bootstrap/${generation}`);
  if (!doc || doc.fields.ready !== true) return null;
  return {
    generation, cutoffSeq: Number(doc.fields.cutoffSeq ?? 0),
    pcInstance: String(doc.fields.pcInstance ?? ''), phoneInstance: String(doc.fields.phoneInstance ?? ''),
    ready: true, createdAt: String(doc.fields.createdAt ?? ''),
    chunks: JSON.parse(String(doc.fields.chunks ?? '[]')) as BootstrapManifest['chunks'],
    tables: JSON.parse(String(doc.fields.tables ?? '{}')) as Record<string, TableDigest>,
  };
}

/**
 * The generation whose snapshot this phone last verified, if any. Cleared by a confirmed replace.
 * Together with the chunk markers it tells snapshot-derived data from the owner's own: chunk
 * markers with no verified generation mean every shop row here arrived from the computer's
 * snapshot and the phone was read-only throughout (bootstrap guard), so no owner edit can be
 * hiding in it. That distinction is what breaks the replace -> partial adoption -> manual
 * pairing -> phone-has-data loop: the partial snapshot restarts cleanly under the new
 * generation instead of being mistaken for the owner's data.
 */
const VERIFIED_GENERATION_KEY = 'sync_bootstrap_verified_generation';
export async function hasVerifiedData(db: ADb): Promise<boolean> { return (Number(await setting(db, VERIFIED_GENERATION_KEY) ?? 0) || 0) > 0; }

export async function snapshotDerivedOnly(db: ADb): Promise<boolean> {
  const verifiedGen = Number(await setting(db, VERIFIED_GENERATION_KEY) ?? 0) || 0;
  const local = await localBootstrap(db);
  // A phone verified under an OLDER generation and re-paired by the owner (code shown on
  // the PC, typed here) holds the previous snapshot, not un-synced owner work: the new
  // snapshot replaces it. Refusing phone-has-data there deadlocked the live re-pair.
  if (verifiedGen > 0 && local.generation > verifiedGen) return true;
  if ((await setting(db, 'sync_bootstrap_snapshot_derived')) === '1' && verifiedGen === 0) return true;
  const markers = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_bootstrap_chunk'))?.n ?? 0;
  if (markers === 0) return false;
  return verifiedGen === 0;
}

/**
 * The computer cleared this phone's authorisation underneath a bootstrap (owner pressed
 * «ربط موبايل جديد» on the PC, or another phone was authorised): chunk reads now 403. That is
 * not an expired Google session — the device token refreshes itself and the shop session only
 * names the shop. Park in pairing, where the card asks for the code and the next approval
 * resumes; partial snapshot data stays put and restarts cleanly under the new generation.
 */
export async function noteAuthorisationCleared(db: ADb): Promise<void> {
  const local = await localBootstrap(db);
  if (local.state === 'verified') return;
  await setLocal(db, { state: 'pairing', detail: 'awaiting-approval' });
}

const SECTIONS_KEY = 'sync_bootstrap_sections';
/** How many chunks the transfer has finished — the same key the bootstrap status reads. */
const CHUNKS_DONE_KEY = 'sync_bootstrap_chunks_done';
const APPLIED_ROWS_KEY = 'sync_bootstrap_applied_rows';

async function storedSectionProgress(db: ADb): Promise<BootstrapSectionProgress[]> {
  try {
    const raw = await setting(db, SECTIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as BootstrapSectionProgress[];
    return Array.isArray(parsed) ? parsed.filter((s) => s && typeof s.key === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Recompute section progress from applied row counts against the manifest totals and store it
 * for the status card: a section is done when every table in it has fully arrived, the first
 * unfinished section is current, the rest are pending — named, so the owner sees what remains.
 */
async function updateSectionProgress(
  db: ADb, manifest: BootstrapManifest, appliedRows: Record<string, number>,
): Promise<BootstrapSectionProgress[]> {
  let currentSeen = false;
  const sections = BOOTSTRAP_SECTIONS.map((section) => {
    // strictly sequential: an empty later section is not "done" while an earlier one is still
    // arriving — the remaining list must read in transfer order
    const arrived = section.tables.every(
      (tbl) => (appliedRows[tbl] ?? 0) >= (manifest.tables[tbl]?.count ?? 0));
    const done = arrived && !currentSeen;
    const state: BootstrapSectionState = done ? 'done' : currentSeen ? 'pending' : 'current';
    if (!done) currentSeen = true;
    return { key: section.key, label: section.label, state };
  });
  await putSetting(db, SECTIONS_KEY, JSON.stringify(sections));
  await putSetting(db, APPLIED_ROWS_KEY, JSON.stringify(appliedRows));
  return sections;
}

async function storedAppliedRows(db: ADb): Promise<Record<string, number>> {
  try {
    const raw = await setting(db, APPLIED_ROWS_KEY);
    return raw ? JSON.parse(raw) as Record<string, number> : {};
  } catch {
    return {};
  }
}

/** A fresh install holds only seed categories and an empty shop profile. Anything else is the owner's data. */
export async function isSeedOnly(db: ADb): Promise<boolean> {
  for (const tbl of MERGE_ORDER) {
    if (tbl === 'categories' || tbl === 'shop_profile') continue;
    const n = (await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${quote(tbl)}`))?.n ?? 0;
    if (n > 0) return false;
  }
  const custom = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM categories WHERE is_system = 0'))?.n ?? 0;
  if (custom > 0) return false;
  const profile = await db.get<{ name: string; phone: string; address: string }>('SELECT name, phone, address FROM shop_profile WHERE id = 1');
  return !profile || (profile.name === '' && profile.phone === '' && profile.address === '');
}

/**
 * Append-only ledger delete triggers (migrations 002–005, 051). A wipe is the one legitimate
 * whole-ledger delete — owner-confirmed replace, or the seed wipe before a snapshot applies — and
 * the triggers rightly refuse it row by row, so a traded phone could never be replaced. The wipe
 * therefore drops exactly these delete triggers and recreates them verbatim from sqlite_master,
 * inside the caller's transaction: SQLite DDL is transactional, so a failed wipe rolls the drops
 * back with everything else, and normal ledger protection is never weakened outside the wipe.
 * Update triggers are untouched throughout — nothing can be rewritten even here.
 */
const LEDGER_DELETE_TRIGGERS = [
  'trg_sm_no_delete', 'trg_spay_no_delete', 'trg_spa_no_delete', 'trg_sret_no_delete',
  'trg_rsh_no_delete', 'trg_ct_no_delete', 'trg_pt_no_delete',
] as const;

export async function wipeSyncedTables(db: ADb): Promise<void> {
  await withJournalPaused(db, async () => {
    const triggers = await db.all<{ name: string; sql: string }>(
      `SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND sql IS NOT NULL AND name IN (${LEDGER_DELETE_TRIGGERS.map(() => '?').join(',')})`,
      ...LEDGER_DELETE_TRIGGERS);
    for (const t of triggers) await db.run(`DROP TRIGGER ${quote(t.name)}`);
    try {
      for (const tbl of [...MERGE_ORDER].reverse()) await db.run(`DELETE FROM ${quote(tbl)}`);
      await db.run('DELETE FROM id_map');
      await db.run('DELETE FROM sync_alias');
      await db.run('DELETE FROM sync_row');
      await db.run('DELETE FROM sync_field_state');
      await db.run('DELETE FROM sync_waiting');
      await db.run('DELETE FROM sync_deferred');
      await db.run(`DELETE FROM sync_uid WHERE tbl IN (${MERGE_ORDER.map(() => '?').join(',')})`, ...MERGE_ORDER);
      // The peer's names for these rows are translations of THIS data: the rows they pointed at are gone, and the
      // snapshot refills the same row numbers with different records. A surviving mapping would resolve a reference
      // to whichever row inherited the number — a payment attached to the wrong supplier.
      await db.run('DELETE FROM sync_uid_peer');
      // seed journal entries must never publish: the phone's first word is its ack, not its seed data
      await db.run("UPDATE change_log SET superseded_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE sent_at IS NULL AND superseded_at IS NULL");
    } finally {
      for (const t of triggers) await db.run(t.sql);
    }
  });
}

/** The fresh-install seed categories (migration 001), restored verbatim after a replace. */
const SEED_CATEGORIES: Array<[string, number, number]> = [
  ['شاشة', 1, 10], ['بطارية', 0, 20], ['سوكت شحن', 0, 30], ['سماعة', 0, 40],
  ['ميكروفون', 0, 50], ['كاميرا', 0, 60], ['فلات', 0, 70], ['شحن', 0, 80], ['أخرى', 0, 999],
];

/** Sync bookkeeping that must not survive a replace: markers, cursors, conflicts, review, waiting rows. */
const REPLACE_CLEAR_TABLES = [
  'sync_applied_change', 'sync_bootstrap_chunk', 'sync_bootstrap_stage', 'sync_cursor',
  'sync_conflict', 'sync_review', 'sync_dropped', 'sync_duplicate', 'sync_notice',
  'sync_suspect', 'sync_recent', 'sync_agreed', 'sync_peer', 'sync_remote', 'sync_report', 'sync_uid_peer',
] as const;

/**
 * «استبدال بيانات الموبايل ببيانات الكومبيوتر»: the owner confirmed the computer is the reference and this
 * phone's own shop data goes. One transaction: wipe the 17 synced tables and every sync marker, reseed
 * the fresh-install defaults (seed categories, empty shop profile), reset numbering, rotate the journal
 * instance and drop the journal itself so the old phone can never write back, and return to unpaired —
 * pairing then proceeds exactly as an empty phone, read-only from submission until the snapshot verifies.
 *
 * Preserved untouched: licence activation, app PIN/lock, theme and other app settings, the Drive link and
 * backup settings, the shop link and this installation's anonymous device identity (the computer
 * authorises that same identity at pairing; generation increments fence every older journal), technicians
 * and local logs (outside sync scope). Photo index rows go with the repairs they pointed at; photo files
 * on disk are left orphaned, never uploaded.
 *
 * Refused while verified (active sync) or while a transfer is already applying chunks: re-pairing a
 * verified phone is the computer showing a new code, not a local wipe under a live sync.
 */
export async function replacePhoneDataWithPcSnapshot(db: ADb): Promise<{ state: BootstrapState }> {
  return withSyncOperationLock(() => replacePhoneDataLocked(db));
}

async function replacePhoneDataLocked(db: ADb): Promise<{ state: BootstrapState }> {
  const local = await localBootstrap(db);
  const chunksDone = local.generation
    ? (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_bootstrap_chunk WHERE generation = ?', local.generation))?.n ?? 0
    : 0;
  if (local.state === 'verified') throw new Error('REPLACE_VERIFIED');
  if (!replaceAllowed(local.state, chunksDone)) throw new Error('REPLACE_IN_PROGRESS');
  await txFor(db).run(async () => {
    await wipeSyncedTables(db);
    await withJournalPaused(db, async () => {
      for (const tbl of REPLACE_CLEAR_TABLES) await db.run(`DELETE FROM ${quote(tbl)}`).catch(() => undefined);
      await db.run('DELETE FROM repair_photos').catch(() => undefined);
      await db.run('DELETE FROM change_log');
      for (const [name, isScreen, sortOrder] of SEED_CATEGORIES) {
        await db.run('INSERT INTO categories (name, is_screen, sort_order, is_system) VALUES (?, ?, ?, 1)', name, isScreen, sortOrder);
      }
      await db.run("INSERT INTO shop_profile (id, name, phone, address, updated_at) VALUES (1, '', '', '', '')");
      await db.run('UPDATE sequences SET value = 0');
      for (const key of ['shop_name', 'shop_phone', 'shop_address']) await putSetting(db, key, '');
      for (const key of ['sync_pairing_code', 'sync_pairing_expires', 'sync_pairing_attempts', 'sync_bootstrap_chunks_total', VERIFIED_GENERATION_KEY, SECTIONS_KEY, APPLIED_ROWS_KEY]) {
        await dropSetting(db, key);
      }
    });
    await rotateInstance(db);
    await setLocal(db, {
      state: 'unpaired', generation: 0, peer_uid: null, peer_instance: null,
      cutoff_seq: null, manifest_digest: null, detail: 'replaced',
    });
  });
  return { state: 'unpaired' };
}

/**
 * Re-fetch one section of a snapshot instead of restarting the transfer. Drops the staged rows for that table and the chunk
 * records that carry it; nothing else. Bounded to two attempts so a genuinely broken section still ends in the retry path
 * with its name, rather than looping.
 */
export async function refetchSection(db: ADb, generation: number, manifest: BootstrapManifest, tbl: string): Promise<boolean> {
  const key = `sync_bootstrap_refetch_${generation}_${tbl}`;
  const tries = Number(await setting(db, key) ?? 0) || 0;
  if (tries >= 2) return false;
  await putSetting(db, key, String(tries + 1));
  const carriers = manifest.chunks.filter((c) => !c.sections || !c.sections.length || c.sections.includes(tbl));
  await txFor(db).run(async () => {
    await db.run('DELETE FROM sync_bootstrap_stage WHERE generation = ? AND tbl = ?', generation, tbl);
    for (const c of carriers) await db.run('DELETE FROM sync_bootstrap_chunk WHERE generation = ? AND chunk_id = ?', generation, c.id);
  });
  return true;
}

/**
 * Verification failed on snapshot-derived data (count may match while values/references do
 * not — e.g. chunks mixed across generations): never present it as done and never ask the
 * owner to fix it. Wipe the partial snapshot and restart THIS generation cleanly, bounded
 * to two automatic restarts so a genuinely broken snapshot still surfaces as verify-failed.
 */
async function autoRestartSnapshot(db: ADb, generation: number, detail: string): Promise<boolean> {
  if (!(await snapshotDerivedOnly(db)) && !(await isSeedOnly(db).catch(() => false))) return false;
  const key = `sync_bootstrap_auto_restarts_${generation}`;
  const count = Number(await setting(db, key) ?? 0) || 0;
  if (count >= 2) return false;
  await putSetting(db, key, String(count + 1));
  await txFor(db).run(async () => {
    // Clear staging/markers only: live data (previous state) stays untouched until a
    // complete verified batch applies atomically over it.
    await db.run('DELETE FROM sync_bootstrap_stage WHERE generation = ?', generation);
    await db.run('DELETE FROM sync_bootstrap_chunk WHERE generation = ?', generation);
  });
  await dropSetting(db, APPLIED_ROWS_KEY);
  await dropSetting(db, SECTIONS_KEY);
  await setLocal(db, { state: 'bootstrapping', detail: `auto-restart:${detail}` });
  return true;
}

export interface BootstrapProgress { state: BootstrapState; detail: string | null; chunksDone: number; chunksTotal: number }


/** Multi-row INSERT in bounded-parameter batches: on the phone every statement is a
 *  native bridge round-trip, so per-row inserts over a whole shop took minutes. */
async function bulkInsert(db: ADb, head: string, width: number, rows: unknown[][], tail = ''): Promise<void> {
  const per = Math.max(1, Math.floor(900 / width));
  for (let i = 0; i < rows.length; i += per) {
    const part = rows.slice(i, i + per);
    await db.run(`${head} VALUES ${part.map(() => `(${Array(width).fill('?').join(',')})`).join(',')}${tail}`,
      ...part.flat());
  }
}

/**
 * While the complete batch applies inside its transaction, other requests on the same
 * connection would read the half-applied shop (live: customers complete, drawer zero,
 * supplier total wrong — one connection sees its own uncommitted rows). The bridge
 * waits on this gate for shop reads; the sync status itself stays readable so the
 * stage line keeps moving. All-or-nothing visibility, not just atomic commit.
 */
let applyGate: Promise<void> | null = null;
export function bootstrapApplyGate(): Promise<void> | null { return applyGate; }
async function withApplyGate<T>(fn: () => Promise<T>): Promise<T> {
  let release!: () => void;
  applyGate = new Promise<void>((r) => { release = r; });
  try { return await fn(); } finally { applyGate = null; release(); }
}

/**
 * Apply the complete staged snapshot onto the just-wiped tables in bulk. The generic
 * merge judges row by row (conflicts, baselines, provenance) — right for changes,
 * ruinous for a whole shop through the Capacitor bridge (301k statements on an 11k-row
 * trial shop). Here the computer's snapshot is authoritative and the tables are empty,
 * so rows land as published, ids preserved (references need no translation), derived
 * columns left to their triggers, and every bookkeeping table the merge would have
 * written is written in batches. sqlite_sequence is restored afterwards so this
 * phone keeps allocating from its own id block, never the computer's.
 */
async function applySnapshotBatch(
  db: ADb, rows: Partial<Record<MergeTable, Row[]>>, manifest: BootstrapManifest,
  onStage: (detail: string) => Promise<void>,
): Promise<void> {
  const total = MERGE_ORDER.reduce((n, t) => n + (rows[t]?.length ?? 0), 0);
  let done = 0;
  const seqBefore = await db.all<{ name: string; seq: number }>('SELECT name, seq FROM sqlite_sequence').catch(() => []);
  await withBalanceGuardsLifted(db, () => withJournalPaused(db, async () => {
    for (const tbl of MERGE_ORDER) {
      const list = [...(rows[tbl] ?? [])];
      if (tbl === 'stock_movements' || tbl === 'profit_transactions' || tbl === 'capital_transactions') {
        const delta = (r: Row): number => Number(tbl === 'stock_movements' ? r.change_qty ?? 0 : r.amount ?? 0);
        list.sort((a, b) => Number(delta(b) > 0) - Number(delta(a) > 0));
      }
      if (list.length) {
        const cols = await columnsOf(db, tbl);
        const derived = new Set(DERIVED[tbl] ?? []);
        const insertCols = [...cols].filter((c) => !derived.has(c) && c in list[0]!);
        await bulkInsert(db,
          `INSERT INTO ${quote(tbl)} (${insertCols.map(quote).join(', ')})`, insertCols.length,
          list.map((r) => insertCols.map((c) => r[c] ?? null)));
        const uidRows: unknown[][] = [], mapRows: unknown[][] = [], baseRows: unknown[][] = [],
          fieldRows: unknown[][] = [], recentRows: unknown[][] = [];
        const contentCols = insertCols.filter((c) => isContentColumn(tbl, c) || c === 'deleted_at');
        for (const r of list) {
          const id = Number(r.id);
          uidRows.push([tbl, id, String(r.__uid ?? '')]);
          mapRows.push([tbl, id, id]);
          baseRows.push([tbl, id, snapshotOf(r, tbl)]);
          for (const c of contentCols) fieldRows.push([tbl, id, c, 'pc', manifest.cutoffSeq, manifest.createdAt]);
          recentRows.push([tbl, id, 'insert']);
        }
        await bulkInsert(db, 'INSERT INTO sync_uid (tbl, local_id, uid)', 3, uidRows,
          ' ON CONFLICT(tbl, local_id) DO UPDATE SET uid = excluded.uid');
        await bulkInsert(db, 'INSERT OR IGNORE INTO id_map (tbl, remote_id, local_id)', 3, mapRows);
        await bulkInsert(db, 'INSERT OR REPLACE INTO sync_alias (tbl, remote_id, local_id)', 3, mapRows);
        await bulkInsert(db, 'INSERT INTO sync_row (tbl, local_id, snapshot)', 3, baseRows,
          " ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot, synced_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");
        await bulkInsert(db,
          'INSERT INTO sync_field_state (tbl, local_id, column_name, author, seq, accepted_at)', 6, fieldRows,
          ' ON CONFLICT(tbl, local_id, column_name) DO UPDATE SET author = excluded.author, seq = excluded.seq, accepted_at = excluded.accepted_at');
        await bulkInsert(db,
          "INSERT INTO sync_recent (tbl, local_id, op, at)", 4,
          recentRows.map((r) => [...r, manifest.createdAt]),
          ' ON CONFLICT(tbl, local_id) DO UPDATE SET op = excluded.op, at = excluded.at');
      }
      done += list.length;
      await onStage(`applying:${done}/${total}`);
    }
    await db.run(`UPDATE sync_conflict SET resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), resolution = 'remote'
                  WHERE resolved_at IS NULL AND tbl IN (${MERGE_ORDER.map(() => '?').join(',')})`, ...MERGE_ORDER);
    // Numbering counters are outside sync scope and were reset by replace: advance them past
    // every number the snapshot brought, or the first local repair collides (UNIQUE) on DV-0001.
    await db.run(`UPDATE sequences SET value = MAX(value, (SELECT COALESCE(MAX(repair_number), 0) FROM repairs)) WHERE name = 'repair_number'`);
    await db.run(`UPDATE sequences SET value = MAX(value, (SELECT COALESCE(MAX(CAST(substr(device_code, 4) AS INTEGER)), 0) FROM repairs)) WHERE name = 'device_code'`);
  }));
  for (const s of seqBefore) {
    await db.run('UPDATE sqlite_sequence SET seq = ? WHERE name = ?', s.seq, s.name);
  }
}

/**
 * Digest-triggered trapped-work recovery (live 19 Dec, 111/0.5.208 still stuck):
 * snapshot recovery only fired after a complete reconcile snapshot staged, but
 * live the snapshot generation could already be consumed/cooldown-held while
 * control stayed bootstrapping/reconciling, so it never fired. The heartbeat
 * digest mismatch itself is sufficient evidence: a verified phone with an
 * empty queue whose supplier/owing digest differs from the computer's
 * re-journals its already-travelled, falsely-acked supplier-money rows.
 * Republishing is idempotent by row uid on the computer (rows it holds
 * dedupe; missing rows land once). Bounded by signature + retry window so a
 * persistent mismatch cannot loop every tick, yet a false ack cannot strand
 * the work forever either.
 */
export async function queueDigestRecovery(db: ADb, nowMs: number = Date.now()): Promise<number> {
  const local = await localBootstrap(db).catch(() => null);
  const publishable = local?.state === 'verified'
    || (local?.state === 'bootstrapping' && /^waiting-(phone|local)-changes$/.test(local.detail ?? ''));
  const everVerified = Number(await setting(db, 'sync_bootstrap_verified_generation') ?? 0) > 0 || publishable;
  if (!everVerified || !publishable) return 0;
  // The gate is "nothing of this phone's own work is still waiting to be published", never "the queue is empty".
  // An entry that was delivered and never applied keeps `pending` above zero for ever (nothing re-sends it), and that
  // is precisely the state this recovery exists for: gating on an empty queue switched the one repair path off exactly
  // when the money was trapped.
  const unpublished = (await db.get<{ n: number }>(
    'SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL AND superseded_at IS NULL').catch(() => null))?.n ?? 0;
  if (unpublished > 0) return 0;
  const peer = await setting(db, PEER_OWING_KEYS.digest);
  if (!peer) return 0;
  const mine = await syncDigest(db).catch(() => '');
  if (!mine || mine === peer) {
    await dropSetting(db, 'sync_digest_recovery_signature').catch(() => undefined);
    await dropSetting(db, 'sync_digest_recovery_at').catch(() => undefined);
    return 0;
  }
  // Acked journal rows plus every live supplier-money row carrying a uid,
  // even with no acked journal entry (superseded / never sent / snapshot
  // origin): digest mismatch is the evidence, uid makes republication
  // idempotent on the peer, and publish sends these full, never partial.
  const journal = await db.all<{ tbl: string; row_id: number; max_seq: number }>(
    `SELECT tbl, row_id, MAX(seq) AS max_seq FROM change_log
      WHERE tbl IN ('suppliers','supplier_purchases','supplier_returns','supplier_payments','supplier_payment_allocations')
        AND sent_at IS NOT NULL AND superseded_at IS NULL
        AND COALESCE(actor,'') NOT IN ('sync-recovery','sync-repair')
      GROUP BY tbl, row_id ORDER BY max_seq DESC LIMIT 200`).catch(() => []);
  const byKey = new Map(journal.map((r) => [`${r.tbl}:${r.row_id}`, r]));
  for (const tbl of ['suppliers', 'supplier_purchases', 'supplier_returns', 'supplier_payments', 'supplier_payment_allocations']) {
    const live = await db.all<{ row_id: number }>(
      `SELECT t.id AS row_id FROM "${tbl}" t
        JOIN sync_uid u ON u.tbl = ? AND u.local_id = t.id
        ${tbl === 'supplier_payments' || tbl === 'supplier_payment_allocations' ? '' : 'WHERE t.deleted_at IS NULL'} ORDER BY t.id LIMIT 200`, tbl).catch(() => []);
    for (const r of live) {
      const key = `${tbl}:${r.row_id}`;
      if (!byKey.has(key)) byKey.set(key, { tbl, row_id: r.row_id, max_seq: 0 });
    }
  }
  const order = ['suppliers', 'supplier_purchases', 'supplier_returns', 'supplier_payments', 'supplier_payment_allocations'];
  const rows = [...byKey.values()].sort((a, b) =>
    order.indexOf(a.tbl) - order.indexOf(b.tbl) || a.max_seq - b.max_seq || a.row_id - b.row_id).slice(0, 200);
  if (!rows.length) return 0;
  const sig = sha256Hex(`${mine}|${peer}|${rows.map((r) => `${r.tbl}:${r.row_id}:${r.max_seq}`).join(',')}`);
  const lastAt = Date.parse(await setting(db, 'sync_digest_recovery_at') ?? '');
  if ((await setting(db, 'sync_digest_recovery_signature')) === sig
      && Number.isFinite(lastAt) && nowMs - lastAt < 600_000) return 0;
  const ordered = rows;
  await txFor(db).run(async () => {
    for (const r of ordered) {
      const exists = await db.get<{ x: number }>(`SELECT 1 AS x FROM "${r.tbl}" WHERE id = ?`, r.row_id).catch(() => undefined);
      // The entry this replaces is settled by the new one: a delivered-but-unacknowledged entry must not keep the
      // queue open beside its own replacement, or `pending` never returns to zero.
      await db.run("UPDATE change_log SET superseded_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tbl = ? AND row_id = ? AND sent_at IS NOT NULL AND acked_at IS NULL AND superseded_at IS NULL",
        r.tbl, r.row_id);
      await db.run('INSERT INTO change_log (tbl, row_id, op, actor) VALUES (?, ?, ?, ?)',
        r.tbl, r.row_id, exists ? 'update' : 'delete', 'sync-recovery');
    }
  });
  await putSetting(db, 'sync_digest_recovery_signature', sig);
  await putSetting(db, 'sync_digest_recovery_at', new Date(nowMs).toISOString());
  return ordered.length;
}

/**
 * The phone's side (owner direction): the first transfer applies as ONE complete batch,
 * never section by section. Every chunk is downloaded into local staging first (progress
 * still reports sections arriving, bars matching on both devices), the complete manifest
 * is verified, and only then is the whole snapshot applied in a single transaction with
 * record-level digest/reference verification inside it. Interruption before or during
 * apply leaves the previous live state untouched; download resumes automatically.
 * Snapshot-derived partial/wrong/unordered live data is corrected by that same batch
 * against the PC reference without asking; only genuinely divergent owner data that did
 * not come from a PC snapshot needs the one replace confirmation.
 */
/**
 * Delivered, never confirmed: the queue's one remaining dead end.
 *
 * A journal entry is marked sent the moment Firestore accepts its document, and nothing ever marks it unsent again. The
 * other device confirms with a watermark that cannot pass a document it did not apply, and it never re-reads behind its
 * own cursor. So one document the other device could not apply — a reference it could not resolve, a rule it could not
 * satisfy, a batch that threw — leaves this entry `sent` and `acked_at` NULL for ever: never applied, never re-sent,
 * never counted down. `pending` then never returns to zero, and every repair path that waits on an empty queue stays off.
 *
 * This is the repair: after a grace period, an entry in that state is re-journalled once under a NEW sequence (a new
 * document name, so a cursor that already passed the old one reads it) and the old entry is superseded. Re-applying a
 * row is idempotent by its uid, so a duplicate delivery lands once. Bounded to three attempts per row, at least five
 * minutes apart, so a row the other device genuinely refuses cannot turn into a publish loop.
 */
export const TRAPPED_GRACE_MS = 180_000;
export const TRAPPED_MAX_TRIES = 3;
export const TRAPPED_SPACING_MS = 300_000;

export async function resendTrapped(db: ADb, nowMs: number = Date.now()): Promise<number> {
  // Delivered-never-confirmed AND frozen-never-sent (sent_at NULL, doc_id
  // assigned, aged past grace): both re-journal bounded, never wedge.
  const trapped = await db.all<{ seq: number; tbl: string; row_id: number; sent_at: string }>(
    `SELECT seq, tbl, row_id, COALESCE(sent_at, frozen_at) AS sent_at FROM change_log
      WHERE acked_at IS NULL AND superseded_at IS NULL
        AND (sent_at IS NOT NULL OR (doc_id IS NOT NULL AND frozen_at IS NOT NULL))
      ORDER BY seq LIMIT 50`).catch(() => []);
  const rows = trapped.filter((r) => (MERGE_ORDER as readonly string[]).includes(r.tbl));
  if (!rows.length) return 0;
  let resent = 0;
  for (const r of rows) {
    const key = `sync_repair_tries:${r.tbl}:${r.row_id}`;
    const tries = Number(await setting(db, key) ?? 0) || 0;
    if (tries >= TRAPPED_MAX_TRIES) continue;
    const sentAt = Date.parse(r.sent_at);
    if (!Number.isFinite(sentAt) || nowMs - sentAt < TRAPPED_GRACE_MS) continue;
    if (tries > 0) {
      const lastKey = `sync_repair_at:${r.tbl}:${r.row_id}`;
      const lastAt = Date.parse(await setting(db, lastKey) ?? '');
      if (Number.isFinite(lastAt) && nowMs - lastAt < TRAPPED_SPACING_MS) continue;
    }
    const exists = await db.get<{ x: number }>(`SELECT 1 AS x FROM ${quote(r.tbl)} WHERE id = ?`, r.row_id).catch(() => undefined);
    await txFor(db).run(async () => {
      await db.run("UPDATE change_log SET superseded_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')\n                    WHERE seq = ? AND acked_at IS NULL AND superseded_at IS NULL", r.seq);
      await db.run('INSERT INTO change_log (tbl, row_id, op, actor) VALUES (?, ?, ?, ?)',
        r.tbl, r.row_id, exists ? 'update' : 'delete', 'sync-repair');
    });
    await putSetting(db, key, String(tries + 1));
    await putSetting(db, `sync_repair_at:${r.tbl}:${r.row_id}`, new Date(nowMs).toISOString());
    resent += 1;
  }
  return resent;
}

/**
 * The phone's side (owner direction): the first transfer applies as ONE complete batch,
 * never section by section. Every chunk is downloaded into local staging first (progress
 * still reports sections arriving, bars matching on both devices), the complete manifest
 * is verified, and only then is the whole snapshot applied in a single transaction with
 * record-level digest/reference verification inside it. Interruption before or during
 * apply leaves the previous live state untouched; download resumes automatically.
 * Snapshot-derived partial/wrong/unordered live data is corrected by that same batch
 * against the PC reference without asking; only genuinely divergent owner data that did
 * not come from a PC snapshot needs the one replace confirmation.
 */
export async function downloadBootstrap(
  db: ADb, phoneClient: FirestoreClient, phoneUid: string,
  opts: { maxChunks?: number; replaceConfirmed?: boolean } = {},
): Promise<BootstrapProgress> {
  const local = await localBootstrap(db);
  const generation = local.generation;
  // A snapshot is the answer to ONE situation: a device that has no journal of its own (a first pairing, a fresh install,
  // lost data). A device that already holds this shop's journal is repaired with CHANGE ENTRIES, in both directions — his
  // words: «يستقبل من التاني اللي المفروض يبعتله التغيير بس». So a snapshot pushed as a reconcile to an established device
  // is refused here and said out loud, instead of quietly replacing everything it knows.
  // «Has this device ever verified this shop's journal?» A device that never has (fresh install, wiped data) has nothing
  // to protect and takes the snapshot; one that has, does not.
  const established = Number(await setting(db, VERIFIED_GENERATION_KEY) ?? 0) > 0;
  const recoveryRequested = !!(await pendingBootstrapRetry(db).catch(() => null));
  if (established && !recoveryRequested && local.detail === 'owing-reconcile') {
    await setLocal(db, { state: 'verified', detail: 'snapshot-refused-changes-only' });
    await noteProgress(db, `${generation}:snapshot-refused-changes-only`);
    await writeBootstrapProgress(phoneClient, generation, phoneUid, 0, 0, [], 'snapshot-refused-changes-only').catch(() => undefined);
    return { state: 'verified', detail: 'snapshot-refused-changes-only', chunksDone: 0, chunksTotal: 0 };
  }
  // A reconcile snapshot must never erase phone-origin steady-state work:
  // defer applying until every local change is acknowledged as applied on
  // the computer. The supervisor keeps exchanging; status stays visible.
  if (Number(await setting(db, VERIFIED_GENERATION_KEY) ?? 0) > 0 && (await pendingCount(db).catch(() => 0)) > 0) {
    await setLocal(db, { state: 'bootstrapping', detail: 'waiting-phone-changes' });
    await noteProgress(db, `${generation}:waiting-phone-changes`);
    return { state: 'bootstrapping', detail: 'waiting-phone-changes', chunksDone: 0, chunksTotal: 0 };
  }
  const pendingRetry = await pendingBootstrapRetry(db);
  if (pendingRetry && pendingRetry.generation === generation) {
    // Cancelled attempt: never re-download/verify it. Re-send the request until the
    // computer increments the generation, then the fresh snapshot downloads clean.
    await requestBootstrapRetry(db, phoneClient, phoneUid);
    return { state: 'bootstrapping', detail: 'retry-requested', chunksDone: 0, chunksTotal: 0 };
  }
  if (pendingRetry && pendingRetry.generation < generation) await clearPendingBootstrapRetry(db);
  const manifest = generation ? await readManifest(phoneClient, generation) : null;
  // A stale/other generation's manifest must never apply: identity must match exactly.
  if (manifest && (manifest.generation !== generation || !manifest.ready)) {
    await setLocal(db, { state: 'bootstrapping', detail: 'waiting-manifest' });
    return { state: 'bootstrapping', detail: 'waiting-manifest', chunksDone: 0, chunksTotal: 0 };
  }
  if (!manifest) {
    // The manifest is written last: chunks may already be uploaded, but nothing is
    // receivable until it lands. Record the wait (state + progress signature) so the
    // card can tell a fresh wait from a stall instead of showing stale totals forever.
    await setLocal(db, { state: 'bootstrapping', detail: 'waiting-manifest' });
    await noteProgress(db, `${generation}:waiting-manifest`);
    await writeBootstrapProgress(phoneClient, generation, phoneUid, 0, 0, [], 'waiting-manifest');
    return { state: 'bootstrapping', detail: 'waiting-manifest', chunksDone: 0, chunksTotal: 0 };
  }
  await putSetting(db, 'sync_bootstrap_chunks_total', String(manifest.chunks.length));
  let applied = new Set((await db.all<{ chunk_id: string }>(
    'SELECT chunk_id FROM sync_bootstrap_chunk WHERE generation = ?', generation)).map((r) => r.chunk_id));
  // Legacy partial apply (pre-batch builds): chunk markers with nothing staged mean rows
  // went straight into live tables, possibly partial/wrong/unordered. Do not stop or ask:
  // clear the markers and re-stage the complete batch; the atomic apply corrects live data.
  const stagedRows = (await db.get<{ n: number }>(
    'SELECT COUNT(*) AS n FROM sync_bootstrap_stage WHERE generation = ?', generation))?.n ?? 0;
  if (applied.size > 0 && stagedRows === 0 && local.state !== 'verified') {
    await db.run('DELETE FROM sync_bootstrap_chunk WHERE generation = ?', generation);
    applied = new Set();
  }

  if (applied.size === 0) {
    if (!(await isSeedOnly(db)) && !(await snapshotDerivedOnly(db))) {   // `replaceConfirmed` no longer opens anything
      // The computer is the reference and this phone holds data of its own: replacing it silently would lose
      // work. Stay read-only and say so; the owner backs up or resets, then pairs again.
      // Snapshot-derived partial data is the exception: it came from the computer, the phone was
      // read-only while it arrived, and refusing it loops the owner through replace forever —
      // wipe it below and restart this generation clean.
      await clearTransferProgress(db);
      await setLocal(db, { state: 'verify-failed', detail: 'phone-has-data' });
      return { state: 'verify-failed', detail: 'phone-has-data', chunksDone: 0, chunksTotal: manifest.chunks.length };
    }
    // No live wipe here: previous state stays untouched until the complete batch applies.
    await db.run('DELETE FROM sync_bootstrap_chunk WHERE generation != ?', generation);
    await db.run('DELETE FROM sync_bootstrap_stage WHERE generation != ?', generation);
    await dropSetting(db, APPLIED_ROWS_KEY);
    await dropSetting(db, SECTIONS_KEY);
  }

  // visible-first: apply chunks in section order when the manifest names their sections
  // (older PC manifests carry no sections and keep their published order)
  const sectionRank = (chunk: BootstrapManifest['chunks'][number]): number => {
    const ranks = (chunk.sections ?? [])
      .map((key) => BOOTSTRAP_SECTIONS.findIndex((s) => s.key === key))
      .filter((r) => r >= 0);
    return ranks.length ? Math.min(...ranks) : Number.MAX_SAFE_INTEGER;
  };
  const orderedChunks = manifest.chunks.some((c) => c.sections?.length)
    ? [...manifest.chunks].sort((a, b) => sectionRank(a) - sectionRank(b) || a.id.localeCompare(b.id))
    : manifest.chunks;
  const appliedRows = applied.size === 0 ? {} : await storedAppliedRows(db);
  const initialSections = await updateSectionProgress(db, manifest, appliedRows);
  await noteProgress(db, `${generation}:chunks:${applied.size}`);
  await writeBootstrapProgress(phoneClient, generation, phoneUid,
    applied.size, manifest.chunks.length, initialSections, 'bootstrapping');

  let doneThisRun = 0;
  for (const chunk of orderedChunks) {
    if (applied.has(chunk.id)) continue;
    if (opts.maxChunks !== undefined && doneThisRun >= opts.maxChunks) {
      await setLocal(db, { state: 'bootstrapping', detail: null });
      return { state: 'bootstrapping', detail: 'interrupted', chunksDone: applied.size, chunksTotal: manifest.chunks.length };
    }
    const doc = await phoneClient.getDoc(`bootstrap/${generation}/chunks/${chunk.id}`);
    if (!doc) {
      await setLocal(db, { state: 'bootstrapping', detail: 'waiting-chunk' });
      await noteProgress(db, `${generation}:waiting-chunk:${applied.size}`);
      return { state: 'bootstrapping', detail: 'waiting-chunk', chunksDone: applied.size, chunksTotal: manifest.chunks.length };
    }
    const body = String(doc.fields.body ?? '');
    if (sha256Hex(body) !== chunk.digest) {
      await requestBootstrapRetry(db, phoneClient, phoneUid);
      return { state: 'bootstrapping', detail: 'retry-requested', chunksDone: 0, chunksTotal: 0 };
    }
    const entries = JSON.parse(await decodeChunkBody(body, String(doc.fields.encoding ?? chunk.encoding ?? ''))) as Array<{ tbl: MergeTable; row: Row }>;
    // Stage only — live tables are not touched until every section has arrived.
    await txFor(db).run(async () => {
      await bulkInsert(db, 'INSERT INTO sync_bootstrap_stage (generation, tbl, uid, row)', 4,
        entries.map((e) => [generation, e.tbl, String(e.row.__uid ?? ''), JSON.stringify(e.row)]),
        ' ON CONFLICT(generation, tbl, uid) DO UPDATE SET row = excluded.row');
      await db.run('INSERT OR IGNORE INTO sync_bootstrap_chunk (generation, chunk_id) VALUES (?, ?)', generation, chunk.id);
    });
    applied.add(chunk.id);
    doneThisRun += 1;
    for (const entry of entries) appliedRows[entry.tbl] = (appliedRows[entry.tbl] ?? 0) + 1;
    const sectionsNow = await updateSectionProgress(db, manifest, appliedRows);
    await noteProgress(db, `${generation}:chunks:${applied.size}`);
    await writeBootstrapProgress(phoneClient, generation, phoneUid,
      applied.size, manifest.chunks.length, sectionsNow, 'bootstrapping');
  }

  await setLocal(db, { state: 'verifying', detail: null });
  await noteProgress(db, `${generation}:verifying:${applied.size}`);
  // Verify the complete staged batch against the manifest before touching live data.
  for (const tbl of MERGE_ORDER) {
    const stagedCount = (await db.get<{ n: number }>(
      'SELECT COUNT(*) AS n FROM sync_bootstrap_stage WHERE generation = ? AND tbl = ?', generation, tbl))?.n ?? 0;
    if (stagedCount !== (manifest.tables[tbl]?.count ?? 0)) {
      const detail = `staged-count:${tbl}`;
      // CONDITION: a section that does not match is re-fetched by name. Only the staged rows for this table and the chunk
      // records that carry it are dropped, so the next pass downloads exactly those chunks again. The rest of the batch
      // stays staged, live data is untouched, and the whole transfer is not restarted. A section that keeps disagreeing
      // after two attempts falls through to the retry request below, with the section named.
      if (await refetchSection(db, generation, manifest, tbl)) {
        return { state: 'bootstrapping', detail: `refetch:${tbl}`, chunksDone: applied.size, chunksTotal: manifest.chunks.length };
      }
      const restarted = await autoRestartSnapshot(db, generation, detail);
      if (restarted) return { state: 'bootstrapping', detail: 'auto-restart', chunksDone: 0, chunksTotal: manifest.chunks.length };
      // Bounded same-generation restarts exhausted: the old code parked in
      // verify-failed and every tick re-verified the same staged batch forever
      // (live v84: 100% verifying stall, retry returned to the same banner).
      // Discard it all and request a fresh generation instead.
      await requestBootstrapRetry(db, phoneClient, phoneUid);
      return { state: 'bootstrapping', detail: 'retry-requested', chunksDone: 0, chunksTotal: 0 };
    }
  }
  // ONE transaction: wipe + apply the entire snapshot + verify digests/references inside
  // it. Any failure rolls everything back — previous live state untouched, no partial
  // sections ever exposed — and the batch re-stages automatically (bounded).
  // Recovery of already-trapped phone work: a verified phone whose local rows
  // diverge from this snapshot while its queue reads acked (an older build
  // acked/pruned through held rows) must never be wiped by the snapshot.
  // Queue the divergent local rows as fresh journal entries, report pending
  // in presence, and let the computer reopen verified sync to receive them;
  // a later snapshot then contains them. Exactly-once is by row uid.
  if (Number(await setting(db, VERIFIED_GENERATION_KEY) ?? 0) > 0) {
    const divergent: Array<{ tbl: MergeTable; localId: number; op: 'insert' | 'update' }> = [];
    const sigParts: string[] = [];
    for (const tbl of MERGE_ORDER) {
      const staged = await db.all<{ uid: string; row: string }>(
        'SELECT uid, row FROM sync_bootstrap_stage WHERE generation = ? AND tbl = ?', generation, tbl);
      const fks = await foreignKeys(db, tbl);
      const fkCols = new Set(fks.map((f) => f.column));
      const stagedByUid = new Map<string, string>();
      for (const st of staged) {
        const row = JSON.parse(st.row) as Row & { __refs?: Record<string, string> };
        stagedByUid.set(st.uid, JSON.stringify(canonicalRow(tbl, st.uid, row,
          (col) => row.__refs?.[col] ?? null, fkCols)));
      }
      const local = await canonicalTable(db, tbl);
      for (const row of local.rows) {
        const uid = String(row.uid ?? '');
        if (!uid || uid.startsWith('missing:')) continue;
        const stagedJson = stagedByUid.get(uid);
        if (stagedJson === JSON.stringify(row)) continue;
        const localId = (await db.get<{ local_id: number }>(
          'SELECT local_id FROM sync_uid WHERE tbl = ? AND uid = ?', tbl, uid))?.local_id;
        if (!localId) continue;
        // Only rows that actually travelled and were acked are trapped work.
        // Snapshot residue that never journalled/sent is corrected by the PC
        // snapshot as before; resurrecting it would undo reconcile.
        const travelled = await db.get<{ x: number }>(
          `SELECT 1 AS x FROM change_log WHERE tbl = ? AND row_id = ?
             AND sent_at IS NOT NULL AND acked_at IS NOT NULL AND superseded_at IS NULL LIMIT 1`, tbl, localId);
        if (!travelled) continue;
        divergent.push({ tbl, localId, op: stagedJson === undefined ? 'insert' : 'update' });
        sigParts.push(`${tbl}:${uid}:${JSON.stringify(row)}`);
      }
    }
    if (divergent.length) {
      const sig = sha256Hex(`${generation}\n${sigParts.sort().join('\n')}`);
      if ((await setting(db, 'sync_recovery_queued_signature')) !== sig) {
        await txFor(db).run(async () => {
          for (const d of divergent) {
            await db.run('INSERT INTO change_log (tbl, row_id, op, actor) VALUES (?, ?, ?, ?)',
              d.tbl, d.localId, d.op, 'sync-recovery');
          }
        });
        await putSetting(db, 'sync_recovery_queued_signature', sig);
      }
      await setLocal(db, { state: 'bootstrapping', detail: 'waiting-phone-changes' });
      await noteProgress(db, `${generation}:waiting-phone-changes`);
      return { state: 'bootstrapping', detail: 'waiting-phone-changes', chunksDone: applied.size, chunksTotal: manifest.chunks.length };
    }
  }
  let mine: Awaited<ReturnType<typeof digestDatabase>>;
  const totalRows = MERGE_ORDER.reduce((n, t) => n + (manifest.tables[t]?.count ?? 0), 0);
  if (await hasVerifiedData(db)) {
    const unacked = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM change_log WHERE acked_at IS NULL AND superseded_at IS NULL').catch(() => null))?.n ?? 0;
    if (unacked > 0) { await setLocal(db, { state: 'bootstrapping', detail: 'waiting-local-changes' }); return { state: 'bootstrapping', detail: 'waiting-local-changes', chunksDone: applied.size, chunksTotal: manifest.chunks.length }; }
  }
  await setLocal(db, { state: 'verifying', detail: `applying:0/${totalRows}` });
  await writeBootstrapProgress(phoneClient, generation, phoneUid,
    applied.size, manifest.chunks.length, initialSections, 'applying');
  try {
    mine = await withApplyGate(() => txFor(db).run(async () => {
      const rows: Partial<Record<MergeTable, Row[]>> = {};
      for (const tbl of MERGE_ORDER) {
        const staged = await db.all<{ row: string }>(
          'SELECT row FROM sync_bootstrap_stage WHERE generation = ? AND tbl = ? ORDER BY uid', generation, tbl);
        rows[tbl] = staged.map(({ row }) => ({
          ...(JSON.parse(row) as Row), __author: 'pc', __seq: manifest.cutoffSeq, __acceptedAt: manifest.createdAt,
        }));
      }
      await wipeSyncedTables(db);
      await db.run('DELETE FROM sync_waiting');
      await db.run('DELETE FROM sync_deferred');
      await applySnapshotBatch(db, rows, manifest, async (detail) => {
        await setLocal(db, { state: 'verifying', detail });
        await noteProgress(db, `${generation}:${detail}`);
      });
      await setLocal(db, { state: 'verifying', detail: `verifying:0/${totalRows}` });
      await noteProgress(db, `${generation}:verifying-records`);
      const digests = await digestDatabase(db);
      for (const tbl of MERGE_ORDER) {
        const want = manifest.tables[tbl];
        const got = digests[tbl]!;
        if (!want || want.count !== got.count || want.digest !== got.digest || want.derivedDigest !== got.derivedDigest) {
          throw new Error(`digest:${tbl}`);
        }
      }
      const refs = await referenceFailures(db);
      const waiting = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_waiting'))?.n ?? 0;
      const deferred = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_deferred'))?.n ?? 0;
      const rejected = (await db.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM sync_conflict WHERE resolved_at IS NULL AND reason = 'rejected'"))?.n ?? 0;
      if (refs.length || waiting || deferred || rejected) {
        throw new Error(refs.length ? `references:${refs[0]}` : `held:waiting=${waiting},deferred=${deferred},rejected=${rejected}`);
      }
      await db.run('DELETE FROM sync_bootstrap_stage WHERE generation = ?', generation);
      return digests;
    }));
  } catch (e) {
    const detail = e instanceof Error ? e.message : 'apply-failed';
    const restarted = await autoRestartSnapshot(db, generation, detail);
    if (restarted) return { state: 'bootstrapping', detail: 'auto-restart', chunksDone: 0, chunksTotal: manifest.chunks.length };
    await requestBootstrapRetry(db, phoneClient, phoneUid);
    return { state: 'bootstrapping', detail: 'retry-requested', chunksDone: 0, chunksTotal: 0 };
  }

  // Verified. The ack is what lets the rules accept this phone's writes; the cursor starts at the cutoff, so
  // exactly the post-cutoff changes arrive next, each once in effect.
  const digest = sha256Hex(MERGE_ORDER.map((t) => `${t}:${mine[t]!.count}:${mine[t]!.digest}`).join('\n'));
  await putSetting(db, 'sync_bootstrap_ack_digest', digest);
  await txFor(db).run(async () => {
    await db.run(`INSERT INTO sync_cursor (peer, instance, seq, at) VALUES ('pc', ?, ?, ?)
                  ON CONFLICT(peer, instance) DO UPDATE SET seq = excluded.seq, at = excluded.at`,
      manifest.pcInstance, manifest.cutoffSeq, nowIso());
    await db.run("UPDATE change_log SET superseded_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE sent_at IS NULL AND superseded_at IS NULL");
    await setLocal(db, {
      state: 'verified', peer_instance: manifest.pcInstance, cutoff_seq: manifest.cutoffSeq,
      manifest_digest: sha256Hex(JSON.stringify(manifest.tables)), detail: null,
    });
  });
  await clearPendingBootstrapRetry(db);
  await dropSetting(db, 'sync_bootstrap_snapshot_derived');
  // Ack is bookkeeping for the PC, never a gate on verified local data: an older PC
  // version, a dead Google session or a transient write failure must not send the
  // phone back to verifying/re-download. Best-effort here, rewritten on later ticks.
  await phoneClient.patchDoc(`bootstrap/${generation}/meta/ack`, {
    generation, phoneUid, phoneInstance: await ensureInstance(db), digest, at: nowIso(),
  }).catch(() => undefined);
  await putSetting(db, VERIFIED_GENERATION_KEY, String(generation));
  await noteProgress(db, `${generation}:verified`);
  await writeBootstrapProgress(phoneClient, generation, phoneUid,
    applied.size, manifest.chunks.length,
    BOOTSTRAP_SECTIONS.map((s) => ({ key: s.key, label: s.label, state: 'done' as const })), 'verified');
  await updateSectionProgress(db, manifest,
    Object.fromEntries(MERGE_ORDER.map((tbl) => [tbl, manifest.tables[tbl]?.count ?? 0])));
  // Publish the post-transfer digest at once: the heartbeat at exchange start
  // still described the empty/pre-snapshot phone, and a supplier-aware digest
  // would otherwise trigger a needless reconcile generation on the PC.
  await recordHeartbeat(db, phoneClient, 'android').catch(() => false);
  return { state: 'verified', detail: null, chunksDone: applied.size, chunksTotal: manifest.chunks.length };
}


/** Rewrite the verified ack on later ticks if the first write was lost. */
export async function writeBootstrapAckIfVerified(
  db: ADb, phoneClient: FirestoreClient, phoneUid: string,
): Promise<void> {
  const local = await localBootstrap(db);
  if (local.state !== 'verified' || !local.generation) return;
  const digest = await setting(db, 'sync_bootstrap_ack_digest');
  if (!digest) return;
  if (Number(await setting(db, VERIFIED_GENERATION_KEY) ?? 0) !== local.generation) return;
  const sentAt = Date.parse(await setting(db, 'sync_bootstrap_ack_sent_at') ?? '');
  if (Number.isFinite(sentAt) && Date.now() - sentAt < 600_000) return;
  await phoneClient.patchDoc(`bootstrap/${local.generation}/meta/ack`, {
    generation: local.generation, phoneUid, phoneInstance: await ensureInstance(db), digest, at: nowIso(),
  }).catch(() => undefined);
  await putSetting(db, 'sync_bootstrap_ack_sent_at', nowIso()).catch(() => undefined);
}

/**
 * One source of truth for both progress bars (owner requirement): the PHONE writes what it
 * has actually received/applied to bootstrap/{generation}/meta/progress after every chunk,
 * and the computer's card reads that document — never its own staged/uploaded counts, which
 * ran ahead of the phone (sections "sent" on the PC while the phone still showed 0 of 2,
 * because the manifest is written last). Same chunksDone/chunksTotal/sections on both.
 */
export async function writeBootstrapProgress(
  client: FirestoreClient, generation: number, phoneUid: string,
  chunksDone: number, chunksTotal: number, sections: BootstrapSectionProgress[], state: string,
): Promise<void> {
  await client.patchDoc(`bootstrap/${generation}/meta/progress`, {
    generation, phoneUid, chunksDone, chunksTotal,
    sections: JSON.stringify(sections), state, at: nowIso(),
  }).catch(() => undefined); // progress reporting must never break the transfer itself
}

export interface PhoneBootstrapProgress {
  chunksDone: number; chunksTotal: number; sections: BootstrapSectionProgress[]; state: string;
}
export async function readBootstrapProgress(
  client: FirestoreClient, generation: number,
): Promise<PhoneBootstrapProgress | null> {
  const doc = await client.getDoc(`bootstrap/${generation}/meta/progress`).catch(() => null);
  if (!doc || Number(doc.fields.generation ?? 0) !== generation) return null;
  let sections: BootstrapSectionProgress[] = [];
  try { sections = JSON.parse(String(doc.fields.sections ?? '[]')) as BootstrapSectionProgress[]; } catch { sections = []; }
  return {
    chunksDone: Number(doc.fields.chunksDone ?? 0),
    chunksTotal: Number(doc.fields.chunksTotal ?? 0),
    sections: Array.isArray(sections) ? sections : [],
    state: String(doc.fields.state ?? ''),
  };
}

/** Computer side: mirror the phone-confirmed progress into local status storage. */
export async function refreshPhoneProgress(db: ADb, pcClient: FirestoreClient, generation: number): Promise<void> {
  const progress = await readBootstrapProgress(pcClient, generation);
  if (!progress) return;
  await putSetting(db, 'sync_bootstrap_chunks_done', String(progress.chunksDone));
  if (progress.chunksTotal > 0) await putSetting(db, 'sync_bootstrap_chunks_total', String(progress.chunksTotal));
  await putSetting(db, 'sync_bootstrap_sections', JSON.stringify(progress.sections));
}

/** Delete one generation's snapshot documents entirely: chunks, meta, manifest. */
export async function cleanupBootstrapGeneration(pcClient: FirestoreClient, generation: number): Promise<number> {
  let deleted = 0;
  const del = async (path: string) => { await pcClient.deleteDoc(path).then(() => { deleted += 1; }).catch(() => undefined); };
  const manifest = await readManifest(pcClient, generation).catch(() => null);
  for (const chunk of manifest?.chunks ?? []) await del(`bootstrap/${generation}/chunks/${chunk.id}`);
  for (const meta of ['progress', 'ack', 'retry-request']) await del(`bootstrap/${generation}/meta/${meta}`);
  await del(`bootstrap/${generation}`);
  return deleted;
}

/** Sweep every generation up to `through` (verified current + all older): server kept clean. */
export async function sweepBootstrapGenerations(pcClient: FirestoreClient, through: number): Promise<number> {
  let deleted = 0;
  const gens = await pcClient.listDocs('bootstrap').catch(() => []);
  for (const g of gens) {
    const n = Number(g.id);
    if (Number.isFinite(n) && n <= through) deleted += await cleanupBootstrapGeneration(pcClient, n);
  }
  if (!gens.some((g) => Number(g.id) === through)) deleted += await cleanupBootstrapGeneration(pcClient, through);
  return deleted;
}

/**
 * The computer sees the phone's ack: mark the phone verified in the control record and prune the snapshot chunks
 * The phone may already write — the rules accept its ack — so this is
 * bookkeeping and economy, not a gate the phone waits on.
 */
export async function checkBootstrapAck(db: ADb, pcClient: FirestoreClient): Promise<boolean> {
  const control = await readControl(pcClient);
  if (!control || control.phoneState !== 'bootstrapping') return false;
  const ack = await pcClient.getDoc(`bootstrap/${control.generation}/meta/ack`).catch(() => null);
  if (!ack || Number(ack.fields.generation ?? 0) !== control.generation
    || String(ack.fields.phoneUid ?? '') !== control.phoneUid) return false;
  await writeControl(pcClient, { ...control, phoneState: 'verified' });
  await setLocal(db, { state: 'verified', detail: null });
  // Data arrived, applied and verified on the phone (its ack): the snapshot
  // leaves the server entirely — chunks, manifest, progress, ack, and every
  // older generation. Nothing is deleted before this verified receipt.
  await sweepBootstrapGenerations(pcClient, control.generation);
  await db.run('DELETE FROM sync_bootstrap_stage WHERE generation = ?', control.generation);
  return true;
}

/**
 * Acknowledgements: after applying the peer's documents, a device says how far it got and which rows landed.
 * The sender advances each row's agreed baseline from what actually travelled — so the next edit's base is the
 * state both devices hold, and a price correction is judged against the agreed price, not a stale one.
 */
export interface AckRow { tbl: string; uid: string; seq: number }

export async function writeAck(
  client: FirestoreClient, role: DeviceRole, generation: number, peerInstance: string,
  throughSeq: number, rows: AckRow[],
): Promise<void> {
  await client.patchDoc(`acks/${role}`, {
    device: role, generation, peerInstance, throughSeq,
    rows: JSON.stringify(rows.slice(-1000)), at: nowIso(),
  });
}

export async function readAck(client: FirestoreClient, peer: DeviceRole): Promise<{ throughSeq: number; rows: AckRow[]; generation: number } | null> {
  const doc = await client.getDoc(`acks/${peer}`).catch(() => null);
  if (!doc) return null;
  let rows: AckRow[] = [];
  try { rows = JSON.parse(String(doc.fields.rows ?? '[]')) as AckRow[]; } catch { rows = []; }
  return { throughSeq: Number(doc.fields.throughSeq ?? 0), rows, generation: Number(doc.fields.generation ?? 0) };
}

const ACK_BASELINE_BATCH_SIZE = 200;

/** Advance agreed baselines for rows the peer confirmed. Idempotent; safe to run on every exchange. */
export async function advanceBaselinesFromAck(db: ADb, client: FirestoreClient, role: DeviceRole): Promise<number> {
  const peer: DeviceRole = role === 'pc' ? 'android' : 'pc';
  if (role === 'pc') {
    // Entries at/before the snapshot cutoff travelled inside the snapshot;
    // they are not pending steady-state work awaiting an ack.
    await db.run(`UPDATE change_log SET acked_at = COALESCE(acked_at, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
                  WHERE superseded_at IS NULL AND seq <= COALESCE((SELECT cutoff_seq FROM sync_bootstrap WHERE id = 1), 0)`).catch(() => undefined);
  }
  const unacked = (await db.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM change_log WHERE acked_at IS NULL AND superseded_at IS NULL AND sent_at IS NOT NULL").catch(() => null))?.n ?? 1;
  const seenEarly = Number(await setting(db, `sync_ack_seen:${peer}`) ?? 0) || 0;
  if (unacked === 0 && seenEarly > 0) return 0;
  const ack = await readAck(client, peer);
  if (!ack) return 0;
  const seenKey = `sync_ack_seen:${peer}`;
  const seen = Number(await setting(db, seenKey) ?? 0) || 0;
  let advanced = 0;
  const chunkCount = Math.ceil(ack.rows.length / ACK_BASELINE_BATCH_SIZE);
  for (let offset = 0; offset < ack.rows.length; offset += ACK_BASELINE_BATCH_SIZE) {
    const rows = ack.rows.slice(offset, offset + ACK_BASELINE_BATCH_SIZE);
    const isLastChunk = offset + rows.length >= ack.rows.length;
    await txFor(db).run(async () => {
      for (const row of rows) {
        if (row.seq <= seen) {
          await db.run("UPDATE change_log SET acked_at = COALESCE(acked_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE seq = ? AND tbl = ?", row.seq, row.tbl);
          continue;
        }
        const entry = await db.get<{ row_json: string | null; tbl: string; row_id: number }>(
          'SELECT row_json, tbl, row_id FROM change_log WHERE seq = ?', row.seq);
        if (!entry?.row_json || entry.tbl !== row.tbl) continue;
        const published = JSON.parse(entry.row_json) as Row;
        const publishedSnapshot = snapshotOf({ ...published, id: entry.row_id }, row.tbl);
        const stored = await db.get<{ snapshot: string }>(
          'SELECT snapshot FROM sync_row WHERE tbl = ? AND local_id = ?', row.tbl, entry.row_id);
        // The baseline already says exactly what travelled. Do not read the live
        // table or rewrite that baseline, which might have a newer local edit.
        if (stored?.snapshot !== publishedSnapshot) {
          const current = await db.get<Row>(`SELECT * FROM ${quote(row.tbl)} WHERE id = ?`, entry.row_id);
          if (!current) continue;
          // If nothing newer was typed here, the agreed state is the row as it stands; otherwise it is exactly what
          // travelled, and the newer edit will publish against that base.
          const agreed = snapshotOf(current, row.tbl) === publishedSnapshot
            ? current : { ...published, id: entry.row_id };
          await db.run(
            `INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?)
             ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot, synced_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
            row.tbl, entry.row_id, snapshotOf(agreed, row.tbl));
        }
        await db.run("UPDATE change_log SET acked_at = COALESCE(acked_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE seq = ?", row.seq);
        advanced += 1;
      }
      if (isLastChunk) {
        if (ack.throughSeq > 0) await db.run(
          "UPDATE change_log SET acked_at = COALESCE(acked_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE seq <= ? AND superseded_at IS NULL",
          ack.throughSeq);
        if (ack.throughSeq > seen) await putSetting(db, seenKey, String(ack.throughSeq));
      }
    });
    if (offset + rows.length < ack.rows.length) await new Promise<void>((resolve) => setImmediate(resolve));
  }
  // An empty row list can still carry a contiguous throughSeq watermark.
  if (chunkCount === 0) await txFor(db).run(async () => {
    if (ack.throughSeq > 0) await db.run(
      "UPDATE change_log SET acked_at = COALESCE(acked_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE seq <= ? AND superseded_at IS NULL",
      ack.throughSeq);
    if (ack.throughSeq > seen) await putSetting(db, seenKey, String(ack.throughSeq));
  });
  await clearSettledRepairTries(db);
  return advanced;
}

/**
 * A row the peer confirmed has nothing left to repair.
 *
 * resendTrapped counts its attempts per row so a row the other device genuinely refuses cannot become a publish loop.
 * Those counters are only about work still outstanding: once every entry for a row is acknowledged there is no
 * outstanding work, and a later trapped change to the same row must start its own count — otherwise the row is capped
 * for ever at three attempts it used up days ago, and the next change to it is never re-sent at all.
 */
export async function clearSettledRepairTries(db: ADb): Promise<number> {
  const open = `SELECT 'sync_repair_tries:' || tbl || ':' || row_id FROM change_log
                 WHERE acked_at IS NULL AND superseded_at IS NULL
                UNION ALL
                SELECT 'sync_repair_at:' || tbl || ':' || row_id FROM change_log
                 WHERE acked_at IS NULL AND superseded_at IS NULL`;
  const r = await db.run(`DELETE FROM settings
     WHERE (key LIKE 'sync_repair_tries:%' OR key LIKE 'sync_repair_at:%')
       AND key NOT IN (${open})`).catch(() => ({ changes: 0 } as { changes: number }));
  return r.changes;
}

/**
 * Server kept clean: change documents the peer acked (received+applied) are deleted; unacked ones never are,
 * so an offline peer loses nothing.
 * Only the computer prunes (the rules allow it), a bounded number per run, and never anything unacked.
 */
export async function pruneQueue(db: ADb, pcClient: FirestoreClient, control: ControlState): Promise<number> {
  if (control.phoneState !== 'verified') return 0;
  const lastPrune = Date.parse(await setting(db, 'sync_prune_last_at') ?? '');
  if (Number.isFinite(lastPrune) && Date.now() - lastPrune < 300_000) return 0;
  await putSetting(db, 'sync_prune_last_at', nowIso()).catch(() => undefined);
  const myAck = await readAck(pcClient, 'pc');          // how far the computer got in the phone's journal
  const phoneAck = await readAck(pcClient, 'android');  // how far the phone got in the computer's journal
  let deleted = 0;
  const pruneJournal = async (device: DeviceRole, instance: string, ackedThrough: number): Promise<void> => {
    const upto = ackedThrough; // acked = received+applied on the peer: delete, keep nothing
    if (upto <= 0 || !instance) return;
    const wmKey = `sync_pruned_through:${device}:${instance}`;
    const from = Number(await setting(db, wmKey) ?? 0) || 0;
    if (upto <= from) return;
    const names = await pcClient.changeNames(device, instance, from, upto, 200).catch(() => [] as string[]);
    for (const name of names) {
      await pcClient.deleteDoc(`changes/${name}`).then(() => { deleted += 1; }).catch(() => undefined);
    }
    if (names.length < 200) await putSetting(db, wmKey, String(upto)).catch(() => undefined);
  };
  await pruneJournal('pc', control.pcInstance, phoneAck?.throughSeq ?? 0);
  await pruneJournal('android', control.phoneInstance, myAck?.throughSeq ?? 0);
  // Bootstrap sweep at most once a day per generation (Spark economy); the
  // ack path above already cleaned the moment verification landed.
  const sweepKey = `sync_bootstrap_swept:${control.generation}`;
  const sweptAt = await setting(db, sweepKey).catch(() => null);
  if (!sweptAt) {
    deleted += await sweepBootstrapGenerations(pcClient, control.generation).catch(() => 0);
    await putSetting(db, sweepKey, nowIso()).catch(() => undefined);
  }
  return deleted;
}

/** The computer's journal rotated (restore): new generation, phone fenced until it pairs again. */
export async function writeControlEpoch(
  db: ADb, pcClient: FirestoreClient, control: ControlState, pcInstance: string,
): Promise<ControlState> {
  const next: ControlState = {
    ...control, generation: control.generation + 1, pcInstance,
    phoneUid: '', phoneInstance: '', phoneState: 'none', pairingCodeHash: '', pairingExpiresAt: '',
  };
  await writeControl(pcClient, next);
  await setLocal(db, { state: 'verified', generation: next.generation, peer_uid: null, peer_instance: null, detail: 'instance-rotated' });
  return next;
}
