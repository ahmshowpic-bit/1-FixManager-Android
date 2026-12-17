/** The duplicate money-row cleanup: it deletes exact copies and nothing else, travels nowhere, and can be run twice safely.
 * Run: node scripts-android/ledger-dedupe-proof.mjs (it needs the mini router factory, like the other bridge proofs). */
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
migrate({ db: opened.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: { sqliteVersion: '3.50', fts5: true, fts5Trigram: true } });
const db = new NodeADb(opened.db);
const rows = (tbl: string): number => (opened.db.prepare(`SELECT COUNT(*) AS n FROM ${tbl}`).get() as { n: number }).n;
const ins = (note: string | null, at: string, amount = 5000) =>
  opened.db.prepare("INSERT INTO profit_transactions (amount, kind, note, ref_type, ref_id, created_at) VALUES (?, 'adjustment', ?, NULL, NULL, ?)").run(amount, note, at);

// three exact copies of one row, one row that differs only in note, one that differs only in its moment
ins(null, '2026-12-17T14:07:00.000Z');
ins(null, '2026-12-17T14:07:00.000Z');
ins(null, '2026-12-17T14:07:00.000Z');
ins('ملاحظة مختلفة', '2026-12-17T14:07:00.000Z');
ins(null, '2026-12-17T14:07:00.500Z');
check('five rows are there to start with', rows('profit_transactions') === 5, `${rows('profit_transactions')}`);

const groups = await duplicateLedgerGroups(db);
check('only the three identical copies form a group', groups.length === 1 && groups[0]!.copies === 3, JSON.stringify(groups.map((g) => g.copies)));

const journalBefore = rows('change_log');
const report = await dedupeLedger(db, true);
check('(a) the copies are really gone: the row count drops', rows('profit_transactions') === 3, `${report.rowsBefore} → ${report.rowsAfter}`);
check('(b) a row differing only in note is kept', (opened.db.prepare("SELECT COUNT(*) AS n FROM profit_transactions WHERE note = 'ملاحظة مختلفة'").get() as { n: number }).n === 1);
check('(b) a row differing only in its moment is kept', (opened.db.prepare("SELECT COUNT(*) AS n FROM profit_transactions WHERE created_at LIKE '%.500Z'").get() as { n: number }).n === 1);
check('(c) nothing was journaled, so nothing can travel', rows('change_log') === journalBefore, `${journalBefore} → ${rows('change_log')}`);
check('(d) the two switches are back', (opened.db.prepare('SELECT applying, deduping FROM sync_state WHERE id = 1').get() as { applying: number; deduping: number }).applying === 0
  && (opened.db.prepare('SELECT deduping FROM sync_state WHERE id = 1').get() as { deduping: number }).deduping === 0);
const again = await dedupeLedger(db, true);
check('(e) a second run removes nothing and says so', again.rowsBefore === again.rowsAfter && again.groups.length === 0, `${again.rowsBefore} → ${again.rowsAfter}, groups=${again.groups.length}`);

// the door is shut for everything else: a normal delete is still refused, and a rewrite still is
let refused = false;
try { opened.db.prepare("DELETE FROM profit_transactions WHERE id = (SELECT MIN(id) FROM profit_transactions)").run(); } catch { refused = true; }
check('a normal delete of a ledger row is still refused', refused);
let rewrite = false;
try { opened.db.prepare("UPDATE profit_transactions SET amount = 1 WHERE id = (SELECT MIN(id) FROM profit_transactions)").run(); } catch { rewrite = true; }
check('and a rewrite is still refused', rewrite);

// and if the delete throws mid-way, both switches still come back
opened.db.exec('CREATE TRIGGER t_boom BEFORE DELETE ON profit_transactions WHEN (SELECT deduping FROM sync_state WHERE id = 1) = 1 BEGIN SELECT RAISE(ABORT, \'boom\'); END');
ins(null, '2026-12-17T15:00:00.000Z');
ins(null, '2026-12-17T15:00:00.000Z');
let threw = false;
try { await dedupeLedger(db, true); } catch { threw = true; }
const state = opened.db.prepare('SELECT applying, deduping FROM sync_state WHERE id = 1').get() as { applying: number; deduping: number };
check('(d) a failing delete still restores both switches', threw && state.applying === 0 && state.deduping === 0, JSON.stringify(state));
opened.db.exec('DROP TRIGGER t_boom');

opened.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
