import { registerPlugin } from '@capacitor/core';
import { bytesBase64, saveDocument } from './documentFiles';
import { requireFeature } from '@/modules/license/lib/entitlement';
const Pdf=registerPlugin<{share(d:{base64:string;filename:string}):Promise<{prepared:boolean;filename:string}>}>('ShortagesPdf');
export const pdfFilename=(kind:string,now=new Date())=>`FixManager-${kind}-${now.toISOString().slice(0,19).replace(/:/g,'-')}.pdf`;
export async function deliverPdf(bytes:Uint8Array,filename:string,mode:'save'|'share'):Promise<boolean>{await requireFeature('export');if(mode==='save')return saveDocument(bytes,filename,'application/pdf');await Pdf.share({base64:bytesBase64(bytes),filename});return true;}
