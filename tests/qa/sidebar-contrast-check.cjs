// The new shell's sidebar over the student's own photo: every word and icon in it is 4.5:1 or better, open and folded,
// light and dark, at each see-through Glass level, over a busy photo, a black one, a white one, a fine black and white
// pattern and two calm ones. Each photo is measured by lib/photoFrost.mjs, as the app does, so the thinned floor and
// blur are what is checked.
//   cd web && npx next build && npx next start -p 3201;  BASE=http://localhost:3201 node tests/qa/sidebar-contrast-check.cjs
// CHROME=<path> picks the browser. Each word is measured against the worst pixel behind it, with the words hidden.
const { chromium } = require('playwright');
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const fs = require('fs');
const FROST = fs.readFileSync(`${__dirname}/../../web/lib/photoFrost.mjs`, 'utf8');
const BASE = process.env.BASE || 'http://localhost:3201';
const LEVELS = ['clear', 'level:0.9', 'clearer', 'frosted'];

const svg = body => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="900">${body}</svg>`)}")`;
const tiles = Array.from({ length: 29 * 18 }, (_, i) => `<rect x="${(i % 29) * 50}" y="${Math.floor(i / 29) * 50}" width="50" height="50" fill="${['black', 'white', 'red', 'blue', 'gold', 'black', 'white'][(i * 5 + Math.floor(i / 29) * 3) % 7]}"/>`);
// 2px black squares: detail far finer than the sidebar's blur at Clear.
const checks = '<pattern id="p" width="4" height="4" patternUnits="userSpaceOnUse"><rect width="4" height="4" fill="white"/><path d="M0 0h2v2H0zM2 2h2v2H2z"/></pattern><rect width="1440" height="900" fill="url(#p)"/>';
const flat = fill => `<rect width="1440" height="900" fill="${fill}"/>`;
const PHOTOS = { busy: svg(tiles.join('')), black: svg(flat('black')), white: svg(flat('white')), fine: svg(checks), 'calm pale': svg(flat('#b4bcb6')), 'calm deep': svg(flat('#3c4640')) };

// Every visible word and icon in the sidebar: its box and its colour.
function readItems() {
  const side = document.querySelector('.c-side');
  const frame = side.getBoundingClientRect();
  const context = document.createElement('canvas').getContext('2d');
  const items = [];
  const shown = element => { for (let node = element; node !== side; node = node.parentElement) { const style = getComputedStyle(node); if (style.visibility === 'hidden' || style.opacity === '0') return false; } return true; };
  const add = (box, right, color, name) => {
    const x = Math.max(box.x, frame.x); const y = Math.max(box.y, frame.y);
    const width = Math.min(right, frame.right) - x; const height = Math.min(box.bottom, frame.bottom) - y;
    if (width <= 2 || height <= 2) return;
    context.clearRect(0, 0, 1, 1); context.fillStyle = color; context.fillRect(0, 0, 1, 1);
    items.push({ x, y, width, height, name, color: [...context.getImageData(0, 0, 1, 1).data] });
  };
  const words = document.createTreeWalker(side, NodeFilter.SHOW_TEXT);
  while (words.nextNode()) {
    const { data, parentElement } = words.currentNode;
    if (!data.trim() || !shown(parentElement)) continue;
    const range = document.createRange(); range.selectNodeContents(words.currentNode);
    const box = range.getBoundingClientRect();
    add(box, Math.min(box.right, parentElement.getBoundingClientRect().right), getComputedStyle(parentElement).color, data.trim());
  }
  for (const icon of side.querySelectorAll('svg')) {
    if (!shown(icon)) continue;
    const style = getComputedStyle(icon.querySelector('path, circle, line, rect, polyline') || icon);
    const box = icon.getBoundingClientRect();
    add(box, box.right, style.stroke === 'none' ? style.fill : style.stroke, `icon ${icon.closest('[aria-label]')?.getAttribute('aria-label') || icon.closest('a, button')?.textContent || ''}`);
  }
  return items;
}

