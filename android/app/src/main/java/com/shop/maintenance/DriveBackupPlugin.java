package com.shop.maintenance;
import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import androidx.activity.result.ActivityResult;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import com.getcapacitor.*;
import com.getcapacitor.annotation.*;
import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.Scope;
import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.util.*;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

/** Google Drive backup over the private app-data folder (scope drive.appdata only). The token never reaches JS. */
@CapacitorPlugin(name="DriveBackup", permissions={@Permission(alias="notifications",strings={android.Manifest.permission.POST_NOTIFICATIONS})})
public class DriveBackupPlugin extends Plugin {
 static final String SCOPE="https://www.googleapis.com/auth/drive.appdata";
 static final int KEEP=40;   // safety cap only: the real retention (7 daily + 4 weekly) is decided by the app after a verified upload and removes files with remove()
 static final Pattern NAME=Pattern.compile("^backup-\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}\\.msbak$");
 static final Pattern DRIVE_NAME=Pattern.compile("^(android|pc)-backup-\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}\\.msbak$");
 static final String PLATFORM="android",FORMAT="msbak-v2";
 static final Pattern ID=Pattern.compile("^[A-Za-z0-9_-]{5,200}$");
 static ActivityResultLauncher<IntentSenderRequest> launcher;
 static volatile PluginCall pendingConnect;
 static volatile DriveBackupPlugin instance;

 static class DriveError extends Exception{final String code;DriveError(String code,String msg){super(msg);this.code=code;}}

 static volatile boolean foreground=true;
 static final String NCH="fixmanager_drive_backup";static final int NID=7301;static final int SID=7303;   // NID progress, NID+1 result, SID the keep-alive service's own notification
 @Override protected void handleOnResume(){foreground=true;}
 @Override protected void handleOnPause(){foreground=false;}
 /** System notification for the upload: silent progress while uploading, then a result. Only when the owner allowed notifications; the result is skipped while the app is on screen (it already shows a toast). */
 /** Owned by the native side so it works while the web view is paused in the background: stop the keep-alive service and remove the progress and service notifications (again after 2 s, in case of a race). */
 private void cleanup(){
  try{
   final Context c=getContext();
   Runnable r=()->{try{c.stopService(new android.content.Intent(c,DriveKeepAliveService.class));androidx.core.app.NotificationManagerCompat nm=androidx.core.app.NotificationManagerCompat.from(c);nm.cancel(NID);nm.cancel(SID);}catch(Exception ignored){}};
   r.run();
   new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(r,2000);
  }catch(Exception ignored){}
 }
 private void note(String title,String text,int percent,boolean finished){
  try{
   Context c=getContext();
   if(finished)cleanup();
   androidx.core.app.NotificationManagerCompat nm=androidx.core.app.NotificationManagerCompat.from(c);
   if(!nm.areNotificationsEnabled())return;
   if(finished&&foreground){nm.cancel(NID);nm.cancel(NID+1);return;}
   if(android.os.Build.VERSION.SDK_INT>=26){android.app.NotificationManager m=(android.app.NotificationManager)c.getSystemService(Context.NOTIFICATION_SERVICE);if(m.getNotificationChannel(NCH)==null){android.app.NotificationChannel ch=new android.app.NotificationChannel(NCH,"نسخ Google Drive الاحتياطي",android.app.NotificationManager.IMPORTANCE_LOW);m.createNotificationChannel(ch);}}
   android.content.Intent li=c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
   android.app.PendingIntent pi=li==null?null:android.app.PendingIntent.getActivity(c,0,li,android.app.PendingIntent.FLAG_IMMUTABLE|android.app.PendingIntent.FLAG_UPDATE_CURRENT);
   androidx.core.app.NotificationCompat.Builder b=new androidx.core.app.NotificationCompat.Builder(c,NCH).setSmallIcon(R.drawable.ic_notification).setContentTitle(title).setContentText(text).setStyle(new androidx.core.app.NotificationCompat.BigTextStyle().bigText(text)).setOnlyAlertOnce(true).setContentIntent(pi).setVisibility(androidx.core.app.NotificationCompat.VISIBILITY_PRIVATE);
   if(finished)b.setAutoCancel(true);else b.setOngoing(true).setProgress(100,percent,false);
   if(finished)nm.cancel(NID);
   nm.notify(finished?NID+1:NID,b.build());
  }catch(Exception ignored){}
 }
 @PluginMethod public void ensureNotifications(PluginCall call){
  if(android.os.Build.VERSION.SDK_INT>=33&&getPermissionState("notifications")!=PermissionState.GRANTED){requestPermissionForAlias("notifications",call,"notifResult");return;}
  notifResult(call);
 }
 @PermissionCallback private void notifResult(PluginCall call){JSObject r=new JSObject();r.put("granted",androidx.core.app.NotificationManagerCompat.from(getContext()).areNotificationsEnabled());call.resolve(r);}
 @Override public void load(){instance=this;}
 @Override protected android.os.Bundle saveInstanceState(){return new android.os.Bundle();}
 private SharedPreferences prefs(){return getContext().getSharedPreferences("drive_backup",Context.MODE_PRIVATE);}
 private AuthorizationRequest request(){return AuthorizationRequest.builder().setRequestedScopes(Arrays.asList(new Scope(SCOPE))).build();}

