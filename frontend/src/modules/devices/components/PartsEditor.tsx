import { Trash2 } from 'lucide-react';
import { MoneyInput } from '@/components/MoneyInput';
import { itemLabel } from '@/lib/itemName';
import { formatEgp } from '@/lib/money';
import { unitPriceOf, type PartRow } from '../lib/repairForm';

/** Rows of parts: one piece of each (quantity is fixed at 1), editable unit price, total, remove. */
export function PartsEditor({ parts, errors, onChange }: {
  parts: PartRow[]; errors: Record<string, string>; onChange: (parts: PartRow[]) => void;
}) {
  if (!parts.length) return <p className="rounded-lg border border-dashed border-border p-4 text-center text-sm text-muted">لم تُضف أي قطعة بعد</p>;
  const set = (key: string, patch: Partial<PartRow>) => onChange(parts.map((p) => (p.key === key ? { ...p, ...patch } : p)));
  return (
    <ul className="divide-y divide-border rounded-lg border border-border" aria-label="القطع المستخدمة">
      {parts.map((p) => {
        const err = errors[`part-${p.key}`];
        return (
          <li key={p.key} className="space-y-2 px-3 py-2.5">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold break-words">{itemLabel(p.name, p.brand)}</div>
                <div className={err ? 'text-xs text-danger' : 'text-xs text-muted'}>{err ?? `المتاح: ${p.available}`}</div>
              </div>
              <button type="button" aria-label={`حذف ${itemLabel(p.name, p.brand)}`} onClick={() => onChange(parts.filter((x) => x.key !== p.key))} className="rounded-md p-1.5 text-muted hover:bg-danger-soft hover:text-danger"><Trash2 size={18} /></button>
            </div>
            <div className="flex items-end gap-2">
              <label className="flex min-w-[6.5rem] flex-1 flex-col gap-1 text-xs font-semibold text-muted">
                سعر القطعة (ج.م)
                <MoneyInput data-part-price aria-label={`سعر الوحدة — ${itemLabel(p.name, p.brand)}`} className="h-10 px-2 text-base text-foreground" value={unitPriceOf(p)} onChange={(v) => set(p.key, { unitPrice: v ?? 0 })} />
              </label>
              <div className="flex shrink-0 flex-col gap-1 text-xs font-semibold text-muted">
                الإجمالي
                <div className="flex h-10 items-center text-sm font-bold text-foreground" data-part-total>{formatEgp(unitPriceOf(p))}</div>
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
