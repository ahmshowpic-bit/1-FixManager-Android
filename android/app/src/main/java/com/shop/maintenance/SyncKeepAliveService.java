package com.shop.maintenance;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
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
 private long lastUpdateAt = 0L;
 private final android.os.Handler watchdog = new android.os.Handler(android.os.Looper.getMainLooper());
 private final Runnable stale = new Runnable(){ @Override public void run(){
  if(lastUpdateAt>0 && System.currentTimeMillis()-lastUpdateAt>=STALE_MS){ try{stopForeground(Service.STOP_FOREGROUND_REMOVE);}catch(Exception ignored){} stopSelf(); }
  else watchdog.postDelayed(this, STALE_MS);
 }};
 @Override public int onStartCommand(Intent intent,int flags,int startId){
  lastUpdateAt = System.currentTimeMillis();
  watchdog.removeCallbacks(stale); watchdog.postDelayed(stale, STALE_MS);
  try{
   if(Build.VERSION.SDK_INT>=26){NotificationManager m=(NotificationManager)getSystemService(NOTIFICATION_SERVICE);if(m.getNotificationChannel(CH)==null)m.createNotificationChannel(new NotificationChannel(CH,"المزامنة مع الكمبيوتر",NotificationManager.IMPORTANCE_LOW));}
   int pct = intent != null ? intent.getIntExtra("progress", -1) : -1;
   String text = intent != null ? intent.getStringExtra("text") : null;
   String title = intent != null ? intent.getStringExtra("title") : null;
   NotificationCompat.Builder b = new NotificationCompat.Builder(this,CH)
     .setSmallIcon(R.drawable.ic_notification)
     .setContentTitle(title != null && !title.isEmpty() ? title : "المزامنة مع الكمبيوتر")
     .setContentText(text != null && !text.isEmpty() ? text : "تحديث الحالة…")
     .setOngoing(true).setOnlyAlertOnce(true).setVisibility(NotificationCompat.VISIBILITY_PRIVATE);
   if(pct >= 0) b.setProgress(100, Math.min(100, pct), false);
   Notification n = b.build();
   if(Build.VERSION.SDK_INT>=29)startForeground(SID,n,ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);else startForeground(SID,n);
  }catch(Exception e){stopSelf();}
  return START_NOT_STICKY;
 }
 @Override public void onDestroy(){watchdog.removeCallbacksAndMessages(null);try{stopForeground(Service.STOP_FOREGROUND_REMOVE);}catch(Exception ignored){}super.onDestroy();}
 @Override public IBinder onBind(Intent intent){return null;}
}