 static volatile boolean uploading=false;
 static volatile boolean notifyFail=true;
 /** Plain-language reason for a failure, with the exception class as a small tag so the next failure names itself. */
 private static String reasonOf(Exception e){
  if(e instanceof DriveError)return e.getMessage();
  String tag=" ["+e.getClass().getSimpleName()+"]";
  if(e instanceof java.net.UnknownHostException||e instanceof java.net.ConnectException||e instanceof java.net.NoRouteToHostException)return "لا يوجد اتصال بالإنترنت أو تعذّر الوصول إلى خوادم Google."+tag;
  if(e instanceof java.net.SocketTimeoutException)return "انتهت مهلة الاتصال بـ Google Drive. أعد المحاولة."+tag;
  if(e instanceof javax.net.ssl.SSLException)return "تعذّر تأمين الاتصال بـ Google. تحقق من التاريخ والوقت في الهاتف."+tag;
  if(e instanceof IOException)return "انقطع الاتصال أثناء الرفع. أعد المحاولة."+tag;
  return "تعذّرت العملية مع Google Drive. بياناتك على الجهاز لم تتغير."+tag;
 }
 private void fail(PluginCall call,Exception e){
  String m=reasonOf(e);
  if(uploading){uploading=false;if(notifyFail)note("لم يكتمل رفع النسخة",m+" النسخة المشفّرة محفوظة داخل التطبيق.",0,true);else cleanup();}
  call.reject(m,e instanceof DriveError?((DriveError)e).code:(e instanceof IOException?"NETWORK":"FAILED"));
 }

 @PluginMethod public void status(PluginCall call){JSObject r=new JSObject();r.put("connected",prefs().getBoolean("linked",false));call.resolve(r);}

 @PluginMethod public void connect(PluginCall call){
  if(launcher==null||getActivity()==null){call.reject("تعذّر فتح تسجيل الدخول.","FAILED");return;}
  if(pendingConnect!=null){call.reject("تسجيل الدخول جارٍ بالفعل.","BUSY");return;}
  Identity.getAuthorizationClient(getActivity()).authorize(request()).addOnSuccessListener(res->{
   if(res.hasResolution()){
    try{pendingConnect=call;launcher.launch(new IntentSenderRequest.Builder(res.getPendingIntent().getIntentSender()).build());}
    catch(Exception e){pendingConnect=null;call.reject("تعذّر فتح شاشة Google.","FAILED");}
   }else{prefs().edit().putBoolean("linked",true).apply();JSObject r=new JSObject();r.put("connected",true);call.resolve(r);}
  }).addOnFailureListener(e->call.reject("تعذّر تسجيل الدخول. تأكد من وجود خدمات Google Play والإنترنت ثم أعد المحاولة.","AUTH"));
 }

