import com.shop.maintenance.RepairReminderPolicy;
class RepairReminderPolicyProof{
 static void check(boolean ok,String name){if(!ok)throw new AssertionError(name);System.out.println("PASS "+name);}
 public static void main(String[]args){long h=60L*60*1000,now=100*h;
 check(RepairReminderPolicy.nextAt(now-4*h,false,false,0,0,now)<0,"completed repair cancelled");
 check(RepairReminderPolicy.nextAt(now-4*h,true,true,0,0,now)<0,"muted repair suppressed");
 check(!RepairReminderPolicy.eligible(now-2*h,true,false,0,0,now),"first reminder not before3h");
 check(RepairReminderPolicy.eligible(now-3*h,true,false,0,0,now),"ages into eligible state without WebView");
 check(!RepairReminderPolicy.eligible(now-8*h,true,false,now+3*h,0,now),"perrepair3h snooze");
 check(RepairReminderPolicy.eligible(now-8*h,true,false,now,now-3*h,now),"snooze expiry and repeat eligible");
 check(!RepairReminderPolicy.eligible(now-8*h,true,false,0,now-h,now),"repeat throttled3h");
 check(RepairReminderPolicy.nextAt(Long.MAX_VALUE,true,false,0,0,now)<0,"overflow rejected");
 check(RepairReminderPolicy.nextAt(-1,true,false,0,0,now)<0,"invalid timestamp rejected");
 }
}
