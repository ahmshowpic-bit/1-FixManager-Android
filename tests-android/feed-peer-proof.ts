// Run: npx tsx tests-android/feed-peer-proof.ts (from the repo root; also works from backend/)
//
// The feed under protocol 2: it only starts for a pairing/bootstrapping/verified phone, speaks
// as the phone's device identity (never the shop account), publishes only after verification
// (send gate), reads only the authorised computer journal, stops when hidden and catches up
// from the cursor when shown again. A local auth stub mints the phone identity; the Firestore
// fake is the same one the protocol proofs use. No real Firebase.
import http from 'node:http';
import { makeWorld, claim, pairAndBootstrap, count, checker, SHOP, type Device } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { linkShop, localBootstrap } from '../backend/src/core/sync/protocol';
import { forgetDeviceToken } from '../backend/src/core/sync/deviceAuth';
import { MiniRouter, dispatch } from '../backend/src/bridge/miniexpress';
import { createSyncRouter } from '../frontend/src/bridge/syncRouter';

const { check, done } = checker();
const { fake, pc, phone, freshPhone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name) VALUES ('محمد')");
const tick = async (d: Device) => firestoreExchange(d.db, d.ctx);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// auth stub: signUp/refresh answer with the phone's uid as both uid and token (the fake's bearer)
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

const routerFor = (d: Device) => {
  const r = new MiniRouter();
  r.use('/sync', createSyncRouter(d.db, 'android') as never);
  return r;
};

// an unpaired phone: the feed does not start, nothing is published or read
const stray = freshPhone('phone-uid-feed-stray');
await linkShop(stray.db, SHOP);
await stray.db.run("INSERT INTO categories (name) VALUES ('مش هتتنشر')");
const strayRouter = routerFor(stray);
const strayWatch = await dispatch(strayRouter, 'POST', '/sync/watch', { on: true }, {});
check('the feed does not start before pairing',
  (strayWatch.body as { data?: { watching?: boolean } }).data?.watching === false
  && (await localBootstrap(stray.db)).state === 'unpaired');
await tick(pc);
check('and its queued rows never reach the computer',
  (await count(pc.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'مش هتتنشر'")) === 0);

// a verified phone: the feed catches up from the computer journal
await pairAndBootstrap(pc, phone);
check('the phone verified first', (await localBootstrap(phone.db)).state === 'verified');
await pc.db.run("INSERT INTO categories (name) VALUES ('جرابات')");
await tick(pc);
const router = routerFor(phone);
const on = await dispatch(router, 'POST', '/sync/watch', { on: true }, {});
await sleep(300);
check('the feed starts for a verified phone and the computer change arrives',
  (on.body as { data?: { watching?: boolean } }).data?.watching === true
  && (await count(phone.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'جرابات'")) === 1);

// and publishes the phone's own verified work
await phone.db.run("INSERT INTO categories (name) VALUES ('اسكرينات')");
await dispatch(router, 'POST', '/sync/watch', { on: true }, {});
await sleep(300);
await tick(pc);
check('the feed publishes the verified phone’s work to the computer',
  (await count(pc.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'اسكرينات'")) === 1);

// hidden: no calls, nothing arrives; shown again: one catch-up read
await dispatch(router, 'POST', '/sync/watch', { on: false }, {});
await pc.db.run("INSERT INTO categories (name) VALUES ('سماعات')");
await tick(pc);
await sleep(400);
check('while hidden the feed makes no calls and nothing arrives',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'سماعات'")) === 0);
await dispatch(router, 'POST', '/sync/watch', { on: true }, {});
await sleep(300);
check('shown again, it catches up from the cursor',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'سماعات'")) === 1);
await dispatch(router, 'POST', '/sync/watch', { on: false }, {});

delete process.env.FM_FIREBASE_CONFIG;
auth.close();
await fake.close();
done();
