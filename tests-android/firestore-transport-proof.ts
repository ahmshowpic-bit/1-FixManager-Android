// Run: npx tsx tests-android/firestore-transport-proof.ts (from the repo root; also works from backend/)
//
// The queue end to end without a project, protocol 2: bootstrap first, then both directions,
// delivery + money exactly once, different-field edits both applying, same-field first-accepted
// with the loser review-logged (no question), offline ticks keeping work pending, and a rewound
// cursor re-delivering without duplicating (applied markers).
import { makeWorld, claim, pairAndBootstrap, count, checker, SHOP, type Device } from './protocol-harness';
import { applyRemote, firestoreExchange, readCursor } from '../backend/src/core/sync/firestore';
import { createFirestoreClient } from '../backend/src/core/sync/firestoreClient';
import { openReview } from '../backend/src/core/sync/merge';
import { openConflictCount } from '../backend/src/core/sync/conflicts';
import { ensureInstance } from '../backend/src/core/sync/instance';
import { localBootstrap } from '../backend/src/core/sync/protocol';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('محمد','0100')");
await pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (1,'DV-0001',1,1,50000,50000,'in_repair')");
await pairAndBootstrap(pc, phone);
const tick = async (d: Device) => firestoreExchange(d.db, d.ctx);
const both = async () => { await tick(phone); await tick(pc); await tick(phone); await tick(pc); };

check('the shop id and the device identities are distinct',
  SHOP !== pc.uid && SHOP !== phone.uid && pc.uid !== phone.uid);

// both directions
await phone.db.run("INSERT INTO categories (name) VALUES ('جرابات')");
await pc.db.run("INSERT INTO categories (name) VALUES ('اسكرينات')");
await both();
check('changes travel both directions',
  (await count(pc.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'جرابات'")) === 1
  && (await count(phone.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'اسكرينات'")) === 1);

// delivery + money exactly once, different-field note surviving
await pc.db.run("UPDATE repairs SET status = 'delivered', delivered_at = '2026-12-17T12:00:00.000Z' WHERE device_code = 'DV-0001'");
await pc.db.run("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1,50000,'2026-12-17T12:00:00.000Z')");
await phone.db.run("UPDATE repairs SET notes = 'ملاحظة الموبايل' WHERE device_code = 'DV-0001'");
await both();
const phoneRepair = await phone.db.get<{ status: string; notes: string }>(
  "SELECT status, notes FROM repairs WHERE device_code = 'DV-0001'");
check('delivery and money land once, the different-field note survives',
  phoneRepair?.status === 'delivered' && phoneRepair?.notes === 'ملاحظة الموبايل'
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM repair_payments')) === 1
  && (await pc.db.get<{ notes: string }>("SELECT notes FROM repairs WHERE device_code = 'DV-0001'"))?.notes === 'ملاحظة الموبايل');

// same field: computer accepted first, wins on both, loser review-logged, no question
await phone.db.run("UPDATE repairs SET notes = 'من الموبايل' WHERE device_code = 'DV-0001'");
await pc.db.run("UPDATE repairs SET notes = 'من الكومبيوتر' WHERE device_code = 'DV-0001'");
await tick(pc); await tick(phone); await tick(pc); await tick(phone);
check('same-field first-accepted wins on both, loser in the review log, no question',
  (await phone.db.get<{ notes: string }>("SELECT notes FROM repairs WHERE device_code = 'DV-0001'"))?.notes === 'من الكومبيوتر'
  && (await pc.db.get<{ notes: string }>("SELECT notes FROM repairs WHERE device_code = 'DV-0001'"))?.notes === 'من الكومبيوتر'
  && (await openReview(phone.db)).some((e) => e.column === 'notes' && e.lost === 'من الموبايل')
  && (await openConflictCount(phone.db)) + (await openConflictCount(pc.db)) === 0);

// offline: ticks fail cleanly, work stays pending; online again it all arrives in order
let offline = true;
const flakyClient = createFirestoreClient(
  { projectId: 'demo-shop', apiKey: 'test-key', baseUrl: fake.url },
  { fetchImpl: (async (url: string, init?: RequestInit) => {
      if (offline) throw new Error('network down');
      return fetch(url, init);
    }) as never });
flakyClient.setShopId(SHOP);
flakyClient.useToken(phone.uid, phone.uid);
await phone.db.run("INSERT INTO categories (name) VALUES ('سماعات')");
await phone.db.run("INSERT INTO categories (name) VALUES ('شواحن')");
let threw = false;
try { await firestoreExchange(phone.db, { ...phone.ctx, client: flakyClient }); } catch { threw = true; }
check('offline ticks fail cleanly and the work stays pending',
  threw && (await count(phone.db, 'SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL')) >= 2);
offline = false;
await firestoreExchange(phone.db, { ...phone.ctx, client: flakyClient });
await tick(pc);
check('back online, everything arrives exactly once',
  (await count(pc.db, "SELECT COUNT(*) AS n FROM categories WHERE name IN ('سماعات','شواحن')")) === 2);

// rewound cursor: re-delivery inserts nothing twice, cursor restored
const pcInstance = await ensureInstance(pc.db);
const generation = (await localBootstrap(phone.db)).generation;
const cursorBefore = await readCursor(phone.db, 'pc', pcInstance);
await phone.db.run("UPDATE sync_cursor SET seq = 0 WHERE peer = 'pc' AND instance = ?", pcInstance);
const replay = await applyRemote(phone.db, phone.ctx, 'pc', pcInstance, generation, pc.uid);
check('a rewound cursor re-delivers without duplicating, and the cursor is restored',
  replay.read >= 1
  && Object.values(replay.applied?.inserted ?? {}).reduce((s, n) => s + n, 0) === 0
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM repair_payments')) === 1
  && (await readCursor(phone.db, 'pc', pcInstance)) === cursorBefore,
  `read=${replay.read} cursor=${cursorBefore}->${await readCursor(phone.db, 'pc', pcInstance)}`);

await fake.close();
done();
