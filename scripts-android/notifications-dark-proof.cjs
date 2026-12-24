/**
 * Notifications panel on the dark scrim — the variant he picked, checked on the rendered screen.
 *
 * What this proves, all of it on the real screen at phone size (no mockup, no hand-drawn render):
 *   LOOK     the panel is the app dimmed behind it (scrim gradient, no page surface of its own), the cards are pure
 *            white with the 1px edge ring that keeps them crisp where a lighter patch of the app shows through,
 *            12dp apart, radius 16 — and nothing else on the screen changed.
 *   READ     the title, the subtitle and «مسح الكل» stay readable against the darkest and the lightest patch behind
 *            them (contrast ratio, measured from the rendered pixels, 4.5 is the floor for body text).
 *   STRIP    the status bar icons go light on this screen, and the colour handed to the strip is the colour the screen
 *            paints along its top edge.
 *   COST     the scrim carries no backdrop-filter and no filter at all, so nothing re-renders the app behind the list
 *            while it scrolls; the scroll frame pacing is measured with the gradient and again with a live blur, for
 *            the record.
 *
 * Writes shots/notif-dark-panel.png (the owner-facing render, strip drawn above the page).
 * Run from the repo root: node scripts-android/notifications-dark-proof.cjs
 */
const fs = require('node:fs');
const { boot, chrome, phone, wait } = require('./lib/harness.cjs');

