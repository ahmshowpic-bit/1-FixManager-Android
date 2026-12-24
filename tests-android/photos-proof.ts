import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { migrateAsync, parseMigrationFile } from '../backend/src/core/database/migrator.async';
import { PhotosService, PHOTO_NAME } from '../backend/src/modules/devices/photos';

let fail = 0;
const check = (n: string, ok: boolean) => { console.log(ok ? 'PASS' : 'FAIL', n); if (!ok) fail++; };
const raw = new Database(':memory:'); const db = new NodeADb(raw);
const dir = path.join(import.meta.dirname, '../backend/src/migrations');
const files = await Promise.all(fs.readdirSync(dir).filter((f) => /^\d{3,}_.*\.sql$/.test(f)).sort().map(async (f) => parseMigrationFile(f, fs.readFileSync(path.join(dir, f), 'utf8'))));
await migrateAsync({ db, files, capabilities: { fts5: true, fts5Trigram: true } });
raw.prepare("INSERT INTO customers (name) VALUES ('عميل')").run();
const cid = (raw.prepare('SELECT id FROM customers').get() as { id: number }).id;
const mk = (n: number, status = 'in_repair') => raw.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, labor_cost, total, status) VALUES (?,?,?,0,0,?)").run(n, `DV-${String(n).padStart(4, '0')}`, cid, status).lastInsertRowid as number;
const a = mk(1), b = mk(2);
const svc = new PhotosService(db as never);
check('file name pattern accepts app names only', PHOTO_NAME.test('p-12-1764300000000-1.jpg') && !PHOTO_NAME.test('../x.jpg') && !PHOTO_NAME.test('p-1-1-1.png'));
for (let i = 0; i < 4; i++) await svc.addByIdText(String(a), `p-${a}-17643000000000${i}-${i}.jpg`);
check('up to 4 photos per device', (await svc.listByIdText(String(a))).length === 4);
let over = false; try { await svc.addByIdText(String(a), `p-${a}-17643000000009-0.jpg`); } catch { over = true; }
check('a 5th photo is refused', over);
let missing = false; try { await svc.addByIdText('9999', 'p-9999-1764300000000-0.jpg'); } catch { missing = true; }
check('photo for a missing device is refused', missing);
await svc.addByIdText(String(b), `p-${b}-1764300000000-0.jpg`);
check('nothing expires while devices are in repair', (await svc.expired()).length === 0);
const now = new Date();
raw.prepare("UPDATE repairs SET status='delivered' WHERE id=?").run(a);   // trigger sets delivered_at = now
check('delivered today: photos kept', (await svc.expired()).length === 0);

const later = new Date(now.getTime() + 31 * 86_400_000);
check('30+ days after delivery: that device\'s photos expire (and only those)', (await svc.expired(later)).length === 4 && (await svc.expired(later)).every((p) => p.repairId === String(a)));
const day29 = new Date(now.getTime() + 29 * 86_400_000);
check('29 days after delivery: still kept', (await svc.expired(day29)).length === 0);
raw.prepare("DELETE FROM repair_photos WHERE repair_id = ?").run(b); raw.prepare("INSERT INTO repair_photos (repair_id, file_name) VALUES (777, 'p-777-1764300000000-0.jpg')").run();
check('rows of a device that does not exist (e.g. after a restore) expire', (await svc.expired()).some((p) => p.repairId === '777'));
const first = (await svc.listByIdText(String(a)))[0]!; await svc.removeByIdText(first.id);
check('remove deletes one row', (await svc.listByIdText(String(a))).length === 3);
console.log(fail ? '\nFAILED' : '\nall passed'); raw.close(); process.exit(fail ? 1 : 0);
