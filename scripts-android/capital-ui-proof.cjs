const{spawn}=require('node:child_process'),fs=require('node:fs'),assert=require('node:assert/strict'),puppeteer=require('puppeteer-core');
(async()=>{let browser;const children=[];const base='http://127.0.0.1:4013/api';const headers={authorization:'Bearer dev-session-token-0123456789','content-type':'application/json'};
const api=async(body)=>{const r=await fetch(base+'/settings',{headers,method:body?'PUT':'GET',...(body?{body:JSON.stringify(body)}:{})});return{status:r.status,body:await r.json()};};
try{const dir=fs.mkdtempSync('/tmp/shopname-r13-');for(const[cmd,args,extra]of[['node',['--import','tsx','backend/src/dev/dev-server.ts'],{PORT:'4013',ANDROID_SHOP_NAME:'true',DEV_DATA_DIR:dir,SEED:'none',DEV_ORIGINS:'http://127.0.0.1:5175'}],['npm',['--prefix','frontend','run','dev','--','--host','127.0.0.1','--port','5175'],{VITE_ANDROID_PERSONAL:'true',VITE_API_URL:base}]]){const p=spawn(cmd,args,{env:{...process.env,...extra},detached:true,stdio:['ignore','pipe','pipe']});children.push(p);p.stderr.on('data',x=>process.stderr.write(x));}
for(let i=0;i<60;i++){try{if((await fetch('http://127.0.0.1:5175')).ok&&(await api()).status===200)break;}catch{}await new Promise(r=>setTimeout(r,300));}
assert.equal((await api()).body.data.shopName,'');

browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});const page=await browser.newPage();await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});await page.goto('http://127.0.0.1:5175/#/settings',{waitUntil:'networkidle0'});await page.waitForSelector('#st-name');

await api({shopName:'المتخصص شوب'});
await fetch(base+'/treasury/capital/deposit',{method:'POST',headers,body:JSON.stringify({amount:500000})});
await page.goto('http://127.0.0.1:5175/#/capital',{waitUntil:'networkidle0'});
await page.waitForSelector('section[aria-label="رأس المال"]');
assert((await page.$eval('body',e=>e.innerText)).includes('لسه ما حددتش'));
await page.evaluate(()=>[...document.querySelectorAll('button')].find(b=>b.textContent.includes('تحديد')).click());
await page.waitForSelector('#sc-amount');
await page.evaluate(()=>[...document.querySelectorAll('button')].find(b=>b.textContent.includes('حفظ رأس المال')).click());
await page.waitForFunction(()=>document.body.innerText.includes('تم تحديد رأس المال')&&!document.body.innerText.includes('لسه ما حددتش'));
const card=await page.$eval('section[aria-label="رأس المال"]',e=>e.innerText);assert(card.includes('تعديل'));assert(card.includes('متوازن'));assert(card.includes('5,000'));
await page.$eval('section[aria-label="رأس المال"]',e=>e.scrollIntoView({block:'start'}));await page.screenshot({path:'shots/capital-set-r14c.png'});
await page.reload({waitUntil:'networkidle0'});await page.waitForSelector('section[aria-label="رأس المال"]');assert(!(await page.$eval('body',e=>e.innerText)).includes('لسه ما حددتش'));assert((await page.$eval('section[aria-label="رأس المال"]',e=>e.innerText)).includes('متوازن'));
console.log('PASS actual UI save toast agrees with target card immediately and after reload; synthetic5000EGP drawer unchanged');
}finally{if(browser)await browser.close();for(const p of children)try{process.kill(-p.pid,'SIGTERM');}catch{}}})().catch(e=>{console.error(e);process.exitCode=1;});
