import com.shop.maintenance.DocumentExportStore;
import java.io.*;import java.nio.file.*;import java.util.*;
class DocumentExportStoreProof{
 public static void main(String[]args)throws Exception{
  File root=Files.createTempDirectory("export-proof").toFile();DocumentExportStore s=new DocumentExportStore(root);byte[] data=new byte[8*1024*1024];new Random(42).nextBytes(data);String token=s.stage(data);
  // Reconstruct store as after activity/process recreation; only token survives.
  s=new DocumentExportStore(root);File dest=new File(root,"destination.msbak");try(OutputStream out=new FileOutputStream(dest)){if(s.copy(token,out)!=data.length)throw new AssertionError();}try(InputStream in=new FileInputStream(dest)){s.verify(token,in);}if(!Arrays.equals(data,Files.readAllBytes(dest.toPath())))throw new AssertionError();System.out.println("PASS actual Java8MiB staged export/copy/readback across store recreation");
  boolean failed=false;try{s.verify(token,new ByteArrayInputStream(new byte[]{1}));}catch(Exception e){failed=true;}if(!failed)throw new AssertionError();System.out.println("PASS corrupt/truncated readback rejected");
  failed=false;try{s.copy(token,new OutputStream(){public void write(int b)throws IOException{throw new IOException();}public void write(byte[]b,int o,int n)throws IOException{throw new IOException();}});}catch(IOException e){failed=true;}if(!failed)throw new AssertionError();System.out.println("PASS destination write failure propagates");
  s.remove(token);if(s.file(token).exists())throw new AssertionError();System.out.println("PASS cancellation/success cleanup removes only private staging file");
  try(var paths=Files.walk(root.toPath())){paths.sorted(Comparator.reverseOrder()).forEach(p->{try{Files.delete(p);}catch(Exception e){throw new RuntimeException(e);}});}
 }
}
