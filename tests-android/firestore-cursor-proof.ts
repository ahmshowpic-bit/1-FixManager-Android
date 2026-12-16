// Run: npx tsx ../tests-android/firestore-cursor-proof.ts (from backend/)
//
// The queue's read carries a cursor, and a cursor is a full document name that Firestore parses strictly. It used to be
// built with `projects/_`, which the real service reads as project «_» with an empty database id and refuses the whole
// read: firestore POST 400 «Invalid project ID(_) or database ID()». Nothing was ever delivered, and the stand-in
// Firestore accepted the wildcard, so no proof noticed.
//
// Proven here: the cursor carries the configured project id; `projects/_` never appears; the position is after+1 padded to
// twelve digits; an older peer's journal (no instance) still reads with no cursor at all; and the stand-in now refuses the
// wildcard the way the service does.
import { createFirestoreClient, changeName } from '../backend/src/core/sync/firestoreClient';
import { fakeFirestore } from './firestore-fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

const seen: Array<{ url: string; body: unknown }> = [];
const fetchImpl = async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
  seen.push({ url, body: init?.body ? JSON.parse(init.body) as unknown : null });
  return { ok: true, status: 200, text: async () => '[]' };
};

const client = createFirestoreClient({ projectId: 'demo-project', apiKey: 'k' }, { fetchImpl });
client.useToken('token', 'shop-uid');
await client.changes('phone', 'inst-7', 41);
const body = seen.at(-1)?.body as { structuredQuery?: { startAt?: { values?: Array<{ referenceValue?: string }> } } };
const cursor = body.structuredQuery?.startAt?.values?.[0]?.referenceValue ?? '';

check('the cursor names the configured project, not the wildcard', cursor.startsWith('projects/demo-project/databases/(default)/documents/'), cursor);
check('`projects/_` is gone', !cursor.includes('projects/_'));
check('the cursor points into this shop\'s changes, at the next sequence number',
  cursor === `projects/demo-project/databases/(default)/documents/shops/shop-uid/changes/${changeName('phone', 'inst-7', 42)}`, cursor);
await client.changes('phone', 'inst-7', null);
const firstBody = seen.at(-1)?.body as { structuredQuery?: { startAt?: { values?: Array<{ referenceValue?: string }> } } };
const firstCursor = firstBody.structuredQuery?.startAt?.values?.[0]?.referenceValue ?? '';
check('with no position yet the cursor is sequence 1, in the same real project', firstCursor === `projects/demo-project/databases/(default)/documents/shops/shop-uid/changes/${changeName('phone', 'inst-7', 1)}`, firstCursor);

const before = seen.length;
await client.changes('phone', null, 41);
const legacy = seen.at(-1)?.body as { structuredQuery?: { startAt?: unknown } };
check('an older peer with no journal identity is read without a cursor', seen.length === before + 1 && legacy.structuredQuery?.startAt === undefined);

// the stand-in now behaves like the service: a wildcard cursor is refused, so this bug cannot pass the other proofs again
const fake = await fakeFirestore();
const strict = createFirestoreClient({ projectId: 'demo-project', apiKey: 'k', baseUrl: fake.url });
strict.useToken('owner', 'shop-uid');
let refused = '';
try {
  const raw = await fetch(`${fake.url}/projects/demo-project/databases/(default)/documents/shops/shop-uid:runQuery`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'changes' }], startAt: { values: [{ referenceValue: 'projects/_/databases/(default)/documents/shops/shop-uid/changes/x' }] } } }),
  });
  refused = `${raw.status} ${await raw.text()}`;
} catch (e) { refused = String(e); }
check('the stand-in refuses `projects/_` the way the service did', refused.startsWith('400') && refused.includes('Invalid project ID(_)'), refused.slice(0, 120));
check('and the real client no longer produces it', (await strict.changes('phone', 'inst-7', 0)).length === 0);
await fake.close();

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
