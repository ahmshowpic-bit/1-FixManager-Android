// Run: npx tsx ../tests-android/publish-batch-proof.ts (from backend/)
//
// The run line on his phone still says «خطأ داخلي في قاعدة البيانات» while the feed delivers rows, so the failing half is
// the phone SENDING its own queue. This builds the shape his phone is actually in — a device he created here before any
// link, with its own payment, a stock movement and a deleted device, then the computer's whole shop applied on top — and
// makes the phone publish, twice, with nothing on the computer to help it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { createFirestoreClient } from '../backend/src/core/sync/firestoreClient';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { fakeFirestore } from './firestore-fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-batch-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'src/migrations');
const open = (name: string) => {
  const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) });
  migrate({ db: o.db, dir, capabilities: caps });
  return new NodeADb(o.db);
};

const phone = open('phone.db');
const pc = open('pc.db');

// ---- the phone, before any link: a device he entered here, its payment, a part taken from stock, and a device he removed
await phone.run("INSERT INTO customers (name, phone) VALUES ('عميل الموبايل','01000000009')");
await phone.run("INSERT INTO categories (name) VALUES ('شاشات')");
await phone.run("INSERT INTO items (name, name_norm, category_id, sell_price, purchase_price, quantity, updated_by) VALUES ('شاشة ي6','شاشة ي6','1',50000,30000,10,'أحمد')");
await phone.run(`INSERT INTO repairs (repair_number, device_code, code_prefix, code_number, customer_id, device_model, parts_total, labor_cost, discount, total, status, updated_by)
  VALUES (700,'DV-0700','PC',700,1,'y6 prime',0,10000,0,10000,'in_repair','أحمد')`);
await phone.run("UPDATE repairs SET status = 'ready' WHERE device_code = 'DV-0700'");
await phone.run("INSERT INTO repair_payments (repair_id, amount, paid_at, note) VALUES (1, 5000, '2026-12-17T09:00:00.000Z', 'دفعة مقدمة')");
await phone.run("INSERT INTO repair_items (repair_id, item_id, item_name, quantity, price_at_time, cost_at_time) VALUES (1,1,'شاشة ي6',1,50000,30000)");
await phone.run(`INSERT INTO repairs (repair_number, device_code, code_prefix, code_number, customer_id, device_model, parts_total, labor_cost, discount, total, status, updated_by)
  VALUES (701,'DV-0701','PC',701,1,'y6 prime',0,10000,0,10000,'in_repair','أحمد')`);
await phone.run("UPDATE repairs SET deleted_at = '2026-12-17T09:30:00.000Z' WHERE device_code = 'DV-0701'");

// ---- the computer holds its own shop, including a device the phone will have to merge
await pc.run("INSERT INTO customers (name, phone) VALUES ('سيد عبد الله','01000998877')");
await pc.run("INSERT INTO categories (name) VALUES ('بطاريات')");
await pc.run("INSERT INTO items (name, name_norm, category_id, sell_price, purchase_price, quantity, updated_by) VALUES ('بطارية A52','بطارية a52',1,40000,20000,6,'أحمد')");
await pc.run(`INSERT INTO repairs (repair_number, device_code, code_prefix, code_number, customer_id, device_model, parts_total, labor_cost, discount, total, status, updated_by)
  VALUES (702,'DV-0702','PC',702,1,'A52',0,20000,0,20000,'delivered','أحمد')`);

const fake = await fakeFirestore();
const target = { projectId: 'demo-publish', apiKey: 'unused', baseUrl: fake.url };
const pcClient = createFirestoreClient(target); const phoneClient = createFirestoreClient(target);
pcClient.useToken('owner', 'shop-1'); phoneClient.useToken('owner', 'shop-1');

let err1 = '', sent1 = 0;
try { sent1 = (await firestoreExchange(phone, phoneClient, 'android')).sent; } catch (e) { err1 = String((e as Error)?.message ?? e); }
check('the phone publishes what it held before any link', err1 === '', err1);
check('and it sent its own rows', sent1 > 0, `sent=${sent1}`);

let err2 = '';
try { await firestoreExchange(pc, pcClient, 'pc'); } catch (e) { err2 = String((e as Error)?.message ?? e); }
check('the computer takes them cleanly', err2 === '', err2);
check('the device he entered on the phone reached the computer', ((await pc.get<{ n: number }>("SELECT COUNT(*) AS n FROM repairs WHERE device_code = 'DV-0700'"))?.n ?? 0) === 1);
check('its payment went with it', ((await pc.get<{ n: number }>("SELECT COUNT(*) AS n FROM repair_payments"))?.n ?? 0) === 1);

let err3 = '', sent3 = 0;
try { sent3 = (await firestoreExchange(phone, phoneClient, 'android')).sent; } catch (e) { err3 = String((e as Error)?.message ?? e); }
check('the phone takes the computer\'s shop and stays clean', err3 === '', err3);
check('nothing of the computer\'s came back as its own change', sent3 === 0, `sent=${sent3}`);

let err4 = '', sent4 = 0;
try { sent4 = (await firestoreExchange(phone, phoneClient, 'android')).sent; } catch (e) { err4 = String((e as Error)?.message ?? e); }
check('a second run publishes a clean, empty batch', err4 === '' && sent4 === 0, `${err4} sent=${sent4}`);

const pending = (await phone.get<{ n: number }>('SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL AND superseded_at IS NULL'))?.n ?? -1;
check('the phone has nothing stuck in its queue', pending === 0, `pending=${pending}`);

// ---- one entry the queue will not take: it must be named and kept, and the rest of the batch must still go
await phone.run("INSERT INTO customers (name, phone) VALUES ('عميل تاني','01000000010')");
await phone.run("INSERT INTO categories (name) VALUES ('أكسسوار')");
await phone.run(`INSERT INTO repairs (repair_number, device_code, code_prefix, code_number, customer_id, device_model, parts_total, labor_cost, discount, total, status, updated_by)
  VALUES (703,'DV-0703','PC',703,2,'A52',0,15000,0,15000,'in_repair','أحمد')`);
const before = (await phone.get<{ n: number }>('SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL AND superseded_at IS NULL'))?.n ?? 0;
fake.refuseTable.value = 'repairs';
let err5 = '', run5: { sent: number; failed: number } = { sent: 0, failed: 0 };
try { const r = await firestoreExchange(phone, phoneClient, 'android'); run5 = { sent: r.sent, failed: r.failed.length }; } catch (e) { err5 = String((e as Error)?.message ?? e); }
fake.refuseTable.value = null;
check('a refused entry does not kill the run', err5 === '', err5);
check('it is named as failed, not counted as sent', run5.failed > 0, JSON.stringify(run5));
check('the rows that could go still went', run5.sent > 0, JSON.stringify(run5));
const stuck = (await phone.get<{ n: number }>("SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL AND superseded_at IS NULL AND tbl = 'repairs'"))?.n ?? 0;
check('and it stays in the queue instead of being marked sent', stuck > 0, `repairs pending=${stuck} (was ${before})`);
const gone = (await phone.get<{ n: number }>("SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL AND superseded_at IS NULL AND tbl = 'customers'"))?.n ?? -1;
check('the other tables in the same batch are not held up by it', gone === 0, `customers pending=${gone}`);

await fake.close();
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
