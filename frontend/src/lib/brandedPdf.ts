import { jsPDF } from 'jspdf';
import appIcon from '@/assets/app-icon.png';
import { requireShopIdentity } from '@shared/shopName';
import type { ReportShop } from '@/modules/reports/lib/reportHtml';
export type PdfBlock={heading?:string;lines?:string[];columns?:string[];rows?:string[][];note?:string};
// Owner-approved stable product page.
export const DOWNLOAD_CTA_URL='https://ahmshowpic-bit.github.io/store/';
export async function buildBrandedPdf(title:string,shop:ReportShop,blocks:PdfBlock[],now=new Date()):Promise<Uint8Array>{
 requireShopIdentity(shop.name);await document.fonts.ready;
 const logo=await new Promise<HTMLImageElement>((resolve,reject)=>{const i=new Image();i.onload=()=>resolve(i);i.onerror=reject;i.src=appIcon;});
 const doc=new jsPDF({unit:'pt',format:'a4',compress:true});doc.setLanguage('ar');doc.setProperties({title,author:shop.name,creator:'FIX MANAGER'});
 const W=595,H=842,M=32,CW=W-2*M,BOTTOM=755;let y=0,page=1;
 const canvas=document.createElement('canvas');canvas.width=W*2;canvas.height=H*2;const c=canvas.getContext('2d')!;c.scale(2,2);
 const font=(size:number,bold=false)=>{c.font=`${bold?700:400} ${size}px "Cairo Variable",Cairo,sans-serif`;c.direction='rtl';c.textAlign='right';c.textBaseline='top';};
 const wrap=(s:string,size:number,width=CW)=>{font(size,true);const out:string[]=[];let line='';for(const word of s.split(/\s+/)){const next=line?line+' '+word:word;if(c.measureText(next).width>width&&line){out.push(line);line=word;}else line=next;}if(line)out.push(line);return out.flatMap(l=>{if(c.measureText(l).width<=width)return[l];let chunk='';const a:string[]=[];for(const ch of Array.from(l)){if(c.measureText(chunk+ch).width>width&&chunk){a.push(chunk);chunk=ch;}else chunk+=ch;}if(chunk)a.push(chunk);return a;});};
 const ink=(s:string,x:number,top:number,size=11,bold=false,color='#172033')=>{font(size,bold);c.fillStyle=color;c.fillText(s,x,top);};
 const header=()=>{c.fillStyle='#fff';c.fillRect(0,0,W,H);c.fillStyle='#111B36';c.fillRect(0,0,W,94);c.drawImage(logo,W-M-40,22,40,40);ink('FIX MANAGER',W-M-52,22,11,true,'#C7D2FE');let top=42;for(const l of wrap(shop.name,14,CW-60).slice(0,2)){ink(l,W-M-52,top,14,true,'#FFFFFF');top+=21;}y=110;for(const l of wrap(title+(page>1?' (تابع)':''),19)){ink(l,W-M,y,19,true,'#312E81');y+=29;}const meta=[now.toLocaleDateString('en-GB',{timeZone:'Africa/Cairo'}),shop.phone,shop.address].filter(Boolean).join(' · ');for(const l of wrap(meta,9)){ink(l,W-M,y,9,false,'#64748B');y+=15;}y+=12;};
 const finish=(last=false)=>{c.fillStyle='#E2E8F0';c.fillRect(M,777,CW,1);c.drawImage(logo,M,789,25,25);ink('FIX MANAGER · إدارة محلات الصيانة',W-M,785,9,true,'#312E81');if(last)ink('حمّله الآن',W-M,801,10,true,'#4F46E5');ink('صفحة '+page,M+80,817,8,false,'#64748B');doc.addImage(canvas.toDataURL('image/png'),'PNG',0,0,W,H,undefined,'FAST');if(last&&DOWNLOAD_CTA_URL)doc.link(W-M-110,798,110,20,{url:DOWNLOAD_CTA_URL});};
 const ensure=(h:number)=>{if(y+h>BOTTOM){finish();doc.addPage();page++;header();}};
 const text=async(s:string,size=11,bold=false,color='#172033')=>{for(const l of wrap(s,size)){ensure(size*1.7+4);ink(l,W-M,y,size,bold,color);y+=size*1.7;}y+=5;};
 header();
 if(wrap(shop.name,14,CW-60).length>2)await text(shop.name,12,true);
 for(const block of blocks){if(block.heading){ensure(55);y+=9;await text(block.heading,14,true,'#312E81');}if(block.note)await text(block.note,10,false,'#64748B');for(const line of block.lines??[])await text(line);if(block.columns){if(!block.rows?.length)await text('لا توجد بيانات في هذا القسم',10,false,'#64748B');const heads=block.columns,n=heads.length,cell=CW/n;const row=(cells:string[],heading=false)=>{const lines=cells.map(x=>wrap(x,heading?10:11,cell-16));const height=Math.max(...lines.map(x=>x.length),1)*18+14;c.fillStyle=heading?'#27355A':'#F1F5FB';c.fillRect(M,y,CW,height);lines.forEach((ls,j)=>ls.forEach((line,k)=>ink(line,W-M-j*cell-8,y+7+k*18,heading?10:11,heading,heading?'#FFFFFF':'#172033')));y+=height+3;};if(block.rows?.length){ensure(65);row(heads,true);}for(const cells of block.rows??[]){const height=Math.max(...cells.map(x=>wrap(x,11,cell-16).length),1)*18+17;if(height<BOTTOM-200&&y+height>BOTTOM){finish();doc.addPage();page++;header();row(heads,true);}if(height>BOTTOM-y){for(let j=0;j<cells.length;j++)await text(heads[j]+': '+cells[j]);}else row(cells);await new Promise<void>(r=>setTimeout(r,0));}}y+=7;}
 finish(true);return new Uint8Array(doc.output('arraybuffer'));
}
