const {spawn}=require('node:child_process'),assert=require('node:assert/strict'),puppeteer=require('puppeteer-core');
const OUT=process.env.OUT||'/downloads/r32-proof';require('node:fs').mkdirSync(OUT,{recursive:true});
(async()=>{let browser;const children=[];const apiBase='http://127.0.0.1:4018/api';
try{for(const[cmd,args,extra]of [['node',['scripts-android/drawer-bridge-proof.mjs'],{DRAWER_UI_SERVER:'true'}],['npm',['--prefix','frontend','run','dev','--','--host','127.0.0.1','--port','5178'],{VITE_ANDROID_PERSONAL:'true',VITE_API_URL:apiBase}]])children.push(spawn(cmd,args,{env:{...process.env,...extra},detached:true,stdio:['ignore','pipe','pipe']}));
for(let i=0;i<120;i++){try{if((await fetch('http://127.0.0.1:5178')).ok&&(await fetch(apiBase+'/settings')).status===200)break;}catch{}await new Promise(r=>setTimeout(r,250));}
browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});const page=await browser.newPage();
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const cors={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'*'};
await page.setRequestInterception(true);
page.on('request',r=>{if(r.isInterceptResolutionHandled())return;const u=new URL(r.url());
 if(u.pathname.endsWith('/settings/backups')&&r.method()==='OPTIONS')return r.respond({status:204,headers:cors});
 if(u.pathname.endsWith('/settings/backups')&&r.method()==='POST'){const n='backup-2026-11-27T22-10-00.msbak';return r.respond({status:201,contentType:'application/json',headers:cors,body:JSON.stringify({success:true,data:{name:n,size:4404019,createdAt:'2026-11-27T20:10:00.000Z'}})});}
 r.continue();});
await page.evaluateOnNewDocument(()=>{
 const S=JSON.parse(sessionStorage.getItem('drv')||'{"c":false,"files":[],"fail":null}');window.__S=S;const save=()=>sessionStorage.setItem('drv',JSON.stringify(S));
 const err=(m,code)=>{const e=new Error(m);e.code=code;return e;};
 window.__FM_DRIVE__={
  status:async()=>({connected:S.c}),
  connect:async()=>{S.c=true;save();return {connected:true};},
  disconnect:async()=>{S.c=false;save();return {connected:false};},
  list:async()=>{if(S.fail==='list')throw err('لا يوجد اتصال بالإنترنت أو تعذّر الوصول إلى Google Drive.','NETWORK');if(S.fail==='auth')throw err('انتهت الجلسة. اربط حساب Google مرة أخرى.','NOT_CONNECTED');return {files:S.files};},
  backup:async({name})=>{if(S.fail==='backup')throw err('لا يوجد اتصال بالإنترنت أو تعذّر الوصول إلى Google Drive.','NETWORK');S.files.unshift({id:'abc12345',name:'android-'+name,localName:name,platform:'android',format:'msbak-v2',size:4404019,createdTime:new Date().toISOString()});save();return S.files[0];},
  download:async()=>{throw err('لم يكتمل تنزيل النسخة. أعد المحاولة.','FAILED');},
 };});
const shot=async n=>{await sleep(500);await page.screenshot({path:`${OUT}/${n}.png`});};
const R={};
for(const w of [390,320]){
 await page.setViewport({width:w,height:844,isMobile:true,hasTouch:true});
 await page.goto('http://127.0.0.1:5178/#/settings',{waitUntil:'load',timeout:60000});await page.evaluate(()=>{sessionStorage.setItem('drv','{"c":false,"files":[],"fail":null}');});await page.reload({waitUntil:'load',timeout:60000});await page.waitForSelector('[data-drive-backup]',{timeout:60000});await sleep(800);
 const card=async()=>{const h=await page.$('[data-drive-backup]');await h.evaluate(e=>e.scrollIntoView({block:'center'}));await sleep(400);return h;};
 let h=await card();assert(await page.$('[data-drive-backup]'),'card');
 R.discon=await page.evaluate(()=>document.querySelector('[data-drive-status]').textContent);assert.equal(R.discon,'غير متصل');
 await h.screenshot({path:`${OUT}/1-disconnected-${w}.png`});
 await page.evaluate(()=>[...document.querySelectorAll('[data-drive-backup] button')].find(b=>b.textContent.includes('ربط حساب')).click());await sleep(900);
 R.con=await page.evaluate(()=>document.querySelector('[data-drive-status]').textContent);assert.equal(R.con,'متصل');
 h=await card();await h.screenshot({path:`${OUT}/2-connected-empty-${w}.png`});
 // backup now: dialog with PIN
 await page.evaluate(()=>{window.Capacitor.isNativePlatform=()=>true;[...document.querySelectorAll('[data-drive-backup] button')].find(b=>b.textContent.includes('احفظ نسخة الآن')).click();});await sleep(600);
 await shot(`3-pin-dialog-${w}`);
 await page.type('#bk-pw','1234');await page.type('#bk-pw2','1234');
 await page.evaluate(()=>[...document.querySelectorAll('[role=dialog] button')].find(b=>b.textContent.includes('إنشاء النسخة')).click());await sleep(3000);
 R.dialogClosed=await page.evaluate(()=>!document.querySelector('[role=dialog]'));if(!R.dialogClosed){R.dlg=await page.evaluate(()=>document.querySelector('[role=dialog]').innerText.slice(0,600));await shot('dbg');}
 h=await card();R.last=await page.evaluate(()=>document.querySelector('[data-drive-last]')?.textContent);assert(R.dialogClosed&&R.last&&!/لا توجد/.test(R.last),'backup uploaded '+JSON.stringify(R));
 await h.screenshot({path:`${OUT}/4-connected-backed-up-${w}.png`});
 // failure: restore download fails
 await page.evaluate(()=>[...document.querySelectorAll('[data-drive-backup] button')].find(b=>b.textContent.includes('استعادة من Drive')).click());await sleep(1500);
 R.err=await page.evaluate(()=>document.querySelector('[data-drive-error]')?.textContent);assert(/لم يكتمل تنزيل/.test(R.err||''));
 h=await card();await h.screenshot({path:`${OUT}/5-restore-failure-${w}.png`});
 // upload failure keeps local copy message
 await page.evaluate(()=>{const S=JSON.parse(sessionStorage.getItem('drv'));S.fail='backup';sessionStorage.setItem('drv',JSON.stringify(S));});await page.reload({waitUntil:'load',timeout:60000});await page.waitForSelector('[data-drive-backup]',{timeout:60000});await sleep(800);
 await page.evaluate(()=>{window.Capacitor.isNativePlatform=()=>true;[...document.querySelectorAll('[data-drive-backup] button')].find(b=>b.textContent.includes('احفظ نسخة الآن')).click();});await sleep(500);
 await page.evaluate(()=>{});await page.type('#bk-pw','4321');await page.type('#bk-pw2','4321');
 await page.evaluate(()=>[...document.querySelectorAll('[role=dialog] button')].find(b=>b.textContent.includes('إنشاء النسخة')).click());await sleep(3000);
 R.upErr=await page.evaluate(()=>document.querySelector('[role=dialog] [role=alert]')?.textContent);assert(/موجودة داخل التطبيق/.test(R.upErr||''));
 await shot(`6-upload-failure-${w}`);
 R['ovx'+w]=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth);
 // session expired state
 await page.evaluate(()=>{const S=JSON.parse(sessionStorage.getItem('drv'));S.fail='auth';sessionStorage.setItem('drv',JSON.stringify(S));});await page.reload({waitUntil:'load',timeout:60000});await sleep(1000);
 R.expired=await page.evaluate(()=>document.querySelector('[data-drive-status]').textContent);assert.equal(R.expired,'يلزم تسجيل الدخول');
 h=await card();await h.screenshot({path:`${OUT}/7-session-expired-${w}.png`});
}
console.log(JSON.stringify(R));
}catch(e){console.error('FAIL',e.message);process.exitCode=1;}
finally{if(browser)await browser.close();for(const c of children)try{process.kill(-c.pid)}catch{}}})();
