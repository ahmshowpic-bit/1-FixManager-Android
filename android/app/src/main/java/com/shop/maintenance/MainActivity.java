package com.shop.maintenance;
import android.os.Bundle;
import android.os.Build;
import android.graphics.Color;
import androidx.core.view.*;
import com.getcapacitor.BridgeActivity;
public class MainActivity extends BridgeActivity {
 /** The app is designed in Arabic RTL: it keeps that layout, language and Latin digits whatever the phone language is (English, etc.). */
 @Override protected void attachBaseContext(android.content.Context base){
  java.util.Locale loc=new java.util.Locale.Builder().setLanguage("ar").setRegion("EG").setUnicodeLocaleKeyword("nu","latn").build();
  java.util.Locale.setDefault(loc);
  android.content.res.Configuration c=new android.content.res.Configuration(base.getResources().getConfiguration());
  c.setLocale(loc);c.setLayoutDirection(loc);
  super.attachBaseContext(base.createConfigurationContext(c));
 }
 @Override public void onCreate(Bundle state){
  // The trace starts here, before anything that can block: it is the only record that survives the app never opening.
  StartupTrace.start(this);
  StartupTrace.write("activity created");
  registerPlugin(PhoneFeaturesPlugin.class);registerPlugin(ShortagesPdfPlugin.class);registerPlugin(DocumentFilesPlugin.class);registerPlugin(SecretStorePlugin.class);registerPlugin(DriveBackupPlugin.class);registerPlugin(AppUpdatePlugin.class);registerPlugin(DatabaseRecoveryPlugin.class);
  DriveBackupPlugin.launcher=registerForActivityResult(new androidx.activity.result.contract.ActivityResultContracts.StartIntentSenderForResult(),DriveBackupPlugin::onConsentResult);
  // the identity half: Sign in with Google, whose id_token is what the queue signs in with
  DriveBackupPlugin.googleLauncher=registerForActivityResult(new androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult(),DriveBackupPlugin::onGoogleSignInResult);
  super.onCreate(state);
  StartupTrace.write("bridge activity created");
  try { StartupTrace.attach(getBridge()); } catch (Throwable t) { StartupTrace.write("could not attach to the webview: " + t); }
  // the background service wakes the page through this, so a suspended timer is not a stopped shop
  try { SyncNudge.attach(getBridge()); } catch (Throwable t) { StartupTrace.write("could not attach the sync nudge: " + t); }
  // Light first frame: the WebView is still empty right now and would otherwise paint black until the page's
  // first frame arrives. This is the «black flash» seen when opening the app.
  com.getcapacitor.Bridge bridge=getBridge();
  if(bridge!=null&&bridge.getWebView()!=null)bridge.getWebView().setBackgroundColor(0xFFF4F6FA);
  getWindow().getDecorView().setLayoutDirection(android.view.View.LAYOUT_DIRECTION_RTL);
  final int surface=Color.rgb(0xF4,0xF6,0xFA);
  WindowCompat.setDecorFitsSystemWindows(getWindow(),false);
  getWindow().setStatusBarColor(Color.TRANSPARENT);
  getWindow().setNavigationBarColor(Color.TRANSPARENT);
  if(Build.VERSION.SDK_INT>=29){getWindow().setStatusBarContrastEnforced(false);getWindow().setNavigationBarContrastEnforced(false);}
  // The strip behind the status bar is this window background. It opens in the app's light surface, because the
  // launch window and the splash are light; the page then colours it to match the top of the current screen
  // (PhoneFeatures.setStatusBarTone), so the shell keeps its navy header and the intro runs into the light surface.
  getWindow().getDecorView().setBackgroundColor(surface);
  WindowCompat.getInsetsController(getWindow(),getWindow().getDecorView()).setAppearanceLightStatusBars(true);
  WindowCompat.getInsetsController(getWindow(),getWindow().getDecorView()).setAppearanceLightNavigationBars(true);
  android.view.View root=findViewById(android.R.id.content);root.setBackgroundColor(surface);
  // Single inset owner: SystemBars automatic handling is disabled in Capacitor config.
  // The window background fills the transparent status bar; web content starts below icons/cutouts.
  ViewCompat.setOnApplyWindowInsetsListener(getWindow().getDecorView(),(v,insets)->{
   androidx.core.graphics.Insets bars=insets.getInsets(WindowInsetsCompat.Type.systemBars()|WindowInsetsCompat.Type.displayCutout());
   androidx.core.graphics.Insets ime=insets.getInsets(WindowInsetsCompat.Type.ime());
   root.setPadding(bars.left,bars.top,bars.right,Math.max(bars.bottom,ime.bottom));
   return WindowInsetsCompat.CONSUMED;
  });
  ViewCompat.requestApplyInsets(getWindow().getDecorView());
  routeReminder(getIntent());
  purgeCameraTemp();
 }
 /** The camera hands the web view a full-size temporary photo; the app keeps its own small copy, so leftovers older than a day are removed. */
 private void purgeCameraTemp(){
  try{
   java.io.File dir=getExternalFilesDir(android.os.Environment.DIRECTORY_PICTURES);
   java.io.File[] files=dir==null?null:dir.listFiles();
   if(files==null)return;
   long cutoff=System.currentTimeMillis()-24L*3600L*1000L;
   for(java.io.File f:files)if(f.isFile()&&f.getName().startsWith("JPEG_")&&f.getName().endsWith(".jpg")&&f.lastModified()<cutoff)f.delete();
  }catch(Exception ignored){}
 }
 @Override protected void onNewIntent(android.content.Intent intent){super.onNewIntent(intent);setIntent(intent);routeReminder(intent);}
 private void routeReminder(android.content.Intent intent){
  if(intent==null||!intent.getBooleanExtra("openRepairs",false))return;
  intent.removeExtra("openRepairs");
  // A reminder is about one device: open that repair's card, not the whole board.
  long repair=intent.getLongExtra("openRepairId",0);intent.removeExtra("openRepairId");
  String hash=repair>0?"/repairs?status=in_repair&open="+repair:"/repairs?status=in_repair";
  getBridge().getWebView().postDelayed(()->getBridge().getWebView().evaluateJavascript("window.location.hash='"+hash+"'",null),700);
 }
}
