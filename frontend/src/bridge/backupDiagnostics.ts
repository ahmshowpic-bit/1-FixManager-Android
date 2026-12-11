/** Diagnostic output is built only from fixed tokens. Raw native errors never leave this function. */
const TABLES = ['activity_log','capital_transactions','categories','customers','device_models','item_compatible_models','items','items_fts','profit_transactions','repair_items','repair_payments','repair_status_history','repairs','schema_migrations','security_events','sequences','settings','stock_movements','supplier_payment_allocations','supplier_payments','supplier_purchases','suppliers','technicians'] as const;
export function copyFailureId(operation: string, table: string | undefined, error: unknown): string {
 const op = ['BEGIN','DEFER','COPY','CHECK','COMMIT'].includes(operation) ? operation : 'UNKNOWN';
 const index=TABLES.indexOf(table as typeof TABLES[number]);
 const t = table === undefined ? 'NONE' : index < 0 ? 'OTHER' : `T${String(index+1).padStart(2,'0')}`;
 let text='';try{if(typeof error==='object'&&error!==null&&typeof (error as {message?:unknown}).message==='string')text=(error as {message:string}).message.toLowerCase();}catch{}
 const category = /foreign key/.test(text)?'FOREIGN_KEY': /not null/.test(text)?'NOT_NULL': /unique constraint/.test(text)?'UNIQUE': /check constraint/.test(text)?'CHECK_CONSTRAINT': /locked|busy/.test(text)?'BUSY': /within a transaction|already in transaction/.test(text)?'TX_NESTED': /no transaction|not.*transaction/.test(text)?'TX_MISSING': /no such table/.test(text)?'TABLE_MISSING': /no such column/.test(text)?'COLUMN_MISSING': /not an error|code 0/.test(text)?'NATIVE_RESULT': /out of memory/.test(text)?'MEMORY': /disk.*full|no space/.test(text)?'DISK_FULL': /readonly|read.only/.test(text)?'READ_ONLY': /fts5|virtual table/.test(text)?'FTS': /syntax error/.test(text)?'SQL_SYNTAX': 'OTHER';
 return `D1-${op}-${t}-${category}`;
}
