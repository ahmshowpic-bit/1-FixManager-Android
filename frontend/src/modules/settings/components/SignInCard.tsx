import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { signOutQueue, signedInUser } from '@/lib/firebaseAuth';
import { linkGoogleAccount } from '@/lib/linkAccount';

/**
 * «اربط حساب Google»: one consent, and it does both things he needs — who he is, and the Drive folder the backup goes to.
 * Nothing here is required: the app works fully on the device without it, and this card is what turns the queue on.
 * His words, not ours: the button says what it does, and the line under it says what happens if he never taps it.
 */
export function SignInCard() {
  const [busy, setBusy] = useState(false);
  const user = signedInUser();

  const connect = async (): Promise<void> => {
    setBusy(true);
    try {
      // the same one link the sync card and the home prompt use: consent, queue sign-in, backup scope
      const r = await linkGoogleAccount();
      toast.success(`تم ربط حساب Google. المزامنة شغالة. (${r.uid.slice(0, 6)})`);
    } catch (e) {
      const m = (e as Error)?.message ?? '';
      if (m === 'cancelled') toast('اتلغى الربط. تقدر تجرب تاني في أي وقت.');
      else toast.error(`ما قدرناش نربط الحساب. ${m}`);
    } finally { setBusy(false); }
  };

  return (
    <Card className="p-4">
      <h2 className="text-lg font-bold">اربط حساب Google</h2>
      <p className="mt-1 text-xs leading-6 text-muted">
        لما تربط حسابك، التغييرات بتمشي بين الموبايل والكومبيوتر لوحدها، والنسخة الاحتياطية بتتحفظ على Drive.
        لو ما ربطتش، البرنامج شغال عادي على الجهاز ده لوحده، ومفيش حاجة بتضيع.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {user ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void signOutQueue()}>فصل الحساب</Button>
        ) : (
          <Button size="sm" disabled={busy} onClick={() => void connect()}>{busy ? 'جارٍ الربط…' : 'اربط بحساب Google'}</Button>
        )}
      </div>
      <p className="mt-2 text-[11px] leading-6 text-muted">
        موافقة واحدة من جوجل بتغطي الاتنين: مين حضرتك، وفولدر النسخة الاحتياطية. مش بنشوف كلمة سر ولا بنخزّنها.
      </p>
    </Card>
  );
}
