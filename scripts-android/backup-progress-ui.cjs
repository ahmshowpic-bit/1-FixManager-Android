/**
 * The phone card's copy in progress, as he will see it.
 *
 * The defect it guards: «إنشاء نسخة» on 1.0.124 showed a disabled button and nothing else while the phone packed and
 * compressed a 77.6 MB database, so the press read as a hang. This drives the real card at a phone viewport in RTL,
 * through every state the user can see, and keeps the screenshots as the evidence.
 *
 * The stages are published through the DEV-only window.__fmBackupRun handle (lib/backupRun.ts), because on a dev
 * server the copy is answered by the desktop API instead of the Android bridge. The POST itself is intercepted and
 * left hanging, which is exactly the "copy still running" the card has to make visible.
 *
 * Run from the repo root: node scripts-android/backup-progress-ui.cjs
 */
const fs = require('node:fs');
const { boot, chrome, wait, CORS } = require('./lib/harness.cjs');

const OUT = process.env.SHOT_DIR || 'shots';
const stage = async (page, phase, fraction) => page.evaluate((p, f) => window.__fmBackupRun.publish(p, f), phase, fraction);
const shot = async (page, name, width) => {
  await page.setViewport({ width, height: 844, isMobile: true, hasTouch: true });
  await wait(120);
  const file = `${OUT}/backup-progress-${name}-${width}.png`;
  await page.screenshot({ path: file });
  return file;
};
const cardText = (page) => page.evaluate(() => (document.querySelector('[data-backup-progress]')?.innerText ?? '').replace(/\s+/g, ' ').trim());
const barWidth = (page) => page.evaluate(() => {
  const bar = document.querySelector('[data-backup-progress] .rounded-full > div');
  return bar ? Math.round((bar.getBoundingClientRect().width / bar.parentElement.getBoundingClientRect().width) * 100) : -1;
});
const button = (page) => page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('button')).find((x) => /إنشاء النسخة|إنشاء نسخة/.test(x.innerText));
  return b ? { text: b.innerText.trim(), disabled: b.disabled } : null;
});

(async () => {
  let browser, app;
  try {
    app = await boot({ prefix: 'backup-progress', ready: async (api) => (await fetch(api + '/api/suppliers', { headers: { authorization: 'Bearer dev-session-token-0123456789' } })).ok });
    browser = await chrome();
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    let posted = 0;
    await page.setRequestInterception(true);
    page.on('request', (r) => {
      if (r.method() === 'OPTIONS') return r.continue();
      if (r.url().endsWith('/license/status')) return r.respond({ headers: CORS, status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { state: 'active', deviceId: 'A1B2-C3D4-E5F6-7890-ABCD', owner: 'تجربة', expiresAt: '2027-11-24', daysLeft: 365, activations: 1, message: 'تجربة' } }) });
      // The copy never answers: the card must carry the whole wait on its own.
      if (r.url().endsWith('/settings/backups') && r.method() === 'POST') { posted++; return; }
      if (r.url().endsWith('/settings/backups')) return r.respond({ headers: CORS, status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) });
      r.continue();
    });
    await page.goto('http://127.0.0.1:5173/#/settings', { waitUntil: 'networkidle0' });
    await page.evaluate(() => { window.Capacitor = { isNativePlatform: () => true }; });
    await page.evaluate(() => Array.from(document.querySelectorAll('button')).find((x) => x.innerText.trim() === 'إنشاء نسخة').click());
    // First press on a fresh install asks for the four digits, then carries on into the same copy.
    await page.waitForFunction(() => !!document.querySelector('input[inputmode="numeric"]'), { timeout: 10000 });
    await page.type('input[inputmode="numeric"]', '0123');
    await page.evaluate(() => Array.from(document.querySelectorAll('button')).find((x) => x.innerText.trim() === 'إنشاء النسخة').click());
    for (let i = 0; i < 40 && !posted; i++) await wait(100);
    if (posted !== 1) throw new Error('the copy was never requested (posted=' + posted + ')');

    await page.waitForSelector('[data-backup-progress]', { timeout: 5000 });
    const shots = [];
    const seen = [];

    // 1) The stage that was completely silent before: preparing the data.
    seen.push(await cardText(page));
    shots.push(await shot(page, 'export', 390));
    const firstButton = await button(page);
    if (!firstButton?.disabled || !firstButton.text.includes('جارٍ إنشاء النسخة')) throw new Error('the button does not show the copy is running: ' + JSON.stringify(firstButton));

    // 2) Packing: the number must move, and the bar with it.
    await stage(page, 'export', 1);
    await stage(page, 'pack', 0.26);
    await wait(150);
    seen.push(await cardText(page));
    const w40 = await barWidth(page);
    shots.push(await shot(page, 'pack-40', 390));
    shots.push(await shot(page, 'pack-40', 320));

    // 3) Sealing.
    await stage(page, 'seal', 0.5);
    await wait(150);
    seen.push(await cardText(page));
    shots.push(await shot(page, 'seal', 390));

    // 4) The 90 s bound: advance the clock instead of sitting here for a minute and a half.
    await page.evaluate(() => { const now = Date.now(); Date.now = () => now + 120000; });
    await page.waitForFunction(() => (document.querySelector('[data-backup-progress]')?.innerText ?? '').includes('التقدم متوقف'), { timeout: 8000 });
    seen.push(await cardText(page));
    shots.push(await shot(page, 'stalled', 390));

    const report = { seen, shots, percentAtPack: w40 };
    console.log(JSON.stringify(report, null, 2));
    if (!seen[0].includes('تجهيز بيانات النسخة')) throw new Error('the export stage has no words: ' + seen[0]);
    if (!/ضغط النسخة/.test(seen[1]) || !seen[1].includes('40%')) throw new Error('the packing stage is not a moving number: ' + seen[1]);
    if (!seen[2].includes('تشفير النسخة')) throw new Error('the seal stage has no words: ' + seen[2]);
    if (!seen[3].includes('التقدم متوقف')) throw new Error('the stall bound never showed: ' + seen[3]);
    if (Math.abs(w40 - 40) > 6) throw new Error('the bar does not track the number: ' + w40 + '%');
    for (const f of shots) if (!fs.existsSync(f)) throw new Error('missing screenshot ' + f);
    console.log('PASS the card shows every stage of the copy, a moving percentage, a bar that tracks it, a disabled button, and the 90 s stall line — screenshots in ' + OUT);
  } finally { if (browser) await browser.close(); app?.stop(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
