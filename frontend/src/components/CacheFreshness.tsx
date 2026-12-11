import { useQueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { PERSONAL_ANDROID } from '@/lib/personalEdition';

const ROOTS = ['dashboard','inventory','treasury','reports','repairs','customers','suppliers'];
/** Cached figures remain visibly marked while a fresh read is pending or failed. */
export function CacheFreshness() {
  const qc=useQueryClient(), cache=qc.getQueryCache();
  const state=useSyncExternalStore(cb=>cache.subscribe(cb),()=>{
    const active=cache.findAll().filter(q=>q.isActive() && ROOTS.includes(String(q.queryKey[0])) && q.state.data!==undefined);
    return active.some(q=>q.state.status==='error') ? 'error' : active.some(q=>q.state.fetchStatus==='fetching') ? 'refresh' : '';
  });
  if(!PERSONAL_ANDROID || !state)return null;
  return <div role="status" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning">
    <span>{state==='error'?'تعذّر تحديث بعض البيانات. المعروض آخر بيانات محفوظة في الجلسة، وليس تأكيدًا للأرصدة الحالية.':'جارٍ تحديث البيانات. المعروض آخر نسخة محفوظة في الجلسة.'}</span>
    {state==='error'&&<button type="button" className="min-h-11 font-bold underline" onClick={()=>void qc.refetchQueries({type:'active',predicate:q=>ROOTS.includes(String(q.queryKey[0]))&&q.state.status==='error'})}>إعادة المحاولة</button>}
  </div>;
}
