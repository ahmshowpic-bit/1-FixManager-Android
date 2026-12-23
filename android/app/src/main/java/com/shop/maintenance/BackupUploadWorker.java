package com.shop.maintenance;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.SharedPreferences;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import com.google.android.gms.auth.GoogleAuthUtil;
import com.google.android.gms.auth.UserRecoverableAuthException;
import com.google.android.gms.auth.api.signin.GoogleSignIn;
import com.google.android.gms.auth.api.signin.GoogleSignInAccount;
import java.io.File;
import org.json.JSONObject;

/**
 * Finishes an upload the app owed, even if the process died or the phone restarted.
 *
 * It uploads a file that ALREADY EXISTS on the device and nothing else: it makes no copy, so it can never run a copy
 * over a live one, and it opens no database at all. One unique work name with KEEP means a second upload is never
 * queued over a running one.
 *
 * The token is minted with the context-based GoogleAuthUtil path (no Activity needed). When Google wants a fresh
 * consent screen the Worker cannot show it, so it PARKS: the pending marker stays, the work ends quietly, and the
 * next time the app is opened the normal resume path finishes the upload. An upload must never vanish silently.
 */
public class BackupUploadWorker extends Worker {
 static final String WORK="drive-backup-upload";
 static final String CHANNEL="fixmanager_drive_backup";
 static final int NID=7301;

 public BackupUploadWorker(@NonNull Context context,@NonNull WorkerParameters params){super(context,params);}

 @Override @NonNull public Result doWork(){
  Context ctx=getApplicationContext();
  SharedPreferences prefs=ctx.getSharedPreferences("drive_backup",Context.MODE_PRIVATE);
  String name=prefs.getString("pending","");
  // Nothing owed (another path already finished it): done, and do not touch the marker.
  if(name==null||!DriveBackupPlugin.NAME.matcher(name).matches())return Result.success();
  File f=new File(new File(ctx.getFilesDir(),"backups"),name);
  if(!f.isFile()||f.length()<=0){prefs.edit().remove("pending").apply();return Result.success();}
  // Not linked (or the owner unlinked it): permanent for the background. The native marker goes, with the reason left
  // where the card can show it; the app keeps its own marker, so re-linking still finishes the debt when it is opened.
  if(!prefs.getBoolean("linked",false))return permanent(prefs,"unlinked");
  GoogleSignInAccount acc=GoogleSignIn.getLastSignedInAccount(ctx);
  if(acc==null||acc.getAccount()==null)return permanent(prefs,"no-account");
  String token;
  try{
   token=GoogleAuthUtil.getToken(ctx,acc.getAccount(),"oauth2:"+DriveBackupPlugin.SCOPE);
  }catch(UserRecoverableAuthException needsConsent){
   return Result.success();            // park: only the app can show the consent screen
  }catch(Exception transientFailure){
   return Result.retry();              // no network, Play services asleep: try again later
  }
  try{
   JSONObject made=DriveUpload.sendResumable(token,f,name,DriveUpload.formatOf(f),(n,sent,total,pct)->progress(ctx,pct));
   if(Long.parseLong(made.optString("size","-1"))!=f.length())return Result.retry();
   prefs.edit().remove("pending").apply();
   note(ctx,"تم رفع النسخة الاحتياطية","تم حفظ نسخة بياناتك في Google Drive.",100,true);
   return Result.success();
  }catch(DriveBackupPlugin.DriveError e){
   if("NEEDS_CONSENT".equals(e.code))return Result.success();   // consent: park, the app finishes it on open
   if("QUOTA".equals(e.code)||"API_DISABLED".equals(e.code)||"DENIED".equals(e.code))return permanent(prefs,e.code);
   return Result.retry();                                       // transient: keep the debt and try again
  }catch(Exception e){
   return Result.retry();
  }
 }

 /**
  * A failure that retrying cannot fix: drop the native marker and leave the reason where the app shows it, so nothing
  * spins in the background forever. The app's own marker is untouched, so the debt still surfaces when it is opened.
  * The table is shared/driveFailure.ts; this is its background twin.
  */
 private static Result permanent(SharedPreferences prefs,String why){
  prefs.edit().remove("pending").putString("lastError","drive upload parked: "+why).apply();
  return Result.success();
 }

 /** Silent progress, same channel and id as the app's own upload notification so it replaces it rather than piling up. */
 private static void progress(Context ctx,int pct){
  if(pct%5!=0&&pct!=100)return;
  note(ctx,"جارٍ رفع النسخة الاحتياطية إلى Google Drive",pct+"%",pct,false);
 }

 private static void note(Context ctx,String title,String text,int percent,boolean finished){
  try{
   NotificationManagerCompat nm=NotificationManagerCompat.from(ctx);
   if(!nm.areNotificationsEnabled())return;
   NotificationManager m=(NotificationManager)ctx.getSystemService(Context.NOTIFICATION_SERVICE);
   if(m.getNotificationChannel(CHANNEL)==null)m.createNotificationChannel(new NotificationChannel(CHANNEL,"نسخ Google Drive الاحتياطي",NotificationManager.IMPORTANCE_LOW));
   Notification n=new NotificationCompat.Builder(ctx,CHANNEL).setSmallIcon(R.drawable.ic_notification).setContentTitle(title).setContentText(text)
     .setOnlyAlertOnce(true).setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
     .setProgress(100,percent,false).setOngoing(!finished).setAutoCancel(finished).build();
   nm.notify(NID,n);
  }catch(Exception ignored){}
 }
}
