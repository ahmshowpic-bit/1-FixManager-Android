/**
 * «نسخ ما قبل التحديث» on the phone: the Settings screen lists the encrypted copies the app takes before a schema
 * migration, and the restore button asks for confirmation first. Real render at phone size.
 * Run from the repo root: node scripts-android/safety-copy-ui.cjs
 */
const fs = require('node:fs');
const { boot, chrome } = require('./lib/harness.cjs');

const NAME = 'pre-migration-v18-to-v19-2026-12-13T18-00-00.db';

(async () => {
  let browser; let app;
  try {
    app = await boot({ prefix: 'safety-copy-ui', ready: async (api) => (await fetch(api + '/api/settings', { headers: { authorization: 'Bearer dev-session-token-0123456789' } })).ok });
    browser = await chrome();
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message)));
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    let restored = 0;
    await page.setRequestInterception(true);
    page.on('request', (r) => {
      const url = r.url();
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
      if (r.method() === 'OPTIONS') return r.respond({ status: 204, headers: cors });
      const json = (body) => r.respond({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify(body) });
      if (url.endsWith('/settings/safety-copies')) {
        json({ success: true, data: [{ name: NAME, size: 1048576, createdAt: '2026-12-13T18:00:00.000Z' }] });
      } else if (url.endsWith('/settings/safety-copies/restore')) {
        restored++;
        json({ success: true, data: { restored: true, bytes: 1048576 } });
      } else if (url.endsWith('/settings/backups')) {
        json({ success: true, data: [] });
      } else r.continue();
    });
    await page.goto('http://127.0.0.1:5173/#/settings', { waitUntil: 'networkidle0' });
    await page.waitForFunction(() => document.body.innerText.includes('نسخ ما قبل التحديث'), { timeout: 20000 });
    if (!(await page.evaluate(() => document.body.innerText.includes('قبل تحديث النسخة 19')))) {
      console.log(await page.evaluate(() => document.body.innerText.slice(0, 1500)));
      throw Error('the copy is not listed in the owner words');
    }
    if (await page.evaluate(() => document.body.innerText.includes('v18-to-v19'))) throw Error('the technical file name is shown');
    await page.evaluate(() => { const h = [...document.querySelectorAll('h2')].find((x) => x.textContent.includes('نسخ ما قبل التحديث')); h?.scrollIntoView({ block: 'center' }); document.querySelectorAll('[data-sonner-toaster]').forEach((e) => e.remove()); });
    await page.screenshot({ path: 'shots/safety-copy-settings-390.png' });
    // the restore asks first: nothing is sent until the confirmation
    const clicked = await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'استرجاع'); if (!b) return false; b.click(); return true; });
    if (!clicked) throw Error('restore button missing');
    await new Promise((r) => setTimeout(r, 300));
    if (restored !== 0) throw Error('restore was sent before confirmation');
    if (!(await page.evaluate(() => document.body.innerText.includes('تأكيد الاسترجاع')))) throw Error('confirmation did not appear');
    await page.screenshot({ path: 'shots/safety-copy-confirm-390.png' });
    for (const width of [320, 360, 390]) {
      await page.setViewport({ width, height: 844, isMobile: true, hasTouch: true });
      await page.goto('http://127.0.0.1:5173/#/settings', { waitUntil: 'networkidle0' });
      const overflow = await page.evaluate(() => { const m = document.querySelector('main'); return m.scrollWidth > m.clientWidth + 2; });
      if (overflow) throw Error(`settings overflows at ${width}`);
      const lines = await page.evaluate(() => {
        const label = [...document.querySelectorAll('div')].find((d) => d.textContent.trim() === 'قبل تحديث النسخة 19' && d.className.includes('truncate'));
        return label ? label.offsetHeight : -1;
      });
      if (lines < 0) throw Error(`label missing at ${width}`);
      if (lines > 26) throw Error(`label wraps onto two lines at ${width} (${lines}px)`);
    }
    if (errors.length) throw Error('page errors: ' + errors.join(' | '));
    console.log('PASS the safety copies are listed on the phone settings screen, restore asks first, no overflow at 320/360/390');
  } finally { if (browser) await browser.close(); app?.stop(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
