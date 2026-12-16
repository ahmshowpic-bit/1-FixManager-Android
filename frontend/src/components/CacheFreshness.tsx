import { useQueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { PERSONAL_ANDROID } from '@/lib/personalEdition';

const ROOTS = ['dashboard','inventory','treasury','reports','repairs','customers','suppliers'];
export type Freshness = '' | 'refresh' | 'error';

/**
 * What the banner is allowed to say. The «جارٍ تحديث البيانات» banner is gone by his instruction: a yellow strip on every
 * load is noise he never asked for. Only a read that actually failed is shown, with the way to retry it. The freshness
 * state itself is unchanged — it is still computed below, it is just no longer announced.
 */
export function visibleBanner(state: Freshness): { message: string; retry: true } | null {
  if (state !== 'error') return null;
  return { message: 'تعذّر تحديث بعض البيانات. المعروض آخر بيانات محفوظة في الجلسة، وليس تأكيدًا للأرصدة الحالية.', retry: true };
}

/** Cached figures are marked only when a read actually failed. */
export function CacheFreshness() {
  const qc=useQueryClient(), cache=qc.getQueryCache();
  const state=useSyncExternalStore(cb=>cache.subscribe(cb),(): Freshness=>{
    const active=cache.findAll().filter(q=>q.isActive() && ROOTS.includes(String(q.queryKey[0])) && q.state.data!==undefined);
    return active.some(q=>q.state.status==='error') ? 'error' : active.some(q=>q.state.fetchStatus==='fetching') ? 'refresh' : '';
  });
  const banner=visibleBanner(state);
  if(!PERSONAL_ANDROID || !banner)return null;
  return <div role="status" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning">
    <span>{banner.message}</span>
    <button type="button" className="min-h-11 font-bold underline" onClick={()=>void qc.refetchQueries({type:'active',predicate:q=>ROOTS.includes(String(q.queryKey[0]))&&q.state.status==='error'})}>إعادة المحاولة</button>
  </div>;
}
