import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { clearSyncDiagBuffer, syncDiagFacts, syncDiagReport, syncDiagText } from '../backend/src/core/sync/diagnostics';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-diag-facts-'));
const opened = openDatabase({ path: path.join(tmp, 'shop.db'), key: crypto.randomBytes(32) });
try {
  migrate({ db: opened.db, dir: fileURLToPath(new URL('../backend/src/migrations', import.meta.url)), capabilities: opened.capabilities });
  const raw = opened.db;
  raw.prepare('INSERT INTO sync_waiting (tbl, remote_id, column_name, peer, row) VALUES (?, ?, ?, ?, ?)').run(
    'repairs', 51, 'customer_id', 'pc', JSON.stringify({ customer_id: 740 }));
  raw.prepare('INSERT INTO sync_waiting (tbl, remote_id, column_name, peer, row) VALUES (?, ?, ?, ?, ?)').run(
    'capital_transactions', 52, 'ref_id', 'pc', JSON.stringify({ amount: 250, ref_type: 'repair', ref_id: 740 }));
  raw.prepare('INSERT INTO sync_waiting (tbl, remote_id, column_name, peer, row) VALUES (?, ?, ?, ?, ?)').run(
    'profit_transactions', 53, 'ref_id', 'pc', JSON.stringify({ amount: 200, ref_type: 'repair', ref_id: 740 }));
  raw.prepare('INSERT INTO sync_waiting (tbl, remote_id, column_name, peer, row) VALUES (?, ?, ?, ?, ?)').run(
    'repairs', 54, 'repair_id', 'pc', '{malformed json');
  raw.prepare("INSERT INTO sync_conflict (tbl, remote_id, local_id, reason, peer, detail, remote_row) VALUES ('repairs', 61, 0, 'rejected', 'android', ?, '{}')").run('bad row\nnot a second diagnostic line');
  raw.prepare("INSERT INTO sync_deferred (tbl, remote_id, parent_tbl, parent_local_id, row) VALUES ('repair_payments', 71, 'repairs', 740, '{}')").run();
  raw.prepare("INSERT INTO sync_report (tbl, remote_id, peer, detail) VALUES ('stock_movements', 81, 'android', 'waiting report')").run();
  raw.prepare("INSERT INTO settings (key, value) VALUES ('sync_last_exchange_error', '2026-12-26 publish categories#11: network timeout')").run();
  raw.prepare("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (250, 'deposit', 'repair', 740, '2026-12-26T10:00:00.000Z')").run();
  raw.prepare("INSERT INTO capital_transactions (amount, kind, created_at) VALUES (100, 'adjustment', '2026-12-25T10:00:00.000Z')").run();
  raw.prepare("INSERT INTO profit_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (200, 'repair_collection', 'repair', 740, '2026-12-26T11:00:00.000Z')").run();
  raw.prepare("INSERT INTO profit_transactions (amount, kind, created_at) VALUES (50, 'adjustment', '2026-12-25T11:00:00.000Z')").run();

  const customerId = Number(raw.prepare("INSERT INTO customers (name) VALUES ('diagnostic fixture')").run().lastInsertRowid);
  const repairId = Number(raw.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, total) VALUES (9001, 'DV-9901', ?, 0)").run(customerId).lastInsertRowid);
  raw.prepare("UPDATE sync_uid SET uid = 'repair-test-uid' WHERE tbl = 'repairs' AND local_id = ?").run(repairId);
  raw.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at, deleted_at) VALUES (?, 333, '2026-12-01T10:00:00.000Z', '2026-12-02T10:00:00.000Z')").run(repairId);
  raw.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (?, 100, '2026-11-30T10:00:00.000Z')").run(repairId);

  const categoryId = (raw.prepare('SELECT id FROM categories ORDER BY id LIMIT 1').get() as { id: number }).id;
  const itemId = Number(raw.prepare("INSERT INTO items (name, name_norm, category_id) VALUES ('diagnostic fixture', 'diagnostic fixture', ?)").run(categoryId).lastInsertRowid);
  raw.prepare("UPDATE sync_uid SET uid = 'item-test-uid' WHERE tbl = 'items' AND local_id = ?").run(itemId);
  raw.prepare("INSERT INTO stock_movements (item_id, change_qty, reason, created_at) VALUES (?, 2, 'adjustment', '2026-12-03T10:00:00.000Z')").run(itemId);
  raw.prepare("INSERT INTO stock_movements (item_id, change_qty, reason, created_at) VALUES (?, 1, 'repair_return', '2026-12-02T10:00:00.000Z')").run(itemId);

  const before = (raw.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
  const testDb = new NodeADb(raw);
  const text = await syncDiagFacts(testDb);
  clearSyncDiagBuffer();
  assert.equal(syncDiagText(200), '', 'the no-attempt case starts with an empty log');
  const emptyLogReport = await syncDiagReport(testDb);
  const after = (raw.prepare('SELECT total_changes() AS n').get() as { n: number }).n;

  assert.match(text, /^الحقائق/m);
  assert.match(emptyLogReport, /^الحقائق/m, 'full export still has facts when the attempt log is empty');
  assert.ok(text.includes('publish categories#11: network timeout'), text);
  assert.ok(text.includes('"repairs" | "customer_id"=740 | 1'), text);
  assert.ok(text.includes('"capital_transactions" | النوع="repair" | المرجع=740 | عدد=1 | المجموع=250'), text);
  assert.ok(text.includes('"profit_transactions" | النوع="repair" | المرجع=740 | عدد=1 | المجموع=200'), text);
  assert.ok(text.includes('الصفوف المرفوضة غير المحلولة: 1'), text);
  assert.ok(text.includes('bad row\\nnot a second diagnostic line'), text);
  assert.ok(text.includes('صفوف مؤجلة: 1'), text);
  assert.ok(text.includes('تقارير غير معروضة: 1'), text);
  assert.ok(text.includes('حركات الدرج=2 | مجموع الدرج=350'), text);
  assert.ok(text.includes('حركات الأرباح=2 | مجموع الأرباح=250'), text);
  assert.ok(text.includes('"capital_transactions" | صفوف=2'), text);
  assert.ok(text.includes('capital_transactions (amount | kind | created_at):'), text);
  assert.ok(text.includes('  100 | \"adjustment\" | \"2026-12-25T10:00:00.000Z\"'), text);
  assert.ok(text.includes('  250 | \"deposit\" | \"2026-12-26T10:00:00.000Z\"'), text);
  assert.ok(text.indexOf('  100 | \"adjustment\"') < text.indexOf('  250 | \"deposit\"'), text);
  assert.ok(text.includes('profit_transactions (amount | kind | created_at):'), text);
  assert.ok(text.includes('  50 | \"adjustment\" | \"2026-12-25T11:00:00.000Z\"'), text);
  assert.ok(text.indexOf('  50 | \"adjustment\"') < text.indexOf('  200 | \"repair_collection\"'), text);
  assert.ok(text.includes('repair_payments (repair uid | amount | paid_at | deleted_at):'), text);
  assert.ok(text.includes('  \"repair-test-uid\" | 100 | \"2026-11-30T10:00:00.000Z\" | null'), text);
  assert.ok(text.includes('  \"repair-test-uid\" | 333 | \"2026-12-01T10:00:00.000Z\" | \"2026-12-02T10:00:00.000Z\"'), text);
  assert.ok(text.indexOf('  \"repair-test-uid\" | 100') < text.indexOf('  \"repair-test-uid\" | 333'), text);
  assert.ok(text.includes('stock_movements (item uid | change_qty | reason | created_at):'), text);
  assert.ok(text.includes('  \"item-test-uid\" | 1 | \"repair_return\" | \"2026-12-02T10:00:00.000Z\"'), text);
  assert.ok(text.includes('  \"item-test-uid\" | 2 | \"adjustment\" | \"2026-12-03T10:00:00.000Z\"'), text);
  assert.ok(text.indexOf('  \"item-test-uid\" | 1') < text.indexOf('  \"item-test-uid\" | 2'), text);
  assert.ok(text.indexOf('capital_transactions (amount | kind | created_at):') < text.indexOf('profit_transactions (amount | kind | created_at):'), text);
  assert.ok(text.indexOf('profit_transactions (amount | kind | created_at):') < text.indexOf('repair_payments (repair uid | amount | paid_at | deleted_at):'), text);
  assert.ok(text.indexOf('repair_payments (repair uid | amount | paid_at | deleted_at):') < text.indexOf('stock_movements (item uid | change_qty | reason | created_at):'), text);
  assert.equal(after, before, 'diagnostics must remain read-only');
  console.log('PASS sync diagnostics export includes queue facts, ledger amounts and identities, rejected/deferred/report counts, table totals and performs no writes');
} finally {
  opened.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
