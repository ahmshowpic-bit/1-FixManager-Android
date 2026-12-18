/**
 * The DV-0167 question on the phone, where the computer already delivered the repair: the card must NOT offer «احتفظ
 * بقيمة الهاتف», because that answer would undo a delivery that cannot be undone, and it must say why in one line.
 * Real render at phone size, against the real dev API. Run from the repo root: node scripts-android/sync-delivered-ui.cjs
 */
const { boot, chrome } = require('./lib/harness.cjs');

const CONFLICTS = [
  {
    id: 1, tbl: 'repairs', remoteId: 4, localId: 1, reason: 'changed-here', at: '2026-12-16T20:10:00.000Z',
    label: 'DV-0167',
    fields: [
      { column: 'status', local: 'in_repair', remote: 'delivered' },
      { column: 'delivered_at', local: null, remote: '2026-12-16T20:05:00.000Z' },
      { column: 'notes', local: 'اتصل قبل الظهر', remote: null },
    ],
  },
  {
    id: 2, tbl: 'customers', remoteId: 7, localId: 3, reason: 'changed-here', at: '2026-12-16T19:12:00.000Z',
    label: 'محمد',
    fields: [
      { column: 'phone', local: '01000000001', remote: '01000000002' },
      { column: 'notes', local: null, remote: 'يفضل الاتصال بعد الظهر' },
    ],
  },
  // the question he actually had: both devices touched the row, nothing he can read differs
  { id: 3, tbl: 'customers', remoteId: 9, localId: 4, reason: 'changed-here', at: '2026-12-16T18:12:00.000Z', label: 'سيد', fields: [] },
];

(async () => {
  let browser; let app;
  try {
    app = await boot({ prefix: 'sync-delivered', ready: async (api) => (await fetch(api + '/api/settings', { headers: { authorization: 'Bearer dev-session-token-0123456789' } })).ok });
    browser = await chrome();
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message)));
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await page.setRequestInterception(true);
    page.on('request', (r) => {
      const url = r.url();
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
      if (r.method() === 'OPTIONS') return r.respond({ status: 204, headers: cors });
      const json = (body) => r.respond({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify(body) });
      if (url.endsWith('/sync/conflicts')) json({ success: true, data: CONFLICTS });
      else if (url.endsWith('/sync/notices')) json({ success: true, data: [] });
      else if (url.endsWith('/sync/dropped')) json({ success: true, data: [] });
      else if (url.endsWith('/sync/recent')) json({ success: true, data: [] });
      else if (url.endsWith('/sync')) json({ success: true, data: { pending: 2, conflicts: 2, notices: 0, dropped: 0 } });
      else if (url.endsWith('/settings/backups')) json({ success: true, data: [] });
      else if (url.endsWith('/settings/safety-copies')) json({ success: true, data: [] });
      else r.continue();
    });
    await page.goto('http://127.0.0.1:5173/#/settings', { waitUntil: 'networkidle0' });
    await page.reload({ waitUntil: 'networkidle0' });
    await page.waitForFunction(() => document.body.innerText.includes('المزامنة مع الكمبيوتر'), { timeout: 20000 });
    const text = () => page.evaluate(() => document.body.innerText);
    const buttons = () => page.evaluate(() => [...document.querySelectorAll('button')].map((b) => b.textContent.trim()));
    const t = await text();
    if (!t.includes('سلّم الكمبيوتر الفاتورة وسجّل المبلغ')) throw Error('the reason is not on the card');
    // a customer question shows what differs, side by side
    if (!t.includes('01000000001') || !t.includes('01000000002')) throw Error('the customer phone values are not both shown');
    if (!t.includes('يفضل الاتصال بعد الظهر')) throw Error('the customer note is not shown');
    if (!t.includes('على الهاتف:') || !t.includes('على الكمبيوتر:')) throw Error('the two sides are not labelled');
    // a question with nothing to choose offers one way to close it, not two blind buttons
    if (!t.includes('مفيش فرق ظاهر بين الجهازين')) throw Error('the empty question does not say why');
    if ((await buttons()).filter((x) => x === 'خلاص').length !== 1) throw Error('«خلاص» is missing on the empty question');
    if (t.includes('مش بيترجع، فمفيش اختيار تاني هنا') === false) throw Error('the line does not say the delivery cannot be undone');
    const b = await buttons();
    // the ordinary customer question keeps both answers; the delivered repair offers only the safe one
    if (b.filter((x) => x === 'الاحتفاظ بقيمة الهاتف').length !== 1) throw Error(`«الاحتفاظ بقيمة الهاتف» should appear once (the customer only), saw ${b.filter((x) => x === 'الاحتفاظ بقيمة الهاتف').length}`);
    if (b.filter((x) => x === 'استخدام قيمة الكمبيوتر').length !== 2) throw Error('«استخدام قيمة الكمبيوتر» is missing on one of them');
    if (!t.includes('تم التسليم') || !t.includes('تحت الصيانة')) throw Error('the two statuses are not shown in his words');
    if (t.includes('in_repair') || t.includes('delivered_at') || t.includes('2026-12-16T')) throw Error('a raw value reached the screen');
    await page.evaluate(() => { const h = [...document.querySelectorAll('h2')].find((x) => x.textContent.includes('المزامنة مع الكمبيوتر')); h?.scrollIntoView({ block: 'start' }); document.querySelectorAll('[data-sonner-toaster]').forEach((e) => e.remove()); });
    await page.screenshot({ path: 'shots/sync-delivered-question-390.png' });
    // the customer question and the one with nothing to choose, in the same frame
    await page.evaluate(() => { const el = [...document.querySelectorAll('p')].find((x) => x.textContent.startsWith('عميل: محمد')); el?.scrollIntoView({ block: 'start' }); document.querySelectorAll('[data-sonner-toaster]').forEach((e) => e.remove()); });
    await page.screenshot({ path: 'shots/sync-customer-question-390.png' });
    if (errors.length) throw Error('page errors: ' + errors.join(' | '));
    console.log('sync-delivered-ui: OK — shots/sync-delivered-question-390.png');
  } finally {
    if (browser) await browser.close();
    if (app) app.stop();
  }
})().catch((e) => { console.error(e); process.exit(1); });
