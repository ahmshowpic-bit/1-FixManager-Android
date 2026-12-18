// Run: node --import tsx ../tests-android/presence-proof.ts (from android/backend)
// Live v87: owner closed the PC app, phone still said «الكمبيوتر متصل الآن»
// over a receiving spinner — presence was derived from local progress, not a
// peer heartbeat. Proof with a fake clock: fresh heartbeat = connected,
// expired = offline + last-seen + transfer paused (not receiving, not
// discarded as stalled), resume automatically when the peer returns, and
// heartbeat writes are bounded well inside the Spark free plan.
import { makeWorld, claim, count, checker, SHOP } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import {
  bootstrapStatus, isBootstrapStalled, linkShop, localBootstrap,
  startPairing, submitPairingRequest,
} from '../backend/src/core/sync/protocol';
import {
  HEARTBEAT_INTERVAL_MS, PRESENCE_EXPIRY_MS, peerPresence, presenceDue,
  recordHeartbeat, refreshPeerPresence,
} from '../backend/src/core/sync/presence';

const { check, done } = checker();
const T0 = Date.parse('2026-12-18T17:40:00.000Z');

// --- pure judgement, fake clock ---
check('never seen = unknown, not offline', peerPresence(null, T0).peerOnline === null);
check('fresh heartbeat = connected',
  peerPresence(new Date(T0).toISOString(), T0 + 30_000).peerOnline === true);
check('heartbeat inside expiry = connected',
  peerPresence(new Date(T0).toISOString(), T0 + PRESENCE_EXPIRY_MS - 1).peerOnline === true);
check('expired heartbeat = offline with last seen kept', (() => {
  const p = peerPresence(new Date(T0).toISOString(), T0 + PRESENCE_EXPIRY_MS + 60_000);
  return p.peerOnline === false && p.peerLastSeenAt === new Date(T0).toISOString();
})());
check('write cadence bounded at one per interval',
  presenceDue(new Date(T0).toISOString(), T0 + HEARTBEAT_INTERVAL_MS - 1, HEARTBEAT_INTERVAL_MS) === false
  && presenceDue(new Date(T0).toISOString(), T0 + HEARTBEAT_INTERVAL_MS, HEARTBEAT_INTERVAL_MS) === true);

const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('عميل أ','01000000001')");
await linkShop(phone.db, SHOP);
const { code } = await startPairing(pc.db, pc.client);
await submitPairingRequest(phone.db, phone.client, phone.uid, code);
await firestoreExchange(pc.db, pc.ctx); // approve + publish + PC heartbeat

// --- heartbeat write bound on the real client/rules ---
await pc.db.run("DELETE FROM settings WHERE key = 'sync_presence_own_at'");
check('first heartbeat writes', await recordHeartbeat(pc.db, pc.client, 'pc', T0) === true);
check('immediate second tick does not write', await recordHeartbeat(pc.db, pc.client, 'pc', T0 + 5_000) === false);
check('tick inside interval does not write',
  await recordHeartbeat(pc.db, pc.client, 'pc', T0 + HEARTBEAT_INTERVAL_MS - 1) === false);
check('write resumes after interval',
  await recordHeartbeat(pc.db, pc.client, 'pc', T0 + HEARTBEAT_INTERVAL_MS) === true);
check('heartbeat landed in devices/pc', [...fake.docs.keys()].some((k) => k.endsWith('/devices/pc')));

// --- phone sees the open computer, then the closed one ---
const gen = (await localBootstrap(pc.db)).generation;
await phone.db.run("UPDATE sync_bootstrap SET generation=?, device_uid=?, state='bootstrapping', detail='waiting-manifest' WHERE id=1",
  gen, phone.uid);
const seenOpen = await refreshPeerPresence(phone.db, phone.client, 'android');
check('open computer = connected on phone', seenOpen.peerOnline === true, JSON.stringify(seenOpen));
let status = await bootstrapStatus(phone.db, 'android');
check('status: connected, not paused', status.peerOnline === true && status.transferPaused === false,
  JSON.stringify({ peerOnline: status.peerOnline, transferPaused: status.transferPaused }));

// Owner closes the PC: heartbeat stops, expiry passes (fake clock +3min).
const seenClosed = await refreshPeerPresence(phone.db, phone.client, 'android', null, Date.now() + 3 * 60_000);
check('closed computer = offline after expiry', seenClosed.peerOnline === false && !!seenClosed.peerLastSeenAt,
  JSON.stringify(seenClosed));
