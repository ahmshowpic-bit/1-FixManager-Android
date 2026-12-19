import { sessionActionNeeded, visibleSessionProblem } from '../backend/src/core/sync/sessionState';
let pass=0, fail=0;
const check=(n:string,ok:boolean,d='')=>{console.log(`${ok?'PASS':'FAIL'} ${n}${d?` — ${d}`:''}`); ok?pass++:fail++;};
// Screenshot state: linked, phone connected, reconcile running (bootstrapping).
const shot={signedIn:true,bootstrapState:'bootstrapping',peerOnline:true,reconciling:true};
check('screenshot state needs no user action', sessionActionNeeded(shot)===false);
check('screenshot stale re-login problem hidden', visibleSessionProblem({message:'يلزم تسجيل الدخول مجددًا. اربط حساب Google.'},shot)===null);
check('transient signed-out while peer online hidden', sessionActionNeeded({...shot,signedIn:false})===false);
check('verified peer online hidden', sessionActionNeeded({signedIn:false,bootstrapState:'verified',peerOnline:true})===false);
// 19 Dec screenshot: Drive linked (grant stored), sync verified, peer offline, token refreshing.
const shot19={signedIn:false,bootstrapState:'verified',peerOnline:false,grantLinked:true,needsReauth:false};
check('19Dec linked+verified+peer offline: no action', sessionActionNeeded(shot19)===false);
check('19Dec re-login warning hidden', visibleSessionProblem({message:'يلزم تسجيل الدخول مجددًا. اربط حساب Google من بطاقة النسخ الاحتياطي.'},shot19)===null);
check('offline restart with grant: no action', sessionActionNeeded({...shot19,bootstrapState:'bootstrapping'})===false);
const stale={...shot19,needsReauth:true,lastExchangeAt:'2026-12-19T12:04:00.000Z',peerLastSeenAt:'2026-12-19T12:04:00.000Z',nowMs:Date.parse('2026-12-19T12:17:00.000Z')};
check('stale needsReauth + recent exchange: no action', sessionActionNeeded(stale)===false);
check('stale needsReauth warning hidden', visibleSessionProblem({message:'انتهت جلسة حساب Google. أعد ربط الحساب من بطاقة المزامنة.'},stale)===null);
check('genuine dead grant: one action', sessionActionNeeded({...shot19,bootstrapState:'unpaired',needsReauth:true})===true);
check('genuine dead grant warning visible', visibleSessionProblem({message:'انتهت جلسة حساب Google. أعد ربط الحساب من بطاقة المزامنة.'},{...shot19,bootstrapState:'unpaired',needsReauth:true})!==null);
check('old exchange + dead grant still warns', sessionActionNeeded({...shot19,bootstrapState:'unpaired',needsReauth:true,lastExchangeAt:'2026-12-18T12:04:00.000Z',nowMs:Date.parse('2026-12-19T12:17:00.000Z')})===true);
check('explicit disconnect with grant: action to resume', sessionActionNeeded({...shot19,explicitlyDisconnected:true})===true);
check('verified device identity syncs without readable Google grant: no action', sessionActionNeeded({signedIn:false,bootstrapState:'verified',peerOnline:false,grantLinked:false,needsReauth:true,lastExchangeAt:'2026-12-18T12:04:00.000Z',nowMs:Date.parse('2026-12-19T21:13:00.000Z')})===false);
check('unpaired no session needs action', sessionActionNeeded({signedIn:false,bootstrapState:'unpaired',peerOnline:null})===true);
check('non-session problem still visible', visibleSessionProblem({message:'تعذر الاتصال بالشبكة'},shot)!==null);
check('19Dec15:01 verified linked recent no warning', sessionActionNeeded({...shot19,needsReauth:true,peerLastSeenAt:'2026-12-19T12:58:00.000Z',nowMs:Date.parse('2026-12-19T13:01:00.000Z')})===false);
console.log(`\n${pass} passed, ${fail} failed`); if(fail) process.exit(1);
import { failureKind } from '../backend/src/core/sync/failureText';
check('transient 401 is not expired Google grant', failureKind(new Error('401 unauthenticated'))==='not-authorised');
check('true invalid_grant is session expiry', failureKind(new Error('invalid_grant'))==='session');
