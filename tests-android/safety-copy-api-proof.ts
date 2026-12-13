/**
 * Safety-copy endpoints on the phone (Node): the Settings screen lists the pre-migration copies and can put one
 * back. Proves the route wiring, the envelope, the name validation and that a build without the port refuses.
 * Run from frontend/: npx tsx ../tests-android/safety-copy-api-proof.ts
 */
import { MiniRouter, dispatch } from '../backend/src/bridge/miniexpress';
import { createErrorHandler } from '../backend/src/core/errors/errorHandler';
import { createAndroidBackupRouter, type SafetyCopyPort } from '../frontend/src/bridge/backupRouter';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); cond ? pass++ : fail++; };
const H = { authorization: 'Bearer t', 'content-type': 'application/json' };
const NAME = 'pre-migration-v18-to-v19-2026-12-13T18-00-00.db';

const calls: string[] = [];
const port: SafetyCopyPort = {
  list: async () => { calls.push('list'); return [{ name: NAME, size: 4096, createdAt: '2026-12-13T18:00:00.000Z' }]; },
  restore: async (n: string) => { calls.push(`restore:${n}`); return { bytes: 8192 }; },
};
const stub = { list: async () => [], create: async () => ({}), importBytes: async () => ({}), restore: async () => ({ staged: true as const, name: '' }), verify: async () => ({}), fileBase64: async () => '', remove: async () => undefined };
const containerSettings = new MiniRouter();
containerSettings.get('/', (_rq, rs) => { rs.json({ success: true, data: { shopName: 'محل' } }); });

const build = (p?: SafetyCopyPort) => {
  const api = new MiniRouter();
  api.use('/settings', createAndroidBackupRouter(stub as never, containerSettings, p) as never);
  api.use(createErrorHandler({ error: () => undefined }) as never);
  return api;
};
const api = build(port);

let r = await dispatch(api, 'GET', '/settings/safety-copies', undefined, H);
const listed = (r.body as { data: Array<{ name: string; size: number }> }).data;
check('GET /safety-copies lists the copies with their size', r.status === 200 && listed[0]?.name === NAME && listed[0]?.size === 4096);

r = await dispatch(api, 'POST', '/settings/safety-copies/restore', { name: NAME, confirm: true }, H);
check('POST /safety-copies/restore calls the port and answers restored', r.status === 200 && (r.body as { data: { restored: boolean; bytes: number } }).data.restored === true && calls.includes(`restore:${NAME}`));

r = await dispatch(api, 'POST', '/settings/safety-copies/restore', { name: '../../etc/passwd' }, H);
check('a name that is not a safety copy is refused', r.status === 422);
r = await dispatch(api, 'POST', '/settings/safety-copies/restore', {}, H);
check('a missing name is refused', r.status === 422);

const bare = build(undefined);
r = await dispatch(bare, 'GET', '/settings/safety-copies', undefined, H);
check('without the port the list is empty (never an error)', r.status === 200 && (r.body as { data: unknown[] }).data.length === 0);
r = await dispatch(bare, 'POST', '/settings/safety-copies/restore', { name: NAME }, H);
check('without the port the restore is refused with the app wording', r.status === 422 && JSON.stringify(r.body).includes('غير متاح'));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
