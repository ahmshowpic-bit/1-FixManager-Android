/**
 * Status bar strip proof: the app must run into the battery/network bar, not sit under a band of another colour.
 * Android draws edge to edge, so the strip behind the bar is the window background, and the page tells native which
 * colour to paint there (frontend/src/lib/statusBarTone.ts). This proves, screen by screen, that the colour the page
 * hands the strip is the colour the page itself paints along its very top edge, and that the icons get the right tint.
 * It also writes the owner-facing renders with the strip drawn above the page, the way the phone shows it.
 * Run from the repo root: node scripts-android/status-bar-tone-proof.cjs
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const puppeteer = require('puppeteer-core');

const BAR = 24;               // status bar height on the reference phone (390x844 dp)
const W = 390, H = 844;
const SURFACE = '#F4F6FA', PAGE = '#FAFBFE', INTRO = '#6F68EA';

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const near = (a, b, tol = 3) => { const x = rgb(a), y = rgb(b); return Math.max(...x.map((v, i) => Math.abs(v - y[i]))) <= tol; };

/** The licence gate is shut, so the first-run intro (or the plain activation card) is what the app opens on. */
const activationOnly = (request) => {
  const url = request.url();
  if (request.method() === 'OPTIONS') return request.respond({ status: 200, headers: { 'access-control-allow-origin': 'http://127.0.0.1:5173', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PUT' } });
  if (!url.includes(':4000/api/')) return request.continue();
  const headers = { 'access-control-allow-origin': 'http://127.0.0.1:5173' };
  if (new URL(url).pathname.endsWith('/license/status')) return request.respond({ status: 200, headers, contentType: 'application/json', body: JSON.stringify({ success: true, data: { state: 'none', message: 'البرنامج غير مفعّل على هذا الجهاز.', deviceId: 'A1B2-C3D4-E5F6-7890-ABCD', owner: null, expiresAt: null, daysLeft: null, activations: null } }) });
  return request.respond({ status: 403, headers, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'LICENSE_REQUIRED', message: 'activation required' } }) });
};

