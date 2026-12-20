// Run: npx tsx ../tests-android/sync-restore-proof.ts (from backend/) — the queue comes back by itself after a restart.
// The defect this covers: the session lived only in memory, so the listener worked only in the run where he tapped the link,
// and every other launch was silently dead. A restart is modelled as fresh module state: the session is null again.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { MiniRouter, dispatch } from '../backend/src/bridge/miniexpress';
import { createErrorHandler } from '../backend/src/core/errors/errorHandler';
import { createSyncRouter } from '../frontend/src/bridge/syncRouter';
import { ensureQueueClient, hasQueueSession, setQueueSession, type SyncPlatform } from '../frontend/src/lib/syncExchange';
import { restoreQueueSession } from '../frontend/src/lib/firebaseAuth';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'restore-android-'));
const o = openDatabase({ path: path.join(tmp, 'ph.db'), key: crypto.randomBytes(32) });
migrate({ db: o.db, dir: path.join(process.cwd(), 'src/migrations'), capabilities: { sqliteVersion: '3.50', fts5: true, fts5Trigram: true } });
const db = new NodeADb(o.db);
const cfg = { projectId: 'demo', apiKey: 'k' } as const;

// the SDK's own persistence: after a restart it hands back the user he already signed in as, with a fresh id token
const user = { uid: 'shop-1', getIdToken: async () => 'tok-after-restart' };
let handed: { token: string; uid: string } | null = null;
const fakeClient = { useToken: (token: string, uid: string) => { handed = { token, uid }; }, shopId: () => 'shop-1' };
const deps = (u: typeof user | null) => ({
  // the fake auth only has to accept the follow-up subscription the restore sets up for token refreshes
  authFor: () => ({ onIdTokenChanged: () => () => undefined }) as never,
  clientFor: () => fakeClient as never,
  waitForUser: async () => u as never,
});

// a restart: no session in memory, and nothing on screen has been tapped
setQueueSession(null);
check('after a restart there is no session yet, which is the state that used to stay empty', hasQueueSession() === false);
check('so the queue is not used before the restore', (await ensureQueueClient()) === null);

const restored = await restoreQueueSession(cfg as never, deps(user));
check('the launch path restores the session from the SDK, with no tap from him', restored?.uid === 'shop-1' && hasQueueSession(), JSON.stringify(restored));
check('and the queue client got a fresh id token from that session', handed?.token === 'tok-after-restart' && handed?.uid === 'shop-1', JSON.stringify(handed));
check('the queue now runs on the restored client', (await ensureQueueClient()) !== null);

// signed out (or the SDK has nobody): nothing is invented
setQueueSession(null);
const none = await restoreQueueSession(cfg as never, deps(null));
check('with nobody signed in the restore says so instead of pretending', none === null && !hasQueueSession());

// and the card can see why the listener is not running, instead of a silent dead feed
const router = new MiniRouter();
router.use('/sync', createSyncRouter(db, 'android' as unknown as SyncPlatform) as never);
router.use(createErrorHandler({ error: () => undefined }) as never);
const noConfig = await dispatch(router, 'GET', '/sync', {});
const ncfg = (noConfig.body as { data?: { listener?: unknown; listenerWhy?: string; signedIn?: boolean } }).data;
check('with no config the card is told exactly that', ncfg?.listener === null && ncfg?.listenerWhy === 'no-config' && ncfg?.signedIn === false, JSON.stringify(ncfg));

process.env.FM_FIREBASE_CONFIG = JSON.stringify({ projectId: 'demo', apiKey: 'k' });
const noSession = await dispatch(router, 'GET', '/sync', {});
const ns = (noSession.body as { data?: { listener?: unknown; listenerWhy?: string; signedIn?: boolean } }).data;
check('with a config but no session the card is told the account is not linked', ns?.listener === null && ns?.listenerWhy === 'no-session' && ns?.signedIn === false, JSON.stringify(ns));
delete process.env.FM_FIREBASE_CONFIG;

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
