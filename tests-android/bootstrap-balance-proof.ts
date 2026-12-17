// Run: node --import tsx ../tests-android/bootstrap-balance-proof.ts (from android/backend)
//
// Live evidence v79, 17 Dec 2026 22:34 EET: bootstrap stuck at وصل 0 من 2 with
// «آخر مزامنة ما كملتش: المبلغ أكبر من رصيد الأرباح» and the listener stopped on the
// same words. Root cause: snapshot rows are staged ORDER BY uid, so a profit
// withdrawal can land before the collection that funded it, and the owner-edit
// guard trg_pt_no_overdraw aborts the apply. Snapshot/change rows are the other
// device's authoritative state: they must apply as-is, in any order, with derived
// balances recomputed after — while a local owner withdrawal above the balance
// stays refused.
import { makeWorld, claim, checker, SHOP } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { linkShop, localBootstrap, startPairing, submitPairingRequest } from '../backend/src/core/sync/protocol';
import { applyMergeBundle } from '../backend/src/core/sync/merge';

const { check, done } = checker();
const { pc, phone, freshPhone } = await makeWorld();
await claim(pc);

// PC history, valid in chronological order: collect profit, then withdraw most of it.
await pc.db.run("INSERT INTO profit_transactions (amount, kind, note) VALUES (100000, 'repair_collection', 'تحصيل')");
await pc.db.run("INSERT INTO profit_transactions (amount, kind, note) VALUES (-80000, 'withdraw', 'سحب')");
await pc.db.run("INSERT INTO capital_transactions (amount, kind, note) VALUES (50000, 'deposit', 'رأس مال')");
await pc.db.run("INSERT INTO capital_transactions (amount, kind, note) VALUES (-90000, 'withdraw', 'سحب رأس مال')");
// stock: purchase then usage; final quantity 2
await pc.db.run("INSERT INTO items (name, name_norm, search_text, category_id, quantity) VALUES ('شاشة', 'شاشة', 'شاشة', 1, 0)");
const itemId = (await pc.db.get<{ id: number }>("SELECT id FROM items WHERE name = 'شاشة'"))!.id;
await pc.db.run("INSERT INTO stock_movements (item_id, change_qty, reason) VALUES (?, 5, 'purchase_receipt')", itemId);
await pc.db.run("INSERT INTO stock_movements (item_id, change_qty, reason) VALUES (?, -3, 'repair_usage')", itemId);

// Force the hostile uid order the snapshot staging produces: outflows sort first.
const setUid = async (tbl: string, where: string, uid: string) => {
  const row = await pc.db.get<{ id: number }>(`SELECT id FROM ${tbl} WHERE ${where}`);
  await pc.db.run('INSERT INTO sync_uid (tbl, local_id, uid) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET uid = excluded.uid', tbl, row!.id, uid);
};
await setUid('profit_transactions', 'amount < 0', 'a-withdrawal');
await setUid('profit_transactions', 'amount > 0', 'z-collection');
await setUid('capital_transactions', 'amount < 0', 'a-capital-out');
await setUid('capital_transactions', 'amount > 0', 'z-capital-in');
await setUid('stock_movements', 'change_qty < 0', 'a-usage');
await setUid('stock_movements', 'change_qty > 0', 'z-purchase');
await setUid('items', "name = 'شاشة'", 'm-item');

await linkShop(phone.db, SHOP);
const { code } = await startPairing(pc.db, pc.client);
await submitPairingRequest(phone.db, phone.client, phone.uid, code);
await firestoreExchange(pc.db, pc.ctx); // approve + publish snapshot
const tick = await firestoreExchange(phone.db, phone.ctx); // download + verify
check('bootstrap verifies despite withdrawal arriving before its collection',
  tick.state === 'verified' && (await localBootstrap(phone.db)).state === 'verified', JSON.stringify(tick));

const bal = async (db: typeof pc.db, tbl: string) =>
  (await db.get<{ n: number }>(`SELECT COALESCE(SUM(amount),0) AS n FROM ${tbl}`))!.n;
check('profit balance matches PC after verify', await bal(phone.db, 'profit_transactions') === await bal(pc.db, 'profit_transactions'),
  `${await bal(phone.db, 'profit_transactions')} vs ${await bal(pc.db, 'profit_transactions')}`);
check('capital balance matches PC after verify', await bal(phone.db, 'capital_transactions') === await bal(pc.db, 'capital_transactions'));
const qty = async (db: typeof pc.db) => (await db.get<{ quantity: number }>("SELECT quantity FROM items WHERE name = 'شاشة'"))!.quantity;
check('stock quantity matches PC after verify', await qty(phone.db) === await qty(pc.db), `${await qty(phone.db)} vs ${await qty(pc.db)}`);
check('no rejected rows held from the snapshot',
  ((await phone.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM sync_conflict WHERE resolved_at IS NULL AND reason = 'rejected'"))!.n) === 0);

// Change-apply path: a withdrawal bundle landing before its collection applies as-is.
const other = freshPhone();
const applied = await applyMergeBundle(other.db, {
  from: 'pc',
  rows: {
    profit_transactions: [
      { id: 2, amount: -80000, kind: 'withdraw', note: 'سحب', ref_type: null, ref_id: null, created_at: '2026-12-17T10:00:00.000Z', __uid: 'a-withdrawal' },
      { id: 1, amount: 100000, kind: 'repair_collection', note: 'تحصيل', ref_type: null, ref_id: null, created_at: '2026-12-17T09:00:00.000Z', __uid: 'z-collection' },
    ],
  },
});
check('change bundle withdrawal-first applies with no rejection',
  !(applied.rejected?.length) && await bal(other.db, 'profit_transactions') === 20000, JSON.stringify(applied.rejected ?? []));

// Owner edits keep the guard: local withdrawal above the balance is still refused.
let refused = false;
try {
  await phone.db.run("INSERT INTO profit_transactions (amount, kind) VALUES (-999999, 'withdraw')");
} catch (e) { refused = /PROFIT_OVERDRAW|أكبر من رصيد الأرباح/.test(e instanceof Error ? e.message : String(e)); }
check('owner withdrawal above profit balance still refused', refused);
check('overdraw trigger restored after sync apply',
  !!(await phone.db.get("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_pt_no_overdraw'")));

done();
