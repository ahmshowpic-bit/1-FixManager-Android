/** Bundles the actual Android crypto shim for a real browser, then compares with Node scrypt. */
import { build } from 'esbuild';
import crypto from 'node:crypto';
import puppeteer from 'puppeteer-core';
import path from 'node:path';
const result = await build({ stdin: { contents: `import {deriveKeyHex} from './backend/src/modules/settings/backupFormat.async';globalThis.backupKdf=(p,s)=>deriveKeyHex(p,{name:'scrypt',N:32768,r:8,p:1,salt:s});import { Buffer } from './frontend/node_modules/buffer/index.js';globalThis.Buffer=Buffer;import {seal,matches,PinService} from './backend/src/modules/settings/pin.service';globalThis.pinProof=async()=>{const values=new Map();const repo={get:async k=>values.get(k),set:async(k,v)=>values.set(k,v)};const p=new PinService(repo);await p.set('1234');await p.verify('1234');try{await p.verify('9999');return false;}catch{}const s=seal('5678');return matches('5678',s)&&!matches('0000',s);};import {scryptSync} from './frontend/src/bridge/nodeshim/crypto'; globalThis.derive = (p,s) => scryptSync(p, new Uint8Array(s), 32).toString('hex');`, resolveDir: process.cwd() }, plugins:[{name:'android-crypto',setup(b){b.onResolve({filter:/^node:crypto$/},()=>({path:path.resolve('frontend/src/bridge/nodeshim/crypto.ts')}));}}],bundle: true, platform: 'browser', format: 'iife', write: false });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox','--disable-dev-shm-usage'], headless: true });
try {
  const page = await browser.newPage();
  await page.addScriptTag({ content: result.outputFiles[0]!.text });
  for (const secret of ['1234', 'Recovery-TEST-1234', 'é', 'e\u0301']) {
    const salt = crypto.randomBytes(16);
    const expected = crypto.scryptSync(secret, salt, 32).toString('hex');
    const actual = await page.evaluate(({secret,salt}) => (globalThis as any).derive(secret,salt), {secret,salt:[...salt]});
    if (actual !== expected) throw new Error('Browser/Node scrypt mismatch');
  }
  const backupSalt=crypto.randomBytes(16);const bk=await page.evaluate(s=>(globalThis as any).backupKdf('backup-password',s),backupSalt.toString('base64'));if(bk!==crypto.scryptSync('backup-password',backupSalt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024}).toString('hex'))throw Error('Bundled backup KDF mismatch');
  if(!await page.evaluate(()=>(globalThis as any).pinProof()))throw new Error('Bundled PIN service failed');
  console.log('PASS actual browser-bundled Android scrypt matches Node, including Unicode exactness');
} finally { await browser.close(); }
