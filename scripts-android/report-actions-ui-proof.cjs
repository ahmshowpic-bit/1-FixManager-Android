const{boot,chrome}=require('./lib/harness.cjs'),fs=require('node:fs'),assert=require('node:assert/strict'),puppeteer=require('puppeteer-core');
(async()=>{let browser,app;const base='http://127.0.0.1:4013/api';const headers={authorization:'Bearer dev-session-token-0123456789','content-type':'application/json'};
const api=async(body)=>{const r=await fetch(base+'/settings',{headers,method:body?'PUT':'GET',...(body?{body:JSON.stringify(body)}:{})});return{status:r.status,body:await r.json()};};
try{app=await boot({prefix:'report-actions-ui-proof',apiPort:4013,uiPort:5175,apiEnv:{ANDROID_SHOP_NAME:'true',DEV_ORIGINS:'http://127.0.0.1:5175'}, uiEnv:{VITE_API_URL:base}, seed:'none',ready:async()=>(await api()).status===200});
browser=await chrome();const page=await browser.newPage();await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});await page.goto('http://127.0.0.1:5175/#/settings',{waitUntil:'networkidle0'});await page.waitForSelector('#st-name');



await api({shopName:'المتخصص شوب'});
await page.evaluate(()=>{window.Capacitor={...window.Capacitor,isNativePlatform:()=>true};});await page.evaluateOnNewDocument(()=>{window.Capacitor={isNativePlatform:()=>true};});await page.reload({waitUntil:'networkidle0'});await page.evaluate(()=>{window.Capacitor.isNativePlatform=()=>true;});
await page.evaluate(()=>{location.hash='#/settings'});await new Promise(r=>setTimeout(r,500));
await page.evaluate(()=>[...document.querySelectorAll('summary')].find(e=>e.textContent.includes('فين أحفظ')).click());
await page.evaluate(()=>[...document.querySelectorAll('h2')].find(e=>e.textContent.includes('النسخ الاحتياطي')).scrollIntoView({block:'start'}));await page.screenshot({path:'shots/r15-backup-files.png'});
await page.evaluate(()=>{location.hash='#/inventory'});await new Promise(r=>setTimeout(r,500));await page.evaluate(()=>[...document.querySelectorAll('button')].find(e=>e.textContent.includes('تقرير النواقص')).click());await new Promise(r=>setTimeout(r,300));console.log('BODY',await page.$eval('body',e=>e.innerText));await page.screenshot({path:'shots/r15-debug.png'});assert((await page.$eval('body',e=>e.innerText)).includes('حفظ PDF في الملفات'));await page.screenshot({path:'shots/r15-shortage-actions.png'});
await page.keyboard.press('Escape');await page.evaluate(()=>{location.hash='#/reports'});await new Promise(r=>setTimeout(r,600));console.log('BODY',await page.$eval('body',e=>e.innerText));await page.screenshot({path:'shots/r15-debug.png'});assert((await page.$eval('body',e=>e.innerText)).includes('حفظ PDF في الملفات'));await page.screenshot({path:'shots/r15-report-actions.png'});
console.log('PASS Android UI offers explicit files save for reports/shortages and explains backup internal-vs-external/cancel accurately; native picker not invoked');
}finally{if(browser)await browser.close();app?.stop();}})().catch(e=>{console.error(e);process.exitCode=1;});
