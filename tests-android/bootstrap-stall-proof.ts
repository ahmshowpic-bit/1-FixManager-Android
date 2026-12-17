// Run: node --import tsx ../tests-android/bootstrap-stall-proof.ts (from android/backend)
//
// Live-trial stall, 17 Dec 2026 ~22:17 EET: PC card bootstrapping, sending chunk 1 of 2,
// sections marked sent; phone card receiving الرئيسية وصل 0 من 2, then flipping back to
// verify-failed «الموبايل ده عليه بيانات من قبل» with the code input visible. Earlier:
// a made-up pairing code, then the real code, PC clock 1h ahead then corrected, PC updated
// mid-bootstrap.
//
// Root causes pinned here:
//  1. The phone trusted its local generation blindly. In verify-failed/bootstrapping it
//     downloaded the OLD generation's manifest (or refused phone-has-data against it) and
//     never reconciled with the control record, while the PC bootstrapped a NEWER
//     generation with the pairing button disabled — a silent deadlock, and stale section
//     progress from the old generation rendered beside the refusal (the flip-flop).
//  2. waiting-manifest / waiting-chunk returned without recording state or progress time:
//     no stall detection, the card showed stale totals forever. The manifest is written
//     last, so PC "sections sent" are not receivable until it lands; a hung chunk upload
//     (fetch had no timeout) froze the PC tick and the phone waited silently.
//  3. The SDK listener applied peer changes in ANY bootstrap state (matching generation
//     only), so post-cutoff changes could land in a half-transferred phone before verify.
//
// Required: reconcile generation with the control record every tick; one clear actionable
// state (download+verify, or pairing, or verify-failed with replace and no stale sections);
// stall surfaced after no progress; listener applies only once verified.
import { makeWorld, claim, count, checker, SHOP } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import {
  bootstrapStatus, downloadBootstrap, linkShop, localBootstrap, readControl,
  refreshPhoneProgress, replacePhoneDataWithPcSnapshot, startPairing, submitPairingRequest,
} from '../backend/src/core/sync/protocol';
import * as listen from '../backend/src/core/sync/firestoreListen';

