import { registerPlugin } from '@capacitor/core';
export const DocumentFiles=registerPlugin<{save(data:{base64:string;filename:string;mime:string}):Promise<{saved:boolean;filename?:string;verifiedBytes?:number}>}>('DocumentFiles');
export const bytesBase64=(bytes:Uint8Array):string=>{let s='';for(let i=0;i<bytes.length;i+=32768)s+=String.fromCharCode(...bytes.subarray(i,i+32768));return btoa(s);};
export async function saveDocument(bytes:Uint8Array,filename:string,mime:string):Promise<boolean>{return(await DocumentFiles.save({base64:bytesBase64(bytes),filename,mime})).saved;}
