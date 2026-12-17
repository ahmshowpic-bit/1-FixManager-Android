// Run: npx tsx ../tests-android/photo-retention-proof.ts (from backend/)
//
// His rule: «وحذف الصورة بعد ٣٠ يوم من تاريخ التسليم». The clock starts at DELIVERY, never at intake or last edit; a device that
// was never delivered keeps its pictures; a delivery time in the future is a wrong clock, not a reason to delete; and the
// synced count drops with the removal so the computer's «فيه صور على الموبايل» line disappears on its own.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { PhotosService } from '../backend/src/modules/devices/photos';
import { createFirestoreClient } from '../backend/src/core/sync/firestoreClient';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { fakeFirestore } from './firestore-fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-retention-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'src/migrations');
const open = (name: string) => {
  const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) });
  migrate({ db: o.db, dir, capabilities: caps });
  return new NodeADb(o.db);
};
const DAY = 86_400_000;
const now = new Date('2026-12-17T12:00:00.000Z');
const daysAgo = (n: number): string => new Date(now.getTime() - n * DAY).toISOString();

const phone = open('phone.db');
const pc = open('pc.db');
const photos = new PhotosService(phone);
await phone.run("INSERT INTO customers (name, phone) VALUES ('سيد عبد الله','01000000001')");

const mk = async (n: number, code: string, status: string, delivered: string | null, receivedDaysAgo: number): Promise<number> => {
  await phone.run(`INSERT INTO repairs (repair_number, device_code, code_prefix, code_number, customer_id, device_model, parts_total, labor_cost, discount, total, status, updated_by, received_at, delivered_at)
    VALUES (?, ?, 'PC', ?, 1, 'A52', 0, 1000, 0, 1000, ?, 'أحمد', ?, ?)`, n, code, n, status, daysAgo(receivedDaysAgo), delivered);
  return (await phone.get<{ id: number }>('SELECT id FROM repairs WHERE device_code = ?', code))!.id;
};
const addPhotos = async (repairId: number, n: number): Promise<void> => {
  for (let i = 1; i <= n; i++) await photos.add(repairId, `p-${repairId}-${Date.now() + i}-${i}.jpg`);
};
const countOf = async (repairId: number): Promise<number> =>
  ((await phone.get<{ n: number }>('SELECT photo_count AS n FROM repairs WHERE id = ?', repairId))?.n ?? -1);

// 40 days after delivery -> goes; 10 days after delivery -> stays; never delivered -> stays; delivered "tomorrow" -> stays
const old = await mk(600, 'DV-0600', 'delivered', daysAgo(40), 60);
const recent = await mk(601, 'DV-0601', 'delivered', daysAgo(10), 30);
const never = await mk(602, 'DV-0602', 'in_repair', null, 200);
const future = await mk(603, 'DV-0603', 'delivered', new Date(now.getTime() + DAY).toISOString(), 5);
const deleted = await mk(604, 'DV-0604', 'in_repair', null, 90);
for (const id of [old, recent, never, future, deleted]) await addPhotos(id, 2);
await phone.run("UPDATE repairs SET deleted_at = ? WHERE id = ?", daysAgo(80), deleted);
check('each device records its two pictures', (await countOf(old)) === 2 && (await countOf(never)) === 2, JSON.stringify({ old: await countOf(old), never: await countOf(never) }));

const due = await photos.expired(now);
check('only the device delivered more than 30 days ago is due', due.length === 2 && due.every((p) => p.repairId === old), JSON.stringify(due.map((p) => p.repairId)));

// the sweep the app runs: delete the file, then the index row (which drops the count)
for (const p of due) await photos.remove(p.id);
check('its pictures are gone from the index', ((await phone.get<{ n: number }>('SELECT COUNT(*) AS n FROM repair_photos WHERE repair_id = ?', old))?.n ?? -1) === 0);
check('and the count on the row is zero', (await countOf(old)) === 0);
check('the device delivered 10 days ago keeps both', (await countOf(recent)) === 2);
check('the device never delivered keeps both, whatever its age', (await countOf(never)) === 2);
check('a delivery time in the future is left alone', (await countOf(future)) === 2);
check('a deleted device is not a reason to delete his pictures', (await countOf(deleted)) === 2);
check('running it again finds nothing more (idempotent)', (await photos.expired(now)).length === 0);

// ---- the number travels, and the computer's line goes away by itself
const fake = await fakeFirestore();
const target = { projectId: 'demo-photos', apiKey: 'unused', baseUrl: fake.url };
const pcClient = createFirestoreClient(target); const phoneClient = createFirestoreClient(target);
pcClient.useToken('owner', 'shop-1'); phoneClient.useToken('owner', 'shop-1');
await firestoreExchange(phone, phoneClient, 'android');
await firestoreExchange(pc, pcClient, 'pc');
const pcCounts = async (code: string): Promise<number> =>
  ((await pc.get<{ n: number }>('SELECT photo_count AS n FROM repairs WHERE device_code = ?', code))?.n ?? -1);
check('the computer receives the counts', (await pcCounts('DV-0601')) === 2 && (await pcCounts('DV-0600')) === 0, JSON.stringify({ recent: await pcCounts('DV-0601'), old: await pcCounts('DV-0600') }));

// one removed by hand still travels
const one = (await photos.list(recent))[0]!;
await photos.remove(one.id);
await firestoreExchange(phone, phoneClient, 'android');
await firestoreExchange(pc, pcClient, 'pc');
check('a picture removed by hand travels as a smaller count', (await pcCounts('DV-0601')) === 1, JSON.stringify({ recent: await pcCounts('DV-0601') }));

// and an OLDER copy of the repair row arriving late cannot put the number back
await pc.run("UPDATE repairs SET photo_count = 2, updated_at = ? WHERE device_code = 'DV-0601'", daysAgo(5));
await pc.run("INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('repairs', (SELECT id FROM repairs WHERE device_code = 'DV-0601'), 'update', null)");
await firestoreExchange(pc, pcClient, 'pc');
await firestoreExchange(phone, phoneClient, 'android');
check('the phone keeps its own smaller count', (await countOf(recent)) === 1, JSON.stringify({ phone: await countOf(recent) }));
check('and nothing was asked about the number', ((await phone.get<{ n: number }>("SELECT COUNT(*) AS n FROM sync_conflict WHERE tbl = 'repairs' AND resolved_at IS NULL"))?.n ?? -1) === 0);

await fake.close();
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
