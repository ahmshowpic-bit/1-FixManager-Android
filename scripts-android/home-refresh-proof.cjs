/**
 * Swipe-down refresh on الرئيسية: a finger drag at the top of the home screen opens the indicator, letting go past the
 * threshold re-reads the screens (a real dashboard request goes out again), and nothing is refreshed for a short drag.
 * Real touch events in headless Chrome at phone size; the render is taken while the finger is still down.
 * Run from the repo root: node scripts-android/home-refresh-proof.cjs
 */
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { boot, chrome } = require('./lib/harness.cjs');

(async () => {
  let browser; let app;
  try {
    app = await boot({ prefix: 'home-refresh' });
    browser = await chrome();
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message)));
    let dashboards = 0;
    page.on('request', (r) => { if (r.url().includes('/api/dashboard')) dashboards++; });

    await page.goto(`${app.ui}/#/`, { waitUntil: 'networkidle0' });
    await page.waitForSelector('[data-pull-indicator]', { timeout: 20000 });
    await page.waitForSelector('[data-app-wordmark]', { timeout: 20000 });
    fs.mkdirSync('shots', { recursive: true });
    const before = dashboards;
    assert.ok(before >= 1, 'the home screen loads its dashboard');

    const drag = (fromY, toY) => page.evaluate(([a, b]) => {
      const root = document.querySelector('[data-pull-indicator]').parentElement;
      const touch = (y) => new Touch({ identifier: 1, target: root, clientX: 195, clientY: y, pageX: 195, pageY: y, screenX: 195, screenY: y });
      const fire = (type, y) => root.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: [touch(y)], targetTouches: [touch(y)], changedTouches: [touch(y)] }));
      fire('touchstart', a);
      fire('touchmove', b);
    }, [fromY, toY]);
    const release = () => page.evaluate(() => {
      const root = document.querySelector('[data-pull-indicator]').parentElement;
      root.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [] }));
    });

    const height = () => page.$eval('[data-pull-indicator]', (e) => e.getBoundingClientRect().height);
    const label = () => page.$eval('[data-pull-indicator]', (e) => e.textContent.trim());

    // 1. a short drag opens the indicator and closes it again without refreshing
    await drag(120, 160);
    await page.waitForFunction(() => document.querySelector('[data-pull-indicator]').getBoundingClientRect().height > 0, { timeout: 3000 });
    const shortHeight = await height();
    assert.ok(shortHeight > 0 && shortHeight < 60, `a short drag opens a little (${shortHeight}px)`);
    await release();
    await page.waitForFunction(() => document.querySelector('[data-pull-indicator]').getBoundingClientRect().height === 0, { timeout: 3000 });
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(dashboards, before, 'a short drag refreshes nothing');
    console.log('PASS a short drag opens the indicator and refreshes nothing');

    // 2. a full drag says «سيب للتحديث», then re-reads the screens
    await drag(120, 420);
    await page.waitForFunction(() => document.querySelector('[data-pull-indicator]').getBoundingClientRect().height >= 60, { timeout: 3000 });
    assert.match(await label(), /سيب للتحديث/, `the indicator asks him to let go: ${await label()}`);
    await page.screenshot({ path: 'shots/home-refresh-pulling-390.png' });
    await release();
    await page.waitForFunction(() => document.querySelector('[data-pull-indicator]').getBoundingClientRect().height === 0, { timeout: 5000 });
    await new Promise((r) => setTimeout(r, 600));
    assert.ok(dashboards > before, `letting go re-reads the dashboard (${before} -> ${dashboards})`);
    console.log('PASS letting go past the threshold re-reads the home screen');

    assert.deepEqual(errors, [], `page errors: ${errors.join(' | ')}`);
    console.log('PASS no page errors');
  } finally {
    await browser?.close();
    app?.stop();
  }
})().catch((e) => { console.error(e); process.exit(1); });
