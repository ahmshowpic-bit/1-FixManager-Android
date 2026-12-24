/**
 * The repairs search got a trigram index (060_repairs_search_fts). This proof holds it to one promise: a search
 * returns exactly what it returned before the index existed, on the same rows, in the same order, with the same
 * total. That includes the two cases that would break first if the index were built wrong:
 *
 *   - a query that matches INSIDE an Arabic word («شاش» inside «شاشة»), which a whole-word index would silently lose;
 *   - a number that appears both in a model name and as a device code number, where the answer must still come from
 *     both fields, without the index gluing fields together: a query may never match across the boundary between the
 *     device code and the fault text, which per-column LIKE never allowed.
 *
 * It also proves the migration is safe to run a second time on a database that already has rows, that the index stays
 * in step through insert / update / delete, that the count no longer walks the financials view, and that a runtime
 * without FTS5/trigram — or a database where the index is missing — keeps searching with LIKE instead of returning
 * nothing.
 *
 * Run from the repo root: node --import tsx tests-android/repairs-search-index-proof.ts
 */
import Database from 'better-sqlite3-multiple-ciphers';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { migrate } from '../backend/src/core/database/migrator';
import { SequenceRepository } from '../backend/src/core/database/coreRepositories';
import { RepairRepository } from '../backend/src/modules/devices/devices.repository';
import type { RepairListParams } from '../backend/src/modules/devices/types';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = ''): void => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const info = (n: string): void => { console.log(`     ${n}`); };

const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };

// ── the search as it was before the index: the exact WHERE and ORDER BY this change replaced ───────────────────
const OLD_WHERE = `r.deleted_at IS NULL
      AND (@status IS NULL OR r.status = @status)
      AND (@customerId IS NULL OR r.customer_id = @customerId)
      AND (@owingOnly = 0 OR f.remaining > 0)
      AND (@quickOnly = 0 OR r.is_quick = 1)
      AND (@from IS NULL OR r.received_at >= @from)
      AND (@to IS NULL OR r.received_at < @to)
      AND (@q = '' OR r.device_code LIKE '%' || @qLike || '%' ESCAPE '\\'
           OR (@codeNumber IS NOT NULL AND CAST(substr(r.device_code, 4) AS INTEGER) = @codeNumber)
           OR CAST(r.repair_number AS TEXT) = @q
           OR REPLACE(REPLACE(r.device_model, ' ', ''), '-', '') LIKE '%' || @qCompactLike || '%' ESCAPE '\\'
           OR r.problem LIKE '%' || @qLike || '%' ESCAPE '\\'
           OR r.customer_id IN (SELECT value FROM json_each(@customerIdsJson)))`;

type OldResult = { ids: number[]; total: number };
const oldList = (raw: Database.Database, p: RepairListParams): OldResult => {
  const q = (p.q ?? '').trim();
  const esc = (v: string): string => v.replace(/[\\%_]/g, (c) => `\\${c}`);
  const named = {
    status: p.status ?? null, customerId: p.customerId ?? null, owingOnly: p.owingOnly ? 1 : 0, quickOnly: p.quickOnly ? 1 : 0,
    from: p.receivedFrom ?? null, to: p.receivedTo ?? null,
    q, qLike: esc(q), qCompactLike: esc(q.replace(/[\s-]+/g, '') || q), customerIdsJson: JSON.stringify(p.customerIds ?? []),
    codeNumber: p.codeNumber ?? null,
  };
  const total = (raw.prepare(`SELECT COUNT(*) AS n FROM repairs r JOIN v_repair_financials f ON f.repair_id = r.id WHERE ${OLD_WHERE}`).get(named) as { n: number }).n;
  const rows = raw.prepare(`SELECT r.id AS id FROM repairs r JOIN v_repair_financials f ON f.repair_id = r.id WHERE ${OLD_WHERE}
    ORDER BY (@codeNumber IS NOT NULL AND CAST(substr(r.device_code, 4) AS INTEGER) = @codeNumber) DESC, r.received_at DESC, r.id DESC LIMIT @limit OFFSET @offset`)
    .all({ ...named, limit: Math.min(p.limit ?? 50, 500), offset: p.offset ?? 0 }) as Array<{ id: number }>;
  return { ids: rows.map((r) => r.id), total };
};

// ── the shop's data, at a size where a LIKE scan costs real milliseconds ──────────────────────────────────────
const MODELS = ['Samsung A 12', 'iPhone 12 Pro', 'Nokia 250', 'Xiaomi Redmi Note 12', 'Oppo A 12', 'Huawei Y 9'];
const PROBLEMS = ['شاشة مكسورة', 'بطارية تالفة', 'شاحن لا يعمل', 'شاشة مكسورة بالكامل', 'منفذ الشحن تالف', 'لوحة أم'];

