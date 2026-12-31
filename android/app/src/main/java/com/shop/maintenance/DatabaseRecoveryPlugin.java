package com.shop.maintenance;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.*;

/**
 * Puts a pre-migration safety copy back as the live database. The WebView cannot write into the app's databases
 * directory, so this one native step does the swap after the database connection has been closed. The copy was
 * written by VACUUM INTO on the same connection, so it carries the same key: nothing has to be re-keyed, and the
 * app reopens the restored data exactly as it opened the original file.
 *
 * The current file is kept as <db>.before-restore, so a failed swap can be undone and a wrong copy is never final.
 */
@CapacitorPlugin(name = "DatabaseRecovery")
public class DatabaseRecoveryPlugin extends Plugin {

  private static boolean inside(File f, File dir) throws IOException {
    String p = f.getCanonicalPath();
    String d = dir.getCanonicalPath();
    return p.equals(d) || p.startsWith(d + File.separator);
  }

  private static void copy(File from, File to) throws IOException {
    try (InputStream in = new FileInputStream(from); OutputStream out = new FileOutputStream(to)) {
      byte[] buf = new byte[65536];
      int n;
      while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
      out.flush();
      if (out instanceof FileOutputStream) ((FileOutputStream) out).getFD().sync();
    }
  }

  @PluginMethod public void replace(PluginCall call) {
    final String dbPath = call.getString("dbPath", "");
    final String copyPath = call.getString("copyPath", "");
    if (dbPath.isEmpty() || copyPath.isEmpty() || !dbPath.startsWith("/") || !copyPath.startsWith("/")) {
      call.reject("مسار غير صالح.", "BAD_PATH");
      return;
    }
    try {
      File db = new File(dbPath);
      File copy = new File(copyPath);
      File dbDir = db.getParentFile();
      File appDatabases = getContext().getDatabasePath("x").getParentFile();
      if (dbDir == null || appDatabases == null || !inside(db, appDatabases)) { call.reject("ملف قاعدة البيانات غير متوقع.", "BAD_PATH"); return; }
      if (!inside(copy, getContext().getFilesDir())) { call.reject("النسخة الاحتياطية خارج مجلد التطبيق.", "BAD_PATH"); return; }
      if (!copy.isFile() || copy.length() <= 0) { call.reject("النسخة الاحتياطية غير موجودة.", "NOT_FOUND"); return; }
      if (db.exists() && db.length() <= 0) { call.reject("ملف قاعدة البيانات غير صالح.", "BAD_DB"); return; }

      File keep = new File(dbPath + ".before-restore");
      File tmp = new File(dbPath + ".restoring");
      // 1) write the copy beside the live file first, so a half-written file is never the live one
      if (tmp.exists() && !tmp.delete()) { call.reject("تعذّر تجهيز النسخة.", "FAILED"); return; }
      copy(copy, tmp);
      if (tmp.length() != copy.length()) { tmp.delete(); call.reject("النسخة الاحتياطية ناقصة.", "FAILED"); return; }
      // 2) move the live file aside (kept, not deleted)
      if (keep.exists() && !keep.delete()) { tmp.delete(); call.reject("تعذّر حفظ الملف الحالي.", "FAILED"); return; }
      boolean kept = !db.exists() || db.renameTo(keep);
      if (!kept) { tmp.delete(); call.reject("تعذّر إيقاف الملف الحالي. أغلق التطبيق وأعد المحاولة.", "FAILED"); return; }
      // 3) put the copy in place
      if (!tmp.renameTo(db)) {
        if (keep.exists()) keep.renameTo(db);          // undo: the live file goes back exactly as it was
        tmp.delete();
        call.reject("تعذّر استبدال الملف. لم تتغير بياناتك.", "FAILED");
        return;
      }
      // 4) the old journal files belong to the replaced database
      new File(dbPath + "-wal").delete();
      new File(dbPath + "-shm").delete();

      JSObject r = new JSObject();
      r.put("restored", true);
      r.put("bytes", db.length());
      r.put("keptAt", keep.getAbsolutePath());
      call.resolve(r);
    } catch (Exception e) {
      call.reject("تعذّر استرجاع النسخة الاحتياطية. لم تتغير بياناتك.", "FAILED");
    }
  }

  /**
   * Undo a swap that came back damaged: the file the restore put in place is moved aside (kept as
   * <db>.restore-failed, never deleted) and <db>.before-restore becomes the live database again.
   * Used only after the JavaScript side opened the restored file and quick_check refused it.
   */
  @PluginMethod public void rollback(PluginCall call) {
    final String dbPath = call.getString("dbPath", "");
    if (dbPath.isEmpty() || !dbPath.startsWith("/")) { call.reject("مسار غير صالح.", "BAD_PATH"); return; }
    try {
      File db = new File(dbPath);
      File appDatabases = getContext().getDatabasePath("x").getParentFile();
      if (db.getParentFile() == null || appDatabases == null || !inside(db, appDatabases)) { call.reject("ملف قاعدة البيانات غير متوقع.", "BAD_PATH"); return; }
      File keep = new File(dbPath + ".before-restore");
      if (!keep.isFile() || keep.length() <= 0) { call.reject("النسخة اللي كانت قبل الاسترجاع مش موجودة.", "NOT_FOUND"); return; }
      File failed = new File(dbPath + ".restore-failed");
      if (failed.exists() && !failed.delete()) { call.reject("تعذّر تجهيز الرجوع.", "FAILED"); return; }
      boolean moved = !db.exists() || db.renameTo(failed);
      if (!moved) { call.reject("تعذّر إيقاف الملف الحالي.", "FAILED"); return; }
      if (!keep.renameTo(db)) {
        if (failed.exists()) failed.renameTo(db);      // put back exactly what was there before this call
        call.reject("تعذّر رجوع البيانات القديمة.", "FAILED");
        return;
      }
      new File(dbPath + "-wal").delete();
      new File(dbPath + "-shm").delete();
      JSObject r = new JSObject();
      r.put("rolledBack", true);
      r.put("bytes", db.length());
      r.put("failedKeptAt", failed.getAbsolutePath());
      call.resolve(r);
    } catch (Exception e) {
      call.reject("تعذّر رجوع البيانات القديمة.", "FAILED");
    }
  }
}
