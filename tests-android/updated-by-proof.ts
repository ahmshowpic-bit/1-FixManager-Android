/**
 * updated_by: every editable row records who last changed it (the merge's conflict list shows it beside each side).
 * Proves the additive column, the path mapping, and the guard actually stamping the row.
 * Run from backend/: npx tsx ../tests-android/updated-by-proof.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { SettingsRepository } from '../backend/src/core/database/coreRepositories';
import { PinService } from '../backend/src/modules/settings/pin.service';
import { StaffService, touchTarget, MANAGER_NAME } from '../backend/src/modules/settings/staff.service';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-updated-by-'));
const opened = openDatabase({ path: path.join(tmp, 'shop.db'), key: crypto.randomBytes(32) });
migrate({ db: opened.db, dir: path.join(process.cwd(), 'src/migrations'), capabilities: { sqliteVersion: '3.50', fts5: true, fts5Trigram: true } });
const db = new NodeADb(opened.db);

const cols = (t: string) => (opened.db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
for (const t of ['items', 'customers', 'suppliers', 'repairs', 'repair_items', 'repair_payments', 'technicians']) {
  check(`${t} carries updated_by`, cols(t).includes('updated_by'));
}
for (const t of ['stock_movements', 'capital_transactions', 'profit_transactions', 'repair_status_history']) {
  check(`${t} is a ledger table and stays untouched (no updated_by)`, !cols(t).includes('updated_by'));
}

// the path → row mapping
check('PATCH /repairs/12/status stamps repairs 12', JSON.stringify(touchTarget('PATCH', '/repairs/12/status', null)) === JSON.stringify({ table: 'repairs', id: 12 }));
check('POST /repairs uses the id the response created', JSON.stringify(touchTarget('POST', '/repairs', 7)) === JSON.stringify({ table: 'repairs', id: 7 }));
check('POST /repairs/quick uses the created id', JSON.stringify(touchTarget('POST', '/repairs/quick', 9)) === JSON.stringify({ table: 'repairs', id: 9 }));
check('POST /customers maps to customers', touchTarget('POST', '/customers', 3)?.table === 'customers');
check('PATCH /inventory/items/4 maps to items', touchTarget('PATCH', '/inventory/items/4', null)?.id === 4);
check('DELETE /suppliers/5 maps to suppliers', touchTarget('DELETE', '/suppliers/5', null)?.table === 'suppliers');
check('staff edits map to technicians', touchTarget('PATCH', '/settings/staff/2', null)?.table === 'technicians');
check('a read never stamps anything', touchTarget('GET', '/repairs/12', null) === null);
check('an unrelated path stamps nothing', touchTarget('POST', '/treasury/capital', 4) === null);
check('a creation without an id stamps nothing', touchTarget('POST', '/repairs', null) === null);

// the guard itself: a write goes through it and the row ends up carrying the person
const settings = new SettingsRepository(db);
const staff = new StaffService(db, settings, new PinService(settings));
opened.db.prepare("INSERT INTO categories (name) VALUES ('قطع')").run();
opened.db.prepare("INSERT INTO customers (name) VALUES ('عميل')").run();
opened.db.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, total, status) VALUES (1,'DV-0001',1,0,'in_repair')").run();

type Req = { method: string; baseUrl: string; path: string; header: (n: string) => string | undefined; body: unknown };
type Res = { locals: Record<string, unknown>; statusCode: number; json: (b: unknown) => void; once: (e: string, f: () => void) => void; emitFinish: () => void };
const runGuard = async (method: string, p: string, statusCode = 200, responseBody: unknown = { success: true, data: {} }): Promise<void> => {
  const finished: Array<() => void> = [];
  const res: Res = {
    locals: {}, statusCode, json: () => undefined,
    once: (_e, f) => { finished.push(f); }, emitFinish: () => finished.forEach((f) => f()),
  };
  const req: Req = { method, baseUrl: '/api', path: p, header: () => undefined, body: {} };
  await new Promise<void>((resolve, reject) => {
    (staff.guard as unknown as (q: Req, s: Res, n: (e?: unknown) => void) => void)(req, res, (e?: unknown) => (e ? reject(e) : resolve()));
  });
  res.json(responseBody);
  res.emitFinish();
  await new Promise((r) => setTimeout(r, 30));   // the stamp is fire-and-forget
};
const byOf = (t: string, id: number) => (opened.db.prepare(`SELECT updated_by FROM ${t} WHERE id = ?`).get(id) as { updated_by: string | null } | undefined)?.updated_by ?? null;

await runGuard('PATCH', '/repairs/1/status');
check('a successful write stamps the row with the person using the app', byOf('repairs', 1) === MANAGER_NAME, String(byOf('repairs', 1)));

opened.db.prepare('UPDATE repairs SET updated_by = NULL').run();
await runGuard('PATCH', '/repairs/1/status', 422);
check('a refused write stamps nothing', byOf('repairs', 1) === null);

await runGuard('GET', '/repairs/1');
check('a read stamps nothing', byOf('repairs', 1) === null);

await runGuard('POST', '/customers', 201, { success: true, data: { id: 1 } });
check('a creation stamps the row the response created', byOf('customers', 1) === MANAGER_NAME, String(byOf('customers', 1)));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
