import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { createServer } from 'node:http';
import { newRouter } from '../backend/src/core/http/routerFactory';
import { createApp } from '../backend/src/app';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { migrateAsync, parseMigrationFile } from '../backend/src/core/database/migrator.async';
import { PhotosService, addPhotoRoutes } from '../backend/src/modules/devices/photos';

let failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(ok ? 'PASS' : 'FAIL', name, ok ? '' : JSON.stringify(detail));
  if (!ok) failed++;
};
const raw = new Database(':memory:');
const db = new NodeADb(raw);
const migrationDir = path.join(import.meta.dirname, '../backend/src/migrations');
const files = await Promise.all(fs.readdirSync(migrationDir).filter((f) => /^\d{3,}_.*\.sql$/.test(f)).sort().map(async (file) => parseMigrationFile(file, fs.readFileSync(path.join(migrationDir, file), 'utf8'))));
await migrateAsync({ db, files, capabilities: { fts5: true, fts5Trigram: true } });
raw.prepare("INSERT INTO customers (name) VALUES ('Photo proof')").run();
const customerId = (raw.prepare('SELECT id FROM customers').get() as { id: number }).id;
const deliveredAt = new Date(Date.now() - 40 * 86_400_000).toISOString();
const insertRepair = raw.prepare(`INSERT INTO repairs
  (id, repair_number, device_code, customer_id, labor_cost, total, status, delivered_at, code_prefix, code_number)
  VALUES (?, ?, ?, ?, 0, 0, 'delivered', ?, ?, 196)`);
const mbRepairId = 9007199254740993n;
const pcRepairId = 9007199254740994n;
insertRepair.run(mbRepairId, 9001, 'DV-9001', customerId, deliveredAt, 'MB');
insertRepair.run(pcRepairId, 9002, 'DV-9002', customerId, deliveredAt, 'PC');
// Start the photo table's SQLite sequence just above JS's safe integer range, so route responses and adjacent IDs are tested too.
raw.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('repair_photos', ?)").run(9007199254740992n);

const router = newRouter();
addPhotoRoutes(router, new PhotosService(db));
const app = createApp({ routers: { '/repairs': router } });
const server = createServer(app);
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
if (!address || typeof address === 'string') throw new Error('test server did not bind');
const base = `http://127.0.0.1:${address.port}/api/repairs`;
async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`${base}${route}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, json: await response.json() as any };
}

try {
  const mbName = 'p-c-MB-0196-1798139732120-0.jpg';
  const pcName = 'p-c-PC-0196-1798139732120-0.jpg';
  const mbAdd = await call('POST', '/by-code/MB-0196/photos', { fileName: mbName });
  const pcAdd = await call('POST', '/by-code/PC-0196/photos', { fileName: pcName });
  check('real route: add by full code succeeds for MB-0196 and PC-0196', mbAdd.status === 200 && pcAdd.status === 200, { mb: mbAdd, pc: pcAdd });
  check('real SQLite: the two codes resolve to adjacent large repair IDs without JS rounding', raw.prepare('SELECT CAST(id AS TEXT) AS id, code_prefix, code_number FROM repairs WHERE id IN (?, ?) ORDER BY id').all(mbRepairId, pcRepairId).map((r: any) => r.id).join(',') === `${mbRepairId},${pcRepairId}`);
  check('real route: large photo IDs are serialized as exact strings', mbAdd.json.data?.id === '9007199254740993' && pcAdd.json.data?.id === '9007199254740994', { mb: mbAdd.json.data, pc: pcAdd.json.data });
  check('real route: large repair IDs are serialized as exact strings', mbAdd.json.data?.repairId === mbRepairId.toString() && pcAdd.json.data?.repairId === pcRepairId.toString(), { mb: mbAdd.json.data, pc: pcAdd.json.data });

  const mbList = await call('GET', '/by-code/MB-0196/photos');
  const pcList = await call('GET', '/by-code/PC-0196/photos');
  check('real route: list by MB code returns only MB photo', mbList.status === 200 && mbList.json.data.length === 1 && mbList.json.data[0].fileName === mbName, mbList);
  check('real route: list by PC code returns only PC photo', pcList.status === 200 && pcList.json.data.length === 1 && pcList.json.data[0].fileName === pcName, pcList);
  check('real route: route read preserves exact adjacent 64-bit photo IDs', mbList.json.data[0].id === '9007199254740993' && pcList.json.data[0].id === '9007199254740994', { mb: mbList.json.data, pc: pcList.json.data });

  const expired = await call('GET', '/photos/expired');
  check('real housekeeping route: both old delivered rows are candidates before cleanup', expired.status === 200 && expired.json.data.length === 2 && expired.json.data.some((p: any) => p.fileName === mbName) && expired.json.data.some((p: any) => p.fileName === pcName), expired);
  const removed = await call('DELETE', `/photos/by-file-name/${encodeURIComponent(mbName)}`);
  const pcAfter = await call('GET', '/by-code/PC-0196/photos');
  const allAfter = await call('GET', '/photos/all');
  check('real cleanup delete: removes exactly the requested MB filename', removed.status === 200 && removed.json.data.removed === 1, removed);
  check('real cleanup delete: leaves neighboring PC photo despite adjacent large row IDs', pcAfter.status === 200 && pcAfter.json.data.length === 1 && pcAfter.json.data[0].fileName === pcName && pcAfter.json.data[0].id === '9007199254740994', pcAfter);
  check('real cleanup delete: MB file row gone and PC row preserved', allAfter.json.data.length === 1 && allAfter.json.data[0].fileName === pcName, allAfter);
  check('real cleanup delete: repair photo_count updated on each row correctly', raw.prepare('SELECT CAST(id AS TEXT) AS id, photo_count FROM repairs WHERE id IN (?, ?) ORDER BY id').all(mbRepairId, pcRepairId).map((r: any) => `${r.id}:${r.photo_count}`).join(',') === `${mbRepairId}:0,${pcRepairId}:1`);

  const ambiguousName = 'p-c196-1798139732121-0.jpg';
  const ambiguous = await call('POST', '/by-legacy-number/196/photos', { fileName: ambiguousName });
  check('legacy repair: ambiguous c196 filename target is rejected with conflict', ambiguous.status === 409, ambiguous);
  const mbAfterAmbiguous = await call('GET', '/by-code/MB-0196/photos');
  const pcAfterAmbiguous = await call('GET', '/by-code/PC-0196/photos');
  check('legacy repair: ambiguous add did not attach to either prefix', mbAfterAmbiguous.json.data.length === 0 && pcAfterAmbiguous.json.data.length === 1, { mb: mbAfterAmbiguous, pc: pcAfterAmbiguous });
} finally {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  raw.close();
}
console.log(failed ? '\nFAILED' : '\nall passed');
process.exit(failed ? 1 : 0);
