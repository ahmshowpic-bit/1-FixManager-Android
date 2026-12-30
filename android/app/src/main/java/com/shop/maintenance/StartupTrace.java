package com.shop.maintenance;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.webkit.ConsoleMessage;
import android.webkit.WebChromeClient;
import android.webkit.WebView;

import java.io.OutputStream;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * A startup trace the owner can reach without a cable.
 *
 * The app hangs on his phone at the splash and every build we ship does the same, while the same bytes open on other
 * devices. Nothing on the phone can tell us where it stops: the app's own log file lives in the private data directory,
 * and the WebView console only exists in logcat, which needs a cable and developer options.
 *
 * So this writes, line by line and flushed as it goes, to Downloads/FixManager-startup.txt. It is opened for APPEND at the
 * moment the activity starts, and every line is written and closed immediately — a trace that is buffered until the end is
 * worth nothing when the app never reaches the end. It records:
 *   - the native milestones (activity created, bridge ready, WebView attached, page started/finished/error),
 *   - every console line the web app writes, including the "[bridge] STAGE took Nms" lines the startup emits,
 *   - uncaught JavaScript errors and resource load failures.
 * Writing to MediaStore's Downloads collection needs no permission on Android 10 and later; below that it falls back to
 * the app's external files directory.
 */
public final class StartupTrace {
    private static final String FILE_NAME = "FixManager-startup.txt";
    private static final String TAG = "StartupTrace";
    private static Context appContext;
    private static Uri documentUri;
    private static final SimpleDateFormat STAMP = new SimpleDateFormat("HH:mm:ss.SSS", Locale.US);

    private StartupTrace() {}

    /** Called as the first thing in onCreate, before anything can block. */
    public static synchronized void start(Context context) {
        if (appContext != null) return;
        appContext = context.getApplicationContext();
        write("=== app process started, version " + versionName() + " ===");
    }

    private static String versionName() {
        try {
            return appContext.getPackageManager().getPackageInfo(appContext.getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "?";
        }
    }

    /** One line, written and closed immediately: nothing is buffered, because the app may never come back. */
    public static synchronized void write(String line) {
        if (appContext == null) return;
        String text = STAMP.format(new Date()) + "  " + line + "\n";
        try {
            OutputStream out = open();
            if (out == null) return;
            try {
                out.write(text.getBytes("UTF-8"));
                out.flush();
            } finally {
                out.close();
            }
        } catch (Exception e) {
            android.util.Log.w(TAG, "could not write the startup trace: " + e);
        }
    }

    private static OutputStream open() {
        try {
            ContentResolver resolver = appContext.getContentResolver();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                if (documentUri == null) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, FILE_NAME);
                    values.put(MediaStore.Downloads.MIME_TYPE, "text/plain");
                    values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                    // Not pending: he has to be able to open it while the app is still hanging.
                    values.put(MediaStore.Downloads.IS_PENDING, 0);
                    documentUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                }
                if (documentUri == null) return null;
                return resolver.openOutputStream(documentUri, "wa");
            }
            java.io.File dir = appContext.getExternalFilesDir(null);
            if (dir == null) return null;
            return new java.io.FileOutputStream(new java.io.File(dir, FILE_NAME), true);
        } catch (Exception e) {
            android.util.Log.w(TAG, "could not open the startup trace: " + e);
            return null;
        }
    }

    /** Everything the web app says, and every error the WebView raises, lands in the same file. */
    public static void attach(WebView webView) {
        if (webView == null) return;
        write("webview attached");
        webView.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onConsoleMessage(ConsoleMessage message) {
                String level = message.messageLevel() == null ? "?" : message.messageLevel().toString();
                write("console[" + level + "] " + message.message()
                        + "  @" + message.sourceId() + ":" + message.lineNumber());
                return false;
            }
        });
        webView.setWebViewClient(new android.webkit.WebViewClient() {
            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                write("page started " + url);
            }
            @Override public void onPageFinished(WebView view, String url) {
                write("page finished " + url);
            }
            @Override public void onReceivedError(WebView view, android.webkit.WebResourceRequest request, android.webkit.WebResourceError error) {
                write("page error " + request.getUrl() + " :: " + error.getDescription() + " (" + error.getErrorCode() + ")");
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, android.webkit.WebResourceRequest request) {
                return false;
            }
        });
    }
}
