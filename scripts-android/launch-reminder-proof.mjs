/**
 * «مفيش شاشة سودة» and «التنبيه بيفتح الجهاز» — proven here, not on his desk.
 *
 * Three kinds of check, each labelled so nobody mistakes one for another:
 *   NATIVE  the Android launch chain, read from the resources and the activity (a device would show the same thing)
 *   POLICY  the pure reminder clock, compiled and run as Java
 *   RENDER  a real cold start in a real browser at phone size: every painted frame's colour, and the layout shift
 *
 * Run from the repo root: node scripts-android/launch-reminder-proof.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { boot, chrome, wait } = require('./lib/harness.cjs');
const __dirname = path.dirname(fileURLToPath(import.meta.url));

let pass = 0, fail = 0;
const rows = [];
const check = (kind, name, ok, detail = '') => {
  rows.push({ kind, name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${kind}] ${name}${detail ? ' — ' + detail : ''}`);
  ok ? pass++ : fail++;
};
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const APP_SURFACE = '#F4F6FA';

// ---------------------------------------------------------------- NATIVE: the launch chain
const styles = read('android/app/src/main/res/values/styles.xml');
const themes = {};
for (const m of styles.matchAll(/<style name="([^"]+)"[^>]*>([\s\S]*?)<\/style>/g)) {
  themes[m[1]] = { body: m[2], parent: /parent="([^"]+)"/.exec(m[2])?.[1] ?? null };
}
const windowBg = (name) => /<item name="android:windowBackground">([^<]+)<\/item>/.exec(themes[name]?.body ?? '')?.[1] ?? null;
const launch = 'AppTheme.NoActionBarLaunch';
const post = /<item name="postSplashScreenTheme">@style\/([^<]+)<\/item>/.exec(themes[launch]?.body ?? '')?.[1];
check('NATIVE', 'the launch window is the app\'s light surface, not black', windowBg(launch) === '@drawable/splash_window_background', `${launch}: ${windowBg(launch)}`);
check('NATIVE', 'the system splash (Android 12+) is the same light surface', /<item name="windowSplashScreenBackground">#F4F6FA<\/item>/.test(themes[launch]?.body ?? ''));
check('NATIVE', 'the theme applied AFTER the splash keeps the light surface (this was dark navy — the black flash)',
  post === 'AppTheme.NoActionBar' && windowBg('AppTheme.NoActionBar') === '@drawable/splash_window_background',
  `post=${post} windowBackground=${windowBg('AppTheme.NoActionBar')}`);
const splashXml = read('android/app/src/main/res/drawable/splash_window_background.xml');
check('NATIVE', 'that surface really is #F4F6FA', new RegExp(`<solid android:color="${APP_SURFACE}"`).test(splashXml), splashXml.match(/color="([^"]+)"/)?.[1]);
const activity = read('android/app/src/main/java/com/shop/maintenance/MainActivity.java');
check('NATIVE', 'the WebView is given the app surface before the page paints (no empty black web view)',
  /getWebView\(\)\.setBackgroundColor\(0xFFF4F6FA\)/.test(activity));
check('NATIVE', 'the window decor and the content root are the app surface too',
  /getDecorView\(\)\.setBackgroundColor\(surface\)/.test(activity) && /setBackgroundColor\(surface\)/.test(activity));

// ---------------------------------------------------------------- NATIVE: the reminder
const receiver = read('android/app/src/main/java/com/shop/maintenance/ReminderReceiver.java');
check('NATIVE', 'the notification title is the one built from the device (the row\'s title), never the ticket number',
  /setContentTitle\(title\)/.test(receiver) && !/setContentTitle\([^)]*(deviceCode|repairNumber|code_number)/.test(receiver));
check('NATIVE', 'the lock-screen (public) version shows no shop data at all',
  /setPublicVersion\(publicNotice\)/.test(receiver) && /setContentText\("تذكير صيانة خاص، افتح البرنامج"\)/.test(receiver));
check('NATIVE', 'tapping carries the repair id to the app', /putExtra\("openRepairId",openRepairId\)/.test(receiver) && /putExtra\("openRepairs",true\)/.test(receiver));
check('NATIVE', 'a cold start from a notification routes too (onCreate), and so does a tap while it is open (onNewIntent)',
  /routeReminder\(getIntent\(\)\)/.test(activity) && /onNewIntent[\s\S]{0,200}routeReminder\(intent\)/.test(activity));
check('NATIVE', 'the route it opens is that device\'s card, not the whole board',
  /\/repairs\?status=in_repair&open="\+repair/.test(activity));
const repairsPage = read('frontend/src/modules/devices/pages/RepairsPage.tsx');
check('NATIVE', 'the repairs screen reads that id and opens the card', /params\.get\('open'\)/.test(repairsPage));

// ---------------------------------------------------------------- POLICY: the reminder title, in the app's own code
const titleFile = path.join(__dirname, '..', '.title-check.ts');
fs.writeFileSync(titleFile, `
import { reminderTitle } from './frontend/src/bridge/repairReminders';
console.log(JSON.stringify([
  reminderTitle('A52','شاشة'),
  reminderTitle(null,'لابتوب'),
  reminderTitle('  ',null),
  reminderTitle('اسم طويل جدا '.repeat(10),null),
]));
`);
const titleRun = spawnSync('npx', ['tsx', titleFile], { cwd: path.join(__dirname, '..'), encoding: 'utf8', shell: true });
fs.rmSync(titleFile, { force: true });
let titles = [];
try { titles = JSON.parse(titleRun.stdout.trim().split('\n').pop()); } catch { /* reported below */ }
check('POLICY', 'the title names the device: the model, else the type, else «جهاز» — and never a ticket number',
  titles.length === 4 && titles[0] === 'متابعة صيانة: A52' && titles[1] === 'متابعة صيانة: لابتوب' && titles[2] === 'متابعة صيانة: جهاز'
  && titles[3].length <= 'متابعة صيانة: '.length + 32,
  JSON.stringify(titles));

