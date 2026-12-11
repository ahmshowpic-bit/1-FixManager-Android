/**
 * Shared harness for the phone proofs. Every proof used to boot the dev API and the Android-personal UI itself,
 * copy the same CORS headers and hand-write the same licence fixtures: ~20 copies of the same 8 lines. This is
 * the one copy. A proof asks for what it needs and gets back the URLs and a stop().
 *
 * Run from the repo root (the proofs chdir there through `npm test`).
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const puppeteer = require('puppeteer-core');

const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
/** The headers every intercepted API reply needs, because the UI runs on another port. */
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PUT,DELETE' };

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Boot the dev API (real SQLite over a temp dir) and the Vite UI in Android-personal mode.
 * `ready(apiUrl)` adds a proof-specific readiness check; the default waits for the UI to answer.
 */
async function boot({ seed = 'demo', apiPort = 4000, uiPort = 5173, apiEnv = {}, uiEnv = {}, ready, prefix = 'proof', timeoutMs = 30000 } = {}) {
  const dir = fs.mkdtempSync(`/tmp/${prefix}-`);
  const children = [];
  const start = (cmd, args, extra) => {
    const p = spawn(cmd, args, { env: { ...process.env, ...extra }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    p.stdout.on('data', () => {}); p.stderr.on('data', () => {});
    children.push(p);
  };
  start('node', ['--import', 'tsx', 'backend/src/dev/dev-server.ts'], { DEV_DATA_DIR: dir, SEED: seed, ...(apiPort === 4000 ? {} : { PORT: String(apiPort) }), ...apiEnv });
  start('npm', ['--prefix', 'frontend', 'run', 'dev', '--', '--host', '127.0.0.1', '--port', String(uiPort)], { VITE_ANDROID_PERSONAL: 'true', ...uiEnv });

  const ui = `http://127.0.0.1:${uiPort}`, api = `http://127.0.0.1:${apiPort}`;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { if ((await fetch(ui)).ok && (!ready || (await ready(api)))) break; } catch {}
    await wait(250);
  }
  const stop = () => { for (const p of children) try { process.kill(-p.pid, 'SIGTERM'); } catch {} };
  return { dir, ui, api, stop, children };
}

/** A headless Chrome for a phone-sized proof. */
async function chrome() {
  return puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
}

/** The reference phone: 390x844 dp, touch, mobile. */
async function phone(page, { width = 390, height = 844, scale = 1 } = {}) {
  await page.setViewport({ width, height, isMobile: true, hasTouch: true });
  if (scale !== 1) await page.evaluate((s) => { document.documentElement.style.fontSize = 16 * s + 'px'; }, scale);
  return page;
}

/** A JSON reply for an intercepted request, with the CORS headers the UI needs. */
const json = (request, body, status = 200) => request.respond({ status, headers: CORS, contentType: 'application/json', body: JSON.stringify(body) });
const preflight = (request) => request.respond({ status: 204, headers: CORS });
/** The licence payload the app reads on boot. `state: 'none'` is the activation/intro screen. */
const license = (data) => ({ success: true, data: { state: 'active', message: '', deviceId: 'A1B2-C3D4-E5F6-7890-ABCD', owner: null, expiresAt: null, daysLeft: null, activations: 1, ...data } });

module.exports = { boot, chrome, phone, json, preflight, license, wait, CORS, CHROME };