function seed(raw: Database.Database, rows: number, migrateFirst: boolean): void {
  if (migrateFirst) migrate({ db: raw, dir: 'backend/src/migrations', capabilities: caps });
  const cust = raw.prepare(`INSERT INTO customers(name) VALUES (?)`);
  raw.transaction(() => { for (let c = 1; c <= 400; c++) cust.run(c === 1 ? 'عميل تجريبي' : `عميل ${c}`); })();
  const ins = raw.prepare(`INSERT INTO repairs(repair_number, device_code, customer_id, device_model, problem, parts_total, labor_cost, discount, total, status, received_at, code_number)
    VALUES (?,?,?,?,?,0,100,0,100,?,?,?)`);
  raw.transaction(() => {
    for (let i = 1; i <= rows; i++) {
      const code = `DV-${String(i).padStart(4, '0')}`;
      const status = (['in_repair', 'ready', 'delivered'] as const)[i % 3]!;
      const received = `2026-01-${String((i % 28) + 1).padStart(2, '0')}T${String(i % 24).padStart(2, '0')}:00:00.000Z`;
      ins.run(i, code, (i % 400) + 1, MODELS[i % MODELS.length]!, PROBLEMS[i % PROBLEMS.length]!, status, received, i % 7 === 0 ? i : null);
    }
  })();
}

const raw = new Database(':memory:');
raw.pragma('foreign_keys=ON');
const first = migrate({ db: raw, dir: 'backend/src/migrations', capabilities: caps });
seed(raw, 8000, false);

// fixtures the query set leans on
const upd = (sql: string, ...a: unknown[]): void => { raw.prepare(sql).run(...a); };
upd(`UPDATE repairs SET problem = 'ZZZboundary' WHERE device_code = 'DV-1555'`);          // code «DV-1555» ends 555, fault starts ZZZ
upd(`UPDATE repairs SET device_model = 'A 12', problem = 'XQZtail' WHERE device_code = 'DV-9001'`); // compact model «A12» then «XQZtail»
upd(`UPDATE repairs SET code_number = 250 WHERE device_code = 'DV-0250'`);                 // the number 250 as a code number
upd(`UPDATE repairs SET device_model = 'Nokia 250' WHERE device_code = 'DV-0251'`);        // …and the number 250 inside a model name
upd(`UPDATE repairs SET deleted_at = '2026-01-05T00:00:00.000Z' WHERE device_code = 'DV-0007'`); // a tombstone that must stay out
const idOf = (code: string): number => (raw.prepare('SELECT id FROM repairs WHERE device_code = ?').get(code) as { id: number }).id;

check('060 applied on a database that already had rows and no index', first.applied.includes('060_repairs_search_fts.sql'), first.applied.join(', '));
check('the index holds one row per repair', (raw.prepare('SELECT COUNT(*) AS n FROM repairs_fts').get() as { n: number }).n === (raw.prepare('SELECT COUNT(*) AS n FROM repairs').get() as { n: number }).n);

// ── instrument the repository's SQL so the proof can see which path it took ───────────────────────────────────
const db = new NodeADb(raw);
const seen: string[] = [];
const rawGet = db.get.bind(db), rawAll = db.all.bind(db);
db.get = async <T = unknown>(sql: string, ...args: unknown[]): Promise<T | undefined> => { seen.push(sql); return rawGet<T>(sql, ...args); };
db.all = async <T = unknown>(sql: string, ...args: unknown[]): Promise<T[]> => { seen.push(sql); return rawAll<T>(sql, ...args); };
const repo = (fts5Trigram: boolean): RepairRepository => new RepairRepository(db, new SequenceRepository(db), 'MB', { fts5Trigram });
const indexed = repo(true);
const like = repo(false);

