package com.shop.maintenance;

import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.util.*;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * The Google Drive file transport: open a resumable session, send the copy in 1 MB chunks, ask Drive how much it
 * already has after a dropped connection, and list what is in the app folder.
 *
 * Moved out of DriveBackupPlugin without a change of behaviour, so a worker with no Activity and no web view can run
 * the same upload: none of this touches the database, the context or the screen. The plugin keeps a one-line delegate
 * for each method its own screens call.
 */
final class DriveUpload {
 private DriveUpload(){}

 /** Progress of one upload, so the caller decides what to do with it (a web view event, a notification, nothing). */
 interface Progress { void onProgress(String name,long sent,long total,int percent); }

 static HttpURLConnection open(String url,String method,String token)throws IOException{
  HttpURLConnection c=(HttpURLConnection)new URL(url).openConnection();
  c.setRequestMethod(method);c.setConnectTimeout(20000);c.setReadTimeout(60000);
  c.setRequestProperty("Authorization","Bearer "+token);return c;
 }

 static void check(HttpURLConnection c)throws Exception{
  int code=c.getResponseCode();if(code>=200&&code<300)return;
  String body="";try(InputStream e=c.getErrorStream()){if(e!=null)body=new String(readAll(e),"UTF-8");}
  if(code==401)throw new DriveBackupPlugin.DriveError("NEEDS_CONSENT","الحساب مرتبط، لكن Google رفض الصلاحية الحالية. اضغط تأكيد الصلاحية.");
  if(code==403&&body.contains("storageQuota"))throw new DriveBackupPlugin.DriveError("QUOTA","مساحة Google Drive ممتلئة.");
  if(code==403&&(body.contains("accessNotConfigured")||body.contains("SERVICE_DISABLED")))throw new DriveBackupPlugin.DriveError("API_DISABLED","خدمة Google Drive غير مفعّلة للتطبيق.");
  if(code==403)throw new DriveBackupPlugin.DriveError("DENIED","لم تُمنح الصلاحية المطلوبة.");
  throw new DriveBackupPlugin.DriveError("FAILED","تعذّرت العملية مع Google Drive. حاول مرة أخرى.");
 }

 static byte[] readAll(InputStream in)throws IOException{ByteArrayOutputStream o=new ByteArrayOutputStream();byte[] b=new byte[16384];int n;while((n=in.read(b))>0)o.write(b,0,n);return o.toByteArray();}

 static List<JSONObject> listFiles(String token)throws Exception{
  String url="https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&pageSize=100&orderBy="+URLEncoder.encode("createdTime desc","UTF-8")+"&fields="+URLEncoder.encode("files(id,name,size,createdTime,appProperties)","UTF-8");
  HttpURLConnection c=open(url,"GET",token);check(c);
  JSONArray a=new JSONObject(new String(readAll(c.getInputStream()),"UTF-8")).getJSONArray("files");
  List<JSONObject> out=new ArrayList<>();
  for(int i=0;i<a.length();i++){JSONObject f=a.getJSONObject(i);if(DriveBackupPlugin.DRIVE_NAME.matcher(f.optString("name")).matches())out.add(f);}
  return out;
 }

 static String formatOf(File f){
  try(RandomAccessFile raf=new RandomAccessFile(f,"r")){
   byte[] head=new byte[12];
   if(raf.read(head)<12||!"MSBAK001".equals(new String(head,0,8,"UTF-8")))return DriveBackupPlugin.FORMAT;
   long len=((long)(head[8]&0xff)<<24)|((long)(head[9]&0xff)<<16)|((long)(head[10]&0xff)<<8)|(long)(head[11]&0xff);
   if(len<2||len>65536)return DriveBackupPlugin.FORMAT;
   byte[] hb=new byte[(int)len];
   if(raf.read(hb)<hb.length)return DriveBackupPlugin.FORMAT;
   int v=new JSONObject(new String(hb,"UTF-8")).optInt("v",0);
   return v==2?"msbak-v2":(v==3?"msbak-v3":DriveBackupPlugin.FORMAT);
  }catch(Exception e){return DriveBackupPlugin.FORMAT;}
 }

 static JSONObject metadata(String name,String format)throws Exception{
  return new JSONObject().put("name",DriveBackupPlugin.PLATFORM+"-"+name).put("parents",new JSONArray().put("appDataFolder"))
   .put("appProperties",new JSONObject().put("app","fixmanager").put("platform",DriveBackupPlugin.PLATFORM).put("format",format));
 }

 static long rangeEnd(String range){
  if(range==null)return -1;int i=range.lastIndexOf('-');if(i<0)return -1;
  try{return Long.parseLong(range.substring(i+1).trim());}catch(NumberFormatException e){return -1;}
 }

