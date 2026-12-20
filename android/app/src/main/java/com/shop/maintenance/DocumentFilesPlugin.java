package com.shop.maintenance;
import android.app.Activity;
import android.content.*;
import android.net.Uri;
import android.os.Bundle;
import android.provider.DocumentsContract;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.*;
import com.getcapacitor.annotation.*;
import java.io.*;

/** The retained picker call contains only a staging token, never file bytes. */
@CapacitorPlugin(name="DocumentFiles")
public class DocumentFilesPlugin extends Plugin {
 private final java.util.concurrent.atomic.AtomicBoolean saving=new java.util.concurrent.atomic.AtomicBoolean(false);
 private DocumentExportStore store()throws IOException{return new DocumentExportStore(getContext().getCacheDir());}
 @Override protected Bundle saveInstanceState(){return new Bundle();}
 @PluginMethod public void save(PluginCall call){
  String name=call.getString("filename","");
  if(!(name.endsWith(".pdf")||name.endsWith(".msbak")||name.endsWith(".txt"))||name.length()>160||name.contains("/")||name.contains("\\")){call.getData().remove("base64");call.reject("اسم الملف غير صالح");return;}
  if(!saving.compareAndSet(false,true)){call.getData().remove("base64");call.reject("يوجد حفظ جارٍ. أكمله أو ألغِه أولًا.");return;}
  // PluginCall options are serialized by Bridge.saveInstanceState when Files opens.
  // Stage first, remove the large string before retaining/launching this call.
  final String payload=call.getString("base64","");call.getData().remove("base64");
  new Thread(()->{String staged=null;try{
   byte[] bytes=android.util.Base64.decode(payload,android.util.Base64.DEFAULT);
   if(name.endsWith(".pdf")&&(bytes.length<5||bytes[0]!=37||bytes[1]!=80||bytes[2]!=68||bytes[3]!=70||bytes[4]!=45))throw new IOException();
   DocumentExportStore files=store();files.cleanup();staged=files.stage(bytes);call.getData().put("stagedToken",staged);
   final String token=staged;
   getActivity().runOnUiThread(()->{try{
    Intent i=new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(name.endsWith(".pdf")?"application/pdf":name.endsWith(".txt")?"text/plain":"application/octet-stream").putExtra(Intent.EXTRA_TITLE,name).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION|Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
    startActivityForResult(call,i,"savedDocument");
   }catch(Exception e){try{store().remove(token);}catch(Exception ignored){}saving.set(false);call.reject("تعذّر فتح اختيار مكان الحفظ. النسخة داخل التطبيق موجودة.");}});
  }catch(Exception e){if(staged!=null)try{store().remove(staged);}catch(Exception ignored){}saving.set(false);call.reject("تعذّر تجهيز الملف للحفظ. النسخة داخل التطبيق لم تتغير.");}}).start();
 }
 @ActivityCallback private void savedDocument(PluginCall call,ActivityResult result){
  if(call==null){saving.set(false);return;}
  final String token=call.getString("stagedToken","");
  if(result.getResultCode()!=Activity.RESULT_OK||result.getData()==null||result.getData().getData()==null){try{store().remove(token);}catch(Exception ignored){}JSObject r=new JSObject();r.put("saved",false);saving.set(false);call.resolve(r);return;}
  final Uri uri=result.getData().getData();
  new Thread(()->{try{
   DocumentExportStore files=store();long count;
   try(OutputStream out=getContext().getContentResolver().openOutputStream(uri,"wt")){if(out==null)throw new IOException();count=files.copy(token,out);}
   try(InputStream in=getContext().getContentResolver().openInputStream(uri)){if(in==null)throw new IOException();files.verify(token,in);}
   JSObject r=new JSObject();r.put("saved",true);r.put("filename",call.getString("filename"));r.put("verifiedBytes",count);call.resolve(r);
  }catch(Exception e){try{DocumentsContract.deleteDocument(getContext().getContentResolver(),uri);}catch(Exception ignored){}call.reject("تعذّر تأكيد حفظ الملف كاملًا. قد يبقى ملف ناقص في المكان المختار؛ احذفه وأعد المحاولة. النسخة داخل التطبيق لم تتغير.");}
  finally{try{store().remove(token);}catch(Exception ignored){}saving.set(false);}}).start();
 }
}
