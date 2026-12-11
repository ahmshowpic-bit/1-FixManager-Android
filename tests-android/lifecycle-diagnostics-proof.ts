import {lifecycleCode,collectDiagnosticState,nativeCategory} from '../frontend/src/bridge/lifecycleDiagnostics';
const fail=()=>{throw Error('sensitive path/key/SQL');};
for(const stage of ['BK_DIRECTORY','BK_RANDOM','BK_KEY','BK_ATTACH','BK_IMAGE_JOURNAL','BK_SCHEMA_READ','BK_SCHEMA_CREATE','BK_COPY','BK_DETACH','BK_IMAGE_READ','BK_PACK','BK_WRITE','BK_READBACK']){
 const code=lifecycleCode(stage,Error('database locked; private row secret'),{transaction:true,exportAttached:false});
 if(code!==`D2-${stage}-BUSY-TX_YES-ALIAS_NO`)throw Error('stage coverage');
}
for(const e of [Error('sensitive SQL'),{message:'sensitive SQL'},'sensitive SQL',{get message(){throw Error('hostile accessor');}}])if(nativeCategory(e)!=='OTHER')throw Error('unsafe category');
const state=await collectDiagnosticState(async()=>true,async()=>[{name:'msbak_export',file:'/private/secret-path'}] as any);if(JSON.stringify(state)!=='{"transaction":true,"exportAttached":true}')throw Error('metadata leak');
const unknown=await collectDiagnosticState(fail,fail);if(lifecycleCode('malicious-stage',Error('native unknown'),unknown)!=='D2-UNKNOWN-OTHER-TX_UNKNOWN-ALIAS_UNKNOWN')throw Error('unknown fallback failed');
console.log('PASS every lifecycle stage has fixed-token code; aliases discard paths; probe failures cannot mask original; hostile/unknown text never escapes');
