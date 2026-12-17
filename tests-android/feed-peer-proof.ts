// Run: npx tsx ../tests-android/feed-peer-proof.ts (from backend/)
//
// Two things the phone's five-second feed must get right, both of which were wrong:
//
// 1. It read its OWN journal. applyRemote(db, client, peer) reads the journal of the device it is given, and the phone passed
//    `mine` ('android'), so it polled its own changes, applied nothing and spent reads — the computer's work only appeared
//    after the app was restarted.
// 2. It only pulled. Publishing happened once, at launch, so an edit made on the phone waited for the next open.
//
// This drives the real router over the real database and a stand-in queue client that records what it is asked for.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { MiniRouter, dispatch } from '../backend/src/bridge/miniexpress';
import { createSyncRouter } from '../frontend/src/bridge/syncRouter';
import { setQueueSession } from '../frontend/src/lib/syncExchange';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const H = { authorization: 'Bearer t', 'content-type': 'application/json' };

process.env.FM_FIREBASE_CONFIG = JSON.stringify({ projectId: 'demo', apiKey: 'k' });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feed-peer-'));
const fresh = (): NodeADb => {
  const o = openDatabase({ path: path.join(dir, `shop-${crypto.randomBytes(4).toString('hex')}.db`), key: crypto.randomBytes(32) });
  migrate({ db: o.db, dir: path.join(process.cwd(), 'src/migrations'), capabilities: { sqliteVersion: '3.50', fts5: true, fts5Trigram: true } });
  return new NodeADb(o.db);
};

const asked: string[] = [];
const published: Array<Record<string, unknown>> = [];
const client = {
  shopId: () => 'shop-1',
  useToken: () => undefined,
  token: () => 'tok',
  publish: async (doc: Record<string, unknown>) => { published.push(doc); },
  publishDevice: async () => undefined,
  devices: async () => ['android', 'pc'],
  deviceInfo: async (d: string) => { asked.push(`deviceInfo:${d}`); return { name: d, at: '', instance: 'inst-pc' }; },
  changes: async (d: string) => { asked.push(`changes:${d}`); return []; },
};

// ---- a phone with one customer of its own, waiting to go out
const db = fresh();
await db.run("INSERT INTO customers (name, phone) VALUES ('عميل من الموبايل','01000000000')");
setQueueSession(client as never);
const api = new MiniRouter();
api.use('/sync', createSyncRouter(db, 'android') as never);
const watch = (on: boolean) => dispatch(api, 'POST', '/sync/watch', { on }, H);

const started = await watch(true);
await sleep(120);
check('watching starts', started.status === 200);
check('the feed reads the COMPUTER\'s journal', asked.includes('changes:pc') && !asked.includes('changes:android'), asked.slice(0, 4).join(','));
check('and follows the computer\'s instance', asked.includes('deviceInfo:pc'));
const mine = published.filter((d) => (d as { device?: string }).device === 'android');
check('it publishes this device\'s own edit on the same tick', mine.some((d) => (d as { tbl?: string }).tbl === 'customers'), `published=${published.length}`);
check('and the journal entry is marked sent', ((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL'))?.n ?? -1) === 0);
const cursors = await db.all<{ peer: string }>('SELECT peer FROM sync_cursor');
check('the only cursor it keeps is the computer\'s', cursors.every((c) => c.peer === 'pc'), cursors.map((c) => c.peer).join(','));

// ---- going to the background stops it: no calls at all while the app is away
await watch(false);
const callsWhenHidden = asked.length;
await sleep(150);
check('a hidden app makes no calls', asked.length === callsWhenHidden, `${asked.length - callsWhenHidden} calls`);

// ---- and coming back catches up from the cursor in one read
await watch(true);
await sleep(60);
check('coming back reads the computer\'s journal again', asked.length > callsWhenHidden);
await watch(false);
setQueueSession(null);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
