import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { customerError } from '@/lib/customerMessage';
import { toast } from 'sonner';
import { syncApi } from '@/api/sync';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { signOutQueue } from '@/lib/firebaseAuth';
import { linkGoogleAccount } from '@/lib/linkAccount';

/**
 * «اربط حساب Google»: one consent, and it does both things he needs — who he is, and the Drive folder the backup goes to.
 * Nothing here is required: the app works fully on the device without it, and this card is what turns the queue on.
 * His words, not ours: the button says what it does, and the line under it says what happens if he never taps it.
 *
 * Linked or not comes from the same status route the sync card reads — the live, validated session — never from a
 * one-off snapshot at render time. The snapshot is what let this card say «فصل الحساب» while the session was dead
 * and pairing was asking him to link.
 */
export function SignInCard() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const status = useQuery({ queryKey: ['sync', 'status'] as const, queryFn: syncApi.status });
  const linked = status.data ? status.data.signedIn === true || status.data.sessionActionNeeded === false : null;

  const refresh = (): void => { void qc.invalidateQueries({ queryKey: ['sync', 'status'] }); };

  const connect = async (): Promise<void> => {
    setBusy(true);
    try {
      // the same one link the sync card and the home prompt use: consent, queue sign-in, backup scope
      await linkGoogleAccount();
      toast.success('تم ربط حساب Google. المزامنة تعمل الآن.');
    } catch (e) {
      const m = (e as Error)?.message ?? '';
      if (m === 'cancelled') toast('تم إلغاء الربط. يمكنك المحاولة مرة أخرى في أي وقت.');
      else toast.error(customerError(e, 'تعذّر ربط الحساب. حاول مرة أخرى.'));
    } finally { setBusy(false); refresh(); }
  };

  const disconnect = async (): Promise<void> => {
    setBusy(true);
    try {
      await signOutQueue();
      toast.success('تم فصل الحساب. يعمل التطبيق الآن على هذا الجهاز فقط.');
    } finally { setBusy(false); refresh(); }
  };

  return (
    <Card className="p-4">
      <h2 className="text-lg font-bold">ربط حساب Google</h2>
      <p className="mt-1 text-xs leading-6 text-muted">
        عند ربط الحساب، تنتقل التغييرات تلقائيًا بين الهاتف والكمبيوتر، وتُحفظ النسخة الاحتياطية في Drive.
        دون ربط، يعمل التطبيق على هذا الجهاز فقط، ولا تضيع أي بيانات.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {linked === true ? (
          <>
            <span className="text-xs leading-6 text-muted">مرتبط بحساب Google</span>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void disconnect()}>فصل الحساب</Button>
          </>
        ) : linked === false ? (
          <Button size="sm" disabled={busy} onClick={() => void connect()}>{busy ? 'جارٍ الربط…' : 'ربط حساب Google'}</Button>
        ) : (
          <span className="text-xs leading-6 text-muted">جارٍ قراءة حالة الحساب…</span>
        )}
      </div>
      <p className="mt-2 text-[11px] leading-6 text-muted">
        موافقة واحدة من Google تشمل التحقق من الحساب ومجلد النسخة الاحتياطية. لا نطّلع على كلمة المرور ولا نخزّنها.
      </p>
    </Card>
  );
}
