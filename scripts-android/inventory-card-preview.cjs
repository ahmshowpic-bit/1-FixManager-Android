const {spawn}=require('node:child_process'),assert=require('node:assert/strict'),puppeteer=require('puppeteer-core');
const OUT=process.env.OUT||'/downloads/r28-preview';require('node:fs').mkdirSync(OUT,{recursive:true});
(async()=>{let browser;const children=[];const apiBase='http://127.0.0.1:4018/api';
try{for(const[cmd,args,extra]of [['node',['scripts-android/drawer-bridge-proof.mjs'],{DRAWER_UI_SERVER:'true'}],['npm',['--prefix','frontend','run','dev','--','--host','127.0.0.1','--port','5178'],{VITE_ANDROID_PERSONAL:'true',VITE_API_URL:apiBase}]]){children.push(spawn(cmd,args,{env:{...process.env,...extra},detached:true,stdio:['ignore','pipe','pipe']}));}
for(let i=0;i<120;i++){try{if((await fetch('http://127.0.0.1:5178')).ok&&(await fetch(apiBase+'/settings')).status===200)break;}catch{}await new Promise(r=>setTimeout(r,250));}
browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});const page=await browser.newPage();
const sleep=ms=>new Promise(r=>setTimeout(r,ms));const tag=process.env.TAG||'after';
const cors={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'*'};
const mk=(id,name,brand,cat,q,mn,pp,sp,cond,org,scr,fr,code,models)=>({id,name,categoryId:1,categoryName:cat,brand,internalCode:code,quantity:q,minQuantity:mn,purchasePrice:pp,sellPrice:sp,condition:cond,origin:org,screenType:scr,hasFrame:fr,notes:null,usageCount:0,createdAt:'2026-01-01',updatedAt:'2026-01-01',compatibleModels:models.map((n,i)=>({id:i+1,name:n}))});
const rows=[mk(1,'A15','SAMSUNG','شاشة',1,1,45000,60000,'new','original','OLED',true,null,['A17','A18']),mk(2,'A1K','OPPO','شاشة',4,2,30000,42000,'refurbished','commercial','LCD',false,'S-102',['A1K','A3S','A5S','A7']),mk(3,'C11','REALME','بطارية',0,2,15000,25000,'new',null,null,null,null,[]),mk(4,'HOT 10','INFINIX','سوكت شحن',12,3,2000,5000,'used','commercial',null,null,'C-77',['HOT 10'])];
await page.setRequestInterception(true);
page.on('request',r=>{if(r.isInterceptResolutionHandled())return;const u=new URL(r.url());
 if(r.method()==='OPTIONS'&&u.pathname.includes('/inventory'))return r.respond({status:204,headers:cors});
 if(u.pathname==='/api/inventory/items'&&r.method()==='GET')return r.respond({status:200,contentType:'application/json',headers:cors,body:JSON.stringify({success:true,data:rows,meta:{total:rows.length,page:1,pageSize:10}})});
 r.continue();});
for(const [w,f] of [[320,16],[390,16],[390,24]]){
 await page.setViewport({width:w,height:844,isMobile:true,hasTouch:true});
 await page.goto('http://127.0.0.1:5178/#/inventory',{waitUntil:'networkidle0'});await page.evaluate(f=>document.documentElement.style.fontSize=f+'px',f);await sleep(900);
 await page.waitForSelector('[data-item-card]');
 const m=await page.evaluate(()=>({ovx:document.documentElement.scrollWidth>innerWidth,cards:document.querySelectorAll('[data-item-card]').length,h:[...document.querySelectorAll('[data-item-card]')].map(c=>Math.round(c.getBoundingClientRect().height)),specs:document.querySelectorAll('[data-item-specs]').length}));
 console.log(tag,w,f,JSON.stringify(m));assert(!m.ovx,'overflow');
 const el=await page.$('[data-compact-inventory]');await el.screenshot({path:`${OUT}/inv-${tag}-${w}-${f}.png`});
}
console.log('preview OK');
}finally{await browser?.close().catch(()=>{});for(const c of children){try{process.kill(-c.pid,'SIGKILL');}catch{}}}})().catch(e=>{console.error(e);process.exit(1);});
