/** Regression for COMMIT FOREIGN_KEY despite an empty pre-commit foreign_key_check.
 * Uses identical table schemas to exercise SQLite's raw transfer optimization, which our
 * migrated/populated fixtures missed (source indexes disabled that optimization).
 * Node SQLite evidence only, not Android runtime proof.
 */
import Database from 'better-sqlite3-multiple-ciphers';
import {NodeADb} from '../backend/src/core/database/adb-node';
import {copyTablesInto, userTables, prefixCreate} from '../backend/src/modules/settings/backupCopy';
const assert=(v:unknown,s:string)=>{if(!v)throw Error(s);console.log('PASS',s);};
const setup=()=>{
 const raw=new Database(':memory:');raw.pragma('foreign_keys=ON');
 raw.exec(`CREATE TABLE parent(id INTEGER PRIMARY KEY);
 CREATE TABLE child(id INTEGER PRIMARY KEY,parent_id INTEGER REFERENCES parent(id));
 INSERT INTO parent VALUES(1);INSERT INTO child VALUES(1,1);
 ATTACH ':memory:' AS msbak_export;
 CREATE TABLE msbak_export.parent(id INTEGER PRIMARY KEY);
 CREATE TABLE msbak_export.child(id INTEGER PRIMARY KEY,parent_id INTEGER REFERENCES parent(id));`);
 return raw;
};
// Preserve the failing old SQL as an explicit reproducer, separate from production.
{
 const raw=setup();try{
  raw.exec('BEGIN;PRAGMA defer_foreign_keys=ON;INSERT INTO msbak_export.child SELECT * FROM main.child;INSERT INTO msbak_export.parent SELECT * FROM main.parent;');
  assert(raw.prepare('PRAGMA msbak_export.foreign_key_check').all().length===0,'old bulk copy can have empty FK scan');
  let failed=false;try{raw.exec('COMMIT');}catch(e){failed=/FOREIGN KEY/i.test(String(e));}
  assert(failed,'old identical-schema bulk transfer reproduces COMMIT FOREIGN_KEY');
  raw.exec('ROLLBACK');
 }finally{raw.close();}
}
{
 const raw=setup(),db=new NodeADb(raw);try{
  const before=JSON.stringify(raw.prepare('SELECT * FROM child').all());
  await copyTablesInto(db,'msbak_export',await userTables(db));
  assert(raw.prepare('SELECT * FROM msbak_export.child').all().length===1,'production row-copy path commits child-before-parent identical schema');
  assert(raw.prepare('PRAGMA msbak_export.foreign_key_check').all().length===0,'copied target passes relationship scan');
  assert(raw.pragma('foreign_keys',{simple:true})===1,'FK enforcement never disabled');
  assert(raw.pragma('defer_foreign_keys',{simple:true})===0,'deferral resets after successful commit');
  assert(before===JSON.stringify(raw.prepare('SELECT * FROM child').all()),'source child rows unchanged');
 }finally{raw.close();}
}
{
 const raw=setup(),db=new NodeADb(raw);try{
  raw.pragma('foreign_keys=OFF');raw.exec('INSERT INTO child VALUES(2,404)');raw.pragma('foreign_keys=ON');
  const before=JSON.stringify(raw.prepare('SELECT * FROM child').all());
  let rejected=false;try{await copyTablesInto(db,'msbak_export',await userTables(db));}catch{rejected=true;}
  assert(rejected,'genuine orphan still rejected, not hidden by workaround');
  assert(raw.prepare('SELECT * FROM msbak_export.child').all().length===0,'rejected snapshot rolled back');
  assert(before===JSON.stringify(raw.prepare('SELECT * FROM child').all()),'failed snapshot leaves source unchanged');
 }finally{raw.close();}
}
