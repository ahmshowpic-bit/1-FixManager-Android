import assert from 'node:assert/strict';
import Database from 'better-sqlite3-multiple-ciphers';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { AsyncTxManager } from '../backend/src/core/database/adb';
import { migrate } from '../backend/src/core/database/migrator';
import { SettingsRepository } from '../backend/src/core/database/coreRepositories';
import { CapitalRepository, ProfitRepository } from '../backend/src/modules/treasury/treasury.repository';
import { TreasuryService } from '../backend/src/modules/treasury/treasury.service';
const dir=mkdtempSync(join(tmpdir(),'capital-proof-')),path=join(dir,'synthetic.db');
let raw=new Database(path);
const create=()=>{const db=new NodeADb(raw);return new TreasuryService(new CapitalRepository(db),new ProfitRepository(db),new AsyncTxManager(db),{settings:new SettingsRepository(db)});};
try{
 migrate({db:raw,dir:'backend/src/migrations',capabilities:{sqliteVersion:'3.50',fts5:true,fts5Trigram:true}});
 let svc=create();assert.equal((await svc.summary()).shopCapital,null);
 await svc.deposit({amount:500000});const before=await svc.summary();
 for(const amount of [500000,750000]){
  assert.deepEqual(await svc.setShopCapital({amount}),{shopCapital:amount});
  assert.equal((await svc.summary()).shopCapital,amount);
  assert.equal((await svc.summary()).capital.balance,before.capital.balance);
  assert.equal((await svc.summary()).profit.balance,before.profit.balance);
  assert.equal((raw.prepare('SELECT COUNT(*) n FROM capital_transactions').get() as {n:number}).n,1);
  assert.equal((raw.prepare('SELECT COUNT(*) n FROM profit_transactions').get() as {n:number}).n,0);
  raw.close();raw=new Database(path);svc=create();assert.equal((await svc.summary()).shopCapital,amount);
 }
 console.log('PASS asynchronous settings read: unset, save/read, edit/read, DB reopen persists correct target; drawer/profit/ledger unchanged');
}finally{raw.close();rmSync(dir,{recursive:true,force:true});}
