// Run: npx tsx tests-android/sync-baseline-proof.ts (from the repo root; also works from backend/)
//
// The agreed baseline / change base (protocol 2): a sequential edit built on the other device's edit
// applies, different-field edits on both sides BOTH apply (the old proof expected an owner question
// for notes-vs-status — superseded), an ack advances the baseline only for what actually travelled,
// and an unsent newer edit is never swallowed by an ack for the older one.
import { makeWorld, claim, pairAndBootstrap, count, checker, type Device } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { openConflictCount } from '../backend/src/core/sync/conflicts';
import { snapshotOf, type Row } from '../backend/src/core/sync/merge';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('محمد','0100')");
await pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status, problem) VALUES (1,'DV-0001',1,1,50000,50000,'in_repair','شاشة')");
await pairAndBootstrap(pc, phone);
const tick = async (d: Device) => firestoreExchange(d.db, d.ctx);
const both = async () => { await tick(phone); await tick(pc); await tick(phone); await tick(pc); };
const field = async (d: Device, col: string) =>
  (await d.db.get<Row>(`SELECT ${col} AS v FROM repairs WHERE id = 1`))?.v;
const baselineState = async (d: Device): Promise<string> => {
  const row = await d.db.get<Row>('SELECT * FROM repairs WHERE id = 1');
  const stored = await d.db.get<{ snapshot: string }>("SELECT snapshot FROM sync_row WHERE tbl = 'repairs' AND local_id = 1");
  return row && stored ? (stored.snapshot === snapshotOf(row, 'repairs') ? 'current' : 'stale') : 'none';
};

check('A: after bootstrap both sides agree', (await field(phone, 'status')) === 'in_repair' && (await field(pc, 'status')) === 'in_repair');
await phone.db.run("UPDATE repairs SET notes = 'من الموبايل' WHERE id = 1");
await both();
check('A: the phone sent its edit and the PC took it', (await field(pc, 'notes')) === 'من الموبايل');
check('A: the phone baseline moved up to what both sides now agree on', (await baselineState(phone)) === 'current', await baselineState(phone));
await pc.db.run("UPDATE repairs SET status = 'ready' WHERE id = 1");
await tick(pc); await tick(phone);
check('A: a status change built on the phone edit is APPLIED, asking nothing',
  (await field(phone, 'status')) === 'ready' && (await openConflictCount(phone.db)) === 0);

// B. different fields edited on both sides at once: both apply, neither is a question
await phone.db.run("UPDATE repairs SET notes = 'ملاحظة تانية' WHERE id = 1");
await pc.db.run("UPDATE repairs SET problem = 'شاشة وبطارية' WHERE id = 1");
await both();
check('B: different-field edits both apply on the phone',
  (await field(phone, 'notes')) === 'ملاحظة تانية' && (await field(phone, 'problem')) === 'شاشة وبطارية');
check('B: and both apply on the computer',
  (await field(pc, 'notes')) === 'ملاحظة تانية' && (await field(pc, 'problem')) === 'شاشة وبطارية');
check('B: no question on either side', (await openConflictCount(phone.db)) === 0 && (await openConflictCount(pc.db)) === 0);

// C/D. an ack for an older edit must not re-baseline over a newer unsent edit
await phone.db.run("UPDATE repairs SET notes = 'اول' WHERE id = 1");
await tick(phone);                                   // first edit published
await phone.db.run("UPDATE repairs SET notes = 'تاني' WHERE id = 1");   // newer, still unsent
await tick(pc);                                      // PC applies the first and acks it
// advance baselines from that ack without publishing the newer edit yet is what the next tick does
// first; the newer edit then publishes against the older agreed base.
check('D: the newer edit is still pending before the phone tick',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL AND superseded_at IS NULL')) >= 1);
await tick(phone); await tick(pc); await tick(phone);
check('D: the newer edit was not swallowed: the computer ends on it', (await field(pc, 'notes')) === 'تاني');
check('D: and the phone baseline is current again afterwards', (await baselineState(phone)) === 'current', await baselineState(phone));

await fake.close();
done();
