// Run: node --import tsx ../tests-android/reconcile-phone-origin-proof.ts (from android/backend)
// Live MB-0182: phone quick repair was published but not yet applied/acked on
// PC while owing reconcile ran; snapshot must not erase/block it.
import { makeWorld, claim, count, checker, pairAndBootstrap, type Device } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { owingCustomers } from '../backend/src/core/sync/compare';
import { pendingCount } from '../backend/src/core/database/changeLog';
import { supervise } from '../backend/src/core/sync/supervisor';
import { bootstrapStatus } from '../backend/src/core/sync/protocol';

const { check, done } = checker();
const total = async (d: Device) => (await owingCustomers(d.db)).reduce((s, r) => s + r.owed, 0);
const repairs = async (d: Device, code: string) =>
  count(d.db, 'SELECT COUNT(*) n FROM repairs WHERE code_number = ? AND deleted_at IS NULL', Number(code.slice(3)));
async function quick(phone: Device, code: string, num: number) {
  await phone.db.run("INSERT INTO customers (name, phone) VALUES ('عميل طياري','')");
  const cust = await count(phone.db, 'SELECT MAX(id) n FROM customers');
  await phone.db.run(
    "INSERT INTO repairs (repair_number, device_code, code_prefix, code_number, customer_id, labor_cost, total, status, is_quick) VALUES (?,?, 'MB', ?,?,5000,5000,'delivered',1)",
    num, `DV-${String(num).padStart(4,'0')}`, num, cust);
  const repair = await count(phone.db, 'SELECT MAX(id) n FROM repairs');
  await phone.db.run('INSERT INTO repair_payments (repair_id, amount) VALUES (?,5000)', repair);
}
async function residue(phone: Device, code: string, num: number) {
  await phone.db.run("INSERT INTO customers (name, phone) VALUES ('بقايا','01000000009')");
  const cust = await count(phone.db, 'SELECT MAX(id) n FROM customers');
  await phone.db.run(
    "INSERT INTO repairs (repair_number, device_code, code_prefix, code_number, customer_id, labor_cost, total, status, is_quick) VALUES (?,?, 'MB', ?,?,5000,5000,'delivered',1)",
    num, `DV-${String(num).padStart(4,'0')}`, num, cust);
  await phone.db.run("UPDATE change_log SET superseded_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE sent_at IS NULL AND acked_at IS NULL");
}
async function settle(pc: Device, phone: Device, rounds = 10) {
  for (let i = 0; i < rounds; i++) {
    await firestoreExchange(pc.db, pc.ctx);
    await firestoreExchange(phone.db, phone.ctx);
  }
  await firestoreExchange(pc.db, pc.ctx);
}

const { pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('مشترك','01000000001')");
await pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (1,'DV-0001',1,1,20000,20000,'delivered')");
await pairAndBootstrap(pc, phone);
await settle(pc, phone, 2);

// Residue owing mismatch + phone-origin quick repair published, not acked.
await residue(phone, 'DV-0901', 901);
await quick(phone, 'MB-0182', 182);
await firestoreExchange(phone.db, phone.ctx); // publish only; PC has not applied/acked
check('published-but-unacked is pending', (await pendingCount(phone.db)) > 0, `pending=${await pendingCount(phone.db)}`);
check('supervisor drains before reconcile', supervise({
  watchRunning: true, sessionAlive: true, explicitlyDisconnected: false, pending: 0,
  peerPending: 3, pendingStuckMs: 0, peerOnline: true, conflicts: 0, duplicates: 0, reconcileNeeded: true,
}).actions.includes('run-exchange'));
await settle(pc, phone);
check('quick repair on PC exactly once', (await repairs(pc, 'MB-0182')) === 1, `pc=${await repairs(pc, 'MB-0182')}`);
check('quick repair still on phone exactly once', (await repairs(phone, 'MB-0182')) === 1);
check('owing totals match after reconcile', (await total(pc)) === 20000 && (await total(phone)) === 20000,
  `pc=${await total(pc)} phone=${await total(phone)}`);
check('phone queue acknowledged empty', (await pendingCount(phone.db)) === 0);
check('reconcile cleared', !(await bootstrapStatus(pc.db, 'pc')).reconciling && !(await bootstrapStatus(phone.db, 'android')).reconciling);

// Unsent phone work created after reconcile snapshot is published.
await residue(phone, 'DV-0902', 902);
await firestoreExchange(phone.db, phone.ctx); // heartbeat digest mismatch
await pc.db.run("UPDATE settings SET value = '' WHERE key = 'sync_presence_peer_read_at'"); // listener/presence cycle
await firestoreExchange(pc.db, pc.ctx);       // reconcile snapshot published
await quick(phone, 'MB-0183', 183);           // unsent: rules block publish while bootstrapping
await firestoreExchange(phone.db, phone.ctx); // must defer snapshot, visible waiting
const waiting = await bootstrapStatus(phone.db, 'android');
check('snapshot deferred for unsent phone work', waiting.detail === 'waiting-phone-changes', `detail=${waiting.detail}`);
check('unsent quick repair not erased', (await repairs(phone, 'MB-0183')) === 1);
await settle(pc, phone, 12);
check('second quick repair on PC exactly once', (await repairs(pc, 'MB-0183')) === 1, `pc=${await repairs(pc, 'MB-0183')}`);
check('second quick repair still on phone once', (await repairs(phone, 'MB-0183')) === 1);
check('owing totals match again', (await total(pc)) === 20000 && (await total(phone)) === 20000,
  `pc=${await total(pc)} phone=${await total(phone)}`);
check('reconcile cleared again', !(await bootstrapStatus(pc.db, 'pc')).reconciling);
done();
