/**
 * The phone watches the queue while the app is open. Through the REAL bridge: a change made on the computer lands on the phone
 * without another /sync/run, the same document arriving again by the drain applies nothing new, and a watch that is stopped
 * (the app went to the background) is picked up again on resume from the cursor.
 * Run from backend/: npx tsx ../tests-android/sync-listener-proof.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { createFirestoreClient } from '../backend/src/core/sync/firestoreClient';
import { firestoreExchange, applyRemote } from '../backend/src/core/sync/firestore';
import { MiniRouter, dispatch } from '../backend/src/bridge/miniexpress';
import { createErrorHandler } from '../backend/src/core/errors/errorHandler';
import { createSyncRouter } from '../frontend/src/bridge/syncRouter';
import type { SyncPlatform } from '../frontend/src/lib/syncExchange';
import { fakeFirestore } from './firestore-fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'watchp-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'src/migrations');
const open = (n: string) => { const o = openDatabase({ path: path.join(tmp, n), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return { db: o.db, adb: new NodeADb(o.db) }; };
const ph = open('ph.db'); const pc = open('pc.db');
const fake = await fakeFirestore();
const pcClient = createFirestoreClient({ projectId: 'demo', apiKey: 'k', baseUrl: fake.url });
await pcClient.signIn('s@e.test', 'pw');
process.env.FM_FIREBASE_CONFIG = JSON.stringify({ projectId: 'demo', apiKey: 'k', baseUrl: fake.url, email: 's@e.test', password: 'pw' });

const router = new MiniRouter();
router.use('/sync', createSyncRouter(ph.adb, 'android' as unknown as SyncPlatform) as never);
router.use(createErrorHandler({ error: () => undefined }) as never);
const call = (p: string, body: unknown = {}) => dispatch(router, 'POST', p, body);
const cats = () => (ph.db.prepare('SELECT name FROM categories ORDER BY name').all() as Array<{ name: string }>).map((r) => r.name);

// both devices are known to each other
await firestoreExchange(ph.adb, pcClient as never, 'phone').catch(() => undefined);
await firestoreExchange(pc.adb, pcClient, 'pc');
await call('/sync/run');                                    // the phone's own open, which starts the watch

// the computer types something while the phone is open: no /sync/run on the phone, the watch does it
pc.db.prepare("INSERT INTO categories (name) VALUES ('قسم من الكومبيوتر')").run();
await firestoreExchange(pc.adb, pcClient, 'pc');
const watchOn = await call('/sync/watch', { on: true });     // a resume: catches up from the cursor in one read
check('the phone watches the queue through its own bridge', watchOn.status === 200 && (watchOn.body as { data?: { watching?: boolean } }).data?.watching === true, JSON.stringify(watchOn.body));
check('and the computer\'s change is on the phone without another run', cats().includes('قسم من الكومبيوتر'), JSON.stringify(cats()));

// the same document again by the drain: nothing new
const drain = await applyRemote(ph.adb, pcClient as never, 'pc');
check('the same change arriving by the drain applies nothing new', drain.read === 0, JSON.stringify(drain));

// the app goes to the background: the watch stops
const off = await call('/sync/watch', { on: false });
check('the watch stops when the app goes to the background', off.status === 200 && (off.body as { data?: { watching?: boolean } }).data?.watching === false, JSON.stringify(off.body));

// and the next open still syncs (the run-on-open path), even though the watch was killed
pc.db.prepare("INSERT INTO categories (name) VALUES ('قسم بعد ما الواتش وقف')").run();
await firestoreExchange(pc.adb, pcClient, 'pc');
await call('/sync/run');
check('after the watch stopped, the run-on-open path still brings the change', cats().includes('قسم بعد ما الواتش وقف'), JSON.stringify(cats()));

await fake.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
