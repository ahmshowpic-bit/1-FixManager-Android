// Run: node --import tsx ../tests-android/retry-clean-proof.ts (from android/backend)
// Owner rule: «اعادة المحاولة المفروض تلغي اي شغل كان مكتمل» — retry discards staged
// chunks/markers/progress and requests a FRESH generation; automatic stall recovery
// does the same. Live v84: 100% staged, verifying stalled, retry returned to same banner.
import { makeWorld, claim, count, checker, SHOP } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import {
  bootstrapStatus, linkShop, localBootstrap, requestBootstrapRetry,
  startPairing, submitPairingRequest,
} from '../backend/src/core/sync/protocol';
import { shopDigest } from '../backend/src/core/sync/canonical';

const { check, done } = checker();

async function stagedStall(auto: boolean) {
  const { fake, pc, phone } = await makeWorld();
  await claim(pc);
  await pc.db.run("INSERT INTO customers (name, phone) VALUES ('عميل أ','01000000001'),('عميل ب','01000000002')");
  await linkShop(phone.db, SHOP);
  const { code } = await startPairing(pc.db, pc.client);
  await submitPairingRequest(phone.db, phone.client, phone.uid, code);
  await firestoreExchange(pc.db, pc.ctx); // approve + publish
  const gen = (await localBootstrap(pc.db)).generation;
  await phone.db.run("UPDATE sync_bootstrap SET generation=?, device_uid=? WHERE id=1", gen, phone.uid);
  // Simulate live v84: complete staged batch, verifying, no progress, home zeros.
  await phone.db.run("INSERT INTO sync_bootstrap_stage (generation, tbl, uid, row) VALUES (?, 'customers', 'stale', '{}')", gen);
  await phone.db.run("INSERT INTO sync_bootstrap_chunk (generation, chunk_id) VALUES (?, 'c0000')", gen);
  await phone.db.run("INSERT INTO settings (key, value) VALUES ('sync_bootstrap_chunks_total','1') ON CONFLICT(key) DO UPDATE SET value='1'");
  await phone.db.run("INSERT INTO settings (key, value) VALUES ('sync_bootstrap_progress_at', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    new Date(Date.now() - 10 * 60_000).toISOString());
  await phone.db.run("UPDATE sync_bootstrap SET state='verifying', detail='digest:customers' WHERE id=1");
  check(`${auto ? 'auto' : 'manual'} precondition: stalled verifying at 100%`,
    (await bootstrapStatus(phone.db, 'android')).stalled === true);

  if (auto) {
    const tick = await firestoreExchange(phone.db, phone.ctx);
    check('auto stall discards work and requests fresh generation',
      tick.state === 'bootstrapping' && tick.detail === 'retry-requested', JSON.stringify(tick));
  } else {
    check('manual retry accepted', await requestBootstrapRetry(phone.db, phone.client, phone.uid) === true);
  }
  check('staged work cancelled', (await count(phone.db, 'SELECT COUNT(*) AS n FROM sync_bootstrap_stage')) === 0
    && (await count(phone.db, 'SELECT COUNT(*) AS n FROM sync_bootstrap_chunk')) === 0);
  const status = await bootstrapStatus(phone.db, 'android');
  check('progress reset, no old 100%', status.chunksDone === 0 && status.chunksTotal === 0, JSON.stringify(status));
  check('retry request written for PC',
    [...fake.docs.keys()].some((k) => k.endsWith(`/bootstrap/${gen}/meta/retry-request`)));

  // Old PC (one version behind) ignoring retry-request: phone waits clean, never
  // re-verifies the cancelled batch and never asks code/replace.
  const waiting = await firestoreExchange(phone.db, phone.ctx);
  check('older PC: waits clean without re-applying cancelled work',
    waiting.state === 'bootstrapping' && waiting.detail === 'retry-requested'
    && (await count(phone.db, 'SELECT COUNT(*) AS n FROM customers')) === 0, JSON.stringify(waiting));

  await firestoreExchange(pc.db, pc.ctx); // PC increments generation + fresh snapshot
  const pcGen = (await localBootstrap(pc.db)).generation;
  check('PC published fresh generation, same phone, no code', pcGen === gen + 1, `${gen}->${pcGen}`);
  const boot = await firestoreExchange(phone.db, phone.ctx);
  check('fresh batch applies and phone unlocks (verified)',
    boot.state === 'verified' || (await localBootstrap(phone.db)).state === 'verified', JSON.stringify(boot));
  check('data complete and digests match PC',
    (await count(phone.db, 'SELECT COUNT(*) AS n FROM customers')) === 2
    && (await shopDigest(phone.db)) === (await shopDigest(pc.db)));
  await fake.close();
}

await stagedStall(false);
await stagedStall(true);
done();
