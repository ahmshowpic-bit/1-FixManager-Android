// Live v83: replace button stuck «جار الاستبدال…» 5 minutes because the endpoint
// awaited the full authorised-bootstrap exchange before answering (timeout: 0 in UI).
// Proof: replace/pairing/watch endpoints answer after the local step and run the
// exchange in the background; UI requests carry a finite timeout.
import { readFileSync } from 'node:fs';
let pass = 0, fail = 0;
const check = (name: string, ok: boolean) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`); };
const router = readFileSync(new URL('../frontend/src/bridge/syncRouter.ts', import.meta.url), 'utf8');
const api = readFileSync(new URL('../frontend/src/api/sync.ts', import.meta.url), 'utf8');
const replaceBlock = router.slice(router.indexOf("r.post('/replace-data'"), router.indexOf("r.get('/review'"));
check('replace endpoint does not await exchange', !replaceBlock.includes('await exchangeOverQueue'));
check('replace endpoint backgrounds exchange', replaceBlock.includes('void exchangeOverQueue'));
check('replace answers after wipe with status', replaceBlock.includes('bootstrapStatus'));
const pairingBlock = router.slice(router.indexOf("r.post('/pairing/submit'"), router.indexOf("r.post('/replace-data'"));
check('pairing endpoint does not await exchange', !pairingBlock.includes('await exchangeOverQueue'));
check('watch endpoint does not await exchange', !/if \(started\) await exchangeOverQueue/.test(router));
check('replace UI timeout finite', api.includes("'/sync/replace-data', data: { confirm: true }, timeout: 30_000"));
check('pairing UI timeout finite', api.includes("'/sync/pairing/submit', data: { code }, timeout: 30_000"));
console.log(`replace-hang-proof ${pass}/${pass + fail}`);
if (fail) process.exit(1);
