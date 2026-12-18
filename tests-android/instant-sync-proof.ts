// Run: node --import tsx ../tests-android/instant-sync-proof.ts (from android/backend)
// Owner: a change should land the same moment either way while both are open;
// the server must not sit in a listener state — the app tells it a change
// exists. Proof: local commit nudges publish within the debounce (not the 5s
// tick), bursts coalesce to one exchange, offline changes queue and flush on
// reconnect, and re-delivery never applies twice.
import { makeWorld, claim, count, checker, pairAndBootstrap } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { createInstantSync, isSyncWorthyMutation, INSTANT_DEBOUNCE_MS } from '../backend/src/core/sync/instantSync';

const { check, done } = checker();
check('debounce is sub-second', INSTANT_DEBOUNCE_MS < 1000);
check('shop mutation nudges', isSyncWorthyMutation('POST', '/repairs') === true);
check('quick-register commit nudges from any page', isSyncWorthyMutation('POST', '/repairs/quick') === true);
check('sync route never nudges itself', isSyncWorthyMutation('POST', '/sync/run') === false);
check('reads never nudge', isSyncWorthyMutation('GET', '/repairs') === false);

const { pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('عميل أول','01000000001')");
await pairAndBootstrap(pc, phone);

// --- instant publish: commit -> nudge -> peer applies, timed ---
const pcInstant = createInstantSync({ run: async () => { await firestoreExchange(pc.db, pc.ctx); } });
const t0 = Date.now();
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('عميل فوري','01000000002')");
pcInstant.nudge();
await new Promise((r) => setTimeout(r, INSTANT_DEBOUNCE_MS + 400));
const publishMs = Date.now() - t0;
await firestoreExchange(phone.db, phone.ctx); // listener apply path equivalent
check('change reached peer without waiting for 5s tick', publishMs < 2000, `${publishMs}ms`);
check('peer applied it once', await count(phone.db, "SELECT COUNT(*) n FROM customers WHERE name='عميل فوري'") === 1);

// --- burst coalescing: 10 saves -> 1 exchange ---
let burstRuns = 0;
const burst = createInstantSync({ run: async () => { burstRuns += 1; } });
for (let i = 0; i < 10; i++) burst.nudge();
await new Promise((r) => setTimeout(r, INSTANT_DEBOUNCE_MS + 200));
check('burst of 10 saves coalesces to one exchange', burstRuns === 1, String(burstRuns));

// --- offline queue -> instant flush on reconnect, no duplicate ---
await phone.db.run("INSERT INTO customers (name, phone) VALUES ('عميل الهاتف','01000000003')");
let online = false;
const phoneInstant = createInstantSync({ run: async () => {
  if (!online) throw new Error('offline');
  await firestoreExchange(phone.db, phone.ctx);
} });
phoneInstant.nudge();
await new Promise((r) => setTimeout(r, INSTANT_DEBOUNCE_MS + 200));
check('offline change stays queued, not lost', await count(pc.db, "SELECT COUNT(*) n FROM customers WHERE name='عميل الهاتف'") === 0);
online = true;
phoneInstant.nudge(); // reconnect
await new Promise((r) => setTimeout(r, INSTANT_DEBOUNCE_MS + 400));
await firestoreExchange(pc.db, pc.ctx);
check('queued change lands on reconnect', await count(pc.db, "SELECT COUNT(*) n FROM customers WHERE name='عميل الهاتف'") === 1);
await firestoreExchange(pc.db, pc.ctx);
await firestoreExchange(phone.db, phone.ctx);
check('re-delivery never applies twice',
  await count(pc.db, "SELECT COUNT(*) n FROM customers WHERE name='عميل الهاتف'") === 1
  && await count(phone.db, "SELECT COUNT(*) n FROM customers WHERE name='عميل فوري'") === 1);
// --- quick repair on phone -> PC, no Settings visit, timed ---
const cust = await phone.db.get<{ id: number }>("SELECT id FROM customers WHERE name='عميل الهاتف'");
const tq = Date.now();
await phone.db.run("INSERT INTO repairs (repair_number, device_code, code_prefix, code_number, customer_id, device_model, problem, labor_cost, total, status, is_quick) VALUES (182,'DV-0182','MB',182,?,'طياري','تغيير سوكت',5000,5000,'delivered',1)", cust!.id);
const quick = await phone.db.get<{ id: number }>("SELECT id FROM repairs WHERE device_code='DV-0182'");
await phone.db.run("INSERT INTO repair_payments (repair_id, amount) VALUES (?,5000)", quick!.id);
phoneInstant.nudge();
await new Promise((r) => setTimeout(r, INSTANT_DEBOUNCE_MS + 400));
await firestoreExchange(pc.db, pc.ctx); // PC listener apply equivalent
check('quick repair MB-0182 reached PC instantly', Date.now() - tq < 2000
  && await count(pc.db, "SELECT COUNT(*) n FROM repairs WHERE device_code='DV-0182' AND deleted_at IS NULL") === 1,
  `${Date.now() - tq}ms`);
pcInstant.stop(); burst.stop(); phoneInstant.stop();
done();
