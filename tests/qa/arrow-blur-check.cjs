// TU4a round 7 (re-review 6 M-2): the look is measured on the arrow's INTERIOR pixels (the shape inset 2px, so neither the
// white outline nor the shadow around it), over white, before (round 5's CSS) against now: per channel mean and the largest
// single-pixel difference, light and dark. The whole-clip mean hid a lighter fill inside white margins.
// TU4a round 6, re-review 5 L-2: the arrow's glass blurs the page under it (the soft shadow is no longer a filter on the
// glass's parent, which made the parent the glass's backdrop root). Before/after close-ups over 2px stripes and over
// white, and the stripes' edge energy (lower = blurred). "before" puts round 5's CSS back in the page.
//   BASE=http://localhost:3141 OUT=dir node tests/qa/arrow-blur-check.cjs   (1x: headless Chromium at 2x draws the backdrop blur weaker)
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const sharp = require(path.join(__dirname, '../../web/node_modules/sharp'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3141';
const OUT = process.env.OUT || '/tmp';
// Round 5's look put back: the shadow as a filter on the arrow, no shadow sibling, no shade layer in the glass.
const ROUND5 = '.agent-cursor-arrow{filter:var(--cursor-shadow)!important}.agent-cursor-arrow-shadow{display:none!important}.agent-cursor-arrow-glass{background:var(--cursor-sheen),var(--cursor-fill)!important}';
const EXTRA_CSS = process.env.EXTRA_CSS || ''; // candidate CSS tried on top of the build, without a rebuild
const ARROW = 'M2 1.5 L2 22.82 L7.58 17.57 L11.27 25.5 L14.95 23.94 L11.38 16.24 L18.74 16.24 Z';
const LIMIT = Number(process.env.INTERIOR_LIMIT || 5); // 5/255, Jude's round 7 bar
const NO_BLUR = '.agent-cursor-arrow-glass{backdrop-filter:none!important;-webkit-backdrop-filter:none!important}';

// The arrow inside the 34x40 clip (its tip at the page point, the clip starting 6px left and 8px above it), inset 2px.
async function interiorMask() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="34" height="40"><rect width="34" height="40" fill="black"/><g transform="translate(4 6.5)"><path d="${ARROW}" fill="white" stroke="black" stroke-width="4" stroke-linejoin="round"/></g></svg>`;
  const { data, info } = await sharp(Buffer.from(svg)).greyscale().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}
async function interior(rawBefore, rawAfter, mask) {
  const a = await sharp(rawBefore).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const b = await sharp(rawAfter).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const sum = [0, 0, 0]; const sumB = [0, 0, 0]; const diff = [0, 0, 0]; let max = 0; let n = 0;
  for (let i = 0; i < mask.data.length; i += 1) {
    if (mask.data[i] < 200) continue;
    n += 1;
    for (let c = 0; c < 3; c += 1) {
      const before = a.data[i * 3 + c]; const after = b.data[i * 3 + c];
      sum[c] += before; sumB[c] += after; diff[c] += Math.abs(before - after); max = Math.max(max, Math.abs(before - after));
    }
  }
  const round = list => list.map(value => Number((value / n).toFixed(2)));
  return { pixels: n, before: round(sum), after: round(sumB), meanDiff: round(diff), maxDiff: max };
}

async function energy(buffer) {
  const { data, info } = await sharp(buffer).greyscale().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  let sum = 0; let n = 0;
  for (let y = Math.floor(h * 0.3); y < Math.floor(h * 0.7); y += 1) for (let x = Math.floor(w * 0.3); x < Math.floor(w * 0.6); x += 1) { sum += Math.abs(data[y * w + x + 1] - data[y * w + x]); n += 1; }
  return Number((sum / n).toFixed(2));
}

(async () => {
  const browser = await chromium.launch();
  const results = {};
  let failed = false;
  for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: theme });
    const state = createState(true);
    state.newShell = true;
    state.meta = { cordia: { v: 1, at: Date.now(), used: ['agent-cursor'], done: [], tips: [], prefs: {}, wt: null } };
    await install(context, state);
    const page = await context.newPage();
    await page.goto(BASE + '/login');
    await page.evaluate(([token, user, look]) => {
      localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r');
      localStorage.setItem('theme', look); localStorage.setItem('cordiaShell', JSON.stringify({ user, on: true })); sessionStorage.setItem('cordiaCursorTest', '1');
    }, [TOKEN, USER, theme]);
    await page.goto(BASE + '/library');
    await page.waitForFunction(() => Boolean(window.cordiaCursor), null, { timeout: 60000 });
    await page.waitForTimeout(1500);
    if (EXTRA_CSS) await page.addStyleTag({ content: EXTRA_CSS });
    await page.addStyleTag({ content: '#stripes{position:fixed;left:380px;top:360px;width:120px;height:90px;z-index:2147482000;background:repeating-linear-gradient(90deg,#000 0 2px,#fff 2px 4px)}#plain{position:fixed;left:600px;top:360px;width:120px;height:90px;z-index:2147482000;background:#fff}' });
    await page.evaluate(() => { for (const id of ['stripes', 'plain']) { const d = document.createElement('div'); d.id = id; document.body.appendChild(d); } });
    const raws = {};
    const shoot = async (x, name, css = '') => {
      const tag = css ? await page.addStyleTag({ content: css }) : null;
      // Move off and back so the compositor draws the glass's backdrop afresh with this CSS.
      await page.evaluate(([px]) => window.cordiaCursor.pose({ x: px + 1, y: 375, caption: '' }), [x]);
      await page.waitForTimeout(600);
      await page.evaluate(([px]) => window.cordiaCursor.pose({ x: px, y: 375, caption: '' }), [x]);
      await page.waitForTimeout(700);
      const raw = await page.screenshot({ clip: { x: x - 6, y: 367, width: 34, height: 40 } }); // 1x, as re-review 5 measured
      const big = await sharp(raw).resize(272, 320, { kernel: 'nearest' }).png().toBuffer();
      fs.writeFileSync(path.join(OUT, `arrow-${theme}-${name}.png`), big);
      const value = await energy(raw);
      raws[name] = raw;
      if (tag) await tag.evaluate(element => element.remove());
      return value;
    };
    // As shipped first: a filter put on the parent and taken off again can leave a stale backdrop behind in Chromium.
    const r = {};
    r.stripesAfter = await shoot(400, 'stripes-after');
    await shoot(620, 'white-after');
    r.stripesBefore = await shoot(400, 'stripes-before', ROUND5);
    r.stripesNoBlur = await shoot(400, 'stripes-noblur', NO_BLUR);
    await shoot(620, 'white-before', ROUND5);
    // The look over white, INTERIOR pixels only: now against round 5's look (the one Jude approved).
    const mask = await interiorMask();
    r.interior = await interior(raws['white-before'], raws['white-after'], mask);
    r.whiteMeanDiff = Number((r.interior.meanDiff.reduce((a, b) => a + b, 0) / 3).toFixed(2));
    // Side by side: before | after, stripes then white.
    const tiles = ['stripes-before', 'stripes-after', 'white-before', 'white-after'].map(name => path.join(OUT, `arrow-${theme}-${name}.png`));
    await sharp({ create: { width: 272 * 4 + 30, height: 320, channels: 4, background: '#888' } })
      .composite(tiles.map((input, index) => ({ input, left: index * 282, top: 0 })))
      .png().toFile(path.join(OUT, `arrow-blur-before-after-${theme}.png`));
    results[theme] = r;
    const blurred = r.stripesAfter < r.stripesNoBlur - 1;
    const wasNot = Math.abs(r.stripesBefore - r.stripesNoBlur) < 1;
    const look = Math.max(...r.interior.meanDiff) <= LIMIT;
    console.log(`${blurred ? 'ok  ' : 'FAIL'} ${theme}: stripes edge energy before ${r.stripesBefore} (no blur ${r.stripesNoBlur}), after ${r.stripesAfter}${wasNot ? '' : ' (before was already blurring?)'}`);
    console.log(`${look ? 'ok  ' : 'FAIL'} ${theme}: interior over white (${r.interior.pixels} px) RGB before ${r.interior.before.join(',')} after ${r.interior.after.join(',')}; mean difference ${r.interior.meanDiff.join(',')}/255 (limit ${LIMIT}), largest single pixel ${r.interior.maxDiff}`);
    if (!blurred || !look) failed = true;
    await context.close();
  }
  fs.writeFileSync(path.join(OUT, 'arrow-blur.json'), JSON.stringify(results, null, 2));
  await browser.close();
  process.exit(failed ? 1 : 0);
})().catch(error => { console.error(error); process.exit(1); });
