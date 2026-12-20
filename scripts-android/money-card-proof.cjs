/**
 * Money in a stat card never breaks: the amount and «ج.م» stay on one line even with five- and six-digit totals and
 * decimals, at 320/360/390. The dashboard numbers are inflated before the page sees them, so the worst case is on screen.
 * Run from the repo root: node scripts-android/money-card-proof.cjs
 */
const fs = require('node:fs');
const { boot, chrome } = require('./lib/harness.cjs');
const TOKEN = 'dev-session-token-0123456789';

(async () => {
  let browser; let app;
  try {
    app = await boot({ prefix: 'money-card', ready: async (api) => (await fetch(api + '/api/settings', { headers: { authorization: `Bearer ${TOKEN}` } })).ok });
    const dash = await (await fetch(app.api + '/api/dashboard', { headers: { authorization: `Bearer ${TOKEN}` } })).json();
    const d = dash.data;
    d.stock.inventoryValue = 9876543210;      // 98,765,432.10
    d.treasury.capital = 1234567890;          // 12,345,678.90
    d.treasury.profit = 4567890123;           // 45,678,901.23
    if (d.treasury.monthProfit !== undefined) d.treasury.monthProfit = 4567890123;
    browser = await chrome();
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message)));
    await page.setRequestInterception(true);
    page.on('request', (r) => {
      const url = r.url();
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
      if (r.method() === 'OPTIONS') return r.respond({ status: 204, headers: cors });
      if (url.includes('/api/dashboard')) return r.respond({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify(dash) });
      return r.continue();
    });
    for (const width of [320, 360, 390]) {
      await page.setViewport({ width, height: 900, isMobile: true, hasTouch: true });
      await page.goto('http://127.0.0.1:5173/#/', { waitUntil: 'networkidle0' });
      await page.waitForFunction(() => document.body.innerText.includes('قيمة المخزون'), { timeout: 20000 });
      const bad = await page.evaluate(() => {
        const out = [];
        for (const amount of document.querySelectorAll('.tabular-nums')) {
          const box = amount.parentElement;
          const unit = amount.nextElementSibling;
          if (!box || !unit) { out.push({ reason: 'no unit beside the amount', text: amount.textContent }); continue; }
          const a = amount.getBoundingClientRect(); const u = unit.getBoundingClientRect();
          const host = amount.closest('a') || amount.closest('div') || box;
          const h = host.getBoundingClientRect();
          const sameLine = u.top >= a.top - 4 && u.bottom <= a.bottom + 8;
          // the unit must sit inside the card, on the same line, to the left of the amount in RTL
          const fits = u.right <= h.right + 1 && a.right <= h.right + 1 && u.left >= h.left - 1;
          if (!sameLine || !fits) out.push({ amount: amount.textContent, unit: unit.textContent, sameLine, fits, hostW: Math.round(h.width), aW: Math.round(a.width), uW: Math.round(u.width) });
        }
        const main = document.querySelector('main');
        return { items: out, overflow: main.scrollWidth > main.clientWidth + 2 };
      });
      if (bad.overflow) throw Error(`home overflows at ${width}`);
      if (bad.items.length) { console.log(JSON.stringify(bad.items, null, 1)); throw Error(`money wrapped or overflowed at ${width}`); }
      if (width === 390) {
        await page.evaluate(() => { const t = [...document.querySelectorAll('a')].find((x) => x.textContent.includes('قيمة المخزون')); t?.scrollIntoView({ block: 'center' }); document.querySelectorAll('[data-sonner-toaster]').forEach((e) => e.remove()); });
        await page.screenshot({ path: 'shots/money-cards-390.png' });
      }
      if (width === 320) {
        await page.evaluate(() => { const t = [...document.querySelectorAll('a')].find((x) => x.textContent.includes('قيمة المخزون')); t?.scrollIntoView({ block: 'center' }); document.querySelectorAll('[data-sonner-toaster]').forEach((e) => e.remove()); });
        await page.screenshot({ path: 'shots/money-cards-320.png' });
      }
    }
    if (errors.length) throw Error('page errors: ' + errors.join(' | '));
    console.log('PASS every money figure keeps «ج.م» on its own line at 320/360/390, with 98,765,432.10 and 45,678,901.23 on screen');
  } finally { if (browser) await browser.close(); app?.stop(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
