import { ActionMenu } from '@/components/ActionMenu';
import { ErrorState } from '@/components/ErrorState';
import { PageLoader } from '@/components/PageLoader';
import type { SupplierRow } from '@shared/types/parties';
import { FileText, HandCoins, Pencil, Plus, ReceiptText, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { RowAction } from '@/components/RowAction';
import { Card } from '@/components/ui/card';
import { SearchInput } from '@/components/SearchInput';
import { cn } from '@/lib/cn';
import { formatEgp } from '@/lib/money';
import { useDebounced } from '@/modules/devices/hooks/useDebounced';
import { InvoiceDialog } from '../components/InvoiceDialog';
import { DeleteSupplierDialog } from '../components/DeleteSupplierDialog';
import { PaymentDialog } from '../components/PaymentDialog';
import { StatementDialog } from '../components/StatementDialog';
import { SupplierFormDialog } from '../components/SupplierFormDialog';
import { useSupplierList, useSupplierSummary } from '../hooks/useSuppliers';
import { LockedSection, useFeatureLocked } from '@/modules/license/components/FeatureLocked';

const th = 'whitespace-nowrap px-3 py-2.5 text-start text-xs font-bold text-muted';
const td = 'px-3 py-3 align-middle';

/** Filters live in the URL (?q=&owing=1). Suppliers are few, so there is no paging. */
export function SuppliersPage() {
  const [params, setParams] = useSearchParams();
  const owing = params.get('owing') === '1';
  const q = params.get('q') ?? '';

  const [form, setForm] = useState<SupplierRow | null | undefined>(undefined);   // undefined = closed, null = new
  const [buying, setBuying] = useState<SupplierRow | null>(null);
  const [paying, setPaying] = useState<SupplierRow | null>(null);
  const [statement, setStatement] = useState<SupplierRow | null>(null);
  const [deleting, setDeleting] = useState<SupplierRow | null>(null);

  const patch = (changes: Record<string, string | null>) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      for (const [k, v] of Object.entries(changes)) (v === null || v === '' ? n.delete(k) : n.set(k, v));
      return n;
    }, { replace: true });

  const [text, setText] = useState(q);
  const debounced = useDebounced(text, 150);
  useEffect(() => { if (debounced.trim() !== q) patch({ q: debounced.trim() || null }); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [debounced]);

  const suppliersLocked = useFeatureLocked('suppliers');
  const summary = useSupplierSummary(!suppliersLocked);
  const list = useSupplierList({ ...(q ? { q } : {}), ...(owing ? { owing: true } : {}) }, !suppliersLocked);
  // الأكبر مبلغًا (المتبقي) في الأعلى، ثم الأقل؛ وعند التساوي الأكبر مشتريات ثم الاسم
  const rows = useMemo(
    () => [...(list.data ?? [])].sort((a, b) => b.outstanding - a.outstanding || b.totalPurchases - a.totalPurchases || a.name.localeCompare(b.name, 'ar')),
    [list.data],
  );
  const filtered = !!(q || owing);
  const searching = text.trim().length > 0;
  const s = summary.data;
  const card = 'flex flex-col gap-1 rounded-xl border bg-card px-4 py-3 text-start shadow-[0_1px_2px_rgba(16,24,40,0.04)]';

  // the dialogs hold a snapshot of the row: refresh it from the list after a write so the debt shown is current
  const fresh = (r: SupplierRow | null) => (r ? rows.find((x) => x.id === r.id) ?? r : null);

  if (suppliersLocked) return <LockedSection title="الموردين" hint="فواتير الشراء ودفعات الموردين وكشوف حساباتهم." />;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-extrabold">الموردين</h1>
        {!searching && <Button onClick={() => setForm(null)}><Plus size={18} />مورد جديد</Button>}
      </div>

      {!searching && <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className={cn(card, 'border-border')}><span className="text-xs text-muted">عدد الموردين</span><span className="text-2xl font-extrabold">{s ? s.count : '—'}</span></div>
        <div className={cn(card, 'border-border')}><span className="text-xs text-muted">إجمالي المشتريات</span><span className="text-xl font-extrabold">{s ? formatEgp(s.totalPurchases) : '—'}</span></div>
        <div className={cn(card, 'border-border')}><span className="text-xs text-muted">المدفوع</span><span className="text-xl font-extrabold text-success">{s ? formatEgp(s.totalPaid) : '—'}</span></div>
        <button type="button" aria-pressed={owing} onClick={() => patch({ owing: owing ? null : '1' })} className={cn(card, owing ? 'border-warning ring-1 ring-warning' : 'border-border hover:border-warning/60')}>
          <span className="text-xs text-muted">مستحقات الموردين ({s ? s.owingCount : '—'})</span><span className="text-xl font-extrabold text-warning">{s ? formatEgp(s.outstanding) : '—'}</span>
        </button>
      </div>}

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b border-border p-3">
          <SearchInput aria-label="بحث في الموردين" placeholder="بحث بالاسم أو رقم الهاتف" value={text} onChange={(e) => setText(e.target.value)} />
          {filtered && <Button variant="ghost" onClick={() => { setText(''); setParams({}, { replace: true }); }}>مسح عوامل التصفية</Button>}
        </div>

        {list.isError ? <ErrorState title="تعذّر تحميل الموردين." error={list.error} onRetry={() => void list.refetch()} />
          : list.isPending ? <PageLoader />
          : rows.length === 0 ? (
            <div className="p-12 text-center">
              <p className="font-semibold">{filtered ? 'لا يوجد موردون مطابقون' : 'لا يوجد موردون بعد'}</p>
              <p className="mt-1 text-sm text-muted">{filtered ? 'غيّر البحث أو امسح عوامل التصفية.' : 'اضغط «مورد جديد» لإضافة أول مورد.'}</p>
            </div>
          ) : (
            <>
            <div className="space-y-3 bg-slate-100/80 p-2.5 md:hidden">
              {rows.map(r=><article key={r.id} data-supplier-card className="min-w-0 rounded-xl border border-indigo-200 border-s-4 border-s-primary bg-card px-3 py-2 shadow-[0_5px_12px_-4px_#4f46e540,0_2px_5px_#0f172a18]">
                <div className="flex items-start justify-between gap-2"><div className="min-w-0 flex-1"><button type="button" onClick={()=>setStatement(r)} className="min-h-11 max-w-full break-words text-start text-base font-extrabold text-primary" style={{overflowWrap:'anywhere'}} aria-label={`كشف حساب ${r.name}`}>{r.name}</button>{r.phone&&<p dir="ltr" className="text-start text-xs text-muted">{r.phone}</p>}</div>
                  <ActionMenu triggerClassName="h-11 w-11" label={`المزيد للمورد ${r.name}`} entries={[
                    {label:'تعديل بيانات المورد',icon:<Pencil size={16}/>,onSelect:()=>setForm(r)},
                    {label:'حذف المورد',icon:<Trash2 size={16}/>,onSelect:()=>setDeleting(r),danger:true},
                  ]}/>
                </div>
                <div className="my-1 grid grid-cols-3 gap-1 rounded-lg bg-background px-2 py-2">
                  <div className="min-w-0"><p className="text-[10px] text-muted">المشتريات</p><bdi className="block break-words text-xs font-bold">{formatEgp(r.totalPurchases)}</bdi></div>
                  <div className="min-w-0"><p className="text-[10px] text-muted">المدفوع</p><bdi className="block break-words text-xs font-bold text-success">{formatEgp(r.totalPaid)}</bdi></div>
                  <div className="min-w-0"><p className="text-[10px] text-muted">المتبقي</p><bdi className={`block break-words text-xs font-extrabold ${r.outstanding>0?'text-warning':'text-muted'}`}>{formatEgp(r.outstanding)}</bdi></div>
                </div>
                <div className="grid grid-cols-3 gap-1">
                  <RowAction className="h-11 px-1 text-xs" tone="primary" icon={ReceiptText} text="فاتورة" label={`تسجيل فاتورة شراء من ${r.name}`} onClick={()=>setBuying(r)}/>
                  <RowAction className="h-11 px-1 text-xs" tone="success" icon={HandCoins} text="سداد" label={r.outstanding===0?'لا يوجد مبلغ مستحق للسداد':`سداد دفعة للمورد ${r.name}`} disabled={r.outstanding===0} onClick={()=>setPaying(r)}/>
                  <RowAction className="h-11 px-1 text-xs" icon={FileText} text="كشف حساب" label={`عرض كشف حساب ${r.name}`} onClick={()=>setStatement(r)}/>
                </div>
              </article>)}
            </div>
            <div className="hidden overflow-x-auto md:block">
              <table className="mobile-record-table w-full min-w-[960px] text-sm">
                <thead className="border-b border-border bg-background/70">
                  <tr><th scope="col" className={th}>المورد</th><th scope="col" className={th}>إجمالي المشتريات</th><th scope="col" className={th}>المدفوع</th><th scope="col" className={th}>المتبقي</th><th scope="col" className={th}>إجراءات</th></tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.map((r) => (
                    <tr key={r.id} className="hover:bg-primary-soft/40">
                      <td data-label="المورد" className={td}>
                        <button type="button" onClick={() => setStatement(r)} className="font-semibold text-primary hover:underline" aria-label={`كشف حساب ${r.name}`}>{r.name}</button>
                        <div className="ltr text-xs text-muted">{r.phone ?? '—'}</div>
                      </td>
                      <td data-label="إجمالي المشتريات" className={`${td} font-semibold`}>{formatEgp(r.totalPurchases)}</td>
                      <td data-label="المدفوع" className={`${td} text-success`}>{formatEgp(r.totalPaid)}</td>
                      <td data-label="المتبقي" className={`${td} font-bold ${r.outstanding > 0 ? 'text-warning' : 'text-muted'}`}>{formatEgp(r.outstanding)}</td>
                      <td data-label="إجراءات" className={td}>
                        <div className="flex flex-wrap items-center gap-2">
                          <RowAction tone="primary" icon={ReceiptText} text="فاتورة" label={`تسجيل فاتورة شراء من ${r.name}`} onClick={() => setBuying(r)} />
                          <RowAction tone="success" icon={HandCoins} text="سداد" label={r.outstanding === 0 ? 'لا يوجد مبلغ مستحق للسداد' : `سداد دفعة للمورد ${r.name}`} disabled={r.outstanding === 0} onClick={() => setPaying(r)} />
                          <RowAction tone="neutral" icon={FileText} text="كشف حساب" label={`عرض كشف حساب ${r.name}`} onClick={() => setStatement(r)} />
                          <span className="mx-0.5 h-6 w-px bg-border" aria-hidden />
                          <RowAction tone="neutral" icon={Pencil} label={`تعديل بيانات ${r.name}`} onClick={() => setForm(r)} />
                          <RowAction tone="danger" icon={Trash2} label={`حذف المورد ${r.name}`} onClick={() => setDeleting(r)} />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            </>
          )}
      </Card>

      <SupplierFormDialog open={form !== undefined} onOpenChange={(o) => !o && setForm(undefined)} supplier={form ?? null} />
      <InvoiceDialog supplier={fresh(buying)} onClose={() => setBuying(null)} />
      <PaymentDialog supplier={fresh(paying)} onClose={() => setPaying(null)} />
      <StatementDialog supplier={fresh(statement)} onClose={() => setStatement(null)} />
      <DeleteSupplierDialog supplier={fresh(deleting)} onClose={() => setDeleting(null)} />
    </div>
  );
}
