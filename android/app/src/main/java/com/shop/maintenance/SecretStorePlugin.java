package com.shop.maintenance;
import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.*;
import com.getcapacitor.annotation.*;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Keeps ONE small secret (the automatic-backup number) on this phone only.
 * AES-GCM key lives in the Android Keystore (never leaves it); only the ciphertext is stored in app preferences.
 * A restored/copied preferences file cannot be decrypted on another phone: get() then fails and the app turns the feature off.
 */
@CapacitorPlugin(name="SecretStore")
public class SecretStorePlugin extends Plugin {
 private static final String ALIAS="fm_autobackup_key";
 private static final String PREFS="fm_secret_store";
 private static final String ENTRY="auto_backup_pin";

 private SharedPreferences prefs(){return getContext().getSharedPreferences(PREFS,Context.MODE_PRIVATE);}

 private SecretKey key()throws Exception{
  KeyStore ks=KeyStore.getInstance("AndroidKeyStore");ks.load(null);
  if(ks.containsAlias(ALIAS))return (SecretKey)ks.getKey(ALIAS,null);
  KeyGenerator g=KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore");
  g.init(new KeyGenParameterSpec.Builder(ALIAS,KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT)
    .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build());
  return g.generateKey();
 }

 @PluginMethod public void set(PluginCall call){
  String v=call.getString("value");
  if(v==null||v.isEmpty()||v.length()>64){call.reject("قيمة غير صالحة.","INVALID");return;}
  try{
   Cipher c=Cipher.getInstance("AES/GCM/NoPadding");c.init(Cipher.ENCRYPT_MODE,key());
   byte[] ct=c.doFinal(v.getBytes(StandardCharsets.UTF_8));
   String stored=Base64.encodeToString(c.getIV(),Base64.NO_WRAP)+":"+Base64.encodeToString(ct,Base64.NO_WRAP);
   prefs().edit().putString(ENTRY,stored).apply();
   call.resolve();
  }catch(Exception e){call.reject("تعذّر حفظ الرقم بأمان على هذا الهاتف.","FAILED");}
 }

 @PluginMethod public void has(PluginCall call){JSObject r=new JSObject();r.put("has",prefs().contains(ENTRY));call.resolve(r);}

 @PluginMethod public void get(PluginCall call){
  String stored=prefs().getString(ENTRY,null);
  if(stored==null){call.reject("لا يوجد رقم محفوظ.","MISSING");return;}
  try{
   String[] p=stored.split(":");
   Cipher c=Cipher.getInstance("AES/GCM/NoPadding");
   c.init(Cipher.DECRYPT_MODE,key(),new GCMParameterSpec(128,Base64.decode(p[0],Base64.NO_WRAP)));
   JSObject r=new JSObject();r.put("value",new String(c.doFinal(Base64.decode(p[1],Base64.NO_WRAP)),StandardCharsets.UTF_8));call.resolve(r);
  }catch(Exception e){call.reject("تعذّرت قراءة الرقم المحفوظ.","UNREADABLE");}
 }

 @PluginMethod public void clear(PluginCall call){
  prefs().edit().remove(ENTRY).apply();
  try{KeyStore ks=KeyStore.getInstance("AndroidKeyStore");ks.load(null);if(ks.containsAlias(ALIAS))ks.deleteEntry(ALIAS);}catch(Exception ignored){}
  call.resolve();
 }
}
