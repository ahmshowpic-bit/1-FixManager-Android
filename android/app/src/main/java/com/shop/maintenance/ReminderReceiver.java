package com.shop.maintenance;
import android.app.*;
import android.content.*;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import org.json.*;

/** Local per-repair reminders. Stores IDs/timestamps plus the device's own name line (no customer, money or keys), and never opens the encrypted shop DB. */
public class ReminderReceiver extends BroadcastReceiver {
 static final String CHANNEL="fixmanager_private_reminders";
 static final String TAG="repair_reminder";
 static SharedPreferences prefs(Context c){return c.getSharedPreferences("phone_features",Context.MODE_PRIVATE);}
 static PendingIntent pending(Context c){return PendingIntent.getBroadcast(c,701,new Intent(c,ReminderReceiver.class).setAction("tick"),PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);}
 static JSONArray rows(Context c)throws JSONException{return new JSONArray(prefs(c).getString("repair_rows","[]"));}
 static boolean allowed(Context c){
  if(!prefs(c).getBoolean("notifications",false)||!prefs(c).getBoolean("reminder_snapshot_valid",false)||!NotificationManagerCompat.from(c).areNotificationsEnabled())return false;
  NotificationManager nm=(NotificationManager)c.getSystemService(Context.NOTIFICATION_SERVICE);
  if(Build.VERSION.SDK_INT>=26){NotificationChannel ch=nm.getNotificationChannel(CHANNEL);if(ch!=null&&ch.getImportance()==NotificationManager.IMPORTANCE_NONE)return false;}
  return true;
 }
 static void cancelAlarm(Context c){AlarmManager am=(AlarmManager)c.getSystemService(Context.ALARM_SERVICE);am.cancel(pending(c));am.cancel(PendingIntent.getBroadcast(c,701,new Intent(c,ReminderReceiver.class),PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE));}
 public static synchronized void cancel(Context c){cancelAlarm(c);try{JSONArray a=rows(c);for(int i=0;i<a.length();i++)cancelNotice(c,a.getJSONObject(i).getInt("id"));}catch(Exception ignored){}((NotificationManager)c.getSystemService(Context.NOTIFICATION_SERVICE)).cancel(701);}
 static void cancelNotice(Context c,int id){((NotificationManager)c.getSystemService(Context.NOTIFICATION_SERVICE)).cancel(TAG,id);}
 static long next(JSONObject r,long now)throws JSONException{return RepairReminderPolicy.nextAt(r.getLong("receivedAt"),true,r.optBoolean("muted",false),r.optLong("snoozeUntil",0),r.optLong("lastSentAt",0),now);}
 public static synchronized void schedule(Context c){
  cancelAlarm(c);if(!allowed(c))return;long now=System.currentTimeMillis(),at=Long.MAX_VALUE;
  try{JSONArray a=rows(c);for(int i=0;i<a.length();i++){long n=next(a.getJSONObject(i),now);if(n>0)at=Math.min(at,n);}}catch(Exception e){invalidate(c);return;}
  if(at!=Long.MAX_VALUE)((AlarmManager)c.getSystemService(Context.ALARM_SERVICE)).setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP,Math.max(now+1000,at),pending(c));
 }
 public static synchronized void invalidate(Context c){prefs(c).edit().putBoolean("reminder_snapshot_valid",false).apply();cancel(c);}
 public static synchronized void sync(Context c,JSONArray input)throws Exception{
  JSONArray old=rows(c),fresh=new JSONArray();java.util.HashMap<Integer,JSONObject> previous=new java.util.HashMap<>();
  for(int i=0;i<old.length();i++)previous.put(old.getJSONObject(i).getInt("id"),old.getJSONObject(i));
  java.util.HashSet<Integer> seen=new java.util.HashSet<>();
  for(int i=0;i<input.length();i++){
   JSONObject in=input.getJSONObject(i);int id=in.getInt("id");long received=in.getLong("receivedAt");String rev=in.getString("revision");
   if(id<=0||received<=0||rev.length()>80||!seen.add(id))throw new Exception("invalid snapshot");
   JSONObject r=new JSONObject();r.put("id",id);r.put("receivedAt",received);r.put("revision",rev);r.put("title",reminderTitle(in.optString("title","")));
   JSONObject p=previous.remove(id);if(p!=null&&rev.equals(p.optString("revision"))){r.put("muted",p.optBoolean("muted",false));r.put("snoozeUntil",p.optLong("snoozeUntil",0));r.put("lastSentAt",p.optLong("lastSentAt",0));}else cancelNotice(c,id);
   fresh.put(r);
  }
  for(int id:previous.keySet())cancelNotice(c,id);
  prefs(c).edit().putString("repair_rows",fresh.toString()).putBoolean("reminder_snapshot_valid",true).putLong("reminder_synced_at",System.currentTimeMillis()).remove("pending").apply();schedule(c);
 }
 /** What the shade shows: the device the shop named, never the ticket number. One short line, capped; an older
  * snapshot without a title still reads as a repair reminder. */
 static String reminderTitle(String raw){String s=raw==null?"":raw.replaceAll("\\s+"," ").trim();if(s.length()>48)s=s.substring(0,48).trim();return s.isEmpty()?"متابعة صيانة":s;}
 static PendingIntent action(Context c,String action,int id,String revision){return PendingIntent.getBroadcast(c,id,new Intent(c,ReminderReceiver.class).setAction(action).setData(android.net.Uri.parse("fixmanager-reminder://"+action+"/"+id)).putExtra("id",id).putExtra("revision",revision),PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);}
 static NotificationCompat.Builder builder(Context c,String title,String body){return builder(c,title,body,0);}
 static NotificationCompat.Builder builder(Context c,String title,String body,long openRepairId){
  NotificationManager nm=(NotificationManager)c.getSystemService(Context.NOTIFICATION_SERVICE);
  if(Build.VERSION.SDK_INT>=26){NotificationChannel ch=new NotificationChannel(CHANNEL,"تذكيرات الصيانة الخاصة",NotificationManager.IMPORTANCE_DEFAULT);ch.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);nm.createNotificationChannel(ch);}
  Intent open=c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());open.putExtra("openRepairs",true);if(openRepairId>0)open.putExtra("openRepairId",openRepairId);
  // One pending intent per repair: they all share one intent shape, so a shared request code would let the newest tap
  // target overwrite the others and open the wrong device.
  PendingIntent pi=PendingIntent.getActivity(c,openRepairId>0?(int)(7100L+openRepairId):701,open,PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
  Notification publicNotice=new NotificationCompat.Builder(c,CHANNEL).setSmallIcon(R.drawable.ic_notification).setContentTitle("FixManager").setContentText("تذكير صيانة خاص. افتح التطبيق.").build();
  return new NotificationCompat.Builder(c,CHANNEL).setSmallIcon(R.drawable.ic_notification).setContentTitle(title).setContentText(body).setStyle(new NotificationCompat.BigTextStyle().bigText(body)).setVisibility(NotificationCompat.VISIBILITY_PRIVATE).setPublicVersion(publicNotice).setContentIntent(pi).setAutoCancel(true);
 }
 public static void show(Context c,String title,String body){try{if(NotificationManagerCompat.from(c).areNotificationsEnabled())((NotificationManager)c.getSystemService(Context.NOTIFICATION_SERVICE)).notify(701,builder(c,title,body).build());}catch(SecurityException ignored){}}
 static boolean showRepair(Context c,JSONObject r)throws JSONException{
  int id=r.getInt("id");String revision=r.getString("revision");
  Notification n=builder(c,reminderTitle(r.optString("title","")),"مرّت ٣ ساعات أو أكثر على الاستلام، وما زال الجهاز تحت الصيانة. افتح التطبيق للمراجعة.",id)
   .addAction(0,"تأجيل ٣ ساعات",action(c,"snooze",id,revision)).addAction(0,"كتم حتى تغيير الحالة",action(c,"mute",id,revision)).build();
  try{((NotificationManager)c.getSystemService(Context.NOTIFICATION_SERVICE)).notify(TAG,id,n);return true;}catch(SecurityException e){return false;}
 }
 @Override public void onReceive(Context c,Intent intent){synchronized(ReminderReceiver.class){
  String action=intent.getAction();
  if("snooze".equals(action)||"mute".equals(action)){
   try{JSONArray a=rows(c);int id=intent.getIntExtra("id",-1);String revision=intent.getStringExtra("revision");for(int i=0;i<a.length();i++){JSONObject r=a.getJSONObject(i);if(r.getInt("id")==id&&r.getString("revision").equals(revision)){if("snooze".equals(action))r.put("snoozeUntil",System.currentTimeMillis()+RepairReminderPolicy.THREE_HOURS_MS);else r.put("muted",true);cancelNotice(c,id);break;}}prefs(c).edit().putString("repair_rows",a.toString()).apply();}catch(Exception e){invalidate(c);}schedule(c);return;
  }
  if(Intent.ACTION_BOOT_COMPLETED.equals(action)||Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)){schedule(c);return;}
  if(!allowed(c)){cancel(c);return;}
  try{long now=System.currentTimeMillis();JSONArray a=rows(c);for(int i=0;i<a.length();i++){JSONObject r=a.getJSONObject(i);long at=next(r,now);if(at>0&&at<=now){if(showRepair(c,r)){r.put("lastSentAt",now);}}}prefs(c).edit().putString("repair_rows",a.toString()).apply();}catch(Exception e){invalidate(c);return;}schedule(c);
 }}
}