 /** Called by MainActivity's launcher when Google's consent screen returns. */
 static void onConsentResult(ActivityResult result){
  PluginCall call=pendingConnect;pendingConnect=null;DriveBackupPlugin p=instance;
  if(call==null||p==null)return;
  if(result.getResultCode()!=Activity.RESULT_OK||result.getData()==null){JSObject r=new JSObject();r.put("connected",p.prefs().getBoolean("linked",false));r.put("cancelled",true);call.resolve(r);return;}
  try{
   AuthorizationResult ar=Identity.getAuthorizationClient(p.getContext()).getAuthorizationResultFromIntent(result.getData());
   if(ar.getAccessToken()==null)throw new Exception();
   p.prefs().edit().putBoolean("linked",true).apply();
   JSObject r=new JSObject();r.put("connected",true);call.resolve(r);
  }catch(Exception e){call.reject("لم تكتمل الموافقة على الصلاحية.","AUTH");}
 }

 @PluginMethod public void disconnect(PluginCall call){prefs().edit().putBoolean("linked",false).apply();JSObject r=new JSObject();r.put("connected",false);call.resolve(r);}

 private interface Work{void run(String token)throws Exception;}
 private void withToken(PluginCall call,Work w){withToken(call,w,false);}
 /** retried=true after one clear-token + re-authorize round: a stale token cached by Play services (Drive says 401) is dropped, never looped on. */
 private void withToken(PluginCall call,Work w,boolean retried){
  if(!prefs().getBoolean("linked",false)){call.reject("حساب Google غير مرتبط.","NOT_CONNECTED");return;}
  Activity act=getActivity();
  if(act==null){call.reject("افتح التطبيق وأعد المحاولة. تعذّر الوصول إلى شاشة التطبيق الآن.","NO_ACTIVITY");return;}
  try{
   Identity.getAuthorizationClient(act).authorize(request()).addOnSuccessListener(res->{
    // The link is the owner's choice: it is cleared ONLY by the explicit disconnect button. Google asking for a fresh consent never erases it.
    if(res.hasResolution()||res.getAccessToken()==null){call.reject("الحساب مرتبط لكن Google يطلب تأكيد الصلاحية من جديد.","NEEDS_CONSENT");return;}
    final String token=res.getAccessToken();
    new Thread(()->{
     try{w.run(token);}
     catch(DriveError e){
      if("NEEDS_CONSENT".equals(e.code)&&!retried){dropStaleToken(act,token,call,w,e);return;}
      fail(call,e);
     }
     catch(Exception e){fail(call,e);}
    }).start();
   }).addOnFailureListener(e->call.reject("تعذّر الاتصال بخدمات Google. تأكد من الإنترنت وخدمات Google Play ثم أعد المحاولة. ["+e.getClass().getSimpleName()+"]","AUTH"));
  }catch(Exception e){call.reject("تعذّر بدء الاتصال بـ Google. أعد المحاولة. ["+e.getClass().getSimpleName()+"]","AUTH");}
 }
 /** Drive refused the token with 401: drop it from Play services' cache and ask again. A fresh token is used once; if Google needs consent, the card's button now shows the real consent screen. */
 private void dropStaleToken(Activity act,String stale,PluginCall call,Work w,DriveError why){
  com.google.android.gms.auth.api.identity.AuthorizationClient cl=Identity.getAuthorizationClient(act);
  cl.clearToken(com.google.android.gms.auth.api.identity.ClearTokenRequest.builder().setToken(stale).build()).addOnCompleteListener(t->{
   try{
    cl.authorize(request()).addOnSuccessListener(res->{
     String fresh=res.hasResolution()?null:res.getAccessToken();
     if(fresh==null||fresh.equals(stale)){fail(call,new DriveError("NEEDS_CONSENT",why.getMessage()+" (تم مسح التوكن القديم. اضغط تأكيد الصلاحية لتظهر شاشة موافقة Google.)"));return;}
     new Thread(()->{try{w.run(fresh);}catch(Exception e){fail(call,e);}}).start();
    }).addOnFailureListener(e->fail(call,new DriveError("NEEDS_CONSENT",why.getMessage()+" ["+e.getClass().getSimpleName()+"]")));
   }catch(Exception e){fail(call,why);}
  });
 }

