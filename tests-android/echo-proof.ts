// Run: npx tsx ../tests-android/echo-proof.ts (from backend/)
//
// «دي أصلاً بيانات الكومبيوتر، ليه يبعتها تاني» — the phone published 31 rows that had arrived FROM the computer.
//
// Two ways a row that came from the other device could land in this device's own journal and be sent back up:
//   1. the first-fill seed queued EVERY row of every shared table, including the ones just pulled;
//   2. a row re-applied from a refusal (retryRejected → applyRejectedRow) was inserted with the journal live.
// This proves both are gone, and that the fix did not turn the queue off: a genuine edit on the phone still publishes
// exactly that row, once.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { createFirestoreClient } from '../backend/src/core/sync/firestoreClient';
import { applyRemote, firestoreExchange, seedQueueOnce } from '../backend/src/core/sync/firestore';
import { applyRejectedRow } from '../backend/src/core/sync/conflicts';
import { fakeFirestore } from './firestore-fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'src/migrations');
const open = (name: string) => {
  const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) });
  migrate({ db: o.db, dir, capabilities: caps });
  return new NodeADb(o.db);
};
const pending = async (db: NodeADb, tbl?: string): Promise<number> =>
  ((await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL AND superseded_at IS NULL${tbl ? ' AND tbl = ?' : ''}`, ...(tbl ? [tbl] : [])))?.n ?? -1);

const pc = open('pc.db');
const phone = open('phone.db');
await pc.run("INSERT INTO customers (name, phone) VALUES ('محمد مصطفى','01111245387'), ('سيد عبد الله','01000998877')");
await pc.run("INSERT INTO categories (name) VALUES ('شاشات')");
await pc.run("INSERT INTO items (name, name_norm, category_id, sell_price, purchase_price, quantity, updated_by) VALUES ('شاشة A52','شاشة a52',1,90000,60000,4,'أحمد')");
for (const [n, code] of [[400, 'DV-0400'], [401, 'DV-0401'], [402, 'DV-0402']] as Array<[number, string]>) {
  await pc.run(`INSERT INTO repairs (repair_number, device_code, code_prefix, code_number, customer_id, device_model, parts_total, labor_cost, discount, total, status, updated_by)
    VALUES (${n},'${code}','PC',${n},1,'A52',0,10000,0,10000,'in_repair','أحمد')`);
}

const fake = await fakeFirestore();
const target = { projectId: 'demo-echo', apiKey: 'unused', baseUrl: fake.url };
const pcClient = createFirestoreClient(target); const phoneClient = createFirestoreClient(target);
pcClient.useToken('owner', 'shop-1'); phoneClient.useToken('owner', 'shop-1');

// ---- the exact sequence that produced the echo: the LISTENER pulls first, then a run seeds and publishes
await firestoreExchange(pc, pcClient, 'pc');                      // the computer fills its journal
await applyRemote(phone, phoneClient, 'pc');                      // the listener's drain: 9 rows in, no run, no seed yet
check('the phone now holds the computer\'s rows', ((await phone.get<{ n: number }>('SELECT COUNT(*) AS n FROM repairs'))?.n ?? 0) === 3);
check('nothing of it is waiting to go back up', (await pending(phone)) === 0, `pending=${await pending(phone)}`);

const seeded = await seedQueueOnce(phone, 'android');             // what the run does before publishing
check('the first-fill seed queues nothing that came from the computer', seeded === 0, `seeded=${seeded}`);
const run = await firestoreExchange(phone, phoneClient, 'android');
check('and the phone publishes nothing back', run.sent === 0, `sent=${run.sent}`);
check('the queue is empty afterwards', (await pending(phone)) === 0);

// ---- a row re-applied from a refusal is a row from the computer too
const refused = await phone.run(
  `INSERT INTO sync_conflict (tbl, remote_id, local_id, reason, peer, detail, remote_row)
   VALUES ('customers', 777, 0, 'rejected', 'pc', 'مؤجلة', ?)`,
  JSON.stringify({ id: 777, name: 'عميل مؤجل', phone: '01000000077' }));
await applyRejectedRow(phone, Number(refused.lastId));
check('a row re-applied from a refusal lands', ((await phone.get<{ n: number }>("SELECT COUNT(*) AS n FROM customers WHERE name = 'عميل مؤجل'"))?.n ?? 0) === 1);
check('and it does not enter this device\'s journal', (await pending(phone, 'customers')) === 0, `pending=${await pending(phone, 'customers')}`);

// ---- and the queue still works: a genuine edit here publishes exactly that row, once
await phone.run("UPDATE customers SET phone = '01000000099', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE name = 'عميل مؤجل'");
check('a real edit on the phone is queued', (await pending(phone, 'customers')) === 1, `pending=${await pending(phone, 'customers')}`);
const edited = await firestoreExchange(phone, phoneClient, 'android');
check('it is published, exactly once', edited.sent === 1, `sent=${edited.sent}`);
const second = await firestoreExchange(phone, phoneClient, 'android');
check('and it is not published a second time', second.sent === 0, `sent=${second.sent}`);
await firestoreExchange(pc, pcClient, 'pc');
check('the computer receives the edit', ((await pc.get<{ phone: string }>("SELECT phone FROM customers WHERE name = 'عميل مؤجل'"))?.phone) === '01000000099');

await fake.close();
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
