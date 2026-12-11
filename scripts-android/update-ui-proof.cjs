const {spawn}=require('node:child_process'),assert=require('node:assert/strict'),puppeteer=require('puppeteer-core');
const OUT=process.env.OUT||'/downloads/r32-proof';require('node:fs').mkdirSync(OUT,{recursive:true});
(async()=>{let browser;const children=[];const apiBase='http://127.0.0.1:4018/api';
try{for(const[cmd,args,extra]of [['node',['scripts-android/drawer-bridge-proof.mjs'],{DRAWER_UI_SERVER:'true'}],['npm',['--prefix','frontend','run','dev','--','--host','127.0.0.1','--port','5178'],{VITE_ANDROID_PERSONAL:'true',VITE_API_URL:apiBase}]])children.push(spawn(cmd,args,{env:{...process.env,...extra},detached:true,stdio:['ignore','pipe','pipe']}));
for(let i=0;i<120;i++){try{if((await fetch('http://127.0.0.1:5178')).ok&&(await fetch(apiBase+'/settings')).status===200)break;}catch{}await new Promise(r=>setTimeout(r,250));}
browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});const page=await browser.newPage();
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const cors={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'*'};
const W=process.env.W?+process.env.W:360;
await page.setViewport({width:W,height:780,isMobile:true,hasTouch:true,deviceScaleFactor:2});
await page.evaluateOnNewDocument(()=>{
 const cap={};Object.defineProperty(cap,'isNativePlatform',{get:()=>()=>true,set(){}});Object.defineProperty(window,'Capacitor',{value:cap,writable:true,configurable:true});
 const sha='a'.repeat(64);const mf=JSON.parse(sessionStorage.getItem('upd')||'{"vc":52,"cur":51}');window.__U={calls:[]};
 window.__FM_UPDATE__={
  current:async()=>({versionCode:mf.cur,versionName:'1.0.50'}),
  manifest:async()=>{if(mf.offline)throw new Error('x');return {text:JSON.stringify({versionCode:mf.vc,versionName:'1.0.51',apkUrl:'https://ahmshowpic-bit.github.io/store/FixManager-R38-signed.apk',sha256:sha,sizeBytes:30408704,notes:['إصلاح إشعار الرفع','كروت كشف حساب المورد','تحسينات في النسخ الاحتياطي']})}},
  download:async(d)=>{window.__U.calls.push('download');for(const p of [10,40,64]){window.__U.fire&&window.__U.fire(p);await new Promise(r=>setTimeout(r,200));}return {ok:true}},
  cancel:async()=>{},canInstall:async()=>({allowed:!!window.__U.allowed}),openInstallSettings:async()=>{window.__U.calls.push('settings')},
  install:async()=>{window.__U.calls.push('install');return window.__U.allowed?{started:true}:{needsPermission:true}},
  addListener:async(e,fn)=>{window.__U.fire=(p)=>fn({percent:p,sent:p,total:100});return {remove:async()=>{}}}};
});
const shot=async n=>{await page.screenshot({path:`/downloads/r38-proof/${n}.png`})};require('node:fs').mkdirSync('/downloads/r38-proof',{recursive:true});
await page.goto('http://127.0.0.1:5178/#/',{waitUntil:'load'});
await page.waitForSelector('[data-update-gate]',{timeout:15000});await sleep(300);const R={};
R.prompt=await page.$eval('[data-update-gate]',e=>e.innerText.replace(/\n/g,'|'));assert(/تحديث مطلوب/.test(R.prompt)&&/إصلاح إشعار الرفع/.test(R.prompt)&&/تحديث الآن/.test(R.prompt)&&!/لاحقًا/.test(R.prompt),'mandatory prompt, no later button');await shot('update-1-prompt');
R.blocks=await page.evaluate(()=>{const g=document.querySelector('[data-update-gate]').getBoundingClientRect();return g.width>=innerWidth-1&&g.height>=innerHeight-1});assert(R.blocks,'gate covers the whole screen');
await page.click('[data-update-start]');await sleep(350);await shot('update-2-downloading');
await page.waitForFunction(()=>window.__U.calls.includes('install'),{timeout:5000});await sleep(300);
R.perm=await page.$eval('[data-update-gate]',e=>e.innerText.replace(/\n/g,'|'));assert(/أول مرة فقط/.test(R.perm),'permission step first time');await shot('update-3-permission');
await page.evaluate(()=>{window.__U.allowed=true});await page.click('[data-update-permission]');await sleep(200);
await page.evaluate(()=>{Object.defineProperty(document,'visibilityState',{value:'visible',configurable:true});document.dispatchEvent(new Event('visibilitychange'))});await sleep(500);
R.inst=await page.$eval('[data-update-gate]',e=>e.innerText.replace(/\n/g,'|'));assert(/اضغط "تحديث" في شاشة أندرويد/.test(R.inst),'installing step after allowing '+R.inst);await shot('update-4-installing');
R.calls=await page.evaluate(()=>window.__U.calls);
// no update (same version) and offline never block
await page.evaluate(()=>sessionStorage.setItem('upd',JSON.stringify({vc:51,cur:51})));await page.reload({waitUntil:'load'});await sleep(1500);assert(!(await page.$('[data-update-gate]')),'no gate when up to date');
await page.evaluate(()=>sessionStorage.setItem('upd',JSON.stringify({vc:52,cur:51,offline:true})));await page.reload({waitUntil:'load'});await sleep(1500);assert(!(await page.$('[data-update-gate]')),'no gate when the site is unreachable');
console.log('OK',JSON.stringify(R));
}catch(e){console.log('FAIL',e.stack||e)}finally{for(const p of children){try{process.kill(-p.pid)}catch{}}if(browser)await browser.close();process.exit(0)}})();
