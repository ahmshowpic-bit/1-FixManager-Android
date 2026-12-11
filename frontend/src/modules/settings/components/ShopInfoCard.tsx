import { PERSONAL_ANDROID } from '@/lib/personalEdition';
import { SHOP_NAME_LIMIT, shopNameLength, shopNameError, singleLineShopName } from '@shared/shopName';
import type { SettingsData } from '@shared/types/settings';
import { useState } from 'react';
import { toast } from 'sonner';
import { settingsApi } from '@/api/settings';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Input } from '@/components/ui/input';
import { useSettingsWrite } from '../hooks/useSettings';
import { DeveloperBadge } from './DeveloperBadge';
import { WebsiteButton } from './WebsiteButton';

export function ShopInfoCard({ settings }: { settings: SettingsData }) {
  const [name, setName] = useState(settings.shopName);
  const [phone, setPhone] = useState(settings.shopPhone);
  const [address, setAddress] = useState(settings.shopAddress);
  const [error, setError] = useState('');
  const dirty = name.trim() !== settings.shopName || phone.trim() !== settings.shopPhone || address.trim() !== settings.shopAddress;

  const save = useSettingsWrite(() => settingsApi.update({ ...(!PERSONAL_ANDROID || name !== settings.shopName ? {shopName: PERSONAL_ANDROID ? singleLineShopName(name) : name.trim()} : {}), shopPhone: phone.trim(), shopAddress: address.trim() }), () => toast.success('تم حفظ بيانات المحل'));
  const submit = () => { if (PERSONAL_ANDROID && name !== settings.shopName) { const e=shopNameError(name); if(e)return setError(e); } else if(!PERSONAL_ANDROID && !name.trim()) return setError('اسم المحل مطلوب'); setError(''); save.mutate(undefined); };

  const changeName = (value: string) => {
    if(!PERSONAL_ANDROID){setName(value);return;}
    const clean=value.replace(/\s/gu,' ');
    if(shopNameLength(clean)>SHOP_NAME_LIMIT && shopNameLength(clean)>=shopNameLength(name)){setError('وصلت للحد الأقصى: 40 حرفًا. اختصر الاسم لإضافة حروف.');return;}
    setName(clean);setError('');
  };
  return (
    <Card className="space-y-2.5 p-3">
      <h2 className="text-lg font-bold">بيانات المحل</h2>
      <div className="grid grid-cols-2 gap-3">
        <Field label="اسم المحل (يظهر في التقارير والواجهة)" htmlFor="st-name" required error={error || undefined} className="col-span-2"><Input id="st-name" placeholder={PERSONAL_ANDROID ? 'اكتب اسم محلك' : 'AHMED FIX PRO'} value={name} aria-describedby={PERSONAL_ANDROID?'st-name-count':undefined} onChange={(e) => changeName(e.target.value)} onPaste={PERSONAL_ANDROID?(e)=>{e.preventDefault();const input=e.currentTarget,start=input.selectionStart??name.length,end=input.selectionEnd??start;changeName(name.slice(0,start)+e.clipboardData.getData('text').replace(/\s+/gu,' ')+name.slice(end));}:undefined} />{PERSONAL_ANDROID&&<p id="st-name-count" className={`mt-1 text-xs ${shopNameLength(name)>SHOP_NAME_LIMIT?'text-warning':'text-muted'}`}><bdi>{shopNameLength(name)} / {SHOP_NAME_LIMIT}</bdi>{shopNameLength(name)>SHOP_NAME_LIMIT?' · الاسم القديم محفوظ كما هو. اختصره عند تعديله، ويمكنك حفظ الهاتف والعنوان بدونه.':''}</p>}</Field>
        <Field label="رقم الهاتف" htmlFor="st-phone"><Input id="st-phone" dir="ltr" className="text-right" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
        <Field label="العنوان" htmlFor="st-address"><Input id="st-address" value={address} onChange={(e) => setAddress(e.target.value)} /></Field>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button disabled={!dirty || save.isPending} onClick={submit}>{save.isPending ? 'جارٍ الحفظ…' : 'حفظ'}</Button>
        <div className="flex flex-wrap items-center gap-2">
          <WebsiteButton />
          <DeveloperBadge />
        </div>
      </div>
    </Card>
  );
}
