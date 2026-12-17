// Run: npx tsx ../tests-android/shop-profile-proof.ts (from backend/)
//
// «كمان اسم المحل مجاش من الكومبيوتر مع النسخة». The shop's details (name, phone, address) lived in local-only settings keys,
// which are never shipped — so the phone's «بيانات المحل» card stayed empty while the computer had the name. They are now one
// synced row (shop_profile, id = 1), read and written through the same SettingsRepository the card already uses.
//
// Proved here: computer → phone, phone → computer, last writer wins by updated_at (no question), and nothing echoes back.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { SettingsRepository } from '../backend/src/core/database/coreRepositories';
import { createFirestoreClient } from '../backend/src/core/sync/firestoreClient';
import { applyRemote, firestoreExchange } from '../backend/src/core/sync/firestore';
import { fakeFirestore } from './firestore-fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'src/migrations');
const open = (name: string) => {
  const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) });
  migrate({ db: o.db, dir, capabilities: caps });
  return new NodeADb(o.db);
};
const pending = async (db: NodeADb): Promise<number> =>
  ((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL AND superseded_at IS NULL'))?.n ?? -1);

const pc = open('pc.db');
const phone = open('phone.db');
const pcSettings = new SettingsRepository(pc);
const phoneSettings = new SettingsRepository(phone);

// ---- the computer is the shop that already exists
await pc.run("UPDATE shop_profile SET name = 'AHMED FIX PRO', phone = '01000000001', address = 'القاهرة', updated_at = '2026-12-01T09:00:00.000Z' WHERE id = 1");
check('the computer reads its own details from the row', (await pcSettings.get('shop_name')) === 'AHMED FIX PRO');
check('the phone starts empty, exactly like his', (await phoneSettings.get('shop_name')) === '', JSON.stringify(await phoneSettings.get('shop_name')));

const fake = await fakeFirestore();
const target = { projectId: 'demo-profile', apiKey: 'unused', baseUrl: fake.url };
const pcClient = createFirestoreClient(target); const phoneClient = createFirestoreClient(target);
pcClient.useToken('owner', 'shop-1'); phoneClient.useToken('owner', 'shop-1');
await firestoreExchange(pc, pcClient, 'pc');
await firestoreExchange(phone, phoneClient, 'android');

check('the shop name reached the phone', (await phoneSettings.get('shop_name')) === 'AHMED FIX PRO', JSON.stringify(await phoneSettings.get('shop_name')));
check('with the phone and the address', (await phoneSettings.get('shop_phone')) === '01000000001' && (await phoneSettings.get('shop_address')) === 'القاهرة');
check('and the phone does not send it back', (await pending(phone)) === 0, `pending=${await pending(phone)}`);
const quiet = await firestoreExchange(phone, phoneClient, 'android');
check('a second run publishes nothing', quiet.sent === 0, `sent=${quiet.sent}`);

// ---- he edits it on the phone: the computer must get it
await phoneSettings.set('shop_name', 'محل أحمد للصيانة');
await phoneSettings.set('shop_address', 'الجيزة');
check('the edit is queued once per save', (await pending(phone)) === 2, `pending=${await pending(phone)}`);
const up = await firestoreExchange(phone, phoneClient, 'android');
check('the phone publishes it', up.sent === 2, `sent=${up.sent}`);
await firestoreExchange(pc, pcClient, 'pc');
check('the computer now has the phone\'s name', (await pcSettings.get('shop_name')) === 'محل أحمد للصيانة', JSON.stringify(await pcSettings.get('shop_name')));
check('and the phone\'s address', (await pcSettings.get('shop_address')) === 'الجيزة');
check('with no question raised about it', ((await pc.get<{ n: number }>("SELECT COUNT(*) AS n FROM sync_conflict WHERE tbl = 'shop_profile' AND resolved_at IS NULL"))?.n ?? -1) === 0);

// ---- last writer wins: an OLDER row from the computer must not undo the newer phone edit
await pc.run("UPDATE shop_profile SET name = 'اسم قديم', updated_at = '2026-12-02T09:00:00.000Z' WHERE id = 1");
await pc.run("INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('shop_profile', 1, 'update', null)");
await firestoreExchange(pc, pcClient, 'pc');
await applyRemote(phone, phoneClient, 'pc');
check('an older version from the other device does not overwrite the newer one', (await phoneSettings.get('shop_name')) === 'محل أحمد للصيانة', JSON.stringify(await phoneSettings.get('shop_name')));

// ---- and the newer one does
await pc.run("UPDATE shop_profile SET name = 'اسم أحدث', updated_at = '2026-12-31T09:00:00.000Z' WHERE id = 1");
await pc.run("INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('shop_profile', 1, 'update', null)");
await firestoreExchange(pc, pcClient, 'pc');
await applyRemote(phone, phoneClient, 'pc');
check('a newer one does', (await phoneSettings.get('shop_name')) === 'اسم أحدث', JSON.stringify(await phoneSettings.get('shop_name')));
check('and it still does not echo back', (await pending(phone)) === 0, `pending=${await pending(phone)}`);

await fake.close();
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
