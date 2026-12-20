/**
 * Frame-by-frame trace of the layout shift on the home screen: every painted frame from mount until two seconds after,
 * the box of every tracked node, then the FIRST frame where a box moves and the ancestor whose height changed there.
 * Prints the mover by node and what appeared at that moment, so the fix goes to the real cause and not to its children.
 *
 * Run from the repo root: node scripts-android/shift-trace.mjs [lock|nolock]
 */
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { boot, chrome, wait } = require('./lib/harness.cjs');
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const SAMPLER = `
window.__t = [];
const key = (el) => {
  const cls = (el.className && typeof el.className === 'string' ? el.className : '').split(' ').slice(0, 3).join('.');
  const txt = (el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 24);
  return el.tagName + (cls ? '.' + cls : '') + (txt ? '|' + txt : '');
};
const tracked = () => {
  const out = [];
  const root = document.querySelector('main') || document.body;
  const add = (el, label) => { if (el) out.push([label + ' ' + key(el), el]); };
  add(root, 'ROOT');
  if (root === document.body) {
    // no <main> (the lock screen fills the window): walk the body itself, same depth
    let d2 = 0;
    const walkBody = (el, d) => {
      if (d > 4) return;
      for (const c of el.children) {
        if (!(c instanceof HTMLElement)) continue;
        const r = c.getBoundingClientRect();
        if (r.height === 0 && r.width === 0) continue;
        out.push([('D' + d + ' ') + key(c), c]);
        walkBody(c, d + 1);
      }
    };
    walkBody(document.body, 0);
    return out.slice(0, 120);
  }
  let depth = 0;
  const walk = (el, d) => {
    if (d > 4) return;
    for (const c of el.children) {
      if (!(c instanceof HTMLElement)) continue;
      const r = c.getBoundingClientRect();
      if (r.height === 0 && r.width === 0) continue;
      out.push([('D' + d + ' ') + key(c), c]);
      walk(c, d + 1);
    }
  };
  walk(root, 0);
  return out.slice(0, 120);
};
const sample = () => {
  const frame = { t: Math.round(performance.now()), boxes: {}, sizes: {} };
  for (const [id, el] of tracked()) {
    const r = el.getBoundingClientRect();
    frame.boxes[id] = [Math.round(r.x * 2) / 2, Math.round(r.y * 2) / 2, Math.round(r.width * 2) / 2, Math.round(r.height * 2) / 2];
  }
  frame.scroll = [document.documentElement.scrollWidth, document.documentElement.clientWidth, window.scrollY];
  window.__t.push(frame);
  if (window.__t.length < 900) requestAnimationFrame(sample);
};
requestAnimationFrame(sample);`;

