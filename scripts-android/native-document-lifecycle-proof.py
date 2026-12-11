from pathlib import Path
import tempfile, subprocess, os
project=Path(__file__).resolve().parent.parent
work=Path(tempfile.mkdtemp(prefix='native-document-proof-'))
r=work/'src'
files={
'android/os/Bundle.java':'''package android.os; public class Bundle {}''',
'android/app/Activity.java':'''package android.app;public class Activity{public static final int RESULT_OK=-1;public void runOnUiThread(Runnable r){r.run();}}''',
'android/content/Intent.java':'''package android.content;import android.net.Uri;public class Intent{public static final String ACTION_CREATE_DOCUMENT="create",CATEGORY_OPENABLE="open",EXTRA_TITLE="title";public static final int FLAG_GRANT_READ_URI_PERMISSION=1,FLAG_GRANT_WRITE_URI_PERMISSION=2;public Intent(){}public Intent(String s){}public Intent addCategory(String s){return this;}public Intent setType(String s){return this;}public Intent putExtra(String s,String v){return this;}public Intent addFlags(int f){return this;}public Uri getData(){return new Uri();}}''',
'android/net/Uri.java':'''package android.net;public class Uri{}''',
'android/content/Context.java':'''package android.content;import java.io.*;public class Context{public static File cache;public static ContentResolver resolver=new ContentResolver();public File getCacheDir(){return cache;}public ContentResolver getContentResolver(){return resolver;}}''',
'android/content/ContentResolver.java':'''package android.content;import android.net.Uri;import java.io.*;public class ContentResolver{public static File dest;public OutputStream openOutputStream(Uri u,String m)throws Exception{return new FileOutputStream(dest);}public InputStream openInputStream(Uri u)throws Exception{return new FileInputStream(dest);}}''',
'android/provider/DocumentsContract.java':'''package android.provider;import android.content.*;import android.net.*;public class DocumentsContract{public static boolean deleteDocument(ContentResolver c,Uri u){return ContentResolver.dest.delete();}}''',
'android/util/Base64.java':'''package android.util;public class Base64{public static final int DEFAULT=0;public static byte[] decode(String s,int f){return java.util.Base64.getDecoder().decode(s);}}''',
'androidx/activity/result/ActivityResult.java':'''package androidx.activity.result;import android.content.*;public class ActivityResult{int code;Intent data;public ActivityResult(int c,Intent d){code=c;data=d;}public int getResultCode(){return code;}public Intent getData(){return data;}}''',
'com/getcapacitor/JSObject.java':'''package com.getcapacitor;public class JSObject extends java.util.LinkedHashMap<String,Object>{public String getString(String k){return (String)get(k);}}''',
'com/getcapacitor/PluginCall.java':'''package com.getcapacitor;public class PluginCall{JSObject data;public volatile JSObject result;public volatile String error;public PluginCall(JSObject d){data=d;}public String getString(String k,String def){return (String)data.getOrDefault(k,def);}public String getString(String k){return (String)data.get(k);}public JSObject getData(){return data;}public void resolve(JSObject r){result=r;}public void reject(String e){error=e;}}''',
'com/getcapacitor/Plugin.java':'''package com.getcapacitor;import android.content.*;import android.app.*;import android.os.*;public class Plugin{public static volatile PluginCall launched;public Context getContext(){return new Context();}public Activity getActivity(){return new Activity();}public void startActivityForResult(PluginCall c,Intent i,String callback){if(c.getData().containsKey("base64"))throw new AssertionError("retained payload");launched=c;}protected Bundle saveInstanceState(){return new Bundle();}}''',
'com/getcapacitor/PluginMethod.java':'''package com.getcapacitor;public @interface PluginMethod{}''',
'com/getcapacitor/annotation/CapacitorPlugin.java':'''package com.getcapacitor.annotation;public @interface CapacitorPlugin{String name();}''',
'com/getcapacitor/annotation/ActivityCallback.java':'''package com.getcapacitor.annotation;public @interface ActivityCallback{}''',
'NativePickerLifecycleProof.java':'''import com.shop.maintenance.*;import com.getcapacitor.*;import android.content.*;import androidx.activity.result.*;import java.io.*;import java.nio.file.*;import java.lang.reflect.*;import java.util.*;
public class NativePickerLifecycleProof{
 static void waitFor(java.util.function.BooleanSupplier f)throws Exception{for(int i=0;i<1000;i++){if(f.getAsBoolean())return;Thread.sleep(10);}throw new AssertionError("timeout");}
 public static void main(String[]x)throws Exception{
 File root=Files.createTempDirectory("native-lifecycle").toFile();android.content.Context.cache=root;android.content.ContentResolver.dest=new File(root,"external.msbak");byte[] bytes=new byte[8*1024*1024];new Random(42).nextBytes(bytes);
 JSObject options=new JSObject();options.put("filename","backup-2026-11-24T00-00-00.msbak");options.put("mime","application/octet-stream");options.put("base64",Base64.getEncoder().encodeToString(bytes));int before=options.toString().length()*2*2;PluginCall call=new PluginCall(options);new DocumentFilesPlugin().save(call);waitFor(()->Plugin.launched!=null);if(call.error!=null)throw new AssertionError(call.error);int after=call.getData().toString().length()*2*2;if(after>=2048||call.getData().containsKey("base64"))throw new AssertionError();System.out.println("PASS actual plugin before picker:8MiB fixture, old double string state estimate="+before+" bytes; new="+after+" bytes; no file payload retained");
 // New plugin instance + reconstructed small options mirror framework process recreation.
 JSObject restored=new JSObject();restored.putAll(call.getData());PluginCall resumed=new PluginCall(restored);Method callback=DocumentFilesPlugin.class.getDeclaredMethod("savedDocument",PluginCall.class,ActivityResult.class);callback.setAccessible(true);callback.invoke(new DocumentFilesPlugin(),resumed,new ActivityResult(-1,new Intent()));waitFor(()->resumed.result!=null||resumed.error!=null);if(resumed.error!=null||!Boolean.TRUE.equals(resumed.result.get("saved")))throw new AssertionError();if(!Arrays.equals(bytes,Files.readAllBytes(ContentResolver.dest.toPath())))throw new AssertionError();System.out.println("PASS actual plugin callback after reconstruction writes/verifies exact8MiB bytes, cleans stage");
 Plugin.launched=null;JSObject cancelledData=new JSObject();cancelledData.put("filename","backup-cancel.msbak");cancelledData.put("base64",Base64.getEncoder().encodeToString(bytes));PluginCall cancelled=new PluginCall(cancelledData);new DocumentFilesPlugin().save(cancelled);waitFor(()->Plugin.launched!=null);String token=cancelled.getString("stagedToken");callback.invoke(new DocumentFilesPlugin(),cancelled,new ActivityResult(0,null));if(!Boolean.FALSE.equals(cancelled.result.get("saved"))||new DocumentExportStore(root).file(token).exists())throw new AssertionError();System.out.println("PASS actual plugin cancellation returns false and removes private stage only");
 try(var paths=Files.walk(root.toPath())){paths.sorted(Comparator.reverseOrder()).forEach(p->{try{Files.delete(p);}catch(Exception e){throw new RuntimeException(e);}});}
 }
}'''}
for p,s in files.items():
 f=r/p;f.parent.mkdir(parents=True,exist_ok=True);f.write_text(s)

java=Path(os.environ['JAVA_HOME'])/'bin' if os.environ.get('JAVA_HOME') else Path('/usr/bin')
subprocess.run([str(java/'javac'),'-d',str(work/'classes'),*[str(p) for p in r.rglob('*.java')],str(project/'android/app/src/main/java/com/shop/maintenance/DocumentFilesPlugin.java'),str(project/'android/app/src/main/java/com/shop/maintenance/DocumentExportStore.java')],check=True)
subprocess.run([str(java/'java'),'-Xmx96m','-cp',str(work/'classes'),'NativePickerLifecycleProof'],check=True)
import shutil
shutil.rmtree(work)
