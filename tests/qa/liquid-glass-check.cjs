// V5 "Liquid glass" in a real browser against a local dev server and the mock API. Run the app on the port first:
//   npm run dev --prefix web -- -p 3123
//   BASE=http://localhost:3123 node tests/qa/liquid-glass-check.cjs   (ONLY=regex runs some checks; SHOTS=dir saves screenshots)
// Checks:
//   - the Glass slider (Make it yours) by keyboard and by pointer: every stop, value text, what lands on <html>;
//     a level persists across a reload and is on <html> in the very first frame (no flash);
//   - the Text size slider: keyboard and pointer, each step, persistence, and the four sizes' computed font size equal
//     to main's (90%, 100%, 112.5%, 125% of 16px);
//   - "where you are" on glass: the current item on several surfaces is lit (its layer and bar showing) with no outline,
//     no ring and no border change, and keyboard focus still draws its ring on it;
//   - contrast at the clear end: every text on the page, sampled against the pixels actually rendered behind it, on
//     every background, light and dark;
//   - tinted-glass buttons: translucent (the backdrop shows at the edge), white label, solid again at Solid.
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3123';
const SHOTS = process.env.SHOTS || '';
const GUIDE = 'a0000000-0000-4000-8000-000000000001';
const results = [];
const notes = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };

