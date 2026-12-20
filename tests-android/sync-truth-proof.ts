// Run: node --import tsx ../tests-android/sync-truth-proof.ts (from android/backend)
//
// The stall he reported on both devices: the card said «جارٍ المزامنة» while no exchange happened, and nothing said
// whether the connection had failed or was still being tried. This proves the one state the card may show, and the
// removable diagnostic recorder that names the gate an attempt died at.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { syncTruth } from '../backend/src/core/sync/sessionState';
import { configureSyncDiag, recordSyncDiag, setSyncDiagEnabled, syncDiagOn, syncDiagTail, syncDiagText, maskDiag } from '../backend/src/core/sync/diagnostics';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const now = Date.parse('2026-12-20T13:36:00Z');
const at = (m: number) => new Date(now - m * 60_000).toISOString();

// ---- the four states, from facts only
const working = syncTruth({ lastSuccessAt: at(4), lastAttemptAt: at(4), lastFailure: null, signedIn: true, grantLinked: true });
check('a successful attempt reads working, with its time', working.state === 'working' && working.at === at(4), working.state);
const trying = syncTruth({ attempting: true, lastAttemptAt: at(0), lastFailure: { at: at(0), message: 'x' }, signedIn: true });
check('an attempt in flight reads trying', trying.state === 'trying', trying.state);
const stalled = syncTruth({ lastSuccessAt: at(40), lastFailure: { at: at(1), message: 'لم يكتمل تعريف الحساب على هذا الحاسوب.' }, signedIn: false });
check('a failure newer than the last success reads stopped, with the reason', stalled.state === 'stalled' && stalled.text.includes('لم يكتمل تعريف الحساب'), stalled.text);
check('a dead grant reads stopped with the one action', syncTruth({ needsReauth: true }).text.includes('أعد ربط الحساب'), syncTruth({ needsReauth: true }).text);
const nothing = syncTruth({ signedIn: true, grantLinked: true, lastSuccessAt: null, lastAttemptAt: null, lastFailure: null });
check('nothing attempted yet never claims it is syncing', nothing.state === 'idle' && !/جارٍ/.test(nothing.title + nothing.text), nothing.title);
check('an unlinked phone says so', syncTruth({ signedIn: false, grantLinked: false }).title === 'لم تبدأ المزامنة', syncTruth({ signedIn: false, grantLinked: false }).title);

// ---- the recorder
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'and-diag-'));
const file = path.join(dir, 'sync-diag.log');
configureSyncDiag({ filePath: file, enabled: true });
recordSyncDiag({ gate: 'pairing', outcome: 'blocked', bootstrap: 'unpaired', shopId: false, session: false, error: 'هذا الحاسوب غير مربوط بالهاتف.' });
const blocked = syncDiagTail(1)[0]!;
check('a blocked attempt names the gate it died at', blocked.gate === 'pairing' && blocked.outcome === 'blocked' && !!blocked.error, JSON.stringify(blocked));
recordSyncDiag({ gate: 'exchange', outcome: 'ok', sent: 5, received: 2, bytes: 900, ms: 30, bootstrap: 'verified', shopId: true, session: true, listener: 'live' });
const ok = syncDiagTail(1)[0]!;
check('a finished exchange records its counts', ok.sent === 5 && ok.received === 2 && ok.bytes === 900, JSON.stringify(ok));
check('and it is on disk', fs.readFileSync(file, 'utf8').includes('sent=5 recv=2'), 'disk');
check('credentials and personal identifiers are masked', !maskDiag('a@b.com 01012345678').includes('01012345678') && !maskDiag('a@b.com').includes('a@b.com'), maskDiag('a@b.com 01012345678'));
setSyncDiagEnabled(false);
recordSyncDiag({ gate: 'exchange', outcome: 'ok', sent: 9 });
check('off means off: nothing kept and the file removed', syncDiagOn() === false && syncDiagTail(10).length === 0 && !fs.existsSync(file), `on=${syncDiagOn()}`);
setSyncDiagEnabled(true);
for (let i = 0; i < 300; i++) recordSyncDiag({ gate: 'exchange', outcome: 'ok', sent: i });
check('the buffer is bounded and exportable', syncDiagTail(400).length <= 200 && syncDiagText(3).split('\n').length === 3, `${syncDiagTail(400).length}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
