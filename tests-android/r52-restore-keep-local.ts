/**
 * Restore keeps THIS device's logins: app lock, recovery key, lock settings, technician PINs (merge by name).
 * Run from backend/: npx tsx ../tests-android/r52-restore-keep-local.ts
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { userTables, replaceMainFrom, mergeTechnicians, techKey, type TechRow } from '../backend/src/modules/settings/backupCopy';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' - ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'keep-local-'));
const open = (name: string, key: Buffer) => { const r = openDatabase({ path: path.join(tmp, name), key }); migrate({ db: r.db, dir: path.join(process.cwd(), 'src/migrations'), capabilities: r.capabilities }); return r; };
const kLive = crypto.randomBytes(32), kSrc = crypto.randomBytes(32);
const live = open('live.db', kLive), src = open('src.db', kSrc);
const setS = (db: typeof live.db, k: string, v: string) => db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(k, v);
// this device
for (const [k, v] of [['pin_hash', 'LOCAL-PIN'], ['pin_recovery_hash', 'LOCAL-REC'], ['auto_lock_minutes', '5'], ['lock_teaser', '0'], ['license_text', 'LOCAL-LIC'], ['shop_name', 'LOCAL-SHOP']] as const) setS(live.db, k, v);
const addTech = (db: typeof live.db, id: number, name: string, pin: string, active = 1) => db.prepare('INSERT INTO technicians (id, name, pin_hash, active) VALUES (?, ?, ?, ?)').run(id, name, pin, active);
addTech(live.db, 1, 'أحمد', 'LOCAL-AHMED'); addTech(live.db, 2, 'محلي فقط', 'LOCAL-ONLY'); addTech(live.db, 3, 'سعيد', 'LOCAL-SAID', 0); addTech(live.db, 4, 'فاطمة', 'LOCAL-FATMA');
// the backup
for (const [k, v] of [['pin_hash', 'BK-PIN'], ['pin_recovery_hash', 'BK-REC'], ['auto_lock_minutes', '30'], ['lock_teaser', '1'], ['license_text', 'BK-LIC'], ['shop_name', 'BK-SHOP']] as const) setS(src.db, k, v);
addTech(src.db, 1, 'سعيد', 'BK-SAID'); addTech(src.db, 2, 'أحمد', 'BK-AHMED'); addTech(src.db, 3, 'جديد', 'BK-NEW'); addTech(src.db, 4, 'فاطمه', 'BK-FATMA'); addTech(src.db, 5, 'عمر', 'BK-OMAR');
for (const [i, a] of ([[1, 1], [2, 2], [3, 3], [4, 5], [5, 99], [6, null]] as const)) src.db.prepare("INSERT INTO activity_log (id, actor_id, actor_name, action, method, path) VALUES (?, ?, 'x', 'a', 'POST', '/p')").run(i, a);
src.db.close();

const adb = new NodeADb(live.db);
await adb.exec(`ATTACH DATABASE '${path.join(tmp, 'src.db')}' AS msbak_restore KEY "x'${kSrc.toString('hex')}'"`);
// no keepPhoneLock option at all: the rule is unconditional
await replaceMainFrom(adb, 'msbak_restore', await userTables(adb, 'msbak_restore'));
await adb.exec('DETACH DATABASE msbak_restore');

const s = (k: string) => (live.db.prepare('SELECT value FROM settings WHERE key = ?').get(k) as { value: string } | undefined)?.value;
check('app lock stays', s('pin_hash') === 'LOCAL-PIN' && s('pin_recovery_hash') === 'LOCAL-REC');
check('lock settings stay', s('auto_lock_minutes') === '5' && s('lock_teaser') === '0');
check('license stays', s('license_text') === 'LOCAL-LIC');
check('ordinary settings come from the backup', s('shop_name') === 'BK-SHOP');
const rows = live.db.prepare('SELECT id, name, pin_hash, active FROM technicians ORDER BY id').all() as Array<{ id: number; name: string; pin_hash: string; active: number }>;
const t = Object.fromEntries(rows.map((r) => [r.name, r]));
check('exact name: local row kept whole (أحمد id1, local pin)', t['أحمد']?.id === 1 && t['أحمد']?.pin_hash === 'LOCAL-AHMED');
check('exact name, local inactive: local row kept whole (سعيد id3, active 0)', t['سعيد']?.id === 3 && t['سعيد']?.pin_hash === 'LOCAL-SAID' && t['سعيد']?.active === 0);
check('normalized name فاطمه = فاطمة: one local row, local pin', t['فاطمة']?.id === 4 && t['فاطمة']?.pin_hash === 'LOCAL-FATMA' && !t['فاطمه']);
check('local-only technician kept', t['محلي فقط']?.id === 2 && t['محلي فقط']?.pin_hash === 'LOCAL-ONLY');
check('backup-only keeps its id when free (عمر id5, backup pin)', t['عمر']?.id === 5 && t['عمر']?.pin_hash === 'BK-OMAR');
check('backup-only whose id is taken by a local row gets max+1 (جديد id6)', t['جديد']?.id === 6 && t['جديد']?.pin_hash === 'BK-NEW');
check('6 technicians, no duplicates', rows.length === 6);
const log = (live.db.prepare('SELECT id, actor_id FROM activity_log ORDER BY id').all() as Array<{ id: number; actor_id: number | null }>).map((r) => r.actor_id);
check('activity_log actor ids remapped (سعيد 1->3, أحمد 2->1, جديد 3->6, عمر 4->5, unknown 99->NULL, NULL stays)', JSON.stringify(log) === JSON.stringify([3, 1, 6, 5, null, null]), JSON.stringify(log));
// pure rules
const R = (id: number, name: string): TechRow => ({ id, name, pin_hash: 'p' + id, active: 1, created_at: 'c', updated_at: 'u' });
const m1 = mergeTechnicians([R(1, 'Ali')], [R(1, 'ali')]);
check('different-case name does not match (exact + normalized only), collides -> " (من النسخة)"', m1.rows.length === 2 && m1.rows.some((r) => r.name === 'ali (من النسخة)'), JSON.stringify(m1.rows.map((r) => r.name)));
const m2 = mergeTechnicians([R(1, 'أحمد')], [R(5, 'احمد'), R(7, 'أحمد ')]);
check('two backup names that normalize the same: only the lowest id takes the local one', m2.idMap.get(5) === 1 && m2.idMap.get(7) !== 1 && m2.rows.length === 2);
check('techKey: tashkeel, tatweel, alef forms, ya/alef-maqsura, ta marbuta, Arabic digits', techKey('  مُحَمَّـد   أ٣ ') === 'محمد ا3' && techKey('هدى') === 'هدي' && techKey('رحمة') === 'رحمه');
check('foreign keys consistent', live.db.prepare('PRAGMA foreign_key_check').all().length === 0);
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
