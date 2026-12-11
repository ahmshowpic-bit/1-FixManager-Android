import com.shop.maintenance.NotificationStartupPolicy;
public class NotificationStartupPolicyTest {
 public static void main(String[] args){int count=0;
 for(int sdk:new int[]{24,32,33,35})for(boolean attempted:new boolean[]{false,true})for(boolean granted:new boolean[]{false,true})for(boolean unanswered:new boolean[]{false,true}){
 boolean expected=sdk>=33&&!attempted&&!granted&&unanswered;
 if(NotificationStartupPolicy.shouldRequest(sdk,attempted,granted,unanswered)!=expected)throw new AssertionError("startup gate");count++;
 }
 if(NotificationStartupPolicy.shouldRequest(35,true,false,true))throw new AssertionError("dismissed restart");
 System.out.println("PASS "+count+" startup policy combinations and dismissed restart; pure Java, not OS dialog test");
 }
}