 static String startSession(String token,File f,String name,String format)throws Exception{
  HttpURLConnection c=open("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields="+URLEncoder.encode("id,name,size,createdTime,appProperties","UTF-8"),"POST",token);
  c.setInstanceFollowRedirects(false);
  c.setDoOutput(true);
  c.setRequestProperty("Content-Type","application/json; charset=UTF-8");
  c.setRequestProperty("X-Upload-Content-Type","application/octet-stream");
  c.setRequestProperty("X-Upload-Content-Length",String.valueOf(f.length()));
  byte[] body=metadata(name,format).toString().getBytes("UTF-8");
  c.setFixedLengthStreamingMode(body.length);
  try(OutputStream out=c.getOutputStream()){out.write(body);}
  check(c);
  String loc=c.getHeaderField("Location");
  if(loc==null||!loc.startsWith("https://"))throw new DriveBackupPlugin.DriveError("FAILED","لم يبدأ الرفع المتواصل مع Google Drive. أعد المحاولة.");
  return loc;
 }

 static final class Probe{final long offset;final JSONObject made;Probe(long o,JSONObject m){offset=o;made=m;}}

 static Probe probe(String token,String session,long total)throws Exception{
  HttpURLConnection c=open(session,"PUT",token);
  c.setInstanceFollowRedirects(false);
  c.setDoOutput(true);
  c.setRequestProperty("Content-Range","bytes */"+total);
  c.setFixedLengthStreamingMode(0);
  c.getOutputStream().close();
  int code=c.getResponseCode();
  if(code==308)return new Probe(Math.max(0,rangeEnd(c.getHeaderField("Range"))+1),null);
  if(code==404||code==410)throw new DriveBackupPlugin.DriveError("SESSION_GONE","انتهت جلسة الرفع.");
  check(c);
  return new Probe(total,new JSONObject(new String(readAll(c.getInputStream()),"UTF-8")));
 }

 static JSONObject putChunk(String token,String session,File f,String name,long from,long total,Progress progress)throws Exception{
  long to=Math.min(total,from+DriveBackupPlugin.CHUNK)-1;
  HttpURLConnection c=open(session,"PUT",token);
  c.setInstanceFollowRedirects(false);
  c.setDoOutput(true);
  c.setRequestProperty("Content-Range","bytes "+from+"-"+to+"/"+total);
  c.setFixedLengthStreamingMode(to-from+1);
  long at=from;int lastPct=-1;
  try(OutputStream out=c.getOutputStream();RandomAccessFile raf=new RandomAccessFile(f,"r")){
   raf.seek(from);
   byte[] b=new byte[65536];long left=to-from+1;
   while(left>0){
    int n=raf.read(b,0,(int)Math.min(b.length,left));
    if(n<=0)throw new DriveBackupPlugin.DriveError("FAILED","تغيّر ملف النسخة أثناء الرفع. أعد المحاولة.");
    out.write(b,0,n);left-=n;at+=n;
    int pct=(int)(at*100/Math.max(1,total));
    if(pct!=lastPct){lastPct=pct;progress.onProgress(name,at,total,pct);}
   }
  }
  int code=c.getResponseCode();
  if(code==308)return null;
  check(c);
  return new JSONObject(new String(readAll(c.getInputStream()),"UTF-8"));
 }

 static JSONObject sendResumable(String token,File f,String name,String format,Progress progress)throws Exception{
  final long total=f.length();
  String session=startSession(token,f,name,format);
  long sent=0;int tries=0;
  while(true){
   long before=sent;
   try{
    if(sent>=total){
     Probe p=probe(token,session,total);
     if(p.made!=null)return p.made;
     sent=p.offset;
    }else{
     JSONObject made=putChunk(token,session,f,name,sent,total,progress);
     if(made!=null)return made;
     Probe p=probe(token,session,total);
     if(p.made!=null)return p.made;
     sent=p.offset;
    }
    tries=0;
   }catch(IOException e){
    if(++tries>DriveBackupPlugin.RESUMABLE_TRIES)throw e;
    Thread.sleep(1500L*tries);
    try{sent=Math.max(sent,probe(token,session,total).offset);}   // resume where Drive stopped, never rewind
    catch(DriveBackupPlugin.DriveError gone){session=startSession(token,f,name,format);sent=0;}
   }catch(DriveBackupPlugin.DriveError e){
    if(!"SESSION_GONE".equals(e.code)||++tries>DriveBackupPlugin.RESUMABLE_TRIES)throw e;
    session=startSession(token,f,name,format);sent=0;
   }
   if(sent<=before&&sent<total&&++tries>DriveBackupPlugin.RESUMABLE_TRIES)throw new DriveBackupPlugin.DriveError("FAILED","لم يتقدّم رفع النسخة. تحقق من الاتصال وأعد المحاولة.");
  }
 }
}
