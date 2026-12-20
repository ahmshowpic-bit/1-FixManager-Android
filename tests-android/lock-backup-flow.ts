/** Real container/guard + Android settings wrapper and backup service over SQLCipher.
 * Filesystem I/O is mapped to local test files, not the native plugin. */
import crypto from 'node:crypto';
import { seedItems, seedRepairs } from '../backend/src/dev/seed';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { buildContainer } from '../backend/src/container';
import { MiniRouter, dispatch } from '../backend/src/bridge/miniexpress';
import { createAndroidBackupRouter } from '../frontend/src/bridge/backupRouter';
import { CapacitorADb } from '../frontend/src/bridge/capacitorDb';
import { AndroidBackupService } from '../frontend/src/bridge/backupAndroid';
import { DEVICE_BOUND_SETTING_KEYS, PHONE_LOCK_SETTING_KEYS } from '../backend/src/modules/settings/backupCopy';
import { createErrorHandler } from '../backend/src/core/errors/errorHandler';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'lock-backup-'));
(globalThis as any).testFsRoot=root;
fs.mkdirSync(path.join(root,'cache'));fs.mkdirSync(path.join(root,'data'));
const raw=openDatabase({path:path.join(root,'shop.db'),key:crypto.randomBytes(32)});
migrate({db:raw.db,dir:path.resolve('backend/src/migrations'),capabilities:raw.capabilities});
const nodeDb = new NodeADb(raw.db);
let nativeControls = 0;
// Model native plugin method contracts, runSQL uses prepared update/delete for non-INSERT.
// This is an adapter-contract regression, not an Android runtime.
const conn = {
 run: async (sql: string, values: unknown[], transaction: boolean) => {
  if (transaction) throw Error('implicit transaction not allowed');
  if (/^\s*(ATTACH|DETACH|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(sql)) throw Error('connection control sent to prepared update/delete');
  const r=await nodeDb.run(sql,...values);return {changes:{changes:r.changes,lastId:r.lastId}};
 },
 execute: async (sql: string, transaction: boolean) => {if(transaction)throw Error('implicit transaction');nativeControls++;await nodeDb.exec(sql);},
 isTransactionActive: async()=>({result:raw.db.inTransaction}),
 query: async (sql:string,values:unknown[]=[]) => ({values:await nodeDb.all(sql,...values)}),
};
const db: CapacitorADb = new (CapacitorADb as any)(conn), c=buildContainer({db,capabilities:raw.capabilities});
// This proof dispatches through the phone's in-process router stack, which only exists in the bundled build: run it with
// `node scripts-android/lock-backup-proof.mjs`, never with tsx directly. tsx mounts Express routers inside a MiniRouter
// dispatcher, which 404s every path — including a PIN route that is perfectly fine.
if (!(c.routers['/settings'] instanceof MiniRouter)) {
  console.error('FAIL run this proof through scripts-android/lock-backup-proof.mjs — the container built Express routers');
  process.exit(1);
}
const svc=new AndroidBackupService(db,path.join(root,'cache'));
const app=new MiniRouter();app.use('/settings',c.staffGuard as never);app.use('/settings',createAndroidBackupRouter(svc,c.routers['/settings'] as never) as never);for(const [p,r]of Object.entries(c.routers))app.use(p,r as never);app.use(createErrorHandler({error:()=>{}})as never);
let actor='';const req=(method:string,p:string,body?:unknown)=>dispatch(app,method,p,body,{'x-actor':actor});
const assert=(v:unknown,s:string)=>{if(!v)throw Error(s);console.log('PASS',s);};
try{
 let r=await req('PUT','/settings/pin',{pin:'1234'});assert(r.status===200,'PIN creation works');
 r=await req('GET','/settings');assert(r.status===200&&(r.body as any).data.pinEnabled,'settings detects enabled PIN while logged out');
 r=await req('GET','/settings/backups');assert(r.status===401,'backup list blocked while locked');
 r=await req('POST','/settings/backups',{password:'0123'});assert(r.status===401,'backup creation blocked while locked');
 r=await req('POST','/settings/auth/login',{who:'manager',pin:'1234'});actor=(r.body as any).data.token;assert(r.status===200&&actor,'manager authenticates');
 r=await req('GET','/settings');assert(r.status===200&&(r.body as any).data.pinEnabled,'settings forwards manager session correctly');
 raw.db.prepare("INSERT INTO categories (name) VALUES (?)").run('backup fixture');
 await seedItems(c,db,raw.capabilities); await seedRepairs(c);
 // Populate a parent with no source-only indexes: supplier payments/purchases sort before
 // suppliers. Identical parent table/index shape previously enabled the raw xfer bug.
 raw.db.prepare("INSERT INTO suppliers(name) VALUES (?)").run('backup supplier');
 const supplierId=(raw.db.prepare('SELECT id FROM suppliers ORDER BY id DESC LIMIT 1').get() as any).id;
 raw.db.prepare('INSERT INTO supplier_payments(supplier_id,amount) VALUES (?,100)').run(supplierId);
 raw.db.prepare("INSERT INTO supplier_purchases(supplier_id,item_name,quantity,unit_cost,total_cost) VALUES (?,'fixture',1,100,100)").run(supplierId);
 const tableNames=(await db.all<{name:string}>("SELECT name FROM sqlite_master WHERE type='table' AND sql NOT LIKE 'CREATE VIRTUAL%' AND name NOT LIKE 'sqlite_%' ORDER BY name")).map(t=>t.name).filter(n=>!/_data$|_idx$|_content$|_docsize$|_config$/.test(n));
 const content=async()=>JSON.stringify(await Promise.all(tableNames.map(async name=>({name,rows:(await db.all(`SELECT * FROM "${name}"`)).map(r=>JSON.stringify(r)).sort()}))));
 raw.db.pragma('wal_autocheckpoint = 0');
 raw.db.prepare("UPDATE categories SET name='backup fixture WAL' WHERE name='backup fixture'").run();
 assert(fs.statSync(path.join(root,'shop.db-wal')).size>0,'source has committed WAL data not forced into main file');
 const fullBefore=await content();
 const noCheckpoint = new Proxy(db,{get(target,prop){if(prop==='pragma')return async()=>{throw Error('checkpoint forbidden');};const v=(target as any)[prop];return typeof v==='function'?v.bind(target):v;}});
 const walSvc = new AndroidBackupService(noCheckpoint,path.join(root,'cache'));
 const saved=await walSvc.create('0123');
 assert((await db.all<{defer_foreign_keys:number}>('PRAGMA defer_foreign_keys'))[0]?.defer_foreign_keys===0,'export resets deferred FK checks after commit');assert(saved.size>100,'actual Android backup service creates encrypted file');
 const verifiedCounts=await svc.verify(saved.name,'0123');
 assert(verifiedCounts.counts?.length===8,'verify returns eight count-only sections');
 assert(verifiedCounts.counts?.find(r=>r.table==='items')?.backup!>0&&verifiedCounts.counts?.find(r=>r.table==='repairs')?.backup!>0,'populated backup counts prove inventory and repairs');
 assert(await content()===fullBefore,'count verification does not change any live rows');
 console.log('PASS actual Android service verifies file');
 const countBefore=raw.db.prepare('SELECT count(*) n FROM categories').get() as any;let restoreWrong=false;try{await svc.restore(saved.name,'wrong-password');}catch{restoreWrong=true;}assert(restoreWrong&&(raw.db.prepare('SELECT count(*) n FROM categories').get() as any).n===countBefore.n,'wrong restore password leaves existing rows untouched');
 let wrong=false;try{await svc.verify(saved.name,'wrong-password');}catch{wrong=true;}assert(wrong,'wrong backup password rejected');
 raw.db.prepare("UPDATE categories SET name='changed' WHERE name='backup fixture WAL'").run();
 await svc.restore(saved.name,'0123');assert(!!raw.db.prepare("SELECT name FROM categories WHERE name='backup fixture WAL'").get(),'actual Android service restores original rows');
 assert(await content()===fullBefore,'all populated inventory/model links/repairs/payments/history rows match after restore');
 // Restore to an independently keyed, fresh database, then close/reopen it.
 const targetPath=path.join(root,'fresh-target.db'), targetKey=crypto.randomBytes(32);
 const targetRaw=openDatabase({path:targetPath,key:targetKey});
 migrate({db:targetRaw.db,dir:path.resolve('backend/src/migrations'),capabilities:targetRaw.capabilities});
 const targetDb=new NodeADb(targetRaw.db), targetSvc=new AndroidBackupService(targetDb,path.join(root,'cache'));
 const freshBefore=JSON.stringify(await targetDb.all('SELECT * FROM items'));
 const freshVerify=await targetSvc.verify(saved.name,'0123');
 assert(freshVerify.counts?.find(r=>r.table==='items')?.current===0&&freshVerify.counts?.find(r=>r.table==='items')?.backup!>0,'verify distinguishes populated backup from empty current app');
 assert(JSON.stringify(await targetDb.all('SELECT * FROM items'))===freshBefore,'fresh target verify leaves rows untouched');
 const emptySvc=new AndroidBackupService(targetDb,path.join(root,'cache'));
 const emptySaved=await emptySvc.create('0123',new Date('2026-11-24T12:00:01Z'));
 const emptyVerify=await emptySvc.verify(emptySaved.name,'0123');
 assert(emptyVerify.counts?.find(r=>r.table==='items')?.backup===0&&emptyVerify.counts?.find(r=>r.table==='repairs')?.backup===0,'empty backup counts remain true zero');
 await targetSvc.restore(saved.name,'0123');
 // The licence and the phone's own app lock are never taken from a backup (a restore must not swap this device's PIN or
 // activation for another device's), so those settings rows are the one deliberate difference: this device's survive, the
 // backup's are dropped. Everything else has to match the source row for row.
 const keptKeys=[...DEVICE_BOUND_SETTING_KEYS,...PHONE_LOCK_SETTING_KEYS];
 for(const table of tableNames){
  const cols=table==='schema_migrations'?'version,name,checksum':'*';
  const skip=table==='settings'?` WHERE key NOT IN (${keptKeys.map(()=>'?').join(',')})`:'';
  const args=table==='settings'?keptKeys:[];
  const expected=(await db.all(`SELECT ${cols} FROM "${table}"${skip}`,...args)).map(r=>JSON.stringify(r)).sort();
  const actual=(await targetDb.all(`SELECT ${cols} FROM "${table}"${skip}`,...args)).map(r=>JSON.stringify(r)).sort();
  assert(JSON.stringify(actual)===JSON.stringify(expected),'fresh independent-key target exact rows '+table);
 }
 // …and the kept rows behave exactly as documented: the source still has its own PIN, the fresh target still has none.
 const sourcePin=(await db.all<{key:string;value:string}>("SELECT key,value FROM settings WHERE key IN ('pin_hash','pin_recovery_hash') ORDER BY key"));
 const targetPin=(await targetDb.all<{key:string}>("SELECT key FROM settings WHERE key IN ('pin_hash','pin_recovery_hash')"));
 assert(sourcePin.length===2&&targetPin.length===0,'restore keeps this device\'s app lock and never adopts the backup\'s');
 const keptTarget=(await targetDb.all<{key:string}>('SELECT key FROM settings WHERE key IN ('+keptKeys.map(()=>'?').join(',')+')',...keptKeys));
 assert(keptTarget.length===0,'a fresh target adopts none of the backup\'s device-bound or lock rows');
 targetRaw.close();
 const reopened=openDatabase({path:targetPath,key:targetKey});
 assert(!!reopened.db.prepare("SELECT name FROM categories WHERE name='backup fixture WAL'").get(),'restored fresh target keeps populated rows after close/reopen');
 assert((reopened.db.prepare('SELECT COUNT(*) AS n FROM items').get() as any).n>0&&(reopened.db.prepare('SELECT COUNT(*) AS n FROM repairs').get() as any).n>0,'inventory and repairs persist on fresh target reopen');
 reopened.close();
 assert((await db.all('PRAGMA foreign_keys'))[0] && (await db.all<{foreign_keys:number}>('PRAGMA foreign_keys'))[0]?.foreign_keys===1,'normal FK enforcement remains enabled');
 actor='';r=await req('GET','/settings');assert(r.status===200&&(r.body as any).data.pinEnabled,'process-style session loss still reveals lock state, not private data');
 r=await req('GET','/inventory/items');assert(r.status===401,'private data denied after session loss');
 assert(nativeControls>0,'backup/restore uses actual CapacitorADb native execution controls');
 for (const [pattern,code] of [[/^ATTACH/,'BK_ATTACH'],[/^CREATE TABLE msbak_export/,'BK_SCHEMA_CREATE'],[/^INSERT INTO msbak_export/,'BK_COPY'],[/^DETACH/,'BK_DETACH']] as const) {
  const failing = new Proxy(db,{get(target,prop){const v=(target as any)[prop];if(prop==='exec')return async(sql:string)=>{if(pattern.test(sql))throw Error('synthetic secret native detail');return target.exec(sql);};return typeof v==='function'?v.bind(target):v;}});
  let error:any;try{await new AndroidBackupService(failing,path.join(root,'cache')).create('0123',new Date(Date.now()+10000));}catch(e){error=e;}
  assert(error?.message?.includes(code)&&error.message.includes('D2-')&&!error.message.includes('synthetic'),'safe full-lifecycle diagnostic '+code);
  if(code==='BK_COPY') assert(error.message.includes('TX_YES')&&error.message.includes('ALIAS_YES'),'copy diagnostic observes native state before rollback');
  assert(await content()===fullBefore,'failed export leaves all live rows unchanged '+code);
  assert((await db.all<{defer_foreign_keys:number}>('PRAGMA defer_foreign_keys'))[0]?.defer_foreign_keys===0,'FK deferral reset after failure '+code);
  try{await db.exec('DETACH DATABASE msbak_export');}catch{}
 }
 for(const [mode,code] of [['write','BK_WRITE'],['readback','BK_READBACK'],['corrupt','VALIDATION']] as const){
  const stamp=new Date(Date.now()+30000);const failedName=`backup-${stamp.toISOString().slice(0,19).replace(/:/g,'-')}.msbak`;
  let hits=0;
  (globalThis as any).testFsFailure=(o:any)=>{if(o.directory==='data'&&o.path===`backups/${failedName}`){hits++;return mode==='write'?hits===1:mode==='readback'?hits===2:false;}return false;};
  (globalThis as any).testFsCorrupt=(o:any)=>mode==='corrupt'&&o.directory==='data'&&o.path===`backups/${failedName}`;
  let error:any;try{await svc.create('0123',stamp);}catch(e){error=e;}
  (globalThis as any).testFsFailure=undefined;(globalThis as any).testFsCorrupt=undefined;
  assert(error&&(mode==='corrupt'||error.message.includes(code)), 'filesystem '+mode+' failure reported');
  assert(!fs.existsSync(path.join(root,'data','backups',failedName)),'failed '+mode+' file not listed as success');
  assert(await content()===fullBefore,'filesystem '+mode+' leaves live data intact');
 }
 assert((await db.all<any>('PRAGMA database_list')).every(x=>!String(x.name).startsWith('msbak_')),'no backup attachment remains after all failure paths');
 // Full-stage catch boundaries: inject one failing operation at a time, using static labels only.
 for(const [field,pattern,code]of [['all',/^PRAGMA msbak_export.journal_mode/,'BK_IMAGE_JOURNAL'],['all',/^SELECT name, sql FROM main.sqlite_master/,'BK_SCHEMA_READ']] as const){
  const failing=new Proxy(db,{get(target,prop){const v=(target as any)[prop];if(prop===field)return async(sql:string,...args:unknown[])=>{if(pattern.test(sql))throw Error('synthetic private path/key');return (target as any)[field](sql,...args);};return typeof v==='function'?v.bind(target):v;}});
  let error:any;try{await new AndroidBackupService(failing,path.join(root,'cache')).create('0123',new Date(Date.now()+60000));}catch(e){error=e;}
  assert(error?.message.includes(`D2-${code}-OTHER`)&&!error.message.includes('synthetic'),'full lifecycle boundary '+code);
  assert(await content()===fullBefore,'stage diagnostic preserves source '+code);
 }
 // A failed state probe must not hide the original failure or expose its exception text.
 const noState=new Proxy(db,{get(target,prop){if(prop==='backupDiagnosticState')return async()=>{throw Error('private metadata');};if(prop==='exec')return async(sql:string)=>{if(/^ATTACH/.test(sql))throw Error('unable to open private path');return target.exec(sql);};const v=(target as any)[prop];return typeof v==='function'?v.bind(target):v;}});
 let stateError:any;try{await new AndroidBackupService(noState,path.join(root,'cache')).create('0123',new Date(Date.now()+90000));}catch(e){stateError=e;}
 assert(stateError?.message.includes('D2-BK_ATTACH-CANNOT_OPEN-TX_UNKNOWN-ALIAS_UNKNOWN')&&!stateError.message.includes('private'),'failed metadata probes preserve original stage safely');
 const broken=new MiniRouter();broken.use('/settings',createAndroidBackupRouter({...svc,list:async()=>{throw Error('filesystem unavailable');}} as never,c.routers['/settings'] as never)as never);
 r=await dispatch(broken,'GET','/settings',undefined,{});assert(r.status===200&&(r.body as any).data.pinEnabled,'backup storage error cannot hide PIN lock state');
}finally{raw.close();fs.rmSync(root,{recursive:true,force:true});}
