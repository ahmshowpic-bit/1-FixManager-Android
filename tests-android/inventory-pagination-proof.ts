import assert from 'node:assert/strict';
import Database from 'better-sqlite3-multiple-ciphers';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { migrate } from '../backend/src/core/database/migrator';
import { ItemRepository } from '../backend/src/modules/inventory/inventory.repository';

// Real SQLite + shared async repository, not a native-device latency benchmark.
const raw = new Database(':memory:');
raw.pragma('foreign_keys=ON');
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
migrate({ db: raw, dir: 'backend/src/migrations', capabilities: caps });
const cat = Number(raw.prepare("INSERT INTO categories(name) VALUES ('Fixture screens')").run().lastInsertRowid);
const other = Number(raw.prepare("INSERT INTO categories(name) VALUES ('Fixture batteries')").run().lastInsertRowid);
const ins = raw.prepare(`INSERT INTO items(name,name_norm,search_text,category_id,brand,quantity,min_quantity,purchase_price,sell_price,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
const model = raw.prepare('INSERT INTO device_models(name,name_norm) VALUES (?,?)');
const link = raw.prepare('INSERT INTO item_compatible_models(item_id,device_model_id) VALUES (?,?)');
raw.transaction(() => {
  for (let i=0;i<6000;i++) {
    const name='Fixture '+String(i).padStart(5,'0');
    const id=Number(ins.run(name,name.toLowerCase(),name.toLowerCase()+(i===5999?' uniquemodeltail':''),i%2?cat:other,'SAMSUNG',0,1,10000,15000,'2026-11-24','2026-11-24').lastInsertRowid);
    for(let j=0;j<5;j++){const n=i===5999&&j===4?'uniquemodeltail':`Model-${i}-${j}`;const m=Number(model.run(n,n.toLowerCase()).lastInsertRowid);link.run(id,m);}
  }
})();
const db=new NodeADb(raw), calls:Array<{sql:string,args:unknown[],rows:number}>=[];
const orig=db.all.bind(db);
db.all=async <T=unknown>(sql:string,...args:unknown[]):Promise<T[]> => {const rows=await orig<T>(sql,...args);calls.push({sql,args,rows:rows.length});return rows;};
for(const fts5Trigram of [true,false]) {
  const repo=new ItemRepository(db,{fts5Trigram});calls.length=0;
  const start=performance.now();
  const a=await repo.list({limit:10,offset:0});const b=await repo.list({limit:10,offset:10});
  assert.equal(a.total,6000);assert.equal(a.rows.length,10);assert.equal(b.rows.length,10);
  assert.equal(new Set([...a.rows,...b.rows].map(x=>x.id)).size,20);
  assert(a.rows.every(x=>x.compatibleModels?.length===5));
  const modelCalls=calls.filter(c=>c.sql.includes('l.item_id IN'));
  assert.equal(modelCalls.length,2);assert(modelCalls.every(c=>c.args.length===10&&c.rows===50));
  assert(calls.filter(c=>c.sql.includes('SELECT i.*')).every(c=>c.rows===10));
  const search=await repo.list({q:'uniquemodeltail',limit:10,offset:0});assert.equal(search.total,1);assert.equal(search.rows[0]?.name,'Fixture 05999');
  const filtered=await repo.list({categoryId:cat,stockStatus:'out',limit:10,offset:2990});assert.equal(filtered.total,3000);assert.equal(filtered.rows.length,10);
  const empty=await repo.list({limit:10,offset:6000});assert.equal(empty.rows.length,0);
  console.log(`PASS 6000 items/30000 model links, FTS=${fts5Trigram}: ten rows/request, selected-ID model reads, disjoint pages, full-scope late-model search/category/status, end. Local run ${Math.round(performance.now()-start)}ms (not phone benchmark)`);
}
raw.close();
