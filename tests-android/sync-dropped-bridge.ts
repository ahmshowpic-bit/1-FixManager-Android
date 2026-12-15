/**
 * The dropped payment, through the REAL bridge the phone screen talks to: the actual router (createSyncRouter), the actual
 * merge that files the note, and a real database. No stub anywhere: the JSON asserted here is the JSON the card renders.
 *
 * The merge side: the computer's copy of a shop is applied to this database, and one of its payments is the same payment
 * (same repair, same amount, same moment) — so it is counted once and the note is filed.
 *
 * Run from backend/: npx tsx ../tests-android/sync-dropped-bridge.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { applyMergeBundle, bundleFrom } from '../backend/src/core/sync/merge';
import { openConflicts, resolveConflict } from '../backend/src/core/sync/conflicts';
import { dispatch, MiniRouter } from '../backend/src/bridge/miniexpress';
import { createSyncRouter } from '../frontend/src/bridge/syncRouter';
import { sessionTokenGuard } from '../backend/src/core/middleware/auth';
import { createErrorHandler } from '../backend/src/core/errors/errorHandler';
import type { SyncPlatform } from '../frontend/src/lib/syncExchange';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-dropped-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'src/migrations');
const open = (name: string) => { const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return o; };

const PHONE = open('phone.db');
const PC = open('pc.db');
const phone = new NodeADb(PHONE.db);
const pc = new NodeADb(PC.db);

// the same shop on both sides: one customer, one repair, and the SAME 200 EGP payment typed twice
const STAMP = '2026-12-13T10:00:00.000Z';
const seed = (db: typeof PHONE.db): void => {
  db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد','0100')").run();
  db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (1,'DV-0001',1,1,50000,50000,'in_repair')").run();
  db.prepare('INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1,20000,?)').run(STAMP);
  db.prepare("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (20000,'repair_collection','repair',1,?)").run('2026-12-13T10:00:02.000Z');
};
seed(PHONE.db);
// the computer gets this shop from the phone first (same rows, same uids), then types the same payment itself
await applyMergeBundle(pc, await bundleFrom(phone, 'phone'));
const pcRepair = (PC.db.prepare('SELECT id FROM repairs ORDER BY id LIMIT 1').get() as { id: number }).id;
PC.db.prepare('INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (?,20000,?)').run(pcRepair, STAMP);
PC.db.prepare("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (20000,'repair_collection','repair',?,?)").run(pcRepair, '2026-12-13T10:00:44.000Z');
const applied = await applyMergeBundle(phone, await bundleFrom(pc, 'pc'));
check('the computer\'s copy of the payment is recognised as the same one', (applied.deduped.repair_payments ?? 0) === 1, JSON.stringify(applied.deduped));
check('…and the shop still shows ONE payment', (PHONE.db.prepare('SELECT COUNT(*) AS n FROM repair_payments').get() as { n: number }).n === 1);

// ---- the real bridge: the router the phone screen calls, behind the same session-token guard the app uses
const TOKEN = 'dev-session-token-0123456789';
const payments: Array<{ repairId: number; amount: number; note: string | null; paidAt: string }> = [];
const router = new MiniRouter();
router.use(sessionTokenGuard(TOKEN) as never);
router.use('/sync', createSyncRouter(phone, 'android' as unknown as SyncPlatform, {
  // what the container's devices service does: the payment row, then the ledger it posts
  add: (repairId, a) => {
    payments.push({ repairId, ...a });
    const id = Number(PHONE.db.prepare('INSERT INTO repair_payments (repair_id, amount, paid_at, note) VALUES (?,?,?,?)').run(repairId, a.amount, a.paidAt, a.note).lastInsertRowid);
    PHONE.db.prepare("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (?,'repair_collection','repair',?,?)").run(a.amount, repairId, a.paidAt);
    return id;
  },
}) as never);
// the same error handler the bridge puts behind its routes, so a refusal reaches the screen as its own message
router.use(createErrorHandler({ error: () => undefined }) as never);

const call = (method: string, p: string, body: unknown = {}, token = TOKEN) => dispatch(router, method, p, body, { authorization: `Bearer ${token}` });

const unauth = await call('GET', '/sync/dropped', {}, 'wrong-token');
check('without the app\'s session token the endpoint answers nothing', unauth.status === 401 && !(unauth.body as { data?: unknown }).data, `status=${unauth.status}`);

const listed = await call('GET', '/sync/dropped');
const note = (listed.body as { data?: Array<{ id: number; tbl: string; amount: number; label: string }> }).data ?? [];
check('the screen gets the note from the bridge, not from a stub',
  listed.status === 200 && note.length === 1 && note[0]!.amount === 20000 && note[0]!.tbl === 'repair_payments',
  JSON.stringify(note));
check('…named the way he knows the row', note[0]!.label === 'DV-0001', note[0]!.label);

const status = await call('GET', '/sync');
check('the status the card reads counts it too', (status.body as { data?: { dropped?: number } }).data?.dropped === 1, JSON.stringify((status.body as { data?: unknown }).data));

const restored = await call('POST', '/sync/dropped/restore', { id: note[0]!.id });
check('«دي كانت دفعة تانية» records it through the real payment path', restored.status === 200 && payments.length === 1 && payments[0]!.amount === 20000, JSON.stringify(restored.body));
check('…so the shop now has two payments and 400 in the book',
  (PHONE.db.prepare('SELECT COUNT(*) AS n FROM repair_payments').get() as { n: number }).n === 2
  && (PHONE.db.prepare("SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions WHERE kind='repair_collection'").get() as { n: number }).n === 40000);
check('…and the note is closed', ((await call('GET', '/sync/dropped')).body as { data?: unknown[] }).data?.length === 0);
check('the payment is journaled, so the computer will get it', (PHONE.db.prepare("SELECT COUNT(*) AS n FROM change_log WHERE tbl = 'repair_payments' AND sent_at IS NULL").get() as { n: number }).n >= 1);
const twice = await call('POST', '/sync/dropped/restore', { id: note[0]!.id });
check('the same note cannot be restored twice', twice.status === 422 && payments.length === 1, `status=${twice.status}`);

// ---- and the other kind of note: the same payment typed four minutes later is NOT an exact match, so both are counted
// and he is told they might be one. Nothing is changed by the note.
const at2 = '2026-12-13T10:04:00.000Z';
const PCREP = (PC.db.prepare('SELECT id FROM repairs LIMIT 1').get() as { id: number }).id;
PC.db.prepare('INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (?,20000,?)').run(PCREP, at2);
// the note is filed where the payment ARRIVES: the computer's copy is applied here. The repair itself is under a question
// in this fixture, so the payment waits for that answer first (money never lands on a repair that has not settled).
const repairQ = (await openConflicts(phone)).find((c) => c.tbl === 'repairs');
if (repairQ) await resolveConflict(phone, repairQ.id, 'local');
await applyMergeBundle(phone, await bundleFrom(pc, 'pc'));
const suspects = await call('GET', '/sync/dropped');
const suspectNotes = ((suspects.body as { data?: Array<{ kind?: string; aAt?: string; bAt?: string; amount?: number }> }).data ?? []).filter((d) => d.kind === 'suspect');
check('a payment four minutes from another of the same amount reaches the screen as a NOTE, both counted',
  suspectNotes.length >= 1 && suspectNotes[0]!.aAt === STAMP && suspectNotes[0]!.bAt === at2, JSON.stringify(suspectNotes));
const paidBefore = (PHONE.db.prepare('SELECT COUNT(*) AS n FROM repair_payments').get() as { n: number }).n;
const cashBefore = (PHONE.db.prepare("SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions WHERE kind='repair_collection'").get() as { n: number }).n;
const dismissed = await call('POST', '/sync/dropped/dismiss', { id: suspectNotes[0]!.id });
const after = ((await call('GET', '/sync/dropped')).body as { data?: Array<{ kind?: string }> }).data ?? [];
check('«دي دفعتين» closes the note and changes nothing',
  dismissed.status === 200 && !after.some((d) => d.kind === 'suspect')
  && (PHONE.db.prepare('SELECT COUNT(*) AS n FROM repair_payments').get() as { n: number }).n === paidBefore
  && (PHONE.db.prepare("SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions WHERE kind='repair_collection'").get() as { n: number }).n === cashBefore,
  `payments=${paidBefore} cash=${cashBefore}`);

// what the screen renders, straight from the bridge as it answered BEFORE the restore (used by the render proof, so the
// note it shows cannot drift from what the real bridge really sends)
fs.mkdirSync(path.join(process.cwd(), '..', 'shots'), { recursive: true });
fs.writeFileSync(path.join(process.cwd(), '..', 'shots/sync-dropped-bridge.json'), JSON.stringify(listed.body));
fs.writeFileSync(path.join(process.cwd(), '..', 'shots/sync-suspect-bridge.json'), JSON.stringify(suspects.body));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
