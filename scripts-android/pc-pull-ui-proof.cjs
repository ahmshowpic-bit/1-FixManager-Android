/**
 * «جلب أحدث نسخة من الكمبيوتر تلقائيًا» — the switch, its setup panel and the downloaded marker, rendered from the real
 * settings screen in headless Chrome at phone size. Drive is a stand-in (`window.__FM_DRIVE__`), so nothing is uploaded,
 * downloaded or restored here; this proof is about what the owner sees.
 * Run from the repo root: node scripts-android/pc-pull-ui-proof.cjs
 */
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { boot, chrome } = require('./lib/harness.cjs');

const PC_NEW = { id: 'pc-new', name: 'pc-backup-2026-12-13T14-00-00.msbak', localName: 'backup-2026-12-13T14-00-00.msbak', platform: 'pc', format: 'msbak-v1', size: 512000, createdTime: '2026-12-13T14:00:00.000Z' };
const PC_OLD = { id: 'pc-old', name: 'pc-backup-2026-12-11T09-00-00.msbak', localName: 'backup-2026-12-11T09-00-00.msbak', platform: 'pc', format: 'msbak-v1', size: 480000, createdTime: '2026-12-11T09:00:00.000Z' };
const PHONE = { id: 'and-1', name: 'android-backup-2026-12-13T08-00-00.msbak', localName: 'backup-2026-12-13T08-00-00.msbak', platform: 'android', format: 'msbak-v2', size: 500000, createdTime: '2026-12-13T08:00:00.000Z' };
const LOCAL = [{ name: PC_OLD.localName, size: PC_OLD.size, createdAt: PC_OLD.createdTime, platform: 'pc' }];

