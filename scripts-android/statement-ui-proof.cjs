const {spawn}=require('node:child_process'),fs=require('node:fs'),assert=require('node:assert/strict'),puppeteer=require('puppeteer-core');
(async()=>{let browser;const children=[];const base='http://127.0.0.1:4012/api';const headers={authorization:'Bearer dev-session-token-0123456789','content-type':'application/json'};
const api=async(path,body)=>{const r=await fetch(base+path,{headers,method:body?'POST':'GET',...(body?{body:JSON.stringify(body)}:{})});const b=await r.json();assert(b.success,JSON.stringify(b));return b.data;};
try{
 const dir=fs.mkdtempSync('/tmp/stmt-r37-');
 for(const [cmd,args,extra] of [['node',['--import','tsx','backend/src/dev/dev-server.ts'],{PORT:'4012',DEV_DATA_DIR:dir,SEED:'none',DEV_ORIGINS:'http://127.0.0.1:5174'}],['npm',['--prefix','frontend','run','dev','--','--host','127.0.0.1','--port','5174'],{VITE_ANDROID_PERSONAL:'true',VITE_API_URL:base}]]){const p=spawn(cmd,args,{env:{...process.env,...extra},detached:true,stdio:['ignore','pipe','pipe']});children.push(p);p.stderr.on('data',x=>process.stderr.write(x));}
 for(let i=0;i<60;i++){try{if((await fetch('http://127.0.0.1:5174')).ok&&(await fetch(base+'/inventory/categories',{headers})).ok)break;}catch{}await new Promise(r=>setTimeout(r,300));}
 const cat=(await api('/inventory/categories'))[0].id;
 for(let i=0;i<23;i++)await api('/inventory/items',{name:String(i).padStart(2,'0')+' شاشة',brand:i%2?'OPPO':'SAMSUNG',categoryId:cat,purchasePrice:50000,sellPrice:75000,compatibleModels:i===0?['A12','A13','A14','A15','A16','A17','A18']:['A15','A16'],openingQuantity:3});
 const supplier=await api('/suppliers',{name:'احمد سيد',phone:'01012345678'});
 await api('/suppliers/'+supplier.id+'/purchases',{itemName:'شاشة Samsung A54',quantity:2,unitCost:125000,paidNow:100000});
 await api('/suppliers/'+supplier.id+'/purchases',{itemName:'بطارية iPhone 11',quantity:5,unitCost:33000,paidNow:165000});
 await api('/suppliers/'+supplier.id+'/purchases',{itemName:'شاحن Type-C أصلي',quantity:10,unitCost:20000,paidNow:0});
 browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});const page=await browser.newPage();await page.setViewport({width:360,height:800,isMobile:true,hasTouch:true,deviceScaleFactor:2});
 await page.goto('http://127.0.0.1:5174/#/suppliers',{waitUntil:'networkidle0'});await page.waitForSelector('[data-supplier-card]');
 await page.evaluate(()=>[...document.querySelectorAll('button')].find(e=>e.textContent.includes('كشف حساب')).click());await page.waitForSelector('[data-invoice-card]');await new Promise(r=>setTimeout(r,600));
 const R={};R.cards=await page.$$eval('[data-invoice-card]',e=>e.map(x=>({h:Math.round(x.getBoundingClientRect().height),w:x.scrollWidth<=x.clientWidth+1,t:x.innerText.replace(/\n/g,'|')})));
 R.tableHidden=await page.evaluate(()=>{const t=document.querySelector('table.mobile-record-table');return !t||t.offsetParent===null});
 R.overflowX=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth);
 await page.screenshot({path:'/downloads/r37-statement-360.png'});
 assert(R.cards.length===3&&R.tableHidden&&!R.overflowX&&R.cards.every(c=>c.w&&c.h<130));
 const more=await page.$$('[data-invoice-more]');R.moreCount=more.length;assert.equal(more.length,1,'delete menu only for the unpaid invoice');
 await more[0].click();await new Promise(r=>setTimeout(r,200));await page.evaluate(()=>[...document.querySelectorAll('[data-invoice-card] button')].find(b=>b.textContent.includes('حذف الفاتورة')).click());await new Promise(r=>setTimeout(r,200));
 assert(await page.evaluate(()=>[...document.querySelectorAll('button')].some(b=>b.textContent.includes('تأكيد الحذف'))),'confirm step');
 await page.setViewport({width:1100,height:800});await page.reload({waitUntil:'networkidle0'});await page.waitForSelector('[data-supplier-card]');
 await page.evaluate(()=>[...document.querySelectorAll('button')].find(e=>e.textContent.includes('كشف حساب')).click());await page.waitForSelector('[role=dialog] table');await new Promise(r=>setTimeout(r,500));
 R.wide=await page.evaluate(()=>{const d=document.querySelector('[role=dialog]');const t=d.querySelector('table');const c=d.querySelector('[data-invoice-card]');return {table:t.getBoundingClientRect().width>0,rows:t.querySelectorAll('tbody tr').length,cardsShown:c.getBoundingClientRect().width>0}});assert(R.wide.table&&!R.wide.cardsShown&&R.wide.rows===3,'table on wide screens, cards hidden '+JSON.stringify(R.wide));
 console.log('OK',JSON.stringify(R));
}catch(e){console.log('FAIL',e.stack||e)}finally{for(const p of children){try{process.kill(-p.pid)}catch{}}if(browser)await browser.close();process.exit(0)}})();
