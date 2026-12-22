// The guide's ... menu and the composer's class picker in 8 cells each: desktop 1440x900 / phone 390x844 x light / dark x
// Clouds / wallpaper. Also measures menu-text contrast (WCAG AA 4.5:1) in every cell: the menu's own pixels are read with its
// text hidden, and the ink colour is compared with the darkest and the brightest of them.
//   BASE=http://localhost:3202 PHOTO=/path/photo.jpg OUT=/some/dir CHROME=/usr/bin/google-chrome node tests/qa/menu-matrix.cjs
const fs = require('fs');
const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { openCell } = require('./matrix-setup.cjs');
const { createState } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3202';
const OUT = process.env.OUT || path.join(__dirname, 'out');
const PHOTO = process.env.PHOTO;
const GUIDE = '/guide/a0000000-0000-4000-8000-000000000002';
fs.mkdirSync(OUT, { recursive: true });

const SCENES = {
  guide: { url: GUIDE, menu: '.c-menu.is-floating', open: async page => { await page.click('button[aria-label="Guide actions"]'); } },
  classpicker: { url: '/home', menu: '.tutor-select-options, .c-menu.is-floating', open: async page => { await page.locator('.c-class-picker, .tutor-select-trigger').first().click(); } },
};
const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const ratio = (a, b) => { const [hi, lo] = lum(a) > lum(b) ? [a, b] : [b, a]; return (lum(hi) + 0.05) / (lum(lo) + 0.05); };

(async () => {
  const sharp = (() => { try { return require(path.join(__dirname, '../../web/node_modules/sharp')); } catch { return null; } })();
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  const rows = [];
  for (const [scene, spec] of Object.entries(SCENES)) for (const device of ['desktop', 'phone']) for (const scheme of ['light', 'dark']) for (const bg of ['clouds', 'wallpaper']) {
    const { context, page } = await openCell(browser, { base: BASE, device, scheme, bg, photo: PHOTO, state: createState(true) });
    await page.goto(BASE + spec.url); await page.waitForTimeout(2500);
    await spec.open(page); await page.waitForTimeout(700);
    const tag = `${scene}-${device}-${scheme}-${bg}`;
    await page.screenshot({ path: path.join(OUT, `${tag}.png`) });
    // Contrast: the rectangle of every text run in the menu, its ink colour, then the menu's own pixels under that
    // rectangle with the text hidden (frost, sky and wallpaper included). The worst pair of ink and darkest or brightest pixel counts.
    const runs = await page.evaluate(sel => {
      const out = []; const root = document.querySelector(sel);
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent.trim()) continue;
        const range = document.createRange(); range.selectNodeContents(node);
        const r = range.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) continue;
        out.push({ x: r.x, y: r.y, w: r.width, h: r.height, color: getComputedStyle(node.parentElement).color });
      }
      return out;
    }, spec.menu);
    await page.addStyleTag({ content: `${spec.menu.split(',').map(s => s.trim() + ' *').join(',')} { color: transparent !important; text-shadow: none !important; }` });
    const buffer = await page.screenshot();
    const scale = 2; let darkest = null; let brightest = null; let worst = null; let worstInk = '';
    if (sharp) {
      const { data, info } = await sharp(buffer).raw().toBuffer({ resolveWithObject: true });
      for (const run of runs) {
        const rgb = (run.color.match(/\d+(\.\d+)?/g) || []).slice(0, 3).map(Number);
        let lo = null; let hi = null;
        for (let y = Math.floor(run.y * scale); y < Math.ceil((run.y + run.h) * scale); y += 2) for (let x = Math.floor(run.x * scale); x < Math.ceil((run.x + run.w) * scale); x += 2) {
          const i = (y * info.width + x) * info.channels; const px = [data[i], data[i + 1], data[i + 2]];
          if (!lo || lum(px) < lum(lo)) lo = px; if (!hi || lum(px) > lum(hi)) hi = px;
        }
        if (!lo) continue;
        const r = Math.min(ratio(rgb, lo), ratio(rgb, hi));
        if (worst === null || r < worst) { worst = r; worstInk = rgb.join(','); darkest = lo; brightest = hi; }
      }
    }
    rows.push({ tag, ink: worstInk, darkest: darkest && darkest.join(','), brightest: brightest && brightest.join(','), worst: worst && worst.toFixed(2) });
    console.log(`${worst && worst < 4.5 ? 'LOW ' : 'ok  '} ${tag} ink=${worstInk} darkest=${darkest} brightest=${brightest} worst=${worst && worst.toFixed(2)}:1`);
    await context.close();
  }
  await browser.close();
  fs.writeFileSync(path.join(OUT, 'contrast.json'), JSON.stringify(rows, null, 1));
  if (rows.some(row => row.worst && Number(row.worst) < 4.5)) process.exit(1);
})().catch(error => { console.error(error); process.exit(1); });