(async () => {
  let browser; let app;
  try {
    app = await boot({ prefix: 'pc-pull' });
    browser = await chrome();
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await page.evaluateOnNewDocument((files) => {
      window.__FM_DRIVE__ = {
        status: async () => ({ connected: true }),
        connect: async () => ({ connected: true }),
        disconnect: async () => ({ connected: true }),
        list: async () => ({ files }),
        backup: async () => { throw new Error('لا يوجد رفع في هذا العرض'); },
        download: async () => { throw new Error('لا يوجد تنزيل في هذا العرض'); },
        remove: async () => ({ removed: false }),
        reconcile: async () => ({ local: false, found: false }),
        clearNotification: async () => undefined,
        keepAlive: async () => ({ started: false }),
        releaseKeepAlive: async () => undefined,
        ensureNotifications: async () => ({ granted: false }),
        addListener: async () => ({ remove: async () => undefined }),
      };
      // the phone's secret store is native: a stand-in so the setup can be completed in this browser proof
      const store = new Map();
      window.__FM_SECRET__ = {
        set: async (d) => { store.set(d.key || 'pin', d.value); },
        get: async (d) => { const k = d && d.key ? d.key : 'pin'; if (!store.has(k)) throw new Error('MISSING'); return { value: store.get(k) }; },
        has: async (d) => ({ has: store.has(d && d.key ? d.key : 'pin') }),
        clear: async (d) => { store.delete(d && d.key ? d.key : 'pin'); },
      };
      // a phone backup list that already holds the older computer copy, so the newer one is missing and the old one is marked
      if (!localStorage.getItem('fm.pcPull.v1')) localStorage.setItem('fm.pcPull.v1', JSON.stringify({ on: false, lastTryAt: Date.now(), lastAdded: '', newestPcAt: Date.parse(files[1].createdTime), lastApplied: '', safetyCopy: '' }));
    }, [PC_NEW, PC_OLD, PHONE]);
    await page.setRequestInterception(true);
    page.on('request', (r) => {
      if (r.isInterceptResolutionHandled()) return;
      if (r.url().endsWith('/api/settings/backups') && r.method() === 'GET') {
        return r.respond({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify({ success: true, data: LOCAL }) });
      }
      r.continue();
    });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message)));
    fs.mkdirSync('shots', { recursive: true });

    await page.goto(`${app.ui}/#/settings`, { waitUntil: 'networkidle0' });
    await page.waitForSelector('[data-drive-pull]', { timeout: 20000 });
    const state = () => page.$eval('[data-drive-pull] [role=switch]', (e) => e.getAttribute('aria-checked'));

    // 1. the switch, off by default, next to the daily auto-backup one
    assert.equal(await state(), 'false');
    assert.ok(await page.$('[data-drive-auto]'), 'the daily auto-backup switch must still be there');
    const offText = await page.$eval('[data-drive-pull]', (e) => e.innerText);
    assert.match(offText, /جلب أحدث نسخة من الكمبيوتر تلقائيًا/);
    assert.match(offText, /نسخة أمان/);
    await page.$eval('[data-drive-pull]', (e) => e.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: 'shots/pc-pull-off-390.png' });
    console.log('PASS switch off by default, beside the daily auto-backup switch, helper text names the safety copy');

    // 2. turning it on asks for the computer password (and the 4-digit number when the phone has none)
    await page.click('[data-drive-pull] [role=switch]');
    await page.waitForSelector('[data-pull-ask]', { timeout: 10000 });
    const ask = await page.$eval('[data-pull-ask]', (e) => e.innerText);
    assert.match(ask, /كلمة مرور نسخة الكمبيوتر/);
    assert.match(ask, /نسخة أمان/);
    const fields = await page.$$eval('[data-pull-ask] input', (els) => els.length);
    assert.equal(fields, 1, `the setup asks for the computer password only, got ${fields} fields`);
    assert.equal(await state(), 'false', 'the switch only turns on after the password is saved');
    // a 4-digit password (what his computer backup uses) must go through, with no length rule in the way
    await page.type('[data-pull-ask] input', '1234');
    await page.$eval('[data-pull-ask]', (e) => e.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: 'shots/pc-pull-setup-390.png' });
    await page.evaluate(() => { const b = [...document.querySelectorAll('[data-pull-ask] button')].find((x) => x.textContent.trim() === 'تفعيل'); b.click(); });
    await page.waitForFunction(() => !document.querySelector('[data-pull-ask]'), { timeout: 10000 }).catch(async () => { throw new Error(`setup stayed open: ${await page.$eval('[data-pull-ask]', (e) => e.innerText)}`); });
    assert.equal(await state(), 'true', 'a 4-digit password turns the switch on');
    console.log('PASS enabling asks for the computer password only (the safety copy uses it too) and accepts a 4-digit one');

    // 3. the same card with the switch on, as it looks on a phone that has it enabled
    await page.evaluate(() => localStorage.setItem('fm.pcPull.v1', JSON.stringify({ on: true, lastTryAt: Date.now(), lastAdded: '', newestPcAt: 0, lastApplied: '', safetyCopy: '' })));
    await page.reload({ waitUntil: 'networkidle0' });
    await page.waitForSelector('[data-drive-pull]');
    assert.equal(await state(), 'true');
    const onText = await page.$eval('[data-drive-pull]', (e) => e.innerText);
    assert.match(onText, /ينزّلها/);
    assert.match(onText, /نسخة أمان/);
    assert.match(onText, /يبدّل بياناتك/);
    await page.$eval('[data-drive-pull]', (e) => e.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: 'shots/pc-pull-on-390.png' });
    console.log('PASS switch on: helper text says it downloads, takes a safety copy, then replaces the data');

    // 4. the versions list marks a computer backup that is already on the phone
    await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('استعادة من Drive')); b.click(); });
    await page.waitForSelector('[data-drive-choose]', { timeout: 10000 });
    const groups = await page.$$eval('[data-drive-group]', (els) => els.map((e) => e.getAttribute('data-drive-group')));
    assert.deepEqual(groups, ['android', 'pc'], 'versions are still split into mobile and computer');
    const marked = await page.$$eval('[data-drive-downloaded]', (els) => els.map((e) => e.textContent));
    assert.equal(marked.length, 1, `exactly the held computer copy is marked, got ${JSON.stringify(marked)}`);
    await page.$eval('[data-drive-choose]', (e) => e.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: 'shots/pc-pull-versions-390.png' });
    console.log('PASS versions list keeps mobile/computer split and marks the already-downloaded copy');

    assert.deepEqual(errors, [], `page errors: ${errors.join(' | ')}`);
    console.log('PASS no page errors');
  } finally {
    await browser?.close();
    app?.stop();
  }
})().catch((e) => { console.error(e); process.exit(1); });
