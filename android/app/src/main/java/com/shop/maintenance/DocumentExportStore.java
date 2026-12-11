package com.shop.maintenance;
import java.io.*;
import java.security.*;
import java.util.*;
/** Private staging and bounded-memory verified copying. No Android UI dependency. */
public final class DocumentExportStore {
 private final File dir;
 public DocumentExportStore(File cache)throws IOException{dir=new File(cache,"document-exports");if(!dir.isDirectory()&&!dir.mkdirs())throw new IOException();}
 public String stage(byte[] bytes)throws IOException{if(bytes.length==0)throw new IOException();String token=UUID.randomUUID().toString();File f=file(token);try(FileOutputStream out=new FileOutputStream(f)){out.write(bytes);out.getFD().sync();}return token;}
 public File file(String token)throws IOException{if(token==null||!token.matches("[a-f0-9-]{36}"))throw new IOException();return new File(dir,token);}
 public void remove(String token){try{file(token).delete();}catch(Exception ignored){}}
 public void cleanup(){File[] files=dir.listFiles();if(files!=null)for(File f:files)if(f.lastModified()<System.currentTimeMillis()-86400000L)f.delete();}
 public long copy(String token,OutputStream out)throws IOException{try(InputStream in=new FileInputStream(file(token))){byte[] b=new byte[65536];long count=0;int n;while((n=in.read(b))!=-1){out.write(b,0,n);count+=n;}out.flush();return count;}}
 public void verify(String token,InputStream actual)throws Exception{File f=file(token);try(InputStream expected=new FileInputStream(f)){if(!Arrays.equals(hash(expected),hash(actual)))throw new IOException("mismatch");}}
 private static byte[] hash(InputStream in)throws Exception{MessageDigest d=MessageDigest.getInstance("SHA-256");byte[] b=new byte[65536];int n;while((n=in.read(b))!=-1)d.update(b,0,n);return d.digest();}
}
