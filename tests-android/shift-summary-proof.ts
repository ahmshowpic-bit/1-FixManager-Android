import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { migrateAsync, parseMigrationFile } from '../backend/src/core/database/migrator.async';
import { StaffService } from '../backend/src/modules/settings/staff.service';

let fail = 0;
const check = (n: string, ok: boolean) => { console.log(ok ? 'PASS' : 'FAIL', n); if (!ok) fail++; };
const raw = new Database(':memory:'); const db = new NodeADb(raw);
const dir = path.join(import.meta.dirname, '../backend/src/migrations');
const files = await Promise.all(fs.readdirSync(dir).filter((f) => /^\d{3,}_.*\.sql$/.test(f)).sort().map(async (f) => parseMigrationFile(f, fs.readFileSync(path.join(dir, f), 'utf8'))));
const r = await migrateAsync({ db, files, capabilities: { fts5: true, fts5Trigram: true } });
check('migration 017 applied (repair_id column exists)', r.currentVersion === 18 && (raw.prepare("SELECT name FROM pragma_table_info('activity_log')").all() as { name: string }[]).some((c) => c.name === 'repair_id'));

raw.prepare("INSERT INTO customers (name, phone) VALUES ('أحمد علي','01000000000')").run();
const cid = (raw.prepare('SELECT id FROM customers').get() as { id: number }).id;
raw.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, device_model, labor_cost, total) VALUES (1,'DV-0001',?,'Galaxy A12',500,500)").run(cid);
raw.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, device_model, labor_cost, total) VALUES (2,'DV-0002',?,'iPhone 11',900,900)").run(cid);
const rid = (n: number) => (raw.prepare('SELECT id FROM repairs WHERE repair_number=?').get(n) as { id: number }).id;

const settings = { get: async () => null, set: async () => undefined } as never;
const pin = { isEnabled: async () => true } as never;
const staff = new StaffService(db as never, settings, pin);
const tech = { role: 'technician' as const, id: null, name: 'مصطفى' };
await staff.record(tech, 'POST', '/repairs', { x: 1 }, rid(1));                 // created: id comes from the response
await staff.record(tech, 'PATCH', `/repairs/${rid(1)}/status`, { status: 'ready' }); // id comes from the path
await staff.record(tech, 'POST', '/repairs/quick', {}, rid(2));
await staff.record(tech, 'POST', '/inventory/items', {});                       // unrelated: no device

const s = await staff.shiftSummary({ role: 'manager', id: null, name: 'المدير' } as never);
const row = s.team?.find((t) => t.name === 'مصطفى');
check('per-person counts unchanged', !!row && row.received === 2 && row.ready === 1 && row.delivered === 1);
check('jobs list the devices with code, model, customer and action', !!row && row.jobs.length === 4 &&
  row.jobs.some((j) => j.deviceCode === 'DV-0001' && j.deviceModel === 'Galaxy A12' && j.customerName === 'أحمد علي' && j.action === 'received') &&
  row.jobs.some((j) => j.deviceCode === 'DV-0001' && j.action === 'ready') &&
  row.jobs.some((j) => j.deviceCode === 'DV-0002' && j.action === 'delivered'));
const act = await staff.activity({ limit: 10 });
check('activity rows carry device code, model and customer', act.some((a) => a.deviceCode === 'DV-0001' && a.deviceModel === 'Galaxy A12' && a.customerName === 'أحمد علي') && act.some((a) => a.deviceCode === null));
// old rows (no repair_id) still work: the id is read from the path
raw.prepare("INSERT INTO activity_log (actor_name, action, method, path, kind) VALUES ('مصطفى','x','PATCH',?, 'delivered')").run(`/repairs/${rid(2)}/status`);
check('old log row without repair_id still shows its device', (await staff.activity({ limit: 1 }))[0]?.deviceCode === 'DV-0002');
console.log(`\n${fail ? 'FAILED' : 'all passed'}`);
raw.close(); process.exit(fail ? 1 : 0);
