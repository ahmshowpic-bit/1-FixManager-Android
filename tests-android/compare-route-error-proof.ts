import assert from 'node:assert/strict';
import type { ADb } from '../backend/src/core/database/adb';
import { compareRulesRefusal, FirestoreError } from '../backend/src/core/sync/firestoreClient';
import { clearSyncDiagBuffer, setSyncDiagEnabled, syncDiagTail } from '../backend/src/core/sync/diagnostics';
import { dispatch } from '../backend/src/bridge/miniexpress';
import { createSyncRouter } from '../frontend/src/bridge/syncRouter';

const reported: Array<{ route: string; message: string }> = [];
setSyncDiagEnabled(true);
clearSyncDiagBuffer();
const router = createSyncRouter({} as ADb, 'android', undefined, undefined, async () => true,
  (route, message) => reported.push({ route, message }));
assert.equal(compareRulesRefusal(new FirestoreError(403, 'PERMISSION_DENIED', 'PATCH')),
  'قواعد Firestore رفضت طلب المقارنة. راجع إعدادات القواعد وإصدار firestore.rules ثم أعد المحاولة.');
assert.equal(compareRulesRefusal(new FirestoreError(401, 'UNAUTHENTICATED', 'PATCH')), null);
const read = await dispatch(router, 'GET', '/compare-resend', undefined, {});
assert.equal(read.status, 400);
assert.deepEqual((read.body as { error: unknown }).error, {
  code: 'COMPARE_ROUTE_ERROR', message: 'أدخل معرّف جلسة المقارنة.',
});
const readDiag = syncDiagTail(10).find((line) => line.gate === 'compare-resend.read');
assert.equal(readDiag?.error, 'أدخل معرّف جلسة المقارنة.');
assert.deepEqual(reported[0], { route: 'compare-resend.read', message: 'أدخل معرّف جلسة المقارنة.' });

const previousConfig = process.env.FM_FIREBASE_CONFIG;
try {
  process.env.FM_FIREBASE_CONFIG = '{bad json';
  const publish = await dispatch(router, 'POST', `/compare-resend/${'a'.repeat(32)}/publish`, {}, {});
  assert.equal(publish.status, 400);
  const body = (publish.body as { error: { message: string } }).error;
  assert.equal(body.message, 'Firebase config is not valid JSON (FM_FIREBASE_CONFIG)');
  const publishDiag = syncDiagTail(10).find((line) => line.gate === 'compare-resend.publish');
  assert.equal(publishDiag?.error, body.message);
  assert.deepEqual(reported[1], { route: 'compare-resend.publish', message: body.message });
} finally {
  if (previousConfig === undefined) delete process.env.FM_FIREBASE_CONFIG;
  else process.env.FM_FIREBASE_CONFIG = previousConfig;
}
console.log('PASS Android compare-resend routes return their own 400 error text and record route-tagged diagnostics/log messages');
process.exit(0); // the router's app-lifetime supervisor intentionally keeps the Android runtime alive
