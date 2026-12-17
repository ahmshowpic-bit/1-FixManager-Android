/** Protocol 2: the duplicate money-row report deletes nothing. Financial history is append-only —
 * identical movements with distinct uids are distinct movements, and a wrong movement is corrected
 * by a reversing movement, never by a cleanup erasing rows.
 * Run: npx tsx tests-android/ledger-dedupe-proof.ts (from the repo root; also works from backend/). */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { dedupeLedger, duplicateLedgerGroups } from '../backend/src/core/sync/compare';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dedupe-'));
const opened = openDatabase({ path: path.join(tmp, 'shop.db'), key: crypto.randomBytes(32) });
migrate({ db: opened.db, dir: path.join(path.dirname(new URL(import.meta.url).pathname), '../backend/src/migrations'), capabilities: { sqliteVersion: '3.50', fts5: true, fts5Trigram: true } });
const db = new NodeADb(opened.db);
const rows = (tbl: string): number => (opened.db.prepare(`SELECT COUNT(*) AS n FROM ${tbl}`).get() as { n: number }).n;
const ins = (note: string | null, at: string, amount = 5000) =>
  opened.db.prepare("INSERT INTO profit_transactions (amount, kind, note, ref_type, ref_id, created_at) VALUES (?, 'adjustment', ?, NULL, NULL, ?)").run(amount, note, at);

// three identical movements (each with its own uid from the trigger), one differing in note, one in moment
ins(null, '2026-12-17T14:07:00.000Z');
ins(null, '2026-12-17T14:07:00.000Z');
ins(null, '2026-12-17T14:07:00.000Z');
ins('ملاحظة مختلفة', '2026-12-17T14:07:00.000Z');
ins(null, '2026-12-17T14:07:00.500Z');
check('five rows are there to start with', rows('profit_transactions') === 5, `${rows('profit_transactions')}`);

const groups = await duplicateLedgerGroups(db);
check('identical movements with distinct uids form no group', groups.length === 0, JSON.stringify(groups));

const journalBefore = rows('change_log');
const report = await dedupeLedger(db, true);
check('remove=true still deletes nothing', rows('profit_transactions') === 5 && report.rowsBefore === report.rowsAfter,
  `${report.rowsBefore} → ${report.rowsAfter}`);
check('totals are unchanged', report.totalBefore === report.totalAfter && report.totalBefore === 25000,
  `${report.totalBefore} → ${report.totalAfter}`);
check('nothing was journaled, so nothing can travel', rows('change_log') === journalBefore, `${journalBefore} → ${rows('change_log')}`);
const again = await dedupeLedger(db, true);
check('a second run also deletes nothing', again.rowsBefore === again.rowsAfter && rows('profit_transactions') === 5);

// the door stays shut: a normal delete is refused, and a rewrite still is
let refused = false;
try { opened.db.prepare("DELETE FROM profit_transactions WHERE id = (SELECT MIN(id) FROM profit_transactions)").run(); } catch { refused = true; }
check('a normal delete of a ledger row is still refused', refused);
let rewrite = false;
try { opened.db.prepare("UPDATE profit_transactions SET amount = 1 WHERE id = (SELECT MIN(id) FROM profit_transactions)").run(); } catch { rewrite = true; }
check('and a rewrite is still refused', rewrite);

opened.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
