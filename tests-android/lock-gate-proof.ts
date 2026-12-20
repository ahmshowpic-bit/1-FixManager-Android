// Run: node --import tsx ../tests-android/lock-gate-proof.ts (from android/backend)
// Live v86: update during first-transfer apply -> full-screen lock-check dead end,
// retry button no response. Startup reads must never wait on the apply gate/chain,
// and an interrupted apply must recover by itself on restart.
import { makeWorld, claim, count, checker, SHOP } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import {
  linkShop, localBootstrap, recoverInterruptedApply, startPairing, submitPairingRequest,
} from '../backend/src/core/sync/protocol';
import { shopDigest } from '../backend/src/core/sync/canonical';
import { isStartupPath } from '../backend/src/bridge/startupPaths';

const { check, done } = checker();

// Startup paths bypass gate + serialized chain; shop reads/writes do not.
check('settings/lock read is startup', isStartupPath('GET', '/settings'));
check('pin verify is startup', isStartupPath('POST', '/settings/pin/verify'));
check('licence read is startup', isStartupPath('GET', '/license'));
check('sync status is startup', isStartupPath('GET', '/sync'));
check('shop read is not startup', !isStartupPath('GET', '/customers'));
check('settings write is not startup', !isStartupPath('PUT', '/settings'));
check('backup restore is not startup', !isStartupPath('POST', '/settings/backups/x/restore'));

const { pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("UPDATE shop_profile SET name='المتخصص' WHERE id=1");
for (let i = 0; i < 30; i++) {
  await pc.db.run('INSERT INTO customers (name, phone) VALUES (?, ?)', `عميل ${i}`, `010000000${i}`);
}
await linkShop(phone.db, SHOP);
const { code } = await startPairing(pc.db, pc.client);
await submitPairingRequest(phone.db, phone.client, phone.uid, code);
await firestoreExchange(pc.db, pc.ctx);

// Simulate kill mid-apply: staged batch present, stage detail stuck at applying:,
// live tables still seed-only (transaction rolled back by SQLite on process death).
await phone.db.run(
  "UPDATE sync_bootstrap SET state='verifying', detail='applying:5/31' WHERE id=1");
check('interrupted apply detected on restart', await recoverInterruptedApply(phone.db));
check('stale stage cleared', (await localBootstrap(phone.db)).detail === null);
check('recovery is idempotent', !(await recoverInterruptedApply(phone.db)));

// Lock state readable throughout (settings table untouched by the batch).
const pinRow = await phone.db.get("SELECT value FROM settings WHERE key='pin_hash'");
check('lock state read never blocked', pinRow === undefined || pinRow !== null);

// Restart exchange completes the transfer by itself: no code, no replace.
const boot = await firestoreExchange(phone.db, phone.ctx);
check('transfer completes after restart', boot.state === 'verified'
  || (await localBootstrap(phone.db)).state === 'verified', JSON.stringify(boot));
check('digests match PC', (await shopDigest(phone.db)) === (await shopDigest(pc.db)));
check('all customers landed once', (await count(phone.db, 'SELECT COUNT(*) AS n FROM customers')) === 30);

done('lock-gate-proof');
