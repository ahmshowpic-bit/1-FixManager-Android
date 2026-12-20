// Run: npx tsx tests-android/sync-rejected-proof.ts (from the repo root; also works from backend/)
//
// A row the database refuses is a named problem, not a stuck queue. Under protocol 2 the two
// devices share one shop first (bootstrap), and the refusals are created afterwards, the way
// they happen in life: both devices enter a duplicate internal_code / a model that normalises
// onto another («A12» / «A 12») / sell the same stock before either sale travels. The refused
// row is filed with the reason in his words, the queue moves past it, and answering it applies
// it. A stock movement that would drive the balance negative is RETURNED as a report (first
// applied wins), a count against a moved book is reported with its numbers, and an item that
// arrives carrying a movement is forced on without its code.
import { makeWorld, claim, pairAndBootstrap, count, checker, type Device } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { applyMergeBundle, type MergeBundle } from '../backend/src/core/sync/merge';
import { openConflicts, openReports, resolveConflict } from '../backend/src/core/sync/conflicts';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
const tick = async (d: Device) => firestoreExchange(d.db, d.ctx);
const both = async () => { await tick(phone); await tick(pc); await tick(phone); await tick(pc); };
const qty = async (d: Device, name: string) =>
  (await d.db.get<{ quantity: number }>('SELECT quantity FROM items WHERE name = ?', name))?.quantity ?? -1;
const has = async (d: Device, sql: string) => (await count(d.db, sql)) > 0;
const itemId = async (d: Device, name: string) =>
  (await d.db.get<{ id: number }>('SELECT id FROM items WHERE name = ?', name))!.id;

// the shared shop: a screen with 5, a battery with 10, a supplier with one allocation
await pc.db.run("INSERT INTO categories (name) VALUES ('قطع غيار')");
await pc.db.run("INSERT INTO items (name, name_norm, category_id, sell_price) VALUES ('شاشة','شاشة',(SELECT id FROM categories WHERE name = 'قطع غيار'),30000)");
await pc.db.run("INSERT INTO stock_movements (item_id, change_qty, reason) VALUES ((SELECT id FROM items WHERE name = 'شاشة'),5,'opening_balance')");
await pc.db.run("INSERT INTO items (name, name_norm, category_id, sell_price) VALUES ('بطارية','بطارية',(SELECT id FROM categories WHERE name = 'قطع غيار'),15000)");
await pc.db.run("INSERT INTO stock_movements (item_id, change_qty, reason) VALUES ((SELECT id FROM items WHERE name = 'بطارية'),10,'opening_balance')");
await pc.db.run("INSERT INTO suppliers (name, phone) VALUES ('مورد الشاشات','01000000000')");
await pc.db.run("INSERT INTO supplier_purchases (supplier_id, item_name, quantity, unit_cost, total_cost) VALUES (1,'شاشات',2,5000,10000)");
await pc.db.run("INSERT INTO supplier_payments (supplier_id, amount, paid_at) VALUES (1,10000,'2026-12-02T10:00:00.000Z')");
await pc.db.run('INSERT INTO supplier_payment_allocations (payment_id, purchase_id, amount) VALUES (1,1,3000)');
await pairAndBootstrap(pc, phone);

// both devices now enter conflicting rows before either travels
await pc.db.run("INSERT INTO items (name, name_norm, category_id, internal_code, sell_price) VALUES ('صنف الكومبيوتر','صنف الكومبيوتر',(SELECT id FROM categories WHERE name = 'قطع غيار'),'IC-1',10000)");
await phone.db.run("INSERT INTO items (name, name_norm, category_id, internal_code, sell_price) VALUES ('صنف الموبايل','صنف الموبايل',(SELECT id FROM categories WHERE name = 'قطع غيار'),'IC-1',20000)");
await pc.db.run("INSERT INTO device_models (name, name_norm) VALUES ('A12','a12')");
await phone.db.run("INSERT INTO device_models (name, name_norm) VALUES ('A 12','a12')");
await pc.db.run("INSERT INTO items (name, name_norm, category_id, internal_code, sell_price) VALUES ('صنف بكود','صنف بكود',(SELECT id FROM categories WHERE name = 'قطع غيار'),'IC-2',5000)");
await phone.db.run("INSERT INTO items (name, name_norm, category_id, internal_code, sell_price) VALUES ('صنف مع حركة','صنف مع حركة',(SELECT id FROM categories WHERE name = 'قطع غيار'),'IC-2',7000)");
await phone.db.run("INSERT INTO stock_movements (item_id, change_qty, reason) VALUES ((SELECT id FROM items WHERE name = 'صنف مع حركة'),7,'opening_balance')");
// the same stock sold on both devices
await phone.db.run("INSERT INTO stock_movements (item_id, change_qty, reason) VALUES (?,-4,'adjustment')", await itemId(phone, 'شاشة'));
await pc.db.run("INSERT INTO stock_movements (item_id, change_qty, reason) VALUES (?,-2,'adjustment')", await itemId(pc, 'شاشة'));
// a count on the phone against a book the computer then moves
await phone.db.run("INSERT INTO stock_movements (item_id, change_qty, reason, counted_qty, book_qty) VALUES (?,2,'adjustment',12,10)", await itemId(phone, 'بطارية'));
await pc.db.run("INSERT INTO stock_movements (item_id, change_qty, reason) VALUES (? ,5,'purchase_receipt')", await itemId(pc, 'بطارية'));
// one ordinary row after all of them
await phone.db.run("INSERT INTO categories (name) VALUES ('قسم بعد المشاكل')");
await tick(phone);
await tick(pc);

