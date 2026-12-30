/** «مقارنة الجهازين»: the numbers it prints are the card's own, and the duplicate count tells a doubled row from a missing one.
 * Run from the repo root: npx tsx tests-android/sync-compare-proof.ts */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { buildContainer } from '../backend/src/container';
import { MiniRouter, dispatch } from '../backend/src/bridge/miniexpress';
import { createErrorHandler } from '../backend/src/core/errors/errorHandler';

// The migrations live beside this file, not beside the runner's working directory: the gate runs every proof with
// cwd=backend, and resolving from cwd sent these proofs looking for backend/backend/src/migrations.
const here = path.dirname(new URL(import.meta.url).pathname);
const MIGRATIONS = path.join(here, '../backend/src/migrations');

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-'));
const opened = openDatabase({ path: path.join(tmp, 'shop.db'), key: crypto.randomBytes(32) });
migrate({ db: opened.db, dir: MIGRATIONS, capabilities: { sqliteVersion: '3.50', fts5: true, fts5Trigram: true } });
const db = new NodeADb(opened.db);
const c = buildContainer({ db, capabilities: (opened as unknown as { capabilities: unknown }).capabilities } as never);
if (!(c.routers['/settings'] instanceof MiniRouter)) {
  console.error('FAIL run this through scripts-android/… or npm test — the container built Express routers');
  process.exit(1);
}

// one repair with a part and a deposit, so every figure has something behind it
opened.db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد','0100')").run();
opened.db.prepare("INSERT INTO categories (name) VALUES ('قطع')").run();
opened.db.prepare("INSERT INTO items (name, name_norm, category_id, quantity, purchase_price, sell_price) VALUES ('شاشة','شاشة',1,5,10000,25000)").run();
opened.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, parts_total, total, status) VALUES (1,'DV-0001',1,1,5000,25000,30000,'in_repair')").run();
opened.db.prepare("INSERT INTO repair_items (repair_id, item_id, item_name, quantity, price_at_time, cost_at_time) VALUES (1,1,'شاشة',1,25000,10000)").run();
opened.db.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1,12000,'2026-12-17T09:00:00.000Z')").run();

const money = async (month?: string) => {
  const d = await c.services.reports.dashboard(new Date(), month);
  return { profit: d.treasury.monthProfit, drawer: d.treasury.capital, stockValue: d.stock.inventoryValue, customerRemaining: d.repairs.outstanding, supplierDue: d.suppliers.outstanding };
};
const { createSyncRouter } = await import('../frontend/src/bridge/syncRouter');
const api = new MiniRouter();
api.use('/sync', createSyncRouter(db, 'android', undefined, money) as never);
api.use(createErrorHandler({ error: () => {} }) as never);

const res = await dispatch(api, 'GET', '/sync/compare', undefined, {});
check('the comparison answers', res.status === 200, `${res.status}`);
const data = (res.body as { data: Record<string, unknown> }).data as {
  money: Record<string, number>; tables: Array<{ tbl: string; rows: number; deleted: number; duplicates: number }>;
};
const dash = await money();
check('its five figures are the home screen\'s own', JSON.stringify(data.money) === JSON.stringify(dash), `${JSON.stringify(data.money)} vs ${JSON.stringify(dash)}`);
const byName = (t: string) => data.tables.find((x) => x.tbl === t);
check('every synced table is listed', data.tables.length >= 17 && !!byName('repairs') && !!byName('profit_transactions') && !!byName('stock_movements'), `${data.tables.length} tables`);
check('the counts are this device\'s rows', byName('repairs')?.rows === 1 && byName('repair_items')?.rows === 1, JSON.stringify({ repairs: byName('repairs'), items: byName('repair_items') }));

// a doubled row is what the duplicate count is for: the same payment written twice
opened.db.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1,12000,'2026-12-17T09:00:00.000Z')").run();
const again = await dispatch(api, 'GET', '/sync/compare', undefined, {});
const doubled = (again.body as { data: { tables: Array<{ tbl: string; duplicates: number }> } }).data.tables.find((x) => x.tbl === 'repair_payments');
check('a row written twice shows up as a duplicate group', (doubled?.duplicates ?? 0) === 1, JSON.stringify(doubled));
check('and an honest table shows none', (byName('customers')?.duplicates ?? -1) === 0, JSON.stringify(byName('customers')));

opened.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
