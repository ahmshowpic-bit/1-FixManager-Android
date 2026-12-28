import { useSettings } from '@/modules/settings/hooks/useSettings';
import { customerError } from '@/lib/customerMessage';
import { outputSupplierPdf } from '@/modules/reports/lib/androidReportPdf';
import { isAndroidApp } from '@/lib/isAndroid';
import { SUPPLIER_RETURN_REASON_LABEL } from '@shared/types/enums';
import { itemLabel } from '@/lib/itemName';
import type { SupplierPurchaseRow, SupplierRow } from '@shared/types/parties';
import { MoreHorizontal, RotateCcw, Trash2, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { suppliersApi } from '@/api/suppliers';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { formatDate } from '@/lib/dates';
import { formatEgp } from '@/lib/money';
import { useStatement, useSupplierWrite } from '../hooks/useSuppliers';
import { ReturnDialog } from './ReturnDialog';
import { FeatureLockedBanner, useFeatureLocked } from '@/modules/license/components/FeatureLocked';

const th = 'whitespace-nowrap px-3 py-2 text-start text-xs font-bold text-muted';
const td = 'px-3 py-2.5';

/** Account statement: every invoice and every payment. An UNPAID invoice can be deleted (its stock goes back out of the inventory). */
export function StatementDialog({ supplier, onClose }: { supplier: SupplierRow | null; onClose: () => void }) {
  const settings=useSettings();const [exporting,setExporting]=useState(false);const exportLocked=useFeatureLocked('export');
  const q = useStatement(supplier?.id ?? null);
  const [confirm, setConfirm] = useState<number | null>(null);
  const [returning, setReturning] = useState<SupplierPurchaseRow | null>(null);
  const [menu, setMenu] = useState<number | null>(null);
  const del = useSupplierWrite((v: { supplierId: number; purchaseId: number }) => suppliersApi.removePurchase(v.supplierId, v.purchaseId), () => { toast.success('تم إلغاء السطر — لسه ظاهر في الكشف'); setConfirm(null); setMenu(null); });
  const restore = useSupplierWrite((v: { supplierId: number; purchaseId: number }) => suppliersApi.restorePurchase(v.supplierId, v.purchaseId), () => { toast.success('تم إرجاع السطر والمخزون رجع زي ما كان'); setConfirm(null); setMenu(null); });
  const s = q.data?.supplier ?? supplier;
  const exportPdf=async(mode:'save'|'share')=>{if(!q.data||exporting)return;setExporting(true);try{const saved=await outputSupplierPdf(q.data,{name:settings.data?.shopName??'',phone:settings.data?.shopPhone??'',address:settings.data?.shopAddress??''},mode);if(mode==='save')toast(saved?'تم حفظ كشف المورد والتحقق منه':'تم إلغاء الحفظ');else toast('اختر المحادثة وأكمل الإرسال بنفسك');}catch(e){toast.error(customerError(e,'تعذّر إنشاء PDF'));}finally{setExporting(false);}};

  return (
    <DialogShell open={supplier !== null} onOpenChange={(o) => { if (!o) { setConfirm(null); onClose(); } }} size="xl" title={supplier ? `كشف حساب: ${supplier.name}` : ''} description={supplier?.phone ?? undefined}>
      {s && (
        <div className="space-y-5">
          {exportLocked&&<div className="flex justify-center"><FeatureLockedBanner /></div>}
          {isAndroidApp()&&<div className="flex flex-wrap gap-2"><Button disabled={!q.data||exporting||exportLocked} onClick={()=>void exportPdf('save')}>حفظ كشف PDF في الملفات</Button><Button variant="outline" disabled={!q.data||exporting||exportLocked} onClick={()=>void exportPdf('share')}>مشاركة PDF</Button></div>}
          <div data-statement-summary className="rounded-2xl border border-border bg-card p-3 md:hidden">
            <div className="flex items-baseline justify-between"><span className="text-xs text-muted">إجمالي المشتريات</span><b className="text-xl">{formatEgp(s.totalPurchases)}</b></div>
            <div className="my-2 h-1.5 overflow-hidden rounded-full bg-border"><i className="block h-full bg-success" style={{ width: `${s.totalPurchases > 0 ? Math.max(0, Math.min(100, Math.round((s.totalPaid / s.totalPurchases) * 100))) : 0}%` }} /></div>
            <div className="flex gap-2">
              <div className="flex-1 rounded-lg bg-success/10 px-3 py-1.5 text-xs text-success">المدفوع<b className="block text-sm">{formatEgp(s.totalPaid)}</b></div>
              <div className={`flex-1 rounded-lg px-3 py-1.5 text-xs ${s.outstanding > 0 ? 'bg-warning/15 text-warning' : 'bg-border/50 text-muted'}`}>المتبقي<b className="block text-sm">{formatEgp(s.outstanding)}</b></div>
            </div>
          </div>
          <div className="hidden grid-cols-3 gap-3 md:grid">
            <div className="rounded-lg border border-border p-3"><div className="text-xs text-muted">إجمالي المشتريات</div><div className="font-extrabold">{formatEgp(s.totalPurchases)}</div></div>
            <div className="rounded-lg border border-border p-3"><div className="text-xs text-muted">المدفوع</div><div className="font-extrabold text-success">{formatEgp(s.totalPaid)}</div></div>
            <div className="rounded-lg border border-border p-3"><div className="text-xs text-muted">المتبقي</div><div className={`font-extrabold ${s.outstanding > 0 ? 'text-warning' : ''}`}>{formatEgp(s.outstanding)}</div></div>
          </div>
          {q.isPending ? <p className="p-6 text-center text-muted">جارٍ التحميل…</p> : q.isError ? <p role="alert" className="p-6 text-center text-danger">{q.error.message}</p> : (
            <>
              <section>
                <h3 className="mb-2 font-bold">الفواتير ({q.data.purchases.length})</h3>
                {q.data.purchases.length === 0 ? <p className="rounded-lg border border-border p-5 text-center text-sm text-muted">لا توجد فواتير</p> : (
                  <>
                  <div data-statement-cards className="space-y-2 md:hidden">
                    {q.data.purchases.map((p) => (
                      <div key={p.id} data-invoice-card className="rounded-xl border border-border bg-card px-3 py-2.5">
                        <div className="flex items-center justify-between gap-2"><b className={`min-w-0 truncate text-sm ${p.cancelledAt ? 'line-through' : ''}`}>{itemLabel(p.itemName, p.itemBrand)}</b><span className="whitespace-nowrap text-xs text-muted">{formatDate(p.purchasedAt)}</span></div>
                        {p.cancelledAt && <span className="mt-1 inline-block rounded bg-danger/15 px-1.5 py-0.5 text-[11px] font-bold text-danger">ملغي · {formatDate(p.cancelledAt)}</span>}
                        <div className="mt-1 flex items-center justify-between text-xs text-muted"><span dir="ltr">{p.quantity} × {formatEgp(p.unitCost)} =</span><b className="text-sm text-foreground">{formatEgp(p.totalCost)}</b></div>
                        <div className="mt-1.5 flex items-center justify-between gap-2">
                          <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${p.remaining <= 0 ? 'bg-success/15 text-success' : p.paidAmount === 0 ? 'bg-danger/10 text-danger' : 'bg-warning/15 text-warning'}`}>{p.remaining <= 0 ? 'مدفوعة بالكامل' : p.paidAmount === 0 ? 'لم يُدفع' : `متبقي ${formatEgp(p.remaining)}`}</span>
                          {p.cancelledAt
                            ? <Button size="sm" variant="outline" disabled={restore.isPending} onClick={() => restore.mutate({ supplierId: p.supplierId, purchaseId: p.id })}><Undo2 size={15} />رجّع السطر</Button>
                            : p.paidAmount === 0 && (confirm === p.id
                            ? <span className="flex gap-1"><Button size="sm" variant="danger" disabled={del.isPending} onClick={() => del.mutate({ supplierId: p.supplierId, purchaseId: p.id })}>تأكيد الإلغاء</Button><Button size="sm" variant="ghost" onClick={() => { setConfirm(null); setMenu(null); }}>إلغاء</Button></span>
                            : menu === p.id
                              ? <span className="flex gap-1"><Button size="sm" variant="outline" className="text-danger" aria-label={`إلغاء سطر ${itemLabel(p.itemName, p.itemBrand)}`} onClick={() => setConfirm(p.id)}><Trash2 size={14} />إلغاء السطر</Button><Button size="sm" variant="ghost" onClick={() => setMenu(null)}>إلغاء</Button></span>
                              : <Button size="icon" variant="ghost" aria-label="خيارات الفاتورة" data-invoice-more onClick={() => setMenu(p.id)}><MoreHorizontal size={18} /></Button>)}
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="hidden overflow-x-auto rounded-lg border border-border md:block">
                    <table className="mobile-record-table w-full min-w-[680px] text-sm">
                      <thead className="border-b border-border bg-background/70"><tr><th className={th}>التاريخ</th><th className={th}>الصنف</th><th className={th}>الكمية</th><th className={th}>سعر الوحدة</th><th className={th}>الإجمالي</th><th className={th}>المدفوع</th><th className={th}>المتبقي</th><th className={th}>المرتجع</th><th className={th}></th></tr></thead>
                      <tbody className="divide-y divide-border">
                        {q.data.purchases.map((p) => (
                          <tr key={p.id} className={p.cancelledAt ? 'bg-background/60 opacity-70' : undefined}>
                            <td data-label="التاريخ" className={`${td} whitespace-nowrap text-xs text-muted`}>{formatDate(p.purchasedAt)}</td>
                            <td data-label="الصنف" className={td}>
                              <div className="flex items-center gap-2 font-semibold">
                                <span className={p.cancelledAt ? 'line-through' : ''}>{itemLabel(p.itemName, p.itemBrand)}</span>
                                {p.cancelledAt && <span className="rounded bg-danger/15 px-1.5 py-0.5 text-[11px] font-bold text-danger">ملغي</span>}
                              </div>
                              {p.itemId !== null && <div className="text-xs text-muted">من المخزون</div>}
                            </td>
                            <td data-label="الكمية" className={td}>{p.quantity}</td><td data-label="سعر الوحدة" className={td}>{formatEgp(p.unitCost)}</td>
                            <td data-label="الإجمالي" className={`${td} font-semibold`}>{formatEgp(p.totalCost)}</td>
                            <td data-label="المدفوع" className={`${td} text-success`}>{formatEgp(p.paidAmount)}</td>
                            <td data-label="المتبقي" className={`${td} font-bold ${p.remaining > 0 ? 'text-warning' : 'text-muted'}`}>{formatEgp(p.remaining)}</td>
                            <td data-label="المرتجع" className={`${td} text-xs text-muted`}>{p.returnedQty > 0 ? `${p.returnedQty} رجع` : '—'}</td>
                            <td data-label="" className={td}>
                              {p.returnableQty > 0 && (
                                <Button size="icon" variant="ghost" title="مرتجع للمورد" aria-label={`مرتجع ${itemLabel(p.itemName, p.itemBrand)}`} onClick={() => setReturning(p)}><RotateCcw size={16} /></Button>
                              )}
                              {p.cancelledAt ? (
                                <Button size="sm" variant="outline" disabled={restore.isPending} onClick={() => restore.mutate({ supplierId: p.supplierId, purchaseId: p.id })}><Undo2 size={15} />رجّع السطر</Button>
                              ) : p.paidAmount === 0 && (confirm === p.id
                                ? <Button size="sm" variant="danger" disabled={del.isPending} onClick={() => del.mutate({ supplierId: p.supplierId, purchaseId: p.id })}>تأكيد الإلغاء</Button>
                                : <Button size="icon" variant="ghost" className="text-danger" title="إلغاء السطر (مايتحذفش)" aria-label={`إلغاء سطر ${itemLabel(p.itemName, p.itemBrand)}`} onClick={() => setConfirm(p.id)}><Trash2 size={16} /></Button>)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  </>
                )}
              </section>
              <section>
                <h3 className="mb-2 font-bold">المرتجعات ({(q.data.returns ?? []).length})</h3>
                {(q.data.returns ?? []).length === 0 ? <p className="rounded-lg border border-border p-5 text-center text-sm text-muted">لا توجد مرتجعات</p> : (
                  <div className="overflow-x-auto rounded-lg border border-border">
                    <table className="w-full text-sm">
                      <thead className="border-b border-border bg-background/70"><tr><th className={th}>التاريخ</th><th className={th}>الصنف</th><th className={th}>الكمية</th><th className={th}>القيمة</th><th className={th}>السبب</th></tr></thead>
                      <tbody className="divide-y divide-border">
                        {(q.data.returns ?? []).map((r) => (
                          <tr key={r.id}>
                            <td className={`${td} whitespace-nowrap text-xs text-muted`}>{formatDate(r.returnedAt)}</td>
                            <td className={td}>{r.itemName}</td><td className={td}>{r.quantity}</td>
                            <td className={`${td} font-semibold text-primary`}>{formatEgp(r.totalCost)}</td>
                            <td className={`${td} text-xs text-muted`}>{SUPPLIER_RETURN_REASON_LABEL[r.reason] ?? r.reason}{r.note ? ` · ${r.note}` : ''}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
              <section>
                <h3 className="mb-2 font-bold">سطور ملغية ({q.data.purchases.filter((p) => p.cancelledAt).length})</h3>
                {q.data.purchases.filter((p) => p.cancelledAt).length === 0
                  ? <p className="rounded-lg border border-border p-5 text-center text-sm text-muted">مفيش سطور ملغية</p>
                  : (
                    <div className="overflow-x-auto rounded-lg border border-border">
                      <table className="w-full text-sm">
                        <thead className="border-b border-border bg-background/70"><tr><th className={th}>تاريخ الإلغاء</th><th className={th}>الصنف</th><th className={th}>الكمية</th><th className={th}>القيمة</th><th className={th}></th></tr></thead>
                        <tbody className="divide-y divide-border">
                          {q.data.purchases.filter((p) => p.cancelledAt).map((p) => (
                            <tr key={`c-${p.id}`}>
                              <td className={`${td} whitespace-nowrap text-xs text-muted`}>{formatDate(p.cancelledAt as string)}</td>
                              <td className={td}>{itemLabel(p.itemName, p.itemBrand)}</td>
                              <td className={td}>{p.quantity}</td>
                              <td className={`${td} font-semibold`}>{formatEgp(p.totalCost)}</td>
                              <td className={td}>
                                <Button size="sm" variant="outline" disabled={restore.isPending} onClick={() => restore.mutate({ supplierId: p.supplierId, purchaseId: p.id })}>
                                  <Undo2 size={15} /> رجّع السطر
                                </Button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
              </section>
              <section>
                <h3 className="mb-2 font-bold">الدفعات ({q.data.payments.length})</h3>
                {q.data.payments.length === 0 ? <p className="rounded-lg border border-border p-5 text-center text-sm text-muted">لا توجد دفعات</p> : (
                  <>
                  <div className="space-y-2 md:hidden">
                    {q.data.payments.map((p) => (
                      <div key={p.id} className="flex items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2"><b className="text-success">+ {formatEgp(p.amount)}</b><span className="min-w-0 flex-1 truncate text-center text-xs text-muted">{p.note ?? ''}</span><span className="whitespace-nowrap text-xs text-muted">{formatDate(p.paidAt)}</span></div>
                    ))}
                  </div>
                  <div className="hidden overflow-x-auto rounded-lg border border-border md:block">
                    <table className="w-full text-sm">
                      <thead className="border-b border-border bg-background/70"><tr><th className={th}>التاريخ</th><th className={th}>المبلغ</th><th className={th}>ملاحظة</th></tr></thead>
                      <tbody className="divide-y divide-border">
                        {q.data.payments.map((p) => (
                          <tr key={p.id}><td className={`${td} whitespace-nowrap text-xs text-muted`}>{formatDate(p.paidAt)}</td><td className={`${td} font-semibold text-success`}>{formatEgp(p.amount)}</td><td className={`${td} text-muted`}>{p.note ?? '—'}</td></tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  </>
                )}
              </section>
            </>
          )}
        </div>
      )}
      {s && <ReturnDialog supplier={s} purchase={returning} onClose={() => setReturning(null)} />}
    </DialogShell>
  );
}
