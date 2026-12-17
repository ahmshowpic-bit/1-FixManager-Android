// Run: npx tsx tests-android/sync-compatible-models-proof.ts (from the repo root; also works from backend/)
//
// The models an item fits, travelling between the devices — under protocol 2 the computer's links
// arrive in the bootstrap snapshot, and post-verified links travel as ordinary changes with
// their references translated. A hard-deleted link tombstones; it never stays live.
import { makeWorld, claim, pairAndBootstrap, count, checker, type Device } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { openConflictCount, openNotices } from '../backend/src/core/sync/conflicts';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO categories (name) VALUES ('شاشات')");
await pc.db.run("INSERT INTO items (name, name_norm, category_id, quantity, purchase_price, sell_price) VALUES ('شاشة X626','شاشة x626',1,0,10000,15000)");
await pc.db.run("INSERT INTO device_models (name, name_norm) VALUES ('X626','x626')");
await pc.db.run('INSERT INTO item_compatible_models (item_id, device_model_id) VALUES (1,1)');
await pairAndBootstrap(pc, phone);
const tick = async (d: Device) => firestoreExchange(d.db, d.ctx);
const both = async () => { await tick(phone); await tick(pc); await tick(phone); await tick(pc); };
const links = async (d: Device) => d.db.all<{ item: string; model: string }>(
  `SELECT i.name AS item, m.name AS model FROM item_compatible_models c
   JOIN items i ON i.id = c.item_id JOIN device_models m ON m.id = c.device_model_id
   WHERE c.deleted_at IS NULL ORDER BY m.name`);

check('the snapshot link points at the phone’s own item and model rows',
  JSON.stringify(await links(phone)) === JSON.stringify([{ item: 'شاشة X626', model: 'X626' }]),
  JSON.stringify(await links(phone)));

// the phone adds a model and a link after verification
await phone.db.run("INSERT INTO device_models (name, name_norm) VALUES ('A03','a03')");
await phone.db.run(`INSERT INTO item_compatible_models (item_id, device_model_id)
  SELECT i.id, m.id FROM items i, device_models m WHERE i.name = 'شاشة X626' AND m.name = 'A03'`);
await both();
check('a phone link reaches the computer pointing at its own rows',
  (await links(pc)).some((l) => l.model === 'A03') && (await links(pc)).length === 2,
  JSON.stringify(await links(pc)));

// the computer hard-deletes the X626 link
await pc.db.run(`DELETE FROM item_compatible_models WHERE device_model_id =
  (SELECT id FROM device_models WHERE name = 'X626')`);
await both();
check('a hard-deleted link tombstones on the phone, not live, no notice or question',
  !(await links(phone)).some((l) => l.model === 'X626')
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM item_compatible_models WHERE deleted_at IS NOT NULL')) >= 1
  && (await openNotices(phone.db)).length === 0 && (await openConflictCount(phone.db)) === 0,
  JSON.stringify(await links(phone)));
check('the surviving link is untouched on both',
  (await links(phone)).length === 1 && (await links(pc)).length === 1);

await fake.close();
done();
