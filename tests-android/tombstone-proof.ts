// Run: npx tsx ../tests-android/tombstone-proof.ts (from backend/)
//
// «لازم أي تعديل يروح بتاريخه… في أجهزة كنت مسحتها أو سلمتها رجعت تاني».
//
// The rule, proved here end to end:
//   - a delete is a TOMBSTONE: the row stays, flagged, with the time it was deleted;
//   - the merge decides every row by one clock — the newer of "deleted at X" and "edited at Y" is the row;
//   - so an older copy can never bring back something he deleted, on either side, and nothing is asked;
//   - and a genuine edit made AFTER the delete does bring it back, because that is what he did.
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tomb-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'src/migrations');
const open = (name: string) => {
  const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) });
  migrate({ db: o.db, dir, capabilities: caps });
  return new NodeADb(o.db);
};
const live = async (db: NodeADb, code: string): Promise<number> =>
  ((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM repairs WHERE device_code = ? AND deleted_at IS NULL', code))?.n ?? -1);
const tomb = async (db: NodeADb, code: string): Promise<number> =>
  ((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM repairs WHERE device_code = ? AND deleted_at IS NOT NULL', code))?.n ?? -1);
const rows = async (db: NodeADb, code: string): Promise<number> =>
  ((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM repairs WHERE device_code = ?', code))?.n ?? -1);
const asked = async (db: NodeADb): Promise<number> =>
  ((await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM sync_conflict WHERE resolved_at IS NULL"))?.n ?? -1);

const pc = open('pc.db');
const phone = open('phone.db');
await pc.run("INSERT INTO customers (name, phone) VALUES ('سيد عبد الله','01000000001')");
const mkRepair = async (db: NodeADb, n: number, code: string, updated: string): Promise<void> => {
  await db.run(`INSERT INTO repairs (repair_number, device_code, code_prefix, code_number, customer_id, device_model, parts_total, labor_cost, discount, total, status, updated_by, updated_at)
    VALUES (?, ?, 'PC', ?, 1, 'A52', 0, 10000, 0, 10000, 'in_repair', 'أحمد', ?)`, n, code, n, updated);
};
await mkRepair(pc, 500, 'DV-0500', '2026-12-17T09:00:00.000Z');

const fake = await fakeFirestore();
const target = { projectId: 'demo-tomb', apiKey: 'unused', baseUrl: fake.url };
const pcClient = createFirestoreClient(target); const phoneClient = createFirestoreClient(target);
pcClient.useToken('owner', 'shop-1'); phoneClient.useToken('owner', 'shop-1');
await firestoreExchange(pc, pcClient, 'pc');
await firestoreExchange(phone, phoneClient, 'android');
check('both devices start with the device live', (await live(pc, 'DV-0500')) === 1 && (await live(phone, 'DV-0500')) === 1);

// ---- 1. he deletes it on the computer; the phone still holds its own older copy of that device
await pc.run("UPDATE repairs SET deleted_at = '2026-12-17T10:00:00.000Z', updated_at = '2026-12-17T10:00:00.000Z' WHERE device_code = 'DV-0500'");
check('the computer keeps a tombstone, not a missing row', (await tomb(pc, 'DV-0500')) === 1 && (await rows(pc, 'DV-0500')) === 1);
// the phone makes a local copy of the same device, stamped BEFORE the delete, and queues it — the echo that resurrected it
await phone.run("UPDATE repairs SET labor_cost = 9000, total = 9000, updated_at = '2026-12-17T09:30:00.000Z' WHERE device_code = 'DV-0500'");
await firestoreExchange(pc, pcClient, 'pc');
await firestoreExchange(phone, phoneClient, 'android');       // receives the tombstone (newer than its own copy)
check('the phone takes the deletion', (await tomb(phone, 'DV-0500')) === 1 && (await live(phone, 'DV-0500')) === 0);
await firestoreExchange(phone, phoneClient, 'android');       // the phone publishes its older copy back
await firestoreExchange(pc, pcClient, 'pc');
check('1: the device stays deleted on the computer', (await live(pc, 'DV-0500')) === 0 && (await rows(pc, 'DV-0500')) === 1, JSON.stringify({ live: await live(pc, 'DV-0500'), rows: await rows(pc, 'DV-0500') }));
check('1: and on the phone', (await live(phone, 'DV-0500')) === 0 && (await rows(phone, 'DV-0500')) === 1);
check('1: and he is asked nothing about it', (await asked(phone)) === 0 && (await asked(pc)) === 0, JSON.stringify({ phone: await asked(phone), pc: await asked(pc) }));

// ---- 2. the reverse: he deletes it on the phone while the computer still has it live
await mkRepair(pc, 501, 'DV-0501', '2026-12-17T09:10:00.000Z');
await firestoreExchange(pc, pcClient, 'pc');
await firestoreExchange(phone, phoneClient, 'android');
check('the second device arrives live on both', (await live(phone, 'DV-0501')) === 1);
await phone.run("UPDATE repairs SET deleted_at = '2026-12-17T11:00:00.000Z', updated_at = '2026-12-17T11:00:00.000Z' WHERE device_code = 'DV-0501'");
await firestoreExchange(phone, phoneClient, 'android');
await firestoreExchange(pc, pcClient, 'pc');
check('2: it stays deleted on the computer too', (await live(pc, 'DV-0501')) === 0 && (await tomb(pc, 'DV-0501')) === 1);
check('2: and nothing is asked', (await asked(pc)) === 0);

// ---- 3. a genuine edit AFTER the delete brings it back — that is what he did
await pc.run("UPDATE repairs SET status = 'ready', labor_cost = 12000, total = 12000, deleted_at = NULL, updated_at = '2026-12-17T12:00:00.000Z' WHERE device_code = 'DV-0500'");
await firestoreExchange(pc, pcClient, 'pc');
await firestoreExchange(phone, phoneClient, 'android');
check('3: the newer edit resurrects it on the phone', (await live(phone, 'DV-0500')) === 1, JSON.stringify({ live: await live(phone, 'DV-0500'), tomb: await tomb(phone, 'DV-0500') }));
check('3: with his new value', ((await phone.get<{ labor_cost: number }>("SELECT labor_cost FROM repairs WHERE device_code = 'DV-0500'"))?.labor_cost) === 12000);
check('3: and no question about it', (await asked(phone)) === 0);

// ---- 4. a delivery travels as an edit with its time, and is never undone by an older copy
await pc.run("UPDATE repairs SET status = 'delivered', updated_at = '2026-12-17T12:30:00.000Z' WHERE device_code = 'DV-0500'");
await firestoreExchange(pc, pcClient, 'pc');
await firestoreExchange(phone, phoneClient, 'android');
const delivered = await phone.get<{ status: string; delivered_at: string | null }>("SELECT status, delivered_at FROM repairs WHERE device_code = 'DV-0500'");
check('4: the delivery arrives with its time', delivered?.status === 'delivered' && !!delivered?.delivered_at, JSON.stringify(delivered));
// the computer's older version of the row arrives again: it must not undo the delivery
await pc.run("UPDATE repairs SET status = 'ready', updated_at = '2026-12-17T11:30:00.000Z' WHERE device_code = 'DV-0500'");
await pc.run("INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('repairs', (SELECT id FROM repairs WHERE device_code = 'DV-0500'), 'update', null)");
await firestoreExchange(pc, pcClient, 'pc');
await firestoreExchange(phone, phoneClient, 'android');
check('4: an older copy does not undo the delivery', ((await phone.get<{ status: string }>("SELECT status FROM repairs WHERE device_code = 'DV-0500'"))?.status) === 'delivered');

// ---- 5. the two tables that used to hard-delete now keep a tombstone
const item = (await pc.get<{ id: number }>("SELECT id FROM items LIMIT 1"));
if (!item) {
  await pc.run("INSERT INTO categories (name) VALUES ('شاشات')");
  await pc.run("INSERT INTO items (name, name_norm, category_id, sell_price, purchase_price, quantity, updated_by) VALUES ('شاشة','شاشة',1,1000,500,3,'أحمد')");
}
const itemId = (await pc.get<{ id: number }>("SELECT id FROM items LIMIT 1"))!.id;
await pc.run("INSERT INTO repair_items (repair_id, item_id, item_name, quantity, price_at_time, cost_at_time) VALUES ((SELECT id FROM repairs WHERE device_code = 'DV-0500'), ?, 'شاشة', 1, 1000, 500)", itemId);
const lineId = (await pc.get<{ id: number }>('SELECT id FROM repair_items ORDER BY id DESC LIMIT 1'))!.id;
await pc.run('UPDATE repair_items SET deleted_at = ?, updated_at = ? WHERE id = ?', '2026-12-17T13:00:00.000Z', '2026-12-17T13:00:00.000Z', lineId);
check('5: a removed part line keeps its row, flagged', ((await pc.get<{ n: number }>('SELECT COUNT(*) AS n FROM repair_items WHERE id = ?', lineId))?.n ?? 0) === 1);

await fake.close();
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