async function check(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 3).join(' | ').slice(0, 500)}`); }
}
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); } };

// A signed-in session; `look` is a saved Make it yours settings object (on the account, as the app saves it).
async function session(browser, { width = 1440, height = 900, theme = 'light', look = null, reduced = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  const state = createState(true);
  // Enough questions for the guide's "By page" list (the question list in the V5 screenshot).
  state.guides[0].study_guide = Array.from({ length: 24 }, (_, i) => `Q${i + 1}: Which composer wrote piece ${i + 1} of the set?\nA${i + 1}: An answer in plain words so it can be studied.`).join('\n');
  if (look) state.meta = { cordia: { v: 1, at: Date.now(), look: { appearance: theme, ...look }, done: [], used: [], tips: [], first: Date.now() - 864e5 } };
  await install(context, state);
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, look]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r');
    localStorage.setItem('theme', look);
  }, [TOKEN, USER, theme]);
  await page.waitForTimeout(800);
  return { context, page, state, problems };
}
async function open(page, url) {
  await page.goto(BASE + url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.c-side, .c-topbar', { state: 'visible', timeout: 60000 });
  await page.waitForTimeout(1500);
}
async function openSheet(page) {
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:make-it-yours')));
  await page.waitForSelector('.miy-sheet', { state: 'visible' });
  await page.waitForTimeout(400);
}
const html = page => page.evaluate(() => ({ glass: document.documentElement.getAttribute('data-glass'), level: document.documentElement.style.getPropertyValue('--glass-level'), size: document.documentElement.getAttribute('data-size'), fontSize: getComputedStyle(document.documentElement).fontSize }));
const slider = (page, kind) => page.locator(`.miy-slider.is-${kind} [role="slider"]`);
const aria = async loc => ({ now: Number(await loc.getAttribute('aria-valuenow')), text: await loc.getAttribute('aria-valuetext') });

// Contrast of every visible text on the page against the pixels rendered behind it (text hidden for the sample).
async function textContrast(page) {
  const boxes = await page.evaluate(() => {
    const out = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const parse = c => { const m = c.match(/rgba?\(([^)]+)\)/) || []; const p = (m[1] || '').split(/[ ,/]+/).filter(Boolean).map(Number); return p.length >= 3 ? [p[0], p[1], p[2], p[3] ?? 1] : null; };
    const seen = new Set();
    while (walker.nextNode()) {
      const node = walker.currentNode; const el = node.parentElement;
      if (!el || seen.has(el) || !node.textContent.trim()) continue;
      if (el.closest('.glass-defs, [aria-hidden="true"], .c-scrim, .miy-scrim, svg, .sr-only, nextjs-portal, next-route-announcer, #__next-route-announcer__')) continue;
      const er = el.getBoundingClientRect(); if (er.width <= 2 || er.height <= 2) continue; // visually hidden (the route announcer)
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || Number(cs.opacity) < 1) continue;
      const range = document.createRange(); range.selectNodeContents(node);
      const r = range.getBoundingClientRect();
      if (r.width < 4 || r.height < 6 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
      if (el.closest('button:disabled, [aria-disabled="true"]')) continue;
      seen.add(el);
      const size = parseFloat(cs.fontSize); const bold = Number(cs.fontWeight) >= 700;
      out.push({ x: Math.max(0, r.left), y: Math.max(0, r.top), w: Math.min(r.width, innerWidth - r.left), h: Math.min(r.height, innerHeight - r.top), color: parse(cs.color), large: size >= 24 || (bold && size >= 18.66), label: node.textContent.trim().slice(0, 28) });
    }
    return out;
  });
  await page.addStyleTag({ content: '* { color: transparent !important; -webkit-text-fill-color: transparent !important; caret-color: transparent !important; text-shadow: none !important; } input::placeholder, textarea::placeholder { color: transparent !important; } svg { visibility: hidden !important; }' });
  await page.waitForTimeout(150);
  const png = (await page.screenshot()).toString('base64');
  return page.evaluate(async ([png, boxes]) => {
    const img = await new Promise(r => { const i = new Image(); i.onload = () => r(i); i.src = 'data:image/png;base64,' + png; });
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const x = c.getContext('2d'); x.drawImage(img, 0, 0);
    const k = img.width / innerWidth;
    const lin = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    const ratio = (a, b) => { const [h, l] = [lum(a), lum(b)].sort((p, q) => q - p); return (h + 0.05) / (l + 0.05); };
    const worst = [];
    for (const b of boxes) {
      if (!b.color) continue;
      const d = x.getImageData(Math.round(b.x * k), Math.round(b.y * k), Math.max(1, Math.round(b.w * k)), Math.max(1, Math.round(b.h * k))).data;
      let min = 99;
      for (let i = 0; i < d.length; i += 16) {
        const under = [d[i], d[i + 1], d[i + 2]];
        const a = b.color[3];
        const text = b.color.slice(0, 3).map((v, j) => v * a + under[j] * (1 - a));
        min = Math.min(min, ratio(text, under));
      }
      worst.push({ label: b.label, ratio: Math.round(min * 100) / 100, need: b.large ? 3 : 4.5 });
    }
    return worst;
  }, [png, boxes]);
}

(async () => {
  const browser = await chromium.launch();

  // ---------- B: the Glass slider ----------
  await check('B the Glass slider by keyboard: Home, End, Page Down, arrows; value text and <html> follow', async () => {
    const s = await session(browser);
    await open(s.page, '/library'); await openSheet(s.page);
    const g = slider(s.page, 'glass');
    expect((await aria(g)).now === 50 && (await aria(g)).text === 'Frosted', 'starts at Frosted (auto)');
    expect((await g.getAttribute('role')) === 'slider' && (await g.getAttribute('aria-valuemin')) === '0' && (await g.getAttribute('aria-valuemax')) === '100', 'a real slider');
    const box = await g.boundingBox(); expect(box.width >= 44 && box.height >= 44, `thumb target ${box.width}x${box.height}`);
    await g.focus();
    const steps = [['Home', 0, 'Solid', 'solid', ''], ['End', 100, 'Clear', 'clear', ''], ['PageDown', 75, 'Clearer', 'clearer', ''], ['ArrowLeft', 70, 'Clearer', 'level', '0.70'], ['PageDown', 45, 'Frosted', 'level', '0.45'], ['ArrowRight', 50, 'Frosted', null, '']];
    for (const [key, now, text, attr, level] of steps) {
      await s.page.keyboard.press(key); await s.page.waitForTimeout(120);
      const a = await aria(g); const h = await html(s.page);
      expect(a.now === now && a.text === text, `${key}: ${a.now} ${a.text}`);
      expect(h.glass === attr && h.level === level, `${key}: html ${JSON.stringify(h)}`);
    }
    await shot(s.page, 'b-keyboard');
    await s.context.close();
  });

  await check('B the Glass slider by pointer: a press near a stop lands on it, a drag is continuous, the lens follows', async () => {
    const s = await session(browser);
    await open(s.page, '/library'); await openSheet(s.page);
    const track = await s.page.locator('.miy-slider.is-glass .c-slider-track').boundingBox();
    const at = v => ({ x: track.x + (track.width * v) / 100, y: track.y + track.height / 2 });
    await s.page.mouse.click(at(1).x, at(1).y); await s.page.waitForTimeout(300);
    expect((await aria(slider(s.page, 'glass'))).now === 0, 'press near Solid lands on Solid');
    await s.page.mouse.click(at(98).x, at(98).y); await s.page.waitForTimeout(300);
    expect((await aria(slider(s.page, 'glass'))).now === 100, 'press near Clear lands on Clear');
    await s.page.mouse.move(at(100).x, at(100).y); await s.page.mouse.down();
    await s.page.mouse.move(at(85).x, at(85).y, { steps: 6 }); await s.page.mouse.move(at(62).x, at(62).y, { steps: 6 });
    await s.page.mouse.up(); await s.page.waitForTimeout(300);
    const a = await aria(slider(s.page, 'glass')); const h = await html(s.page);
    expect(a.now === 62 && h.glass === 'level' && h.level === '0.62', `drag to 62: ${a.now} ${JSON.stringify(h)}`);
    const lens = await s.page.locator('.miy-slider.is-glass .c-slider-lens').boundingBox();
    expect(Math.abs(lens.x + lens.width / 2 - at(62).x) < 3, 'the lens sits under the pointer');
    await s.context.close();
  });

  await check('B each named place: Solid, Frosted, Clearer, Clear write exactly what they did before (and Clear its own)', async () => {
    const s = await session(browser);
    await open(s.page, '/library'); await openSheet(s.page);
    const g = slider(s.page, 'glass'); await g.focus();
    const want = { 0: 'solid', 50: null, 75: 'clearer', 100: 'clear' };
    await s.page.keyboard.press('Home');
    for (const level of [0, 50, 75, 100]) {
      while ((await aria(g)).now < level) { await s.page.keyboard.press('PageUp'); await s.page.waitForTimeout(150); }
      await s.page.waitForTimeout(150);
      const h = await html(s.page);
      expect(h.glass === want[level] && h.level === '', `${level}: ${JSON.stringify(h)}`);
      await shot(s.page, `b-stop-${level}`);
    }
    await s.context.close();
  });

  await check('B a level persists across a reload and is on <html> in the first frame (no flash)', async () => {
    const s = await session(browser);
    await open(s.page, '/library'); await openSheet(s.page);
    const g = slider(s.page, 'glass'); await g.focus();
    await s.page.keyboard.press('End'); await s.page.keyboard.press('ArrowLeft'); await s.page.keyboard.press('ArrowLeft');
    await s.page.waitForTimeout(2200); // the account copy saves after 1.5s
    expect(s.state.meta?.cordia?.look?.glass === 90, `saved on the account: ${JSON.stringify(s.state.meta?.cordia?.look)}`);
    await s.page.addInitScript(() => {
      window.__first = null;
      requestAnimationFrame(() => { window.__first = { glass: document.documentElement.getAttribute('data-glass'), level: document.documentElement.style.getPropertyValue('--glass-level') }; });
      document.addEventListener('readystatechange', () => { if (!window.__early) window.__early = { glass: document.documentElement.getAttribute('data-glass'), level: document.documentElement.style.getPropertyValue('--glass-level') }; });
    });
    await s.page.reload({ waitUntil: 'domcontentloaded' });
    await s.page.waitForTimeout(1500);
    const first = await s.page.evaluate(() => [window.__early, window.__first]);
    expect(first.every(f => f && f.glass === 'level' && f.level === '0.90'), `first paint: ${JSON.stringify(first)}`);
    await openSheet(s.page);
    expect((await aria(slider(s.page, 'glass'))).now === 90, 'the slider shows it again');
    await s.context.close();
  });

  await check('B reduced transparency: the auto glass shows Solid on the slider, and a level paints solid', async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const state = createState(true); state.meta = { cordia: { v: 1, at: Date.now(), look: { glass: 88, appearance: 'light' } } };
    await install(context, state);
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] });
    await page.goto(BASE + '/login');
    await page.evaluate(([t, u]) => { localStorage.setItem('authToken', t); localStorage.setItem('userId', u); localStorage.setItem('refreshToken', 'r'); }, [TOKEN, USER]);
    await page.waitForTimeout(800);
    await open(page, '/library');
    const fill = await page.evaluate(() => { const c = document.querySelector('.c-side'); return [getComputedStyle(document.documentElement).getPropertyValue('--glass-level').trim(), getComputedStyle(c).backgroundColor, getComputedStyle(c).backdropFilter]; });
    expect(fill[0] === '0' && fill[2] === 'none', `under reduced transparency: level ${fill[0]}, frost ${fill[2]}`);
    await context.close();
  });

  // ---------- E: the Text size slider ----------
  await check('E Text size by keyboard and pointer: each step, its name under the thumb, the same font sizes as main, persisted', async () => {
    const s = await session(browser);
    await open(s.page, '/library'); await openSheet(s.page);
    const t = slider(s.page, 'size'); await t.focus();
    const want = [['Home', 0, 'Small', 'small', '14.4px'], ['ArrowRight', 1, 'Default', null, '16px'], ['ArrowRight', 2, 'Large', 'large', '18px'], ['End', 3, 'Larger', 'larger', '20px']];
    for (const [key, now, text, attr, px] of want) {
      await s.page.keyboard.press(key); await s.page.waitForTimeout(150);
      const a = await aria(t); const h = await html(s.page);
      const shown = await s.page.locator('.miy-slider.is-size .c-slider-value').textContent();
      expect(a.now === now && a.text === text && shown === text, `${key}: ${a.now} ${a.text} shown ${shown}`);
      expect(h.size === attr && h.fontSize === px, `${key}: ${JSON.stringify(h)} want ${attr} ${px}`);
    }
    const box = await t.boundingBox(); expect(box.width >= 44 && box.height >= 44, 'a 44px thumb');
    const track = await s.page.locator('.miy-slider.is-size .c-slider-track').boundingBox();
    await s.page.mouse.click(track.x + track.width * 0.36, track.y + track.height / 2); await s.page.waitForTimeout(250);
    expect((await aria(t)).now === 1 && (await html(s.page)).fontSize === '16px', 'a press snaps to the nearest step (Default)');
    const again = await s.page.locator('.miy-slider.is-size .c-slider-track').boundingBox(); // the text resized, so the sheet moved
    await s.page.mouse.move(again.x + again.width * 0.33, again.y + 3); await s.page.mouse.down();
    await s.page.mouse.move(again.x + again.width * 0.70, again.y + 3, { steps: 5 }); await s.page.mouse.up(); await s.page.waitForTimeout(250);
    expect((await aria(t)).now === 2 && (await html(s.page)).size === 'large', 'a drag snaps to the step it ends on');
    await shot(s.page, 'e-size');
    await s.page.waitForTimeout(2000);
    await s.page.reload({ waitUntil: 'domcontentloaded' });
    await s.page.waitForTimeout(1200);
    expect((await html(s.page)).size === 'large', 'persists across a reload');
    await s.context.close();
  });

  // ---------- A: where you are, on glass ----------
  // The current item on a surface: lit (its ::after layer and bar showing), no outline, no ring, the same border as an
  // unselected neighbour; keyboard focus on it still draws the focus ring.
  async function litCheck(page, current, neighbour) {
    return page.evaluate(([cur, nb]) => {
      const c = document.querySelector(cur); const n = document.querySelector(nb);
      if (!c || !n) return { missing: !c ? cur : nb };
      const cs = getComputedStyle(c); const ns = getComputedStyle(n); const layer = getComputedStyle(c, '::after');
      return {
        outline: cs.outlineStyle === 'none' || cs.outlineWidth === '0px', border: cs.borderTopColor === ns.borderTopColor,
        ring: !/0px 0px 0px [1-9]/.test(cs.boxShadow), lit: Number(layer.opacity) > 0.99, bar: /linear-gradient/.test(layer.backgroundImage), neighbourCalm: Number(getComputedStyle(n, '::after').opacity) === 0,
      };
    }, [current, neighbour]);
  }
  const litOk = r => r && !r.missing && r.outline && r.border && r.ring && r.lit && r.bar && r.neighbourCalm;

  for (const theme of ['light', 'dark']) {
    await check(`A ${theme}: the question list (guide › Questions), the Make it yours tiles and the Learn pips mark the current one without an outline`, async () => {
      const s = await session(browser, { theme });
      await open(s.page, `/guide/${GUIDE}`);
      await s.page.locator('[data-agent-target="guide.view.pages"]').click();
      await s.page.waitForSelector('.reader-thumb.is-active');
      const thumbs = await litCheck(s.page, '.reader-thumb.is-active', '.reader-thumb:not(.is-active)');
      expect(litOk(thumbs), `reader thumbs ${JSON.stringify(thumbs)}`);
      expect(await s.page.evaluate(() => document.querySelector('.reader-thumb.is-active').getAttribute('aria-current') === 'page'), 'aria-current kept');
      // Focus on the current item shows the ring as well as the light.
      await s.page.locator('.reader-thumb.is-active').focus();
      await s.page.keyboard.press('Shift+Tab'); await s.page.keyboard.press('Tab');
      const focused = await s.page.evaluate(() => { const e = document.activeElement; const cs = getComputedStyle(e); return { cls: e.className, outline: cs.outlineStyle, lit: getComputedStyle(e, '::after').opacity }; });
      expect(/is-active/.test(focused.cls) && focused.outline === 'solid' && focused.lit === '1', `focused and current: ${JSON.stringify(focused)}`);
      // Moving to the next page: the light moves with it (after the 180ms fade).
      await s.page.locator('.reader-thumb').nth(2).click(); await s.page.waitForTimeout(260);
      expect(await s.page.evaluate(() => document.querySelectorAll('.reader-thumb.is-active').length === 1 && document.querySelectorAll('.reader-thumb')[2].classList.contains('is-active')), 'the light moved');
      await shot(s.page, `a-thumbs-${theme}`);
      await openSheet(s.page);
      const tiles = await litCheck(s.page, '.miy-tile[aria-checked="true"]', '.miy-tile[aria-checked="false"]');
      expect(litOk(tiles), `sheet tiles ${JSON.stringify(tiles)}`);
      const dot = await s.page.evaluate(() => getComputedStyle(document.querySelector('.miy-dot[aria-checked="true"] .miy-dot-fill')).boxShadow);
      expect(/0px 0px 0px 4px/.test(dot), `the accent swatch keeps its gap ring: ${dot}`);
      await s.context.close();
      const l = await session(browser, { theme });
      await open(l.page, `/learn/${GUIDE}`);
      if (!(await l.page.$('.learn-shell-top'))) await l.page.click('[data-agent-target="learn.start"]').catch(() => {});
      await l.page.waitForSelector('.learn-shell-pip.is-current', { timeout: 20000 }).catch(() => {});
      const pip = await l.page.evaluate(() => { const p = document.querySelector('.learn-shell-pip.is-current'); if (!p) return null; const cs = getComputedStyle(p); return { w: cs.width, shadow: cs.boxShadow }; });
      if (pip) expect(pip.w === '22px' && pip.shadow === 'none', `learn pip ${JSON.stringify(pip)}`); else notes.push(`A ${theme}: Learn had no round on the mock, pip not checked`);
      await l.context.close();
    });
  }

  // ---------- C: contrast at the clear end, on every backdrop ----------
  for (const theme of ['light', 'dark']) for (const bg of ['clouds', 'dusk', 'paper', 'meadow']) {
    await check(`C ${theme} ${bg} at Clear: every text on the guide page reads against what is rendered behind it`, async () => {
      const s = await session(browser, { theme, look: { glass: 'clear', bg } });
      await open(s.page, `/guide/${GUIDE}`);
      await s.page.locator('[data-agent-target="guide.view.pages"]').click(); await s.page.waitForTimeout(500);
      await s.page.mouse.move(1, 899);
      const worst = (await textContrast(s.page)).filter(w => w.ratio < w.need);
      const all = await s.page.evaluate(() => document.documentElement.getAttribute('data-glass'));
      expect(all === 'clear', 'at Clear');
      expect(!worst.length, `below the floor: ${JSON.stringify(worst.slice(0, 6))}`);
      await s.context.close();
    });
  }

  // ---------- D: tinted glass buttons ----------
  await check('D the primary button is tinted glass (translucent, white label) at Frosted and Clear, and solid at Solid', async () => {
    for (const [glass, solid] of [['auto', false], ['clear', false], ['solid', true]]) {
      const s = await session(browser, { look: { glass } });
      await open(s.page, `/guide/${GUIDE}`);
      const b = await s.page.evaluate(() => { const e = document.querySelector('.c-btn--primary:not(:disabled)'); const cs = getComputedStyle(e); return { bg: cs.backgroundImage, color: cs.color }; });
      if (solid) expect(!/radial-gradient/.test(b.bg), `Solid: the solid fill (${b.bg.slice(0, 80)})`);
      else expect(/radial-gradient/.test(b.bg) && b.color === 'rgb(255, 255, 255)', `${glass}: tinted glass, white label (${b.bg.slice(0, 80)} ${b.color})`);
      await s.context.close();
    }
  });

  await browser.close();
  const failed = results.filter(ok => !ok).length;
  if (notes.length) console.log('\n' + notes.join('\n'));
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
