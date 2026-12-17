// Run: npx tsx ../tests-android/queue-seed-proof.ts (from backend/)
//
// The case he hit: the computer holds the shop's data, the phone was reinstalled and is empty, and nothing ever arrived —
// because the journal only records changes made after it existed, and rows already delivered over the old Drive transport
// are marked sent and never published again. A fresh device could therefore never be filled.
//
// Proven here with two real databases and the stand-in Firestore: the empty device ends up with the existing device's rows
// (customers and their repairs, parents first), a second exchange does not queue them again, and a device that has already
// seeded never seeds again even after more rows appear.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { createFirestoreClient } from '../backend/src/core/sync/firestoreClient';
import { firestoreExchange, seedQueueOnce } from '../backend/src/core/sync/firestore';
import { fakeFirestore } from './firestore-fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-seed-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'src/migrations');
const open = (name: string) => {
  const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) });
  migrate({ db: o.db, dir, capabilities: caps });
  return new NodeADb(o.db);
};
const count = async (db: NodeADb, sql: string): Promise<number> => ((await db.get<{ n: number }>(sql))?.n ?? 0);

const pc = open('pc.db'); const phone = open('phone.db');
const fake = await fakeFirestore();
const target = { projectId: 'demo-shop', apiKey: 'unused', baseUrl: fake.url };
const pcClient = createFirestoreClient(target); const phoneClient = createFirestoreClient(target);
pcClient.useToken('owner', 'shop-1'); phoneClient.useToken('owner', 'shop-1');

// ---- the computer's real data, all of it older than the queue: customers and the devices they left
await pc.run("INSERT INTO customers (name, phone) VALUES ('محمد مصطفى','01111245387'), ('سيد عبد الله','01000998877'), ('هالة فؤاد','01234567890')");
await pc.run(`INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at)
              VALUES (167,'DV-0167',167,1,'X626B','بطارية',75000,75000,'in_repair','2026-12-14T09:00:00.000Z'),
                     (168,'DV-0168',168,2,'A03','شاشة',90000,90000,'ready','2026-12-15T09:00:00.000Z')`);
// nothing is waiting in the journal: these rows predate the queue (and, in his real case, were marked sent long ago)
await pc.run('UPDATE change_log SET sent_at = ? WHERE sent_at IS NULL', '2026-12-01T00:00:00.000Z');
check('the computer has nothing pending before the seed', (await count(pc, 'SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL')) === 0);
check('and the phone has nothing at all', (await count(phone, 'SELECT COUNT(*) AS n FROM customers')) === 0);

// ---- one exchange on each side, exactly what the programs do when they open
const seeded = await firestoreExchange(pc, pcClient, 'pc');
check('the computer queued the rows it already held', seeded.sent >= 5, `sent=${seeded.sent}`);
await firestoreExchange(phone, phoneClient, 'android');
const customers = await count(phone, 'SELECT COUNT(*) AS n FROM customers');
const repairs = await count(phone, 'SELECT COUNT(*) AS n FROM repairs');
check('the empty phone now has the customers', customers === 3, `customers=${customers}`);
check('and their devices, with the right customer', repairs === 2
  && (await count(phone, "SELECT COUNT(*) AS n FROM repairs r JOIN customers c ON c.id = r.customer_id WHERE c.name = 'سيد عبد الله'")) === 1, `repairs=${repairs}`);
check('the phone kept its own journal quiet: nothing came back as a change of its own', (await count(phone, 'SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL')) === 0);

// ---- a second exchange must not queue the same rows again
const before = await count(pc, 'SELECT COUNT(*) AS n FROM change_log');
const again = await firestoreExchange(pc, pcClient, 'pc');
check('a second exchange queues nothing again', again.sent === 0 && (await count(pc, 'SELECT COUNT(*) AS n FROM change_log')) === before, `sent=${again.sent}`);
await firestoreExchange(phone, phoneClient, 'android');
check('and the phone still holds exactly one copy of each row',
  (await count(phone, 'SELECT COUNT(*) AS n FROM customers')) === 3 && (await count(phone, 'SELECT COUNT(*) AS n FROM repairs')) === 2);

// ---- the guard is per device and permanent: new rows do not trigger a second seed
await pc.run("INSERT INTO customers (name, phone) VALUES ('عميل جديد','01000000000')");
const direct = await seedQueueOnce(pc, 'pc');
check('seeding a device that has already seeded does nothing, even with a new row present', direct === 0);
check('the marker lives in settings, which is never shipped', (await count(pc, "SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'queue_seed_v1:%'")) === 1);

// ---- and the other direction still works after a seed
await phone.run("UPDATE customers SET phone = '01111245388' WHERE name = 'محمد مصطفى'");
const pending = await count(phone, 'SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL');
const back = await firestoreExchange(phone, phoneClient, 'android');
await firestoreExchange(pc, pcClient, 'pc');            // the computer's own open: that is when it reads the queue
const onPc = (await pc.get<{ phone: string }>("SELECT phone FROM customers WHERE name = 'محمد مصطفى'"))?.phone;
check('a change made on the phone still travels back to the computer', back.sent >= 1 && onPc === '01111245388', JSON.stringify({ pending, sent: back.sent, onPc }));

await fake.close();
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
