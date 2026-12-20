// Run: node --import tsx ../tests-android/replace-phone-proof.ts (from android/backend)
//
// «استبدال بيانات الموبايل ببيانات الكومبيوتر»: a phone holding its own shop data is refused at
// bootstrap (phone-has-data); after the owner's confirmed replace it is seed-only with licence, PIN
// and Drive settings preserved, pairs as an empty phone, verifies against the PC snapshot, and no old
// phone row resurrects. Replace is refused while verified (active sync).
import { makeWorld, claim, count, checker, SHOP } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import {
  bootstrapStatus, isSeedOnly, localBootstrap, replacePhoneDataWithPcSnapshot,
  linkShop, startPairing, submitPairingRequest,
} from '../backend/src/core/sync/protocol';
import { shopDigest } from '../backend/src/core/sync/canonical';
import { ensureInstance } from '../backend/src/core/sync/instance';
import { bootstrapAllows } from '../backend/src/bridge/bootstrapGuardAsync';

const { check, done } = checker();
const { pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('عميل الكومبيوتر','01000000010')");
await pc.db.run(`INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at)
                 VALUES (201,'DV-0201',201,1,'X626B','بطارية',75000,75000,'in_repair','2026-12-14T09:00:00.000Z')`);
await pc.db.run("UPDATE shop_profile SET name = 'المتخصص', phone = '01000000013' WHERE id = 1");

// the phone holds real divergent data, plus device-bound settings that must survive a replace
await phone.db.run("INSERT INTO customers (name, phone) VALUES ('عميل الموبايل القديم','01000000099')");
await phone.db.run("INSERT INTO categories (name, is_screen, sort_order, is_system) VALUES ('قسم خاص',0,500,0)");
// real ledger rows: append-only triggers (LEDGER_IMMUTABLE) guard every one of these tables, and a
// phone that has actually traded always holds them — the wipe must still succeed on owner confirm
await phone.db.run("INSERT INTO items (name, name_norm, category_id) VALUES ('شاشة قديمة','شاشة قديمة',1)");
await phone.db.run("INSERT INTO stock_movements (item_id, change_qty, reason) VALUES (1, 5, 'opening_balance')");
await phone.db.run("INSERT INTO capital_transactions (amount, kind) VALUES (100000, 'deposit')");
await phone.db.run("INSERT INTO profit_transactions (amount, kind) VALUES (5000, 'adjustment')");
await phone.db.run("INSERT INTO suppliers (name) VALUES ('مورد قديم')");
await phone.db.run(`INSERT INTO supplier_purchases (supplier_id, item_id, item_name, quantity, unit_cost, total_cost)
                    VALUES (1, 1, 'شاشة قديمة', 5, 20000, 100000)`);
await phone.db.run("INSERT INTO supplier_payments (supplier_id, amount) VALUES (1, 40000)");
await phone.db.run("INSERT INTO supplier_payment_allocations (payment_id, purchase_id, amount) VALUES (1, 1, 40000)");
await phone.db.run(`INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at)
                 VALUES (99,'DV-0099',99,1,'X626B','شاشة',50000,50000,'in_repair','2026-12-10T09:00:00.000Z')`);
await phone.db.run("INSERT INTO repair_status_history (repair_id, from_status, to_status) VALUES (1, NULL, 'in_repair')");
await phone.db.run("UPDATE shop_profile SET name = 'اسم قديم', phone = '01000000000' WHERE id = 1");
for (const [k, v] of [
  ['license_text', 'LIC-KEEP'], ['pin_hash', 'PIN-KEEP'], ['pin_recovery_hash', 'REC-KEEP'],
  ['theme', 'dark'], ['drive_linked_email', 'owner@example.com'], ['backup_password_hash', 'BKP-KEEP'],
] as const) {
  await phone.db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', k, v);
}
const instanceBefore = await ensureInstance(phone.db);

const preStatus = await bootstrapStatus(phone.db, 'android');
check('pre-pairing: phone-has-data is visible and replace is offered',
  preStatus.phoneHasData === true && preStatus.canReplace === true, JSON.stringify(preStatus));
check('guard allows the confirmed replace while bootstrap is pending',
  bootstrapAllows('POST', '/sync/replace-data'));

// pairing attempt: PC approves and publishes, phone refuses instead of being silently wiped
await linkShop(phone.db, SHOP);
const first = await startPairing(pc.db, pc.client);
await submitPairingRequest(phone.db, phone.client, phone.uid, first.code);
await firestoreExchange(pc.db, pc.ctx);
const refused = await firestoreExchange(phone.db, phone.ctx);
check('phone with its own data refuses pairing (phone-has-data)',
  refused.state === 'verify-failed' && refused.detail === 'phone-has-data', JSON.stringify(refused));
check('refusal kept the phone data intact',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM customers WHERE phone = '01000000099'")) === 1);

// owner confirms replace: seed-only, preserved device settings, unpaired, journal gone, instance rotated
await replacePhoneDataWithPcSnapshot(phone.db);
check('after replace the phone is seed-only', await isSeedOnly(phone.db));
check('seed categories restored, custom category gone',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM categories WHERE is_system = 1')) === 9
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM categories WHERE is_system = 0')) === 0);
check('shop profile empty again',
  (await phone.db.get<{ name: string }>('SELECT name FROM shop_profile WHERE id = 1'))?.name === '');
check('licence, PIN, theme and Drive settings preserved', await (async () => {
  const rows = await phone.db.all<{ key: string; value: string }>(
    "SELECT key, value FROM settings WHERE key IN ('license_text','pin_hash','pin_recovery_hash','theme','drive_linked_email','backup_password_hash')");
  const m = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return m.license_text === 'LIC-KEEP' && m.pin_hash === 'PIN-KEEP' && m.pin_recovery_hash === 'REC-KEEP'
    && m.theme === 'dark' && m.drive_linked_email === 'owner@example.com' && m.backup_password_hash === 'BKP-KEEP';
})());
check('pairing state cleared to unpaired', (await localBootstrap(phone.db)).state === 'unpaired');
check('old journal dropped and instance rotated',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM change_log')) === 0
  && (await ensureInstance(phone.db)) !== instanceBefore);
check('sync bookkeeping cleared',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM sync_applied_change')) === 0
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM sync_cursor')) === 0
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM sync_review')) === 0);
check('ledger rows wiped despite append-only triggers',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM stock_movements')) === 0
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM capital_transactions')) === 0
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM profit_transactions')) === 0
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM supplier_payments')) === 0
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM supplier_payment_allocations')) === 0
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM repair_status_history')) === 0);
check('ledger delete triggers restored after replace',
  (await count(phone.db, `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name IN
    ('trg_sm_no_delete','trg_spay_no_delete','trg_spa_no_delete','trg_rsh_no_delete','trg_ct_no_delete','trg_pt_no_delete')`)) === 6);

// pair again as an empty phone: snapshot completes and verifies, old rows never resurrect
const second = await startPairing(pc.db, pc.client);
await submitPairingRequest(phone.db, phone.client, phone.uid, second.code);
await firestoreExchange(pc.db, pc.ctx);
const boot = await firestoreExchange(phone.db, phone.ctx);
check('bootstrap from PC snapshot completes and verifies after replace',
  boot.state === 'verified' || (await localBootstrap(phone.db)).state === 'verified', JSON.stringify(boot));
check('PC customer and repair arrived',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM customers WHERE phone = '01000000010'")) === 1
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM repairs')) === 1);
check('old phone customer did not resurrect',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM customers WHERE phone = '01000000099'")) === 0);
check('record-by-record digests match the PC', (await shopDigest(phone.db)) === (await shopDigest(pc.db)));
await firestoreExchange(pc.db, pc.ctx);
await firestoreExchange(phone.db, phone.ctx);
check('further exchanges resurrect nothing',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM customers')) === 1
  && (await count(pc.db, "SELECT COUNT(*) AS n FROM customers WHERE phone = '01000000099'")) === 0);

// replace is refused while verified: no wipe under a live sync
const refusedReplace = await replacePhoneDataWithPcSnapshot(phone.db).then(() => 'allowed', (e: Error) => e.message);
check('replace refused while verified', refusedReplace === 'REPLACE_VERIFIED', refusedReplace);
check('verified phone data untouched by refused replace',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM customers')) === 1);

// ordinary ledger protection is fully back: new ledger rows cannot be edited or deleted
await phone.db.run("INSERT INTO capital_transactions (amount, kind) VALUES (7000, 'deposit')");
await phone.db.run("INSERT INTO profit_transactions (amount, kind) VALUES (3000, 'adjustment')");
const seedCategory = (await phone.db.get<{ id: number }>('SELECT id FROM categories ORDER BY id LIMIT 1'))!.id;
await phone.db.run("INSERT INTO items (name, name_norm, category_id) VALUES ('قطعة','قطعة',?)", seedCategory);
const newItem = (await phone.db.get<{ id: number }>("SELECT id FROM items WHERE name = 'قطعة'"))!.id;
await phone.db.run('INSERT INTO stock_movements (item_id, change_qty, reason) VALUES (?, 2, ?)', newItem, 'opening_balance');
const blocked = async (sql: string): Promise<boolean> =>
  phone.db.run(sql).then(() => false, (e: Error) => e.message.includes('LEDGER_IMMUTABLE'));
check('ordinary ledger delete still blocked after replace',
  await blocked('DELETE FROM capital_transactions')
  && await blocked('DELETE FROM profit_transactions')
  && await blocked('DELETE FROM stock_movements'));
check('ordinary ledger update still blocked after replace',
  await blocked('UPDATE capital_transactions SET amount = 1')
  && await blocked('UPDATE profit_transactions SET amount = 1')
  && await blocked('UPDATE stock_movements SET change_qty = 1'));

done();
