const fs=require('node:fs'),{boot,chrome}=require('./lib/harness.cjs');
(async()=>{let browser,app;try{
app=await boot({prefix:'backup-pin',ready:async api=>(await fetch(api+'/api/suppliers',{headers:{authorization:'Bearer dev-session-token-0123456789'}})).ok});
await fetch('http://127.0.0.1:4000/api/suppliers',{method:'POST',headers:{authorization:'Bearer dev-session-token-0123456789','content-type':'application/json'},body:JSON.stringify({name:'مورد تجريبي'})});
browser=await chrome();const page=await browser.newPage();await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});let createCount=0, submitted=null;
await page.setRequestInterception(true);page.on('request',r=>{
 if(r.method()==='OPTIONS')return r.continue();
 if(r.url().endsWith('/license/status'))return r.respond({headers:{'access-control-allow-origin':'http://127.0.0.1:5173'},status:200,contentType:'application/json',body:JSON.stringify({success:true,data:{state:'active',deviceId:'A1B2-C3D4-E5F6-7890-ABCD',owner:'تجربة',expiresAt:'2027-11-24',daysLeft:365,activations:1,message:'تجربة'}})});
 if(r.url().endsWith('/settings/backups')&&r.method()==='POST'){createCount++;submitted=JSON.parse(r.postData());return r.respond({headers:{'access-control-allow-origin':'http://127.0.0.1:5173'},status:422,contentType:'application/json',body:JSON.stringify({success:false,error:{code:'VALIDATION_ERROR',message:'اختبار فقط، لم تُحفظ نسخة'}})});}
 if(r.url().endsWith('/settings/backups'))return r.respond({headers:{'access-control-allow-origin':'http://127.0.0.1:5173'},status:200,contentType:'application/json',body:JSON.stringify({success:true,data:[]})});
 if(r.url().includes(':4000/api/settings')&&r.url().endsWith('/settings')&&r.method()==='GET')return fetch(r.url(),{headers:{authorization:'Bearer dev-session-token-0123456789'}}).then(x=>x.json()).then(b=>{b.data.backup={available:true,canRestore:true,lastBackupAt:null,dir:null};return r.respond({headers:{'access-control-allow-origin':'http://127.0.0.1:5173'},status:200,contentType:'application/json',body:JSON.stringify(b)});});
 r.continue();
});
await page.goto('http://127.0.0.1:5173/#/settings',{waitUntil:'networkidle0'});await page.evaluate(()=>{window.Capacitor={isNativePlatform:()=>true};Array.from(document.querySelectorAll('button')).find(x=>x.innerText.includes('نسخة الآن')).click();});
await page.waitForSelector('#bk-pw');await page.type('#bk-pw','٠١٢٣');
if(await page.evaluate(()=>document.activeElement?.id)!=='bk-pw2')throw Error('no four-digit focus');
await page.type('#bk-pw2','۰۱۲۳');await page.keyboard.press('Enter');if(createCount)throw Error('auto create');
await page.focus('#bk-pw');await page.keyboard.press('End');await page.keyboard.press('Backspace');await page.type('#bk-pw','3');
if(await page.evaluate(()=>document.activeElement?.id)!=='bk-pw2')throw Error('refill focus');
for(const width of [320,390]){await page.setViewport({width,height:844,isMobile:true,hasTouch:true});await page.screenshot({path:`shots/backup-pin-r8-${width}.png`});}
await page.evaluate(()=>Array.from(document.querySelectorAll('[role="dialog"] button')).find(x=>x.innerText==='إنشاء النسخة').click());
for(let i=0;i<20&&!createCount;i++)await new Promise(r=>setTimeout(r,100));
if(createCount!==1||submitted.password!=='0123')throw Error('wrong normalized request');
console.log('PASS Arabic/Persian digits + leading zero, confirmation autofocus, delete/refill, Enter does not create, explicit create sends exactly normalized four digits; request intercepted, no backup saved.');
}finally{if(browser)await browser.close();app?.stop();}})().catch(e=>{console.error(e);process.exitCode=1;});
