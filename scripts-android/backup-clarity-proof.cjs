const {spawn}=require('node:child_process'),assert=require('node:assert/strict'),puppeteer=require('puppeteer-core');
const OUT=process.env.OUT||'/downloads/r22-proof';
(async()=>{let browser;const children=[];const apiBase='http://127.0.0.1:4018/api';
try{for(const[cmd,args,extra]of [['node',['scripts-android/drawer-bridge-proof.mjs'],{DRAWER_UI_SERVER:'true'}],['npm',['--prefix','frontend','run','dev','--','--host','127.0.0.1','--port','5178'],{VITE_ANDROID_PERSONAL:'true',VITE_API_URL:apiBase}]]){const p=spawn(cmd,args,{env:{...process.env,...extra},detached:true,stdio:['ignore','pipe','pipe']});children.push(p);}
for(let i=0;i<120;i++){try{if((await fetch('http://127.0.0.1:5178')).ok&&(await fetch(apiBase+'/settings')).status===200)break;}catch{}await new Promise(r=>setTimeout(r,250));}
browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});const page=await browser.newPage();
await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
const cors={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'*'};
let list=[{name:'backup-2026-11-24T12-16-16.msbak',size:164000,createdAt:'2026-11-24T12:16:16Z'},{name:'backup-2026-11-24T10-23-48.msbak',size:172265,createdAt:'2026-11-24T10:23:48Z'}];
let imported=false;
await page.setRequestInterception(true);
page.on('request',r=>{if(r.isInterceptResolutionHandled())return;const u=new URL(r.url());
 if(r.method()==='OPTIONS'&&u.pathname.includes('/settings/backups'))return r.respond({status:204,headers:cors});
 if(u.pathname==='/api/settings/backups'&&r.method()==='GET')return r.respond({status:200,contentType:'application/json',headers:cors,body:JSON.stringify({success:true,data:list})});
 if(u.pathname==='/api/settings/backups/import'||(r.method()==='POST'&&u.pathname.includes('/settings/backups')&&u.pathname.includes('import'))){imported=true;return r.respond({status:200,contentType:'application/json',headers:cors,body:JSON.stringify({success:true,data:list[0]})});}
 r.continue();});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
await page.goto('http://127.0.0.1:5178/#/settings',{waitUntil:'networkidle0'});
await page.waitForSelector('button[title="فحص النسخة"]');
const t=await page.$eval('body',e=>e.innerText);
for(const s of ['إضافة ملف نسخة','للقائمة فقط','استرجاع','فحص','حفظ','حذف'])assert(t.includes(s),'missing '+s);
assert(!t.includes('استيراد'),'old label remains');
for(const [w,f] of [[320,16],[390,16],[390,24]]){await page.setViewport({width:w,height:844,isMobile:true,hasTouch:true});await page.evaluate(f=>document.documentElement.style.fontSize=f+'px',f);
 const ov=await page.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth+2);assert(!ov,'horizontal overflow '+w+'/'+f);
 await page.$eval('ul.divide-y',e=>e.scrollIntoView({block:'center'}));await page.screenshot({path:`${OUT}/rows-${w}-${f}.png`});}
await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});await page.evaluate(()=>document.documentElement.style.fontSize='16px');
// import flow
const fs=require('node:fs');fs.writeFileSync('/tmp/x.msbak','MSBAK001'+'x'.repeat(100));
const input=await page.$('input[type=file][accept=".msbak"]');await input.uploadFile('/tmp/x.msbak');
await sleep(1500);
const t2=await page.$eval('body',e=>e.innerText);
console.log('imported',imported,'toast-text',t2.includes('البيانات لسه ما رجعتش'),'action',t2.includes('استرجاع البيانات'));
await page.screenshot({path:`${OUT}/after-import-toast.png`});
if(t2.includes('استرجاع البيانات')){await page.evaluate(()=>{[...document.querySelectorAll('[data-sonner-toast] button')].find(b=>b.textContent.includes('استرجاع البيانات'))?.click()});await sleep(800);
 const d=await page.$$('[role=dialog]');console.log('restore dialog open',d.length>0,(await page.$eval('body',e=>e.innerText)).includes('استرجاع نسخة احتياطية'));await page.screenshot({path:`${OUT}/restore-dialog-from-toast.png`});}
console.log('DONE');
}catch(e){console.log('ERR',e.message);if(browser){const ps=await browser.pages();await ps.at(-1).screenshot({path:`${OUT}/failure.png`});}process.exitCode=1}finally{if(browser)await browser.close();for(const p of children)try{process.kill(-p.pid,'SIGTERM')}catch{}}})();
