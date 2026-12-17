// Run: npx tsx ../tests-android/listener-resilience-proof.ts (from backend/)
//
// «المستمع واقف: خطأ داخلي في قاعدة البيانات — التغييرات هتوصل لما تفتح التطبيق تاني», while the activity list kept showing
// rows arriving. The listener is the REST drain: publish, then applyRemote → applyDocuments → retryRejected, on a timer.
// The bundle files a refused ROW, but everything around it (reading the document, its parents, the bookkeeping, and the
// retry of an already-refused row) rethrew, so one bad document stopped the listener on every tick while the documents
// around it still applied. This proves each of those now stays a document, not a dead listener.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { createFirestoreClient, type ChangeDocument } from '../backend/src/core/sync/firestoreClient';
import { applyDocuments, firestoreExchange } from '../backend/src/core/sync/firestore';
import { retryRejected } from '../backend/src/core/sync/conflicts';
import { startRestFeed } from '../frontend/src/lib/restFeed';
import { fakeFirestore } from './firestore-fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'listener-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'src/migrations');
const open = (name: string) => {
  const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) });
  migrate({ db: o.db, dir, capabilities: caps });
  return new NodeADb(o.db);
};

const phone = open('phone.db');
const pc = open('pc.db');
await pc.run("INSERT INTO customers (name, phone) VALUES ('سيد عبد الله','01000000001')");

const fake = await fakeFirestore();
const target = { projectId: 'demo-listener', apiKey: 'unused', baseUrl: fake.url };
const pcClient = createFirestoreClient(target); const phoneClient = createFirestoreClient(target);
pcClient.useToken('owner', 'shop-1'); phoneClient.useToken('owner', 'shop-1');
await firestoreExchange(pc, pcClient, 'pc');
await firestoreExchange(phone, phoneClient, 'android');
check('the phone starts level with the computer', ((await phone.get<{ n: number }>('SELECT COUNT(*) AS n FROM customers'))?.n ?? 0) === 1);

const docOf = (over: Partial<ChangeDocument>): ChangeDocument => ({
  id: crypto.randomUUID(), instance: 'pc-1', seq: 9300, device: 'pc', tbl: 'customers', rowId: 900,
  op: 'update', at: '2026-12-17T12:16:00.000Z', row: null, uid: null, agreed: false, parents: '[]', ...over,
});

// ---- 1. one document the database will not take, next to one it will
// A phone-only trigger refuses this customer (an older build's wording), so the document is refused where it lands.
await phone.run(`CREATE TRIGGER t_phone_refuses BEFORE INSERT ON customers WHEN NEW.name = 'عميل مرفوض'
  BEGIN SELECT RAISE(ABORT, 'العميل ده مش مسموح'); END`);
let thrown = '', rejected = 0, goodLanded = false;
try {
  const one = await applyDocuments(phone, 'pc', [
    docOf({ rowId: 900, seq: 9300, row: JSON.stringify({ id: 900, name: 'عميل مرفوض', phone: null, notes: 'ملاحظة' }) }),
    docOf({ rowId: 901, seq: 9301, row: JSON.stringify({ id: 901, name: 'عميل مقبول', phone: null }) }),
  ]);
  rejected = one.rejected?.length ?? 0;
  goodLanded = ((await phone.get<{ n: number }>("SELECT COUNT(*) AS n FROM customers WHERE name = 'عميل مقبول'"))?.n ?? 0) === 1;
} catch (e) { thrown = String((e as Error)?.message ?? e); }
check('1: a refused document does not throw out of the batch', thrown === '', thrown);
check('1: it is filed as one rejected row', rejected === 1, `rejected=${rejected}`);
check('1: the document behind it still landed', goodLanded);

// ---- 2. the RETRY of that refused row is what ran on every tick: make its re-insert impossible and prove it stays a row
// The refused row's values are kept exactly as they arrived. Dropping a column it carries makes the retry fail with a plain
// SQLITE_ERROR (not a constraint), which used to rethrow out of retryRejected → out of applyRemote → and stop the listener.
await phone.run('ALTER TABLE customers DROP COLUMN notes');
let retryThrown = '';
try { await retryRejected(phone, 'pc'); } catch (e) { retryThrown = String((e as Error)?.message ?? e); }
check('2: retrying an unfixable row does not throw', retryThrown === '', retryThrown);
const stillFiled = await phone.get<{ n: number }>("SELECT COUNT(*) AS n FROM sync_conflict WHERE reason = 'rejected' AND resolved_at IS NULL");
check('2: and the row stays filed for him, not silently dropped', (stillFiled?.n ?? 0) >= 1, JSON.stringify(stillFiled));

// ---- 3. the listener itself, ticked for real: it must report live, not error
let drainCalls = 0;
const feed = startRestFeed({
  intervalMs: 60_000,
  drain: async () => {
    drainCalls++;
    await applyDocuments(phone, 'pc', [docOf({ rowId: 902, seq: 9302, row: JSON.stringify({ id: 902, name: 'عميل تالت' }) })]);
    await retryRejected(phone, 'pc');
    return 1;
  },
});
await new Promise((r) => setTimeout(r, 60));
const health = feed.health();
feed.stop();
check('3: the listener stays live after a bad document and a bad retry', health.state === 'live', JSON.stringify(health));
check('3: it kept draining', drainCalls >= 1, `calls=${drainCalls}`);

await fake.close();
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
