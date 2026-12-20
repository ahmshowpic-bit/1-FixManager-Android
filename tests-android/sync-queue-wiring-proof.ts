// Run: npx tsx tests-android/sync-queue-wiring-proof.ts (from the repo root; also works from backend/)
//
// The phone runs on the queue, protocol 2 wiring: config alone opens nothing, a linked shop
// alone publishes nothing, pairing goes through the router with the code from the computer's
// screen, the snapshot verifies through /sync/run, and ordinary changes then flow both ways.
// There is no Drive fallback at any point: no config means no exchange, said plainly.
import http from 'node:http';
import { makeWorld, claim, count, checker, SHOP, type Device } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { linkShop, localBootstrap, startPairing } from '../backend/src/core/sync/protocol';
import { forgetDeviceToken } from '../backend/src/core/sync/deviceAuth';
import { exchangeOverQueue } from '../frontend/src/lib/syncExchange';
import { MiniRouter, dispatch } from '../backend/src/bridge/miniexpress';
import { createSyncRouter } from '../frontend/src/bridge/syncRouter';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('محمد','0100')");
const tick = async (d: Device) => firestoreExchange(d.db, d.ctx);

// no config: no exchange, and explicitly no Drive fallback
delete process.env.FM_FIREBASE_CONFIG;
await linkShop(phone.db, SHOP);
check('with no Firebase config there is no exchange and no Drive fallback',
  (await exchangeOverQueue(phone.db, 'android')) === null);

// config + linked shop, but unpaired: nothing touches the network
const auth = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      localId: phone.uid, idToken: phone.uid, refreshToken: 'refresh-stub', expiresIn: '3600',
      user_id: phone.uid, id_token: phone.uid, refresh_token: 'refresh-stub', expires_in: '3600',
    }));
  });
});
await new Promise<void>((r) => auth.listen(0, '127.0.0.1', r));
const authUrl = `http://127.0.0.1:${(auth.address() as { port: number }).port}`;
process.env.FM_FIREBASE_CONFIG = JSON.stringify({
  projectId: 'demo-shop', apiKey: 'test-key', baseUrl: fake.url, authBaseUrl: authUrl,
});
forgetDeviceToken();
const docsBefore = fake.docs.size;
const unpaired = await exchangeOverQueue(phone.db, 'android');
check('config and a linked shop alone publish nothing before pairing',
  unpaired?.state === 'unpaired' && unpaired.sent === 0 && fake.docs.size === docsBefore,
  JSON.stringify(unpaired));

// pairing through the router, with the code from the computer's screen
const router = new MiniRouter();
router.use('/sync', createSyncRouter(phone.db, 'android') as never);
const { code } = await startPairing(pc.db, pc.client);
const submitted = await dispatch(router, 'POST', '/sync/pairing/submit', { code }, {});
check('the pairing code is accepted through the router',
  submitted.status === 200 && (await localBootstrap(phone.db)).state !== 'unpaired',
  `status=${submitted.status} state=${(await localBootstrap(phone.db)).state}`);
await tick(pc);   // the computer approves and publishes the snapshot
const run = await dispatch(router, 'POST', '/sync/run', {}, {});
await tick(pc);
check('the snapshot downloads and verifies through /sync/run',
  (await localBootstrap(phone.db)).state === 'verified'
  && (await count(phone.db, "SELECT COUNT(*) AS n FROM customers WHERE name = 'محمد'")) === 1,
  `status=${run.status} state=${(await localBootstrap(phone.db)).state}`);

// ordinary changes flow both ways through the queue
await phone.db.run("INSERT INTO categories (name) VALUES ('جرابات')");
await dispatch(router, 'POST', '/sync/run', {}, {});
await tick(pc);
check('a phone change reaches the computer through the queue',
  (await count(pc.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'جرابات'")) === 1);
await pc.db.run("INSERT INTO categories (name) VALUES ('اسكرينات')");
await tick(pc);
await dispatch(router, 'POST', '/sync/run', {}, {});
check('and a computer change reaches the phone',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'اسكرينات'")) === 1);

// session/config removed again: still no fallback, the queue simply does not run
delete process.env.FM_FIREBASE_CONFIG;
check('removing the config stops the queue; it does not fall back to Drive',
  (await exchangeOverQueue(phone.db, 'android')) === null);

auth.close();
await fake.close();
done();
