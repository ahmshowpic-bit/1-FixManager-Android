package com.shop.maintenance;

import android.webkit.WebView;
import com.getcapacitor.Bridge;

/**
 * Wakes the page's own sync tick from native code.
 *
 * Android suspends a background WebView's timers once the screen is off, so the phone's exchange and its reconcile pass
 * simply stop — the process stays alive under the foreground service's notification and does nothing. A call that comes
 * from the app itself is not a timer: it runs when it is made. This is that call: one window event, answered by the same
 * tick the in-page timer would have run, gate and all.
 */
public final class SyncNudge {
  private static volatile Bridge bridge;

  private SyncNudge() {}

  /** Held by the activity, released with it: the service never outlives the page it wakes. */
  static void attach(Bridge b) { bridge = b; }

  static void nudge() {
    final Bridge b = bridge;
    if (b == null) return;
    final WebView view = b.getWebView();
    if (view == null) return;
    view.post(new Runnable() { @Override public void run() {
      try { view.evaluateJavascript("window.dispatchEvent(new Event('syncNudge'))", null); } catch (Throwable ignored) { }
    }});
  }
}
