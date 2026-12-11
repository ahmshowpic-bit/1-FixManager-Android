/**
 * First-launch intro (onboarding) proof: the six panels render in the activation screen's place,
 * nothing overflows, the dots track the panel, the last panel is the real activation card,
 * and the stored flag means an activated/returning device never sees the intro again.
 * Run from the repo root: node scripts-android/onboarding-proof.cjs
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const puppeteer = require('puppeteer-core');

const TITLES = ['أهلاً بيك في فيكس مانجر', 'من الاستلام للتسليم', 'بلّغ عميلك على واتساب', 'قطعتك وفلوسك تحت عينك', 'بياناتك في أمان', 'فعّل التطبيق'];
const PANEL_KEYS = ['welcome', 'workflow', 'whatsapp', 'stock', 'safety', 'activation'];

(async () => {
  let browser; const children = [];
  try {
    const dir = fs.mkdtempSync('/tmp/onboarding-');
    for (const [cmd, args, extra] of [
      ['node', ['--import', 'tsx', 'backend/src/dev/dev-server.ts'], { DEV_DATA_DIR: dir, SEED: 'demo' }],
      ['npm', ['--prefix', 'frontend', 'run', 'dev', '--', '--host', '127.0.0.1'], { VITE_ANDROID_PERSONAL: 'true' }],
    ]) {
      const p = spawn(cmd, args, { env: { ...process.env, ...extra }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      children.push(p);
    }
    for (let i = 0; i < 60; i++) { try { if ((await fetch('http://127.0.0.1:5173')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }

    browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await page.setRequestInterception(true);
    page.on('request', (r) => {
      const url = r.url();
      if (r.method() === 'OPTIONS') return r.respond({ status: 200, headers: { 'access-control-allow-origin': 'http://127.0.0.1:5173', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PUT' } });
      if (url.includes(':4000/api/')) {
        let body, status = 200;
        if (new URL(url).pathname.endsWith('/settings')) { status = 403; body = { success: false, error: { code: 'LICENSE_REQUIRED', message: 'activation required' } }; }
        else if (new URL(url).pathname.endsWith('/license/status')) body = { success: true, data: { state: 'none', message: 'البرنامج غير مفعّل على هذا الجهاز.', deviceId: 'A1B2-C3D4-E5F6-7890-ABCD', owner: null, expiresAt: null, daysLeft: null, activations: null } };
        else { status = 403; body = { success: false, error: { code: 'LICENSE_REQUIRED', message: 'blocked' } }; }
        return r.respond({ status, headers: { 'access-control-allow-origin': 'http://127.0.0.1:5173' }, contentType: 'application/json', body: JSON.stringify(body) });
      }
      r.continue();
    });

    fs.mkdirSync('shots', { recursive: true });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message)));

    await page.goto('http://127.0.0.1:5173/', { waitUntil: 'networkidle0' });
    await page.waitForSelector('[data-onboarding]', { timeout: 10000 });

    const measure = () => page.evaluate(() => {
      const cta = document.querySelector('[data-onboarding-cta]');
      const dots = [...document.querySelectorAll('[data-onboarding-dots] > span')];
      const card = document.querySelector('[data-onboarding-activation]');
      const r = cta ? cta.getBoundingClientRect() : card ? card.getBoundingClientRect() : null;
      return {
        key: document.querySelector('[data-onboarding]')?.getAttribute('data-onboarding-panel'),
        title: document.querySelector('[data-onboarding] h1')?.textContent ?? '',
        cta: cta ? cta.textContent.trim() : null,
        dots: dots.length,
        activeDot: dots.findIndex((d) => d.className.includes('w-8')),
        horizontal: document.documentElement.scrollWidth > window.innerWidth + 1,
        ctaOnScreen: r ? r.top >= 0 && r.bottom <= window.innerHeight + 1 && r.left >= -1 && r.right <= window.innerWidth + 1 : false,
        activation: !!card && !!document.querySelector('#lic-code'),
        activationCta: card ? [...card.querySelectorAll('button')].some((b) => b.textContent.includes('تفعيل وفتح التطبيق')) : false,
        skip: document.body.innerText.includes('تخطي'),
        mascot: [...document.images].filter((i) => !i.src.includes('app-icon') && !i.src.includes('/assets/')).length,
      };
    });

    let bad = 0;
    const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); if (!ok) bad++; };

    for (let i = 0; i < 6; i++) {
      const m = await measure();
      check(`panel ${i + 1} is ${PANEL_KEYS[i]}`, m.key === PANEL_KEYS[i], m.key);
      check(`panel ${i + 1} headline`, m.title === TITLES[i], m.title);
      check(`panel ${i + 1} dots track position`, m.dots === 6 && m.activeDot === i, `${m.dots} dots, active ${m.activeDot}`);
      check(`panel ${i + 1} no horizontal overflow`, !m.horizontal);
      check(`panel ${i + 1} no skip control`, !m.skip);
      check(`panel ${i + 1} no mascot art`, m.mascot === 0, String(m.mascot));
      if (i < 5) {
        check(`panel ${i + 1} CTA on screen`, m.ctaOnScreen && !!m.cta, m.cta ?? '');
        await page.screenshot({ path: `shots/onboarding-${i + 1}.png` });
        await page.click('[data-onboarding-cta]');
        await new Promise((r) => setTimeout(r, 450));
      } else {
        check('panel 6 is the real activation card (device code + code box)', m.activation);
        check('panel 6 activation button is the final CTA', m.activationCta);
        await page.screenshot({ path: 'shots/onboarding-6.png' });
        await page.evaluate(() => { const b = document.querySelector('[data-onboarding-activation]'); if (b) b.scrollTop = b.scrollHeight; });
        await page.screenshot({ path: 'shots/onboarding-6-bottom.png' });
      }
    }

    // 320px at 150% text must not overflow either.
    for (const key of ['welcome', 'stock', 'activation']) {
      await page.evaluate((k) => { window.localStorage.removeItem('fixmanager.onboarding.seen.v1'); }, key);
      await page.reload({ waitUntil: 'networkidle0' });
      await page.waitForSelector('[data-onboarding]');
      const target = PANEL_KEYS.indexOf(key);
      for (let i = 0; i < target; i++) { await page.click('[data-onboarding-cta]'); await new Promise((r) => setTimeout(r, 250)); }
      await page.setViewport({ width: 320, height: 640, isMobile: true, hasTouch: true });
      await page.evaluate(() => { document.documentElement.style.fontSize = '24px'; });
      await new Promise((r) => setTimeout(r, 300));
      const m = await measure();
      check(`320px/150% ${key}: no horizontal overflow`, !m.horizontal);
      await page.screenshot({ path: `shots/onboarding-320-${key}.png` });
      await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
      await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
    }

    // The flag: reaching the activation step stores it, and a relaunch goes straight to the activation card.
    const flag = await page.evaluate(() => window.localStorage.getItem('fixmanager.onboarding.seen.v1'));
    check('flag stored after the intro', flag === '1', String(flag));
    await page.reload({ waitUntil: 'networkidle0' });
    await page.waitForSelector('#lic-code', { timeout: 8000 });
    const after = await page.evaluate(() => ({ onboarding: !!document.querySelector('[data-onboarding]'), code: !!document.querySelector('#lic-code'), device: document.querySelector('#lic-device')?.textContent }));
    check('relaunch shows the plain activation card, not the intro', !after.onboarding && after.code && after.device === 'A1B2-C3D4-E5F6-7890-ABCD');
    await page.screenshot({ path: 'shots/onboarding-returning.png' });

    check('no page errors', errors.length === 0, errors[0] ?? '');
    process.exitCode = bad ? 1 : 0;
  } finally {
    if (browser) await browser.close();
    for (const p of children) try { process.kill(-p.pid, 'SIGTERM'); } catch {}
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
