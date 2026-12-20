// Run: npx tsx ../tests-android/sync-refusal-is-one-row-proof.ts (from backend/) — a refusal of ONE row must not kill the exchange.
// His phone showed «آخر مزامنة ما كملتش: المبلغ أكبر من رصيد الأرباح» — a legitimate withdrawal, refused by the database's own
// trigger on the receiving device, rethrown as a whole-run failure instead of being held as one row he can read.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { applyMergeBundle, isRowRejection } from '../backend/src/core/sync/merge';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'refusal-android-'));
const o = openDatabase({ path: path.join(tmp, 'ph.db'), key: crypto.randomBytes(32) });
migrate({ db: o.db, dir: path.join(process.cwd(), 'src/migrations'), capabilities: { sqliteVersion: '3.50', fts5: true, fts5Trigram: true } });
const db = new NodeADb(o.db);

// 1. the classifier: our triggers' coded refusals are row refusals, SQLite's own texts too, anything else is not
check('our own trigger refusal is a row refusal', isRowRejection(new Error('PROFIT_OVERDRAW: amount exceeds profit balance')));
check('so is a SQLite constraint text', isRowRejection(new Error('CHECK constraint failed: total >= 0')));
check('a real failure is not dressed up as a row refusal', !isRowRejection(new Error('database is locked')) && !isRowRejection(new Error('no such table: repairs')));

// 2. the behaviour (v80): a peer withdrawal the receiving balance cannot YET cover applies as the
// other device's authoritative state — the funding collection may simply not have arrived yet, and
// holding it blocked the whole first transfer at 0 of 2. The rest of the bundle lands too.
const bundle = {
  from: 'phone',
  rows: {
    customers: [{ id: 1, name: 'محمد', phone: '0100' }],
    profit_transactions: [{ id: 2, kind: 'withdraw', amount: -50000, note: 'سحب', created_at: '2026-12-16T09:00:00Z' }],
  },
} as never;
const r = await applyMergeBundle(db, bundle);
check('the bundle did not fail', r !== null && r !== undefined);
check('the good row was applied', (o.db.prepare("SELECT COUNT(*) AS n FROM customers WHERE name = 'محمد'").get() as { n: number }).n === 1);
check('the withdrawal applied, not rejected', (r.rejected ?? []).length === 0, JSON.stringify(r.rejected));
const held = o.db.prepare("SELECT COUNT(*) AS n FROM sync_conflict WHERE reason = 'rejected'").get() as { n: number };
check('nothing held on the card', held.n === 0);
check('ledger holds exactly the peer row', (o.db.prepare('SELECT COALESCE(SUM(amount),0) AS s FROM profit_transactions').get() as { s: number }).s === -50000);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
