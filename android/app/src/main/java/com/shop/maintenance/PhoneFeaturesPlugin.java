package com.shop.maintenance;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.os.Build;
import android.view.HapticFeedbackConstants;
import android.os.SystemClock;
import android.security.keystore.*;
import android.util.Base64;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.core.view.WindowCompat;
import com.getcapacitor.*;
import com.getcapacitor.annotation.*;
import java.security.KeyStore;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(name="PhoneFeatures", permissions={@Permission(alias="notifications",strings={Manifest.permission.POST_NOTIFICATIONS})})
public class PhoneFeaturesPlugin extends Plugin {
    private static final String KEY="fixmanager_personal_biometric_v1";
    private SharedPreferences prefs(){return getContext().getSharedPreferences("phone_features",Context.MODE_PRIVATE);}
    private KeyStore store() throws Exception {KeyStore s=KeyStore.getInstance("AndroidKeyStore");s.load(null);return s;}
    @PluginMethod public void status(PluginCall call){
        JSObject r=new JSObject();r.put("available",BiometricManager.from(getContext()).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG)==BiometricManager.BIOMETRIC_SUCCESS);
        r.put("haptics",prefs().getBoolean("haptics",true));r.put("reminderSyncedAt",prefs().getLong("reminder_synced_at",0));r.put("reminderValid",prefs().getBoolean("reminder_snapshot_valid",false));r.put("enabled",prefs().contains("cipher"));r.put("notifications",prefs().getBoolean("notifications",false)&&androidx.core.app.NotificationManagerCompat.from(getContext()).areNotificationsEnabled());call.resolve(r);
    }
    /**
     * The strip behind the status bar is the window's own background: Android draws the app edge to edge and ignores
     * statusBarColor, so whatever sits behind the icons is the decor/content colour. The page therefore reports the
     * colour it paints at the very top of the current screen, and the strip and its icon tint follow it, so the app
     * runs into the battery/network bar instead of sitting under a band of another colour.
     */
    @PluginMethod public void setStatusBarTone(PluginCall call){
        int fill;
        try{fill=android.graphics.Color.parseColor(call.getString("color","#0F172A"));}
        catch(Exception e){fill=0xFF0F172A;}
        final boolean darkIcons=call.getBoolean("darkIcons",false);
        final int color=fill;
        getActivity().runOnUiThread(()->{
            try{
                android.view.Window window=getActivity().getWindow();
                android.view.View decor=window.getDecorView();
                decor.setBackgroundColor(color);
                android.view.View content=getActivity().findViewById(android.R.id.content);
                if(content!=null)content.setBackgroundColor(color);
                window.setStatusBarColor(color);          // older Androids still paint the bar from this
                window.setNavigationBarColor(color);
                WindowCompat.getInsetsController(window,decor).setAppearanceLightStatusBars(darkIcons);
                WindowCompat.getInsetsController(window,decor).setAppearanceLightNavigationBars(darkIcons);
                call.resolve();
            }catch(Exception e){call.reject("تعذّر تلوين شريط الحالة");}
        });
    }
    private long lastHaptic=0;
    @PluginMethod public void setHaptics(PluginCall call){prefs().edit().putBoolean("haptics",call.getBoolean("enabled",true)).apply();call.resolve();}
    @PluginMethod public void haptic(PluginCall call){
        String kind=call.getString("kind","");
        if(!kind.equals("notice")&&!kind.equals("error")){call.resolve();return;}
        getActivity().runOnUiThread(()->{
            boolean performed=false;long now=SystemClock.elapsedRealtime();
            if(prefs().getBoolean("haptics",true)&&now-lastHaptic>=250&&getActivity().hasWindowFocus()){
                lastHaptic=now;
                int effect=Build.VERSION.SDK_INT>=30?(kind.equals("error")?HapticFeedbackConstants.REJECT:HapticFeedbackConstants.CONFIRM):HapticFeedbackConstants.VIRTUAL_KEY;
                performed=bridge.getWebView().performHapticFeedback(effect);
            }
            JSObject r=new JSObject();r.put("performed",performed);call.resolve(r);
        });
    }
    @PluginMethod public void disable(PluginCall call){try{prefs().edit().remove("cipher").remove("iv").apply();store().deleteEntry(KEY);call.resolve();}catch(Exception e){call.reject("تعذّر إيقاف البصمة");}}
    @PluginMethod public void enroll(PluginCall call){
        String pin=call.getString("pin","");if(!pin.matches("[0-9]{4}")){call.reject("الرمز غير صالح");return;}
        getActivity().runOnUiThread(()->{try{
            KeyGenerator kg=KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore");
            KeyGenParameterSpec.Builder b=new KeyGenParameterSpec.Builder(KEY,KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setUserAuthenticationRequired(true).setInvalidatedByBiometricEnrollment(true);
            if(Build.VERSION.SDK_INT>=30)b.setUserAuthenticationParameters(0,KeyProperties.AUTH_BIOMETRIC_STRONG);else b.setUserAuthenticationValidityDurationSeconds(-1);
            prefs().edit().remove("cipher").remove("iv").apply();kg.init(b.build());kg.generateKey();Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");cipher.init(Cipher.ENCRYPT_MODE,(javax.crypto.SecretKey)store().getKey(KEY,null));
            prompt(call,cipher,true,pin);
        }catch(Exception e){call.reject("البصمة غير متاحة. استخدم رمز التطبيق.");}});
    }
    @PluginMethod public void unlock(PluginCall call){getActivity().runOnUiThread(()->{try{
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");cipher.init(Cipher.DECRYPT_MODE,(javax.crypto.SecretKey)store().getKey(KEY,null),new GCMParameterSpec(128,Base64.decode(prefs().getString("iv",""),Base64.NO_WRAP)));prompt(call,cipher,false,null);
    }catch(Exception e){prefs().edit().remove("cipher").remove("iv").apply();call.reject("تغيّرت إعدادات البصمة. ادخل بالرمز وفعّلها من جديد.");}});}
    private void prompt(PluginCall call,Cipher cipher,boolean enroll,String pin){
        BiometricPrompt p=new BiometricPrompt(getActivity(),ContextCompat.getMainExecutor(getContext()),new BiometricPrompt.AuthenticationCallback(){
            @Override public void onAuthenticationError(int code,CharSequence msg){call.reject("لم تكتمل البصمة. يمكنك استخدام رمز التطبيق.");}
            @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result){try{
                Cipher c=result.getCryptoObject().getCipher();JSObject r=new JSObject();
                if(enroll){byte[] bytes=pin.getBytes(java.nio.charset.StandardCharsets.UTF_8);byte[] encrypted=c.doFinal(bytes);java.util.Arrays.fill(bytes,(byte)0);prefs().edit().putString("cipher",Base64.encodeToString(encrypted,Base64.NO_WRAP)).putString("iv",Base64.encodeToString(c.getIV(),Base64.NO_WRAP)).apply();r.put("enabled",true);}
                else {byte[] decoded=c.doFinal(Base64.decode(prefs().getString("cipher",""),Base64.NO_WRAP));r.put("pin",new String(decoded,java.nio.charset.StandardCharsets.UTF_8));java.util.Arrays.fill(decoded,(byte)0);}
                call.resolve(r);
            }catch(Exception e){call.reject("تعذّر فتح القفل بالبصمة. استخدم الرمز.");}}
        });
        p.authenticate(new BiometricPrompt.PromptInfo.Builder().setTitle(enroll?"تفعيل بصمة FixManager":"فتح FixManager").setSubtitle("البصمة المسجّلة على هذا الهاتف الشخصي").setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG).setNegativeButtonText("استخدام الرمز").build(),new BiometricPrompt.CryptoObject(cipher));
    }
    @PluginMethod public void requestNotificationsOnce(PluginCall call){
        boolean done=prefs().getBoolean("automatic_notifications_v1",false);
        PermissionState state=getPermissionState("notifications");
        prefs().edit().putBoolean("automatic_notifications_v1",true).putBoolean("haptics",true).apply();
        if(NotificationStartupPolicy.shouldRequest(Build.VERSION.SDK_INT,done,state==PermissionState.GRANTED,state==PermissionState.PROMPT)){
            requestPermissionForAlias("notifications",call,"startupNotificationPermission");return;
        }
        finishAutomaticNotifications(call);
    }
    @PermissionCallback private void startupNotificationPermission(PluginCall call){finishAutomaticNotifications(call);}
    private void finishAutomaticNotifications(PluginCall call){
        boolean allowed=androidx.core.app.NotificationManagerCompat.from(getContext()).areNotificationsEnabled();
        prefs().edit().putBoolean("notifications",allowed).apply();
        if(allowed)ReminderReceiver.schedule(getContext());else ReminderReceiver.cancel(getContext());
        call.resolve();
    }
    @PluginMethod public void enableNotifications(PluginCall call){
        prefs().edit().putBoolean("notification_prompt_done",true).apply();
        if(Build.VERSION.SDK_INT>=33&&getPermissionState("notifications")!=PermissionState.GRANTED){requestPermissionForAlias("notifications",call,"notificationPermission");return;}finishNotifications(call);
    }
    @PermissionCallback private void notificationPermission(PluginCall call){if(getPermissionState("notifications")==PermissionState.GRANTED)finishNotifications(call);else call.reject("الإشعارات غير مسموحة من إعدادات الهاتف.");}
    private void finishNotifications(PluginCall call){prefs().edit().putBoolean("notifications",true).apply();ReminderReceiver.show(getContext(),"تم تفعيل إشعارات FixManager","تذكير لكل جهاز ما زال تحت الصيانة بعد ٣ ساعات من الاستلام، مع مهلة أو كتم");ReminderReceiver.schedule(getContext());call.resolve();}
    @PluginMethod public void disableNotifications(PluginCall call){prefs().edit().putBoolean("notification_prompt_done",true).putBoolean("notifications",false).apply();ReminderReceiver.cancel(getContext());call.resolve();}
    @PluginMethod public void invalidateReminders(PluginCall call){ReminderReceiver.invalidate(getContext());call.resolve();}
    @PluginMethod public void syncRepairReminders(PluginCall call){try{ReminderReceiver.sync(getContext(),call.getArray("repairs",new JSArray()));call.resolve();}catch(Exception e){ReminderReceiver.invalidate(getContext());call.reject("تعذّر تحديث حالة تذكيرات الصيانة");}}
}
