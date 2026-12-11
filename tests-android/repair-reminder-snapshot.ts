import Database from 'better-sqlite3-multiple-ciphers';
import {NodeADb} from '../backend/src/core/database/adb-node';
import {repairReminderSnapshot} from '../frontend/src/bridge/repairReminders';
const raw=new Database(':memory:'),db=new NodeADb(raw);const check=(v:unknown,s:string)=>{if(!v)throw Error(s);console.log('PASS',s);};
try{
 raw.exec('CREATE TABLE repairs(id INTEGER PRIMARY KEY,received_at TEXT,status TEXT,deleted_at TEXT);CREATE TABLE repair_status_history(id INTEGER PRIMARY KEY,repair_id INTEGER);');
 const stamp=new Date(Date.now()-4*3600000).toISOString();
 for(let i=1;i<=150;i++)raw.prepare('INSERT INTO repairs VALUES(?,?,?,NULL)').run(i,stamp,'in_repair');
 let rows=await repairReminderSnapshot(db);check(rows.length===150,'snapshot includes all repairs, not first100');check(Object.keys(rows[0]!).sort().join(',')==='id,receivedAt,revision','snapshot has only ID/time/revision, no personal contents');
 const before=rows[0]!.revision;raw.exec("UPDATE repairs SET status='ready' WHERE id=1");check((await repairReminderSnapshot(db)).length===149,'status completion removes pending repair');
 raw.exec("UPDATE repairs SET status='in_repair' WHERE id=1;INSERT INTO repair_status_history VALUES(1,1)");rows=await repairReminderSnapshot(db);check(rows[0]!.revision!==before,'status history invalidates prior mute revision');
 raw.exec("UPDATE repairs SET deleted_at='deleted' WHERE id=2");check((await repairReminderSnapshot(db)).length===149,'deleted repair removed');
 raw.exec("UPDATE repairs SET received_at='invalid' WHERE id=3");let failed=false;try{await repairReminderSnapshot(db);}catch{failed=true;}check(failed,'malformed snapshot fails closed rather than false no-pending state');
}finally{raw.close();}