async function worst([image, items]) {
  const picture = new Image(); picture.src = `data:image/png;base64,${image}`; await picture.decode();
  const canvas = document.createElement('canvas'); canvas.width = picture.width; canvas.height = picture.height;
  const context = canvas.getContext('2d'); context.drawImage(picture, 0, 0);
  const linear = value => (value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4);
  const light = ([r, g, b]) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  return items.map(({ x, y, width, height, name, color }) => {
    const { data } = context.getImageData(x, y, width, height);
    const alpha = color[3] / 255; let ratio = 21;
    for (let i = 0; i < data.length; i += 4) {
      const behind = [data[i], data[i + 1], data[i + 2]];
      const [a, b] = [light(behind), light(behind.map((value, k) => value * (1 - alpha) + color[k] * alpha))].sort((p, q) => q - p);
      ratio = Math.min(ratio, (a + 0.05) / (b + 0.05));
    }
    return { name, ratio };
  }).sort((a, b) => a.ratio - b.ratio);
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  let failed = 0; let total = 0;
  for (const theme of ['light', 'dark']) for (const side of ['open', 'collapsed']) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: theme });
    const state = createState(true); state.newShell = true;
    await install(context, state);
    await context.route('**/__frost.mjs', route => route.fulfill({ contentType: 'text/javascript', body: FROST }));
    await context.addInitScript(([token, user, look, fold]) => {
      localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('theme', look);
      localStorage.setItem('cordiaShell', JSON.stringify({ user, on: true })); localStorage.setItem('cordiaSide', fold);
    }, [TOKEN, USER, theme, side]);
    const page = await context.newPage();
    await page.goto(BASE + '/library'); await page.waitForSelector('.c-side [data-nav-item]'); await page.waitForTimeout(1500);
    // Each photo as a picture file with its numbers, measured as the app measures an upload.
    const measured = await page.evaluate(async ([photos, frost]) => {
      const { measurePhoto, photoVariables, photoAttributes } = await import(frost);
      return Promise.all(photos.map(async ([photo, url]) => {
        const picture = new Image(); picture.src = url.slice(5, -2); await picture.decode();
        const canvas = document.createElement('canvas'); canvas.width = 1440; canvas.height = 900;
        canvas.getContext('2d').drawImage(picture, 0, 0);
        const blob = await new Promise(done => canvas.toBlob(done));
        const stats = await measurePhoto(blob);
        return [photo, { wall: `url("${canvas.toDataURL()}")`, variables: photoVariables(stats), attributes: photoAttributes(stats), stats }];
      }));
    }, [Object.entries(PHOTOS), '/__frost.mjs']);
    for (const [photo, { wall, variables, attributes, stats }] of measured) for (const level of LEVELS) {
      if (!stats) throw new Error(`could not measure ${photo}`);
      await page.evaluate(([look, wall, glass, variables, attributes]) => {
        const root = document.documentElement; const [name, amount] = glass.split(':');
        root.dataset.theme = look; root.dataset.bg = 'own';
        root.style.setProperty('--wall-url', wall);
        for (const [key, value] of Object.entries(variables)) root.style.setProperty(key, value);
        for (const key of ['data-titlelight', 'data-titledark']) { if (attributes[key]) root.setAttribute(key, attributes[key]); else root.removeAttribute(key); }
        if (name === 'frosted') root.removeAttribute('data-glass'); else root.dataset.glass = name;
        if (amount) root.style.setProperty('--glass-level', amount); else root.style.removeProperty('--glass-level');
      }, [theme, wall, level, variables, attributes]);
      await page.waitForTimeout(500);
      const items = await page.evaluate(readItems);
      const hide = await page.addStyleTag({ content: '.c-side * { color: transparent !important; text-shadow: none !important; transition: none !important; } .c-side svg { opacity: 0 !important; }' });
      await page.waitForTimeout(150);
      const image = (await page.screenshot({ clip: { x: 0, y: 0, width: 300, height: 900 } })).toString('base64');
      await hide.evaluate(element => element.remove());
      const [low, ...rest] = await page.evaluate(worst, [image, items]);
      const ok = items.length > 10 && low.ratio >= 4.5; total += 1; if (!ok) failed += 1;
      console.log(`${ok ? 'ok  ' : 'FAIL'} ${theme} ${side} ${photo} ${level}: lowest ${low.ratio.toFixed(2)} (${low.name}), ${items.length} words and icons${ok ? '' : `, ${1 + rest.filter(item => item.ratio < 4.5).length} under 4.5`}`);
    }
    await context.close();
  }
  await browser.close();
  console.log(`\n${total - failed}/${total} checks passed`);
  process.exitCode = failed ? 1 : 0;
})();
