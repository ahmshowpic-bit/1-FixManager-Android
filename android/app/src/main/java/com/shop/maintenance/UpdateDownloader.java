package com.shop.maintenance;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

/**
 * Plain Java (no Android classes) so it can be tested on a normal JVM.
 * Downloads to a .part file, resumes from it with an HTTP Range request after a dropped connection,
 * retries a few times by itself, and only then checks size and sha256 of the whole file.
 */
final class UpdateDownloader {
 interface Progress { void on(int percent, long sent, long total); }
 interface Cancel { boolean requested(); }
 static final class Fail extends Exception { final String code; Fail(String code, String msg) { super(msg); this.code = code; } }

 /** Reads a JSON number that may arrive as Integer, Long, Double or numeric String. Capacitor's getLong only accepts Long. */
 static long asLong(Object v, long def) {
  if (v instanceof Number) return ((Number) v).longValue();
  if (v instanceof String) { try { return Long.parseLong(((String) v).trim()); } catch (NumberFormatException e) { return def; } }
  return def;
 }

 static String sha256Hex(File f) throws Exception {
  MessageDigest md = MessageDigest.getInstance("SHA-256");
  try (InputStream in = new FileInputStream(f)) { byte[] b = new byte[65536]; int n; while ((n = in.read(b)) > 0) md.update(b, 0, n); }
  StringBuilder hex = new StringBuilder(); for (byte x : md.digest()) hex.append(String.format("%02x", x));
  return hex.toString();
 }

 static void run(String url, File part, File out, String sha, long size, int maxAttempts, long waitMs, int connectMs, int readMs, Progress prog, Cancel cancel) throws Exception {
  out.delete();
  if (size > 0 && part.length() > size) part.delete();
  int attempt = 0; int last = -1;
  while (true) {
   if (cancel.requested()) throw new Fail("CANCELLED", "تم إلغاء التنزيل.");
   long have = part.length();
   if (size > 0 && have == size) break;
   try {
    HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
    c.setConnectTimeout(connectMs); c.setReadTimeout(readMs); c.setUseCaches(false);
    if (have > 0) c.setRequestProperty("Range", "bytes=" + have + "-");
    int code = c.getResponseCode();
    boolean append;
    if (code == 206 && have > 0) append = true;
    else if (code == 200) { append = false; have = 0; }
    else if (code == 416) { part.delete(); throw new IOException("range " + code); }
    else throw new IOException("http " + code);
    long cl = c.getContentLengthLong();
    long total = size > 0 ? size : (cl > 0 ? have + cl : 0);
    long sent = have;
    try (InputStream in = c.getInputStream(); FileOutputStream os = new FileOutputStream(part, append)) {
     byte[] b = new byte[65536]; int n;
     while ((n = in.read(b)) > 0) {
      if (cancel.requested()) throw new Fail("CANCELLED", "تم إلغاء التنزيل.");
      os.write(b, 0, n); sent += n;
      int pct = total > 0 ? (int) Math.min(100, sent * 100 / total) : 0;
      if (pct != last) { last = pct; prog.on(pct, sent, total); }
     }
    }
    if (size > 0 && part.length() < size) throw new IOException("short read " + part.length() + "/" + size);
    break;
   } catch (Fail f) { throw f;
   } catch (IOException e) {
    attempt++;
    if (attempt >= maxAttempts) throw new Fail("NETWORK", "تعذّر تنزيل التحديث. تأكد من الإنترنت وأعد المحاولة، وهيكمّل من حيث وقف. [" + e.getClass().getSimpleName() + "]");
    try { Thread.sleep(waitMs); } catch (InterruptedException ie) { throw new Fail("CANCELLED", "تم إلغاء التنزيل."); }
   }
  }
  if (size > 0 && part.length() != size) { part.delete(); throw new Fail("SIZE", "حجم الملف المنزَّل لا يطابق المتوقع (" + part.length() + " من " + size + "). أعد المحاولة."); }
  String got = sha256Hex(part);
  if (!got.equals(sha)) { part.delete(); throw new Fail("HASH", "تعذّر التحقق من سلامة ملف التحديث. لم يتم تثبيت شيء."); }
  if (!part.renameTo(out)) throw new Fail("FAILED", "تعذّر حفظ ملف التحديث.");
 }
}
