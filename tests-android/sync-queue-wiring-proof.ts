/**
 * The phone actually runs on the queue. Until now exchangeOverQueue had no caller and /sync/run went to Drive, so the new
 * transport was computer-only. This proves it through the REAL bridge the phone screen calls: a change made on the computer
 * arrives on the phone through the queue, and a change made on the phone arrives on the computer.
 * Run from backend/: npx tsx ../tests-android/sync-queue-wiring-proof.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { createFirestoreClient } from '../backend/src/core/sync/firestoreClient';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { MiniRouter, dispatch } from '../backend/src/bridge/miniexpress';
import { createErrorHandler } from '../backend/src/core/errors/errorHandler';
import { createSyncRouter } from '../frontend/src/bridge/syncRouter';
import { exchangeOverQueue, setQueueSession, type SyncPlatform } from '../frontend/src/lib/syncExchange';
import { fakeFirestore } from './firestore-fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qwire-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'src/migrations');
const open = (n: string) => { const o = openDatabase({ path: path.join(tmp, n), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return { db: o.db, adb: new NodeADb(o.db) }; };
const ph = open('ph.db'); const pc = open('pc.db');
const fake = await fakeFirestore();
const pcClient = createFirestoreClient({ projectId: 'demo', apiKey: 'k', baseUrl: fake.url });
await pcClient.useToken('owner', 'emulator-shop');

// the build's injected config: the shop project, and nothing else — a config carries no account and no password
process.env.FM_FIREBASE_CONFIG = JSON.stringify({ projectId: 'demo', apiKey: 'k', baseUrl: fake.url });

// the rule that replaced the account: a config alone opens nothing. Without a session the queue is not used at all.
const noSession = await exchangeOverQueue(ph.adb, 'android');
check('a config alone does not open the queue', noSession === null, JSON.stringify(noSession));

// the sign-in screen's client: a token from the Google consent, and the only way in
const phClient = createFirestoreClient({ projectId: 'demo', apiKey: 'k', baseUrl: fake.url });
phClient.useToken('owner', 'emulator-shop');
setQueueSession(phClient);

// the phone's own bridge, exactly what the settings screen calls
const router = new MiniRouter();
router.use('/sync', createSyncRouter(ph.adb, 'android' as unknown as SyncPlatform) as never);
router.use(createErrorHandler({ error: () => undefined }) as never);
const run = async () => await dispatch(router, 'POST', '/sync/run', {});

// nothing on the phone yet, and the computer has a customer
pc.db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد','01111245387')").run();
await firestoreExchange(pc.adb, pcClient, 'pc');

const first = await run();
check('the phone ran the exchange through its own /sync/run', first.status === 200, JSON.stringify(first.body).slice(0, 200));
check('and the computer\'s customer arrived through the queue',
  (ph.db.prepare("SELECT COUNT(*) AS n FROM customers WHERE name = 'محمد'").get() as { n: number }).n === 1,
  JSON.stringify((first.body as { data?: unknown }).data));

// and the other way: a change typed on the phone
ph.db.prepare("INSERT INTO categories (name) VALUES ('قسم من الموبايل')").run();
await run();
await firestoreExchange(pc.adb, pcClient, 'pc');
check('what the phone wrote reached the computer through the queue',
  (pc.db.prepare("SELECT COUNT(*) AS n FROM categories WHERE name = 'قسم من الموبايل'").get() as { n: number }).n === 1);

// and a second round trip still works, so nothing was one-shot
pc.db.prepare("INSERT INTO categories (name) VALUES ('قسم من الكومبيوتر')").run();
await firestoreExchange(pc.adb, pcClient, 'pc');
await run();
check('a second change from the computer arrives too',
  (ph.db.prepare("SELECT COUNT(*) AS n FROM categories WHERE name = 'قسم من الكومبيوتر'").get() as { n: number }).n === 1);

// a session from the sign-in screen keeps the queue working even with no config file on the device
delete process.env.FM_FIREBASE_CONFIG;
const withSession = await exchangeOverQueue(ph.adb, 'android');
check('a signed-in session alone is enough: the queue still runs', withSession !== null, JSON.stringify(withSession));

// and with neither a config nor a session the phone falls back to Drive exactly as before
setQueueSession(null);
const fallback = await exchangeOverQueue(ph.adb, 'android');
check('with no config and no session the queue is not used at all', fallback === null);

await fake.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