// store the expired judgement as the status route would read it a minute later
await phone.db.run(`INSERT INTO settings (key, value) VALUES ('sync_presence_peer_at', ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  new Date(Date.now() - 4 * 60_000).toISOString());
status = await bootstrapStatus(phone.db, 'android');
check('status: offline + last seen + transfer paused, not receiving',
  status.peerOnline === false && !!status.peerLastSeenAt && status.transferPaused === true,
  JSON.stringify({ peerOnline: status.peerOnline, transferPaused: status.transferPaused }));

// Paused is not stalled: staged work survives a closed PC, no clean-retry discard.
await phone.db.run("UPDATE sync_bootstrap SET detail='retry-requested' WHERE id=1");
await phone.db.run(`INSERT INTO settings (key, value) VALUES ('sync_bootstrap_retry_pending', ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  JSON.stringify({ generation: gen, nonce: 'presence-proof', at: new Date().toISOString() }));
await phone.db.run(`INSERT INTO settings (key, value) VALUES ('sync_bootstrap_progress_at', ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  new Date(Date.now() - 10 * 60_000).toISOString());
check('offline peer: not stalled', await isBootstrapStalled(phone.db) === false);
const pausedTick = await firestoreExchange(phone.db, phone.ctx);
check('paused tick waits for PC, no stall discard, no verify of cancelled work',
  pausedTick.state === 'bootstrapping' && pausedTick.detail === 'retry-requested'
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM customers')) === 0,
  JSON.stringify(pausedTick));

// --- computer returns: heartbeat fresh again, transfer resumes by itself ---
await pc.db.run("DELETE FROM settings WHERE key = 'sync_presence_own_at'");
await firestoreExchange(pc.db, pc.ctx); // fresh heartbeat + fresh generation for the retry
await phone.db.run("DELETE FROM settings WHERE key = 'sync_presence_peer_read_at'");
const seenBack = await refreshPeerPresence(phone.db, phone.client, 'android');
check('returned computer = connected again', seenBack.peerOnline === true, JSON.stringify(seenBack));
const resumed = await firestoreExchange(phone.db, phone.ctx);
check('transfer resumes and verifies with no owner step',
  resumed.state === 'verified' || (await localBootstrap(phone.db)).state === 'verified',
  JSON.stringify(resumed));
check('data arrived once', (await count(phone.db, 'SELECT COUNT(*) AS n FROM customers')) === 1);
status = await bootstrapStatus(phone.db, 'android');
check('status after resume: connected, not paused',
  status.peerOnline === true && status.transferPaused === false);

// --- computer side: phone presence line data, fresh and expired ---
await pc.db.run("DELETE FROM settings WHERE key = 'sync_presence_peer_read_at'");
await firestoreExchange(pc.db, pc.ctx); // reads phone heartbeat
let pcStatus = await bootstrapStatus(pc.db, 'pc');
check('PC sees open phone connected', pcStatus.peerOnline === true, JSON.stringify(pcStatus.peerOnline));
await pc.db.run("UPDATE sync_bootstrap SET state='bootstrapping' WHERE id=1");
await pc.db.run(`INSERT INTO settings (key, value) VALUES ('sync_presence_peer_at', ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  new Date(Date.now() - 4 * 60_000).toISOString());
pcStatus = await bootstrapStatus(pc.db, 'pc');
check('PC sees closed phone offline + paused, not sending',
  pcStatus.peerOnline === false && !!pcStatus.peerLastSeenAt && pcStatus.transferPaused === true,
  JSON.stringify({ peerOnline: pcStatus.peerOnline, transferPaused: pcStatus.transferPaused }));

// jitter hysteresis: heartbeats landing 45-90s apart (busy tick/slow network)
// never flip presence offline; only true expiry does
{
  let seen = T0; let flapped = false;
  for (const gap of [45_000, 75_000, 90_000, 60_000, 85_000]) {
    for (let t = seen + 15_000; t < seen + gap; t += 15_000) {
      if (peerPresence(new Date(seen).toISOString(), t).peerOnline !== true) flapped = true;
    }
    seen += gap;
  }
  check('presence no flap under normal heartbeat jitter', !flapped);
  check('presence offline only after true expiry', peerPresence(new Date(seen).toISOString(), seen + PRESENCE_EXPIRY_MS + 1).peerOnline === false);
}
await fake.close();
done();
