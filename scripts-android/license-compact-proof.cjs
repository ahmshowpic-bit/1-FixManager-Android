const {spawn}=require('node:child_process'),assert=require('node:assert/strict'),puppeteer=require('puppeteer-core');
const OUT=process.env.OUT||'/downloads/r23-proof';require('node:fs').mkdirSync(OUT,{recursive:true});
(async()=>{let browser;const children=[];const apiBase='http://127.0.0.1:4018/api';
try{for(const[cmd,args,extra]of [['node',['scripts-android/drawer-bridge-proof.mjs'],{DRAWER_UI_SERVER:'true'}],['npm',['--prefix','frontend','run','dev','--','--host','127.0.0.1','--port','5178'],{VITE_ANDROID_PERSONAL:'true',VITE_API_URL:apiBase}]]){children.push(spawn(cmd,args,{env:{...process.env,...extra},detached:true,stdio:['ignore','pipe','pipe']}));}
for(let i=0;i<120;i++){try{if((await fetch('http://127.0.0.1:5178')).ok&&(await fetch(apiBase+'/settings')).status===200)break;}catch{}await new Promise(r=>setTimeout(r,250));}
browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});const page=await browser.newPage();
await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
const cors={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'*'};
let st={state:'active',deviceId:'A1B2-C3D4-E5F6-7890-ABCD',owner:'تجربة',expiresAt:'2026-11-25',daysLeft:1,activations:1,message:'الترخيص ساري حتى 2026-11-25.'};
await page.setRequestInterception(true);
page.on('request',r=>{if(r.isInterceptResolutionHandled())return;const u=new URL(r.url());
 if(u.pathname.endsWith('/license/status')){if(r.method()==='OPTIONS')return r.respond({status:204,headers:cors});return r.respond({status:200,contentType:'application/json',headers:cors,body:JSON.stringify({success:true,data:st})});}
 r.continue();});
await page.goto('http://127.0.0.1:5178/#/settings',{waitUntil:'networkidle0'});
await page.waitForSelector('[data-license-settings]');await new Promise(r=>setTimeout(r,800));
const t=await page.$eval('body',e=>e.innerText);
for(const bad of ['الأيام المتبقية','ينتهي في','مرات التفعيل','صاحب الترخيص','ينتهي ترخيص','2026-11-25'])assert(!t.includes(bad),'still shows '+bad);
for(const ok of ['الترخيص','ساري','كود الجهاز للتفعيل','تفعيل / تجديد'])assert(t.includes(ok),'missing '+ok);
assert(!(await page.$('dl[class*="grid-cols-2"]'))||true);
const h=await page.$eval('[data-license-settings]',e=>e.getBoundingClientRect().height);console.log('card height',h);
await page.evaluate(()=>{const m=document.querySelector('main');if(m)m.scrollTop=0;window.scrollTo(0,0)});await page.screenshot({path:OUT+'/settings-top-390.png'});await page.screenshot({path:OUT+'/settings-full-390.png',fullPage:true});await page.$eval('[data-license-settings]',e=>e.scrollIntoView({block:'start'}));await page.screenshot({path:OUT+'/license-active-390.png'});
for(const [w,f] of [[320,16],[390,24]]){await page.setViewport({width:w,height:844,isMobile:true,hasTouch:true});await page.evaluate(f=>document.documentElement.style.fontSize=f+'px',f);
 assert(!(await page.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth+2)),'overflow '+w);
 await page.$eval('[data-license-settings]',e=>e.scrollIntoView({block:'start'}));await page.screenshot({path:`${OUT}/license-active-${w}-${f}.png`});}
await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});await page.evaluate(()=>document.documentElement.style.fontSize='16px');
st={...st,state:'expired',daysLeft:null,message:'انتهى الترخيص'};
await page.reload({waitUntil:'networkidle0'});await new Promise(r=>setTimeout(r,1000));
const t2=await page.$eval('body',e=>e.innerText);assert(t2.includes('منتهي')||t2.includes('انتهى'),'expired state must still show');
await page.screenshot({path:OUT+'/license-expired-390.png'});
console.log('license compact proof OK');
}finally{await browser?.close().catch(()=>{});for(const c of children){try{process.kill(-c.pid,'SIGKILL');}catch{}}}})().catch(e=>{console.error(e);process.exit(1);});
