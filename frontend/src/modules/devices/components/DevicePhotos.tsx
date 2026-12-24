import { ImageOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { repairsApi, type DevicePhoto } from '@/api/repairs';
import { deviceNumberOf, loadPhoto, type PhotoLoad } from '@/lib/devicePhotos';
import { DialogShell } from '@/components/ui/dialog';

function Thumb({ photo, onOpen, onMissing }: { photo: DevicePhoto; onOpen: (src: string) => void; onMissing: (id: number) => void }) {
  const [res, setRes] = useState<PhotoLoad | undefined>(undefined);
  const [tries, setTries] = useState(0);
  useEffect(() => { let on = true; setRes(undefined); void loadPhoto(photo.fileName).then((s) => { if (on) { setRes(s); if (s.state === 'missing') onMissing(photo.id); } }); return () => { on = false; };   // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photo.fileName, tries]);
  if (res === undefined) return <div className="aspect-square animate-pulse rounded-lg bg-border" />;
  if (res.state === 'missing') return <div data-photo-missing className="flex aspect-square flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border bg-background p-1 text-center text-[11px] text-muted"><ImageOff size={18} />غير موجودة</div>;
  if (res.state === 'error') return <button type="button" data-photo-error onClick={() => setTries((n) => n + 1)} className="flex aspect-square flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-danger/40 bg-danger-soft p-1 text-center text-[11px] text-danger"><ImageOff size={18} />تعذّر، اضغط</button>;
  return <button type="button" onClick={() => onOpen(res.src)} className="aspect-square overflow-hidden rounded-lg border border-border"><img src={res.src} alt="صورة الجهاز" className="size-full object-cover" /></button>;
}

/**
 * The pictures taken when the device was received. Shows nothing when there are none — except when the record says there ARE
 * pictures on the phone and this device has none of the files (the computer, or a phone after a reinstall): then it says how
 * many, because the files stay on the phone and nothing is uploaded.
 */
export function DevicePhotos({ deviceCode, photoCount = 0 }: { deviceCode: string; photoCount?: number }) {
  // read by the device's own number, the same key the save writes with (a row id above 2^53 is not exact in a URL)
  const number = deviceNumberOf(deviceCode);
  const q = useQuery({ queryKey: ['repair-photos', number], queryFn: () => repairsApi.photosByNumber(number) });
  const [big, setBig] = useState<string | null>(null);
  const [missingIds, setMissingIds] = useState<number[]>([]);
  const rows = q.data ?? [];
  const missing = missingIds.length > 0;
  if (rows.length === 0) {
    if (photoCount > 0) {
      return (
        <section data-device-photos-elsewhere className="rounded-lg border border-dashed border-border p-3 text-xs leading-6 text-muted">
          توجد {photoCount.toLocaleString('en-US')} {photoCount === 1 ? 'صورة' : 'صور'} لهذا الجهاز على الهاتف. تبقى الصور على الهاتف ولا تُرفع.
        </section>
      );
    }
    return null;
  }
  return (
    <section data-device-photos className="space-y-1.5" aria-label="صور الجهاز">
      <h3 className="text-sm font-bold">صور الجهاز</h3>
      <div className="flex gap-2">{rows.map((p) => <div key={p.id} className="size-[72px] shrink-0"><Thumb photo={p} onOpen={setBig} onMissing={(id) => setMissingIds((m) => (m.includes(id) ? m : [...m, id]))} /></div>)}</div>
      {missing && <p className="text-[11px] leading-5 text-muted">الصورة غير موجودة على هذا الجهاز (بعد استرجاع أو إعادة تثبيت)</p>}
      <p className="text-[11px] text-muted">محفوظة على هذا الهاتف فقط، وتُحذف بعد ٣٠ يومًا من التسليم</p>
      <DialogShell open={big !== null} onOpenChange={(o) => { if (!o) setBig(null); }} title="صورة الجهاز">{big && <img src={big} alt="صورة الجهاز" className="mx-auto max-h-[70dvh] rounded-lg" />}</DialogShell>
    </section>
  );
}
