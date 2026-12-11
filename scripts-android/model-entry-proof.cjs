const {spawn}=require('node:child_process'),fs=require('node:fs'),puppeteer=require('puppeteer-core');
(async()=>{let browser;const children=[];try{
const dir=fs.mkdtempSync('/tmp/invoice-label-');for(const [cmd,args,extra] of [['node',['--import','tsx','backend/src/dev/dev-server.ts'],{DEV_DATA_DIR:dir,SEED:'demo'}],['npm',['--prefix','frontend','run','dev','--','--host','127.0.0.1'],{VITE_ANDROID_PERSONAL:'true'}]]){const p=spawn(cmd,args,{env:{...process.env,...extra},detached:true,stdio:['ignore','pipe','pipe']});children.push(p);p.stdout.on('data',()=>{});p.stderr.on('data',()=>{});}
for(let i=0;i<40;i++){try{if((await fetch('http://127.0.0.1:5173')).ok&&(await fetch('http://127.0.0.1:4000/api/suppliers',{headers:{authorization:'Bearer dev-session-token-0123456789'}})).ok)break;}catch{}await new Promise(r=>setTimeout(r,500));}
await fetch('http://127.0.0.1:4000/api/suppliers',{method:'POST',headers:{authorization:'Bearer dev-session-token-0123456789','content-type':'application/json'},body:JSON.stringify({name:'مورد تجريبي'})});
browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});const page=await browser.newPage();await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});await page.goto('http://127.0.0.1:5173/#/inventory',{waitUntil:'networkidle0'});
await page.evaluate(()=>Array.from(document.querySelectorAll('button')).find(e=>e.innerText.includes('صنف جديد')).click());
await page.evaluate(()=>Array.from(document.querySelectorAll('button')).find(e=>e.innerText.includes('تفاصيل إضافية')).click());
await page.waitForSelector('#it-models');
await page.type('#it-models','S21');await page.click('#it-model-add');
async function focused(){if(await page.evaluate(()=>document.activeElement?.id)!=='it-models')throw Error('model focus escaped');}
await new Promise(r=>setTimeout(r,80));await focused();
await page.type('#it-models','S23');await page.keyboard.press('Enter');await new Promise(r=>setTimeout(r,80));await focused();
await page.type('#it-models','S25');await page.keyboard.press('Tab');await new Promise(r=>setTimeout(r,80));await focused();
for(const text of ['S21','موديل عربي']){await page.type('#it-models',text);await page.keyboard.press('Enter');}
const tokens=await page.evaluate(()=>Array.from(document.querySelectorAll('button[aria-label^="إزالة "]')).map(x=>x.getAttribute('aria-label')));
for(const name of ['S21','S23','S25','موديل عربي'])if(tokens.filter(x=>x==='إزالة '+name).length!==1)throw Error('token/dedupe failed '+JSON.stringify(tokens));
await page.type('#it-models','Pending model');await page.$eval('#it-models',e=>e.blur());
if(await page.$eval('#it-models',e=>e.value)!=='Pending model')throw Error('blur lost pending text');
for(const [width,height] of [[320,844],[390,520]]){
 await page.setViewport({width,height,isMobile:true,hasTouch:true});await page.$eval('#it-models',e=>e.parentElement.scrollIntoView({block:'center'}));
 await page.screenshot({path:`shots/models-r7-${width}-${height}.png`});
 const fit=await page.$eval('[role="dialog"]',e=>({w:e.scrollWidth,c:e.clientWidth}));if(fit.w>fit.c+2)throw Error('overflow');
}
// Capture, but never forward, a create attempt to prove pending text is part of the payload.
let captured=null;await page.setRequestInterception(true);page.on('request',r=>{
 if(r.method()==='POST'&&r.url().endsWith('/inventory/items')){captured=JSON.parse(r.postData());return r.respond({status:422,headers:{'access-control-allow-origin':'http://127.0.0.1:5173'},contentType:'application/json',body:JSON.stringify({success:false,error:{code:'VALIDATION_ERROR',message:'test only, not saved'}})});}
 r.continue();
});
await page.type('#it-name','صنف اختبار غير محفوظ');await page.type('#it-cost','10');await page.type('#it-sell','15');
await page.evaluate(()=>{const x=document.querySelector('[aria-label="التصنيف"] button');if(!x)throw Error('no category');x.click();});
await page.evaluate(()=>Array.from(document.querySelectorAll('[role="dialog"] footer button')).find(e=>e.innerText==='إضافة الصنف').click());
for(let i=0;i<20&&!captured;i++)await new Promise(r=>setTimeout(r,100));
if(!captured||!JSON.stringify(captured).includes('Pending model'))throw Error('pending model missing from save '+JSON.stringify(captured));
console.log('PASS pending compatible model included in intercepted payload; create request blocked, nothing saved');
console.log('PASS explicit add, Enter and Tab stay in model input, multiple models/dedupe/Arabic and pending blur preserved; no item saved.');
}finally{if(browser)await browser.close();for(const p of children)try{process.kill(-p.pid,'SIGTERM');}catch{}}})().catch(e=>{console.error(e);process.exitCode=1;});
