const{spawn}=require('node:child_process'),fs=require('node:fs'),assert=require('node:assert/strict'),puppeteer=require('puppeteer-core');
(async()=>{let browser;const children=[];const base='http://127.0.0.1:4013/api';const headers={authorization:'Bearer dev-session-token-0123456789','content-type':'application/json'};
const api=async(body)=>{const r=await fetch(base+'/settings',{headers,method:body?'PUT':'GET',...(body?{body:JSON.stringify(body)}:{})});return{status:r.status,body:await r.json()};};
try{const dir=fs.mkdtempSync('/tmp/shopname-r13-');for(const[cmd,args,extra]of[['node',['--import','tsx','backend/src/dev/dev-server.ts'],{PORT:'4013',ANDROID_SHOP_NAME:'true',DEV_DATA_DIR:dir,SEED:'none',DEV_ORIGINS:'http://127.0.0.1:5175'}],['npm',['--prefix','frontend','run','dev','--','--host','127.0.0.1','--port','5175'],{VITE_ANDROID_PERSONAL:'true',VITE_API_URL:base}]]){const p=spawn(cmd,args,{env:{...process.env,...extra},detached:true,stdio:['ignore','pipe','pipe']});children.push(p);p.stderr.on('data',x=>process.stderr.write(x));}
for(let i=0;i<60;i++){try{if((await fetch('http://127.0.0.1:5175')).ok&&(await api()).status===200)break;}catch{}await new Promise(r=>setTimeout(r,300));}
assert.equal((await api()).body.data.shopName,'');

browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});const page=await browser.newPage();await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});await page.goto('http://127.0.0.1:5175/#/settings',{waitUntil:'networkidle0'});await page.waitForSelector('#st-name');


await api({shopName:'المتخصص لصيانة الهواتف'});
const files=await page.evaluate(async base=>{
 const h={authorization:'Bearer dev-session-token-0123456789'};
 const summary=await(await fetch(base+'/reports/summary?period=month',{headers:h})).json();
 const forecast=await(await fetch(base+'/reports/forecast?months=12',{headers:h})).json();
 const p=await import('/src/modules/reports/lib/androidReportPdf.ts');const short=await import('/src/lib/shortagesPdf.ts');
 const shop={name:'المتخصص لصيانة الهواتف',phone:'01000000000',address:'القاهرة'};
 const s=summary.data;s.daily=Array.from({length:31},(_,i)=>({day:'2026-11-'+String(i%30+1).padStart(2,'0'),received:i,collected:500000,profit:100000}));s.topItems=Array.from({length:30},(_,i)=>({itemId:i,name:'شاشة أصلية متوافقة A15',brand:'SAMSUNG',quantity:3,revenue:150000,profit:30000}));s.debtors=[{customerId:1,name:'عميل تجريبي',outstanding:20000,repairsCount:2}];s.supplierDebts=[{supplierId:1,name:'مورد تجريبي',outstanding:30000}];
 const i={name:'شاشة أصلية A15',brand:'SAMSUNG',quantity:0,minQuantity:3,purchasePrice:50000};
 const f=forecast.data;f.months=[{key:'2026-10',received:20,delivered:18,collected:900000,sales:1100000,profit:300000,marginPct:30,isCurrent:false},{key:'2026-11',received:10,delivered:8,collected:400000,sales:600000,profit:100000,marginPct:25,isCurrent:true}];f.completeMonths=1;f.current.profitSoFar=100000;f.current.projected=150000;f.current.projectedLow=110000;f.current.projectedHigh=200000;f.next=[{key:'2026-12',expected:180000,low:100000,high:240000}];f.current.vsPrevious={profitNow:100000,profitPrevSamePoint:120000,receivedNow:10,receivedPrevSamePoint:12};f.current.vsAverage={average:300000,projected:150000};f.advice=[{id:'fixture',level:'info',text:'توقعات تجريبية، ليست ضمانًا للربح.'}];
 const periods={};for(const kind of ['today','yesterday','last7','month','last_month','custom']){const r=await(await fetch(base+'/reports/summary?period='+kind+(kind==='custom'?'&from=2026-11-01&to=2026-11-24':''),{headers:h})).json();if(!r.success)throw Error(kind);periods[kind]=Array.from(await p.buildPerformancePdf(r.data,shop));}
 const edge=Array.from(await short.buildShortagesPdf([{name:'اختبار أسماء طويلة',categoryId:1,out:1,low:0,items:[{...i,id:999,name:'قطعة'.repeat(180)}]}],{...shop,name:'المتخصص '.repeat(30)}));
 const supplier=Array.from(await p.buildSupplierPdf({supplier:{id:1,name:'المورد التجريبي',phone:'01000000000',totalPurchases:150000,totalPaid:50000,outstanding:100000},purchases:[{id:1,supplierId:1,itemId:1,itemName:'شاشة A15',itemBrand:'SAMSUNG',quantity:3,unitCost:50000,totalCost:150000,paidAmount:50000,remaining:100000,purchasedAt:'2026-11-24T00:00:00Z'}],payments:[{id:1,amount:50000,paidAt:'2026-11-24T00:00:00Z',note:'دفعة تجريبية'}]},shop));
 return{...periods,edge,supplier,performance:Array.from(await p.buildPerformancePdf(s,shop)),forecast:Array.from(await p.buildForecastPdf(f,shop)),shortages:Array.from(await short.buildShortagesPdf([{name:'شاشات وبطاريات',categoryId:1,out:80,low:0,items:Array.from({length:80},(_,x)=>({...i,id:x,name:'شاشة أصلية A15 '+x}))}],shop))};
},base);
for(const[name,bytes]of Object.entries(files)){fs.writeFileSync('/tmp/r15-'+name+'.pdf',Buffer.from(bytes));assert(Buffer.from(bytes).subarray(0,5).toString()==='%PDF-');}
console.log('PASS all report generators actual PDF bytes');
}finally{if(browser)await browser.close();for(const p of children)try{process.kill(-p.pid,'SIGTERM');}catch{}}})().catch(e=>{console.error(e);process.exitCode=1;});
