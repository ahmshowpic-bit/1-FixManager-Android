import type {ADb} from '../../../backend/src/core/database/adb';
/** Complete local state, not the paginated repair board. No customer names, prices or keys. */
export interface RepairReminderRow {id:number;receivedAt:number;revision:string}
export async function repairReminderSnapshot(db:ADb):Promise<RepairReminderRow[]>{
 const rows=await db.all<{id:number;received_at:string;revision:number}>(`SELECT r.id,r.received_at,COALESCE((SELECT MAX(h.id) FROM repair_status_history h WHERE h.repair_id=r.id),0) AS revision FROM repairs r WHERE r.deleted_at IS NULL AND r.status='in_repair' ORDER BY r.id`);
 return rows.map(r=>{const at=Date.parse(r.received_at);if(!Number.isSafeInteger(r.id)||r.id<=0||!Number.isFinite(at)||at<=0)throw Error('invalid reminder state');return {id:r.id,receivedAt:at,revision:`${r.revision}:${at}`};});
}
