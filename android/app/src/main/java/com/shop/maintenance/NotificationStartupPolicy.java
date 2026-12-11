package com.shop.maintenance;
/** Pure one-shot gate. OS grants and channel settings remain authoritative. */
public final class NotificationStartupPolicy {
 public static boolean shouldRequest(int sdk,boolean attempted,boolean granted,boolean neverAnswered){return sdk>=33&&!attempted&&!granted&&neverAnswered;}
}