 private HttpURLConnection open(String url,String method,String token)throws IOException{
  HttpURLConnection c=(HttpURLConnection)new URL(url).openConnection();
  c.setRequestMethod(method);c.setConnectTimeout(20000);c.setReadTimeout(60000);
  c.setRequestProperty("Authorization","Bearer "+token);return c;
 }
 /** Drive's own error text, shortened. It never contains our token. */
 static String brief(String body){String b=body==null?"":body.replaceAll("\\s+"," ").trim();return b.isEmpty()?"بدون نص":(b.length()>160?b.substring(0,160):b);}
 private void check(HttpURLConnection c)throws Exception{
  int code=c.getResponseCode();if(code>=200&&code<300)return;
  String body="";try(InputStream e=c.getErrorStream()){if(e!=null)body=new String(readAll(e),"UTF-8");}
  if(code==401)throw new DriveError("NEEDS_CONSENT","الحساب مرتبط لكن Google رفض الصلاحية الحالية (رمز 401: "+brief(body)+"). اضغط تأكيد الصلاحية.");
  if(code==403&&body.contains("storageQuota"))throw new DriveError("QUOTA","مساحة Google Drive ممتلئة.");
  if(code==403&&(body.contains("accessNotConfigured")||body.contains("SERVICE_DISABLED")))throw new DriveError("API_DISABLED","خدمة Google Drive غير مفعّلة للتطبيق.");
  if(code==403)throw new DriveError("DENIED","لم تُمنح الصلاحية المطلوبة.");
  throw new DriveError("FAILED","تعذّرت العملية مع Google Drive (رمز "+code+").");
 }
 static byte[] readAll(InputStream in)throws IOException{ByteArrayOutputStream o=new ByteArrayOutputStream();byte[] b=new byte[16384];int n;while((n=in.read(b))>0)o.write(b,0,n);return o.toByteArray();}

 private List<JSONObject> listFiles(String token)throws Exception{
  String url="https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&pageSize=100&orderBy="+URLEncoder.encode("createdTime desc","UTF-8")+"&fields="+URLEncoder.encode("files(id,name,size,createdTime,appProperties)","UTF-8");
  HttpURLConnection c=open(url,"GET",token);check(c);
  JSONArray a=new JSONObject(new String(readAll(c.getInputStream()),"UTF-8")).getJSONArray("files");
  List<JSONObject> out=new ArrayList<>();
  for(int i=0;i<a.length();i++){JSONObject f=a.getJSONObject(i);if(DRIVE_NAME.matcher(f.optString("name")).matches())out.add(f);}
  return out;
 }
 private static String platformOf(JSONObject f){String n=f.optString("name");JSONObject ap=f.optJSONObject("appProperties");String p=ap!=null?ap.optString("platform",""):"";return p.isEmpty()?(n.startsWith("pc-")?"pc":"android"):p;}
 private JSObject toJs(JSONObject f)throws Exception{JSObject o=new JSObject();o.put("id",f.getString("id"));String n=f.getString("name");o.put("name",n);o.put("localName",n.replaceFirst("^(android|pc)-",""));o.put("platform",platformOf(f));JSONObject ap=f.optJSONObject("appProperties");o.put("format",ap!=null?ap.optString("format",""):"");o.put("size",Long.parseLong(f.optString("size","0")));o.put("createdTime",f.optString("createdTime"));return o;}

 @PluginMethod public void list(PluginCall call){withToken(call,token->{
  JSArray arr=new JSArray();for(JSONObject f:listFiles(token))arr.put(toJs(f));
  JSObject r=new JSObject();r.put("files",arr);call.resolve(r);
 });}

