package com.shop.maintenance;
import com.sun.net.httpserver.*;
import java.io.*;
import java.net.*;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.atomic.*;

public class UpdateDownloaderTest {
 static int fails = 0;
 static void ck(String n, boolean ok) { System.out.println((ok ? "PASS " : "FAIL ") + n); if (!ok) fails++; }
 static byte[] data = new byte[3_000_000];
 static AtomicInteger reqs = new AtomicInteger(), drops = new AtomicInteger(), ranges = new AtomicInteger();
 static volatile int dropTimes = 0; static volatile boolean ignoreRange = false; static volatile boolean down = false;

 public static void main(String[] a) throws Exception {
  new Random(7).nextBytes(data);
  String sha = UpdateDownloader.sha256Hex(write(data));
  // numbers
  ck("asLong Integer", UpdateDownloader.asLong(Integer.valueOf(53), 0) == 53);
  ck("asLong Long", UpdateDownloader.asLong(Long.valueOf(13368986L), 0) == 13368986L);
  ck("asLong Double", UpdateDownloader.asLong(Double.valueOf(53.0), 0) == 53);
  ck("asLong String", UpdateDownloader.asLong("53", 0) == 53);
  ck("asLong null->default", UpdateDownloader.asLong(null, 7) == 7);
  ck("asLong garbage->default", UpdateDownloader.asLong("x", 7) == 7);
  try { Class<?> j = Class.forName("org.json.JSONObject"); Object o = j.getConstructor(String.class).newInstance("{\"versionCode\":53,\"sizeBytes\":13368986}"); Object v = j.getMethod("opt", String.class).invoke(o, "versionCode");
   System.out.println("org.json parses 53 as " + v.getClass().getSimpleName()); ck("org.json value read", UpdateDownloader.asLong(v, 0) == 53); } catch (ClassNotFoundException e) { System.out.println("(org.json not on classpath)"); }

  HttpServer s = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
  s.createContext("/f.apk", ex -> {
   reqs.incrementAndGet();
   if (down) { ex.sendResponseHeaders(503, -1); ex.close(); return; }
   String r = ex.getRequestHeaders().getFirst("Range");
   int start = 0; boolean partial = false;
   if (r != null && !ignoreRange) { ranges.incrementAndGet(); start = Integer.parseInt(r.replace("bytes=", "").replace("-", "")); partial = true; }
   int len = data.length - start;
   if (partial) { ex.getResponseHeaders().add("Content-Range", "bytes " + start + "-" + (data.length - 1) + "/" + data.length); ex.sendResponseHeaders(206, len); }
   else { start = 0; len = data.length; ex.sendResponseHeaders(200, len); }
   OutputStream os = ex.getResponseBody();
   if (dropTimes > 0) { dropTimes--; drops.incrementAndGet(); os.write(data, start, Math.min(len, 1_000_000)); os.flush(); ex.getHttpContext(); ((java.io.Closeable) ex.getRequestBody()).close(); try { ex.close(); } catch (Exception e) {} return; }
   os.write(data, start, len); os.close();
  });
  s.start();
  String url = "http://127.0.0.1:" + s.getAddress().getPort() + "/f.apk";
  File d = Files.createTempDirectory("upd").toFile();
  UpdateDownloader.Progress p = (pc, se, to) -> {}; UpdateDownloader.Cancel nc = () -> false;

  // 1 plain
  File part = new File(d, "u.part"), out = new File(d, "u.apk");
  UpdateDownloader.run(url, part, out, sha, data.length, 6, 50, 3000, 3000, p, nc);
  ck("plain download ok", out.length() == data.length && !part.exists());

  // 2 drop twice, resume by Range
  out.delete(); reqs.set(0); ranges.set(0); dropTimes = 2;
  try { UpdateDownloader.run(url, part, out, sha, data.length, 6, 50, 3000, 3000, p, nc); } catch (Exception e) { System.out.println("ERR " + e); }
  ck("resume after 2 drops: file complete + sha", out.exists() && UpdateDownloader.sha256Hex(out).equals(sha));
  System.out.println("  requests=" + reqs + " range-requests=" + ranges);
  ck("resume used Range", ranges.get() >= 1);

  // 3 server ignores Range (200 full)
  out.delete(); part.delete(); ignoreRange = true; dropTimes = 1;
  UpdateDownloader.run(url, part, out, sha, data.length, 6, 50, 3000, 3000, p, nc);
  ck("range ignored: restarts and completes", out.exists() && UpdateDownloader.sha256Hex(out).equals(sha));
  ignoreRange = false;

  // 4 bad hash
  out.delete(); part.delete();
  try { UpdateDownloader.run(url, part, out, "0".repeat(64), data.length, 6, 50, 3000, 3000, p, nc); ck("bad hash rejected", false); }
  catch (UpdateDownloader.Fail f) { ck("bad hash rejected (HASH), part and out removed", f.code.equals("HASH") && !part.exists() && !out.exists()); }

  // 5 server down: NETWORK after attempts, part kept; then resume
  out.delete(); part.delete(); dropTimes = 1; down = false;
  // first get partial data
  try { UpdateDownloader.run(url, part, out, sha, data.length, 1, 10, 3000, 3000, p, nc); } catch (UpdateDownloader.Fail f) { }
  long kept = part.length(); down = true;
  try { UpdateDownloader.run(url, part, out, sha, data.length, 3, 10, 3000, 3000, p, nc); ck("down: fails", false); }
  catch (UpdateDownloader.Fail f) { ck("down: NETWORK after attempts, partial kept (" + kept + " bytes)", f.code.equals("NETWORK") && part.length() == kept && kept > 0); }
  down = false; ranges.set(0);
  UpdateDownloader.run(url, part, out, sha, data.length, 3, 10, 3000, 3000, p, nc);
  ck("after network back: resumes from partial and verifies", out.exists() && UpdateDownloader.sha256Hex(out).equals(sha) && ranges.get() >= 1);

  // 6 cancel
  out.delete(); part.delete(); AtomicBoolean c = new AtomicBoolean(true);
  try { UpdateDownloader.run(url, part, out, sha, data.length, 3, 10, 3000, 3000, p, c::get); ck("cancel", false); } catch (UpdateDownloader.Fail f) { ck("cancel -> CANCELLED", f.code.equals("CANCELLED")); }

  // 7 wrong size manifest
  out.delete(); part.delete();
  try { UpdateDownloader.run(url, part, out, sha, data.length + 5, 2, 10, 3000, 3000, p, nc); ck("size mismatch rejected", false); } catch (UpdateDownloader.Fail f) { ck("size mismatch rejected (" + f.code + ")", !out.exists()); }
  // 8 tampered update: same size, one byte flipped in the served file -> HASH rejection, nothing kept
  out.delete(); part.delete(); data[12345] ^= 0xFF;
  try { UpdateDownloader.run(url, part, out, sha, data.length, 6, 50, 3000, 3000, p, nc); ck("tampered update rejected", false); }
  catch (UpdateDownloader.Fail f) { ck("tampered update rejected (HASH), part and out removed", f.code.equals("HASH") && !part.exists() && !out.exists()); }
  data[12345] ^= 0xFF;
  s.stop(0);
  System.out.println(fails == 0 ? "ALL PASS" : fails + " FAILED"); System.exit(fails);
 }
 static File write(byte[] b) throws IOException { File f = File.createTempFile("xxx", ".bin"); Files.write(f.toPath(), b); return f; }
}
