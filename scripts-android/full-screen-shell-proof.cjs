/**
 * Full-screen shell proof: the phone app has no top banner any more.
 * The navy strip that carried the logo, «FIX MANAGER» and the bell is gone; every screen starts with its own heading
 * right below the status bar, the strip behind the battery/network bar is painted the app's own page colour, nothing
 * scrolls into that strip, the app name appears once, beside the الرئيسية heading on the home screen (not on the other
 * screens and not in a band), and the alert bell floats over the content above the bottom bar instead of sitting in one.
 * Also proves the renewal reminder that used to ride in the banner still reaches the owner: in the license's final week
 * it heads the page instead. Writes the owner-facing renders with the strip drawn above the page.
 * Run from the repo root: node scripts-android/full-screen-shell-proof.cjs
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const puppeteer = require('puppeteer-core');

const BAR = 24;                      // status bar height on the reference phone (390x844 dp); native applies the real one
const W = 390, H = 844;
const PAGE = '#FAFBFE';              // the app's own page colour at the very top of body
const INTRO = '#6F68EA';

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const near = (a, b, tol = 0) => { const x = rgb(a), y = rgb(b); return Math.max(...x.map((v, i) => Math.abs(v - y[i]))) <= tol; };

(async () => {
  let browser; const children = [];
  try {
    const dir = fs.mkdtempSync('/tmp/fullscreen-');
    for (const [cmd, args, extra] of [
      ['node', ['--import', 'tsx', 'backend/src/dev/dev-server.ts'], { DEV_DATA_DIR: dir, SEED: 'demo' }],
      ['npm', ['--prefix', 'frontend', 'run', 'dev', '--', '--host', '127.0.0.1'], { VITE_ANDROID_PERSONAL: 'true' }],
    ]) {
      const p = spawn(cmd, args, { env: { ...process.env, ...extra }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      p.stdout.on('data', () => {}); p.stderr.on('data', () => {});
      children.push(p);
    }
    for (let i = 0; i < 60; i++) { try { if ((await fetch('http://127.0.0.1:5173')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }

    browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    fs.mkdirSync('shots', { recursive: true });

    let bad = 0;
    const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); if (!ok) bad++; };

    /**
     * Screenshot, sample the page's own top rows, and save the strip-on-top render the way the phone shows it.
     * `rows` is how many page rows from the top are checked for content: with the banner gone the strip must stay a
     * clean band of the app colour, so every one of them has to be that colour.
     */
    const render = async (page, file, rows = 6, bar = BAR) => {
      const shot = await page.screenshot({ encoding: 'base64' });
      const result = await page.evaluate(async ({ b64, bar, w, h, rows }) => {
        const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
        const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
        const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0);
        const d = ctx.getImageData(0, 0, img.width, img.height).data;
        const hex = (x, y) => '#' + [0, 1, 2].map((k) => d[(y * img.width + x) * 4 + k].toString(16).padStart(2, '0')).join('').toUpperCase();
        const top = [];
        for (let y = 0; y < rows; y++) for (const x of [2, Math.floor(img.width / 2), img.width - 3]) top.push(hex(x, y));
        const tone = document.documentElement.dataset.statusBarTone || '#000000';
        const icons = document.documentElement.dataset.statusBarIcons || 'light';
        const o = document.createElement('canvas'); o.width = w; o.height = h + bar;
        const x2 = o.getContext('2d');
        x2.fillStyle = tone; x2.fillRect(0, 0, w, bar);
        x2.fillStyle = icons === 'dark' ? 'rgba(15,23,42,0.85)' : 'rgba(255,255,255,0.9)';
        x2.font = 'bold 11px sans-serif'; x2.textBaseline = 'middle';
        x2.fillText('9:41', 14, bar / 2 + 0.5);
        x2.fillRect(w - 30, bar / 2 - 4, 16, 8);
        x2.fillRect(w - 12, bar / 2 - 2, 2, 4);
        for (let i = 0; i < 4; i++) x2.fillRect(w - 56 + i * 4, bar / 2 + 3 - i * 2.5, 3, 4 + i * 2.5);
        x2.drawImage(img, 0, bar);
        return { tone, icons, top, render: o.toDataURL('image/png') };
      }, { b64: shot, bar, w: W, h: H, rows });
      if (file) fs.writeFileSync(`shots/${file}`, Buffer.from(result.render.split(',')[1], 'base64'));
      return result;
    };

    /** No banner, heading at the top of the screen, strip = page colour, and no content sitting in that strip. */
    const expectFullScreen = async (page, name, tone, icons, file, { withMark = false } = {}) => {
      const shape = await page.evaluate(() => {
        const banner = document.querySelector('[data-mobile-header]');
        const main = document.querySelector('main.relative');
        const h1 = main?.querySelector('h1');
        const mark = document.querySelector('[data-app-wordmark]');
        const mr = mark?.getBoundingClientRect(), hr = h1?.getBoundingClientRect();
        return {
          banner: banner ? Math.round(banner.getBoundingClientRect().height) : 0,
          h1Top: hr ? Math.round(hr.top) : null,
          mainTop: main ? Math.round(main.getBoundingClientRect().top) : null,
          h1: hr ? { left: Math.round(hr.left), right: Math.round(hr.right), top: Math.round(hr.top), bottom: Math.round(hr.bottom) } : null,
          mark: mr ? { text: mark.textContent.trim(), top: Math.round(mr.top), bottom: Math.round(mr.bottom), width: Math.round(mr.width), left: Math.round(mr.left), right: Math.round(mr.right), font: parseFloat(getComputedStyle(mark).fontSize), color: getComputedStyle(mark).color } : null,
        };
      });
      const shot = await render(page, file);
      check(`${name}: no top banner`, shape.banner === 0, shape.banner ? `${shape.banner}px banner is back` : '');
      check(`${name}: screen starts at the top`, shape.mainTop !== null && shape.mainTop >= 12 && shape.mainTop <= 20, `scroll area top ${shape.mainTop}px`);
      check(`${name}: its own heading is the first thing on screen`, shape.h1Top !== null && shape.h1Top <= 52, `h1 at ${shape.h1Top}px`);
      if (withMark) {
        const m = shape.mark, h = shape.h1;
        const sameLine = !!m && !!h && m.top < h.bottom && m.bottom > h.top;
        check(`${name}: the app name sits beside the heading`, !!m && m.text === 'FIX MANAGER' && sameLine, JSON.stringify(m));
        check(`${name}: the name is on the heading's left, in its empty space`, !!m && !!h && m.right <= h.left + 2 && m.left >= 0, `name ${m?.left}-${m?.right}px, heading starts ${h?.left}px`);
        check(`${name}: the name is small and in the brand indigo`, !!m && m.font <= 11 && m.bottom - m.top <= 20 && m.color === 'rgb(79, 70, 229)', `${m?.font}px ${m?.color}`);
        check(`${name}: the name adds no height to the heading`, shape.h1Top !== null && shape.h1Top <= 32, `heading at ${shape.h1Top}px`);
      } else {
        check(`${name}: no app name on this screen`, shape.mark === null);
      }
      check(`${name}: strip colour reported`, near(shot.tone, tone), shot.tone);
      check(`${name}: icon tint`, shot.icons === icons, shot.icons);
      const strays = shot.top.filter((c) => !near(c, tone, 2));
      check(`${name}: strip is only the app colour, nothing in it`, strays.length === 0, strays.slice(0, 4).join(' '));
      return shape;
    };

    // ---- The shell: home, stock, repairs, settings, and a scrolled list.
    const shell = await browser.newPage();
    await shell.setViewport({ width: W, height: H, isMobile: true, hasTouch: true });
    const errors = []; shell.on('pageerror', (e) => errors.push(String(e.message)));
    await shell.goto('http://127.0.0.1:5173/#/', { waitUntil: 'load' });
    await shell.waitForSelector('main.relative h1', { timeout: 20000 });
    await new Promise((r) => setTimeout(r, 1500));
    await expectFullScreen(shell, 'home', PAGE, 'dark', 'fullscreen-home.png', { withMark: true });

    for (const [route, name, file] of [['/inventory', 'stock', 'fullscreen-stock.png'], ['/repairs', 'repairs', 'fullscreen-repairs.png'], ['/settings', 'settings', 'fullscreen-settings.png']]) {
      await shell.evaluate((r) => { location.hash = '#' + r; }, route);
      await shell.waitForSelector('main.relative h1');
      await new Promise((r) => setTimeout(r, 1200));
      await expectFullScreen(shell, name, PAGE, 'dark', file);
    }

    /** Scrolled to the end of the page: the last row must sit clear of the floating bell, so nothing stays hidden under it. */
    const clearsBell = async (page, name) => {
      const fit = await page.evaluate(() => {
        const main = document.querySelector('main.relative');
        const bell = document.querySelector('[data-alert-bell]');
        main.scrollTop = main.scrollHeight;
        const items = [...main.children].filter((e) => e.getBoundingClientRect().height > 0);
        const last = items[items.length - 1];
        const br = bell.getBoundingClientRect();
        return { lastBottom: Math.round(last.getBoundingClientRect().bottom), bellTop: Math.round(br.top), scrollable: main.scrollHeight > main.clientHeight + 1 };
      });
      check(`${name}: the list can scroll clear of the bell`, fit.lastBottom <= fit.bellTop - 4, `last row ends ${fit.lastBottom}px, bell starts ${fit.bellTop}px`);
      return fit;
    };

    // Scrolled: content must not slide into the strip, and the end of the list must clear the floating bell.
    await shell.evaluate(() => { location.hash = '#/inventory'; });
    await new Promise((r) => setTimeout(r, 900));
    await shell.evaluate(() => { const m = document.querySelector('main.relative'); m.scrollTop = 700; });
    await new Promise((r) => setTimeout(r, 500));
    const scrolled = await render(shell, 'fullscreen-stock-scrolled.png', 8);
    check('scrolled list: strip still only the app colour', scrolled.top.every((c) => near(c, PAGE, 2)), scrolled.top.filter((c) => !near(c, PAGE, 2)).slice(0, 4).join(' '));
    check('scrolled list: the list really moved', await shell.evaluate(() => document.querySelector('main.relative').scrollTop > 400));
    await clearsBell(shell, 'stock');
    await render(shell, 'fullscreen-stock-end.png', 8);
    await shell.evaluate(() => { document.querySelector('main.relative').scrollTop = 0; });

    // Same on the home screen, whose last row sits at the bell's height.
    await shell.evaluate(() => { location.hash = '#/'; });
    await new Promise((r) => setTimeout(r, 1200));
    await clearsBell(shell, 'home');
    await shell.evaluate(() => { document.querySelector('main.relative').scrollTop = 0; });

    // ---- The bell: same alert state as before, now floating over the content instead of sitting in a bar.
    const bell = await shell.evaluate(() => {
      const b = document.querySelector('[data-alert-bell]');
      if (!b) return { found: false };
      const r = b.getBoundingClientRect();
      const nav = document.querySelector('nav[aria-label="التنقل السفلي"]');
      const cs = getComputedStyle(b);
      return {
        found: true, inBar: !!b.closest('nav') || !!b.closest('header'),
        floating: cs.position === 'absolute' || cs.position === 'fixed',
        aboveNav: !!nav && Math.round(r.bottom) < Math.round(nav.getBoundingClientRect().top),
        round: cs.borderRadius.startsWith('9999') || parseFloat(cs.borderRadius) >= r.width / 2 - 1,
        count: b.dataset.count, state: b.dataset.state, label: b.getAttribute('aria-label'),
        width: Math.round(r.width), height: Math.round(r.height),
      };
    });
    check('bell floats over the content', bell.found && bell.floating && !bell.inBar, JSON.stringify(bell));
    check('bell sits above the bottom bar, in thumb reach', bell.aboveNav === true && bell.width >= 40 && bell.round, `${bell.width}x${bell.height}`);
    check('bell shows the alert count', Number(bell.count) > 0 && bell.state === 'attention', `${bell.count} ${bell.state}`);
    check('bell is reachable by name', (bell.label ?? '').includes('تنبيهات'), bell.label ?? '');
    await shell.click('[data-alert-bell]');
    await shell.waitForSelector('[role="dialog"]', { timeout: 5000 });
    check('bell opens the alerts sheet', await shell.evaluate(() => document.querySelector('[role="dialog"]')?.innerText.includes('التنبيهات')));
    await render(shell, 'fullscreen-alerts.png');
    await shell.keyboard.press('Escape');
    await new Promise((r) => setTimeout(r, 400));

    // ---- The top band follows the status bar the phone reports, so the name keeps the same gap under a taller bar or a notch.
    const bandAt = () => shell.evaluate(() => {
      const main = document.querySelector('main.relative');
      const mark = document.querySelector('[data-app-wordmark]');
      const h1 = main.querySelector('h1');
      const mr = mark.getBoundingClientRect(), hr = h1.getBoundingClientRect();
      return { markTop: Math.round(mr.top), markBottom: Math.round(mr.bottom), h1Top: Math.round(hr.top), h1Bottom: Math.round(hr.bottom), mainTop: Math.round(main.getBoundingClientRect().top) };
    });
    for (const bar of [24, 36, 48]) {
      const shot = await render(shell, `fullscreen-home-bar${bar}.png`, 6, bar);
      const band = await bandAt();
      check(`status bar ${bar}dp: the page starts one 16px band under the bar`, band.mainTop === 16, JSON.stringify(band));
      check(`status bar ${bar}dp: the name rides in the heading row`, band.markTop < band.h1Bottom && band.markBottom > band.h1Top, `name ${band.markTop}-${band.markBottom}, heading ${band.h1Top}-${band.h1Bottom}`);
      check(`status bar ${bar}dp: strip is only the app colour`, shot.top.every((c) => near(c, PAGE, 2)), shot.top.filter((c) => !near(c, PAGE, 2)).slice(0, 3).join(' '));
    }
    // A notch the phone reports to the page itself: the band grows by exactly that much instead of a fixed offset.
    await shell.evaluate(() => document.documentElement.style.setProperty('--status-bar-inset', '36px'));
    await new Promise((r) => setTimeout(r, 200));
    const notched = await bandAt();
    check('phone-reported inset 36px: the band grows by exactly 36px', notched.mainTop === 52 && notched.h1Top === 64, JSON.stringify(notched));
    await render(shell, 'fullscreen-home-notch36.png', 6, 24);
    await shell.evaluate(() => document.documentElement.style.removeProperty('--status-bar-inset'));
    await new Promise((r) => setTimeout(r, 200));

    // ---- Narrow phone with large text: the extra bottom-bar slot must not push the bar sideways.
    for (const [w, scale] of [[390, 1], [320, 1.5]]) {
      await shell.setViewport({ width: w, height: 844, isMobile: true, hasTouch: true });
      await shell.evaluate((s) => { document.documentElement.style.fontSize = 16 * s + 'px'; document.querySelector('main.relative').scrollTop = 0; }, scale);
      await new Promise((r) => setTimeout(r, 400));
      const fit = await shell.evaluate(() => {
        const nav = document.querySelector('nav[aria-label="التنقل السفلي"]');
        const items = [...nav.children].map((c) => Math.round(c.getBoundingClientRect().width));
        return { navW: Math.round(nav.getBoundingClientRect().width), scrollW: nav.scrollWidth, items, pageOverflow: document.documentElement.scrollWidth > window.innerWidth + 1 };
      });
      check(`bottom bar fits at ${w}dp/${scale}x`, fit.scrollW <= fit.navW + 1 && !fit.pageOverflow, JSON.stringify(fit));
      check(`bottom bar has its five slots back at ${w}dp/${scale}x`, fit.items.length === 5, JSON.stringify(fit.items));
      await shell.screenshot({ path: `shots/fullscreen-bar-${w}-${scale}.png`, clip: { x: 0, y: 844 - 90, width: w, height: 90 } });
    }
    await shell.setViewport({ width: W, height: H, isMobile: true, hasTouch: true });
    await shell.evaluate(() => { document.documentElement.style.fontSize = '16px'; });
    check('no page errors in the shell', errors.length === 0, errors.join(' | '));
    await shell.close();

    // ---- First-run intro: unchanged, still its own indigo header with the app name, content below the strip.
    const intro = await browser.newPage();
    await intro.setViewport({ width: W, height: H, isMobile: true, hasTouch: true });
    await intro.setRequestInterception(true);
    intro.on('request', (request) => {
      const url = request.url();
      if (request.method() === 'OPTIONS') return request.respond({ status: 200, headers: { 'access-control-allow-origin': 'http://127.0.0.1:5173', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PUT' } });
      if (!url.includes(':4000/api/')) return request.continue();
      const headers = { 'access-control-allow-origin': 'http://127.0.0.1:5173' };
      if (new URL(url).pathname.endsWith('/license/status')) return request.respond({ status: 200, headers, contentType: 'application/json', body: JSON.stringify({ success: true, data: { state: 'none', message: 'البرنامج غير مفعّل على هذا الجهاز.', deviceId: 'A1B2-C3D4-E5F6-7890-ABCD', owner: null, expiresAt: null, daysLeft: null, activations: null } }) });
      return request.respond({ status: 403, headers, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'LICENSE_REQUIRED', message: 'activation required' } }) });
    });
    await intro.goto('http://127.0.0.1:5173/', { waitUntil: 'load' });
    await intro.waitForSelector('[data-onboarding]');
    await new Promise((r) => setTimeout(r, 700));
    const introShot = await render(intro, 'fullscreen-intro.png', 3);
    check('intro: strip is its indigo header', near(introShot.tone, INTRO), introShot.tone);
    check('intro: white icons on the indigo header', introShot.icons === 'light', introShot.icons);
    check('intro: still shows the app name', await intro.evaluate(() => document.querySelector('[data-onboarding]')?.innerText.includes('فيكس مانجر')));
    await intro.close();

    // ---- The renewal reminder: the banner's final-week chip is gone, so the same warning now heads the page.
    const renew = await browser.newPage();
    await renew.setViewport({ width: W, height: H, isMobile: true, hasTouch: true });
    await renew.setRequestInterception(true);
    renew.on('request', (request) => {
      const url = request.url();
      if (request.method() === 'OPTIONS') return request.respond({ status: 200, headers: { 'access-control-allow-origin': 'http://127.0.0.1:5173', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PUT' } });
      if (new URL(url).pathname.endsWith('/license/status')) return request.respond({ status: 200, headers: { 'access-control-allow-origin': 'http://127.0.0.1:5173' }, contentType: 'application/json', body: JSON.stringify({ success: true, data: { state: 'active', message: 'ساري', deviceId: 'A1B2-C3D4-E5F6-7890-ABCD', owner: 'أحمد', expiresAt: '2026-12-15', daysLeft: 4, activations: 1 } }) });
      request.continue();
    });
    await renew.goto('http://127.0.0.1:5173/#/', { waitUntil: 'load' });
    await renew.waitForSelector('main.relative h1', { timeout: 20000 });
    await new Promise((r) => setTimeout(r, 1200));
    const reminder = await renew.evaluate(() => {
      const main = document.querySelector('main.relative');
      const first = main.firstElementChild;
      return { text: first?.innerText ?? '', top: first ? Math.round(first.getBoundingClientRect().top) : null, chip: !!document.querySelector('[data-license-chip]') };
    });
    check('final week: the renewal reminder heads the page', reminder.text.includes('جدّد الآن') && reminder.text.includes('باقي'), reminder.text.replace(/\n/g, ' '));
    check('final week: the reminder is page content, not a band above it', reminder.top !== null && reminder.top > 12, `${reminder.top}px`);
    check('final week: no leftover header chip', reminder.chip === false);
    await render(renew, 'fullscreen-renewal.png');
    await renew.close();

    if (bad) throw new Error(`${bad} full-screen check(s) failed`);
    console.log('PASS no top banner on any screen, strip is the app colour with nothing in it, app name only beside the home heading, bell floating over the content, renewal reminder moved into the page');
  } finally {
    if (browser) await browser.close();
    for (const p of children) try { process.kill(-p.pid, 'SIGTERM'); } catch {}
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
