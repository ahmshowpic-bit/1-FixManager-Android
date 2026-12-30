// Run: node --experimental-strip-types tests-android/section-refetch-proof.ts (via scripts-android/test-sync.mjs)
//
// A section that does not match the manifest is RE-FETCHED by name. Only its staged rows and the chunk records that carry
// it are dropped; the rest of the batch stays staged and live data is never touched.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { refetchSection } from '../backend/src/core/sync/protocol';

// The migrations live beside this file, not beside the runner's working directory: the gate runs every proof with
// cwd=backend, and resolving from cwd sent these proofs looking for backend/backend/src/migrations.
const here = path.dirname(new URL(import.meta.url).pathname);
const MIGRATIONS = path.join(here, '../backend/src/migrations');

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'refetch-a-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const opened = openDatabase({ path: path.join(tmp, 'shop.db'), key: crypto.randomBytes(32) });
migrate({ db: opened.db, dir: MIGRATIONS, capabilities: caps });
const db = new NodeADb(opened.db);
const raw = opened.db;

const customerId = Number(raw.prepare("INSERT INTO customers (name, phone) VALUES ('عميل','')").run().lastInsertRowid);
raw.prepare(`INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total,
  status, received_at) VALUES (6,'DV-0006',6,?,'x689','شاشة',1000,1000,'ready','2026-12-29T10:00:00.000Z')`).run(customerId);
const gen = 11;
for (const id of ['c-repairs', 'c-customers']) raw.prepare('INSERT INTO sync_bootstrap_chunk (generation, chunk_id) VALUES (?, ?)').run(gen, id);
raw.prepare("INSERT INTO sync_bootstrap_stage (generation, tbl, uid, row) VALUES (?, ?, ?, ?)").run(gen, "repairs", "u1", JSON.stringify({ id: 1 }));
raw.prepare("INSERT INTO sync_bootstrap_stage (generation, tbl, uid, row) VALUES (?, ?, ?, ?)").run(gen, "customers", "u2", JSON.stringify({ id: 1 }));
const manifest = {
  generation: gen, cutoffSeq: 1, pcInstance: 'pc', phoneInstance: 'ph', ready: true, createdAt: '2026-12-29T09:00:00.000Z',
  chunks: [
    { id: 'c-repairs', digest: 'x', encoding: 'identity', rows: 1, sections: ['repairs'] },
    { id: 'c-customers', digest: 'y', encoding: 'identity', rows: 1, sections: ['customers'] },
  ],
  tables: {},
} as never;

check('the mismatched section is re-fetched', await refetchSection(db, gen, manifest, 'repairs'));
const chunks = (await db.all<{ chunk_id: string }>('SELECT chunk_id FROM sync_bootstrap_chunk WHERE generation = ?', gen)).map((r) => r.chunk_id);
check('only the chunk carrying that section is dropped', chunks.length === 1 && chunks[0] === 'c-customers', chunks.join(','));
const staged = (await db.all<{ tbl: string }>('SELECT tbl FROM sync_bootstrap_stage WHERE generation = ?', gen)).map((r) => r.tbl);
check('only that section’s staged rows are dropped', staged.length === 1 && staged[0] === 'customers', staged.join(','));
check('live data is untouched', (await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM repairs WHERE device_code = 'DV-0006'"))!.n === 1);
await refetchSection(db, gen, manifest, 'repairs');
check('a section that keeps failing stops after two attempts', (await refetchSection(db, gen, manifest, 'repairs')) === false);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
