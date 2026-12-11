/** Native execution contract: one prepared statement per call, trigger bodies kept intact. */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { splitSqlStatements } from '../frontend/src/bridge/sqlStatements';
const db = new Database(':memory:');
let count = 0;
for (const file of fs.readdirSync('backend/src/migrations').filter(x => x.endsWith('.sql')).sort()) {
  const sql = fs.readFileSync(path.join('backend/src/migrations', file), 'utf8');
  for (const statement of splitSqlStatements(sql)) { db.prepare(statement).run(); count++; }
}
const cases = [
  ["SELECT ';--hello'; -- comment\n SELECT 2;", 2],
  ["CREATE TRIGGER t AFTER INSERT ON x BEGIN SELECT CASE WHEN 1 THEN 2 END; SELECT 3; END; SELECT 4;", 2],
  ["SELECT 'it''s;fine'; /* ; */ SELECT 2;", 2],
] as const;
for (const [sql, expected] of cases) if (splitSqlStatements(sql).length !== expected) throw new Error('split regression');
console.log(`PASS all shipped migrations prepared separately (${count} statements), trigger and quote boundary regressions`);