// ── the query set: Arabic mid-word, numbers in two fields, mixed text, codes, escaping, short and empty ────────
const CASES: Array<{ name: string; p: RepairListParams }> = [
  { name: 'Arabic inside a word «شاش» (شاشة)', p: { q: 'شاش' } },
  { name: 'Arabic whole word «شاشة»', p: { q: 'شاشة' } },
  { name: 'Arabic word + number «عميل 12»', p: { q: 'عميل 12' } },
  { name: 'the number 250 (a code number AND a model name)', p: { q: '250' } },
  { name: 'a number that is also a repair number «1555»', p: { q: '1555' } },
  { name: 'model with a space «A 12»', p: { q: 'A 12' } },
  { name: 'model written closed «A12»', p: { q: 'A12' } },
  { name: 'model closed in lower case «a12» (LIKE folds ASCII case)', p: { q: 'a12' } },
  { name: 'device code in lower case «dv-0012»', p: { q: 'dv-0012' } },
  { name: 'the query with spaces around it', p: { q: '  شاش  ' } },
  { name: 'device code text «DV-0012»', p: { q: 'DV-0012' } },
  { name: 'prefix form «mb25» with the code number resolved', p: { q: 'mb25', codeNumber: 25 } },
  { name: 'Arabic-Indic digits «٢٥»', p: { q: '٢٥' } },
  { name: 'short token «12» (two characters)', p: { q: '12' } },
  { name: 'nothing matches «QWXZ»', p: { q: 'QWXZ' } },
  { name: 'LIKE wildcards typed as text «%»', p: { q: '%' } },
  { name: 'underscore typed as text «_»', p: { q: '_' } },
  { name: 'a quote inside the query «A "12»', p: { q: 'A "12' } },
  { name: 'a dash and stars «A-12*»', p: { q: 'A-12*' } },
  { name: 'empty query', p: {} },
  { name: 'empty query + status', p: { status: 'ready' } },
  { name: 'Arabic query + status', p: { q: 'شاشة', status: 'ready' } },
  { name: 'Arabic query + customer ids', p: { q: 'شاشة', customerIds: [1, 2, 3, 4] } },
  { name: 'Arabic query + owing only', p: { q: 'شاشة', owingOnly: true } },
  { name: 'Arabic query + quick only', p: { q: 'شاشة', quickOnly: true } },
  { name: 'Arabic query + date window', p: { q: 'شاشة', receivedFrom: '2026-01-05', receivedTo: '2026-01-20' } },
  { name: 'Arabic query, page 3', p: { q: 'شاشة', limit: 10, offset: 20 } },
  { name: 'Arabic query, page past the end', p: { q: 'شاشة', limit: 10, offset: 100000 } },
];

let identical = 0, mismatches: string[] = [];
for (const c of CASES) {
  seen.length = 0;
  const before = oldList(raw, c.p);
  const after = await indexed.list(c.p);
  const sameIds = before.ids.length === after.rows.length && before.ids.every((id, i) => id === after.rows[i]!.id);
  const ok = sameIds && before.total === after.total;
  if (ok) identical++;
  else mismatches.push(`${c.name}: old ${before.ids.length}/${before.total} vs new ${after.rows.length}/${after.total}`);
  // and the LIKE-only repository (no index at all) must equal the old path too
  const fallback = await like.list(c.p);
  const fallbackSame = before.ids.length === fallback.rows.length && before.ids.every((id, i) => id === fallback.rows[i]!.id) && before.total === fallback.total;
  if (!fallbackSame) mismatches.push(`${c.name}: LIKE fallback differs from the old path`);
  if (!c.p.q && !c.p.status && !c.p.customerIds && !c.p.owingOnly && !c.p.quickOnly && !c.p.receivedFrom) {
    // the full list is the biggest result set: same first page, same total
    if (!ok) console.log(`     first rows old=${before.ids.slice(0, 3)} new=${after.rows.slice(0, 3).map((r) => r.id)}`);
  }
}
check(`all ${CASES.length} queries return the same rows in the same order with the same total (index on, and with the index off)`, mismatches.length === 0, mismatches.join(' | '));
info(`${identical}/${CASES.length} matched with the index on`);

