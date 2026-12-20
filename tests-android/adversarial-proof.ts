// Run: npx tsx tests-android/adversarial-proof.ts (from the repo root; also works from backend/)
//
// An adversarial pass over protocol 2, the way a reviewer who did not write it would go at it:
// concurrent ticks, a killed apply, partial bundles, malformed rows/documents, a large shop,
// skewed device clocks (never consulted), junk in the queue, an old installation's journal, and
// a restore mid-flight. Packet-folder cases are replaced: Drive packets no longer exist.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3-multiple-ciphers';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { applyMergeBundle, bundleFrom, openReview, setFieldState, type MergeBundle } from '../backend/src/core/sync/merge';
import { applyDocuments, firestoreExchange } from '../backend/src/core/sync/firestore';
import { ensureInstance, resetJournalWindow, rotateInstance } from '../backend/src/core/sync/instance';
import { openConflictCount } from '../backend/src/core/sync/conflicts';
import { makeWorld, claim, pairAndBootstrap, count, checker, SHOP, type Device } from './protocol-harness';
import { linkShop, localBootstrap, startPairing, submitPairingRequest } from '../backend/src/core/sync/protocol';
import { shopDigest } from '../backend/src/core/sync/canonical';

const { check, done } = checker();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-adv-android-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(path.dirname(new URL(import.meta.url).pathname), '../backend/src/migrations');
let seq = 0;
const open = () => { const o = openDatabase({ path: path.join(tmp, `d${++seq}.db`), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return o; };
const cnt = (db: Database.Database, sql: string): number => (db.prepare(sql).get() as { n: number }).n;
const seedShop = (db: Database.Database): void => {
  db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد','0100')").run();
  db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (1,'DV-0001',1,1,50000,50000,'in_repair')").run();
};

// 1. two exchanges at once on the same device
{
  const { fake, pc, phone } = await makeWorld();
  await claim(pc);
  await pc.db.run("INSERT INTO customers (name, phone) VALUES ('محمد','0100')");
  await pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (1,'DV-0001',1,1,50000,50000,'in_repair')");
  await pairAndBootstrap(pc, phone);
  await pc.db.run("INSERT INTO customers (name) VALUES ('عميل متزامن')");
  await firestoreExchange(pc.db, pc.ctx);
  const both = await Promise.allSettled([
    firestoreExchange(phone.db, phone.ctx),
    firestoreExchange(phone.db, phone.ctx),
  ]);
  check('two exchanges at once on one device: both answer, nothing duplicated, journal window closed',
    both.every((b) => b.status === 'fulfilled')
    && (await count(phone.db, "SELECT COUNT(*) AS n FROM customers WHERE name = 'عميل متزامن'")) === 1
    && (await count(phone.db, 'SELECT COUNT(*) AS n FROM repairs')) === 1
    && ((await phone.db.get<{ applying: number }>('SELECT applying FROM sync_state WHERE id = 1'))?.applying ?? -1) === 0,
    both.map((b) => b.status).join('/'));
  await fake.close();
}

// 2. the program dies in the middle of an apply: the next start reopens the journal
{
  const P = open();
  const p = new NodeADb(P.db);
  P.db.prepare('UPDATE sync_state SET applying = 1 WHERE id = 1').run();
  const before = cnt(P.db, 'SELECT count(*) AS n FROM change_log');
  await ensureInstance(p);
  await resetJournalWindow(p);
  P.db.prepare("INSERT INTO customers (name) VALUES ('سيد')").run();
  check('a run cut off halfway: the next start reopens the journal, later work is still recorded',
    cnt(P.db, 'SELECT applying AS n FROM sync_state WHERE id = 1') === 0
    && cnt(P.db, 'SELECT count(*) AS n FROM change_log') - before >= 1);
}

// 3. half a bundle applied, then the whole bundle, then again
{
  const A = open(), B = open();
  const a = new NodeADb(A.db), b = new NodeADb(B.db);
  seedShop(B.db);
  B.db.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1,20000,'2026-12-13T10:00:00.000Z')").run();
  const full = await bundleFrom(b, 'pc');
  await applyMergeBundle(a, { ...full, rows: { customers: full.rows.customers } });
  await applyMergeBundle(a, full);
  await applyMergeBundle(a, full);
  check('a partial apply followed by the whole bundle ends exactly as if it arrived once',
    cnt(A.db, 'SELECT count(*) AS n FROM customers') === 1
    && cnt(A.db, 'SELECT count(*) AS n FROM repairs') === 1
    && cnt(A.db, 'SELECT count(*) AS n FROM repair_payments') === 1);
}

// 4. a bundle that is valid JSON but wrong: unknown table/column, a huge field, a bogus id
{
  const A = open(), B = open();
  const a = new NodeADb(A.db), b = new NodeADb(B.db);
  seedShop(B.db);
  const bad = JSON.parse(JSON.stringify(await bundleFrom(b, 'pc'))) as MergeBundle;
  (bad.rows as Record<string, unknown[]>).table_that_does_not_exist = [{ id: 1, name: 'x' }];
  (bad.rows.customers![0] as Record<string, unknown>).column_that_was_dropped = 'x';
  (bad.rows.repairs![0] as Record<string, unknown>).problem = 'x'.repeat(200_000);
  (bad.rows.customers as Record<string, unknown>[]).push({ id: 'abc', name: 'عميل مش ولابد' });
  let threw = '';
  try { await applyMergeBundle(a, bad); } catch (e) { threw = (e as Error).message; }
  check('unknown table/column are ignored, the rest applies, nothing throws',
    threw === '' && cnt(A.db, 'SELECT count(*) AS n FROM repairs') === 1 && cnt(A.db, 'SELECT count(*) AS n FROM customers') === 1,
    `threw=${threw || 'no'}`);
  check('a row carrying a 200 KB field lands whole',
    (A.db.prepare('SELECT length(problem) AS n FROM repairs').get() as { n: number }).n === 200_000);
  check('a row id of the wrong type is refused alone',
    cnt(A.db, "SELECT count(*) AS n FROM customers WHERE name = 'عميل مش ولابد'") === 0);
}

// 5. a large shop bootstraps complete and verified (chunked snapshot, record-by-record digest)
{
  const { fake, pc, phone } = await makeWorld();
  await claim(pc);
  await pc.db.run("INSERT INTO customers (name) VALUES ('محمد')");
  for (let i = 1; i <= 500; i++) {
    await pc.db.run(
      "INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status, problem) VALUES (?,?,?,1,50000,50000,'in_repair',?)",
      i, `DV-${String(i).padStart(4, '0')}`, i, i % 50 === 0 ? 'ع'.repeat(400) : 'شاشة');
  }
  await pairAndBootstrap(pc, phone);
  check('a shop with 500 repairs bootstraps complete',
    (await count(phone.db, 'SELECT COUNT(*) AS n FROM repairs')) === 500
    && (await localBootstrap(phone.db)).state === 'verified');
  check('and record-by-record digests match', (await shopDigest(phone.db)) === (await shopDigest(pc.db)));
  await fake.close();
}

// 6. skewed device clocks are never consulted
{
  const A = open(), B = open();
  const a = new NodeADb(A.db), b = new NodeADb(B.db);
  seedShop(B.db);
  B.db.prepare("UPDATE customers SET updated_at = '2999-01-01T00:00:00.000Z' WHERE id = 1").run();
  B.db.prepare("UPDATE repairs SET updated_at = '2999-01-01T00:00:00.000Z', notes = 'من المستقبل' WHERE id = 1").run();
  const r = await applyMergeBundle(a, await bundleFrom(b, 'pc'));
  check('future-stamped rows still apply', Object.values(r.inserted).reduce((s, n) => s + n, 0) >= 2);
  // same field: the future-stamped edit accepted LATER loses to the earlier-accepted one
  A.db.prepare("UPDATE repairs SET notes = 'القيمة المقبولة أولًا' WHERE id = 1").run();
  await setFieldState(a, 'repairs', 1, ['notes'], 'android', 10, '2026-12-17T10:00:00.000Z');
  const incoming = await bundleFrom(b, 'pc');
  incoming.rows.repairs = (incoming.rows.repairs ?? []).map((row) => ({ ...row, notes: 'من المستقبل',
    __author: 'pc', __seq: 11, __acceptedAt: '2026-12-17T11:00:00.000Z', __changed: ['notes'],
    __base: { fields: { notes: null }, deleted: false } }));
  await applyMergeBundle(a, incoming as never);
  // a field both devices changed is a question whatever the stamps say: the device clock is never consulted, and his
  // value is not replaced until he answers
  check('a future device-clock stamp does not beat his own value',
    (A.db.prepare('SELECT notes FROM repairs WHERE id = 1').get() as { notes: string }).notes === 'القيمة المقبولة أولًا'
    && (await openConflictCount(a)) === 1
    && !(await openReview(a)).some((e) => e.column === 'notes'), `questions=${await openConflictCount(a)}`);
  // unsent work is never pruned, whatever its stamp
  const pendingBefore = cnt(A.db, 'SELECT count(*) AS n FROM change_log WHERE sent_at IS NULL');
  const { pruneDelivered } = await import('../backend/src/core/database/changeLog');
  await pruneDelivered(a);
  check('nothing unsent is pruned away', cnt(A.db, 'SELECT count(*) AS n FROM change_log WHERE sent_at IS NULL') === pendingBefore);
}

// 7. junk in the queue: a malformed document is held as a named problem, the next one still applies
{
  const { fake, pc, phone } = await makeWorld();
  await claim(pc);
  await pc.db.run("INSERT INTO customers (name) VALUES ('محمد')");
  await pairAndBootstrap(pc, phone);
  const doc = (seq: number, row: string, tbl = 'customers') => ({
    id: `pc_junk_${seq}`, protocol: 2, generation: 2, authorUid: pc.uid, instance: 'junk', seq,
    device: 'pc', tbl, rowId: 900 + seq, op: 'insert', at: '2026-12-17T10:00:00.000Z',
    row, uid: `uid-junk-${seq}`, agreed: false, parents: '[]',
    base: '{"fields":{},"deleted":false}', changed: '[]', tombstone: false,
    acceptedAt: '2026-12-17T10:00:00.000Z',
  });
  const res = await applyDocuments(phone.db, 'pc', [
    doc(1, '{"id":901,"name":12345,"phone":{}}') as never,
    doc(2, JSON.stringify({ id: 902, name: 'عميل سليم' })) as never,
  ]);
  check('a malformed document does not stop the queue: the good row after it applies',
    (await count(phone.db, "SELECT COUNT(*) AS n FROM customers WHERE name = 'عميل سليم'")) === 1,
    JSON.stringify(res.result.rejected));
  await fake.close();
}

// 8. an old installation's journal is ignored and its writes are fenced; a restore re-pairs cleanly
{
  const { fake, pc, phone, freshPhone } = await makeWorld();
  await claim(pc);
  await pc.db.run("INSERT INTO customers (name) VALUES ('محمد')");
  await pairAndBootstrap(pc, phone);
  const phone2 = freshPhone('phone-uid-adv');
  await linkShop(phone2.db, SHOP);
  const { code } = await startPairing(pc.db, pc.client);
  await submitPairingRequest(phone2.db, phone2.client, phone2.uid, code);
  await firestoreExchange(pc.db, pc.ctx);
  await firestoreExchange(phone2.db, phone2.ctx);
  await firestoreExchange(pc.db, pc.ctx);
  check('the fresh install verifies', (await localBootstrap(phone2.db)).state === 'verified');
  await phone.db.run("INSERT INTO customers (name) VALUES ('عميل النسخة القديمة')");
  const oldTick = await firestoreExchange(phone.db, phone.ctx);
  await firestoreExchange(pc.db, pc.ctx);
  check('the old installation is fenced and its journal never reaches the computer',
    oldTick.state === 'fenced'
    && (await count(pc.db, "SELECT COUNT(*) AS n FROM customers WHERE name = 'عميل النسخة القديمة'")) === 0,
    oldTick.state);
  await rotateInstance(phone2.db);
  const restored = await firestoreExchange(phone2.db, phone2.ctx);
  check('a restore fences the phone until it pairs again, duplicating nothing',
    restored.state === 'fenced' && (await count(pc.db, 'SELECT COUNT(*) AS n FROM customers')) === 1);
  check('and no question was filed by any of it', (await openConflictCount(pc.db)) === 0);
  await fake.close();
}

done();
