/** DEV proof: the real container over MiniRouter+dispatch (no HTTP server), same behavior as Express. */
import crypto from 'node:crypto';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { buildContainer } from '../container';
import { openDatabase } from '../core/database/connection';
import { migrate } from '../core/database/migrator';
import { NodeADb } from '../core/database/adb-node';
import { sessionTokenGuard } from '../core/middleware/auth';
import { createErrorHandler, notFoundHandler } from '../core/errors/errorHandler';
import { MiniRouter, dispatch } from '../bridge/miniexpress';
import { seedItems, seedRepairs } from './seed';

const token = 'dev-session-token-0123456789';
const dataDir = path.join(os.tmpdir(), 'bridge-proof');
fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
const key = crypto.randomBytes(32);

const database = openDatabase({ path: path.join(dataDir, 'shop.db'), key });
migrate({ db: database.db, dir: path.join(process.cwd(), 'src/migrations'), capabilities: database.capabilities });
const adb = new NodeADb(database.db);
const c = buildContainer({ db: adb, capabilities: database.capabilities });
await seedItems(c, adb, database.capabilities);
await seedRepairs(c);

const api = new MiniRouter();
api.use(sessionTokenGuard(token) as never);
for (const [prefix, router] of Object.entries(c.routers)) api.use(prefix, router as never);
api.use(notFoundHandler as never);
const app = new MiniRouter();
app.use('/api', api);
app.use(createErrorHandler({ error: (o, m) => console.error('ERR', m, o) }) as never);

const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
let pass = 0, fail = 0;
async function check(name: string, method: string, path: string, body: unknown, expect: (r: { status: number; body: any }) => boolean, hdrs: Record<string, string> = auth) {
  const r = await dispatch(app, method, path, body, hdrs);
  const okRes = expect(r);
  console.log(`${okRes ? 'PASS' : 'FAIL'} ${name} [${r.status}] ${JSON.stringify(r.body).slice(0, 140)}`);
  okRes ? pass++ : fail++;
}
const ok = (s = 200) => (r: any) => r.status === s && r.body?.success === true;

await check('no token -> 401', 'GET', '/api/settings', undefined, (r) => r.status === 401 && r.body.success === false, {});
await check('settings', 'GET', '/api/settings', undefined, ok());
await check('dashboard', 'GET', '/api/dashboard', undefined, ok());
await check('repairs list', 'GET', '/api/repairs?page=1&pageSize=3', undefined, (r) => ok()(r) && r.body.data.length === 3);
await check('repair details', 'GET', '/api/repairs/1', undefined, (r) => ok()(r) && r.body.data.repair.deviceCode === 'DV-0001');
await check('by code', 'GET', '/api/repairs/by-code/DV-0002', undefined, ok());
await check('create repair', 'POST', '/api/repairs', { customer: { name: 'اختبار بريدج', phone: '01000000001' }, deviceType: 'موبايل', deviceModel: 'B1', problem: 'x', parts: [], laborCost: 7000, discount: 0, paidNow: 7000, notes: null }, (r) => r.status === 201 && r.body.success);
await check('validation 422', 'POST', '/api/repairs', { deviceType: 'موبايل' }, (r) => r.status === 422 && r.body.error.code === 'VALIDATION_ERROR');
await check('not found 404', 'GET', '/api/nope', undefined, (r) => r.status === 404);
await check('treasury summary', 'GET', '/api/treasury/summary', undefined, (r) => ok()(r) && typeof r.body.data.capital.balance === 'number');
await check('customers search', 'GET', '/api/customers?q=أحمد&page=1&pageSize=5', undefined, ok());
await check('inventory search', 'GET', '/api/inventory/items/search?q=a12', undefined, (r) => ok()(r) && r.body.data.length > 0);
await check('reports summary', 'GET', '/api/reports/summary?period=month', undefined, ok());
await check('pay repair (tx)', 'POST', '/api/repairs/3/payments', { amount: 5000, note: null }, (r) => r.status === 201 || r.status === 200);
await check('staff activity log', 'GET', '/api/settings/staff/activity?limit=50', undefined, ok());
await check('shift summary', 'GET', '/api/settings/shift-summary', undefined, ok());
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
