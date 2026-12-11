package com.shop.maintenance;

import android.content.*;
import android.net.Uri;
import androidx.core.content.FileProvider;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.*;
import java.io.*;

/** Validates PDF bytes, writes a cache PDF and opens a recipient-free system chooser. */
@CapacitorPlugin(name="ShortagesPdf")
public class ShortagesPdfPlugin extends Plugin {
 @PluginMethod public void share(PluginCall call){
  final JSObject data=call.getData();
  new Thread(()->{try{
   File dir=new File(getContext().getCacheDir(),"shortage-pdf");dir.mkdirs();
   File[] old=dir.listFiles();if(old!=null)for(File f:old)if(f.lastModified()<System.currentTimeMillis()-86400000L)f.delete();
   String requested=data.optString("filename","");String filename=requested.matches("[A-Za-z0-9_-]+\\.pdf")?requested:"FixManager-report-"+System.currentTimeMillis()+".pdf";
   File file=new File(dir,filename);
   byte[] bytes=android.util.Base64.decode(data.getString("base64"),android.util.Base64.DEFAULT);
   if(bytes.length<5||bytes[0]!=37||bytes[1]!=80||bytes[2]!=68||bytes[3]!=70||bytes[4]!=45)throw new IOException("pdf");
   try(FileOutputStream out=new FileOutputStream(file)){out.write(bytes);}
   Uri uri=FileProvider.getUriForFile(getContext(),getContext().getPackageName()+".fileprovider",file);
   Intent intent=new Intent(Intent.ACTION_SEND).setType("application/pdf").putExtra(Intent.EXTRA_STREAM,uri).putExtra(Intent.EXTRA_TITLE,filename).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
   intent.setClipData(ClipData.newRawUri(filename,uri));
   getActivity().runOnUiThread(()->{try{getActivity().startActivity(Intent.createChooser(intent,"مشاركة تقرير PDF"));JSObject r=new JSObject();r.put("prepared",true);r.put("filename",filename);call.resolve(r);}catch(Exception e){call.reject("تعذّر فتح المشاركة. ملف PDF جاهز، حاول مرة أخرى.");}});
  }catch(Exception e){call.reject("تعذّر تجهيز تقرير PDF، لم تتم المشاركة.");}}).start();
 }
}
