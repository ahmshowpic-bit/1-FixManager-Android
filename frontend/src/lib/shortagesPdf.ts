import { itemLabel } from '@/lib/itemName';
import type { ShortageGroup } from '@/modules/inventory/lib/shortagesReport';
import type { ReportShop } from '@/modules/reports/lib/reportHtml';
import { buildBrandedPdf,type PdfBlock } from './brandedPdf';
import {deliverPdf,pdfFilename} from './pdfFiles';
export async function buildShortagesPdf(groups:ShortageGroup[],shop:ReportShop,now=new Date()):Promise<Uint8Array>{
 const money=(p:number)=>new Intl.NumberFormat('en-US',{maximumFractionDigits:2}).format(p/100)+' ج.م';let total=0,count=0;
 const blocks:PdfBlock[]=[{note:'المطلوب = الحد الأدنى ناقص الكمية الحالية (واحد على الأقل). التكلفة تقديرية بسعر الشراء المسجّل.'}];
 for(const g of groups){blocks.push({heading:g.name,columns:['الصنف / الشركة','الحالي / الأدنى','المطلوب','سعر الشراء / التكلفة'],rows:g.items.map(i=>{const n=Math.max(1,i.minQuantity-i.quantity);total+=n*i.purchasePrice;count++;return[itemLabel(i.name,i.brand),`${i.quantity} / ${i.minQuantity} (${i.quantity<=0?'نافد':'منخفض'})`,String(n),money(i.purchasePrice)+' / '+money(n*i.purchasePrice)];})});}
 blocks.push({heading:'ملخص طلب التوريد',lines:['عدد الأصناف: '+count,'التكلفة التقريبية للتكملة: '+money(total)]});
 return buildBrandedPdf('تقرير النواقص وطلب التوريد',shop,blocks,now);
}
export async function shareShortagesPdf(groups:ShortageGroup[],shop:ReportShop,now=new Date(),mode:'save'|'share'='share'):Promise<boolean>{return deliverPdf(await buildShortagesPdf(groups,shop,now),pdfFilename('shortages',now),mode);}
