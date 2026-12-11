const {spawn}=require('node:child_process');const fs=require('node:fs');const puppeteer=require('puppeteer-core');
(async()=>{const children=[];let browser;try{
const dir=fs.mkdtempSync('/tmp/fixmanager-ux-');
const start=(cmd,args,env={})=>{const p=spawn(cmd,args,{detached:true,env:{...process.env,...env},stdio:['ignore','pipe','pipe']});children.push(p);p.stdout.on('data',()=>{});p.stderr.on('data',d=>console.error(String(d).slice(0,200)));return p;};
start('node',['--import','tsx','backend/src/dev/dev-server.ts'],{DEV_DATA_DIR:dir,SEED:'demo'});start('npm',['--prefix','frontend','run','dev','--','--host','127.0.0.1'],{VITE_ANDROID_PERSONAL:'true'});
for(let n=0;n<40;n++){try{if((await fetch('http://127.0.0.1:5173')).ok&&(await fetch('http://127.0.0.1:4000/api/settings',{headers:{authorization:'Bearer dev-session-token-0123456789'}})).ok)break;}catch{}await new Promise(r=>setTimeout(r,500));}
browser=await puppeteer.launch({executablePath:process.env.CHROME||'/usr/bin/google-chrome',args:['--no-sandbox','--disable-dev-shm-usage'],headless:true});const page=await browser.newPage();page.on('pageerror',e=>console.error('PAGE',e.message));await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});await page.setRequestInterception(true);page.on('request',r=>{if(r.url().endsWith('/settings/backups'))r.respond({status:200,contentType:'application/json',body:JSON.stringify({success:true,data:[]})});else r.continue();});await page.goto('http://127.0.0.1:5173/#/settings',{waitUntil:'networkidle0'});
const click=async(text)=>{const ok=await page.evaluate(t=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===t);if(b){b.click();return true;}return false;},text);if(!ok)throw Error('button missing '+text);};
const wait=()=>new Promise(r=>setTimeout(r,900));
await page.waitForFunction(()=>document.body.innerText.includes('تفعيل القفل'),{timeout:20000}).catch(async e=>{console.log(await page.evaluate(()=>document.body.innerText));throw e;});await click('تفعيل القفل');await page.waitForSelector('#pin-new');
await page.type('#pin-new','١٢٣٤');await page.type('#pin-conf','1234');
if(await page.$eval('#pin-new',e=>e.value)!=='1234')throw Error('Arabic digit input failed');
await page.$eval('#pin-new',e=>e.scrollIntoView({block:'center'}));await page.screenshot({path:'shots/ux-manager-form.png'});await click('حفظ الرمز');await wait();
if(!(await page.evaluate(()=>document.body.innerText.includes('احفظ مفتاح الاسترجاع الآن'))))throw Error('manager PIN save failed');
if(await page.$('input[aria-label="اسم الفني"]'))throw Error('staff setup visible in personal edition');
for(const width of [320,360,390]){await page.setViewport({width,height:844,isMobile:true,hasTouch:true});for(const route of ['/settings','/inventory','/repairs','/customers','/suppliers','/capital','/profits','/reports']){await page.goto('http://127.0.0.1:5173/#'+route,{waitUntil:'networkidle0'});const bad=await page.evaluate(()=>{const m=document.querySelector('main');return m.scrollWidth>m.clientWidth+2;});if(bad){console.log(await page.evaluate(()=>[...document.querySelector('main').querySelectorAll('*')].filter(x=>x.getBoundingClientRect().width>innerWidth-20).map(x=>({tag:x.tagName,cls:x.className,w:x.getBoundingClientRect().width})).slice(0,20)));throw Error('page overflow '+route+' at '+width);}}}
await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});await page.goto('http://127.0.0.1:5173/#/inventory',{waitUntil:'networkidle0'});await page.$eval('.mobile-record-table',e=>e.scrollIntoView({block:'start'}));await page.evaluate(()=>document.querySelectorAll('[data-sonner-toaster]').forEach(e=>e.remove()));await page.screenshot({path:'shots/ux-inventory-cards.png'});
await page.goto('http://127.0.0.1:5173/#/reports',{waitUntil:'networkidle0'});if(await page.evaluate(()=>[...document.querySelectorAll('button')].some(b=>/تصدير Excel|^طباعة$/.test(b.textContent))))throw Error('removed actions visible');
await page.goto('http://127.0.0.1:5173/#/settings',{waitUntil:'networkidle0'});await click('تغيير الرمز');await page.$eval('#pin-new',e=>e.scrollIntoView({block:'center'}));await page.screenshot({path:'shots/ux-manager-form.png'});
await page.reload({waitUntil:'networkidle0'});await page.waitForSelector('[aria-label="قفل البرنامج"]',{timeout:15000});
if(await page.$('nav[aria-label="التنقل السفلي"]'))throw Error('private nav visible while locked');
for(const digit of ['9','9','9','9'])await page.evaluate(k=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===k).click(),digit);
await page.waitForFunction(()=>document.body.innerText.includes('الرمز غير صحيح'));
for(const digit of ['1','2','3','4'])await page.evaluate(k=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===k).click(),digit);
await page.waitForSelector('nav[aria-label="التنقل السفلي"]',{timeout:15000});console.log('PASS cold reload shows PIN lock, wrong PIN rejected, correct PIN opens shell');
console.log('PASS personal mobile PIN save and Arabic digits, no staff form, no page overflow at 320/360/390');
}finally{if(browser)await browser.close();for(const p of children){try{process.kill(-p.pid,'SIGTERM');}catch{}}}})().catch(e=>{console.error(e);process.exitCode=1;});
