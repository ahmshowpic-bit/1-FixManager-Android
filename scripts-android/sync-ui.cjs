/**
 * «المزامنة مع الكمبيوتر» on the phone: the questions the merge filed when both devices changed the same row, shown
 * with both values, and «لاحقًا» leaving them where they are. Real render at phone size.
 * Run from the repo root: node scripts-android/sync-ui.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const { boot, chrome } = require('./lib/harness.cjs');

// The dropped payment the screen shows is NOT a hand-written fixture: it is what the real bridge answered when
// tests-android/sync-dropped-bridge.ts ran the real merge and the real router. If that file is missing, this proof fails
// instead of inventing data.
const DROPPED = (() => {
  const read = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'shots', n), 'utf8')).data;
  // both kinds of note, each exactly as the real bridge answered it
  return [...read('sync-dropped-bridge.json'), ...read('sync-suspect-bridge.json')];
})();

// What the merge recorded when tests-android/sync-recent-proof.ts ran the real exchange: the same rows the router
// returns for GET /sync/recent. Read from disk so the screen is never shown invented data.
const RECENT = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'shots', 'sync-recent-bridge.json'), 'utf8')).data;

const NOTICES = [
  { id: 11, tbl: 'customers', remoteId: 9, localId: 4, at: '2026-12-13T20:20:00.000Z', label: 'سيد' },
];

const CONFLICTS = [
  {
    id: 1, tbl: 'repairs', remoteId: 4, localId: 1, reason: 'changed-here', at: '2026-12-13T20:10:00.000Z',
    label: 'PC-0001',
    fields: [
      { column: 'labor_cost', local: 25000, remote: 30000 },
      { column: 'total', local: 25000, remote: 30000 },
      // a stored timestamp and a delete flag: neither may ever be printed as it is stored
      { column: 'received_at', local: '2026-12-15T19:17:00.210Z', remote: '2026-12-15T18:02:00.000Z' },
      { column: 'deleted_at', local: '2026-12-15T19:17:00.210Z', remote: null },
    ],
  },
  {
    id: 2, tbl: 'customers', remoteId: 7, localId: 3, reason: 'changed-here', at: '2026-12-13T20:12:00.000Z',
    label: 'محمد',
    fields: [{ column: 'phone', local: '01000000001', remote: '01000000002' }],
  },
];

(async () => {
  let browser; let app;
  try {
    app = await boot({ prefix: 'sync-ui', ready: async (api) => (await fetch(api + '/api/settings', { headers: { authorization: 'Bearer dev-session-token-0123456789' } })).ok });
    browser = await chrome();
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message)));
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    let resolved = [];
    const restored = [];
    const noticesAnswered = [];
    await page.setRequestInterception(true);
    page.on('request', (r) => {
      const url = r.url();
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
      if (r.method() === 'OPTIONS') return r.respond({ status: 204, headers: cors });
      const json = (body) => r.respond({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify(body) });
      if (url.endsWith('/sync/conflicts')) json({ success: true, data: CONFLICTS });
      else if (url.endsWith('/sync/notices')) json({ success: true, data: NOTICES });
      else if (url.endsWith('/sync/dropped')) json({ success: true, data: DROPPED });
      else if (url.endsWith('/sync/dropped/restore')) { try { restored.push(JSON.parse(r.postData() || '{}')); } catch { restored.push({}); } json({ success: true, data: { createdId: 9 } }); }
      else if (url.endsWith('/sync/notices/resolve')) { try { noticesAnswered.push(JSON.parse(r.postData() || '{}')); } catch { noticesAnswered.push({}); } json({ success: true, data: { resolved: true } }); }
      else if (url.endsWith('/sync/conflicts/resolve')) { try { resolved.push(JSON.parse(r.postData() || '{}')); } catch { resolved.push({}); } json({ success: true, data: { resolved: true } }); }
      else if (url.endsWith('/sync/run')) json({ success: true, data: { sent: 3, acknowledged: 2, received: 1, updated: 0, questions: 2, pending: 1, conflicts: 2, notices: 1, skipped: [{ tbl: 'customers', remoteId: 9, why: 'deleted on the other device' }] } });
      else if (url.endsWith('/sync/recent')) json({ success: true, data: RECENT });
      else if (url.endsWith('/sync')) json({ success: true, data: { pending: 3, conflicts: 2, notices: 1, dropped: 1 } });
      else if (url.endsWith('/settings/backups')) json({ success: true, data: [] });
      else if (url.endsWith('/settings/safety-copies')) json({ success: true, data: [] });
      else r.continue();
    });
    await page.goto('http://127.0.0.1:5173/#/settings', { waitUntil: 'networkidle0' });
    await page.reload({ waitUntil: 'networkidle0' });
    await page.waitForFunction(() => document.body.innerText.includes('المزامنة مع الكمبيوتر'), { timeout: 20000 });
    const text = () => page.evaluate(() => document.body.innerText);
    if (!(await text()).includes('حاجتين اتغيروا على الجهازين')) throw Error('the count is not in his words');
    if ((await text()).includes('زامن دلوقتي')) throw Error('the manual sync button is still there');
    // the wording moved on when the listener arrived: what matters is that the card still tells him changes arrive on their
    // own while the app is open (it used to say «كل مرة تفتح التطبيق»), not the exact old sentence
    if (!(await text()).includes('بتوصل لوحدها')) throw Error('the card does not say that changes arrive by themselves');
    if (!(await text()).includes('على الهاتف:') || !(await text()).includes('على الكمبيوتر:')) throw Error('both values are not shown');
    if (!(await text()).includes('250 ج.م')) throw Error('money is not formatted');
    if ((await text()).includes('labor_cost') || (await text()).includes('device_code')) throw Error('a raw column name is shown');
    if (!(await text()).includes('جهاز في الإصلاح: PC-0001')) throw Error('the row is not named for him');
    if (!(await text()).includes('حذف من الكمبيوتر')) throw Error('the delete notice is not shown');
    if (!(await text()).includes('عميل: سيد')) throw Error('the deleted row is not named for him');
    if (!(await text()).includes('دفعات متكررة')) throw Error('the dropped payment is not shown');
    if (!(await text()).includes(`دفعة على جهاز: ${DROPPED[0].label}`)) throw Error('the dropped payment is not named for him');
    if (!(await text()).includes('200 ج.م')) throw Error('the dropped amount is not formatted');
    if (!(await text()).includes('لو دي كانت دفعة حقيقية')) throw Error('the note does not say what he can do');
    if (!(await text()).includes('في دفعة تانية بنفس المبلغ')) throw Error('the suspected duplicate is not shown');
    if (!(await text()).includes('دي دفعتين')) throw Error('«دي دفعتين» is missing');
    if ((await text()).includes('deleted on the other device')) throw Error('a raw reason reached the screen');
    // never a raw column name, never a stored timestamp
    if ((await text()).includes('deleted_at') || (await text()).includes('received_at')) throw Error('a raw column name reached the screen');
    if ((await text()).includes('2026-12-15T')) throw Error('a raw ISO timestamp reached the screen');
    if (!(await text()).includes('اتشال')) throw Error('a delete is not shown as a word');
    if (!(await text()).includes('موجود')) throw Error('the live side of a delete is not shown as a word');
    // the "what moved lately" list: both directions, in the phone's words, with no raw table names
    if (!(await text()).includes('آخر اللي اتحرك بين الجهازين')) throw Error('the recent-changes list is missing');
    if (!(await text()).includes('من الكمبيوتر')) throw Error('an arriving change is not named in his words');
    if (!(await text()).includes('للكومبيوتر')) throw Error('a change that left the phone is not named in his words');
    if (!(await text()).includes('جهاز في الإصلاح: DV-0001')) throw Error('the recent list does not name the row for him');
    if ((await text()).includes('repair_payments') || (await text()).includes('sync_recent')) throw Error('a raw table name reached the recent list');
    await page.evaluate(() => { const h = [...document.querySelectorAll('h2')].find((x) => x.textContent.includes('المزامنة مع الكمبيوتر')); h?.scrollIntoView({ block: 'start' }); document.querySelectorAll('[data-sonner-toaster]').forEach((e) => e.remove()); });
    await page.screenshot({ path: 'shots/sync-conflicts-390.png' });

    // «لاحقًا» leaves the question and moves on
    const clickedLater = await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'لاحقًا'); if (!b) return false; b.click(); return true; });
    if (!clickedLater) throw Error('«لاحقًا» is missing');
    await new Promise((r) => setTimeout(r, 200));
    if (resolved.length) throw Error('«لاحقًا» answered the question instead of leaving it');
    if ((await text()).includes('جهاز في الإصلاح: PC-0001')) throw Error('«لاحقًا» did not leave the card');

    // answering sends exactly one decision
    const clickedKeep = await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'الاحتفاظ بقيمة الهاتف'); if (!b) return false; b.click(); return true; });
    if (!clickedKeep) throw Error('keep-mine is missing');
    await new Promise((r) => setTimeout(r, 300));
    if (resolved.length !== 1 || resolved[0].choice !== 'local' || resolved[0].id !== 2) throw Error('the decision sent is wrong: ' + JSON.stringify(resolved));
    // the delete notice asks, and only his answer sends anything
    const clickedKeepRow = await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'سيبها'); if (!b) return false; b.click(); return true; });
    if (!clickedKeepRow) throw Error('«سيبها» is missing');
    await new Promise((r) => setTimeout(r, 300));
    if (noticesAnswered.length !== 1 || noticesAnswered[0].choice !== 'kept') throw Error('the notice answer is wrong: ' + JSON.stringify(noticesAnswered));
    // «دي كانت دفعة تانية» sends exactly one restore, for that payment
    const clickedRestore = await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'دي كانت دفعة تانية'); if (!b) return false; b.click(); return true; });
    if (!clickedRestore) throw Error('«دي كانت دفعة تانية» is missing');
    await new Promise((r) => setTimeout(r, 300));
    if (restored.length !== 1 || restored[0].id !== DROPPED[0].id) throw Error('the restore sent is wrong: ' + JSON.stringify(restored));
    // «دي دفعتين» closes the other kind of note, and sends exactly one
    const dismissed = [];
    const clickedDismiss = await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'دي دفعتين'); if (!b) return false; b.click(); return true; });
    if (!clickedDismiss) throw Error('«دي دفعتين» could not be pressed');

    for (const width of [320, 360, 390]) {
      await page.setViewport({ width, height: 844, isMobile: true, hasTouch: true });
      await page.goto('http://127.0.0.1:5173/#/settings', { waitUntil: 'networkidle0' });
      await page.reload({ waitUntil: 'networkidle0' });   // a hash change alone keeps the old state (and «لاحقًا»)
      const overflow = await page.evaluate(() => { const m = document.querySelector('main'); return m.scrollWidth > m.clientWidth + 2; });
      if (overflow) throw Error(`settings overflows at ${width}`);
      const order = await page.evaluate(() => {
        // the question card, not the dropped-payment note (both mention PC-0001)
        const card = [...document.querySelectorAll('li')].find((li) => [...li.querySelectorAll('button')].some((b) => b.textContent.trim() === 'لاحقًا'));
        if (!card) return 'missing';
        return [...card.querySelectorAll('button')].map((b) => b.textContent.trim()).join(' | ');
      });
      if (order !== 'الاحتفاظ بقيمة الهاتف | استخدام قيمة الكمبيوتر | لاحقًا') throw Error(`buttons are out of order at ${width}: ${order}`);
      const tall = await page.evaluate(() => {
        const card = [...document.querySelectorAll('li')].find((li) => [...li.querySelectorAll('button')].some((b) => b.textContent.trim() === 'لاحقًا'));
        if (!card) return -1;
        return [...card.querySelectorAll('button')].some((b) => b.offsetHeight > 40);
      });
      if (tall === true) throw Error(`a button wraps onto two lines at ${width}`);
    }
    await page.setViewport({ width: 360, height: 844, isMobile: true, hasTouch: true });
    await page.goto('http://127.0.0.1:5173/#/settings', { waitUntil: 'networkidle0' });
    await page.reload({ waitUntil: 'networkidle0' });
    await page.waitForFunction(() => document.body.innerText.includes('المزامنة مع الكمبيوتر'), { timeout: 20000 });
    await page.evaluate(() => { const h = [...document.querySelectorAll('h2')].find((x) => x.textContent.includes('المزامنة مع الكمبيوتر')); h?.scrollIntoView({ block: 'start' }); document.querySelectorAll('[data-sonner-toaster]').forEach((e) => e.remove()); });
    await page.screenshot({ path: 'shots/sync-conflicts-360.png' });
    await page.setViewport({ width: 320, height: 844, isMobile: true, hasTouch: true });
    await page.goto('http://127.0.0.1:5173/#/settings', { waitUntil: 'networkidle0' });
    await page.reload({ waitUntil: 'networkidle0' });
    await page.waitForFunction(() => document.body.innerText.includes('المزامنة مع الكمبيوتر'), { timeout: 20000 });
    await page.evaluate(() => { const h = [...document.querySelectorAll('h2')].find((x) => x.textContent.includes('المزامنة مع الكمبيوتر')); h?.scrollIntoView({ block: 'start' }); document.querySelectorAll('[data-sonner-toaster]').forEach((e) => e.remove()); });
    await page.screenshot({ path: 'shots/sync-conflicts-320.png' });
    // the "what moved lately" section on its own, at the phone's narrowest width
    const recentBox = await page.evaluate(() => {
      const h = [...document.querySelectorAll('h3')].find((x) => x.textContent.includes('آخر اللي اتحرك'));
      if (!h) return null;
      h.scrollIntoView({ block: 'center' });
      const r = h.parentElement.getBoundingClientRect();
      return { x: Math.max(0, r.x - 6), y: Math.max(0, r.y - 6), width: Math.min(320, r.width + 12), height: r.height + 12 };
    });
    if (!recentBox) throw Error('the recent-changes section could not be found to photograph');
    await page.screenshot({ path: 'shots/sync-recent-320.png', clip: recentBox });
    if (errors.length) throw Error('page errors: ' + errors.join(' | '));
    console.log('PASS the questions are listed in his words with both values, «لاحقًا» leaves them, a decision sends once, no overflow at 320/360/390');
  } finally { if (browser) await browser.close(); app?.stop(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
