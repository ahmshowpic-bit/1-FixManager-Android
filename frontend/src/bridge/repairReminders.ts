import type {ADb} from '../../../backend/src/core/database/adb';
/** Complete local state, not the paginated repair board. The title names the device so a reminder is recognisable in the
 *  shade; still no customer names, prices or keys. */
export interface RepairReminderRow {id:number;receivedAt:number;revision:string;title:string}

/** One short line for the reminder: the device model, else its type, else «جهاز» — never the ticket number. */
export function reminderTitle(model:string|null|undefined,type:string|null|undefined):string{
 const clean=(v:string|null|undefined)=>String(v??'').replace(/\s+/g,' ').trim().slice(0,32).trim();
 return `متابعة صيانة: ${clean(model)||clean(type)||'جهاز'}`;
}

export async function repairReminderSnapshot(db:ADb):Promise<RepairReminderRow[]>{
 const rows=await db.all<{id:number;received_at:string;device_model:string|null;device_type:string|null;revision:number}>(`SELECT r.id,r.received_at,r.device_model,r.device_type,COALESCE((SELECT MAX(h.id) FROM repair_status_history h WHERE h.repair_id=r.id),0) AS revision FROM repairs r WHERE r.deleted_at IS NULL AND r.status='in_repair' ORDER BY r.id`);
 return rows.map(r=>{const at=Date.parse(r.received_at);if(!Number.isSafeInteger(r.id)||r.id<=0||!Number.isFinite(at)||at<=0)throw Error('invalid reminder state');return {id:r.id,receivedAt:at,revision:`${r.revision}:${at}`,title:reminderTitle(r.device_model,r.device_type)};});
}