const { check, done } = checker();
const { pc, phone, freshPhone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('عميل الكومبيوتر','01000000010')");
await pc.db.run("UPDATE shop_profile SET name = 'المتخصص', phone = '01145194588' WHERE id = 1");
await linkShop(phone.db, SHOP);

// --- made-up code first, then the real code; PC clock 1h ahead (expiry written +1h) ---
const first = await startPairing(pc.db, pc.client);
await submitPairingRequest(phone.db, phone.client, phone.uid, '000000');
await firestoreExchange(pc.db, pc.ctx); // rejects the made-up code, window stays open
const rejectedTick = await firestoreExchange(phone.db, phone.ctx);
check('made-up code is rejected with a clear pairing state',
  rejectedTick.state === 'pairing' && rejectedTick.detail === 'pairing-rejected',
  JSON.stringify(rejectedTick));
await submitPairingRequest(phone.db, phone.client, phone.uid, first.code);
await firestoreExchange(pc.db, pc.ctx); // approves + publishes generation G
const control1 = await readControl(pc.client);
const gen1 = control1!.generation;

// --- phone is stuck in verify-failed on the OLD generation with stale section progress
//     (the live flip-flop): tick must reconcile with the control record, adopt G, verify.
await phone.db.run("UPDATE sync_bootstrap SET state = 'verify-failed', generation = ?, detail = 'phone-has-data' WHERE id = 1", gen1 - 1);
await phone.db.run(`INSERT INTO settings (key, value) VALUES ('sync_bootstrap_sections', ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  JSON.stringify([{ key: 'home', label: 'الرئيسية والدرج والأرباح', state: 'current' }]));
await phone.db.run(`INSERT INTO settings (key, value) VALUES ('sync_bootstrap_chunks_total', '2')
  ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
const reconciled = await firestoreExchange(phone.db, phone.ctx);
check('verify-failed phone reconciles to the authorised generation and verifies',
  reconciled.state === 'verified' && (await localBootstrap(phone.db)).generation === gen1,
  JSON.stringify(reconciled));

// --- waiting-manifest is recorded, stall is surfaced, retry after manifest lands verifies
const second = await startPairing(pc.db, pc.client);
await submitPairingRequest(phone.db, phone.client, phone.uid, second.code);
// approve WITHOUT publishing: write control like approvePairingIfAny but skip publishBootstrap
// by approving through a PC tick whose manifest we then delete is complex; instead approve
// normally, then delete the manifest doc to simulate PC mid-upload (manifest written last).
await firestoreExchange(pc.db, pc.ctx);
const control2 = await readControl(pc.client);
const gen2 = control2!.generation;
await pc.client.deleteDoc(`bootstrap/${gen2}`);
const waiting = await firestoreExchange(phone.db, phone.ctx);
check('waiting for manifest is a recorded bootstrapping state, not silent',
  waiting.state === 'bootstrapping' && waiting.detail === 'waiting-manifest'
  && (await localBootstrap(phone.db)).detail === 'waiting-manifest',
  JSON.stringify(waiting));
const freshStatus = await bootstrapStatus(phone.db, 'android') as unknown as Record<string, unknown>;
check('no stall claimed while progress is fresh', freshStatus.stalled === false,
  JSON.stringify(freshStatus.stalled));
// backdate last-progress by 10 minutes: the card must now say it is stalled
await phone.db.run(`INSERT INTO settings (key, value) VALUES ('sync_bootstrap_progress_at', ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  new Date(Date.now() - 10 * 60_000).toISOString());
const stalledStatus = await bootstrapStatus(phone.db, 'android') as unknown as Record<string, unknown>;
check('stall surfaced after no progress', stalledStatus.stalled === true,
  JSON.stringify(stalledStatus.stalled));
// PC finishes publishing (next PC tick republishes because manifest is missing); phone retry verifies
await firestoreExchange(pc.db, pc.ctx);
const retried = await firestoreExchange(phone.db, phone.ctx);
check('retry after manifest lands downloads and verifies',
  retried.state === 'verified' && (await localBootstrap(phone.db)).generation === gen2,
  JSON.stringify(retried));

// --- genuine owner data: one stable actionable state, no stale sections, replace offered
const own = freshPhone('phone-uid-stall-own');
await linkShop(own.db, SHOP);
await own.db.run("INSERT INTO customers (name, phone) VALUES ('عميل صاحب الموبايل','01000000077')");
await own.db.run(`INSERT INTO settings (key, value) VALUES ('sync_bootstrap_sections', ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  JSON.stringify([{ key: 'home', label: 'الرئيسية والدرج والأرباح', state: 'current' }]));
const third = await startPairing(pc.db, pc.client);
await submitPairingRequest(own.db, own.client, own.uid, third.code);
await firestoreExchange(pc.db, pc.ctx);
const refused = await firestoreExchange(own.db, own.ctx);
const refusedAgain = await firestoreExchange(own.db, own.ctx);
const ownStatus = await bootstrapStatus(own.db, 'android');
check('genuine data refusal is stable across ticks (no flip-flop)',
  refused.state === 'verify-failed' && refusedAgain.state === 'verify-failed'
  && refused.detail === 'phone-has-data' && refusedAgain.detail === 'phone-has-data',
  JSON.stringify([refused, refusedAgain]));
check('refusal carries no stale section progress and offers replace',
  ownStatus.sections.length === 0 && ownStatus.canReplace === true,
  JSON.stringify(ownStatus));
check('genuine data intact after refusal',
  (await count(own.db, "SELECT COUNT(*) AS n FROM customers WHERE phone = '01000000077'")) === 1);
// the actionable path works: replace, then pairing completes
await replacePhoneDataWithPcSnapshot(own.db);
const fourth = await startPairing(pc.db, pc.client);
await submitPairingRequest(own.db, own.client, own.uid, fourth.code);
await firestoreExchange(pc.db, pc.ctx);
const ownBoot = await firestoreExchange(own.db, own.ctx);
check('replace then re-pair verifies', ownBoot.state === 'verified', JSON.stringify(ownBoot));

// --- listener gate: peer changes apply only once verified
const gate = (listen as unknown as Record<string, unknown>).listenerMayApply;
check('listener gate exists', typeof gate === 'function');
if (typeof gate === 'function') {
  const g = gate as (state: string) => boolean;
  check('listener applies only in verified state',
    g('verified') === true && g('bootstrapping') === false && g('verify-failed') === false
    && g('pairing') === false && g('unpaired') === false && g('fenced') === false);
}

// --- one source of truth: PC bar = phone-confirmed received, identical numbers/sections
const partialPhone = freshPhone('phone-uid-progress');
await linkShop(partialPhone.db, SHOP);
const fifth = await startPairing(pc.db, pc.client);
await submitPairingRequest(partialPhone.db, partialPhone.client, partialPhone.uid, fifth.code);
await firestoreExchange(pc.db, pc.ctx); // PC publishes; phone has received nothing yet
await refreshPhoneProgress(pc.db, pc.client, (await readControl(pc.client))!.generation);
const pcBefore = await bootstrapStatus(pc.db, 'pc');
check('PC bar shows 0 received before phone downloads (not uploaded count)',
  pcBefore.chunksDone === 0, JSON.stringify(pcBefore.chunksDone));
await firestoreExchange(partialPhone.db, partialPhone.ctx); // phone downloads + verifies, writes progress
await refreshPhoneProgress(pc.db, pc.client, (await readControl(pc.client))!.generation);
const pcAfter = await bootstrapStatus(pc.db, 'pc');
const phoneAfter = await bootstrapStatus(partialPhone.db, 'android');
check('PC and phone bars match after transfer (chunks + sections identical)',
  pcAfter.chunksDone === phoneAfter.chunksDone && pcAfter.chunksTotal === phoneAfter.chunksTotal
  && JSON.stringify(pcAfter.sections) === JSON.stringify(phoneAfter.sections),
  JSON.stringify({ pc: [pcAfter.chunksDone, pcAfter.chunksTotal], phone: [phoneAfter.chunksDone, phoneAfter.chunksTotal] }));

done();
