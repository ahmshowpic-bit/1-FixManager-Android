import { Check, ChevronDown, X } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { invoiceBrandOptions, filterInvoiceBrands } from '../lib/invoiceBrands';

export function InvoiceBrandSelect({ id, value, stored, onChange }: {id:string;value:string;stored:string[];onChange:(v:string)=>void}) {
  const [open,setOpen]=useState(false);
  const [query,setQuery]=useState('');
  const options=invoiceBrandOptions(stored,value);
  const filtered=filterInvoiceBrands(options,query);
  const pick=(name:string)=>{onChange(name);setOpen(false);setQuery('');};
  const canAdd=!!query.trim()&&!options.some(x=>x.trim().toLocaleLowerCase()===query.trim().toLocaleLowerCase());
  return <div className="min-w-0 space-y-2">
    <label htmlFor={id} className="text-xs font-bold text-muted">الشركة</label>
    <Button id={id} variant="outline" aria-expanded={open} aria-controls={`${id}-choices`} className="min-h-12 h-auto w-full justify-between whitespace-normal py-3 text-start" onClick={()=>setOpen(!open)}><span className="min-w-0 break-words" dir="auto">{value||'اختر الشركة (اختياري)'}</span><ChevronDown size={18} className="shrink-0" /></Button>
    {open&&<div id={`${id}-choices`} className="space-y-2 rounded-xl border border-border bg-card p-3" aria-label="اختيار شركة الصنف">
      <div className="flex min-w-0 items-center gap-2"><Input id={`${id}-search`} aria-label="بحث عن شركة أو إضافة شركة" placeholder="ابحث عن الشركة" maxLength={60} value={query} onChange={e=>setQuery(e.target.value)} /><Button variant="ghost" size="icon" className="h-11 w-11 shrink-0" aria-label="إغلاق الشركات" onClick={()=>setOpen(false)}><X size={18}/></Button></div>
      <div className="max-h-60 space-y-1 overflow-y-auto" role="group" aria-label="الشركات الجاهزة">
        {!query&&<Button variant="ghost" className="min-h-11 h-auto w-full justify-start whitespace-normal py-2 text-start" onClick={()=>pick('')}>بدون شركة</Button>}
        {filtered.map(name=><Button key={name} variant={value===name?'soft':'ghost'} className="min-h-11 h-auto w-full justify-between whitespace-normal break-words py-2 text-start" data-brand-option={name} onClick={()=>pick(name)}><span dir="auto" className="min-w-0 break-all">{name}</span>{value===name&&<Check size={16} className="shrink-0"/>}</Button>)}
        {!filtered.length&&<p className="px-2 py-3 text-sm text-muted">لا توجد شركة مطابقة.</p>}
      </div>
      {canAdd&&<Button variant="soft" className="min-h-12 h-auto w-full whitespace-normal break-all py-3" data-add-brand onClick={()=>pick(query.trim())}>استخدام شركة جديدة: {query.trim()}</Button>}
      <p className="text-xs leading-5 text-muted">تُحفظ الشركة مع الصنف عند تسجيل الفاتورة.</p>
    </div>}
  </div>;
}
