const {spawn}=require('node:child_process'),assert=require('node:assert/strict'),puppeteer=require('puppeteer-core');
const OUT=process.env.OUT||'/downloads/r27-proof';require('node:fs').mkdirSync(OUT,{recursive:true});
(async()=>{let browser;const children=[];const apiBase='http://127.0.0.1:4018/api';
try{for(const[cmd,args,extra]of [['node',['scripts-android/drawer-bridge-proof.mjs'],{DRAWER_UI_SERVER:'true'}],['npm',['--prefix','frontend','run','dev','--','--host','127.0.0.1','--port','5178'],{VITE_ANDROID_PERSONAL:'true',VITE_API_URL:apiBase}]]){children.push(spawn(cmd,args,{env:{...process.env,...extra},detached:true,stdio:['ignore','pipe','pipe']}));}
for(let i=0;i<120;i++){try{if((await fetch('http://127.0.0.1:5178')).ok&&(await fetch(apiBase+'/settings')).status===200)break;}catch{}await new Promise(r=>setTimeout(r,250));}
browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});const page=await browser.newPage();
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
await page.goto('http://127.0.0.1:5178/#/settings',{waitUntil:'networkidle0'});await sleep(800);
const url=await page.evaluate(()=>performance.getEntriesByType('resource').map(r=>r.name).find(n=>/sonner/.test(n)));assert(url,'sonner module url not found');
const cases={success:['تم نسخ كود الجهاز'],error:['تعذّر حفظ النسخة: المساحة غير كافية. امسح ملفات قديمة وحاول مرة ثانية'],long:['الملف اتضاف للقائمة، البيانات لسه ما اتغيرتش. اضغط «استرجاع البيانات» لو عايز تستبدل بيانات الجهاز بالنسخة دي، وبعدها هيتم إعادة تحميل التطبيق تلقائيًا']};
for(const [w,f] of [[320,16],[390,16],[390,24]]){
 await page.setViewport({width:w,height:844,isMobile:true,hasTouch:true});await page.evaluate(f=>document.documentElement.style.fontSize=f+'px',f);
 for(const kind of ['success','error','long','warning']){
  await page.evaluate(async(url,kind,cases)=>{const {toast}=await import(url);toast.dismiss();await new Promise(r=>setTimeout(r,300));
   if(kind==='success')toast.success(cases.success[0],{duration:60000});
   else if(kind==='error')toast.error(cases.error[0],{duration:60000});
   else if(kind==='long')toast.success(cases.long[0],{duration:60000});
   else toast.warning('الضمان ينتهي اليوم',{duration:60000});},url,kind,cases);
  await sleep(700);
  const m=await page.evaluate(()=>{const t=document.querySelector('[data-sonner-toast]');const r=t.getBoundingClientRect();const c=t.querySelector('[data-close-button]');const cr=c&&c.getBoundingClientRect();return {l:r.left,r:r.right,t:r.top,b:r.bottom,h:r.height,txt:t.innerText.length,close:cr&&[cr.left,cr.right,cr.top,cr.bottom],ovx:document.documentElement.scrollWidth>innerWidth+1,sw:innerWidth}});
  console.log(w,f,kind,JSON.stringify(m));
  assert(m.l>=0&&m.r<=m.sw,'toast off screen');assert(Math.abs((m.l+m.r)/2-m.sw/2)<=1.5,'toast not centered: '+((m.l+m.r)/2)+' vs '+m.sw/2);assert(!m.ovx,'overflow');assert(m.h<(kind==='long'?190:110),'toast too tall');
  await page.screenshot({path:`${OUT}/toast-${kind}-${w}-${f}.png`,clip:{x:0,y:0,width:w,height:260}});
 }}
console.log('toast proof OK');
}finally{await browser?.close().catch(()=>{});for(const c of children){try{process.kill(-c.pid,'SIGKILL');}catch{}}}})().catch(e=>{console.error(e);process.exit(1);});