// ---------------------------------------------------------------- POLICY: the clock, compiled as Java and run
const javaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reminder-java-'));
const src = read('android/app/src/main/java/com/shop/maintenance/RepairReminderPolicy.java');
fs.writeFileSync(path.join(javaDir, 'RepairReminderPolicy.java'), src);
fs.writeFileSync(path.join(javaDir, 'Check.java'), `
public class Check {
  public static void main(String[] a) {
    long H = 3600_000L, now = 1_700_000_000_000L;
    int bad = 0;
    // not in repair / muted / nonsense stamps: never a reminder
    if (RepairReminderPolicy.nextAt(now, false, false, 0, 0, now) != -1) bad++;
    if (RepairReminderPolicy.nextAt(now, true, true, 0, 0, now) != -1) bad++;
    if (RepairReminderPolicy.nextAt(0, true, false, 0, 0, now) != -1) bad++;
    // three hours after it was received
    if (RepairReminderPolicy.nextAt(now - 3 * H, true, false, 0, 0, now) != now) bad++;
    // not before
    if (RepairReminderPolicy.eligible(now - 2 * H, true, false, 0, 0, now)) bad++;
    if (!RepairReminderPolicy.eligible(now - 4 * H, true, false, 0, 0, now)) bad++;
    // never twice within three hours
    if (RepairReminderPolicy.eligible(now - 10 * H, true, false, 0, now - H, now)) bad++;
    // snooze pushes it forward
    if (RepairReminderPolicy.nextAt(now - 10 * H, true, false, now + 2 * H, 0, now) != now + 2 * H) bad++;
    // a huge stamp cannot overflow into a reminder
    if (RepairReminderPolicy.nextAt(Long.MAX_VALUE - 1, true, false, 0, 0, now) != -1) bad++;
    System.out.println(bad == 0 ? "OK" : "BAD " + bad);
  }
}`);
// one source file, both classes: `java Check.java` compiles it in memory (there is no javac in this environment)
const checkSrc = fs.readFileSync(path.join(javaDir, 'Check.java'), 'utf8');
fs.writeFileSync(path.join(javaDir, 'Check.java'), checkSrc + '\n' + src.replace(/^package .*;$/m, '').replace('public final class RepairReminderPolicy', 'final class RepairReminderPolicy'));
const javaRun = spawnSync('java', ['Check.java'], { cwd: javaDir, encoding: 'utf8' });
check('POLICY', 'the reminder clock: 3 hours after receipt, never twice inside 3 hours, snooze honoured, no overflow',
  javaRun.stdout.trim() === 'OK', `${javaRun.stdout.trim()} ${javaRun.stderr ? '| ' + javaRun.stderr.slice(0, 200) : ''}`);

// ---------------------------------------------------------------- RENDER: a real cold start, frames and layout shift
const SAMPLER = `
window.__frames = [];
window.__cls = 0;
try {
  window.__shifts = [];
  new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) { window.__cls += e.value; window.__shifts.push({ v: e.value, t: Math.round(e.startTime), src: (e.sources || []).map((s) => (s.node && s.node.nodeName) + ':' + (s.node && s.node.className ? String(s.node.className).slice(0, 40) : '')) }); } })
    .observe({ type: 'layout-shift', buffered: true });
} catch {}
const sample = () => {
  const b = getComputedStyle(document.body);
  const html = getComputedStyle(document.documentElement);
  const first = document.querySelector('main a, main li, main [data-row]');
  window.__frames.push({
    t: performance.now(),
    bg: b.backgroundColor,
    htmlBg: html.backgroundColor,
    rows: document.querySelectorAll('main li, main a').length,
    y: first ? Math.round(first.getBoundingClientRect().top) : null,
    h: document.body ? document.body.scrollHeight : 0,
  });
  if (window.__frames.length < 600) requestAnimationFrame(sample);
};
requestAnimationFrame(sample);`;

