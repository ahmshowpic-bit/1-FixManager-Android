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
 @Override public int onStartCommand(Intent intent,int flags,int startId){
  try{
   if(Build.VERSION.SDK_INT>=26){NotificationManager m=(NotificationManager)getSystemService(NOTIFICATION_SERVICE);if(m.getNotificationChannel(CH)==null)m.createNotificationChannel(new NotificationChannel(CH,"المزامنة مع الكمبيوتر",NotificationManager.IMPORTANCE_LOW));}
   int pct = intent != null ? intent.getIntExtra("progress", -1) : -1;
   String text = intent != null ? intent.getStringExtra("text") : null;
   String title = intent != null ? intent.getStringExtra("title") : null;
   NotificationCompat.Builder b = new NotificationCompat.Builder(this,CH)
     .setSmallIcon(R.drawable.ic_notification)
     .setContentTitle(title != null && !title.isEmpty() ? title : "جارٍ المزامنة مع الكمبيوتر")
     .setContentText(text != null && !text.isEmpty() ? text : "تستكمل المزامنة في الخلفية.")
     .setOngoing(true).setOnlyAlertOnce(true).setVisibility(NotificationCompat.VISIBILITY_PRIVATE);
   if(pct >= 0) b.setProgress(100, Math.min(100, pct), false);
   Notification n = b.build();
   if(Build.VERSION.SDK_INT>=29)startForeground(SID,n,ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);else startForeground(SID,n);
  }catch(Exception e){stopSelf();}
  return START_NOT_STICKY;
 }
 @Override public void onDestroy(){try{stopForeground(Service.STOP_FOREGROUND_REMOVE);}catch(Exception ignored){}super.onDestroy();}
 @Override public IBinder onBind(Intent intent){return null;}
}
