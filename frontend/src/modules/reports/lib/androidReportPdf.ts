import type {ReportSummary,ForecastData} from '@shared/types/reports';
import { itemLabel } from '@/lib/itemName';
import { buildBrandedPdf,type PdfBlock } from '@/lib/brandedPdf';
import {deliverPdf,pdfFilename} from '@/lib/pdfFiles';
import {periodText,type ReportShop} from './reportHtml';
const money=(p:number)=>new Intl.NumberFormat('en-US',{maximumFractionDigits:2}).format(p/100)+' ج.م';
export function performanceBlocks(s:ReportSummary):PdfBlock[]{return[
 {note:periodText(s)+' · التقرير المالي للإدارة. يحتوي معلومات داخلية؛ راجعه قبل مشاركته.'},
 {heading:'الصيانة والتحصيل',columns:['المؤشر','القيمة'],rows:[['عمليات مستلمة',String(s.repairs.received)],['عمليات مسلّمة',String(s.repairs.delivered)],['قيمة الفواتير',money(s.repairs.sales)],['تكلفة القطع',money(s.repairs.partsCost)],['الربح المتوقع من الفواتير',money(s.repairs.operationProfit)],['اتحصّل فعلاً',money(s.repairs.collected)],['أرباح محصّلة فعلاً',money(s.treasury.profit.earned)]]},
 {note:'الربح المتوقع = الفواتير ناقص تكلفة القطع. الربح المحصّل يعتمد على الدفعات الفعلية بعد تغطية تكلفة القطع؛ قد تختلف القيمتان.'},
 {heading:'حركة الدرج والأرباح',columns:['الحركة','القيمة'],rows:[['إيداعات',money(s.treasury.capital.deposits)],['سحوبات',money(s.treasury.capital.withdrawals)],['مشتريات ودفعات موردين',money(s.treasury.capital.stockSpend)],['سحوبات أرباح',money(s.treasury.profit.withdrawn)],['محوّل للدرج',money(s.treasury.profit.transferred)]]},
 {heading:'يوم بيوم',columns:['اليوم','المستلم','المحصّل','الربح'],rows:s.daily.map(d=>[d.day,String(d.received),money(d.collected),money(d.profit)])},
 {heading:'أكثر القطع استخدامًا',columns:['القطعة','الكمية','المبيعات','الربح'],rows:s.topItems.map(i=>[itemLabel(i.name,i.brand),String(i.quantity),money(i.revenue),money(i.profit)])},
 {heading:'حالة المخزون والمستحقات الآن',note:'الأقسام التالية لحالتها عند إنشاء التقرير، وليست خاصة بالفترة المختارة.',lines:[`الأصناف: ${s.stock.distinctItems} · القطع: ${s.stock.totalPieces}`,`قيمة المخزون بسعر الشراء: ${money(s.stock.inventoryValue)}`,`نافد: ${s.stock.outOfStock} · منخفض: ${s.stock.lowStock}`]},
 {heading:'عملاء عليهم مبالغ',columns:['العميل','العمليات','المتبقي'],rows:s.debtors.map(x=>[x.name,String(x.repairsCount),money(x.outstanding)])},
 {heading:'مستحقات الموردين',columns:['المورد','المتبقي'],rows:s.supplierDebts.map(x=>[x.name,money(x.outstanding)])},
 {heading:'نواقص المخزون',columns:['الصنف','الحالي','الأدنى','الحالة'],rows:s.lowStock.map(x=>[itemLabel(x.name,x.brand),String(x.quantity),String(x.minQuantity),x.stockStatus==='out'?'نافد':'منخفض'])}
 ];}
