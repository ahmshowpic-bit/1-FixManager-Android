// Run: npx tsx ../tests-android/deletion-notice-proof.ts (from backend/)
//
// His words: «المشكلة إنه مجبش النسخة اللي على الكومبيوتر مرة زي ما هي، عشان كده في اختلاف بيقولي الكومبيوتر شال الجهاز ده —
// أنا مشلتوش». A deletion the computer made must arrive as the computer's row, and a question is only ever asked when the
// deletion would undo work he did on this device:
//
//   A. the phone never had the row          → it arrives exactly as the computer has it (deleted), and nothing is asked
//   B. the phone has it, untouched since    → it is deleted here too, and nothing is asked
//   C. the phone has it, changed here       → his work stands, and the one question worth asking is filed
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { createFirestoreClient, type ChangeDocument } from '../backend/src/core/sync/firestoreClient';
import { applyDocuments, firestoreExchange } from '../backend/src/core/sync/firestore';
import { openNotices } from '../backend/src/core/sync/conflicts';
import { noteDeletedElsewhere, snapshotOf } from '../backend/src/core/sync/merge';
import { fakeFirestore } from './firestore-fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deletion-notice-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'src/migrations');
const open = (name: string) => {
  const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) });
  migrate({ db: o.db, dir, capabilities: caps });
  return new NodeADb(o.db);
};
const notices = async (db: NodeADb) => ((await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM sync_notice WHERE kind = 'deleted-elsewhere'"))?.n ?? 0);

const pc = open('pc.db');
const phone = open('phone.db');

await pc.run("INSERT INTO customers (name, phone) VALUES ('سيد عبد الله','01000000001')");
await pc.run("INSERT INTO categories (name) VALUES ('شاشات')");
await pc.run(`INSERT INTO repairs (repair_number, device_code, code_prefix, code_number, customer_id, device_model, parts_total, labor_cost, discount, total, status, updated_by)
  VALUES (300,'DV-0300','PC',300,1,'A52',1000,500,0,1500,'in_repair','أحمد')`);
await pc.run(`INSERT INTO repairs (repair_number, device_code, code_prefix, code_number, customer_id, device_model, parts_total, labor_cost, discount, total, status, updated_by)
  VALUES (301,'DV-0301','PC',301,1,'A52',1000,500,0,1500,'in_repair','أحمد')`);

const fake = await fakeFirestore();
const target = { projectId: 'demo-deletion', apiKey: 'unused', baseUrl: fake.url };
const pcClient = createFirestoreClient(target); const phoneClient = createFirestoreClient(target);
pcClient.useToken('owner', 'shop-1'); phoneClient.useToken('owner', 'shop-1');
await firestoreExchange(pc, pcClient, 'pc');
await firestoreExchange(phone, phoneClient, 'android');
check('both devices start with the same two devices', (await phone.get<{ n: number }>("SELECT COUNT(*) AS n FROM repairs WHERE deleted_at IS NULL"))?.n === 2);
check('and nothing is asked about them', (await notices(phone)) === 0);

// ---- A. a device the computer deleted that this phone never had
await pc.run("INSERT INTO repairs (repair_number, device_code, code_prefix, code_number, customer_id, device_model, parts_total, labor_cost, discount, total, status, updated_by) VALUES (302,'DV-0302','PC',302,1,'A52',1000,500,0,1500,'in_repair','أحمد')");
await pc.run("UPDATE repairs SET deleted_at = '2026-12-16T20:00:00.000Z' WHERE device_code = 'DV-0302'");
await firestoreExchange(pc, pcClient, 'pc');
await firestoreExchange(phone, phoneClient, 'android');
const a = await phone.get<{ deleted_at: string | null }>("SELECT deleted_at FROM repairs WHERE device_code = 'DV-0302'");
check('A: the deleted device arrives exactly as the computer has it', a?.deleted_at === '2026-12-16T20:00:00.000Z', JSON.stringify(a));
check('A: it is not in his live list', ((await phone.get<{ n: number }>("SELECT COUNT(*) AS n FROM repairs WHERE deleted_at IS NULL"))?.n ?? -1) === 2);
check('A: and no question is raised', (await notices(phone)) === 0);

// ---- B. a device he has here and has not touched: the computer's deletion is the row
const row301 = await phone.get<{ id: number; device_code: string }>("SELECT id, device_code FROM repairs WHERE device_code = 'DV-0301'");
const uid301 = (await phone.get<{ uid: string }>("SELECT uid FROM sync_uid WHERE tbl = 'repairs' AND local_id = ?", row301!.id))!.uid;
const rowId301 = (await pc.get<{ id: number }>("SELECT id FROM repairs WHERE device_code = 'DV-0301'"))!.id;
await pc.run("UPDATE repairs SET deleted_at = '2026-12-16T20:30:00.000Z' WHERE device_code = 'DV-0301'");
const docOf = (over: Partial<ChangeDocument>): ChangeDocument => ({
  id: crypto.randomUUID(), instance: 'pc-1', seq: 9100, device: 'pc', tbl: 'repairs', rowId: rowId301, op: 'update',
  at: '2026-12-16T20:30:00.000Z', row: null, uid: uid301, agreed: false, parents: '[]', ...over,
});
const pc301 = await pc.get<Record<string, unknown>>("SELECT * FROM repairs WHERE device_code = 'DV-0301'");
await applyDocuments(phone, 'pc', [docOf({ row: JSON.stringify(pc301) })]);
const b = await phone.get<{ deleted_at: string | null }>("SELECT deleted_at FROM repairs WHERE device_code = 'DV-0301'");
check('B: an untouched device is deleted here too, with the computer\'s time', b?.deleted_at === '2026-12-16T20:30:00.000Z', JSON.stringify(b));
check('B: and no question is raised', (await notices(phone)) === 0);

// ---- C. a device he worked on here: the deletion would undo that, so it is his call
const row300 = await phone.get<{ id: number }>("SELECT id FROM repairs WHERE device_code = 'DV-0300'");
await phone.run("UPDATE repairs SET labor_cost = 900, total = 1900, updated_by = 'أحمد' WHERE id = ?", row300!.id);   // his own change here
const uid300 = (await phone.get<{ uid: string }>("SELECT uid FROM sync_uid WHERE tbl = 'repairs' AND local_id = ?", row300!.id))!.uid;
const rowId300 = (await pc.get<{ id: number }>("SELECT id FROM repairs WHERE device_code = 'DV-0300'"))!.id;
await pc.run("UPDATE repairs SET deleted_at = '2026-12-16T20:45:00.000Z' WHERE device_code = 'DV-0300'");
const pc300 = await pc.get<Record<string, unknown>>("SELECT * FROM repairs WHERE device_code = 'DV-0300'");
await applyDocuments(phone, 'pc', [docOf({ rowId: rowId300, uid: uid300, seq: 9101, row: JSON.stringify(pc300) })]);
const c = await phone.get<{ deleted_at: string | null; labor_cost: number }>("SELECT deleted_at, labor_cost FROM repairs WHERE device_code = 'DV-0300'");
check('C: the device he worked on stays exactly as he left it', c?.deleted_at === null && c?.labor_cost === 900, JSON.stringify(c));
check('C: and that one is the question he is asked', (await notices(phone)) === 1);

// ---- D. a notice the old rule already filed, for a row nothing was done to here, is closed instead of shown to him
await phone.run(`INSERT INTO repairs (repair_number, device_code, code_prefix, code_number, customer_id, device_model, parts_total, labor_cost, discount, total, status, updated_by)
  VALUES (900,'DV-0900','PC',900,1,'A52',1000,500,0,1500,'in_repair','أحمد')`);
const r900 = (await phone.get<{ id: number }>("SELECT id FROM repairs WHERE device_code = 'DV-0900'"))!.id;
await phone.run('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (\'repairs\', ?, ?)', r900, snapshotOf((await phone.get<Record<string, unknown>>('SELECT * FROM repairs WHERE id = ?', r900))!));
await noteDeletedElsewhere(phone, 'repairs', 900, r900);
const shown = await openNotices(phone);
check('D: the notice he is shown is the one about work of his, and only that one', shown.length === 1 && shown[0]!.tbl === 'repairs', JSON.stringify(shown.map((n) => n.tbl)));
const stale = await phone.get<{ resolution: string | null }>("SELECT resolution FROM sync_notice WHERE tbl = 'repairs' AND remote_id = 900");
check('D: the one about an untouched row is closed as kept, without him tapping anything', stale?.resolution === 'kept', JSON.stringify(stale));

let cycleError = '';
try { await firestoreExchange(phone, phoneClient, 'android'); await firestoreExchange(pc, pcClient, 'pc'); } catch (e) { cycleError = String((e as Error)?.message ?? e); }
check('the next exchange on both sides ends clean', cycleError === '', cycleError);

await fake.close();
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
