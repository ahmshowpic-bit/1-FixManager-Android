// Run: node --import tsx ../tests-android/conflict-choice-proof.ts (from android/backend)
// Same-field edit on both devices -> choice popup data persists, queue unblocked,
// choosing either value resolves and syncs; no duplicate popup.
import { makeWorld, claim, count, checker, pairAndBootstrap } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { openReview, resolveReviewChoice, logReview } from '../backend/src/core/sync/merge';
const { check, done } = checker();
const { pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('عميل','01000000001')");
await pairAndBootstrap(pc, phone);
const cust = await phone.db.get<{id:number}>("SELECT id FROM customers WHERE name='عميل'");
// simulate same-field conflict entry as merge logs it
await logReview(phone.db,{tbl:'customers',localId:cust!.id,column:'name',reason:'same-field',kept:'عميل',lost:'عميل المعدل',keptAuthor:'android',lostAuthor:'pc'});
let open = await openReview(phone.db);
check('popup data: both values + devices', open.length===1 && open[0]!.kept==='عميل' && open[0]!.lost==='عميل المعدل' && open[0]!.lostAuthor==='pc');
// queue unblocked meanwhile
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('أثناء الاختيار','01000000002')");
await firestoreExchange(pc.db, pc.ctx); await firestoreExchange(phone.db, phone.ctx);
check('queue continues while popup pending', await count(phone.db,"SELECT COUNT(*) n FROM customers WHERE name='أثناء الاختيار'")===1);
check('popup persists until chosen', (await openReview(phone.db)).length===1);
// choose other device value -> applies + syncs back
await resolveReviewChoice(phone.db, open[0]!.id, 'lost');
check('chosen value applied', await count(phone.db,"SELECT COUNT(*) n FROM customers WHERE name='عميل المعدل'")===1);
check('no duplicate popup after choice', (await openReview(phone.db)).length===0);
await resolveReviewChoice(phone.db, open[0]!.id, 'kept'); // idempotent
await firestoreExchange(phone.db, phone.ctx); await firestoreExchange(pc.db, pc.ctx);
check('choice synced to peer', await count(pc.db,"SELECT COUNT(*) n FROM customers WHERE name='عميل المعدل'")===1);
done();
