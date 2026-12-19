import type { StockStatus } from '@shared/types/enums';
import type { InventoryItem } from '@shared/types/inventory';
import { ITEM_CONDITION_LABEL, ITEM_ORIGIN_LABEL } from '@shared/types/enums';
import { ClipboardCheck, History, Pencil, ShoppingCart, Trash2 } from 'lucide-react';
import { ActionMenu } from '@/components/ActionMenu';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { itemLabel } from '@/lib/itemName';
import { STOCK_LABEL, STOCK_STYLE } from '@/lib/labels';
import { formatEgp } from '@/lib/money';
import { itemBrandTheme } from '../lib/brands';
import { BrandBadge } from './BrandBadge';

const th = 'whitespace-nowrap px-3 py-3 text-start text-[13px] font-bold text-foreground';
const td = 'px-3 py-4 align-middle';
const QTY_COLOR: Record<StockStatus, string> = { ok: 'text-foreground', low: 'text-warning', out: 'text-danger' };

/** «يناسب:» followed by every compatible model. The card grows and the chips wrap, so no compatibility is hidden or clipped. */
function CompatChips({ models, compact = false }: { compact?: boolean; models: NonNullable<InventoryItem['compatibleModels']> }) {
  const names = models.map((m) => (typeof m === 'string' ? m : m.name)).filter(Boolean);
  if (!names.length) return null;
  const chip = 'max-w-full break-words rounded-md border border-border bg-background px-1.5 py-0.5 text-xs font-bold leading-4 text-foreground [overflow-wrap:anywhere]';
  return (
    <div data-compatible-models className={`${compact ? "mt-1" : "mt-1.5"} flex min-w-0 flex-wrap items-center gap-1`}>
      <span className="shrink-0 text-xs font-extrabold text-foreground">يناسب:</span>
      {names.map((n) => <span key={n} className={chip}>{n}</span>)}
    </div>
  );
}

const SPEC_BASE = 'inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-bold leading-4';
const COND_STYLE = { new: 'bg-emerald-50 text-emerald-700', refurbished: 'bg-amber-50 text-amber-700', used: 'bg-slate-100 text-slate-600' } as const;
/** Part details that matter when choosing a part: screen type, frame, condition, origin. Only the ones that are set are shown. */
function SpecChips({ it }: { it: InventoryItem }) {
  return (
    <div data-item-specs className="mt-1 flex flex-wrap items-center gap-1" dir="rtl">
      {it.screenType && <span className={`${SPEC_BASE} bg-sky-50 text-sky-700`} dir="ltr">{it.screenType}</span>}
      {it.hasFrame != null && <span className={`${SPEC_BASE} border border-border bg-background text-foreground`}>{it.hasFrame ? 'بإطار' : 'بدون إطار'}</span>}
      <span className={`${SPEC_BASE} ${COND_STYLE[it.condition]}`}>{ITEM_CONDITION_LABEL[it.condition]}</span>
      {it.origin && <span className={`${SPEC_BASE} ${it.origin === 'original' ? 'bg-indigo-50 text-indigo-700' : 'bg-slate-100 text-slate-600'}`}>{ITEM_ORIGIN_LABEL[it.origin]}</span>}
    </div>
  );
}

export const stockStatusOf = (it: Pick<InventoryItem, 'quantity' | 'minQuantity'>): StockStatus =>
  it.quantity === 0 ? 'out' : it.quantity <= it.minQuantity ? 'low' : 'ok';

export interface ItemActions { onEdit: (it: InventoryItem) => void; onBuy: (it: InventoryItem) => void; onAdjust: (it: InventoryItem) => void; onHistory: (it: InventoryItem) => void; onDelete: (it: InventoryItem) => void }

