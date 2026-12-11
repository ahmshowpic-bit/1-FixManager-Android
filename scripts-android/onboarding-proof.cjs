/**
 * First-launch intro (onboarding) proof: six panels render in the activation screen's place, every panel fits the
 * phone with no vertical scrolling (dots and CTA always on screen) at 390x844, 360x800 and 320x640 at 100% and
 * 150% text, the last panel is the real activation card, and the stored flag keeps a returning device out.
 * Run from the repo root: node scripts-android/onboarding-proof.cjs
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const puppeteer = require('puppeteer-core');

const TITLES = ['أهلاً بيك في فيكس مانجر', 'من الاستلام للتسليم', 'بلّغ عميلك على واتساب', 'قطعتك وفلوسك تحت عينك', 'بياناتك في أمان', 'فعّل التطبيق'];
const KEYS = ['welcome', 'workflow', 'whatsapp', 'stock', 'safety', 'activation'];
const CARDS = { workflow: 4, whatsapp: 4, stock: 6, safety: 3 };
const SIZES = [[390, 844, 1], [360, 800, 1], [320, 640, 1], [390, 844, 1.5], [360, 800, 1.5], [320, 640, 1.5]];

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

    const measure = () => page.evaluate(() => {
      const body = document.querySelector('.ob-body');
      const cta = document.querySelector('[data-onboarding-cta]');
      const dots = document.querySelector('[data-onboarding-dots]');
      const card = document.querySelector('[data-onboarding-activation]');
      const br = body.getBoundingClientRect();
      const inView = (r) => r && r.top >= -1 && r.bottom <= window.innerHeight + 1 && r.left >= -1 && r.right <= window.innerWidth + 1;
      return {
        key: document.querySelector('[data-onboarding]')?.getAttribute('data-onboarding-panel'),
        title: document.querySelector('.ob-title')?.textContent ?? '',
        dots: document.querySelectorAll('[data-onboarding-dots] > span').length,
        activeDot: [...document.querySelectorAll('[data-onboarding-dots] > span')].findIndex((d) => d.hasAttribute('data-on')),
        cards: document.querySelectorAll('[data-onboarding-card]').length,
        chips: document.querySelectorAll('[data-onboarding-chip]').length,
        cta: cta ? cta.textContent.trim() : null,
        scrolls: body.scrollHeight > body.clientHeight + 1,
        overflow: body.scrollHeight - body.clientHeight,
        contentInside: card ? card.getBoundingClientRect().bottom <= br.bottom + 1 : true,
        zoom: card ? (card.style.zoom || '1') : null,
        dotsOnScreen: inView(dots?.getBoundingClientRect()),
        ctaOnScreen: inView(cta?.getBoundingClientRect()),
        activation: !!card && !!document.querySelector('#lic-code'),
        activationCta: card ? [...card.querySelectorAll('button')].some((b) => b.textContent.includes('تفعيل وفتح التطبيق')) : false,
        banned: ['تخطي', 'مدير وفني', 'وضع المدير', 'وضع الفني', 'وضع للمدير', 'وضع للفني'].filter((w) => document.body.innerText.includes(w)),
        mascot: [...document.images].filter((i) => !i.src.includes('app-icon')).length,
        clipped: [...document.querySelectorAll('[data-onboarding-card]')].filter((c) => {
          const cr = c.getBoundingClientRect();
          if (c.scrollHeight > c.clientHeight + 1) return true;
          return [...c.querySelectorAll('.ob-label, .ob-tile, .ob-step')].some((e) => {
            const r = e.getBoundingClientRect();
            return r.bottom > cr.bottom + 1 || r.top < cr.top - 1 || r.right > cr.right + 1 || r.left < cr.left - 1;
          });
        }).length,
      };
    });

    let bad = 0;
    const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); if (!ok) bad++; };
    const reset = async (w, h, scale) => {
      await page.setViewport({ width: w, height: h, isMobile: true, hasTouch: true });
      await page.evaluate(() => { try { window.localStorage.removeItem('fixmanager.onboarding.seen.v1'); } catch {} document.documentElement.style.fontSize = ''; });
      await page.reload({ waitUntil: 'networkidle0' });
      await page.waitForSelector('[data-onboarding]');
      await page.evaluate((s) => { document.documentElement.style.fontSize = 16 * s + 'px'; }, scale);
      await new Promise((r) => setTimeout(r, 600));
    };

    await page.goto('http://127.0.0.1:5173/', { waitUntil: 'networkidle0' });
    // Full walk on the reference phone, with screenshots for the owner.
    await reset(390, 844, 1);
    for (let i = 0; i < 6; i++) {
      const m = await measure();
      check(`panel ${i + 1} is ${KEYS[i]}`, m.key === KEYS[i], m.key);
      check(`panel ${i + 1} headline`, m.title === TITLES[i], m.title);
      check(`panel ${i + 1} dots`, m.dots === 6 && m.activeDot === i, `${m.dots} dots, active ${m.activeDot}`);
      check(`panel ${i + 1} no vertical scroll`, !m.scrolls, `overflow ${m.overflow}px`);
      check(`panel ${i + 1} dots and CTA on screen`, m.dotsOnScreen && (i === 5 || m.ctaOnScreen));
      check(`panel ${i + 1} no skip / no manager-technician copy`, m.banned.length === 0, m.banned.join(', '));
      check(`panel ${i + 1} no mascot art`, m.mascot === 0, String(m.mascot));
      if (CARDS[KEYS[i]]) check(`panel ${i + 1} has ${CARDS[KEYS[i]]} cards`, m.cards === CARDS[KEYS[i]], String(m.cards));
      if (CARDS[KEYS[i]]) check(`panel ${i + 1} cards not clipped`, m.clipped === 0, String(m.clipped));
      if (i === 0) check('panel 1 has the three guarantee chips', m.chips === 3, String(m.chips));
      if (i < 5) check(`panel ${i + 1} CTA label`, !!m.cta, m.cta ?? '');
      if (i === 5) {
        check('panel 6 is the real activation card', m.activation);
        check('panel 6 activation button is the final CTA', m.activationCta);
        check('panel 6 card fully inside the panel', m.contentInside, `zoom ${m.zoom}`);
      }
      await page.screenshot({ path: `shots/onboarding-${i + 1}.png` });
      if (i < 5) { await page.click('[data-onboarding-cta]'); await new Promise((r) => setTimeout(r, 450)); }
    }

    // Every panel on every phone size, at 100% and 150% text.
    for (const [w, h, scale] of SIZES) {
      await reset(w, h, scale);
      for (let i = 0; i < 6; i++) {
        const m = await measure();
        check(`${w}x${h}@${scale * 100}% panel ${i + 1} fits without scrolling`, !m.scrolls && m.dotsOnScreen && (i === 5 ? m.contentInside : m.ctaOnScreen), `overflow ${m.overflow}px, zoom ${m.zoom ?? '-'}`);
        check(`${w}x${h}@${scale * 100}% panel ${i + 1} cards not clipped`, m.clipped === 0, String(m.clipped));
        if (w === 320 && scale === 1.5 && i >= 3 && i <= 4) await page.screenshot({ path: `shots/onboarding-320-${KEYS[i]}.png` });
        if (i < 5) { await page.click('[data-onboarding-cta]'); await new Promise((r) => setTimeout(r, 400)); }
      }
      if (scale === 1.5) await page.screenshot({ path: `shots/onboarding-${w}x${h}-150-activation.png` });
    }

    // The flag: reaching the activation step stores it, and a relaunch goes straight to the activation card.
    await reset(390, 844, 1);
    for (let i = 0; i < 5; i++) { await page.click('[data-onboarding-cta]'); await new Promise((r) => setTimeout(r, 300)); }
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
