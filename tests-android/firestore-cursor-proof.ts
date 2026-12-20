// Run: npx tsx tests-android/firestore-cursor-proof.ts (from the repo root; also works from backend/)
//
// The structured-query cursor the queue drain sends. Firestore names a cursor by the FULL
// document path: `projects/_/...` is not a path and the service answers 400 — and a wildcard
// cursor does not match the document names, so the drain used to die exactly when there was
// something to read. Protocol 2 adds: the instance is REQUIRED. An old journal with no instance
// identity is not read «without a cursor» any more; it is fenced and ignored.
import { createFirestoreClient, type FirestoreConfig } from '../backend/src/core/sync/firestoreClient';
import { fakeFirestore } from './firestore-fake2';
import { checker } from './protocol-harness';

const { check, done } = checker();
const fake = await fakeFirestore();
const queries: Array<Record<string, unknown>> = [];
const recordingFetch: typeof fetch = async (url, init) => {
  const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
  if (String(url).includes(':runQuery')) queries.push(body);
  return fetch(url, init);
};
const config: FirestoreConfig = {
  apiKey: 'test-key', projectId: 'demo-shop', baseUrl: fake.url, authBaseUrl: fake.url,
};
const client = createFirestoreClient(config, { fetchImpl: recordingFetch as never });
client.useToken('shop-uid', 'shop-uid');
client.setShopId('shop-uid');

await client.changes('phone', 'inst-7', 41);
const sq = (queries[0]?.structuredQuery ?? {}) as Record<string, unknown>;
const startAt = sq.startAt as { values?: Array<{ referenceValue?: string }> } | undefined;
const cursorName = startAt?.values?.[0]?.referenceValue ?? '';
check('the cursor names the configured project, not projects/_',
  cursorName.startsWith('projects/demo-shop/databases/(default)/documents/shops/shop-uid/changes/'),
  cursorName);
check('the cursor sequence is after + 1, zero-padded', cursorName.endsWith('_000000000042'), cursorName);
const filters = JSON.stringify(sq.where ?? {});
check('the query filters by device AND instance (old journals are not read)',
  filters.includes('"phone"') && filters.includes('"inst-7"'), filters);

queries.length = 0;
await client.changes('phone', 'inst-7', 0);
const sq0 = (queries[0]?.structuredQuery ?? {}) as Record<string, unknown>;
const cursor0 = (sq0.startAt as { values?: Array<{ referenceValue?: string }> } | undefined)?.values?.[0]?.referenceValue ?? '';
check('with no position yet the cursor is sequence 1', cursor0.endsWith('_000000000001'), cursor0);

// the fake refuses a wildcard cursor the way the service does, and the real client never sends one
const bad = await fetch(`${fake.url}/projects/demo-shop/databases/(default)/documents/shops/shop-uid:runQuery`, {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer shop-uid' },
  body: JSON.stringify({ structuredQuery: {
    from: [{ collectionId: 'changes' }],
    startAt: { values: [{ referenceValue: 'projects/_/databases/(default)/documents/shops/shop-uid/changes/phone__000000000001' }], before: true },
  } }),
});
check('a wildcard cursor is refused, as the service refuses it', bad.status === 400, `status=${bad.status}`);

await fake.close();
done();
