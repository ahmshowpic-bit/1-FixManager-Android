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

/** Keeps the process alive (foreground service, type dataSync) only while a Drive backup is made and uploaded. Holds no data and does no work itself. */
public class DriveKeepAliveService extends Service {
 @Override public int onStartCommand(Intent intent,int flags,int startId){
  try{
   if(Build.VERSION.SDK_INT>=26){NotificationManager m=(NotificationManager)getSystemService(NOTIFICATION_SERVICE);if(m.getNotificationChannel(DriveBackupPlugin.NCH)==null)m.createNotificationChannel(new NotificationChannel(DriveBackupPlugin.NCH,"نسخ Google Drive الاحتياطي",NotificationManager.IMPORTANCE_LOW));}
   Notification n=new NotificationCompat.Builder(this,DriveBackupPlugin.NCH).setSmallIcon(R.drawable.ic_notification).setContentTitle("جاري تجهيز النسخة الاحتياطية").setOngoing(true).setOnlyAlertOnce(true).setVisibility(NotificationCompat.VISIBILITY_PRIVATE).build();
   if(Build.VERSION.SDK_INT>=29)startForeground(DriveBackupPlugin.SID,n,ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);else startForeground(DriveBackupPlugin.SID,n);
  }catch(Exception e){stopSelf();}
  return START_NOT_STICKY;
 }
 @Override public void onDestroy(){try{stopForeground(Service.STOP_FOREGROUND_REMOVE);}catch(Exception ignored){}super.onDestroy();}
 @Override public IBinder onBind(Intent intent){return null;}
}
