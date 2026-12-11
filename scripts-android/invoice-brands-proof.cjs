const {spawn}=require('node:child_process'),fs=require('node:fs'),puppeteer=require('puppeteer-core');
(async()=>{let browser;const children=[];try{
const dir=fs.mkdtempSync('/tmp/invoice-label-');for(const [cmd,args,extra] of [['node',['--import','tsx','backend/src/dev/dev-server.ts'],{DEV_DATA_DIR:dir,SEED:'demo'}],['npm',['--prefix','frontend','run','dev','--','--host','127.0.0.1'],{VITE_ANDROID_PERSONAL:'true'}]]){const p=spawn(cmd,args,{env:{...process.env,...extra},detached:true,stdio:['ignore','pipe','pipe']});children.push(p);p.stdout.on('data',()=>{});p.stderr.on('data',()=>{});}
for(let i=0;i<40;i++){try{if((await fetch('http://127.0.0.1:5173')).ok&&(await fetch('http://127.0.0.1:4000/api/suppliers',{headers:{authorization:'Bearer dev-session-token-0123456789'}})).ok)break;}catch{}await new Promise(r=>setTimeout(r,500));}
await fetch('http://127.0.0.1:4000/api/suppliers',{method:'POST',headers:{authorization:'Bearer dev-session-token-0123456789','content-type':'application/json'},body:JSON.stringify({name:'مورد تجريبي'})});
browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});const page=await browser.newPage();await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});await page.goto('http://127.0.0.1:5173/#/suppliers',{waitUntil:'networkidle0'});
await page.waitForSelector('button[aria-label^="تسجيل فاتورة شراء"]');await page.click('button[aria-label^="تسجيل فاتورة شراء"]');await page.waitForSelector('[role="combobox"]');await page.focus('[role="combobox"]');await new Promise(r=>setTimeout(r,900));
console.log((await page.evaluate(()=>document.querySelector('[role="dialog"]').innerText)).slice(0,1500));
await page.type('[role="combobox"]','قطعة تجربة واجهة');await new Promise(r=>setTimeout(r,650));
await page.evaluate(()=>{const x=Array.from(document.querySelectorAll('[role="option"]')).find(e=>e.innerText.includes('كصنف جديد'));if(!x)throw Error('new item missing');x.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true}));});
await page.waitForSelector('#invoice-brand-1');await page.click('#invoice-brand-1');await page.waitForSelector('[data-brand-option="Samsung"]');
for(const width of [320,390]){
 await page.setViewport({width,height:844,isMobile:true,hasTouch:true});
 await page.$eval('#invoice-brand-1',e=>e.parentElement.scrollIntoView({block:'start'}));
 const fit=await page.$eval('[role="dialog"]',e=>({w:e.scrollWidth,c:e.clientWidth}));if(fit.w>fit.c+2)throw Error('overflow '+JSON.stringify(fit));
 await page.screenshot({path:`shots/invoice-brands-r6-${width}.png`});
}
await page.type('#invoice-brand-1-search','سامسونج');await page.waitForSelector('[data-brand-option="Samsung"]');await page.click('[data-brand-option="Samsung"]');
if(!(await page.$eval('#invoice-brand-1',e=>e.innerText)).includes('Samsung'))throw Error('selection failed');
await page.click('#invoice-brand-1');await page.type('#invoice-brand-1-search','شركة خاصة للتجربة');await page.click('[data-add-brand]');
if(!(await page.$eval('#invoice-brand-1',e=>e.innerText)).includes('شركة خاصة للتجربة'))throw Error('custom selection failed');
await page.click('#invoice-brand-1');await page.waitForSelector('[data-brand-option="شركة خاصة للتجربة"]');
console.log('PASS existing catalog ready, Arabic search, choice + custom value preserved, 320/390 invoice dialog; draft only, no invoice saved');
}finally{if(browser)await browser.close();for(const p of children)try{process.kill(-p.pid,'SIGTERM');}catch{}}})().catch(e=>{console.error(e);process.exitCode=1;});
