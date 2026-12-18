import { sessionActionNeeded, visibleSessionProblem } from '../backend/src/core/sync/sessionState';
let pass=0, fail=0;
const check=(n:string,ok:boolean,d='')=>{console.log(`${ok?'PASS':'FAIL'} ${n}${d?` — ${d}`:''}`); ok?pass++:fail++;};
// Screenshot state: linked, phone connected, reconcile running (bootstrapping).
const shot={signedIn:true,bootstrapState:'bootstrapping',peerOnline:true,reconciling:true};
check('screenshot state needs no user action', sessionActionNeeded(shot)===false);
check('screenshot stale re-login problem hidden', visibleSessionProblem({message:'يلزم تسجيل الدخول مجددًا. اربط حساب Google.'},shot)===null);
check('transient signed-out while peer online hidden', sessionActionNeeded({...shot,signedIn:false})===false);
check('verified peer online hidden', sessionActionNeeded({signedIn:false,bootstrapState:'verified',peerOnline:true})===false);
check('truly disconnected needs action', sessionActionNeeded({signedIn:false,bootstrapState:'verified',peerOnline:false})===true);
check('unpaired no session needs action', sessionActionNeeded({signedIn:false,bootstrapState:'unpaired',peerOnline:null})===true);
check('non-session problem still visible', visibleSessionProblem({message:'تعذر الاتصال بالشبكة'},shot)!==null);
console.log(`\n${pass} passed, ${fail} failed`); if(fail) process.exit(1);