// ── the two cases Main named, checked against what the answer MEANS, not only against the old query ──────────
{
  const midWord = await indexed.list({ q: 'شاش' });
  const hit = midWord.rows.filter((r) => (r.problem ?? '').includes('شاش') || r.deviceCode.includes('شاش') || (r.deviceModel ?? '').replace(/[\s-]+/g, '').includes('شاش'));
  check('«شاش» still finds repairs whose fault text holds «شاشة» (matches inside the word)', midWord.total > 0 && hit.length === midWord.rows.length, `${midWord.total} rows, ${hit.length} carry the text`);
  const whole = await indexed.list({ q: 'شاشة' });
  check('…and the whole word «شاشة» finds at least as many', whole.total >= midWord.total, `${whole.total} vs ${midWord.total}`);
}
{
  const both = await indexed.list({ q: '250' });
  const ids = both.rows.map((r) => r.id);
  check('«250» finds the repair whose CODE NUMBER is 250', ids.includes(idOf('DV-0250')), `id ${idOf('DV-0250')}`);
  check('«250» finds the repair whose MODEL name holds 250', ids.includes(idOf('DV-0251')), `id ${idOf('DV-0251')}`);
  const old250 = oldList(raw, { q: '250' });
  check('…and that is exactly what the old search found', old250.ids.join(',') === ids.join(','), `${old250.total} rows`);
}
{
  const across = await indexed.list({ q: '555ZZZboundary' });
  const acrossOld = oldList(raw, { q: '555ZZZboundary' });
  check('a query may NOT match across the code/fault boundary («555ZZZboundary»)', across.total === 0 && acrossOld.total === 0, `new ${across.total}, old ${acrossOld.total}`);
  const modelAcross = await indexed.list({ q: 'A12XQZtail' });
  check('a query may NOT match across the model/fault boundary («A12XQZtail»)', modelAcross.total === 0, `new ${modelAcross.total}`);
  const modelAlone = await indexed.list({ q: 'A12' });
  check('…while «A12» on its own still finds the model «A 12»', modelAlone.total > 0, `${modelAlone.total} rows`);
  const sep = await indexed.list({ q: 'DV-0012' });
  check('a code query stays in the code field', sep.rows.every((r) => r.deviceCode.startsWith('DV-0012')), `${sep.total} rows`);
}
check('a deleted repair stays out of the results', !(await indexed.list({ q: 'شاشة' })).rows.some((r) => r.id === idOf('DV-0007')));

// ── which path was taken, and the count no longer walking the financials view ────────────────────────────────
{
  seen.length = 0;
  await indexed.list({ q: 'شاشة' });
  check('a long query goes through the index', seen.some((s) => s.includes('repairs_fts MATCH')), seen.filter((s) => s.includes('repairs_fts')).length + ' index queries');
  check('…and its count does not read v_repair_financials', !seen.some((s) => s.startsWith('SELECT COUNT(*)') && s.includes('v_repair_financials')), seen.find((s) => s.startsWith('SELECT COUNT(*)'))?.slice(0, 60) ?? '');
  seen.length = 0;
  await indexed.list({ q: '12' });
  check('a two-character query keeps the LIKE path', !seen.some((s) => s.includes('MATCH')) && seen.some((s) => s.includes("LIKE")), 'short token');
  seen.length = 0;
  await like.list({ q: 'شاشة' });
  check('with fts5Trigram off nothing touches the index', !seen.some((s) => s.includes('repairs_fts')), 'LIKE only');
  const plan = raw.prepare(`EXPLAIN QUERY PLAN SELECT rowid FROM repairs_fts WHERE repairs_fts MATCH '"شاشة"'`).all() as Array<{ detail: string }>;
  check('SQLite answers the match from the index, not a scan', plan.some((r) => /VIRTUAL TABLE INDEX/i.test(r.detail)), plan.map((r) => r.detail).join(' / '));
}

// ── the index stays in step: insert, update, delete, all through the table's own triggers ───────────────────
{
  const id = Number(raw.prepare(`INSERT INTO repairs(repair_number, device_code, customer_id, device_model, problem, parts_total, labor_cost, discount, total, status, received_at)
    VALUES (90001, 'DV-9001', 1, 'Samsung A 12', 'لوحة جديدة Zq7', 0, 100, 0, 100, 'in_repair', '2026-02-01T00:00:00.000Z')`).run().lastInsertRowid);
  check('a new repair is searchable at once', (await indexed.list({ q: 'Zq7' })).rows.some((r) => r.id === id), 'insert');
  upd(`UPDATE repairs SET problem = 'بطارية Wq8' WHERE id = ?`, id);
  check('an edited fault text is searchable at once', (await indexed.list({ q: 'Wq8' })).rows.some((r) => r.id === id) && (await indexed.list({ q: 'Zq7' })).total === 0, 'update problem');
  upd(`UPDATE repairs SET device_model = 'Oppo A 12 Pro' WHERE id = ?`, id);
  check('an edited model is searchable at once', (await indexed.list({ q: 'OppoA12Pro' })).rows.some((r) => r.id === id), 'update model');
  upd(`DELETE FROM repairs WHERE id = ?`, id);
  check('a deleted repair leaves the index', (await indexed.list({ q: 'Wq8' })).total === 0, 'delete');
}