(async () => {
  let browser; const children = [];
  try {
    const dir = fs.mkdtempSync('/tmp/statusbar-');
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

    /** What the page says the strip should be painted with, and how its icons must be tinted. */
    const inspect = (page) => page.evaluate(() => ({
      color: document.documentElement.dataset.statusBarTone ?? '',
      icons: document.documentElement.dataset.statusBarIcons ?? '',
    }));

    /** Screenshot, sample the top edge, and (optionally) save the strip-on-top render. */
    const measure = async (page, file) => {
      const shot = await page.screenshot({ encoding: 'base64' });
      const result = await page.evaluate(async ({ b64, bar, w, h, file }) => {
        const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
        const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
        const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0);
        const d = ctx.getImageData(0, 0, img.width, img.height).data;
        const hex = (x, y) => '#' + [0, 1, 2].map((k) => d[(y * img.width + x) * 4 + k].toString(16).padStart(2, '0')).join('').toUpperCase();
        const edges = { left: hex(2, 1), mid: hex(Math.floor(img.width / 2), 1), right: hex(img.width - 3, 1) };
        if (!file) return { edges, render: '' };
        const tone = document.documentElement.dataset.statusBarTone || '#000000';
        const out = document.createElement('canvas'); out.width = w; out.height = h + bar;
        const octx = out.getContext('2d');
        octx.fillStyle = tone; octx.fillRect(0, 0, w, bar);
        octx.drawImage(img, 0, bar);
        return { edges, render: out.toDataURL('image/png') };
      }, { b64: shot, bar: BAR, w: W, h: H, file: file ?? '' });
      if (file) fs.writeFileSync(`shots/${file}`, Buffer.from(result.render.split(',')[1], 'base64'));
      return result.edges;
    };

    const expect = async (name, page, color, icons, file, tol = 3) => {
      const { color: reported, icons: iconTint } = await inspect(page);
      const edges = await measure(page, file);
      check(`${name}: strip colour reported`, near(reported, color, 0), reported);
      check(`${name}: icon tint`, iconTint === icons, iconTint);
      for (const side of ['left', 'mid', 'right']) check(`${name}: strip meets the page at the ${side} edge`, near(reported, edges[side], tol), `${reported} vs page ${edges[side]}`);
    };

    // ---- First-run intro and its activation step: the indigo header is the top of the screen.
    const intro = await browser.newPage();
    await intro.setViewport({ width: W, height: H, isMobile: true, hasTouch: true });
    const errors = [];
    intro.on('pageerror', (e) => errors.push(String(e.message)));
    await intro.setRequestInterception(true);
    intro.on('request', activationOnly);
    await intro.goto('http://127.0.0.1:5173/', { waitUntil: 'load' });
    await intro.waitForSelector('[data-onboarding]');
    await new Promise((r) => setTimeout(r, 600));
    await expect('intro panel 1', intro, INTRO, 'light', 'statusbar-intro.png');
    for (let i = 0; i < 5; i++) { await intro.click('[data-onboarding-cta]'); await new Promise((r) => setTimeout(r, 350)); }
    await new Promise((r) => setTimeout(r, 400));
    await expect('intro activation step', intro, INTRO, 'light', 'statusbar-intro-activation.png');
    await intro.close();

    // ---- A returning device goes straight to the plain activation card: a light page.
    const activation = await browser.newPage();
    await activation.setViewport({ width: W, height: H, isMobile: true, hasTouch: true });
    await activation.evaluateOnNewDocument(() => { try { window.localStorage.setItem('fixmanager.onboarding.seen.v1', '1'); } catch {} });
    await activation.setRequestInterception(true);
    activation.on('request', activationOnly);
    await activation.goto('http://127.0.0.1:5173/', { waitUntil: 'load' });
    await activation.waitForSelector('#lic-code');
    await new Promise((r) => setTimeout(r, 500));
    await expect('activation card', activation, SURFACE, 'dark', 'statusbar-activation.png');
    await activation.close();

    // ---- The splash the app opens with is a light screen too.
    const splash = await browser.newPage();
    await splash.setViewport({ width: W, height: H, isMobile: true, hasTouch: true });
    await splash.setRequestInterception(true);
    splash.on('request', (request) => {
      const url = request.url();
      if (request.method() === 'OPTIONS') return request.respond({ status: 200, headers: { 'access-control-allow-origin': 'http://127.0.0.1:5173', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PUT' } });
      if (url.includes(':4000/api/settings')) return;                      // held: the app stays on its splash
      if (url.includes(':4000/api/')) return request.respond({ status: 200, headers: { 'access-control-allow-origin': 'http://127.0.0.1:5173' }, contentType: 'application/json', body: JSON.stringify({ success: true, data: {} }) });
      request.continue();
    });
    await splash.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' });
    await splash.waitForSelector('[data-startup-splash]', { timeout: 15000 });
    await new Promise((r) => setTimeout(r, 500));
    // The splash's soft glow tints its top edge by a couple of levels; the strip matches its base colour.
    await expect('start-up splash', splash, SURFACE, 'dark', 'statusbar-splash.png', 8);
    await splash.close();

    // ---- The app shell has no top banner: the strip is the app's own page colour, with dark icons.
    const shell = await browser.newPage();
    await shell.setViewport({ width: W, height: H, isMobile: true, hasTouch: true });
    await shell.goto('http://127.0.0.1:5173/#/', { waitUntil: 'load' });
    await shell.waitForSelector('main.relative h1', { timeout: 20000 });
    await new Promise((r) => setTimeout(r, 800));
    await expect('app shell', shell, PAGE, 'dark', 'statusbar-shell.png');

    check('no page errors on the intro', errors.length === 0, errors.join(' | '));
    if (bad) throw new Error(`${bad} status bar check(s) failed`);
    console.log('PASS status bar strip matches the top of every screen (intro, activation, splash, shell)');
  } finally {
    if (browser) await browser.close();
    for (const p of children) try { process.kill(-p.pid, 'SIGTERM'); } catch {}
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
