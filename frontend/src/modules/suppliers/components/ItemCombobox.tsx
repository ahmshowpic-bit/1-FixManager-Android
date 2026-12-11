import type { ItemSearchResult, StockAlert } from '@shared/types/inventory';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { inventoryApi } from '@/api/inventory';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { compatText, itemLabel } from '@/lib/itemName';
import { formatEgp } from '@/lib/money';
import { useDebounced } from '@/modules/devices/hooks/useDebounced';

/**
 * Type-ahead over the inventory. With nothing typed it offers the most used items (nothing to type for the usual stock);
 * when the typed name is not in the inventory the last option adds it as a NEW item. ↑ ↓ Enter Esc work.
 */
export function ItemCombobox({ lineKey, onPickItem, onPickNew, autoFocus, invalid, shortages = [], onPickShortage }: {
  lineKey: number; onPickItem: (it: ItemSearchResult) => void; onPickNew: (name: string) => void; autoFocus?: boolean; invalid?: boolean;
  /** Out-of-stock and low items: the «نواقص» view of this list (search filters inside it). */
  shortages?: StockAlert[]; onPickShortage?: (a: StockAlert) => void;
}) {
  const [view, setView] = useState<'all' | 'short'>('all');
  const listRef = useRef<HTMLUListElement>(null);
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const q = useDebounced(text.trim(), 200);
  const res = useQuery({ queryKey: ['inventory', 'invoice-pick', q], queryFn: () => inventoryApi.searchItems({ q, limit: 8 }), enabled: open });
  const name = text.trim();
  const short = view === 'short';
  const shortRows = short ? shortages.filter((a) => `${a.name} ${a.brand ?? ''}`.toLowerCase().includes(name.toLowerCase())) : [];
  const rows = short ? [] : (res.data ?? []);
  const exact = rows.some((r) => r.name.trim().toLowerCase() === name.toLowerCase());
  const canAdd = !short && name.length > 0 && !exact;
  const count = short ? shortRows.length : rows.length + (canAdd ? 1 : 0);

  const pick = (i: number) => {
    if (short) { const a = shortRows[i]; if (a) onPickShortage?.(a); }
    else { const it = rows[i]; if (it) onPickItem(it); else if (canAdd) onPickNew(name); }
    setText(''); setOpen(false); setActive(0); setView('all');
  };

  // the list opens under the field: keep all of it above the keyboard
  useEffect(() => {
    if (!open) return undefined;
    const t = window.setTimeout(() => listRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 300);
    return () => window.clearTimeout(t);
  }, [open, view, count]);

  return (
    <div className="relative">
      <Input
        data-line={lineKey} data-field="item" autoFocus={autoFocus} role="combobox" aria-expanded={open} aria-autocomplete="list" aria-invalid={invalid}
        placeholder="ابحث عن صنف" value={text} autoComplete="off"
        onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
        onChange={(e) => { setText(e.target.value); setOpen(true); setActive(0); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((a) => Math.min(a + 1, Math.max(count - 1, 0))); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          else if (e.key === 'Enter' && open && count > 0) { e.preventDefault(); pick(active); }
          else if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); }
        }}
      />
      {open && (
        <ul ref={listRef} role="listbox" aria-label="أصناف المخزون" className="absolute inset-x-0 top-full z-30 mt-1 max-h-[min(16rem,34dvh)] overflow-auto rounded-lg border border-border bg-card shadow-lg">
          {shortages.length > 0 && onPickShortage && (
            <li role="presentation" className="flex items-center gap-2 border-b border-border bg-background px-3 py-1">
              <span className="text-xs font-bold text-muted">عرض:</span>
              {([['all', 'الكل'], ['short', `نواقص (${shortages.length})`]] as const).map(([v, label]) => (
                <button key={v} type="button" tabIndex={-1} aria-pressed={view === v} onMouseDown={(e) => e.preventDefault()} onClick={() => { setView(v); setActive(0); }}
                  className={cn('rounded-full border px-2.5 py-0.5 text-xs font-bold', view === v ? 'border-primary bg-primary text-white' : 'border-border bg-card text-foreground')}>{label}</button>
              ))}
            </li>
          )}
          {!short && res.isPending && <li className="p-3 text-sm text-muted">جارٍ البحث…</li>}
          {!short && !res.isPending && count === 0 && <li className="p-3 text-sm text-muted">المخزون فارغ. اكتب اسم الصنف لإضافته.</li>}
          {short && count === 0 && <li className="p-3 text-sm text-muted">لا توجد نواقص{name ? ` لـ "${name}"` : ''}.</li>}
          {shortRows.map((a, i) => (
            <li key={a.itemId} role="option" aria-selected={i === active} onMouseDown={(e) => { e.preventDefault(); pick(i); }} onMouseEnter={() => setActive(i)}
              className={cn('flex cursor-pointer items-center justify-between gap-3 px-3 py-2', i === active && 'bg-primary-soft')}>
              <span className="font-semibold">{itemLabel(a.name, a.brand)}</span>
              <span className={cn('whitespace-nowrap text-xs font-bold', a.quantity === 0 ? 'text-danger' : 'text-warning')}>{a.quantity === 0 ? 'نافد' : `باقي ${a.quantity}`}</span>
            </li>
          ))}
          {rows.map((it, i) => (
            <li key={it.id} role="option" aria-selected={i === active} onMouseDown={(e) => { e.preventDefault(); pick(i); }} onMouseEnter={() => setActive(i)}
              className={cn('cursor-pointer border-b border-border/50 px-3 py-1.5 leading-snug', i === active && 'bg-primary-soft')}>
              <span className="block text-[13px] font-semibold">{itemLabel(it.name, it.brand)}</span>
              <span className="block text-[11px] text-muted">متاح {it.quantity} · جملة {formatEgp(it.purchasePrice)}</span>
              {[it.categoryName, compatText(it.compatibleModels, 40)].filter(Boolean).length > 0 && <span className="block text-[11px] text-muted">{[it.categoryName, compatText(it.compatibleModels, 40)].filter(Boolean).join(' · ')}</span>}
            </li>
          ))}
          {canAdd && (
            <li role="option" aria-selected={active === rows.length} onMouseDown={(e) => { e.preventDefault(); pick(rows.length); }} onMouseEnter={() => setActive(rows.length)}
              className={cn('flex cursor-pointer items-center gap-2 border-t border-border px-3 py-2.5 font-semibold text-primary', active === rows.length && 'bg-primary-soft')}>
              <Plus size={16} />إضافة «{name}» كصنف جديد في المخزون
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