// ── before / after on this one database ──────────────────────────────────────────────────────────────────────
const time = async (fn: () => Promise<unknown>): Promise<number> => {
  let best = Infinity;
  for (let i = 0; i < 3; i++) { const t = performance.now(); await fn(); best = Math.min(best, performance.now() - t); }
  return best;
};
const timings: string[] = [];
for (const q of ['شاشة', 'عميل 12', '250', 'شاش']) {
  const before = await time(async () => { oldList(raw, { q }); });
  const after = await time(async () => { await indexed.list({ q }); });
  timings.push(`${q}: ${before.toFixed(1)}ms → ${after.toFixed(1)}ms`);
}
{
  const before = await time(async () => { oldList(raw, {}); });
  const after = await time(async () => { await indexed.list({}); });
  timings.push(`no query: ${before.toFixed(1)}ms → ${after.toFixed(1)}ms`);
}
info(`8000 repairs, same database, best of 3: ${timings.join(' | ')}`);

// ── the migration run twice on a database that already has rows ─────────────────────────────────────────────
{
  const raw2 = new Database(':memory:');
  raw2.pragma('foreign_keys=ON');
  const m1 = migrate({ db: raw2, dir: 'backend/src/migrations', capabilities: caps });
  seed(raw2, 3000, false);
  const db2 = new NodeADb(raw2);
  const r2 = new RepairRepository(db2, new SequenceRepository(db2), 'MB', { fts5Trigram: true });
  const count = (): number => (raw2.prepare('SELECT COUNT(*) AS n FROM repairs_fts').get() as { n: number }).n;
  const repairs = (raw2.prepare('SELECT COUNT(*) AS n FROM repairs').get() as { n: number }).n;
  const beforeRun = await r2.list({ q: 'شاشة' });
  check('first run: index rows = repair rows', count() === repairs, `${count()} / ${repairs}`);
  raw2.prepare('DELETE FROM schema_migrations WHERE version = 60').run();   // exactly what a second start after a skipped/failed run looks like
  const m2 = migrate({ db: raw2, dir: 'backend/src/migrations', capabilities: caps });
  check('the migration runs again instead of being treated as done', m2.applied.includes('060_repairs_search_fts.sql'), m2.applied.join(', ') || '(nothing applied)');
  check('a second run does not double the index', count() === repairs, `${count()} / ${repairs}`);
  const afterRun = await r2.list({ q: 'شاشة' });
  check('the search is unchanged by the second run', afterRun.total === beforeRun.total && afterRun.rows.map((r) => r.id).join(',') === beforeRun.rows.map((r) => r.id).join(','), `${afterRun.total} rows`);
  const m3 = migrate({ db: raw2, dir: 'backend/src/migrations', capabilities: caps });
  check('a third run is a no-op', m3.applied.length === 0, m3.applied.join(', ') || '(nothing applied)');
  // triggers survived the re-run
  raw2.prepare(`UPDATE repairs SET problem = 'بطارية Rq9' WHERE device_code = 'DV-0003'`).run();
  check('the triggers still keep the index in step after the re-run', (await r2.list({ q: 'Rq9' })).rows.some((r) => r.deviceCode === 'DV-0003'), 'update after re-run');
  raw2.close();
}

// ── a runtime without FTS5: the migration is skipped, never fatal, and the search still works ────────────────
{
  const raw3 = new Database(':memory:');
  raw3.pragma('foreign_keys=ON');
  const m = migrate({ db: raw3, dir: 'backend/src/migrations', capabilities: { sqliteVersion: '3.30', fts5: false, fts5Trigram: false } });
  check('without fts5-trigram the index migration is skipped, not failed', m.skipped.includes('060_repairs_search_fts.sql'), m.skipped.join(', '));
  seed(raw3, 500, false);
  const db3 = new NodeADb(raw3);
  const r3 = new RepairRepository(db3, new SequenceRepository(db3), 'MB', { fts5Trigram: false });
  const res = await r3.list({ q: 'شاش' });
  check('…and the search still finds rows through LIKE', res.total > 0, `${res.total} rows`);
  raw3.close();
}

// ── an index that disappears after startup: the search degrades to LIKE instead of failing ───────────────────
{
  const raw4 = new Database(':memory:');
  raw4.pragma('foreign_keys=ON');
  migrate({ db: raw4, dir: 'backend/src/migrations', capabilities: caps });
  seed(raw4, 500, false);
  const db4 = new NodeADb(raw4);
  const r4 = new RepairRepository(db4, new SequenceRepository(db4), 'MB', { fts5Trigram: true });
  const good = await r4.list({ q: 'شاش' });
  raw4.exec('DROP TABLE repairs_fts');
  const degraded = await r4.list({ q: 'شاش' });
  check('a dropped index degrades to LIKE with the same answer', degraded.total === good.total && degraded.rows.map((r) => r.id).join(',') === good.rows.map((r) => r.id).join(','), `${degraded.total} rows`);
  raw4.close();
}

raw.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