 private JSONObject sendOnce(String token,File f,String name,byte[] head,byte[] tail,String boundary)throws Exception{
  HttpURLConnection c=open("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields="+URLEncoder.encode("id,name,size,createdTime,appProperties","UTF-8"),"POST",token);
  c.setDoOutput(true);c.setRequestProperty("Content-Type","multipart/related; boundary="+boundary);
  c.setFixedLengthStreamingMode(head.length+f.length()+tail.length);
  try(OutputStream out=c.getOutputStream();InputStream in=new FileInputStream(f)){out.write(head);byte[] b=new byte[65536];int n;long sent=0,total=f.length();int lastPct=-1;while((n=in.read(b))>0){out.write(b,0,n);sent+=n;int pct=(int)(sent*100/Math.max(1,total));if(pct!=lastPct){lastPct=pct;JSObject pr=new JSObject();pr.put("name",name);pr.put("sent",sent);pr.put("total",total);pr.put("percent",pct);notifyListeners("progress",pr);if(pct%2==0||pct==100)note("جاري رفع النسخة إلى Google Drive",pct+"%",pct,false);}}out.write(tail);}
  check(c);
  JSONObject made=new JSONObject(new String(readAll(c.getInputStream()),"UTF-8"));
  return made;
 }

 @PluginMethod public void backup(PluginCall call){
  final String name=call.getString("name","");
  if(!NAME.matcher(name).matches()){call.reject("اسم النسخة غير صالح.","FAILED");return;}
  notifyFail=call.getBoolean("notifyFail",true);
  withToken(call,token->{
   File f=new File(new File(getContext().getFilesDir(),"backups"),name);
   if(!f.isFile()||f.length()<=0)throw new DriveError("FAILED","ملف النسخة غير موجود على الجهاز.");
   uploading=true;
   String boundary="fmb"+System.currentTimeMillis();
   byte[] head=("--"+boundary+"\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"+new JSONObject().put("name",PLATFORM+"-"+name).put("parents",new JSONArray().put("appDataFolder")).put("appProperties",new JSONObject().put("app","fixmanager").put("platform",PLATFORM).put("format",FORMAT)).toString()+"\r\n--"+boundary+"\r\nContent-Type: application/octet-stream\r\n\r\n").getBytes("UTF-8");
   byte[] tail=("\r\n--"+boundary+"--").getBytes("UTF-8");
   JSONObject made;
   try{made=sendOnce(token,f,name,head,tail,boundary);}
   catch(IOException first){Thread.sleep(3000);made=sendOnce(token,f,name,head,tail,boundary);}   // one automatic retry on a network error
   if(Long.parseLong(made.optString("size","-1"))!=f.length())throw new DriveError("FAILED","لم يتأكد حجم النسخة بعد الرفع. أعد المحاولة.");
   // Old copies are removed by the app (retention 7 daily + 4 weekly) only after this upload is verified; KEEP is just a safety cap.
   try{List<JSONObject> all=new ArrayList<>();for(JSONObject x:listFiles(token))if(PLATFORM.equals(platformOf(x)))all.add(x);for(int k=KEEP;k<all.size();k++){HttpURLConnection d=open("https://www.googleapis.com/drive/v3/files/"+all.get(k).getString("id"),"DELETE",token);d.getResponseCode();}}catch(Exception ignored){}
   uploading=false;
   note("تم رفع النسخة","تم حفظ نسخة بياناتك على Google Drive.",100,true);
   call.resolve(toJs(made));
  });
 }

