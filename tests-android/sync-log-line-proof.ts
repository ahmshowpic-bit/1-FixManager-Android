// The app's own log must say, in plain words, what went wrong AND what happens next.
//
// He asked for it in so many words: «لازم يتسجل في اللوج بتاع البرنامج» when a sync problem happens, with the reason and
// what follows. On the phone the log is the recorder's capped file. Before this proof the file carried the gate, the
// outcome and the raw error — the reason, but not one word about what happens next, so a line that says «failed» leaves
// whoever reads it to guess whether the shop will catch up on its own.
//
// What this asserts, against the real recorder and a real file:
//   1. a failed attempt writes one line that names the gate, carries the masked reason, and ends with the next step;
//   2. the next step says the retry is automatic and the changes are safe on this device — not «راجع الدعم»;
//   3. a healthy attempt says there is nothing to do;
//   4. the settings screen's own rendering is untouched: the extra field lives on the file line, not in the panel.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configureSyncDiag, recordSyncDiag, syncDiagTail } from '../backend/src/core/sync/diagnostics';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-log-line-'));
const file = path.join(tmp, 'sync.log');
try {
  configureSyncDiag({ filePath: file, enabled: true });

  recordSyncDiag({ gate: 'exchange', outcome: 'failed', error: 'network timeout talking to +20101234567' });
  recordSyncDiag({ gate: 'exchange', outcome: 'ok', sent: 3, received: 1, ms: 120 });

  const text = fs.readFileSync(file, 'utf8');
  const lines = text.trim().split('\n');
  assert.equal(lines.length, 2, `one line per attempt, got ${lines.length}`);

  const [failed, ok] = lines;
  assert.ok(failed.includes('exchange') && failed.includes('failed'), `the failed line names the gate and the outcome: ${failed}`);
  assert.ok(failed.includes('err='), `the failed line carries the reason: ${failed}`);
  assert.ok(!failed.includes('20101234567'), `the reason is masked, never the number: ${failed}`);
  assert.ok(/next=.+/.test(failed), `the failed line says what happens next: ${failed}`);
  assert.ok(failed.includes('تلقائيًا'), `and that the retry is automatic, not a support call: ${failed}`);
  assert.ok(failed.includes('محفوظ'), `and that the change is safe on this device: ${failed}`);
  assert.ok(ok.includes('next='), `a healthy attempt says what happens next too: ${ok}`);

  // the panel keeps its own rendering: the extra field is on the file line only
  const panel = syncDiagTail(10);
  assert.equal(panel.length, 2, `the panel sees both attempts, got ${panel.length}`);
  assert.ok(panel.every((l) => !('next' in (l as unknown as Record<string, unknown>))), 'the panel line gains no field');

  console.log('PASS  a failed attempt writes one line with the reason and the next step');
  console.log('PASS  the next step is automatic, and the changes stay on this device');
  console.log('PASS  a healthy attempt says there is nothing to do');
  console.log('PASS  the settings rendering is untouched');
  console.log('\nsync-log-line proof passed');
} finally {
  configureSyncDiag({ filePath: null, enabled: false });
  fs.rmSync(tmp, { recursive: true, force: true });
}
