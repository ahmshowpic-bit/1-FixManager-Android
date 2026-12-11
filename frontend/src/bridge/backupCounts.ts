import type { ADb } from '../../../backend/src/core/database/adb';
import type { BackupRecordCount } from '../../../shared/types/settings';
const TABLES = [
 ['items','أصناف المخزون'],['repairs','أوامر الصيانة'],['customers','العملاء'],['suppliers','الموردون'],
 ['stock_movements','حركات المخزون'],['repair_payments','دفعات الصيانة'],
 ['capital_transactions','حركات الدرج'],['profit_transactions','حركات الأرباح'],
] as const;
/** Static identifiers only. Counts, never row contents. Missing old tables are unknown, not zero. */
export async function backupRecordCounts(db: ADb, schema: 'msbak_probe'): Promise<BackupRecordCount[]> {
 const out: BackupRecordCount[]=[];
 const count=async(schema:string,table:string):Promise<number|null>=>{
  const exists=await db.get<{n:number}>(`SELECT COUNT(*) AS n FROM ${schema}.sqlite_master WHERE type='table' AND name=?`,table);
  if(!exists?.n)return null;
  const row=await db.get<{n:number}>(`SELECT COUNT(*) AS n FROM ${schema}."${table}"`);
  const n=Number(row?.n);if(!Number.isSafeInteger(n)||n<0)throw Error('invalid count');return n;
 };
 for(const [table,label]of TABLES)out.push({table,label,backup:await count(schema,table),current:await count('main',table)});
 return out;
}
