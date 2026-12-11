const fs=require('node:fs'),{boot,chrome}=require('./lib/harness.cjs');
(async()=>{let browser,app;try{
app=await boot({prefix:'license-gate'});
browser=await chrome();const page=await browser.newPage();await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});let state='none';await page.setRequestInterception(true);page.on('request',r=>{const url=r.url();if(r.method()==='OPTIONS')return r.respond({status:200,headers:{'access-control-allow-origin':'http://127.0.0.1:5173','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,PUT'}});if(url.includes(':4000/api/')){let body,status=200;if(new URL(url).pathname.endsWith('/settings')){status=403;body={success:false,error:{code:'LICENSE_REQUIRED',message:'activation required'}};}else if(new URL(url).pathname.endsWith('/license/status'))body={success:true,data:{state:'none',message:'البرنامج غير مفعّل على هذا الجهاز.',deviceId:'A1B2-C3D4-E5F6-7890-ABCD',owner:null,expiresAt:null,daysLeft:null,activations:null}};else{status=403;body={success:false,error:{code:'LICENSE_REQUIRED',message:'blocked'}};}return r.respond({status,headers:{'access-control-allow-origin':'http://127.0.0.1:5173'},contentType:'application/json',body:JSON.stringify(body)});}r.continue();});await page.goto('http://127.0.0.1:5173/',{waitUntil:'networkidle0'});await page.waitForSelector('[data-onboarding]',{timeout:10000}).catch(()=>{});for(let i=0;i<5;i++){const c=await page.$('[data-onboarding-cta]');if(!c)break;await c.click();await new Promise(r=>setTimeout(r,250));}await page.waitForSelector('#lic-code',{timeout:5000}).catch(async e=>{console.log(await page.evaluate(()=>document.body.innerText));throw e;});const check=await page.evaluate(()=>({nav:!!document.querySelector('nav'),code:!!document.querySelector('#lic-code'),id:document.querySelector('#lic-device')?.textContent}));if(check.nav||!check.code||check.id!=='A1B2-C3D4-E5F6-7890-ABCD')throw Error(JSON.stringify(check));await page.evaluate(()=>{window.open=(url)=>{window.__supportUrl=url;return null;};Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.__copied=text;}}});});
await page.click('#lic-whatsapp');
if(await page.evaluate(()=>window.__supportUrl)!=='https://wa.me/201014013034?text=A1B2-C3D4-E5F6-7890-ABCD')throw Error('wrong support route/prefill');
await page.evaluate(()=>{Array.from(document.querySelectorAll('button')).find(x=>x.innerText.includes('نسخ كود الجهاز')).click();});
if(await page.evaluate(()=>window.__copied)!=='A1B2-C3D4-E5F6-7890-ABCD')throw Error('copy truncated');
await new Promise(r=>setTimeout(r,4500));
for(const width of [320,390])for(const scale of [1,1.5]){
 await page.setViewport({width,height:844,isMobile:true,hasTouch:true});
 await page.evaluate(scale=>{document.documentElement.style.fontSize=16*scale+'px';},scale);
 const fit=await page.evaluate(()=>{const e=document.querySelector('#lic-device'),r=e.getBoundingClientRect(),p=e.parentElement.getBoundingClientRect();return {horizontal:document.documentElement.scrollWidth>innerWidth,codeFits:r.left>=p.left&&r.right<=p.right&&r.bottom<=p.bottom,emptyFacts:!!document.querySelector('dl')};});
 if(fit.horizontal||!fit.codeFits||fit.emptyFacts)throw Error(JSON.stringify({width,scale,...fit}));
 await page.evaluate(()=>(document.querySelector('.ob-body')||document.querySelector('main')).scrollTop=0);
 await page.screenshot({path:`shots/license-r5-${width}-${scale}.png`});
 await page.evaluate(()=>{const m=document.querySelector('.ob-body')||document.querySelector('main');m.scrollTop=m.scrollHeight;});
 await page.screenshot({path:`shots/license-r5-${width}-${scale}-bottom.png`});
}
console.log('PASS copy full device code, manual WhatsApp exact recipient/code only, 320/390 widths and 150% font without overflow or empty facts');console.log('PASS activation required opens existing activation card without private shell or lock bypass');
}finally{if(browser)await browser.close();app?.stop();}})().catch(e=>{console.error(e);process.exitCode=1;});
