/** Privacy boundary: return fixed tokens only, never native error text or database paths. */
export function nativeCategory(error: unknown): string {
 let text='';try{if(typeof error==='string')text=error.toLowerCase();else if(error&&typeof error==='object'&&typeof (error as {message?:unknown}).message==='string')text=(error as {message:string}).message.toLowerCase();}catch{}
 const rules: Array<[RegExp,string]>=[[/already.*(?:attached|in use)|database.*already.*(?:use|attach)/,'ATTACH_EXISTS'],[/unable to open|cannot open|cantopen/,'CANNOT_OPEN'],[/foreign key/,'FOREIGN_KEY'],[/not null/,'NOT_NULL'],[/unique constraint/,'UNIQUE'],[/check constraint/,'CHECK_CONSTRAINT'],[/locked|busy/,'BUSY'],[/within a transaction|already in transaction/,'TX_NESTED'],[/no transaction|not.*transaction/,'TX_MISSING'],[/no such table/,'TABLE_MISSING'],[/no such column/,'COLUMN_MISSING'],[/not an error|code 0/,'NATIVE_RESULT'],[/out of memory/,'MEMORY'],[/disk.*full|no space/,'DISK_FULL'],[/readonly|read.only/,'READ_ONLY'],[/fts5|virtual table/,'FTS'],[/syntax error/,'SQL_SYNTAX'],[/not a database|file is encrypted|notadb|file is not/,'NOT_A_DATABASE'],[/enoent|no such file|does not exist/,'FILE_MISSING'],[/permission|eacces|denied/,'PERMISSION'],[/cipher|hmac|kdf|decrypt/,'CIPHER']];
 return rules.find(([pattern])=>pattern.test(text))?.[1]??'OTHER';
}
const STAGES=['BK_DIRECTORY','BK_RANDOM','BK_KEY','BK_ATTACH','BK_IMAGE_JOURNAL','BK_SCHEMA_READ','BK_SCHEMA_CREATE','BK_COPY','BK_OBJECTS','BK_DETACH','BK_IMAGE_READ','BK_PACK','BK_WRITE','BK_READBACK','BK_RESTORE_UNWRAP','BK_RESTORE_WRITE','BK_RESTORE_ATTACH'] as const;
export interface DiagnosticState { transaction: boolean | null; exportAttached: boolean | null }
const bool=(v:unknown)=>v===true?'YES':v===false?'NO':'UNKNOWN';
export function lifecycleCode(stage:string,error:unknown,state:DiagnosticState):string{
 const safeStage=(STAGES as readonly string[]).includes(stage)?stage:'UNKNOWN';
 return `D2-${safeStage}-${nativeCategory(error)}-TX_${bool(state.transaction)}-ALIAS_${bool(state.exportAttached)}`;
}
export async function collectDiagnosticState(transaction:()=>Promise<boolean>, aliases:()=>Promise<Array<{name?:unknown}>>):Promise<DiagnosticState>{
 let tx:boolean|null=null,attached:boolean|null=null;
 try{const result=await transaction();tx=typeof result==='boolean'?result:null;}catch{}
 try{attached=(await aliases()).some(x=>x.name==='msbak_export');}catch{}
 return {transaction:tx,exportAttached:attached};
}
