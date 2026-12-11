import {copyFailureId} from '../frontend/src/bridge/backupDiagnostics';
const cases: Array<[string, string, string]>=[['FOREIGN KEY constraint failed','COPY','FOREIGN_KEY'],['database is locked','BEGIN','BUSY'],['cannot start a transaction within a transaction','BEGIN','TX_NESTED'],['cannot perform this operation using executeUpdateDelete; use query instead','DEFER','OTHER'],['no such table: private_name','COPY','TABLE_MISSING'],['private native SQL with keys and file paths','COMMIT','OTHER']];
for(const [message,op,category]of cases){const result=copyFailureId(op,'items',new Error(message));if(result!==`D1-${op}-T07-${category}`||result.includes(message))throw Error('diagnostic leak or category mismatch');}
const malicious='items/private-key-user-data';if(copyFailureId(malicious,malicious,new Error(malicious))!=='D1-UNKNOWN-OTHER-OTHER')throw Error('untrusted token escaped');
console.log('PASS diagnostic returns only allowlisted operation/table/category tokens, never native text');
