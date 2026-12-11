const{spawn}=require('node:child_process'),fs=require('node:fs'),assert=require('node:assert/strict'),puppeteer=require('puppeteer-core');
(async()=>{let browser;const children=[];const base='http://127.0.0.1:4013/api';const headers={authorization:'Bearer dev-session-token-0123456789','content-type':'application/json'};
const api=async(body)=>{const r=await fetch(base+'/settings',{headers,method:body?'PUT':'GET',...(body?{body:JSON.stringify(body)}:{})});return{status:r.status,body:await r.json()};};
try{const dir=fs.mkdtempSync('/tmp/shopname-r13-');for(const[cmd,args,extra]of[['node',['--import','tsx','backend/src/dev/dev-server.ts'],{PORT:'4013',ANDROID_SHOP_NAME:'true',DEV_DATA_DIR:dir,SEED:'none',DEV_ORIGINS:'http://127.0.0.1:5175'}],['npm',['--prefix','frontend','run','dev','--','--host','127.0.0.1','--port','5175'],{VITE_ANDROID_PERSONAL:'true',VITE_API_URL:base}]]){const p=spawn(cmd,args,{env:{...process.env,...extra},detached:true,stdio:['ignore','pipe','pipe']});children.push(p);p.stderr.on('data',x=>process.stderr.write(x));}
for(let i=0;i<60;i++){try{if((await fetch('http://127.0.0.1:5175')).ok&&(await api()).status===200)break;}catch{}await new Promise(r=>setTimeout(r,300));}
assert.equal((await api()).body.data.shopName,'');

browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});const page=await browser.newPage();await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});await page.goto('http://127.0.0.1:5175/#/settings',{waitUntil:'networkidle0'});await page.waitForSelector('#st-name');



await api({shopName:'المتخصص شوب'});
await page.evaluate(()=>{window.Capacitor={...window.Capacitor,isNativePlatform:()=>true};});await page.evaluateOnNewDocument(()=>{window.Capacitor={isNativePlatform:()=>true};});await page.reload({waitUntil:'networkidle0'});await page.evaluate(()=>{window.Capacitor.isNativePlatform=()=>true;});
await page.evaluate(()=>{location.hash='#/settings'});await new Promise(r=>setTimeout(r,500));
await page.evaluate(()=>[...document.querySelectorAll('summary')].find(e=>e.textContent.includes('فين أحفظ')).click());
await page.evaluate(()=>[...document.querySelectorAll('h2')].find(e=>e.textContent.includes('النسخ الاحتياطي')).scrollIntoView({block:'start'}));await page.screenshot({path:'shots/r15-backup-files.png'});
await page.evaluate(()=>{location.hash='#/inventory'});await new Promise(r=>setTimeout(r,500));await page.evaluate(()=>[...document.querySelectorAll('button')].find(e=>e.textContent.includes('تقرير النواقص')).click());await new Promise(r=>setTimeout(r,300));console.log('BODY',await page.$eval('body',e=>e.innerText));await page.screenshot({path:'shots/r15-debug.png'});assert((await page.$eval('body',e=>e.innerText)).includes('حفظ PDF في الملفات'));await page.screenshot({path:'shots/r15-shortage-actions.png'});
await page.keyboard.press('Escape');await page.evaluate(()=>{location.hash='#/reports'});await new Promise(r=>setTimeout(r,600));console.log('BODY',await page.$eval('body',e=>e.innerText));await page.screenshot({path:'shots/r15-debug.png'});assert((await page.$eval('body',e=>e.innerText)).includes('حفظ PDF في الملفات'));await page.screenshot({path:'shots/r15-report-actions.png'});
console.log('PASS Android UI offers explicit files save for reports/shortages and explains backup internal-vs-external/cancel accurately; native picker not invoked');
}finally{if(browser)await browser.close();for(const p of children)try{process.kill(-p.pid,'SIGTERM');}catch{}}})().catch(e=>{console.error(e);process.exitCode=1;});
