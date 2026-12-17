// Run: npx tsx tests-android/sync-listener-apply-proof.ts (from the repo root; also works from backend/)
//
// The pushed feed and the drain apply the same change once. The listener itself speaks WebChannel
// and cannot run against the REST fake, so what is proven is the shared half: documents handed
// to applyDocuments (the feed path) and then seen again by the drain/exchange insert nothing
// twice, replay is a no-op, and after the feed dies the exchange still brings the next change.
// Pruning keeps its local rules.
import { makeWorld, claim, pairAndBootstrap, count, checker, type Device } from './protocol-harness';
import { applyDocuments, applyRemote, firestoreExchange, type ChangeDocument } from '../backend/src/core/sync/firestore';
import { localBootstrap } from '../backend/src/core/sync/protocol';
import { pruneQueue } from '../backend/src/core/sync/prune';
import { ensureInstance } from '../backend/src/core/sync/instance';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name) VALUES ('محمد')");
await pairAndBootstrap(pc, phone);
const tick = async (d: Device) => firestoreExchange(d.db, d.ctx);

// the computer publishes a category; the feed hands its documents straight to applyDocuments
await pc.db.run("INSERT INTO categories (name) VALUES ('جرابات')");
await tick(pc);
const docs = [...fake.docs.entries()]
  .filter(([k]) => k.includes('/changes/'))
  .map(([, d]) => d)
  .filter((d) => (d.fields.device as { stringValue?: string })?.stringValue === 'pc')
  .sort((a, b) => a.name.localeCompare(b.name));
const last = docs[docs.length - 1]!;
const f = last.fields as Record<string, Record<string, unknown>>;
const str = (k: string) => String(f[k]?.stringValue ?? '');
const num = (k: string) => Number(f[k]?.integerValue ?? 0);
const doc: ChangeDocument = {
  id: last.name.split('/').pop()!, protocol: num('protocol'), generation: num('generation'),
  authorUid: str('authorUid'), instance: str('instance'), seq: num('seq'), device: 'pc',
  tbl: str('tbl'), rowId: num('rowId'), op: str('op'), at: str('at'),
  row: f.row?.stringValue ? String(f.row.stringValue) : null,
  uid: f.uid?.stringValue ? String(f.uid.stringValue) : null,
  agreed: false, parents: str('parents') || '[]', base: str('base') || '{"fields":{},"deleted":false}',
  changed: str('changed') || '[]', tombstone: f.tombstone?.booleanValue === true,
  acceptedAt: String((f.acceptedAt as { timestampValue?: string })?.timestampValue ?? ''),
};
const applied = await applyDocuments(phone.db, 'pc', [doc]);
check('the feed path applies the change',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'جرابات'")) === 1,
  JSON.stringify(applied.result.inserted));
const replay = await applyDocuments(phone.db, 'pc', [doc]);
check('replaying the same documents inserts nothing twice',
  Object.values(replay.result.inserted).reduce((s, n) => s + n, 0) === 0
  && (await count(phone.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'جرابات'")) === 1);

// the drain then sees the same journal: applied markers + cursor mean nothing is re-applied
const local = await localBootstrap(phone.db);
const drained = await applyRemote(phone.db, phone.ctx, 'pc', doc.instance, local.generation, pc.uid);
check('the drain after the feed applies nothing new',
  Object.values(drained.applied?.inserted ?? {}).reduce((s, n) => s + n, 0) === 0
  && (await count(phone.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'جرابات'")) === 1,
  `read=${drained.read}`);

// after the feed dies, the exchange still brings the next change
await pc.db.run("INSERT INTO categories (name) VALUES ('اسكرينات')");
await tick(pc);
const caught = await tick(phone);
check('with no feed, the exchange catches up',
  caught.read >= 1 && (await count(phone.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'اسكرينات'")) === 1);

// pruning: delivered journal rows go, unsent work and the applied markers stay
await phone.db.run("INSERT INTO categories (name) VALUES ('سماعات')");
const before = await count(phone.db, 'SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL');
await pruneQueue(phone.db);
check('pruning never removes unsent work',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL')) === before && before >= 1);
check('the instance identity survives pruning', (await ensureInstance(phone.db)).length > 0);

await fake.close();
done();