export function ItemsTable({ rows, actions }: { rows: InventoryItem[]; actions: ItemActions }) {
  return (
    <>
      <div className="space-y-2 bg-slate-100/80 p-2 md:hidden" data-compact-inventory>
        {rows.map(it => {
          const st = stockStatusOf(it), theme = itemBrandTheme(it.brand, it.name);
          return <article key={it.id} data-item-card className="relative min-w-0 rounded-[15px] border border-border bg-card px-3 py-2 shadow-sm" style={{borderInlineStartWidth:4,borderInlineStartColor:theme.border,boxShadow:`0 5px 12px -4px ${theme.border}45, 0 2px 5px #0f172a18`,backgroundImage:`linear-gradient(110deg, transparent 50%, ${theme.border}0d)`}}>
            <div className="flex min-w-0 items-start justify-between gap-2" dir="ltr">
              <div className="min-w-0 flex-1">
                <h3 className="max-w-full break-words pb-1.5 text-left text-[17px] font-black leading-6" dir="rtl" style={{overflowWrap:'anywhere'}}><bdi dir="auto" className="rounded-md px-2 py-0.5" style={{backgroundColor:theme.bg,color:theme.fg,boxDecorationBreak:'clone'}}>{itemLabel(it.name, it.brand)}</bdi></h3>
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1"><span className="text-xs font-semibold text-foreground/75">{it.categoryName || '—'}</span><span className="text-[11px] font-semibold text-foreground/65">حد أدنى {it.minQuantity}</span></div>
                <SpecChips it={it} />
              </div>
              <div className="shrink-0 text-center"><span className={`block text-2xl font-black leading-6 ${QTY_COLOR[st]}`}>{it.quantity}</span><span className={`rounded px-1.5 py-0.5 text-[11px] font-extrabold ${STOCK_STYLE[st]}`}>{STOCK_LABEL[st]}</span></div>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-1 gap-y-0 border-t border-border/70 pt-0.5" dir="ltr">
              <div className="flex min-w-0 flex-wrap gap-x-3 gap-y-0 text-[13px] leading-5" dir="rtl"><div><span className="font-semibold text-foreground/70">جملة </span><bdi className="font-extrabold text-foreground">{formatEgp(it.purchasePrice)}</bdi></div><div><span className="font-semibold text-foreground/70">بيع </span><bdi className="text-[15px] font-black text-info">{formatEgp(it.sellPrice)}</bdi></div></div>
              <div className="ml-auto flex shrink-0 items-center" dir="rtl">
                <Button variant="ghost" size="icon" className="h-11 w-11 text-blue-700" aria-label={`شراء ${itemLabel(it.name,it.brand)} من الدرج`} onClick={()=>actions.onBuy(it)}><ShoppingCart size={18}/></Button>
                <ActionMenu triggerClassName="h-11 w-11" label={`المزيد لـ ${itemLabel(it.name,it.brand)}`} entries={[
                  {label:'جرد / تسوية الكمية',icon:<ClipboardCheck size={16}/>,onSelect:()=>actions.onAdjust(it)},
                  {label:'سجل الحركات',icon:<History size={16}/>,onSelect:()=>actions.onHistory(it)},
                  {label:'تعديل',icon:<Pencil size={16}/>,onSelect:()=>actions.onEdit(it)},
                  {label:'حذف',icon:<Trash2 size={16}/>,onSelect:()=>actions.onDelete(it),danger:true},
                ]}/>
              </div>
            </div>
            {!!it.compatibleModels?.length && <CompatChips models={it.compatibleModels} compact/>}
            {it.notes&&<p className="mt-1 break-words text-[11px] font-medium leading-4 text-foreground/70 [overflow-wrap:anywhere]">{it.notes}</p>}
            {it.internalCode&&<p className="mt-1 break-words pb-0.5 text-[11px] font-medium text-foreground/70 [overflow-wrap:anywhere]" dir="auto">كود: {it.internalCode}</p>}
          </article>;
        })}
      </div>
    <div className="hidden overflow-x-auto md:block">
      <table className="mobile-record-table w-full min-w-[900px] text-sm">
        <thead className="border-b border-border bg-surface">
          <tr>
            <th scope="col" className={th}>الصنف</th><th scope="col" className={th}>التصنيف</th><th scope="col" className={th}>الكمية</th>
            <th scope="col" className={th}>سعر الجملة</th><th scope="col" className={th}>سعر البيع</th><th scope="col" className={th}>إجراءات</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((it) => {
            const st = stockStatusOf(it);
            return (
              <tr key={it.id} className="hover:bg-surface">
                <td data-label="الصنف" className={td}>
                  <div className="flex flex-wrap items-center gap-2.5"><BrandBadge brand={it.brand} /><span className="min-w-0 break-words text-[17px] font-bold text-foreground [overflow-wrap:anywhere]">{it.name}</span></div>
                  {it.internalCode && <div className="mt-0.5 break-words text-xs font-semibold text-foreground/70 [overflow-wrap:anywhere]">كود: {it.internalCode}</div>}
                  <SpecChips it={it} />
                  {it.notes && <p className="mt-1 max-w-md break-words text-xs leading-5 text-foreground/70 [overflow-wrap:anywhere]">{it.notes}</p>}
                  {it.compatibleModels && it.compatibleModels.length > 0 && <CompatChips models={it.compatibleModels} />}
                </td>
                <td data-label="التصنيف" className={td}>{it.categoryName ? <span className="rounded-full bg-background px-3 py-1 text-[13px] font-semibold text-foreground">{it.categoryName}</span> : '—'}</td>
                <td data-label="الكمية" className={td}>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className={`text-[22px] font-extrabold leading-none ${QTY_COLOR[st]}`}>{it.quantity}</span>
                    <div>
                      <Badge className={STOCK_STYLE[st]}>{STOCK_LABEL[st]}</Badge>
                      <div className="mt-0.5 text-xs font-medium text-foreground/70">الحد الأدنى {it.minQuantity}</div>
                    </div>
                  </div>
                </td>
                <td data-label="سعر الجملة" className={`${td} text-[15px] font-semibold text-foreground`}>{formatEgp(it.purchasePrice)}</td>
                <td data-label="سعر البيع" className={`${td} text-[17px] font-bold text-info`}>{formatEgp(it.sellPrice)}</td>
                <td data-label="إجراءات" className={td}>
                  <div className="flex items-center gap-0.5">
                    <Button size="icon" variant="ghost" title="شراء من الدرج" aria-label={`شراء ${itemLabel(it.name, it.brand)} من الدرج`} onClick={() => actions.onBuy(it)}><ShoppingCart size={16} /></Button>
                    <ActionMenu label={`المزيد لـ ${itemLabel(it.name, it.brand)}`} entries={[
                      { label: 'جرد / تسوية الكمية', icon: <ClipboardCheck size={16} />, onSelect: () => actions.onAdjust(it) },
                      { label: 'سجل الحركات', icon: <History size={16} />, onSelect: () => actions.onHistory(it) },
                      { label: 'تعديل', icon: <Pencil size={16} />, onSelect: () => actions.onEdit(it) },
                      { label: 'حذف', icon: <Trash2 size={16} />, onSelect: () => actions.onDelete(it), danger: true },
                    ]} />
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
    </>
  );
}
