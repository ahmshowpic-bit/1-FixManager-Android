import { useQuery, useQueryClient } from '@tanstack/react-query';
import { History, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { settingsApi } from '@/api/settings';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { formatDateTime } from '@/lib/dates';
import { formatBytes } from '../lib/backupForm';

const key = ['settings', 'safety-copies'] as const;

/** «pre-migration-v18-to-v19-…db» → «قبل تحديث النسخة 19»: what the copy is for, in the owner's words. */
const copyLabel = (name: string): string => {
  const to = /-to-v(\d+)-/.exec(name)?.[1];
  return to ? `قبل تحديث النسخة ${Number(to)}` : 'نسخة ما قبل تحديث';
};

/**
 * Phone only: the encrypted copy the app takes by itself before a schema update touches the shop's data.
 * «استرجاع» puts one back exactly as it was (same key, no password), and the app restarts on the restored data.
 * Nothing here is needed for a normal day; it exists for the day an update goes wrong.
 */
export function SafetyCopyCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: key, queryFn: settingsApi.safetyCopies });
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const copies = q.data ?? [];

  const restore = async (name: string): Promise<void> => {
    setBusy(true);
    try {
      await settingsApi.restoreSafetyCopy(name);
      toast.success('تم استرجاع البيانات. التطبيق هيعيد التشغيل');
      setTimeout(() => window.location.reload(), 1200);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'تعذّر الاسترجاع');
      setBusy(false);
      setConfirm(null);
      void qc.invalidateQueries({ queryKey: key });
    }
  };

  if (q.isError) return <Card className="p-4"><h2 className="text-lg font-bold">نسخ ما قبل التحديث</h2><p className="mt-2 text-sm text-muted">تعذّر قراءة القائمة.</p></Card>;

  return (
    <Card className="p-4">
      <h2 className="flex items-center gap-2 text-lg font-bold"><History size={18} aria-hidden="true" />نسخ ما قبل التحديث</h2>
      <p className="mt-1 text-xs leading-6 text-muted">التطبيق بياخد نسخة مشفّرة من بياناتك قبل أي تحديث يغيّر قاعدة البيانات، ويحتفظ بآخر ٣ نسخ. لو تحديث عمل مشكلة، استرجع النسخة اللي قبله من هنا.</p>
      {copies.length === 0 ? <p className="mt-3 text-sm text-muted">مفيش نسخ محفوظة (لسه مفيش تحديث غيّر قاعدة البيانات).</p> : (
        <ul className="mt-3 divide-y divide-border">
          {copies.map((c) => (
            <li key={c.name} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-bold" title={c.name}>{copyLabel(c.name)}</div>
                <div className="truncate text-xs text-muted">{formatDateTime(c.createdAt)} · {formatBytes(c.size)}</div>
              </div>
              {confirm === c.name ? (
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="danger" disabled={busy} onClick={() => void restore(c.name)}>تأكيد الاسترجاع</Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm(null)}>إلغاء</Button>
                </div>
              ) : (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm(c.name)}><RotateCcw size={14} aria-hidden="true" />استرجاع</Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
