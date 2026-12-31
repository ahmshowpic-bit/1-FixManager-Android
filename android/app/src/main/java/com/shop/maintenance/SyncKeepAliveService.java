package com.shop.maintenance;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;

/**
 * Foreground service (dataSync) keeping the process alive while the first transfer /
 * sync runs in the background, so the customer keeps working and never waits in the
 * foreground. Holds no data and does no work itself; the WebView exchange tick drives it.
 * Progress arrives via intent extras from the plugin.
 */
public class SyncKeepAliveService extends Service {
 public static final String CH = "fixmanager-sync";
 public static final int SID = 4711;
 /**
  * The banner must never outlive the exchange. The page updates it every two seconds while an exchange runs, so a window
  * with no update means the exchange ended, failed, timed out, or the page is gone — and the service stops itself
  * instead of leaving «جارٍ المزامنة» in the shade for hours. He reported exactly that on 20/12.
  */
 public static final long STALE_MS = 20000L;
 /**
  * «شغالة في الخلفية»: a persistent banner for the background sync, not a progress banner for one transfer. In this mode
  * there is no watchdog and no progress: the exchange and the pass keep running while the screen is off, and the service
  * is stopped only when sync is turned off or the device is unlinked. Android requires the visible notification for a
  * dataSync foreground service, so the text is written for a shop owner, not for a log.
  */
 public static final String DEFAULT_TITLE = "المزامنة مع الكمبيوتر شغالة";
 public static final String DEFAULT_TEXT = "بيانات المحل بتتطابق مع الكمبيوتر وانت مش فاتح البرنامج.";
 private boolean persistent = false;
 private long lastUpdateAt = 0L;
 /**
  * The screen going off must not stop the shop syncing. A foreground service keeps the PROCESS alive; it does not keep
  * the page's timers running, and it does not keep the CPU awake. So the service holds a partial wake lock while its
  * banner is up, and wakes the page itself once a minute (SyncNudge) — a call from the app is not a timer and runs even
  * when the page's timers are suspended.
  */
 public static final long NUDGE_MS = 60000L;
 private PowerManager.WakeLock lock = null;
 private final Handler nudgeHandler = new Handler(Looper.getMainLooper());
 private final Runnable nudge = new Runnable(){ @Override public void run(){
  try { SyncNudge.nudge(); } catch (Throwable ignored) { }
  nudgeHandler.postDelayed(this, NUDGE_MS);
 }};
 private final android.os.Handler watchdog = new android.os.Handler(android.os.Looper.getMainLooper());
 private final Runnable stale = new Runnable(){ @Override public void run(){
  if(persistent) return;   // the background sync is meant to stay; nothing to expire
  if(lastUpdateAt>0 && System.currentTimeMillis()-lastUpdateAt>=STALE_MS){ try{stopForeground(Service.STOP_FOREGROUND_REMOVE);}catch(Exception ignored){} stopSelf(); }
  else watchdog.postDelayed(this, STALE_MS);
 }};
 @Override public int onStartCommand(Intent intent,int flags,int startId){
  lastUpdateAt = System.currentTimeMillis();
  if(intent != null && intent.getBooleanExtra("persistent", false)) persistent = true;
  if(intent != null && intent.getBooleanExtra("persistent", false) == false && intent.hasExtra("persistent")) persistent = false;
  watchdog.removeCallbacks(stale); watchdog.postDelayed(stale, STALE_MS);
  try{
   if(lock==null){PowerManager pm=(PowerManager)getSystemService(POWER_SERVICE);lock=pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"fixmanager:sync");lock.setReferenceCounted(false);}
   if(!lock.isHeld())lock.acquire();
  }catch(Throwable ignored){}
  nudgeHandler.removeCallbacks(nudge); nudgeHandler.postDelayed(nudge, NUDGE_MS);
  try{
   if(Build.VERSION.SDK_INT>=26){NotificationManager m=(NotificationManager)getSystemService(NOTIFICATION_SERVICE);if(m.getNotificationChannel(CH)==null)m.createNotificationChannel(new NotificationChannel(CH,"المزامنة مع الكمبيوتر",NotificationManager.IMPORTANCE_LOW));}
   int pct = intent != null ? intent.getIntExtra("progress", -1) : -1;
   String text = intent != null ? intent.getStringExtra("text") : null;
   String title = intent != null ? intent.getStringExtra("title") : null;
   NotificationCompat.Builder b = new NotificationCompat.Builder(this,CH)
     .setSmallIcon(R.drawable.ic_notification)
     .setContentTitle(title != null && !title.isEmpty() ? title : (persistent ? DEFAULT_TITLE : "المزامنة مع الكمبيوتر"))
     .setContentText(text != null && !text.isEmpty() ? text : (persistent ? DEFAULT_TEXT : "تحديث الحالة…"))
     .setOngoing(true).setOnlyAlertOnce(true).setVisibility(NotificationCompat.VISIBILITY_PRIVATE);
   if(pct >= 0) b.setProgress(100, Math.min(100, pct), false);
   Notification n = b.build();
   if(Build.VERSION.SDK_INT>=29)startForeground(SID,n,ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);else startForeground(SID,n);
  }catch(Exception e){stopSelf();}
  // A persistent banner is the app's own promise that the shop keeps syncing: let Android restart it if it is killed.
  return persistent ? START_STICKY : START_NOT_STICKY;
 }
 @Override public void onDestroy(){
  watchdog.removeCallbacksAndMessages(null);
  nudgeHandler.removeCallbacksAndMessages(null);
  try{ if(lock!=null && lock.isHeld())lock.release(); }catch(Throwable ignored){}
  lock=null;
  try{stopForeground(Service.STOP_FOREGROUND_REMOVE);}catch(Exception ignored){}
  super.onDestroy();
 }
 @Override public IBinder onBind(Intent intent){return null;}
}