check('the row after the refused ones still arrives: the queue moved past them',
  await has(pc, "SELECT COUNT(*) AS n FROM categories WHERE name = 'قسم بعد المشاكل'"));
check('and none of the refused rows landed behind his back',
  !(await has(pc, "SELECT COUNT(*) AS n FROM items WHERE name = 'صنف الموبايل'"))
  && !(await has(pc, "SELECT COUNT(*) AS n FROM device_models WHERE name = 'A 12'"))
  && (await qty(pc, 'شاشة')) === 3, `quantity=${await qty(pc, 'شاشة')}`);

// an allocation for a payment+purchase pair already allocated: refused inside a bundle, good row after it applies
await pc.db.run("INSERT INTO id_map (tbl, remote_id, local_id) VALUES ('supplier_payments', 550, 1)");
await pc.db.run("INSERT INTO id_map (tbl, remote_id, local_id) VALUES ('supplier_purchases', 551, 1)");
const mixed = await applyMergeBundle(pc.db, {
  from: 'android',
  rows: {
    supplier_payment_allocations: [{ id: 552, payment_id: 550, purchase_id: 551, amount: 5000, __uid: 'uid-alloc-552' }],
    categories: [{ id: 553, name: 'قسم مع التوزيع', __uid: 'uid-cat-553' }],
  },
} as MergeBundle);
check('a refused row inside a bundle does not stop the row after it',
  await has(pc, "SELECT COUNT(*) AS n FROM categories WHERE name = 'قسم مع التوزيع'"));
check('and the refused row is counted as refused, not as applied',
  (mixed.rejected?.length ?? 0) === 1 && !(await has(pc, 'SELECT COUNT(*) AS n FROM supplier_payment_allocations WHERE amount = 5000')));

const open_ = await openConflicts(pc.db);
const rejected = open_.filter((c) => c.reason === 'rejected');
const detailOf = (tbl: string): string => rejected.find((c) => c.tbl === tbl)?.detail ?? '';
check('three are filed as named problems he can answer, none silent',
  rejected.length === 3, JSON.stringify(open_.map((c) => [c.tbl, c.reason])));
check('the duplicate code is said in his words',
  /صنف/.test(detailOf('items')) && /صنف الموبايل/.test(detailOf('items')) && /نفس الكود/.test(detailOf('items')) && /الموبايل/.test(detailOf('items')),
  detailOf('items'));
check('the model that normalises onto another is said in his words',
  /موديل/.test(detailOf('device_models')) && /نفس الاسم/.test(detailOf('device_models')), detailOf('device_models'));
check('the allocation for a pair he already has is said in his words',
  /توزيع دفعة/.test(detailOf('supplier_payment_allocations')) && /متوزعة/.test(detailOf('supplier_payment_allocations')),
  detailOf('supplier_payment_allocations'));
check('a count that arrived after the book moved did not overwrite it',
  (await qty(pc, 'بطارية')) === 15, `computer=${await qty(pc, 'بطارية')}`);
const reports = await openReports(pc.db);
const countReport = reports.find((r) => /جرد/.test(r.detail))?.detail ?? '';
check('and it is reported with the numbers: counted, the book when he counted, the book now',
  /جرد/.test(countReport) && /بطارية/.test(countReport) && /عدّيت 12/.test(countReport) && /كان 10/.test(countReport) && /دلوقتي 15/.test(countReport),
  countReport);
const movementReport = reports.find((r) => /حركة مخزون/.test(r.detail))?.detail ?? '';
check('the movement that lost is a report, not a question',
  rejected.every((c) => c.tbl !== 'stock_movements') && !!movementReport, movementReport);
check('the report names the movement, the quantity, the device and the balance',
  /حركة مخزون -4/.test(movementReport) && /شاشة/.test(movementReport) && /الموبايل/.test(movementReport) && /الرصيد عندك 3/.test(movementReport),
  movementReport);
check('the item that came with a movement was forced onto this device, without its code',
  (await has(pc, "SELECT COUNT(*) AS n FROM items WHERE name = 'صنف مع حركة' AND internal_code IS NULL"))
  && (await qty(pc, 'صنف مع حركة')) === 7, `quantity=${await qty(pc, 'صنف مع حركة')}`);

// answering one applies it: free the code, then take the phone's row
await pc.db.run("UPDATE items SET internal_code = NULL WHERE name = 'صنف الكومبيوتر'");
const itemConflict = rejected.find((c) => c.tbl === 'items')!;
await resolveConflict(pc.db, itemConflict.id, 'remote');
check('answering the problem applies the row that was refused',
  await has(pc, "SELECT COUNT(*) AS n FROM items WHERE name = 'صنف الموبايل'"));
check('and the problem is closed, not left open',
  (await openConflicts(pc.db)).every((c) => c.id !== itemConflict.id));

await both(); await both();
check('a returned movement stays returned', (await qty(pc, 'شاشة')) === 3, `computer=${await qty(pc, 'شاشة')}`);
const left = await openConflicts(pc.db);
check('and no question is left about the movement or the forced item',
  left.every((c) => c.tbl !== 'stock_movements' && !(c.tbl === 'items' && c.reason === 'changed-here')),
  JSON.stringify(left.map((c) => [c.tbl, c.reason])));

await fake.close();
done();