 /** Deletes ONE Drive file made by this app on this platform (used by the app's retention rule after a verified upload). */
 @PluginMethod public void remove(PluginCall call){
  final String id=call.getString("id","");
  if(!ID.matcher(id).matches()){call.reject("معرّف غير صالح.","FAILED");return;}
  withToken(call,token->{
   boolean ours=false;for(JSONObject x:listFiles(token))if(id.equals(x.optString("id"))&&PLATFORM.equals(platformOf(x))){ours=true;break;}
   if(!ours)throw new DriveError("FAILED","الملف ليس من نسخ هذا التطبيق.");
   HttpURLConnection d=open("https://www.googleapis.com/drive/v3/files/"+id,"DELETE",token);int code=d.getResponseCode();
   if(code>=300&&code!=404)throw new DriveError("FAILED","تعذّر حذف نسخة قديمة.");
   JSObject r=new JSObject();r.put("removed",true);call.resolve(r);
  });
 }
 /** On app open: is this upload already on Drive (same name, same size as the file kept on the phone)? Also lets the app clear a progress notification left by a process that died. */
 @PluginMethod public void reconcile(PluginCall call){
  final String name=call.getString("name","");
  if(!NAME.matcher(name).matches()){call.reject("اسم النسخة غير صالح.","FAILED");return;}
  withToken(call,token->{
   File f=new File(new File(getContext().getFilesDir(),"backups"),name);
   JSObject r=new JSObject();r.put("local",f.isFile());r.put("found",false);
   if(f.isFile()){for(JSONObject x:listFiles(token)){if(PLATFORM.equals(platformOf(x))&&x.optString("name").equals(PLATFORM+"-"+name)&&Long.parseLong(x.optString("size","-1"))==f.length()){r.put("found",true);r.put("id",x.getString("id"));break;}}}
   call.resolve(r);
  });
 }
 /** Removes the progress notification unless an upload is really running in this process. */
 @PluginMethod public void clearNotification(PluginCall call){
  try{if(!uploading){androidx.core.app.NotificationManagerCompat nm=androidx.core.app.NotificationManagerCompat.from(getContext());nm.cancel(NID);nm.cancel(SID);}}catch(Exception ignored){}
  call.resolve();
 }
 /** A short foreground service (dataSync) so Android keeps the app alive while a backup is made and uploaded. */
 @PluginMethod public void keepAlive(PluginCall call){
  JSObject r=new JSObject();
  try{android.content.Intent i=new android.content.Intent(getContext(),DriveKeepAliveService.class);androidx.core.content.ContextCompat.startForegroundService(getContext(),i);r.put("started",true);}
  catch(Exception e){r.put("started",false);}
  call.resolve(r);
 }
 @PluginMethod public void releaseKeepAlive(PluginCall call){
  try{getContext().stopService(new android.content.Intent(getContext(),DriveKeepAliveService.class));}catch(Exception ignored){}
  call.resolve();
 }

 @PluginMethod public void download(PluginCall call){
  final String id=call.getString("id","");
  if(!ID.matcher(id).matches()){call.reject("معرّف النسخة غير صالح.","FAILED");return;}
  withToken(call,token->{
   HttpURLConnection m=open("https://www.googleapis.com/drive/v3/files/"+id+"?fields="+URLEncoder.encode("id,name,size,createdTime,appProperties","UTF-8"),"GET",token);check(m);
   JSONObject meta=new JSONObject(new String(readAll(m.getInputStream()),"UTF-8"));
   if(!DRIVE_NAME.matcher(meta.optString("name")).matches())throw new DriveError("FAILED","النسخة المختارة ليست نسخة Fix Manager.");
   {String pf=platformOf(meta);if(!PLATFORM.equals(pf)&&!"pc".equals(pf))throw new DriveError("UNSUPPORTED","هذه النسخة من إصدار آخر من البرنامج، ولا يدعم هذا الإصدار استعادتها بعد.");}
   long expected=Long.parseLong(meta.optString("size","-1"));
   HttpURLConnection c=open("https://www.googleapis.com/drive/v3/files/"+id+"?alt=media","GET",token);check(c);
   File tmp=new File(getContext().getCacheDir(),"drive-restore.part"),dest=new File(getContext().getCacheDir(),"drive-restore.msbak");
   long total=0;
   try(InputStream in=c.getInputStream();OutputStream out=new FileOutputStream(tmp)){byte[] b=new byte[65536];int n;int lastPct=-1;while((n=in.read(b))>0){out.write(b,0,n);total+=n;if(expected>0){int pct=(int)(total*100/expected);if(pct!=lastPct){lastPct=pct;JSObject pr=new JSObject();pr.put("id",id);pr.put("received",total);pr.put("total",expected);notifyListeners("downloadProgress",pr);}}}}
   if(total!=expected||total<=0){tmp.delete();throw new DriveError("FAILED","لم يكتمل تنزيل النسخة. أعد المحاولة.");}
   if(dest.exists())dest.delete();
   if(!tmp.renameTo(dest)){tmp.delete();throw new DriveError("FAILED","تعذّر تجهيز الملف المُنزَّل.");}
   JSObject r=toJs(meta);r.put("cachePath","drive-restore.msbak");call.resolve(r);
  });
 }
}