export const buildPerformancePdf=(s:ReportSummary,shop:ReportShop,now=new Date())=>buildBrandedPdf('تقرير الأداء والحسابات',shop,performanceBlocks(s),now);
export async function outputPerformancePdf(s:ReportSummary,shop:ReportShop,mode:'save'|'share'):Promise<boolean>{return deliverPdf(await buildPerformancePdf(s,shop),pdfFilename('performance-'+s.period.kind),mode);}
export function forecastBlocks(d:ForecastData):PdfBlock[]{const c=d.current;return[
 {note:'توقعات تقديرية وليست ضمانًا للربح. مستوى الثقة: '+({low:'منخفض',medium:'متوسط',high:'مرتفع'}[d.confidence])+` · الشهور الكاملة: ${d.completeMonths}`},
 {heading:'الشهر الحالي '+c.key,lines:[`اليوم ${c.day} من ${c.daysInMonth}`,`الربح حتى الآن: ${money(c.profitSoFar)}`,`المتوقع بنهاية الشهر: ${money(c.projected)}`,`المدى المحتمل: ${money(c.projectedLow)} إلى ${money(c.projectedHigh)}`,...(c.vsPrevious?[`مقارنة نفس نقطة الشهر السابق: ربح ${money(c.vsPrevious.profitNow)} مقابل ${money(c.vsPrevious.profitPrevSamePoint)}؛ أجهزة ${c.vsPrevious.receivedNow} مقابل ${c.vsPrevious.receivedPrevSamePoint}`]:[])]},
 {heading:'الشهور السابقة والحالي',columns:['الشهر','المستلم / المسلّم','الفواتير / المحصّل','الربح / الهامش'],rows:d.months.map(m=>[m.key+(m.isCurrent?' (غير مكتمل)':''),`${m.received} / ${m.delivered}`,money(m.sales)+' / '+money(m.collected),money(m.profit)+' / '+(m.marginPct===null?'غير متاح':m.marginPct+'%')])},
 {heading:'الشهور القادمة',columns:['الشهر','المتوقع','الحد الأدنى','الحد الأعلى'],rows:d.next.map(n=>[n.key,money(n.expected),money(n.low),money(n.high)])},
 {heading:'قراءة الأرقام',lines:d.advice.map(a=>a.text)},
 ...(c.vsAverage?[{lines:['متوسط ربح الشهور الكاملة: '+money(c.vsAverage.average),'تقدير الشهر الحالي للمقارنة: '+money(c.vsAverage.projected)]}]:[])
 ];}
export const buildForecastPdf=(d:ForecastData,shop:ReportShop,now=new Date())=>buildBrandedPdf('التوقعات ومقارنة الشهور',shop,forecastBlocks(d),now);
export async function outputForecastPdf(d:ForecastData,shop:ReportShop):Promise<boolean>{return deliverPdf(await buildForecastPdf(d,shop),pdfFilename('forecast'),'save');}

export async function buildSupplierPdf(s:import('@shared/types/parties').SupplierStatement,shop:ReportShop,now=new Date()):Promise<Uint8Array>{
 const blocks:PdfBlock[]=[{heading:s.supplier.name,lines:[s.supplier.phone??'',`إجمالي المشتريات: ${money(s.supplier.totalPurchases)}`,`إجمالي المدفوع: ${money(s.supplier.totalPaid)}`,`المتبقي: ${money(s.supplier.outstanding)}`]},
 {heading:'الفواتير',note:'كل صف سجل شراء. القيم بحسب حساب المورد المسجل في التطبيق.',columns:['التاريخ / الصنف','الكمية / سعر الوحدة','الإجمالي / المدفوع','المتبقي'],rows:s.purchases.map(p=>[p.purchasedAt.slice(0,10)+' · '+itemLabel(p.itemName,p.itemBrand),p.quantity+' / '+money(p.unitCost),money(p.totalCost)+' / '+money(p.paidAmount),money(p.remaining)])},
 {heading:'الدفعات',columns:['التاريخ','المبلغ','الملاحظة'],rows:s.payments.map(p=>[p.paidAt.slice(0,10),money(p.amount),p.note??'بدون ملاحظة'])}];
 return buildBrandedPdf('كشف حساب المورد',shop,blocks,now);
}
export async function outputSupplierPdf(s:import('@shared/types/parties').SupplierStatement,shop:ReportShop,mode:'save'|'share'):Promise<boolean>{return deliverPdf(await buildSupplierPdf(s,shop),pdfFilename('supplier-'+s.supplier.id),mode);}