const mode = process.argv[2] === 'lock' ? 'lock' : 'nolock';
let app; let browser;
try {
  app = await boot({ prefix: 'shift', ready: async (api) => (await fetch(api + '/api/settings', { headers: { authorization: 'Bearer dev-session-token-0123456789' } })).ok });
  if (mode === 'lock') {
    await fetch(app.api + '/api/settings/pin', { method: 'PUT', headers: { authorization: 'Bearer dev-session-token-0123456789', 'content-type': 'application/json' }, body: JSON.stringify({ pin: '0420' }) });
  }
  browser = await chrome();
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await page.evaluateOnNewDocument(SAMPLER);
  await page.goto(app.ui + '/#/', { waitUntil: 'networkidle0' });
  await wait(2500);
  const frames = await page.evaluate(() => window.__t);

  // ignore the very first frames (no app content yet: the UA's default body margin going away is not the shift he sees)
  const mountIdx = frames.findIndex((f) => Object.keys(f.boxes).some((id) => id.startsWith('D') && f.boxes[id][3] > 100));
  const isContent = (id) => id.startsWith('D');
  // every frame where app content moved, with the ancestor that changed in the same frame
  const events = [];
  for (let i = Math.max(1, mountIdx + 1); i < frames.length; i++) {
    const a = frames[i - 1].boxes, b = frames[i].boxes;
    const movedIds = Object.keys(b).filter((id) => isContent(id) && a[id] && Math.abs(a[id][1] - b[id][1]) > 0.5);
    if (!movedIds.length) continue;
    const resized = Object.keys(b).filter((id) => a[id] && Math.abs(a[id][3] - b[id][3]) > 0.5);
    const appeared = Object.keys(b).filter((id) => !a[id]);
    const vanished = Object.keys(a).filter((id) => !b[id]);
    const dy = Math.max(...movedIds.map((id) => Math.abs(a[id][1] - b[id][1])));
    events.push({ i, t: frames[i].t, dy, movedIds, resized, appeared, vanished, before: a, after: b });
  }
  events.sort((x, y) => y.dy - x.dy);
  const first = events.length ? events[0].i : -1;
  if (events.length) {
    console.log(`[${mode}] ${events.length} frames with movement; the biggest ${Math.min(3, events.length)}:`);
    for (const e of events.slice(0, 3)) {
      console.log(`\n  frame ${e.i} t=${e.t}ms  biggest move ${e.dy}px`);
      console.log(`  RESIZED:  ${e.resized.slice(0, 6).join(' | ') || '(none)'}`);
      for (const id of e.resized.slice(0, 4)) console.log(`      ${id}: h ${e.before[id]?.[3]} -> ${e.after[id]?.[3]}`);
      console.log(`  APPEARED: ${e.appeared.slice(0, 6).join(' | ') || '(none)'}`);
      for (const id of e.appeared.slice(0, 4)) console.log(`      ${id}: h=${e.after[id][3]} y=${e.after[id][1]}`);
      console.log(`  VANISHED: ${e.vanished.slice(0, 6).join(' | ') || '(none)'}`);
      console.log(`  MOVED:    ${e.movedIds.slice(0, 6).map((id) => `${id} y ${e.before[id][1]}->${e.after[id][1]}`).join(' | ')}`);
    }
  }
  if (first < 0) { console.log(`[${mode}] no box moved after mount`); }
  else if (false) {
    const a = frames[first - 1], b = frames[first];
    const moved = Object.keys(b.boxes).filter((id) => a.boxes[id] && Math.abs(a.boxes[id][1] - b.boxes[id][1]) > 0.5)
      .map((id) => `${id}  y ${a.boxes[id][1]} -> ${b.boxes[id][1]}`);
    const resized = Object.keys(b.boxes).filter((id) => a.boxes[id] && Math.abs(a.boxes[id][3] - b.boxes[id][3]) > 0.5)
      .map((id) => `${id}  h ${a.boxes[id][3]} -> ${b.boxes[id][3]}`);
    const appeared = Object.keys(b.boxes).filter((id) => !a.boxes[id]).map((id) => `${id}  h=${b.boxes[id][3]}`);
    const vanished = Object.keys(a.boxes).filter((id) => !b.boxes[id]).map((id) => `${id}  (was h=${a.boxes[id][3]})`);
    console.log(`[${mode}] first move at frame ${first} (t=${b.t}ms, mount≈${frames[0].t}ms)`);
    console.log(`  RESIZED (the ancestor that changed):\n    ${resized.join('\n    ') || '(none)'}`);
    console.log(`  APPEARED:\n    ${appeared.join('\n    ') || '(none)'}`);
    console.log(`  VANISHED:\n    ${vanished.join('\n    ') || '(none)'}`);
    console.log(`  MOVED (first 12):\n    ${moved.slice(0, 12).join('\n    ') || '(none)'}`);
    console.log(`  scroll ${JSON.stringify(a.scroll)} -> ${JSON.stringify(b.scroll)}`);
  }
  await page.screenshot({ path: path.join(__dirname, '..', 'shots', `shift-${mode}.png`) });
} finally {
  if (browser) await browser.close();
  app?.stop();
}
