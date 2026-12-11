import type { SmartAlert } from './alerts';
/** Count active alert cards, not the unrelated underlying units or an invented unread inbox. */
export function bellState(alerts: Pick<SmartAlert,'tone'>[]) {
 const count=alerts.length,attention=alerts.some(a=>a.tone!=='success');
 return {count,attention,tone:count?(attention?'attention':'success'):'empty'};
}
