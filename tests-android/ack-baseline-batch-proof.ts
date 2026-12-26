import assert from 'node:assert/strict';
import { makeWorld, claim } from './protocol-harness';
import { advanceBaselinesFromAck } from '../backend/src/core/sync/protocol';
import { snapshotOf, type Row } from '../backend/src/core/sync/merge';
import type { AckRow } from '../backend/src/core/sync/protocol';

const { fake, pc } = await makeWorld();
try {
  await claim(pc);
  const ackRows: AckRow[] = [];
  const publishedBySeq = new Map<number, { row: Row; localId: number }>();
  for (let i = 1; i <= 205; i++) {
    const inserted = await pc.db.run('INSERT INTO categories (name) VALUES (?)', `Ack row ${i}`);
    const localId = inserted.lastId;
    const published = await pc.db.get<Row>('SELECT * FROM categories WHERE id = ?', localId);
    assert.ok(published);
    const log = await pc.db.get<{ seq: number }>(
      "SELECT seq FROM change_log WHERE tbl = 'categories' AND row_id = ? ORDER BY seq DESC LIMIT 1", localId);
    assert.ok(log);
    const publishedSnapshot = snapshotOf(published, 'categories');
    await pc.db.run('UPDATE change_log SET sent_at = ?, row_json = ? WHERE seq = ?', new Date().toISOString(), JSON.stringify(published), log.seq);
    await pc.db.run('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?)', 'categories', localId,
      i === 205 ? snapshotOf({ ...published, name: 'older published baseline' }, 'categories') : publishedSnapshot);
    ackRows.push({ tbl: 'categories', uid: `category-${i}`, seq: log.seq });
    publishedBySeq.set(log.seq, { row: published, localId });
    if (i === 205) {
      // A newer local edit must not be absorbed into the agreed baseline when the ack arrives.
      await pc.db.run('UPDATE categories SET name = ? WHERE id = ?', 'newer local edit', localId);
    }
  }
  const throughSeq = Math.max(...ackRows.map((row) => row.seq));
  fake.docs.set(`shops/${pc.client.shopId()}/acks/android`, {
    name: `projects/demo-shop/databases/(default)/documents/shops/${pc.client.shopId()}/acks/android`,
    fields: {
      device: { stringValue: 'android' }, generation: { integerValue: '1' }, peerInstance: { stringValue: 'phone-instance' },
      throughSeq: { integerValue: String(throughSeq) }, rows: { stringValue: JSON.stringify(ackRows) },
    },
    createTime: new Date().toISOString(), updateTime: new Date().toISOString(),
  });

  let liveReads = 0;
  let baselineWrites = 0;
  let transactionBegins = 0;
  const db = pc.db as unknown as {
    get(sql: string, ...args: unknown[]): Promise<unknown>;
    run(sql: string, ...args: unknown[]): Promise<unknown>;
    exec(sql: string): Promise<void>;
  };
  const origGet = db.get.bind(pc.db);
  const origRun = db.run.bind(pc.db);
  const origExec = db.exec.bind(pc.db);
  db.get = async (sql, ...args) => {
    if (sql.startsWith('SELECT * FROM "categories" WHERE id = ?')) liveReads++;
    return origGet(sql, ...args);
  };
  db.run = async (sql, ...args) => {
    if (sql.includes('INSERT INTO sync_row')) baselineWrites++;
    return origRun(sql, ...args);
  };
  db.exec = async (sql) => {
    if (/^\s*BEGIN IMMEDIATE/i.test(sql)) transactionBegins++;
    return origExec(sql);
  };

  try {
    const advanced = await advanceBaselinesFromAck(pc.db, pc.client, 'pc');
    assert.equal(advanced, 205);
    assert.equal(transactionBegins, 2, '205 ack rows are applied in 200-row chunks');
    assert.equal(liveReads, 1, 'equal stored baselines skip the live-table read');
    assert.equal(baselineWrites, 1, 'equal stored baselines skip the upsert');
    const watermark = await pc.db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'sync_ack_seen:android'");
    assert.equal(Number(watermark?.value), throughSeq);
    const last = ackRows.at(-1)!;
    const lastEntry = publishedBySeq.get(last.seq)!;
    const stored = await pc.db.get<{ snapshot: string }>('SELECT snapshot FROM sync_row WHERE tbl = ? AND local_id = ?', 'categories', lastEntry.localId);
    assert.equal(stored?.snapshot, snapshotOf(lastEntry.row, 'categories'), 'the baseline stays at the row actually published, not the newer local edit');
    const current = await pc.db.get<{ name: string }>('SELECT name FROM categories WHERE id = ?', lastEntry.localId);
    assert.equal(current?.name, 'newer local edit');
    const remainingNewEdit = await pc.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM change_log WHERE row_id = ? AND sent_at IS NULL', lastEntry.localId);
    assert.equal(remainingNewEdit?.n, 1, 'the later local edit remains unpublished');

    await pc.db.run("UPDATE change_log SET acked_at = COALESCE(acked_at, 'already-acked')");
    let ackReads = 0;
    const client = pc.client as unknown as { getDoc(path: string): Promise<unknown> };
    const origGetDoc = client.getDoc.bind(pc.client);
    client.getDoc = async (path) => { if (path === 'acks/android') ackReads++; return origGetDoc(path); };
    try {
      assert.equal(await advanceBaselinesFromAck(pc.db, pc.client, 'pc'), 0);
      assert.equal(ackReads, 0, 'unacked=0 with seenEarly>0 keeps the early return');
    } finally { client.getDoc = origGetDoc; }
  } finally {
    db.get = origGet;
    db.run = origRun;
    db.exec = origExec;
  }
  console.log('PASS ack baseline batching keeps the ack watermark, skips already-equal baselines, and preserves newer local edits');
} finally {
  await fake.close();
}
