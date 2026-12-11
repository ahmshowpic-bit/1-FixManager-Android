package com.shop.maintenance;
/** Pure per-repair clock policy. No Android APIs, shop content, or notification side effects.
 * Snooze/mute parameters are inputs, not an established user policy until confirmed.
 */
public final class RepairReminderPolicy {
 public static final long THREE_HOURS_MS=3L*60*60*1000;
 public static long nextAt(long receivedAt,boolean inRepair,boolean muted,long snoozeUntil,long lastSentAt,long now){
  if(!inRepair||muted||receivedAt<=0||now<=0)return -1;
  long due;
  try{due=Math.addExact(receivedAt,THREE_HOURS_MS);}catch(ArithmeticException ex){return -1;}
  long throttle=lastSentAt>0?Math.min(lastSentAt,now)+THREE_HOURS_MS:now;
  return Math.max(Math.max(due,throttle),snoozeUntil);
 }
 public static boolean eligible(long receivedAt,boolean inRepair,boolean muted,long snoozeUntil,long lastSentAt,long now){
  long next=nextAt(receivedAt,inRepair,muted,snoozeUntil,lastSentAt,now);return next>0&&next<=now;
 }
 private RepairReminderPolicy(){}
}
