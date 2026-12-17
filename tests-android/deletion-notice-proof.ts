// Run: npx tsx ../tests-android/deletion-notice-proof.ts (from backend/)
//
// A deletion is decided by the clock, never by a question. His words: «في أجهزة كنت مسحتها أو سلمتها رجعت تاني» — and
// before that «أنا مشلتوش». So:
//   A. a device the computer deleted that this phone never had arrives as the computer has it (a tombstone), nothing asked;
//   B. a device the phone holds, untouched, whose computer tombstone is NEWER than the phone's row → deleted here too;
//   C. a device the phone edited AFTER the computer's delete → the phone's newer row stands, and travels back;
//   D. no «الكومبيوتر شال» question is raised in any of these.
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
const notices = async (db: NodeADb) => (await openNotices(db)).length;

const pc = open('pc.db');
const phone = open('phone.db');

await pc.run("INSERT INTO customers (name, phone) VALUES ('سيد عبد الله','01000000001')");
for (const [n, code] of [[300, 'DV-0300'], [301, 'DV-0301']] as Array<[number, string]>) {
  await pc.run(`INSERT INTO repairs (repair_number, device_code, code_prefix, code_number, customer_id, device_model, parts_total, labor_cost, discount, total, status, updated_by)
    VALUES (${n},'${code}','PC',${n},1,'A52',1000,500,0,1500,'in_repair','أحمد')`);
}
await pc.run(`INSERT INTO repairs (repair_number, device_code, code_prefix, code_number, customer_id, device_model, parts_total, labor_cost, discount, total, status, updated_by)
  VALUES (302,'DV-0302','PC',302,1,'A52',1000,500,0,1500,'in_repair','أحمد')`);
await pc.run("UPDATE repairs SET deleted_at = '2026-12-16T20:00:00.000Z', updated_at = '2026-12-16T20:00:00.000Z' WHERE device_code = 'DV-0302'");

const fake = await fakeFirestore();
const target = { projectId: 'demo-deletion', apiKey: 'unused', baseUrl: fake.url };
const pcClient = createFirestoreClient(target); const phoneClient = createFirestoreClient(target);
pcClient.useToken('owner', 'shop-1'); phoneClient.useToken('owner', 'shop-1');
await firestoreExchange(pc, pcClient, 'pc');
await firestoreExchange(phone, phoneClient, 'android');

// ---- A. a device the computer deleted that this phone never had
const a = await phone.get<{ deleted_at: string | null }>("SELECT deleted_at FROM repairs WHERE device_code = 'DV-0302'");
check('A: the deleted device arrives exactly as the computer has it', a?.deleted_at === '2026-12-16T20:00:00.000Z', JSON.stringify(a));
check('A: it is not in his live list', ((await phone.get<{ n: number }>("SELECT COUNT(*) AS n FROM repairs WHERE deleted_at IS NULL"))?.n ?? -1) === 2);
check('A: and no question is raised', (await notices(phone)) === 0);

// the two devices the phone holds, with the times that decide the next two cases
await phone.run("UPDATE repairs SET updated_at = '2026-12-16T10:00:00.000Z' WHERE device_code = 'DV-0301'");   // untouched, older
await phone.run("UPDATE repairs SET labor_cost = 900, total = 1900, updated_at = '2026-12-16T22:00:00.000Z' WHERE device_code = 'DV-0300'");  // his edit, newer

const docOf = (code: string, rowId: number, seq: number): ChangeDocument => {
  const row = { id: rowId, deleted_at: null as string | null };
  return { id: crypto.randomUUID(), instance: 'pc-1', seq, device: 'pc', tbl: 'repairs', rowId, op: 'update',
    at: '2026-12-16T20:00:00.000Z', row: JSON.stringify(row), uid: null, agreed: false, parents: '[]' };
};

// ---- B. an untouched device whose computer tombstone is newer than its row
const id301 = (await pc.get<{ id: number }>("SELECT id FROM repairs WHERE device_code = 'DV-0301'"))!.id;
await pc.run("UPDATE repairs SET deleted_at = '2026-12-16T20:30:00.000Z', updated_at = '2026-12-16T20:30:00.000Z' WHERE device_code = 'DV-0301'");
const pc301 = await pc.get<Record<string, unknown>>("SELECT * FROM repairs WHERE device_code = 'DV-0301'");
await applyDocuments(phone, 'pc', [{ ...docOf('DV-0301', id301, 9400), row: JSON.stringify(pc301) }]);
const b = await phone.get<{ deleted_at: string | null }>("SELECT deleted_at FROM repairs WHERE device_code = 'DV-0301'");
check('B: the newer tombstone deletes it here too, with the computer\'s time', b?.deleted_at === '2026-12-16T20:30:00.000Z', JSON.stringify(b));
check('B: and no question is raised', (await notices(phone)) === 0);

// ---- C. a device he edited AFTER the computer deleted it: his work is newer, so it stands
const id300 = (await pc.get<{ id: number }>("SELECT id FROM repairs WHERE device_code = 'DV-0300'"))!.id;
await pc.run("UPDATE repairs SET deleted_at = '2026-12-16T21:00:00.000Z', updated_at = '2026-12-16T21:00:00.000Z' WHERE device_code = 'DV-0300'");
const pc300 = await pc.get<Record<string, unknown>>("SELECT * FROM repairs WHERE device_code = 'DV-0300'");
await applyDocuments(phone, 'pc', [{ ...docOf('DV-0300', id300, 9401), row: JSON.stringify(pc300) }]);
const c = await phone.get<{ deleted_at: string | null; labor_cost: number }>("SELECT deleted_at, labor_cost FROM repairs WHERE device_code = 'DV-0300'");
check('C: his newer edit stands against the older delete', c?.deleted_at === null && c?.labor_cost === 900, JSON.stringify(c));
check('C: and that is not a question either', (await notices(phone)) === 0);

// ---- D. nothing is ever filed as «الكومبيوتر شال» for any of this
const noticeRows = await phone.get<{ n: number }>("SELECT COUNT(*) AS n FROM sync_notice");
check('D: no deletion notice exists at all', (noticeRows?.n ?? -1) === 0, JSON.stringify(noticeRows));

// ---- and his newer row travels back: the computer comes back with it, because it is the newer edit
let cycleError = '';
try { await firestoreExchange(phone, phoneClient, 'android'); await firestoreExchange(pc, pcClient, 'pc'); } catch (e) { cycleError = String((e as Error)?.message ?? e); }
check('the next exchange on both sides ends clean', cycleError === '', cycleError);
const pc300After = await pc.get<{ deleted_at: string | null; labor_cost: number }>("SELECT deleted_at, labor_cost FROM repairs WHERE device_code = 'DV-0300'");
check('the computer takes his newer edit back', pc300After?.deleted_at === null && pc300After?.labor_cost === 900, JSON.stringify(pc300After));

await fake.close();
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
