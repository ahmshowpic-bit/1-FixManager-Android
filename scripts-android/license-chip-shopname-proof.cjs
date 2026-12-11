const {spawn}=require('node:child_process'),assert=require('node:assert/strict'),puppeteer=require('puppeteer-core');
const OUT=process.env.OUT||'/downloads/r25-proof';require('node:fs').mkdirSync(OUT,{recursive:true});
(async()=>{let browser;const children=[];const apiBase='http://127.0.0.1:4018/api';
try{for(const[cmd,args,extra]of [['node',['scripts-android/drawer-bridge-proof.mjs'],{DRAWER_UI_SERVER:'true'}],['npm',['--prefix','frontend','run','dev','--','--host','127.0.0.1','--port','5178'],{VITE_ANDROID_PERSONAL:'true',VITE_API_URL:apiBase}]]){children.push(spawn(cmd,args,{env:{...process.env,...extra},detached:true,stdio:['ignore','pipe','pipe']}));}
for(let i=0;i<120;i++){try{if((await fetch('http://127.0.0.1:5178')).ok&&(await fetch(apiBase+'/settings')).status===200)break;}catch{}await new Promise(r=>setTimeout(r,250));}
const base=(await (await fetch(apiBase+'/settings')).json());
browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});const page=await browser.newPage();
const cors={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'*'};
let days=4;const SHOP='ورشة النور لصيانة الموبايلات';
await page.setRequestInterception(true);
page.on('request',r=>{if(r.isInterceptResolutionHandled())return;const u=new URL(r.url());
 if(u.pathname.endsWith('/license/status')){if(r.method()==='OPTIONS')return r.respond({status:204,headers:cors});return r.respond({status:200,contentType:'application/json',headers:cors,body:JSON.stringify({success:true,data:{state:'active',deviceId:'A1B2-C3D4-E5F6-7890-ABCD',owner:'x',expiresAt:'2026-12-01',daysLeft:days,activations:1,message:'x'}})});}
 if(u.pathname.endsWith('/settings')&&r.method()==='GET'){const b=JSON.parse(JSON.stringify(base));(b.data||b).shopName=SHOP;return r.respond({status:200,contentType:'application/json',headers:cors,body:JSON.stringify(b)});}
 r.continue();});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
for(const d of [4,20,1]){days=d;
for(const [w,f] of [[320,16],[360,16],[390,16],[390,24]]){
 await page.setViewport({width:w,height:844,isMobile:true,hasTouch:true});await page.goto('http://127.0.0.1:5178/#/settings',{waitUntil:'networkidle0'});await page.reload({waitUntil:'networkidle0'});await page.evaluate(f=>document.documentElement.style.fontSize=f+'px',f);await sleep(900);
 const m=await page.evaluate(()=>{const h=document.querySelector('[data-mobile-header]');const shop=h.querySelector('[data-licensed-shop]');const chip=h.querySelector('[data-license-chip]');const rc=e=>{if(!e)return null;const r=e.getBoundingClientRect();return [r.left,r.right,r.top,r.bottom]};const title=[...h.querySelectorAll('div')].find(d=>d.textContent.trim()==='FIX MANAGER');return {shopText:shop&&shop.textContent,shop:rc(shop),chip:rc(chip),title:rc(title),bell:rc([...h.querySelectorAll('button')].pop()),logo:rc(h.querySelector('img')),hdrH:h.getBoundingClientRect().height,ovx:document.documentElement.scrollWidth>innerWidth+1}});
 console.log(d,w,f,JSON.stringify(m));
 if(d!==20)assert(!m.shop&&!(await page.$eval('body',e=>e.innerText.includes('ورشة النور'))),'shop name should be hidden in final week');else assert(m.shopText&&m.shopText.includes('ورشة'),'shop name missing');assert(!m.ovx,'overflow');
 const ov=(a,b)=>a[0]<b[1]&&b[0]<a[1]&&a[2]<b[3]&&b[2]<a[3];
 if(d!==20){assert(m.chip,'chip missing');for(const k of ['title','bell','logo'])assert(!ov(m.chip,m[k]),'chip overlaps '+k);}else assert(!m.chip,'chip shown at 20 days');
 await page.screenshot({path:`${OUT}/shop-${d===20?'renewed':'warn'+d}-${w}-${f}.png`,clip:{x:0,y:0,width:w,height:200}});}}
console.log('shop-name proof OK');
}finally{await browser?.close().catch(()=>{});for(const c of children){try{process.kill(-c.pid,'SIGKILL');}catch{}}}})().catch(e=>{console.error(e);process.exit(1);});
