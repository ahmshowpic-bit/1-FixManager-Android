package com.shop.maintenance;
import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import androidx.activity.result.ActivityResult;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import com.getcapacitor.*;
import com.getcapacitor.annotation.*;
import android.content.Intent;
import com.google.android.gms.auth.GoogleAuthUtil;
import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.signin.GoogleSignIn;
import com.google.android.gms.auth.api.signin.GoogleSignInAccount;
import com.google.android.gms.auth.api.signin.GoogleSignInOptions;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.tasks.Task;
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
 static final int KEEP=1;   // one copy: the app keeps exactly one backup on Drive and removes the previous one after a verified upload (this is the native safety cap too)
 static final Pattern NAME=Pattern.compile("^backup-\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}\\.msbak$");
 static final Pattern DRIVE_NAME=Pattern.compile("^(android|pc)-backup-\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}\\.msbak$");
 static final String PLATFORM="android",FORMAT="msbak-v2";
 static final Pattern ID=Pattern.compile("^[A-Za-z0-9_-]{5,200}$");
 static ActivityResultLauncher<IntentSenderRequest> launcher;
 /** The Sign in with Google screen: it is what mints the id_token the queue signs in with. */
 static ActivityResultLauncher<Intent> googleLauncher;
 static volatile PluginCall pendingGoogle;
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
 // ONE consent for both things he is signing in to: the Drive folder this app backs up to, and the identity the queue
 // signs in with. Adding the identity scopes here is what makes a single Google screen enough — the access token that comes
 // back covers both, and Firebase accepts it through GoogleAuthProvider.
 private AuthorizationRequest request(){return AuthorizationRequest.builder().setRequestedScopes(Arrays.asList(
   new Scope(SCOPE),new Scope("openid"),new Scope("email"),new Scope("profile"))).build();}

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

 @PluginMethod public void status(PluginCall call){JSObject r=new JSObject();r.put("connected",prefs().getBoolean("linked",false));r.put("lastError",prefs().getString("lastError",null));call.resolve(r);}

 /**
  * One Google screen for both things: Sign in with Google with the web client id (that is what mints an id_token) and the
  * Drive app-data scope on the same request. The id_token signs the queue in; the access token is what the backup already uses.
  * The Authorization API alone cannot do this: it returns no id_token, and identity scopes are not what it grants.
  */
 @PluginMethod public void signInWithGoogle(PluginCall call){
  String web=call.getString("webClientId",null);
  Activity act=getActivity();
  if(web==null||web.isEmpty()){call.reject("النسخة دي مش متظبطة: مفيش webClientId في إعدادات المزامنة. بياناتك على الجهاز زي ما هي. [webClientId]", "NO_WEB_CLIENT_ID");return;}
  if(act==null||googleLauncher==null){call.reject("تعذّر فتح شاشة Google. افتح التطبيق وأعد المحاولة. [no activity]", "NO_ACTIVITY");return;}
  if(pendingGoogle!=null){call.reject("تسجيل الدخول جارٍ بالفعل.", "BUSY");return;}
  try{
   GoogleSignInOptions opts=new GoogleSignInOptions.Builder(GoogleSignInOptions.DEFAULT_SIGN_IN)
     .requestIdToken(web).requestEmail().requestScopes(new Scope(SCOPE)).build();
   pendingGoogle=call;
   googleLauncher.launch(GoogleSignIn.getClient(act,opts).getSignInIntent());
  }catch(Exception e){pendingGoogle=null;call.reject("تعذّر بدء تسجيل الدخول بجوجل. ["+e.getClass().getSimpleName()+"]", "AUTH");}
 }

 /** Called by MainActivity's launcher when the Sign in with Google screen returns. */
 static void onGoogleSignInResult(ActivityResult result){
  PluginCall call=pendingGoogle;pendingGoogle=null;DriveBackupPlugin p=instance;
  if(call==null||p==null)return;
  Task<GoogleSignInAccount> task=GoogleSignIn.getSignedInAccountFromIntent(result.getData());
  try{
   GoogleSignInAccount acc=task.getResult(ApiException.class);
   final String idToken=acc==null?null:acc.getIdToken();
   final String email=acc==null?null:acc.getEmail();
   if(idToken==null||acc.getAccount()==null){
    p.rememberError("no id token ["+(email==null?"no email":email)+"]");
    call.reject("جوجل رجّع الحساب من غير id token. اتأكد إن الـ webClientId بتاع نفس مشروع Firebase. [no_id_token]", "NO_ID_TOKEN");return;
   }
   // the Drive half of the same consent, off the main thread: GoogleAuthUtil blocks
   new Thread(()->{
    try{
     String access=GoogleAuthUtil.getToken(p.getContext(),acc.getAccount(),"oauth2:"+SCOPE);
     p.prefs().edit().putBoolean("linked",true).remove("lastError").apply();
     JSObject r=new JSObject();r.put("connected",true);r.put("idToken",idToken);r.put("accessToken",access);r.put("email",email);
     call.resolve(r);
    }catch(Exception e){p.rememberError("drive token ["+e.getClass().getSimpleName()+"] "+brief(e.getMessage()));
     call.reject("تم تسجيل الدخول، بس تصريح Drive ما جمش. ["+e.getClass().getSimpleName()+"]", "DRIVE_TOKEN");}
   }).start();
  }catch(ApiException e){
   int st=e.getStatusCode();
   p.rememberError("google sign-in ["+st+"] "+brief(e.getStatusMessage()));
   // 12501: he closed the screen. Everything else is Google's own code, and it is worth reading out.
   if(st==12501){JSObject r=new JSObject();r.put("connected",p.prefs().getBoolean("linked",false));r.put("cancelled",true);call.resolve(r);return;}
   call.reject("موافقة Google ما كملتش. [google "+st+(e.getStatusMessage()==null?"":": "+brief(e.getStatusMessage()))+"]", "AUTH");
  }catch(Exception e){
   p.rememberError("sign-in ["+e.getClass().getSimpleName()+"] "+brief(e.getMessage()));
   call.reject("تعذّر إكمال تسجيل الدخول. ["+e.getClass().getSimpleName()+"]", "AUTH");
  }
 }

 /** The last Google failure, kept so the card can show it after the toast is gone. */
 void rememberError(String detail){try{prefs().edit().putString("lastError",detail==null?null:(detail.length()>300?detail.substring(0,300):detail)).apply();}catch(Exception e){}}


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
   JSObject r=new JSObject();r.put("connected",true);
   // the queue's sign-in: the same token, handed to the app so Firebase can accept it. Never stored here.
   r.put("accessToken",ar.getAccessToken());
   call.resolve(r);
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

 // ------------------------------------------------ sync: one small file per device, kept apart from the backups
 // These two files carry the change packets the two devices exchange. They are named without the backup pattern, so
 // they never appear in his backup list and can never be restored as a backup by mistake.
 static final Pattern SYNC_PATH=Pattern.compile("^sync/[a-z0-9-]{1,60}\\.json$");
 static final long SYNC_MAX=4L*1024*1024;
 static final String SYNC_KIND="sync";

 private static String syncDriveName(String name){return name.replace('/','-');}

 private JSONObject findSync(String token,String name)throws Exception{
  String q="name = '"+syncDriveName(name)+"' and trashed = false";
  String url="https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&pageSize=10&q="+URLEncoder.encode(q,"UTF-8")+"&fields="+URLEncoder.encode("files(id,name,size,modifiedTime,appProperties)","UTF-8");
  HttpURLConnection c=open(url,"GET",token);check(c);
  JSONArray a=new JSONObject(new String(readAll(c.getInputStream()),"UTF-8")).getJSONArray("files");
  for(int i=0;i<a.length();i++){JSONObject f=a.getJSONObject(i);JSONObject ap=f.optJSONObject("appProperties");if(ap!=null&&SYNC_KIND.equals(ap.optString("kind","")))return f;}
  return null;
 }

 /** Writes one sync file, replacing its previous content so Drive keeps exactly two small files. */
 @PluginMethod public void syncPut(PluginCall call){
  final String name=call.getString("name","");final String body=call.getString("body","");
  if(!SYNC_PATH.matcher(name).matches()){call.reject("اسم ملف المزامنة غير صالح.","FAILED");return;}
  if(body==null||body.getBytes().length>SYNC_MAX){call.reject("بيانات المزامنة أكبر من الحد.","FAILED");return;}
  withToken(call,token->{
   byte[] data=body.getBytes("UTF-8");
   JSONObject found=findSync(token,name);
   if(found!=null){
    HttpURLConnection c=open("https://www.googleapis.com/upload/drive/v3/files/"+found.getString("id")+"?uploadType=media&fields="+URLEncoder.encode("id,name,size","UTF-8"),"PATCH",token);
    c.setDoOutput(true);c.setRequestProperty("Content-Type","application/json; charset=UTF-8");c.setFixedLengthStreamingMode(data.length);
    try(OutputStream out=c.getOutputStream()){out.write(data);}
    check(c);
    JSObject r=new JSObject();r.put("name",name);call.resolve(r);return;
   }
   String boundary="fm"+System.currentTimeMillis();
   JSONObject meta=new JSONObject().put("name",syncDriveName(name)).put("parents",new JSONArray().put("appDataFolder"))
    .put("appProperties",new JSONObject().put("app","fixmanager").put("platform",PLATFORM).put("kind",SYNC_KIND));
   ByteArrayOutputStream mp=new ByteArrayOutputStream();
   try{
    mp.write(("--"+boundary+"\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"+meta.toString()+"\r\n--"+boundary+"\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n").getBytes("UTF-8"));
    mp.write(data);
    mp.write(("\r\n--"+boundary+"--\r\n").getBytes("UTF-8"));
   }catch(IOException e){throw new DriveError("FAILED","تعذّر تجهيز بيانات المزامنة.");}
   byte[] all=mp.toByteArray();
   HttpURLConnection c=open("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields="+URLEncoder.encode("id,name,size","UTF-8"),"POST",token);
   c.setDoOutput(true);c.setRequestProperty("Content-Type","multipart/related; boundary="+boundary);c.setFixedLengthStreamingMode(all.length);
   try(OutputStream out=c.getOutputStream()){out.write(all);}
   check(c);
   JSObject r=new JSObject();r.put("name",name);call.resolve(r);
  });
 }

 /** Reads the other device's file; present=false when it has not written one yet. */
 @PluginMethod public void syncGet(PluginCall call){
  final String name=call.getString("name","");
  if(!SYNC_PATH.matcher(name).matches()){call.reject("اسم ملف المزامنة غير صالح.","FAILED");return;}
  withToken(call,token->{
   JSONObject found=findSync(token,name);
   JSObject r=new JSObject();r.put("name",name);
   if(found==null){r.put("present",false);r.put("body","");call.resolve(r);return;}
   HttpURLConnection c=open("https://www.googleapis.com/drive/v3/files/"+found.getString("id")+"?alt=media","GET",token);check(c);
   String text=new String(readAll(c.getInputStream()),"UTF-8");
   if(text.getBytes().length>SYNC_MAX)throw new DriveError("FAILED","ملف المزامنة أكبر من الحد.");
   r.put("present",true);r.put("body",text);call.resolve(r);
  });
 }

 /** A resumable chunk must be a multiple of 256 KB (except the last one); 1 MB keeps the request count low. */
 static final int CHUNK=1024*1024;
 /** A dropped connection resumes from the last byte Drive confirmed; this is how many consecutive failures we accept. */
 static final int RESUMABLE_TRIES=6;

 /** The container version the file really is (header JSON "v"), so Drive's appProperties never lie about the format. */
 private static String formatOf(File f){
  try(RandomAccessFile raf=new RandomAccessFile(f,"r")){
   byte[] head=new byte[12];
   if(raf.read(head)<12||!"MSBAK001".equals(new String(head,0,8,"UTF-8")))return FORMAT;
   long len=((long)(head[8]&0xff)<<24)|((long)(head[9]&0xff)<<16)|((long)(head[10]&0xff)<<8)|(long)(head[11]&0xff);
   if(len<2||len>65536)return FORMAT;
   byte[] hb=new byte[(int)len];
   if(raf.read(hb)<hb.length)return FORMAT;
   int v=new JSONObject(new String(hb,"UTF-8")).optInt("v",0);
   return v==2?"msbak-v2":(v==3?"msbak-v3":FORMAT);
  }catch(Exception e){return FORMAT;}
 }

 private JSONObject metadata(String name,String format)throws Exception{
  return new JSONObject().put("name",PLATFORM+"-"+name).put("parents",new JSONArray().put("appDataFolder"))
   .put("appProperties",new JSONObject().put("app","fixmanager").put("platform",PLATFORM).put("format",format));
 }

 /** Last byte Drive reports for a "Range: bytes=0-N" header, or -1 when there is none. */
 private static long rangeEnd(String range){
  if(range==null)return -1;int i=range.lastIndexOf('-');if(i<0)return -1;
  try{return Long.parseLong(range.substring(i+1).trim());}catch(NumberFormatException e){return -1;}
 }

 /** Opens a resumable session with the same metadata the single-shot upload used, and returns its URI. */
 private String startSession(String token,File f,String name,String format)throws Exception{
  HttpURLConnection c=open("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields="+URLEncoder.encode("id,name,size,createdTime,appProperties","UTF-8"),"POST",token);
  c.setInstanceFollowRedirects(false);
  c.setDoOutput(true);
  c.setRequestProperty("Content-Type","application/json; charset=UTF-8");
  c.setRequestProperty("X-Upload-Content-Type","application/octet-stream");
  c.setRequestProperty("X-Upload-Content-Length",String.valueOf(f.length()));
  byte[] body=metadata(name,format).toString().getBytes("UTF-8");
  c.setFixedLengthStreamingMode(body.length);
  try(OutputStream out=c.getOutputStream()){out.write(body);}
  check(c);
  String loc=c.getHeaderField("Location");
  if(loc==null||!loc.startsWith("https://"))throw new DriveError("FAILED","لم يبدأ الرفع المتواصل مع Google Drive. أعد المحاولة.");
  return loc;
 }

 /** What Drive already holds for a session: offset>0 = resume from there, made!=null = the file is finished. */
 static final class Probe{final long offset;final JSONObject made;Probe(long o,JSONObject m){offset=o;made=m;}}

 private Probe probe(String token,String session,long total)throws Exception{
  HttpURLConnection c=open(session,"PUT",token);
  c.setInstanceFollowRedirects(false);
  c.setDoOutput(true);
  c.setRequestProperty("Content-Range","bytes */"+total);
  c.setFixedLengthStreamingMode(0);
  c.getOutputStream().close();
  int code=c.getResponseCode();
  if(code==308)return new Probe(Math.max(0,rangeEnd(c.getHeaderField("Range"))+1),null);
  if(code==404||code==410)throw new DriveError("SESSION_GONE","انتهت جلسة الرفع.");
  check(c);
  return new Probe(total,new JSONObject(new String(readAll(c.getInputStream()),"UTF-8")));
 }

 /** One PUT of the next chunk. Returns null when Drive kept only part of it (probe() then says how much). */
 private JSONObject putChunk(String token,String session,File f,String name,long from,long total)throws Exception{
  long to=Math.min(total,from+CHUNK)-1;
  HttpURLConnection c=open(session,"PUT",token);
  c.setInstanceFollowRedirects(false);
  c.setDoOutput(true);
  c.setRequestProperty("Content-Range","bytes "+from+"-"+to+"/"+total);
  c.setFixedLengthStreamingMode(to-from+1);
  long at=from;int lastPct=-1;
  try(OutputStream out=c.getOutputStream();RandomAccessFile raf=new RandomAccessFile(f,"r")){
   raf.seek(from);
   byte[] b=new byte[65536];long left=to-from+1;
   while(left>0){
    int n=raf.read(b,0,(int)Math.min(b.length,left));
    if(n<=0)throw new DriveError("FAILED","تغيّر ملف النسخة أثناء الرفع. أعد المحاولة.");
    out.write(b,0,n);left-=n;at+=n;
    int pct=(int)(at*100/Math.max(1,total));
    if(pct!=lastPct){lastPct=pct;JSObject pr=new JSObject();pr.put("name",name);pr.put("sent",at);pr.put("total",total);pr.put("percent",pct);notifyListeners("progress",pr);if(pct%2==0||pct==100)note("جاري رفع النسخة إلى Google Drive",pct+"%",pct,false);}
   }
  }
  int code=c.getResponseCode();
  if(code==308)return null;
  check(c);
  return new JSONObject(new String(readAll(c.getInputStream()),"UTF-8"));
 }

 /**
  * Uploads one backup through a resumable session: the file goes up in 1 MB chunks, and after a dropped connection the
  * session is asked how much it already has so the next chunk starts there instead of at zero. Name, app folder,
  * appProperties, size verification and the retention rules are unchanged: only the transport is different.
  */
 private JSONObject sendResumable(String token,File f,String name,String format)throws Exception{
  final long total=f.length();
  String session=startSession(token,f,name,format);
  long sent=0;int tries=0;
  while(true){
   long before=sent;
   try{
    if(sent>=total){
     Probe p=probe(token,session,total);
     if(p.made!=null)return p.made;
     sent=p.offset;
    }else{
     JSONObject made=putChunk(token,session,f,name,sent,total);
     if(made!=null)return made;
     Probe p=probe(token,session,total);
     if(p.made!=null)return p.made;
     sent=p.offset;
    }
    tries=0;
   }catch(IOException e){
    if(++tries>RESUMABLE_TRIES)throw e;
    Thread.sleep(1500L*tries);
    try{sent=Math.max(sent,probe(token,session,total).offset);}   // resume where Drive stopped, never rewind
    catch(DriveError gone){session=startSession(token,f,name,format);sent=0;}
   }catch(DriveError e){
    if(!"SESSION_GONE".equals(e.code)||++tries>RESUMABLE_TRIES)throw e;
    session=startSession(token,f,name,format);sent=0;
   }
   if(sent<=before&&sent<total&&++tries>RESUMABLE_TRIES)throw new DriveError("FAILED","لم يتقدّم رفع النسخة. تحقق من الاتصال وأعد المحاولة.");
  }
 }

 @PluginMethod public void backup(PluginCall call){
  final String name=call.getString("name","");
  if(!NAME.matcher(name).matches()){call.reject("اسم النسخة غير صالح.","FAILED");return;}
  notifyFail=call.getBoolean("notifyFail",true);
  withToken(call,token->{
   File f=new File(new File(getContext().getFilesDir(),"backups"),name);
   if(!f.isFile()||f.length()<=0)throw new DriveError("FAILED","ملف النسخة غير موجود على الجهاز.");
   uploading=true;
   JSONObject made;
   try{made=sendResumable(token,f,name,formatOf(f));}
   catch(IOException e){throw new DriveError("FAILED","انقطع الاتصال أثناء رفع النسخة. أعد المحاولة، وسيكمل الرفع من حيث توقف.");}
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
