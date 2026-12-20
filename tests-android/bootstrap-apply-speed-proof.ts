// Run: node --import tsx ../tests-android/bootstrap-apply-speed-proof.ts (from android/backend)
// Live v85/0.5.186: chunks complete (100%) then apply+verify sat silent for minutes.
// Realistic shop (~11k rows incl. ledger movements). On device every ADb statement is
// a Capacitor bridge call, so the proof counts phone statements during the whole
// download+apply+verify and bounds them: bulk batches, not per-row query storms.
import { makeWorld, claim, count, checker, SHOP } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { bootstrapStatus, linkShop, localBootstrap, startPairing, submitPairingRequest } from '../backend/src/core/sync/protocol';
import { shopDigest } from '../backend/src/core/sync/canonical';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);

// Seed a realistic shop directly (bulk SQL, trial data only).
const bulk = async (sql: string, rows: string[]) => {
  for (let i = 0; i < rows.length; i += 200) await pc.db.exec(`${sql} VALUES ${rows.slice(i, i + 200).join(',')}`);
};
await pc.db.run("UPDATE shop_profile SET name='المتخصص', phone='01000000013' WHERE id=1");
await bulk('INSERT INTO device_models (name, name_norm)', Array.from({ length: 120 }, (_, i) => `('Model ${i}','model${i}')`));
await bulk('INSERT INTO items (name, name_norm, category_id, quantity, purchase_price, sell_price)',
  Array.from({ length: 800 }, (_, i) => `('صنف ${i}','صنف ${i}',1,0,${1000 + i},${2000 + i})`));
await bulk('INSERT INTO item_compatible_models (item_id, device_model_id)',
  Array.from({ length: 800 }, (_, i) => `(${i + 1},${(i % 120) + 1})`));
await bulk('INSERT INTO customers (name, phone)',
  Array.from({ length: 600 }, (_, i) => `('عميل ${i}','0100${String(i).padStart(7, '0')}')`));
await bulk('INSERT INTO suppliers (name, phone)',
  Array.from({ length: 60 }, (_, i) => `('مورد ${i}','0111${String(i).padStart(7, '0')}')`));
await bulk('INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status)',
  Array.from({ length: 700 }, (_, i) => `(${i + 1},'DV-${String(i + 1).padStart(4, '0')}',${i + 1},${(i % 600) + 1},20000,20000,'delivered')`));
await bulk('INSERT INTO repair_items (repair_id, item_id, item_name, quantity, price_at_time, cost_at_time)',
  Array.from({ length: 700 }, (_, i) => `(${i + 1},${(i % 800) + 1},'صنف ${i % 800}',1,15000,10000)`));
await bulk('INSERT INTO repair_payments (repair_id, amount, paid_at)',
  Array.from({ length: 700 }, (_, i) => `(${i + 1},20000,'2026-12-01T10:00:00.000Z')`));
await bulk('INSERT INTO repair_status_history (repair_id, from_status, to_status)',
  Array.from({ length: 1400 }, (_, i) => `(${(i % 700) + 1},'in_repair','delivered')`));
await bulk('INSERT INTO supplier_purchases (supplier_id, item_name, quantity, unit_cost, total_cost, paid_amount)',
  Array.from({ length: 300 }, (_, i) => `(${(i % 60) + 1},'صنف ${i % 800}',10,10000,100000,0)`));
await bulk('INSERT INTO supplier_payments (supplier_id, amount, paid_at)',
  Array.from({ length: 300 }, (_, i) => `(${(i % 60) + 1},40000,'2026-12-01T11:00:00.000Z')`));
await bulk('INSERT INTO supplier_payment_allocations (payment_id, purchase_id, amount)',
  Array.from({ length: 300 }, (_, i) => `(${i + 1},${i + 1},40000)`));
// Ledger movements: inflows first so derived balances never dip negative mid-seed.
await bulk('INSERT INTO stock_movements (item_id, change_qty, reason)',
  Array.from({ length: 1600 }, (_, i) => `(${(i % 800) + 1},5,'purchase_receipt')`));
await bulk('INSERT INTO stock_movements (item_id, change_qty, reason)',
  Array.from({ length: 700 }, (_, i) => `(${(i % 800) + 1},-1,'repair_usage')`));
await bulk('INSERT INTO capital_transactions (amount, kind, ref_type, ref_id)',
  Array.from({ length: 1400 }, (_, i) => `(20000,'repair_collection','repair',${(i % 700) + 1})`));
await bulk('INSERT INTO profit_transactions (amount, kind, ref_type, ref_id)',
  Array.from({ length: 1400 }, (_, i) => `(5000,'repair_collection','repair',${(i % 700) + 1})`));
const totalRows = await count(pc.db, `SELECT (SELECT COUNT(*) FROM items)+(SELECT COUNT(*) FROM customers)
  +(SELECT COUNT(*) FROM repairs)+(SELECT COUNT(*) FROM stock_movements)
  +(SELECT COUNT(*) FROM capital_transactions)+(SELECT COUNT(*) FROM profit_transactions) AS n`);
console.log(`seeded core rows=${totalRows}`);

await linkShop(phone.db, SHOP);
const { code } = await startPairing(pc.db, pc.client);
await submitPairingRequest(phone.db, phone.client, phone.uid, code);
const tPublish = Date.now();
await firestoreExchange(pc.db, pc.ctx);
console.log(`pc publish ms=${Date.now() - tPublish}`);

// Count every phone statement: on device each is a native bridge round-trip.
let statements = 0;
const db = phone.db as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
for (const m of ['run', 'get', 'all', 'exec']) {
  const orig = db[m]!.bind(phone.db);
  db[m] = async (...a: unknown[]) => { statements++; return orig(...a); };
}
const t0 = Date.now();
const boot = await firestoreExchange(phone.db, phone.ctx);
const ms = Date.now() - t0;
console.log(`phone download+apply+verify ms=${ms} statements=${statements} projected@1ms/stmt=${statements}ms`);
check('verified and unlocked', boot.state === 'verified' || (await localBootstrap(phone.db)).state === 'verified', JSON.stringify(boot));
check('digests match PC record by record', (await shopDigest(phone.db)) === (await shopDigest(pc.db)));
check('all rows landed', (await count(phone.db, 'SELECT COUNT(*) AS n FROM repairs')) === 700
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM stock_movements')) === 2300);
check('bulk: phone statements bounded (not per-row storms)', statements < 2500, `statements=${statements}`);
check('apply+verify seconds, not minutes', ms < 20_000, `ms=${ms}`);
check('derived balances recomputed by triggers (stock, supplier paid)',
  (await count(phone.db, 'SELECT COALESCE(SUM(quantity),0) AS n FROM items'))
    === (await count(pc.db, 'SELECT COALESCE(SUM(quantity),0) AS n FROM items'))
  && (await count(phone.db, 'SELECT COALESCE(SUM(paid_amount),0) AS n FROM supplier_purchases'))
    === (await count(pc.db, 'SELECT COALESCE(SUM(paid_amount),0) AS n FROM supplier_purchases'))
  && (await count(phone.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions'))
    === (await count(pc.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions')));
const status = await bootstrapStatus(phone.db, 'android');
check('status verified, not stalled', status.state === 'verified' && status.stalled === false, JSON.stringify(status));
await fake.close();
done();
