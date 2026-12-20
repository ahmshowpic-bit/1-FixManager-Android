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
import java.util.Map;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Keeps small secrets on this phone only: the automatic-backup number, and (separately) the computer backup's password
 * so a newer computer backup can be pulled and applied without retyping it. AES-GCM key lives in the Android Keystore
 * (never leaves it); only ciphertexts are stored in app preferences.
 * A restored/copied preferences file cannot be decrypted on another phone: get() then fails and the app turns the
 * feature off. Every call takes an optional `key`: omitted or "pin" is the original automatic-backup slot (old installs
 * keep their stored number), any other key is its own slot. clear(key) removes one slot and drops the Keystore key only
 * when no slot is left.
 */
@CapacitorPlugin(name="SecretStore")
public class SecretStorePlugin extends Plugin {
 private static final String ALIAS="fm_autobackup_key";
 private static final String PREFS="fm_secret_store";
 private static final String ENTRY="auto_backup_pin";
 private static final String PREFIX="secret_";

 private SharedPreferences prefs(){return getContext().getSharedPreferences(PREFS,Context.MODE_PRIVATE);}

 /** Which preference entry a call addresses. "pin" (or nothing) is the original slot. */
 private static String slot(PluginCall call){
  String k=call.getString("key");
  return k==null||k.isEmpty()||"pin".equals(k)?ENTRY:PREFIX+k;
 }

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
  if(v==null||v.isEmpty()||v.length()>128){call.reject("قيمة غير صالحة.","INVALID");return;}
  String slot=slot(call);
  try{
   Cipher c=Cipher.getInstance("AES/GCM/NoPadding");c.init(Cipher.ENCRYPT_MODE,key());
   byte[] ct=c.doFinal(v.getBytes(StandardCharsets.UTF_8));
   String stored=Base64.encodeToString(c.getIV(),Base64.NO_WRAP)+":"+Base64.encodeToString(ct,Base64.NO_WRAP);
   prefs().edit().putString(slot,stored).apply();
   call.resolve();
  }catch(Exception e){call.reject("تعذّر حفظ الرقم بأمان على هذا الهاتف.","FAILED");}
 }

 @PluginMethod public void has(PluginCall call){JSObject r=new JSObject();r.put("has",prefs().contains(slot(call)));call.resolve(r);}

 @PluginMethod public void get(PluginCall call){
  String stored=prefs().getString(slot(call),null);
  if(stored==null){call.reject("لا يوجد رقم محفوظ.","MISSING");return;}
  try{
   String[] p=stored.split(":");
   Cipher c=Cipher.getInstance("AES/GCM/NoPadding");
   c.init(Cipher.DECRYPT_MODE,key(),new GCMParameterSpec(128,Base64.decode(p[0],Base64.NO_WRAP)));
   JSObject r=new JSObject();r.put("value",new String(c.doFinal(Base64.decode(p[1],Base64.NO_WRAP)),StandardCharsets.UTF_8));call.resolve(r);
  }catch(Exception e){call.reject("تعذّرت قراءة الرقم المحفوظ.","UNREADABLE");}
 }

 @PluginMethod public void clear(PluginCall call){
  prefs().edit().remove(slot(call)).apply();
  Map<String,?> left=prefs().getAll();
  if(!left.isEmpty()){call.resolve();return;}   // other slots still need the Keystore key
  try{KeyStore ks=KeyStore.getInstance("AndroidKeyStore");ks.load(null);if(ks.containsAlias(ALIAS))ks.deleteEntry(ALIAS);}catch(Exception ignored){}
  call.resolve();
 }
}
