/** Android Save to Files uses the system document picker, not a sharing sheet. */
import { saveDocument } from './documentFiles';
export const isShareCancel=(_e:unknown):boolean=>false;
export async function saveBlob(blob:Blob,filename:string):Promise<boolean>{
 return saveDocument(new Uint8Array(await blob.arrayBuffer()),filename,filename.endsWith('.pdf')?'application/pdf':'application/octet-stream');
}