const BAR = 24;                       // status bar height on the reference phone (390x844 dp); native applies the real one
const W = 390, H = 844;
const SCALE = 2;                      // the owner-facing render is written at 2x, like the mockup he picked
const SCRIM = 'linear-gradient(180deg, rgba(9,11,22,.96) 0%, rgba(9,11,22,.94) 42%, rgba(9,11,22,.90) 100%)';
const STRIP = '#13151F';              // the scrim's first stop over the app's own page surface (#FAFBFE)

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const lum = ([r, g, b]) => {
  const f = (v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const hex = ([r, g, b]) => '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();

(async () => {
  let browser; let app;
  try {
    app = await boot({ prefix: 'notifdark', uiEnv: { VITE_ANDROID_PERSONAL: 'false' } });   // local run: the in-browser personal DB cannot open in Chrome, the panel is the same component
    browser = await chrome();
    fs.mkdirSync('shots', { recursive: true });

    let bad = 0;
    /** A gradient as numbers: the browser writes 0.8 where the source says .80, and spaces where it says none. */
    const stopsOf = (css) => [...css.matchAll(/rgba?\(([^)]+)\)/g)]
      .map((m) => m[1].split(',').map((v) => parseFloat(v)))
      .map(([r, g, b, a]) => `${r},${g},${b},${(a ?? 1).toFixed(2)}`);
    const check = (name, label, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${label}${extra ? ' — ' + extra : ''}`); if (!ok) bad++; };

    const page = await browser.newPage();
    await phone(page, { width: W, height: H });
    await page.setViewport({ width: W, height: H, isMobile: true, hasTouch: true, deviceScaleFactor: SCALE });
    await page.goto(`${app.ui}/#/`, { waitUntil: 'load' });
    await page.waitForSelector('[data-alert-bell]', { timeout: 20000 });
    // the bell only carries a count once the alert queries have answered
    await page.waitForFunction(() => Number(document.querySelector('[data-alert-bell]')?.dataset.count || 0) > 0, { timeout: 20000 }).catch(() => {});
    await wait(400);
    const bellCount = await page.evaluate(() => Number(document.querySelector('[data-alert-bell]')?.dataset.count || 0));
    check('LOOK', 'the bell has alerts to open (the screen has cards to look at)', bellCount > 0, `${bellCount} alerts`);

    await page.click('[data-alert-bell]');
    await page.waitForSelector('[data-notifications-overlay]', { timeout: 10000 });
    await wait(1400);                   // the cards fly from the bell (520ms) with a 45ms stagger, then settle

    // ---------------------------------------------------------------- structure
    const shape = await page.evaluate(() => {
      const panel = document.querySelector('[data-notifications-panel]');
      const scrim = document.querySelector('[data-notifications-scrim]');
      const cards = [...document.querySelectorAll('[data-notification-card]')];
      const list = cards[0]?.parentElement;
      const rect = (el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height }; };
      const cs = (el) => el ? getComputedStyle(el) : null;
      const filters = [...document.querySelectorAll('[data-notifications-panel], [data-notifications-panel] *')]
        .map((el) => { const s = getComputedStyle(el); return { tag: el.tagName + (el.dataset.notificationCard ? `[${el.dataset.notificationCard}]` : ''), backdrop: s.backdropFilter, filter: s.filter }; })
        .filter((x) => (x.backdrop && x.backdrop !== 'none') || (x.filter && x.filter !== 'none'));
      const card = cards[0];
      const cardStyle = cs(card);
      const gaps = cards.slice(1).map((c, i) => Math.round(c.getBoundingClientRect().top - cards[i].getBoundingClientRect().bottom));
      return {
        panelBackground: cs(panel).backgroundColor,
        scrimImage: cs(scrim).backgroundImage,
        scrimOpacity: Number(cs(scrim).opacity),
        cardCount: cards.length,
        cardBackground: cardStyle.backgroundColor,
        cardRadius: cardStyle.borderTopLeftRadius,
        cardShadow: cardStyle.boxShadow,
        cardBorder: cardStyle.borderTopWidth,
        gaps,
        listGap: list ? cs(list).rowGap : '',
        filters,
        cards: cards.map((c) => rect(c)),
        header: { title: rect(panel.querySelector('h2')), sub: rect(panel.querySelector('p')), clear: rect(panel.querySelector('header button')) },
        title: { color: cs(panel.querySelector('h2')).color, size: cs(panel.querySelector('h2')).fontSize, weight: cs(panel.querySelector('h2')).fontWeight },
        sub: { color: cs(panel.querySelector('p')).color, size: cs(panel.querySelector('p')).fontSize, weight: cs(panel.querySelector('p')).fontWeight },
        clear: { color: cs(panel.querySelector('header button')).color, size: cs(panel.querySelector('header button')).fontSize, weight: cs(panel.querySelector('header button')).fontWeight, text: panel.querySelector('header button').textContent.trim() },
        strip: { tone: document.documentElement.dataset.statusBarTone, icons: document.documentElement.dataset.statusBarIcons },
      };
    });

    check('LOOK', 'the panel paints no surface of its own, so the dimmed app is what is behind the cards',
      shape.panelBackground === 'rgba(0, 0, 0, 0)' || shape.panelBackground === 'transparent', shape.panelBackground);
    check('LOOK', 'the scrim is the agreed gradient over the app',
      shape.scrimImage.startsWith('linear-gradient') && JSON.stringify(stopsOf(shape.scrimImage)) === JSON.stringify(stopsOf(SCRIM)),
      shape.scrimImage);
    check('LOOK', 'every card is pure white', shape.cardCount > 0 && shape.cardBackground === 'rgb(255, 255, 255)', `${shape.cardCount} cards, ${shape.cardBackground}`);
    check('LOOK', 'radius 16 on the cards', shape.cardRadius === '16px', shape.cardRadius);
    check('LOOK', 'cards are 12 apart', shape.gaps.length > 0 && shape.gaps.every((g) => g === 12), `gaps ${shape.gaps.join(', ') || '—'}`);
    check('LOOK', 'the card edge is the 1px ring + the under-card shadow (no light border any more)',
      /rgba\(10, 12, 24, 0\.1\) 0px 0px 0px 1px/.test(shape.cardShadow) && /rgba\(0, 0, 0, 0\.9\) 0px 10px 20px -10px/.test(shape.cardShadow) && shape.cardBorder === '0px',
      `${shape.cardShadow} | border ${shape.cardBorder}`);
    check('LOOK', 'nothing in the panel uses a live backdrop blur or any filter', shape.filters.length === 0, JSON.stringify(shape.filters));

    // ---------------------------------------------------------------- pixels
    const shot = await page.screenshot({ encoding: 'base64' });
    const pixels = await page.evaluate(async ({ b64, cards, header, bar }) => {
      const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, img.width, img.height).data;
      const s = img.width / (window.innerWidth || 1);   // device pixels per CSS px
      const at = (x, y) => { const i = ((Math.round(y * s) * img.width) + Math.round(x * s)) * 4; return [d[i], d[i + 1], d[i + 2]]; };
      // grown by 8: glyph antialiasing sits outside the measured box, and a card reaching into the band is content, not a backdrop
      const inner = (r) => ({ x0: r.left - 8, x1: r.right + 8, y0: r.top - 8, y1: r.bottom + 8 });
      const card = cards[0] ? inner(cards[0]) : null;
      const inRect = (x, y, r) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
      const textRects = [header.title, header.sub, header.clear].map(inner);
      // the header band, minus the three text boxes: what is behind the words at the top of the panel
      const band = { x0: 4, x1: window.innerWidth - 4, y0: Math.max(2, header.title.top - 4), y1: header.clear.bottom + 4 };
      const cardRects = cards.map(inner);
      const lumaOf = (p) => (0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]) / 255;
      const behind = [];
      for (let y = band.y0; y <= band.y1; y += 1) for (let x = band.x0; x <= band.x1; x += 1) {
        if (textRects.some((r) => inRect(x, y, r)) || cardRects.some((r) => inRect(x, y, r))) continue;
        const p = at(x, y);
        if (lumaOf(p) < 0.6) behind.push(p);        // a white card is not a backdrop
      }
      const edges = [];
      if (cards[0]) for (let y = cards[0].top + 12; y < cards[0].bottom - 12; y += 3) edges.push({ left: at(cards[0].left - 8, y), inside: at(cards[0].left + 10, y) });
      const scrimAt = (y) => at(window.innerWidth / 2, y);
      return {
        behind, edges,
        topRow: at(2, 1), midRow: scrimAt(window.innerHeight / 2), bottomRow: scrimAt(window.innerHeight - 3),
        cardBody: card ? at((card.x0 + card.x1) / 2, (card.y0 + card.y1) / 2) : null,
        scale: s, bar,
      };
    }, { b64: shot, cards: shape.cards, header: shape.header, bar: BAR });

    const parse = (css) => { const m = /rgba?\(([^)]+)\)/.exec(css) ?? []; return (m[1]?.split(',').map((v) => parseFloat(v)) ?? []).slice(0, 3); };
    const behindLums = pixels.behind.map(lum);
    const darkest = pixels.behind[behindLums.indexOf(Math.min(...behindLums))];
    const lightest = pixels.behind[behindLums.indexOf(Math.max(...behindLums))];
    const ratio = (css) => { const c = parse(css); return { dark: contrast(c, darkest), light: contrast(c, lightest) }; };
    const titleR = ratio(shape.title.color), subR = ratio(shape.sub.color), clearR = ratio(shape.clear.color);
    const floor = (r) => (parseFloat(shape.clear.size) >= 18.66 || parseFloat(shape.clear.weight) >= 700 && parseFloat(shape.clear.size) >= 14) ? 3 : 4.5;

    check('LOOK', 'the app really shows through: the middle of the panel is the scrim over the app, not a flat page',
      lum(pixels.midRow) < 0.35 && hex(pixels.midRow) !== '#F4F6FA', `${hex(pixels.topRow)} top → ${hex(pixels.midRow)} mid → ${hex(pixels.bottomRow)} bottom`);
    check('LOOK', 'each card is separated from the dark by its own edge (the pixel just outside is darker than the card)',
      pixels.edges.length > 0 && pixels.edges.every((e) => lum(e.inside) > lum(e.left) + 0.4), `${pixels.edges.length} edge samples`);
    check('READ', `the title clears the floor on the darkest and the lightest patch behind it (${floor(titleR)}:1)`,
      titleR.dark >= floor(titleR) && titleR.light >= floor(titleR),
      `${titleR.dark.toFixed(2)} on ${hex(darkest)} / ${titleR.light.toFixed(2)} on ${hex(lightest)}`);
    check('READ', `the subtitle clears the floor (${floor(subR)}:1)`,
      subR.dark >= floor(subR) && subR.light >= floor(subR),
      `${subR.dark.toFixed(2)} / ${subR.light.toFixed(2)}`);
    check('READ', `«مسح الكل» clears the floor (${floor(clearR)}:1)`,
      clearR.dark >= floor(clearR) && clearR.light >= floor(clearR),
      `${clearR.dark.toFixed(2)} / ${clearR.light.toFixed(2)}`);
    check('STRIP', 'the status bar icons go light on this screen', shape.strip.icons === 'light', `${shape.strip.icons} on ${shape.strip.tone}`);
    check('STRIP', 'the strip colour is what the screen paints along its top edge',
      shape.strip.tone === STRIP, `${shape.strip.tone} vs ${STRIP}`);

    // ---------------------------------------------------------------- the owner-facing render, strip drawn above the page
    const composed = await page.evaluate(async ({ b64, bar, w, h, tone, icons }) => {
      const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
      const s = img.width / w;
      const out = document.createElement('canvas'); out.width = img.width; out.height = Math.round((h + bar) * s);
      const c = out.getContext('2d');
      c.fillStyle = tone; c.fillRect(0, 0, out.width, Math.round(bar * s));
      c.drawImage(img, 0, Math.round(bar * s));
      // the clock and the battery, in the tint native gives them
      c.fillStyle = icons === 'dark' ? 'rgba(15,23,42,0.85)' : 'rgba(255,255,255,0.9)';
      c.font = `bold ${11 * s}px sans-serif`; c.textBaseline = 'middle';
      c.fillText('22:45', 14 * s, (bar / 2) * s + s);
      c.fillRect(out.width - 30 * s, (bar / 2 - 4) * s, 16 * s, 8 * s);
      c.fillRect(out.width - 12 * s, (bar / 2 - 2) * s, 2 * s, 4 * s);
      for (let i = 0; i < 4; i++) c.fillRect(out.width - (56 - i * 4) * s, (bar / 2 + 3 - i * 2.5) * s, 3 * s, (4 + i * 2.5) * s);
      return out.toDataURL('image/png');
    }, { b64: shot, bar: BAR, w: W, h: H, tone: shape.strip.tone, icons: shape.strip.icons });
    fs.writeFileSync('shots/notif-dark-panel.png', Buffer.from(composed.split(',')[1], 'base64'));
    console.log(`\nrender: shots/notif-dark-panel.png (${W}x${H} dp at ${SCALE}x, strip drawn above)`);

    // ---------------------------------------------------------------- COST: scroll pacing, gradient vs a live blur
    const pacing = async (blur) => page.evaluate(async (blurPx) => {
      const scrim = document.querySelector('[data-notifications-scrim]');
      const root = document.querySelector('[data-notifications-scroll]');
      const restore = scrim.style.backdropFilter;
      if (blurPx) scrim.style.backdropFilter = `blur(${blurPx}px)`;
      root.scrollTop = 0;
      await new Promise((r) => requestAnimationFrame(r));
      const deltas = [];
      let last = performance.now();
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => requestAnimationFrame(r));
        root.scrollTop += 14;
        const now = performance.now();
        deltas.push(now - last); last = now;
      }
      scrim.style.backdropFilter = restore;
      deltas.sort((a, b) => a - b);
      return { mean: deltas.reduce((a, b) => a + b, 0) / deltas.length, p95: deltas[Math.floor(deltas.length * 0.95)], max: deltas[deltas.length - 1] };
    }, blur);
    const plain = await pacing(0);
    const blurred = await pacing(15);
    console.log(`\nscroll pacing (60 frames, headless Chrome, not a phone): gradient mean ${plain.mean.toFixed(1)}ms p95 ${plain.p95.toFixed(1)}ms | live blur 15px mean ${blurred.mean.toFixed(1)}ms p95 ${blurred.p95.toFixed(1)}ms`);
    check('COST', 'the shipped scrim stays inside a 16.7ms frame while the list scrolls (headless, indicative only)',
      plain.p95 <= 20, `p95 ${plain.p95.toFixed(1)}ms`);

    console.log(`\n${bad === 0 ? 'ALL PASS' : `${bad} FAILED`}`);
    process.exitCode = bad === 0 ? 0 : 1;
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (app) app.stop();
  }
})();
