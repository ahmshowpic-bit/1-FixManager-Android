package com.shop.maintenance;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import org.json.JSONObject;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Arrays;

/**
 * In-app update from the owner's own site. HTTPS and the fixed site folder only; the file must match the manifest's sha256 and size,
 * must be this app (same package), a higher versionCode, and signed with the same certificate, before Android's own installer is opened.
 * Android always shows its own confirm screen: the install is never silent.
 */
@CapacitorPlugin(name = "AppUpdate")
public class AppUpdatePlugin extends Plugin {
 static final String BASE = "https://ahmshowpic-bit.github.io/store/";
 static final String RELEASES = "https://github.com/ahmshowpic-bit/store/releases/download/";   // fallback for a file too big for the web upload
 static final String APK_NAME = "update.apk";
 private volatile boolean cancelled = false;
 private volatile boolean busy = false;
 private volatile boolean foreground = true;
 private volatile int lastPct = -1;

 static class UpdateError extends Exception { final String code; UpdateError(String code, String msg) { super(msg); this.code = code; } }

 private File dir() { File d = new File(getContext().getCacheDir(), "updates"); d.mkdirs(); return d; }
 private static long codeOf(PackageInfo p) { return Build.VERSION.SDK_INT >= 28 ? p.getLongVersionCode() : p.versionCode; }

 @Override public void load() {
  try { File[] fs = dir().listFiles(); long cutoff = System.currentTimeMillis() - 24L * 3600L * 1000L; if (fs != null) for (File f : fs) if (f.lastModified() < cutoff && !f.getName().endsWith(".part")) f.delete(); } catch (Exception ignored) {}
  resumePending();
 }
 @Override protected void handleOnResume() { foreground = true; stopKeepAlive(); }
 @Override protected void handleOnPause() { foreground = false; if (busy) startKeepAlive(lastPct); }
 private File pendingFile() { return new File(getContext().getFilesDir(), "pending-update.json"); }
 private void savePending(String url, String sha, long size, long code) {
  try { JSONObject o = new JSONObject(); o.put("url", url); o.put("sha256", sha); o.put("sizeBytes", size); o.put("versionCode", code);
   try (FileOutputStream os = new FileOutputStream(pendingFile())) { os.write(o.toString().getBytes("UTF-8")); } } catch (Exception ignored) {}
 }
 private void clearPending() { try { pendingFile().delete(); } catch (Exception ignored) {} }
 private void startKeepAlive(int pct) {
  try { Intent i = new Intent(getContext(), UpdateKeepAliveService.class); i.putExtra("progress", pct); ContextCompat.startForegroundService(getContext(), i); } catch (Exception ignored) {}
 }
 private void stopKeepAlive() { try { getContext().stopService(new Intent(getContext(), UpdateKeepAliveService.class)); } catch (Exception ignored) {} }
 private void resumePending() {
  try {
   File f = pendingFile(); if (!f.isFile() || busy) return;
   String text = new String(java.nio.file.Files.readAllBytes(f.toPath()), "UTF-8");
   JSONObject o = new JSONObject(text);
   String url = o.optString("url"), sha = o.optString("sha256").toLowerCase();
   long size = o.optLong("sizeBytes"), code = o.optLong("versionCode");
   if (!(url.startsWith(BASE) || url.startsWith(RELEASES)) || !sha.matches("[0-9a-f]{64}") || code <= 0) { clearPending(); return; }
   busy = true; cancelled = false; lastPct = -1;
   new Thread(() -> runDownload(url, sha, size, code, null)).start();
  } catch (Exception ignored) {}
 }
 private void runDownload(String url, String sha, long size, long code, PluginCall call) {
  File part = new File(dir(), APK_NAME + "." + sha.substring(0, 12) + ".part"), out = new File(dir(), APK_NAME);
  try {
   if (size > 0 && dir().getUsableSpace() < size + size / 5) throw new UpdateError("SPACE", "المساحة على الهاتف لا تكفي للتحديث. احذف بعض الملفات وحاول مرة أخرى.");
   savePending(url, sha, size, code);
   UpdateDownloader.run(url, part, out, sha, size, 12, 5000L, 15000, 30000,
    (pct, sent, total) -> { lastPct = pct; JSObject pr = new JSObject(); pr.put("percent", pct); pr.put("sent", sent); pr.put("total", total); notifyListeners("progress", pr); if (!foreground) startKeepAlive(pct); },
    () -> cancelled);
   verifyApk(out, code);
   clearPending();
   if (call != null) call.resolve(new JSObject().put("ok", true));
  } catch (UpdateDownloader.Fail e) { if (!"NETWORK".equals(e.code) && !"CANCELLED".equals(e.code)) { part.delete(); clearPending(); } out.delete(); if (call != null) call.reject(e.getMessage(), e.code);
  } catch (UpdateError e) { out.delete(); if (!"SPACE".equals(e.code)) clearPending(); if (call != null) call.reject(e.getMessage(), e.code);
  } catch (Exception e) { out.delete(); if (call != null) call.reject("تعذّر تجهيز التحديث. حاول مرة أخرى.", "FAILED");
  } finally { busy = false; stopKeepAlive(); }
 }

 @PluginMethod public void current(PluginCall call) {
  try {
   PackageInfo p = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
   JSObject r = new JSObject(); r.put("versionCode", codeOf(p)); r.put("versionName", p.versionName == null ? "" : p.versionName);
   call.resolve(r);
  } catch (Exception e) { call.reject("تعذّر قراءة إصدار التطبيق.", "FAILED"); }
 }

