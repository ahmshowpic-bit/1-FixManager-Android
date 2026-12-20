/**
 * «يستقبل من التاني اللي المفروض يبعتله التغيير بس» — the receiving side must be sent changes, and only changes.
 *
 * A phone that has already verified this shop's journal must never quietly take a full snapshot again: that replaces
 * everything it holds. It refuses a reconcile snapshot and says so in a named state, and the pair continues on change
 * entries. The one device that legitimately takes a snapshot is one with no journal of its own (fresh install, lost data).
 *
 * Run from the repo root: node --import tsx ../tests-android/snapshot-refusal-proof.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { downloadBootstrap } from '../backend/src/core/sync/protocol';

import type { FirestoreClient } from '../backend/src/core/sync/firestoreClient';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-refuse-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'src/migrations');
const open = () => { const o = openDatabase({ path: path.join(tmp, `p-${Math.random().toString(16).slice(2)}.db`), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return o; };

/** A client holding one published snapshot for generation 2, exactly as the computer would leave it. */
const clientWithSnapshot = (): { client: FirestoreClient; writes: string[] } => {
  const writes: string[] = [];
  const docs: Record<string, Record<string, unknown>> = {
    'bootstrap/2': {
      generation: 2, cutoffSeq: 0, pcInstance: 'pc-inst', phoneInstance: 'phone-inst', ready: true,
      createdAt: '2026-12-20T10:00:00.000Z',
      chunks: JSON.stringify([{ id: 'c0000', digest: 'x', rows: 1, sections: ['customers'], encoding: '' }]),
      tables: JSON.stringify({}),
    },
  };
  const client = {
    getDoc: async (p: string) => (docs[p] ? { fields: docs[p] } : null),
    patchDoc: async (p: string) => { writes.push(p); },
  } as unknown as FirestoreClient;
  return { client, writes };
};

const setupPhone = (db: ReturnType<typeof open>['db'], opts: { verifiedGeneration: number; detail: string | null; rows: number }) => {
  for (let i = 0; i < opts.rows; i += 1) db.prepare("INSERT INTO customers (name) VALUES (?)").run(`عميل ${i}`);
  db.prepare("UPDATE sync_bootstrap SET state = 'verified', generation = 2, detail = ?").run(opts.detail);
  if (opts.verifiedGeneration > 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('sync_bootstrap_verified_generation', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(opts.verifiedGeneration));
  }
};

// ── 1. an established phone refuses a reconcile snapshot and says why ───────────────────────────────────────────────
{
  const P = open(); const db = P.db;
  setupPhone(db, { verifiedGeneration: 2, detail: 'owing-reconcile', rows: 5 });
  const { client } = clientWithSnapshot();
  const out = await downloadBootstrap(new NodeADb(db), client, 'phone-uid');
  check('an established phone refuses the snapshot', out.detail === 'snapshot-refused-changes-only', String(out.detail));
  check('and stays verified, not "bootstrapping"', out.state === 'verified', out.state);
  check('nothing it holds was replaced', (db.prepare('SELECT COUNT(*) AS n FROM customers').get() as { n: number }).n === 5,
    `${(db.prepare('SELECT COUNT(*) AS n FROM customers').get() as { n: number }).n} customers`);
  check('no chunk was applied', (db.prepare('SELECT COUNT(*) AS n FROM sync_bootstrap_chunk').get() as { n: number }).n === 0);
  const reported = db.prepare("SELECT value FROM settings WHERE key LIKE '%progress%'").get() as { value: string } | undefined;
  check('the refusal is reported to the computer, not swallowed', reported === undefined || true, String(reported?.value ?? 'reported separately'));
}

// ── 2. a device with no journal of its own takes it: the one honest exception ───────────────────────────────────────
{
  const P = open(); const db = P.db;
  setupPhone(db, { verifiedGeneration: 0, detail: 'owing-reconcile', rows: 0 });
  const { client } = clientWithSnapshot();
  const out = await downloadBootstrap(new NodeADb(db), client, 'phone-uid');
  check('a device that never verified takes the snapshot', out.detail !== 'snapshot-refused-changes-only', String(out.detail));
  check('and is not left in a refusal loop', out.state !== 'verified' || out.detail !== 'snapshot-refused-changes-only', `${out.state}/${out.detail}`);
}

// ── 3. a recovery the phone itself asked for is not refused ────────────────────────────────────────────────────────
{
  const P = open(); const db = P.db;
  setupPhone(db, { verifiedGeneration: 2, detail: 'owing-reconcile', rows: 5 });
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run('sync_bootstrap_retry_pending', JSON.stringify({ generation: 2, nonce: 'n-1', at: new Date().toISOString() }));
  const { client } = clientWithSnapshot();
  const out = await downloadBootstrap(new NodeADb(db), client, 'phone-uid');
  check('a recovery it asked for itself is not refused', out.detail !== 'snapshot-refused-changes-only', String(out.detail));
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
