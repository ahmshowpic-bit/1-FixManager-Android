// Run: node --import tsx ../tests-android/owing-reconcile-proof.ts (from android/backend)
// Live: phone owing list had one extra customer (owing 50) not on PC owing list,
// while a shared customer matched exactly. Owing SQL is identical both copies,
// so the records diverged. Proof: extra-owing scenarios both directions —
// PC pays/deletes after bootstrap, phone creates owing — totals must match
// after sync/reconcile, and compare must name the differing record.
import { makeWorld, claim, count, checker, pairAndBootstrap, type Device } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { owingCustomers } from '../backend/src/core/sync/compare';
import { decideReconcile } from '../backend/src/core/sync/reconcile';
import { bootstrapStatus } from '../backend/src/core/sync/protocol';

const { check, done } = checker();
const exchange = async (pc: Device, phone: Device) => {
  await firestoreExchange(pc.db, pc.ctx);
  await firestoreExchange(phone.db, phone.ctx);
  await firestoreExchange(pc.db, pc.ctx);
  await firestoreExchange(phone.db, phone.ctx);
};
const owing = async (d: Device) => owingCustomers(d.db);
const total = (rows: Awaited<ReturnType<typeof owing>>) => rows.reduce((s, r) => s + r.owed, 0);

const { pc, phone } = await makeWorld();
await claim(pc);
// shared customer: 4 devices, billed 1280, paid 1080, owes 200 (piastres)
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('مشترك','01000000001')");
for (let i = 0; i < 4; i++) {
  await pc.db.run(
    "INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (?,?,?,?,32000,32000,'delivered')",
    i + 1, `DV-000${i + 1}`, i + 1, 1);
}
await pc.db.run("INSERT INTO repair_payments (repair_id, amount) VALUES (1,32000),(2,32000),(3,32000),(4,12000)");
// extra customer: 2 devices, billed 50, paid 0, owes 50
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('إضافي','01000000002')");
await pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (5,'DV-0005',5,2,2500,2500,'delivered')");
await pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (6,'DV-0006',6,2,2500,2500,'delivered')");
await pairAndBootstrap(pc, phone);

let pcOwing = await owing(pc); let phoneOwing = await owing(phone);
check('bootstrap owing lists match', pcOwing.length === 2 && phoneOwing.length === 2 && total(pcOwing) === 25000 && total(phoneOwing) === 25000,
  `pc=${pcOwing.length}/${total(pcOwing)} phone=${phoneOwing.length}/${total(phoneOwing)}`);
check('compare names owing records with uid', phoneOwing.every((r) => !!r.uid && r.owed > 0));

// PC collects the extra customer's 50 after bootstrap -> phone must drop him
await pc.db.run("INSERT INTO repair_payments (repair_id, amount) VALUES (5,2500),(6,2500)");
await exchange(pc, phone);
pcOwing = await owing(pc); phoneOwing = await owing(phone);
check('PC payment removes extra owing on phone', pcOwing.length === 1 && phoneOwing.length === 1 && total(phoneOwing) === 20000,
  `pc=${pcOwing.length}/${total(pcOwing)} phone=${phoneOwing.length}/${total(phoneOwing)}`);

// phone creates an owing customer -> PC must gain him exactly once
await phone.db.run("INSERT INTO customers (name, phone) VALUES ('من الهاتف','01000000003')");
const phoneCust = await count(phone.db, "SELECT id n FROM customers WHERE name='من الهاتف'");
await phone.db.run(
  "INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (900,'DV-0900',900,?,5000,5000,'in_repair')", phoneCust);
await exchange(pc, phone);
pcOwing = await owing(pc); phoneOwing = await owing(phone);
check('phone owing customer reaches PC once', pcOwing.length === 2 && phoneOwing.length === 2 && total(pcOwing) === 25000 && total(phoneOwing) === 25000,
  `pc=${pcOwing.length}/${total(pcOwing)} phone=${phoneOwing.length}/${total(phoneOwing)}`);

