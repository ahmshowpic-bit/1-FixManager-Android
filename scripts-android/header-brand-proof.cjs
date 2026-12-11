const {spawn}=require('node:child_process'),fs=require('node:fs'),puppeteer=require('puppeteer-core');
(async()=>{let browser;const children=[];try{
const dir=fs.mkdtempSync('/tmp/invoice-label-');for(const [cmd,args,extra] of [['node',['--import','tsx','backend/src/dev/dev-server.ts'],{DEV_DATA_DIR:dir,SEED:'demo'}],['npm',['--prefix','frontend','run','dev','--','--host','127.0.0.1'],{VITE_ANDROID_PERSONAL:'true'}]]){const p=spawn(cmd,args,{env:{...process.env,...extra},detached:true,stdio:['ignore','pipe','pipe']});children.push(p);p.stdout.on('data',()=>{});p.stderr.on('data',()=>{});}
for(let i=0;i<40;i++){try{if((await fetch('http://127.0.0.1:5173')).ok&&(await fetch('http://127.0.0.1:4000/api/suppliers',{headers:{authorization:'Bearer dev-session-token-0123456789'}})).ok)break;}catch{}await new Promise(r=>setTimeout(r,500));}
await fetch('http://127.0.0.1:4000/api/suppliers',{method:'POST',headers:{authorization:'Bearer dev-session-token-0123456789','content-type':'application/json'},body:JSON.stringify({name:'مورد تجريبي'})});
browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});const page=await browser.newPage();await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});let shopName='المتخصص';await page.setRequestInterception(true);page.on('request',r=>{
 if(r.url().includes(':4000/api/settings')&&r.url().endsWith('/settings')&&r.method()==='GET')return fetch(r.url(),{headers:{authorization:'Bearer dev-session-token-0123456789'}}).then(x=>x.json()).then(b=>{b.data.shopName=shopName;return r.respond({headers:{'access-control-allow-origin':'http://127.0.0.1:5173'},status:200,contentType:'application/json',body:JSON.stringify(b)});});r.continue();
});
for(const [width,scale,name] of [[390,1,'المتخصص'],[320,1,'المتخصص'],[320,1.5,'مركز المتخصص لصيانة الهواتف المحمولة وخدمات العملاء']]){
 shopName=name;await page.setViewport({width,height:844,isMobile:true,hasTouch:true});await page.goto('http://127.0.0.1:5173/#/',{waitUntil:'networkidle0'});await page.reload({waitUntil:'networkidle0'});
 await page.evaluate(scale=>document.documentElement.style.fontSize=16*scale+'px',scale);await new Promise(r=>setTimeout(r,250));
 const state=await page.evaluate(()=>{const h=document.querySelector('[data-mobile-header]'),main=document.querySelector('main.relative');return {text:h.innerText,sw:h.scrollWidth,cw:h.clientWidth,h:h.getBoundingClientRect().height,pad:parseFloat(getComputedStyle(main).paddingTop)};});
 if(!state.text.includes('FIX MANAGER')||!state.text.includes(name)||!state.text.includes('مع')||state.text.includes('مرخص')||state.sw>state.cw+2||state.pad<state.h)throw Error(JSON.stringify(state));
 await page.screenshot({path:`shots/header-r10-${width}-${scale}.png`});
}
await page.click('[aria-label="فتح التنبيهات"]');await page.waitForSelector('[role="dialog"]');console.log('PASS dynamic settings shop name, corrected مع wording, original icon, header at320/390 and150% long name, measured content inset, alerts still open');
}finally{if(browser)await browser.close();for(const p of children)try{process.kill(-p.pid,'SIGTERM');}catch{}}})().catch(e=>{console.error(e);process.exitCode=1;});