 /** Reads version.json (HTTPS, fixed folder, small, never cached). */
 @PluginMethod public void manifest(PluginCall call) {
  new Thread(() -> {
   try {
    HttpURLConnection c = (HttpURLConnection) new URL(BASE + "version.json?t=" + System.currentTimeMillis()).openConnection();
    c.setConnectTimeout(8000); c.setReadTimeout(10000); c.setUseCaches(false); c.setRequestProperty("Cache-Control", "no-cache");
    if (c.getResponseCode() != 200) throw new IOException("http " + c.getResponseCode());
    java.io.ByteArrayOutputStream o = new java.io.ByteArrayOutputStream();
    try (InputStream in = c.getInputStream()) { byte[] b = new byte[4096]; int n; while ((n = in.read(b)) > 0) { o.write(b, 0, n); if (o.size() > 65536) throw new IOException("too large"); } }
    JSObject r = new JSObject(); r.put("text", new String(o.toByteArray(), "UTF-8")); call.resolve(r);
   } catch (Exception e) { call.reject("تعذّر قراءة معلومات التحديث.", "NETWORK"); }
  }).start();
 }

 @PluginMethod public void cancel(PluginCall call) { cancelled = true; clearPending(); stopKeepAlive(); call.resolve(); }

 @PluginMethod public void download(PluginCall call) {
  final String url = call.getString("url", "");
  final String sha = call.getString("sha256", "").toLowerCase();
  final long size = UpdateDownloader.asLong(call.getData().opt("sizeBytes"), 0L);
  final long code = UpdateDownloader.asLong(call.getData().opt("versionCode"), 0L);
  if (busy) { call.reject("التنزيل جارٍ بالفعل.", "BUSY"); return; }
  if (!(url.startsWith(BASE) || url.startsWith(RELEASES)) || !url.endsWith(".apk") || url.contains("..") || url.indexOf('?') >= 0 || !sha.matches("[0-9a-f]{64}") || code <= 0) { call.reject("بيانات التحديث غير صالحة.", "INVALID"); return; }
  busy = true; cancelled = false; lastPct = -1;
  new Thread(() -> runDownload(url, sha, size, code, call)).start();
 }

 /** Same package, the announced (and higher) versionCode, and the same signing certificate as the installed app. */
 private void verifyApk(File f, long expectCode) throws Exception {
  PackageManager pm = getContext().getPackageManager();
  int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : 0;
  PackageInfo a = pm.getPackageArchiveInfo(f.getAbsolutePath(), flags);
  PackageInfo mine = pm.getPackageInfo(getContext().getPackageName(), flags);
  if (a == null) throw new UpdateError("PACKAGE", "ملف التحديث غير صالح.");
  if (!getContext().getPackageName().equals(a.packageName)) throw new UpdateError("PACKAGE", "ملف التحديث ليس لهذا التطبيق. لم يتم تثبيت شيء.");
  if (codeOf(a) != expectCode || codeOf(a) <= codeOf(mine)) throw new UpdateError("VERSION", "رقم إصدار ملف التحديث غير صحيح. لم يتم تثبيت شيء. (المثبّت " + codeOf(mine) + "، الملف " + codeOf(a) + "، المتوقع " + expectCode + ")");
  if (Build.VERSION.SDK_INT >= 28 && a.signingInfo != null && mine.signingInfo != null) {
   Signature[] x = a.signingInfo.getApkContentsSigners(), y = mine.signingInfo.getApkContentsSigners();
   boolean same = x != null && y != null && x.length == y.length && x.length > 0;
   if (same) for (int i = 0; i < x.length; i++) if (!Arrays.equals(x[i].toByteArray(), y[i].toByteArray())) same = false;
   if (!same) throw new UpdateError("SIGNATURE", "ملف التحديث موقّع بمفتاح مختلف. لم يتم تثبيت شيء.");
  }
 }

 @PluginMethod public void canInstall(PluginCall call) {
  boolean ok = Build.VERSION.SDK_INT < 26 || getContext().getPackageManager().canRequestPackageInstalls();
  call.resolve(new JSObject().put("allowed", ok));
 }

 @PluginMethod public void openInstallSettings(PluginCall call) {
  try {
   Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName())).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
   getContext().startActivity(i); call.resolve();
  } catch (Exception e) { call.reject("تعذّر فتح إعدادات التثبيت. افتح إعدادات الهاتف > التطبيقات > Fix Manager > تثبيت تطبيقات غير معروفة.", "FAILED"); }
 }

 /** Opens Android's own installer for the verified file. */
 @PluginMethod public void install(PluginCall call) {
  try {
   Context c = getContext();
   if (Build.VERSION.SDK_INT >= 26 && !c.getPackageManager().canRequestPackageInstalls()) { call.resolve(new JSObject().put("needsPermission", true)); return; }
   File f = new File(dir(), APK_NAME);
   if (!f.isFile() || f.length() <= 0) { call.reject("ملف التحديث غير موجود. نزّله من جديد.", "MISSING"); return; }
   Uri uri = FileProvider.getUriForFile(c, c.getPackageName() + ".fileprovider", f);
   Intent i = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
   c.startActivity(i);
   call.resolve(new JSObject().put("started", true));
  } catch (Exception e) { call.reject("تعذّر فتح شاشة التثبيت. حاول مرة أخرى.", "FAILED"); }
 }
}