// PC deletes (tombstones) that repair -> owing drops on both
await pc.db.run("UPDATE repairs SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE total = 5000 AND status='in_repair'");
await exchange(pc, phone);
pcOwing = await owing(pc); phoneOwing = await owing(phone);
check('PC repair delete drops owing on phone', pcOwing.length === 1 && phoneOwing.length === 1 && total(phoneOwing) === 20000,
  `pc=${pcOwing.length}/${total(pcOwing)} phone=${phoneOwing.length}/${total(phoneOwing)}`);

// --- bootstrap-era residue: phone holds an extra owing customer PC never had ---
await phone.db.run("INSERT INTO customers (name, phone) VALUES ('بقايا','01000000009')");
const residue = await count(phone.db, "SELECT id n FROM customers WHERE name='بقايا'");
await phone.db.run(
  "INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (901,'DV-0901',901,?,5000,5000,'delivered')", residue);
// residue never journaled (it arrived with a partial snapshot, not a change)
await phone.db.run("UPDATE change_log SET superseded_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE sent_at IS NULL");
pcOwing = await owing(pc); phoneOwing = await owing(phone);
check('residue reproduces live mismatch', pcOwing.length === 1 && phoneOwing.length === 2 && total(phoneOwing) === 25000,
  `pc=${pcOwing.length}/${total(pcOwing)} phone=${phoneOwing.length}/${total(phoneOwing)}`);
check('decide: mismatch+settled reconciles', decideReconcile({ verified: true, peerOnline: true, mine: 'a', peer: 'b', ownPending: 0, peerPending: 0, lastAttemptAt: null, nowMs: Date.now() }));
check('decide: pending change defers', !decideReconcile({ verified: true, peerOnline: true, mine: 'a', peer: 'b', ownPending: 0, peerPending: 1, lastAttemptAt: null, nowMs: Date.now() }));
check('decide: cooldown defers same pair', !decideReconcile({ verified: true, peerOnline: true, mine: 'a', peer: 'b', ownPending: 0, peerPending: 0, lastAttemptAt: new Date().toISOString(), nowMs: Date.now(), lastPair: 'a|b', pair: 'a|b' }));
check('decide: new digest pair bypasses cooldown', decideReconcile({ verified: true, peerOnline: true, mine: 'a', peer: 'c', ownPending: 0, peerPending: 0, lastAttemptAt: new Date().toISOString(), nowMs: Date.now(), lastPair: 'a|b', pair: 'a|c' }));
// Live-like: no cadence stamps deleted. Phone heartbeat is 16s old (one
// presence cycle), PC peer-read stamp is fresh (would normally block the
// read), and the PC tick also sends a real edit — reconcile must still
// start on that cycle and be visible, not wait for a silent settled tick.
await phone.db.run("UPDATE settings SET value = ? WHERE key = 'sync_presence_own_at'", new Date(Date.now() - 16_000).toISOString());
await pc.db.run("INSERT INTO settings (key, value) VALUES ('sync_presence_peer_read_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", new Date().toISOString());
await pc.db.run("UPDATE customers SET name = 'مشترك محدث' WHERE id = 1");
let sawReconciling = false;
let cyclesToMatch = -1;
for (let i = 0; i < 8; i++) {
  await exchange(pc, phone);
  const st = await bootstrapStatus(pc.db, 'pc');
  if (st.reconciling || st.detail === 'owing-reconcile' || st.state === 'bootstrapping') sawReconciling = true;
  const rows = await owing(phone);
  if (rows.length === 1 && total(rows) === 20000) { cyclesToMatch = i + 1; break; }
}
check('reconcile visible while running (no silent wait)', sawReconciling);
check('reconcile completes within two presence cycles', cyclesToMatch > 0 && cyclesToMatch <= 2, `cycles=${cyclesToMatch}`);
pcOwing = await owing(pc); phoneOwing = await owing(phone);
check('automatic reconcile: totals match, residue gone', pcOwing.length === 1 && phoneOwing.length === 1 && total(pcOwing) === 20000 && total(phoneOwing) === 20000,
  `pc=${pcOwing.length}/${total(pcOwing)} phone=${phoneOwing.length}/${total(phoneOwing)}`);
done();
