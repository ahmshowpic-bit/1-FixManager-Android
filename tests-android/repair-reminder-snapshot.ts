import Database from 'better-sqlite3-multiple-ciphers';
import {NodeADb} from '../backend/src/core/database/adb-node';
import {repairReminderSnapshot} from '../frontend/src/bridge/repairReminders';
const raw=new Database(':memory:'),db=new NodeADb(raw);const check=(v:unknown,s:string)=>{if(!v)throw Error(s);console.log('PASS',s);};
try{
 raw.exec('CREATE TABLE repairs(id INTEGER PRIMARY KEY,received_at TEXT,status TEXT,deleted_at TEXT,device_model TEXT,device_type TEXT);CREATE TABLE repair_status_history(id INTEGER PRIMARY KEY,repair_id INTEGER);');
 const stamp=new Date(Date.now()-4*3600000).toISOString();
 for(let i=1;i<=150;i++)raw.prepare('INSERT INTO repairs VALUES(?,?,?,NULL,?,?)').run(i,stamp,'in_repair',i===1?'iPhone 7 Plus':null,i===2?'تابلت':'موبايل');
 let rows=await repairReminderSnapshot(db);check(rows.length===150,'snapshot includes all repairs, not first100');check(Object.keys(rows[0]!).sort().join(',')==='id,receivedAt,revision,title','snapshot has ID/time/revision plus the device title, no customer contents or money');
 // The title names the device, so a shade full of reminders is readable: model, else the device type, never the ticket number.
 const title=(id:number)=>rows.find((r)=>r.id===id)!.title;
 check(title(1)==='متابعة صيانة: iPhone 7 Plus','model names the reminder');
 check(title(2)==='متابعة صيانة: تابلت','blank model falls back to the device type');
 check(title(3)==='متابعة صيانة: موبايل','missing model falls back to the type default');
 check(rows.every((r)=>!r.title.includes(String(r.id))),'no reminder title carries the ticket number');
 check(rows.every((r)=>!r.title.includes('#')),'no reminder title carries a # sign');
 raw.exec("UPDATE repairs SET device_model='   ',device_type='' WHERE id=4");
 rows=await repairReminderSnapshot(db);
 check(rows.find((r)=>r.id===4)!.title==='متابعة صيانة: جهاز','blank model and blank type still read as a device, not a number');
 raw.exec("UPDATE repairs SET device_model='  Samsung   A15\n 128GB  ',device_type='موبايل' WHERE id=5");
 rows=await repairReminderSnapshot(db);
 check(rows.find((r)=>r.id===5)!.title==='متابعة صيانة: Samsung A15 128GB','whitespace and line breaks collapse to one clean line');
 raw.exec(`UPDATE repairs SET device_model='${'X'.repeat(60)}' WHERE id=6`);
 rows=await repairReminderSnapshot(db);
 check(rows.find((r)=>r.id===6)!.title==='متابعة صيانة: '+'X'.repeat(32),'a long model is capped so the title stays one line');
 const before=rows[0]!.revision;raw.exec("UPDATE repairs SET status='ready' WHERE id=1");check((await repairReminderSnapshot(db)).length===149,'status completion removes pending repair');
 raw.exec("UPDATE repairs SET status='in_repair' WHERE id=1;INSERT INTO repair_status_history VALUES(1,1)");rows=await repairReminderSnapshot(db);check(rows[0]!.revision!==before,'status history invalidates prior mute revision');
 raw.exec("UPDATE repairs SET deleted_at='deleted' WHERE id=2");check((await repairReminderSnapshot(db)).length===149,'deleted repair removed');
 raw.exec("UPDATE repairs SET received_at='invalid' WHERE id=3");let failed=false;try{await repairReminderSnapshot(db);}catch{failed=true;}check(failed,'malformed snapshot fails closed rather than false no-pending state');
}finally{raw.close();}
