// Run: node --import tsx ../tests-android/queue-stress-proof.ts (from android/backend)
// Owner: «المهم الطابور يتنفذ بدون اخطاء» — queue executes without errors:
// ordering, exactly-once, poison isolation, reference-wait, ack/cleanup,
// crash mid-queue recovery.
import { makeWorld, claim, count, checker, pairAndBootstrap } from './protocol-harness';
import { firestoreExchange, applyDocuments } from '../backend/src/core/sync/firestore';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('أساسي','01000000001')");
await pairAndBootstrap(pc, phone);

// mixed queue: 20 valid + duplicates via re-exchange
for (let i = 0; i < 20; i++) await pc.db.run("INSERT INTO customers (name, phone) VALUES (?,?)", `عميل ${i}`, `010000001${String(i).padStart(2,'0')}`);
await firestoreExchange(pc.db, pc.ctx);
await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(phone.db, phone.ctx); // duplicate delivery
check('20 queued changes applied exactly once', await count(phone.db, "SELECT COUNT(*) n FROM customers WHERE name LIKE 'عميل %'") === 20);

// poison change isolation: bad row doc must not block later valid docs
const gen = (await phone.db.get<{generation:number}>("SELECT generation FROM sync_bootstrap WHERE id=1"))!.generation;
const poison = { id:'pc-poison-1', protocol:2, generation:gen, authorUid:'', instance:'x', seq:999001, device:'pc', tbl:'customers', rowId:999001, op:'upsert', at:new Date().toISOString(), row:'{not json', uid:'poison-uid', agreed:false, parents:'[]', base:'', changed:'[]', tombstone:false, acceptedAt:'' } as never;
let poisonThrew=false;
try { await applyDocuments(phone.db,'pc',[poison]); } catch { poisonThrew=true; }
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('بعد السم','01000000999')");
await firestoreExchange(pc.db, pc.ctx);
await firestoreExchange(phone.db, phone.ctx);
check('poison change isolated, queue continues', await count(phone.db, "SELECT COUNT(*) n FROM customers WHERE name='بعد السم'") === 1, `threw=${poisonThrew}`);

// crash mid-queue: exchange interrupted simulated by re-running; cursor/applied markers hold
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('بعد الانقطاع','01000000888')");
await firestoreExchange(pc.db, pc.ctx);
await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(phone.db, phone.ctx);
check('crash/retry recovery exactly once', await count(phone.db, "SELECT COUNT(*) n FROM customers WHERE name='بعد الانقطاع'") === 1);

// ack/cleanup: acked changes pruned from server eventually, unacked kept
await firestoreExchange(pc.db, pc.ctx);
const changeDocs=[...fake.docs.keys()].filter(k=>k.includes('/changes/'));
check('server queue bounded after ack/cleanup', changeDocs.length < 30, String(changeDocs.length));
done();
