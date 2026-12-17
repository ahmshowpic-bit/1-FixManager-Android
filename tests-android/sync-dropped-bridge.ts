// Run: npx tsx tests-android/sync-dropped-bridge.ts (from the repo root; also works from backend/)
//
// SUPERSEDED mechanism, same bridge: identical payments are no longer folded/dropped (distinct
// uids are distinct movements, both count), so there is no «dropped» copy to restore. What the
// screen gets instead is a SUSPECT note — including for an identical-timestamp pair — through the
// REAL bridge router, and «دي دفعتين» dismisses it changing nothing. No stub: the JSON asserted
// here is the JSON the card renders. (The old version also wrote shots/*.json fixtures; removed.)
import { makeWorld, claim, pairAndBootstrap, count, checker, type Device } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { MiniRouter, dispatch } from '../backend/src/bridge/miniexpress';
import { createSyncRouter } from '../frontend/src/bridge/syncRouter';
import { sessionTokenGuard } from '../backend/src/core/middleware/auth';
import { createErrorHandler } from '../backend/src/core/errors/errorHandler';
import type { SyncPlatform } from '../frontend/src/lib/syncExchange';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('محمد','0100')");
await pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (1,'DV-0001',1,1,50000,50000,'in_repair')");
await pairAndBootstrap(pc, phone);
const tick = async (d: Device) => firestoreExchange(d.db, d.ctx);
const both = async () => { await tick(phone); await tick(pc); await tick(phone); await tick(pc); };

// the same 200 EGP payment typed on both devices at the same moment: both land, both count
const STAMP = '2026-12-13T10:00:00.000Z';
await phone.db.run('INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1,20000,?)', STAMP);
await phone.db.run("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (20000,'repair_collection','repair',1,'2026-12-13T10:00:02.000Z')");
await pc.db.run('INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1,20000,?)', STAMP);
await pc.db.run("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (20000,'repair_collection','repair',1,'2026-12-13T10:00:44.000Z')");
await both();
check('identical payments with distinct uids both land on the phone',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM repair_payments')) === 2);
check('…and both count in the book',
  (await count(phone.db, "SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions WHERE kind='repair_collection'")) === 40000);

// the real bridge, behind the same session-token guard the app uses
const TOKEN = 'dev-session-token-0123456789';
const router = new MiniRouter();
router.use(sessionTokenGuard(TOKEN) as never);
router.use('/sync', createSyncRouter(phone.db, 'android' as unknown as SyncPlatform, {
  add: async () => { throw new Error('restore must not be reached: nothing is dropped any more'); },
}) as never);
router.use(createErrorHandler({ error: () => undefined }) as never);
const call = (method: string, p: string, body: unknown = {}, token = TOKEN) =>
  dispatch(router, method, p, body, { authorization: `Bearer ${token}` });

const unauth = await call('GET', '/sync/dropped', {}, 'wrong-token');
check('without the app’s session token the endpoint answers nothing',
  unauth.status === 401 && !(unauth.body as { data?: unknown }).data, `status=${unauth.status}`);

type Note = { id: number; kind: string; tbl: string; amount: number; label: string; aAt?: string; bAt?: string };
const listed = await call('GET', '/sync/dropped');
const notes = ((listed.body as { data?: Note[] }).data ?? []);
check('the screen gets a suspect note for the identical-timestamp pair, not a dropped copy',
  listed.status === 200 && notes.length === 1 && notes[0]!.kind === 'suspect'
  && notes[0]!.amount === 20000 && notes[0]!.tbl === 'repair_payments'
  && notes[0]!.aAt === STAMP && notes[0]!.bAt === STAMP, JSON.stringify(notes));
check('…named the way he knows the row', notes[0]?.label === 'DV-0001', notes[0]?.label);
const status = await call('GET', '/sync');
check('the status the card reads counts it too',
  (status.body as { data?: { dropped?: number } }).data?.dropped === 1,
  JSON.stringify((status.body as { data?: unknown }).data));

// «دي دفعتين»: closes the note, changes nothing; a second dismiss is refused
const dismissed = await call('POST', '/sync/dropped/dismiss', { id: notes[0]!.id });
check('«دي دفعتين» closes the note and changes nothing',
  dismissed.status === 200
  && ((await call('GET', '/sync/dropped')).body as { data?: unknown[] }).data?.length === 0
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM repair_payments')) === 2
  && (await count(phone.db, "SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions WHERE kind='repair_collection'")) === 40000);
const twice = await call('POST', '/sync/dropped/dismiss', { id: notes[0]!.id });
check('the same note cannot be dismissed twice', twice.status === 422, `status=${twice.status}`);

// and the near-duplicate: four minutes apart is also a suspect note, both counted
const at2 = '2026-12-13T10:04:00.000Z';
await pc.db.run('INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1,20000,?)', at2);
await both();
const suspects = (((await call('GET', '/sync/dropped')).body as { data?: Note[] }).data ?? [])
  .filter((d) => d.kind === 'suspect');
check('a payment four minutes from another of the same amount reaches the screen as a NOTE, both counted',
  suspects.length >= 1 && suspects.some((s) => s.bAt === at2)
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM repair_payments')) === 3,
  JSON.stringify(suspects));

await fake.close();
done();
