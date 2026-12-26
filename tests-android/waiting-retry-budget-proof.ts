import assert from 'node:assert/strict';
import { makeWorld } from './protocol-harness';
import { applyMergeBundle, drainDeferred } from '../backend/src/core/sync/merge';

const { fake, phone } = await makeWorld();
try {
  for (let i = 1; i <= 30; i++) {
    const parentId = i === 1 ? 77 : 1000 + i;
    const row = {
      id: 5000 + i, repair_id: parentId, amount: 100 + i, paid_at: '2026-12-26T12:00:00.000Z',
      __tbl: 'repair_payments', __uid: `payment-${i}`, __seq: 5000 + i, __author: 'pc',
    };
    await phone.db.run('INSERT INTO sync_waiting (tbl, remote_id, column_name, peer, row) VALUES (?, ?, ?, ?, ?)',
      'repair_payments', row.id, 'repair_id', 'pc', JSON.stringify(row));
  }

  await applyMergeBundle(phone.db, { from: 'pc', rows: {}, waitingLimit: 20 });
  const tries = await phone.db.all<{ remote_id: number; tries: number }>(
    'SELECT remote_id, tries FROM sync_waiting ORDER BY id');
  assert.equal(tries.length, 30, 'a capped retry never removes a waiting row');
  assert.ok(tries.slice(0, 20).every((row) => row.tries > 1), 'only the first 20 are retried this pass');
  assert.ok(tries.slice(20).every((row) => row.tries === 1), 'unselected rows remain untouched for a later tick');

  const customer = await phone.db.run("INSERT INTO customers (name) VALUES ('Parent arrives')");
  const repair = await phone.db.run(
    "INSERT INTO repairs (repair_number, device_code, customer_id, total, status) VALUES (900, 'DV-0900', ?, 0, 'in_repair')", customer.lastId);
  await phone.db.run("INSERT INTO id_map (tbl, remote_id, local_id) VALUES ('repairs', 77, ?)", repair.lastId);
  await applyMergeBundle(phone.db, { from: 'pc', rows: {}, waitingLimit: 20 });
  assert.equal(await phone.db.get('SELECT id FROM sync_waiting WHERE tbl = ? AND remote_id = ?', 'repair_payments', 5001), undefined,
    'the selected waiting movement applies when its parent mapping appears');
  assert.equal(await phone.db.get('SELECT id FROM repair_payments WHERE repair_id = ? AND amount = ?', repair.lastId, 101) !== undefined, true);
  assert.equal((await phone.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_waiting'))?.n, 29);

  const d1 = await phone.db.run(
    'INSERT INTO sync_deferred (tbl, remote_id, parent_tbl, parent_local_id, row) VALUES (?, ?, ?, ?, ?)',
    'repair_payments', 7001, 'repairs', 900, JSON.stringify({ id: 7001, repair_id: 99999, amount: 201, paid_at: '2026-12-26T12:00:00.000Z', __uid: 'deferred-1', __seq: 7001 }));
  await phone.db.run(
    'INSERT INTO sync_deferred (tbl, remote_id, parent_tbl, parent_local_id, row) VALUES (?, ?, ?, ?, ?)',
    'repair_payments', 7002, 'repairs', 900, JSON.stringify({ id: 7002, repair_id: 99998, amount: 202, paid_at: '2026-12-26T12:00:00.000Z', __uid: 'deferred-2', __seq: 7002 }));
  const deferredIds = await phone.db.all<{ id: number }>('SELECT id FROM sync_deferred ORDER BY id');
  await drainDeferred(phone.db, 'repairs', 900, [d1.lastId]);
  assert.equal(await phone.db.get('SELECT id FROM sync_deferred WHERE id = ?', d1.lastId), undefined);
  assert.ok(await phone.db.get('SELECT id FROM sync_deferred WHERE id = ?', deferredIds[1]!.id), 'unselected deferred rows stay parked');
  assert.ok(await phone.db.get('SELECT id FROM sync_waiting WHERE tbl = ? AND remote_id = ?', 'repair_payments', 7001),
    'a deferred row that still lacks its reference is retained in sync_waiting, not dropped');
  console.log('PASS waiting/deferred retries are capped by selection and retained rows self-heal when their parent arrives');
} finally {
  await fake.close();
}
