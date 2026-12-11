const {spawn}=require('node:child_process'),assert=require('node:assert/strict'),puppeteer=require('puppeteer-core');
const OUT=process.env.OUT||'/downloads/r24-proof';require('node:fs').mkdirSync(OUT,{recursive:true});
(async()=>{let browser;const children=[];const apiBase='http://127.0.0.1:4018/api';
try{for(const[cmd,args,extra]of [['node',['scripts-android/drawer-bridge-proof.mjs'],{DRAWER_UI_SERVER:'true'}],['npm',['--prefix','frontend','run','dev','--','--host','127.0.0.1','--port','5178'],{VITE_ANDROID_PERSONAL:'true',VITE_API_URL:apiBase}]]){children.push(spawn(cmd,args,{env:{...process.env,...extra},detached:true,stdio:['ignore','pipe','pipe']}));}
for(let i=0;i<120;i++){try{if((await fetch('http://127.0.0.1:5178')).ok&&(await fetch(apiBase+'/settings')).status===200)break;}catch{}await new Promise(r=>setTimeout(r,250));}
browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});const page=await browser.newPage();
await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
const cors={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'*'};
let st;const mk=d=>({state:'active',deviceId:'A1B2-C3D4-E5F6-7890-ABCD',owner:'x',expiresAt:'2026-12-01',daysLeft:d,activations:1,message:'x'});
await page.setRequestInterception(true);
page.on('request',r=>{if(r.isInterceptResolutionHandled())return;const u=new URL(r.url());
 if(u.pathname.endsWith('/license/status')){if(r.method()==='OPTIONS')return r.respond({status:204,headers:cors});return r.respond({status:200,contentType:'application/json',headers:cors,body:JSON.stringify({success:true,data:st})});}
 r.continue();});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const load=async d=>{st=mk(d);await page.goto('http://127.0.0.1:5178/#/settings',{waitUntil:'networkidle0'});await page.reload({waitUntil:'networkidle0'});await sleep(900);};
await load(8);assert(!(await page.$('[data-license-chip]')),'chip shown at 8 days');
assert(!(await page.$eval('body',e=>e.innerText.includes('الأيام المتبقية'))),'card counter back');
for(const d of [7,3,2,1]){await load(d);assert(await page.$('[data-license-chip]'),'chip missing at '+d);}
const texts={7:'باقي ٦ أيام على انتهاء اشتراكك، جدّد الآن',4:'باقي ٣ أيام على انتهاء اشتراكك، جدّد الآن',3:'باقي يومين على انتهاء اشتراكك، جدّد الآن',2:'باقي يوم واحد على انتهاء اشتراكك، جدّد الآن',1:'اشتراكك ينتهي الليلة، جدّد الآن'};
for(const d of [7,4,3,2,1]){await load(d);assert.equal((await page.$eval('[data-license-chip]',e=>e.innerText)).trim(),texts[d]);}
await load(4);
for(const [w,f] of [[320,16],[360,16],[390,16],[320,24],[390,24]]){
 await page.setViewport({width:w,height:844,isMobile:true,hasTouch:true});await page.evaluate(f=>document.documentElement.style.fontSize=f+'px',f);await sleep(300);
 const m=await page.evaluate(()=>{const R=s=>{const e=document.querySelector(s);return e&&e.getBoundingClientRect()};const h=document.querySelector('[data-mobile-header]');const chip=R('[data-license-chip]');const name=[...h.querySelectorAll('div')].find(d=>d.textContent.trim()==='FIX MANAGER');const nm=name.getBoundingClientRect();const logo=h.querySelector('img').getBoundingClientRect();const bell=h.querySelector('button,[aria-label]')&&[...h.querySelectorAll('button')].pop().getBoundingClientRect();return {chip:chip&&[chip.left,chip.right,chip.top,chip.bottom],name:[nm.left,nm.right,nm.top,nm.bottom],logo:[logo.left,logo.right,logo.top,logo.bottom],bell:[bell.left,bell.right,bell.top,bell.bottom],hdrH:h.getBoundingClientRect().height,overflowX:document.documentElement.scrollWidth>innerWidth+1,wrap:chip.height}});
 console.log(w,f,JSON.stringify(m));
 const ov=(a,b)=>a[0]<b[1]&&b[0]<a[1]&&a[2]<b[3]&&b[2]<a[3];
 assert(!m.overflowX,'overflow');assert(!ov(m.chip,m.name),'chip overlaps name');assert(!ov(m.chip,m.logo),'chip overlaps logo');assert(!ov(m.chip,m.bell),'chip overlaps bell');assert(m.chip[0]>=0&&m.chip[1]<=w,'chip off screen');assert(m.wrap<=f*3.2,'chip too tall');
 await page.screenshot({path:`${OUT}/header-${w}-${f}.png`,clip:{x:0,y:0,width:w,height:230}});}
await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});await page.evaluate(()=>document.documentElement.style.fontSize='16px');
await page.screenshot({path:OUT+'/page-390.png'});
await page.click('[data-license-chip]');await sleep(500);assert(page.url().includes('settings'),'chip does not open settings');
console.log('chip proof OK');
}finally{await browser?.close().catch(()=>{});for(const c of children){try{process.kill(-c.pid,'SIGKILL');}catch{}}}})().catch(e=>{console.error(e);process.exit(1);});
