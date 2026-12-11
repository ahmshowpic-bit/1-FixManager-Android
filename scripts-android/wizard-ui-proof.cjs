// Visual + behaviour proof of the R33 wizards (synthetic data, desktop Chrome, mobile viewport; a smaller viewport height stands in for the keyboard).
const {spawn}=require('node:child_process'),assert=require('node:assert/strict'),puppeteer=require('puppeteer-core');
const OUT=process.env.OUT||'/downloads/r33-proof';require('node:fs').mkdirSync(OUT,{recursive:true});
const only=process.env.ONLY||'';
(async()=>{let browser;const children=[];const apiBase='http://127.0.0.1:4018/api';const R={};
try{for(const[cmd,args,extra]of [['node',['scripts-android/drawer-bridge-proof.mjs'],{DRAWER_UI_SERVER:'true'}],['npm',['--prefix','frontend','run','dev','--','--host','127.0.0.1','--port','5178'],{VITE_ANDROID_PERSONAL:'true',VITE_API_URL:apiBase}]])children.push(spawn(cmd,args,{env:{...process.env,...extra},detached:true,stdio:['ignore','pipe','pipe']}));
for(let i=0;i<160;i++){try{if((await fetch('http://127.0.0.1:5178')).ok&&(await fetch(apiBase+'/settings')).status===200)break;}catch{}await new Promise(r=>setTimeout(r,250));}
browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
const page=await browser.newPage();const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const errs=[];page.on('pageerror',e=>errs.push(String(e)));
const W=390,FULL=844,KB=520;
await page.setViewport({width:W,height:FULL,isMobile:true,hasTouch:true,deviceScaleFactor:2});
const shot=async n=>{await sleep(450);await page.screenshot({path:`${OUT}/${n}.png`});};
const txt=()=>page.evaluate(()=>document.querySelector('[data-wizard]')?.innerText||'');
const count=()=>page.evaluate(()=>document.querySelector('[data-wizard-count]')?.textContent||'');
const btn=async t=>{const ok=await page.evaluate(t=>{const b=[...document.querySelectorAll('[data-wizard] button')].find(b=>b.textContent.trim().includes(t));if(b&&!b.disabled){b.click();return true}return false},t);await sleep(350);return ok;};
const kb=async on=>{await page.setViewport({width:W,height:on?KB:FULL,isMobile:true,hasTouch:true,deviceScaleFactor:2});await sleep(400);};
const typeIn=async(sel,v)=>{await page.click(sel,{clickCount:3}).catch(()=>{});await page.type(sel,v);};
const active=()=>page.evaluate(()=>({id:document.activeElement?.id,tag:document.activeElement?.tagName,hint:document.activeElement?.getAttribute('enterkeyhint')}));
const visibleActive=()=>page.evaluate(()=>{const a=document.activeElement;if(!a)return null;const r=a.getBoundingClientRect(),f=document.querySelector('[data-wizard] footer').getBoundingClientRect(),p=document.querySelector('[data-wizard-pinned]')?.getBoundingClientRect();const limit=Math.min(f.top,p?p.top:1e9);return {top:r.top,bottom:r.bottom,limit,inView:r.top>=0&&r.bottom<=limit+1};});
await page.goto('http://127.0.0.1:5178/#/repairs',{waitUntil:'load',timeout:60000});await sleep(2500);

if(!only||only==='intake'||only==='intake+details'){
 await page.keyboard.press('F3');await sleep(900);
 assert(await page.$('[data-wizard]'),'intake wizard opens');R.count0=await count();assert(/1 من 6/.test(R.count0));
 assert.equal((await active()).id,'nr-phone','phone field focused first');
 await shot('intake-1-phone');
 await kb(true);R.kb1=await visibleActive();assert(R.kb1.inView,'phone field above keyboard');await shot('intake-1-phone-kb');
 R.compactHeader=await page.evaluate(()=>document.querySelector('[data-wizard] header').getBoundingClientRect().height);
 await page.type('#nr-phone','01012345678');
 await page.keyboard.press('Enter');await sleep(500);
 R.s2=await count();assert(/2 من 6/.test(R.s2),'Enter on last field goes to next step '+R.s2);
 assert.equal((await active()).id,'nr-name','name focused');
 // required name
 await btn('التالي');R.stay=await count();assert(/2 من 6/.test(R.stay),'blocked without a name');
 await shot('intake-2-name-error');
 await page.type('#nr-name','مصطفى حسن');await page.keyboard.press('Enter');await sleep(500);
 assert(/3 من 6/.test(await count()));assert.equal((await active()).id,'nr-model');
 await page.type('#nr-model','Samsung A54');await page.keyboard.press('Enter');await sleep(500);
 assert(/4 من 6/.test(await count()));R.hint4=(await active());
 await kb(false);await shot('intake-4-problem');
 await page.evaluate(()=>[...document.querySelectorAll('[data-wizard] button')].find(b=>b.textContent.trim()==='شاشة').click());await sleep(200);
 await page.evaluate(()=>[...document.querySelectorAll('[data-wizard] button')].find(b=>b.textContent.trim()==='بطارية').click());await sleep(200);
 await kb(true);await page.focus('#nr-problem');await sleep(500);R.kb4=await visibleActive();assert(R.kb4.inView,'problem field above keyboard');await shot('intake-4-problem-kb');
 await kb(false);await page.keyboard.press('Enter');await sleep(500);
 assert(/5 من 6/.test(await count()),'deposit step');assert(await page.$('#nr-deposit'),'deposit field');await shot('intake-5-deposit');await page.type('#nr-deposit','200');await page.keyboard.press('Enter');await sleep(500);
 assert(/6 من 6/.test(await count()),'step 6');R.review=await txt();assert(/مصطفى حسن/.test(R.review)&&/Samsung A54/.test(R.review)&&/شاشة \+ بطارية/.test(R.review)&&/العربون/.test(R.review),'review shows deposit');
 await shot('intake-6-review');
 // back button (browser history) goes to the previous step
 await page.goBack();await sleep(500);R.afterBack=await count();assert(/5 من 6/.test(R.afterBack),'hardware back = previous step '+R.afterBack);
 await btn('التالي');await sleep(300);
 assert(await btn('حفظ العملية'),'save');await sleep(1800);
 assert(!(await page.$('[data-wizard]')),'wizard closed after save');
 R.created=await (await fetch(apiBase+'/repairs')).text();R.depositSaved=/20000/.test(R.created);assert(R.depositSaved,'deposit 200 saved as payment 20000 piastres: '+R.created.slice(0,300));
 R.listHas=await page.evaluate(()=>/مصطفى حسن/.test(document.body.innerText));assert(R.listHas,'repair saved and listed');
 // history is clean: back after closing leaves the page (no stray wizard entries)
 R.histLen=await page.evaluate(()=>history.length);
}

if(!only||only==='item'){
 await page.goto('http://127.0.0.1:5178/#/inventory',{waitUntil:'load'});await page.reload({waitUntil:'load'});await sleep(2000);
 await page.keyboard.press('F4');await sleep(900);
 assert(await page.$('[data-wizard]'),'item wizard opens');assert(/1 من 5/.test(await count()));
 R.itemS1=await txt();await shot('item-1-category');
 assert.equal(await btn('التالي'),false,'next blocked without category');
 await page.evaluate(()=>{const b=[...document.querySelectorAll('[data-wizard] button')].find(b=>/شاشات|شاشة/.test(b.textContent));b&&b.click()});await sleep(300);
 assert(await btn('التالي'),'next after category');
 assert(/2 من 5/.test(await count()));await shot('item-2-name');
 await btn('التالي');assert(/2 من 5/.test(await count()),'name required');await shot('item-2-name-error');
 await page.type('#it-name','Honor X6A');await kb(true);R.itK=await visibleActive();assert(R.itK.inView,'item name above keyboard');await shot('item-2-name-kb');await kb(false);
 await btn('التالي');assert(/3 من 5/.test(await count()),'step 3');
 await btn('التالي');assert(/3 من 5/.test(await count()),'prices required');await shot('item-3-prices-error');
 await typeIn('#it-cost','100');await kb(true);
 R.itPin=await page.evaluate(()=>!!document.querySelector('[data-wizard-pinned]')&&document.querySelector('[data-wizard-pinned]').innerText);
 await page.focus('#it-sell');await sleep(400);R.itSell=await visibleActive();assert(R.itSell.inView,'sell field above keyboard');await shot('item-3-prices-kb');
 await page.evaluate(()=>[...document.querySelectorAll('[data-wizard-pinned] button')].find(b=>b.textContent.includes('30'))?.click());await sleep(300);await shot('item-3-margin');
 await kb(false);R.itMargin=await page.evaluate(()=>document.querySelector('[data-item-margin]')?.innerText);
 await btn('التالي');assert(/4 من 5/.test(await count()),'step 4');await shot('item-4-extras');
 await btn('تخطي');assert(/5 من 5/.test(await count()),'skip to review');R.itRev=await txt();assert(/Honor X6A/.test(R.itRev));await shot('item-5-review');
 assert(await btn('إضافة الصنف'));await sleep(1800);assert(!(await page.$('[data-wizard]')),'closed');
 assert(await page.evaluate(()=>/Honor X6A/.test(document.body.innerText)),'item listed');
}

if(!only||only==='quick'){
 await page.goto('http://127.0.0.1:5178/#/repairs',{waitUntil:'load'});await page.reload({waitUntil:'load'});await sleep(2000);
 await page.keyboard.press('F2');await sleep(900);
 assert(await page.$('[data-wizard]'),'quick wizard opens');assert(/1 من 4/.test(await count()),'4 steps '+await count());
 await shot('quick-1-part');
 await page.type('#qk-model','Samsung A54');await page.keyboard.press('Enter');await sleep(400);
 await page.type('#qk-work','تغيير سوكت');await page.keyboard.press('Enter');await sleep(500);
 assert(/2 من 4/.test(await count()),'step 2 '+await count());
 R.qPaidEmpty=await page.evaluate(()=>document.querySelector('#qk-paid').value);assert.equal(R.qPaidEmpty,'','paid empty by default');
 R.qPressed=await page.evaluate(()=>[...document.querySelectorAll('[data-paid-full][aria-pressed="true"],[data-paid-none][aria-pressed="true"]')].length);assert.equal(R.qPressed,0,'no chip preselected');
 await shot('quick-2-empty');
 assert.equal(await btn('التالي'),false,'blocked with nothing');
 await typeIn('#qk-price','500');
 assert.equal(await btn('التالي'),false,'blocked until paid chosen');
 R.qBar0=await page.evaluate(()=>document.querySelector('[data-quick-remaining]').innerText);assert(/اختر/.test(R.qBar0));
 await kb(true);await page.focus('#qk-paid');await sleep(400);R.qVis=await visibleActive();assert(R.qVis.inView,'paid above keyboard');await shot('quick-2-kb');
 await page.type('#qk-paid','200');R.qBar1=await page.evaluate(()=>document.querySelector('[data-quick-remaining]').innerText);assert(/300/.test(R.qBar1)&&!/بالكامل/.test(R.qBar1),'live remaining '+R.qBar1);await shot('quick-2-partial');
 await kb(false);
 await page.click('[data-paid-full]');await sleep(300);R.qBar2=await page.evaluate(()=>document.querySelector('[data-quick-remaining]').innerText);assert(/مدفوع بالكامل/.test(R.qBar2));
 await page.click('[data-paid-none]');await sleep(300);R.qBar3=await page.evaluate(()=>document.querySelector('[data-quick-remaining]').innerText);assert(/500/.test(R.qBar3));await shot('quick-2-none');
 assert(await btn('التالي'),'next');assert(/3 من 4/.test(await count()));
 // owing: customer required, no skip link
 R.qSkipOwing=await page.evaluate(()=>[...document.querySelectorAll('[data-wizard] button')].some(b=>b.textContent.includes('تخطي')));assert.equal(R.qSkipOwing,false,'no skip when owing');
 await btn('التالي');assert(/3 من 4/.test(await count()),'customer required when owing');await shot('quick-3-owing-error');
 await page.goBack();await sleep(500);assert(/2 من 4/.test(await count()),'back to step 2');
 await page.click('[data-paid-full]');await sleep(200);await btn('التالي');
 R.qSkip=await page.evaluate(()=>[...document.querySelectorAll('[data-wizard] button')].some(b=>b.textContent.includes('تخطي')));assert(R.qSkip,'skip link when fully paid');await shot('quick-3-customer');
 await btn('تخطي');assert(/4 من 4/.test(await count()),'review');R.qRev=await txt();assert(/Samsung A54/.test(R.qRev)&&/عميل طياري/.test(R.qRev));await shot('quick-4-review');
 assert(await btn('تسجيل وتسليم'));await sleep(1800);assert(!(await page.$('[data-wizard]')),'closed after save');
}

if(!only||only==='short'){
 await page.goto('http://127.0.0.1:5178/#/customers',{waitUntil:'load'});await page.reload({waitUntil:'load'});await sleep(2000);
 await page.keyboard.press('F5');await sleep(900);
 assert.equal((await active()).id,'cu-name','name focused');
 R.cuHints=await page.evaluate(()=>['cu-name','cu-phone','cu-notes'].map(i=>document.getElementById(i)?.getAttribute('enterkeyhint')));
 assert.deepEqual(R.cuHints,['next','next','done']);
 R.cuMode=await page.evaluate(()=>document.getElementById('cu-phone').inputMode);assert.equal(R.cuMode,'tel');
 await kb(true);await page.type('#cu-name','كريم سمير');await page.keyboard.press('Enter');await sleep(400);
 assert.equal((await active()).id,'cu-phone');await page.type('#cu-phone','01155550000');await page.keyboard.press('Enter');await sleep(600);
 assert.equal((await active()).id,'cu-notes');
 R.cuVis=await page.evaluate(()=>{const r=document.activeElement.getBoundingClientRect();return {b:r.bottom,h:innerHeight}});assert(R.cuVis.b<=R.cuVis.h,'notes above keyboard');
 await shot('short-customer-kb');
 await page.keyboard.press('Enter');await sleep(1800);
 assert(await page.evaluate(()=>/كريم سمير/.test(document.body.innerText)),'customer saved by Enter on the last field');
 await kb(false);
}

if(!only||only==='details'||only==='intake+details'){
 const list=await (await fetch(apiBase+'/repairs?pageSize=5')).json();const rows=(list.data?.rows??list.rows??list.data??[]);const rid=rows.find(r=>r.deviceCode==='DV-0001')?.id;R.rid=rid;
 if(rid){R.post=[];for(const n of ['p-1-1790000000000-0.jpg','p-1-1790000000001-1.jpg'])R.post.push((await fetch(apiBase+`/repairs/${rid}/photos`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({fileName:n})})).status);
  await page.goto('http://127.0.0.1:5178/#/repairs',{waitUntil:'load'});await page.reload();await sleep(2000);
  const pt=await page.evaluate(()=>{const e=[...document.querySelectorAll('*')].filter(x=>x.children.length===0&&x.textContent.trim()==='Samsung A54')[0];const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}});await page.mouse.click(pt.x,pt.y);await sleep(1500);
  R.hasPhotos=await page.evaluate(()=>({section:!!document.querySelector('[data-device-photos]'),missing:document.querySelectorAll('[data-photo-missing]').length}));await page.evaluate(()=>document.querySelector('[data-device-photos]')?.scrollIntoView({block:'center'}));await shot('details-photos-missing');
  R.detFooter=await page.evaluate(()=>{const f=document.querySelector('[data-details-footer]');const r=f.getBoundingClientRect();return {h:r.height,btns:f.querySelectorAll('button').length,text:f.innerText.replace(/\n/g,'|'),acct:!!document.querySelector('[aria-label="الملخص المالي"]')}});
  assert(R.detFooter.h<80,'footer is one row '+R.detFooter.h);assert.equal(R.detFooter.acct,false,'no account table while in repair');assert(/الجهاز جاهز/.test(R.detFooter.text));
  await page.evaluate(()=>document.querySelector('[data-device-photos]')?.scrollIntoView({block:'start'}));
  await page.evaluate(()=>document.querySelector('[role=dialog]')?.scrollTo?.(0,0));await shot('details-inrepair');
  await page.click('[data-more-menu]');await sleep(300);R.menu=await page.evaluate(()=>[...document.querySelectorAll('[role=menuitem]')].map(x=>x.textContent.trim()));assert(R.menu.includes('حذف العملية'));await shot('details-menu');await page.keyboard.press('Escape');await sleep(200);
  if(!(await page.$('[role=dialog]'))){await page.mouse.click(pt.x,pt.y);await sleep(1500);}
  R.noCosts=await page.evaluate(()=>({parts:/القطع المستخدمة/.test(document.querySelector('[role=dialog]').innerText),pricing:/التسعير والخصم/.test(document.querySelector('[role=dialog]').innerText),profit:/ربح العملية/.test(document.querySelector('[role=dialog]').innerText)}));
  assert.deepEqual(R.noCosts,{parts:false,pricing:false,profit:false},'under repair: no parts/pricing/profit rows');
  // تجهيز at 360px: labeled quantity / unit price / total never clipped, 4-digit price fits
  await page.setViewport({width:360,height:800,isMobile:true,hasTouch:true,deviceScaleFactor:2});await sleep(400);
  await page.evaluate(()=>[...document.querySelectorAll('[data-details-footer] button')].find(b=>/الجهاز جاهز/.test(b.textContent)).click());await sleep(1000);
  const search=await page.$('[role=dialog]:last-of-type input[role=combobox], input[aria-label*="قطعة"], input[placeholder*="ابحث"]');
  if(search){await search.click();await page.keyboard.type('a');await sleep(1200);await page.evaluate(()=>{const o=document.querySelector('[role=option]:not([aria-disabled=true])');if(o)o.click()});await sleep(600);}
  const hasRow=await page.$('[data-part-price]');
  if(hasRow){R.noQty=!(await page.$('[data-part-qty]'));assert(R.noQty,'no quantity field');
   await page.click('[data-part-price]');await page.keyboard.press('End');for(let i=0;i<10;i++)await page.keyboard.press('Backspace');R.pCleared=await page.$eval('[data-part-price]',e=>e.value);await page.keyboard.type('1250.5');await sleep(300);R.p=await page.$eval('[data-part-price]',e=>e.value);
   R.partsRow=await page.evaluate(()=>{const p=document.querySelector('[data-part-price]'),t=document.querySelector('[data-part-total]');const clip=e=>e.scrollWidth>e.clientWidth+1;return {price:p.value,pw:p.clientWidth,pClip:clip(p),total:t.textContent,overflowX:document.documentElement.scrollWidth>innerWidth,tr:t.getBoundingClientRect().right,tl:t.getBoundingClientRect().left,vw:innerWidth}});
   assert(!R.partsRow.pClip&&R.partsRow.pw>=90,'price not clipped '+JSON.stringify(R.partsRow));assert(R.partsRow.tl>=0&&R.partsRow.tr<=R.partsRow.vw,'total inside screen');}
  R.noDepositInReady=!(await page.$('#rd-deposit'));assert(R.noDepositInReady,'deposit removed from تجهيز');
  await shot('ready-dialog-360');
  await page.keyboard.press('Escape');await sleep(500);await page.setViewport({width:W,height:FULL,isMobile:true,hasTouch:true,deviceScaleFactor:2});await sleep(300);
  R.ready=await (await fetch(apiBase+`/repairs/${rid}/status`,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({status:'ready'})})).status;
  await page.reload({waitUntil:'load'});await sleep(2000);
  const pt2=await page.evaluate(()=>{const e=[...document.querySelectorAll('*')].filter(x=>x.children.length===0&&x.textContent.trim()==='Samsung A54')[0];const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}});await page.mouse.click(pt2.x,pt2.y);await sleep(1500);
  R.rdy=await page.evaluate(()=>({acct:!!document.querySelector('[aria-label="الملخص المالي"]'),foot:document.querySelector('[data-details-footer]')?.innerText.replace(/\n/g,'|')}));await shot('details-ready');
  await page.click('[data-more-menu]');await sleep(300);await shot('details-ready-menu');R.menu2=await page.evaluate(()=>[...document.querySelectorAll('[role=menuitem]')].map(x=>x.textContent.trim()));

 }
}
console.log(JSON.stringify(R),errs.length?('PAGEERRORS '+errs.join('|')):'');
}catch(e){console.error('FAIL',e.message,JSON.stringify(R));process.exitCode=1;}
finally{if(browser)await browser.close();for(const c of children)try{process.kill(-c.pid)}catch{}}})();
