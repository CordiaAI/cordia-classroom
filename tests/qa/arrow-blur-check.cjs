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
const ROUND5 = '.agent-cursor-arrow{filter:var(--cursor-shadow)!important}.agent-cursor-arrow-shadow{display:none!important}';
const NO_BLUR = '.agent-cursor-arrow-glass{backdrop-filter:none!important;-webkit-backdrop-filter:none!important}';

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
    await page.addStyleTag({ content: '#stripes{position:fixed;left:380px;top:360px;width:120px;height:90px;z-index:2147482000;background:repeating-linear-gradient(90deg,#000 0 2px,#fff 2px 4px)}#plain{position:fixed;left:600px;top:360px;width:120px;height:90px;z-index:2147482000;background:#fff}' });
    await page.evaluate(() => { for (const id of ['stripes', 'plain']) { const d = document.createElement('div'); d.id = id; document.body.appendChild(d); } });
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
    // The look over white: the two close-ups differ little (the shadow is the same token, around the same shape).
    const before = await sharp(path.join(OUT, `arrow-${theme}-white-before.png`)).raw().toBuffer();
    const after = await sharp(path.join(OUT, `arrow-${theme}-white-after.png`)).raw().toBuffer();
    let diff = 0; for (let i = 0; i < before.length; i += 1) diff += Math.abs(before[i] - after[i]);
    r.whiteMeanDiff = Number((diff / before.length).toFixed(2));
    // Side by side: before | after, stripes then white.
    const tiles = ['stripes-before', 'stripes-after', 'white-before', 'white-after'].map(name => path.join(OUT, `arrow-${theme}-${name}.png`));
    await sharp({ create: { width: 272 * 4 + 30, height: 320, channels: 4, background: '#888' } })
      .composite(tiles.map((input, index) => ({ input, left: index * 282, top: 0 })))
      .png().toFile(path.join(OUT, `arrow-blur-before-after-${theme}.png`));
    results[theme] = r;
    const blurred = r.stripesAfter < r.stripesNoBlur - 1;
    const wasNot = Math.abs(r.stripesBefore - r.stripesNoBlur) < 1;
    console.log(`${blurred ? 'ok  ' : 'FAIL'} ${theme}: stripes edge energy before ${r.stripesBefore} (no blur ${r.stripesNoBlur}), after ${r.stripesAfter}; look over white differs by ${r.whiteMeanDiff}/255 per channel${wasNot ? '' : ' (before was already blurring?)'}`);
    if (!blurred || r.whiteMeanDiff > 10) failed = true;
    await context.close();
  }
  fs.writeFileSync(path.join(OUT, 'arrow-blur.json'), JSON.stringify(results, null, 2));
  await browser.close();
  process.exit(failed ? 1 : 0);
})().catch(error => { console.error(error); process.exit(1); });