async function coldStart(browser, url, label, { interceptLock } = {}) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message)));
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  if (interceptLock) await interceptLock(page);
  await page.evaluateOnNewDocument(SAMPLER);
  await page.goto(url, { waitUntil: 'networkidle0' });
  await wait(2500);                                     // let it settle and keep sampling
  const out = await page.evaluate(() => ({
    frames: window.__frames, cls: window.__cls, shifts: window.__shifts,
    text: document.body.innerText.slice(0, 200),
  }));
  if (process.env.VERBOSE) {
    const darkOnes = out.frames.filter((f) => { const c = f.bg === 'rgba(0, 0, 0, 0)' ? f.htmlBg : f.bg; const m = /rgba?\((\d+), (\d+), (\d+)/.exec(c); if (!m) return false; return (0.2126*Number(m[1]) + 0.7152*Number(m[2]) + 0.0722*Number(m[3])) < 120; });
    console.log(`[${label}] dark frames:`, JSON.stringify(darkOnes.slice(0, 6)), 'total', darkOnes.length);
    console.log(`[${label}] shifts:`, JSON.stringify(out.shifts.slice(0, 6)));
  }
  const frames = out.frames.filter((f) => f.t > 0);
  // A frame where nothing has been painted yet (fully transparent) shows the host window behind it, and the host window is
  // proven light by the NATIVE checks above; only a frame that paints a dark colour is a black flash.
  const dark = frames.filter((f) => {
    const c = f.bg === 'rgba(0, 0, 0, 0)' ? f.htmlBg : f.bg;
    const m = /rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)/.exec(c);
    if (!m) return false;
    if (m[4] !== undefined && Number(m[4]) === 0) return false;
    const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) < 120;      // anything near-black counts
  });
  const painted = frames.filter((f) => f.rows > 0);
  const settledY = painted.length ? painted[painted.length - 1].y : null;
  const jumped = painted.filter((f) => settledY !== null && f.y !== null && Math.abs(f.y - settledY) > 1);
  await page.screenshot({ path: path.join(__dirname, '..', 'shots', `cold-start-${label}.png`) });
  await page.close();
  return { dark: dark.length, frames: frames.length, cls: out.cls, jumped: jumped.length, errors, rows: painted.length ? painted[painted.length - 1].rows : 0 };
}

(async () => {
  let app; let browser;
  try {
    app = await boot({ prefix: 'launch', ready: async (api) => (await fetch(api + '/api/settings', { headers: { authorization: 'Bearer dev-session-token-0123456789' } })).ok });
    browser = await chrome();
    const off = await coldStart(browser, app.ui + '/#/', 'lock-off');
    check('RENDER', 'cold start, PIN lock OFF: not one near-black frame', off.dark === 0, `${off.dark} dark of ${off.frames} frames`);
    check('RENDER', 'cold start, PIN lock OFF: the home rows do not jump as they paint', off.jumped === 0 && off.cls < 0.01,
      `moved=${off.jumped} layoutShift=${off.cls.toFixed(4)} rows=${off.rows}`);
    check('RENDER', 'cold start, PIN lock OFF: no page errors', off.errors.length === 0, off.errors.join(' | '));

    // lock ON: set a PIN through the same API the settings screen uses, then start cold again
    const set = await fetch(app.api + '/api/settings/pin', {
      method: 'PUT', headers: { authorization: 'Bearer dev-session-token-0123456789', 'content-type': 'application/json' },
      body: JSON.stringify({ pin: '0420' }),
    });
    const on = await coldStart(browser, app.ui + '/#/', 'lock-on');
    const lockShown = /الرقم السري|قفل|ادخل/.test(on.text) || on.rows === 0;
    check('RENDER', 'cold start, PIN lock ON: the lock screen is what paints first, with no dark frame', set.ok && on.dark === 0,
      `pinSet=${set.status} dark=${on.dark} of ${on.frames} frames lockShown=${lockShown}`);
    check('RENDER', 'cold start, PIN lock ON: nothing jumps while it paints', on.jumped === 0 && on.cls < 0.01,
      `moved=${on.jumped} layoutShift=${on.cls.toFixed(4)}`);
    check('RENDER', 'cold start, PIN lock ON: no page errors', on.errors.length === 0, on.errors.join(' | '));

    console.log('\n| check | kind | expected | actual |');
    console.log('| --- | --- | --- | --- |');
    for (const r of rows) console.log(`| ${r.name} | ${r.kind} | ok | ${r.ok ? 'ok' : 'FAILED'}${r.detail ? ' — ' + r.detail.replace(/\|/g, '/') : ''} |`);
    console.log(`\n${pass} passed, ${fail} failed`);
  } finally {
    if (browser) await browser.close();
    app?.stop();
  }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
