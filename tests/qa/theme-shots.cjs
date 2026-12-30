// Every "Make it yours" preset theme/look, light and dark, at each labelled Glass level, on the key pages, from a
// production build and the mock API. No pixel diffs: each render is checked for
//   theme     the look under test is really the one on <html> (so the run can't silently test the default)
//   white     no opaque near-white surface larger than a small area (Cordia's glass is never a white panel)
//   frost     at Frosted and Clear every pane listed for the page (PAGES panes) still has its backdrop blur
//   contrast  visible text against the pixels rendered behind it: 4.5:1 (3:1 for large text)
//   overflow  no horizontal overflow
//   console   no console or page errors
// and saved to one contact sheet (OUT/contact-sheet.png). The presets and glass levels are read from
// web/lib, so a new one is covered without editing this file. Known failures: theme-shots-allowlist.json.
//
//   (cd web && npx next build --webpack) && node tests/qa/theme-shots.cjs
// Env: BASE (a server already running; otherwise one is started from web/.next on PORT, default 3217), OUT,
// ONLY=regex on "preset-mode-glass/page", JOBS (browsers tabs at once, default 3), CHROME (browser path).
const path = require('path');
const fs = require('fs');
const net = require('net');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const { chromium } = require('playwright');
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');
const { blockLive } = require('./no-live.cjs');

const ROOT = path.join(__dirname, '../..');
const PORT = Number(process.env.PORT || 3217);
const BASE = process.env.BASE || `http://localhost:${PORT}`;
const OUT = path.resolve(process.env.OUT || path.join(ROOT, 'qa-screenshots/themes'));
const JOBS = Number(process.env.JOBS || 3);
const ALLOW = JSON.parse(fs.readFileSync(path.join(__dirname, 'theme-shots-allowlist.json'), 'utf8'));
const VIEWPORT = { width: 1440, height: 900 };
const GUIDE = 'a0000000-0000-4000-8000-000000000001';
const WHITE_AREA = 30000; // px², about 200 x 150: bigger than any control or thumb

const SIDEBAR = 'aside.c-side';
const PAGES = [
  { id: 'home', url: '/home', ready: '.c-side', scope: '', panes: [SIDEBAR, 'form.composer.is-home'] },
  { id: 'library', url: '/library', ready: 'text=Cell Biology Basics', scope: '', panes: [SIDEBAR, 'section.c-card.lib-group'] },
  { id: 'guide', url: `/guide/${GUIDE}`, ready: 'text=Pledge Test', scope: '', panes: [SIDEBAR, 'section.c-card.guide-notes'] },
  {
    id: 'make-it-yours', url: '/settings?section=appearance', ready: '[data-agent-target="settings.make-it-yours"]', scope: '.miy-sheet', panes: [SIDEBAR, 'section.miy-sheet'],
    act: async page => { await page.click('[data-agent-target="settings.make-it-yours"]'); await page.waitForSelector('.miy-sheet'); },
  },
];

const lib = name => import(pathToFileURL(path.join(ROOT, 'web/lib', name)).href);

async function combos() {
  const theme = await lib('themeSettings.mjs');
  const { GLASS_STOPS, GLASS_TRACK_LABELS, glassValueAt } = await lib('glassLevel.mjs');
  const out = new Map();
  for (const preset of theme.PRESETS) {
    for (const appearance of ['light', 'dark']) {
      for (const glass of GLASS_TRACK_LABELS) {
        // A look forces Solid, so its three levels are one cell.
        // Saved as the app saves it: Frosted is the default, 'auto', with no data-glass on <html>.
        const settings = theme.validateSettings({ ...theme.applyPreset({ ...theme.DEFAULT_SETTINGS }, preset.id), appearance, ...(preset.look ? {} : { glass: glassValueAt(GLASS_STOPS[glass]) }) });
        const id = `${preset.id}-${appearance}-${settings.glass === 'auto' ? 'frosted' : settings.glass}`;
        const cache = theme.bootCache(settings);
        out.set(id, { id, settings, cache, appearance, glass: id.split('-').pop() });
      }
    }
  }
  return [...out.values()];
}

// ---------- in the page ----------
function scanSurfaces({ minArea, panes }) {
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
  const draw = canvas.getContext('2d', { willReadFrequently: true });
  const rgba = color => { draw.clearRect(0, 0, 1, 1); draw.fillStyle = '#000'; draw.fillStyle = color; draw.fillRect(0, 0, 1, 1); const d = draw.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const COLOR = /(?:rgba?|hsla?|color|oklab|oklch|lab|lch)\([^()]*\)|\btransparent\b/g;
  // Top layer first: the background images, then the colour under them. A gradient counts as its weakest stop.
  const fill = style => {
    const layers = [];
    const image = style.backgroundImage;
    if (image !== 'none') {
      if (image.includes('url(')) return null; // a picture, not a panel
      for (const gradient of image.split(/,\s*(?=(?:repeating-)?(?:linear|radial|conic)-gradient)/)) {
        const stops = (gradient.match(COLOR) || []).map(rgba);
        if (stops.length) layers.push(stops.reduce((weak, stop) => (stop[3] < weak[3] ? stop : weak)));
      }
    }
    layers.push(rgba(style.backgroundColor));
    let out = [0, 0, 0]; let alpha = 0;
    for (const [r, g, b, a] of layers) { const share = a * (1 - alpha); out = [out[0] + r * share, out[1] + g * share, out[2] + b * share]; alpha += share; }
    return alpha ? [...out.map(v => v / alpha), alpha] : null;
  };
  const name = el => el.tagName.toLowerCase() + [...el.classList].filter(c => !c.startsWith('jsx-')).slice(0, 3).map(c => '.' + c).join('');
  const white = new Set();
  for (const el of document.querySelectorAll('body *')) {
    const box = el.getBoundingClientRect();
    const width = Math.min(box.right, innerWidth) - Math.max(box.left, 0);
    const height = Math.min(box.bottom, innerHeight) - Math.max(box.top, 0);
    if (width <= 0 || height <= 0) continue;
    let opacity = 1; let hidden = false;
    for (let node = el; node; node = node.parentElement) { const s = getComputedStyle(node); opacity *= Number(s.opacity); if (s.display === 'none') hidden = true; }
    if (hidden || opacity < 0.05 || getComputedStyle(el).visibility === 'hidden') continue;
    for (const pseudo of ['', '::before', '::after']) {
      const style = getComputedStyle(el, pseudo || null);
      if (pseudo && (style.content === 'none' || style.display === 'none')) continue;
      const area = pseudo ? (parseFloat(style.width) || 0) * (parseFloat(style.height) || 0) : width * height;
      if (area <= minArea) continue;
      const color = fill(style);
      if (color && color[3] * opacity * Number(pseudo ? style.opacity : 1) >= 0.9 && Math.min(color[0], color[1], color[2]) >= 240) white.add(name(el) + pseudo);
    }
  }
  const blurs = (el, pseudo) => {
    const style = getComputedStyle(el, pseudo || null);
    if (pseudo && (style.content === 'none' || style.display === 'none')) return false;
    return [style.backdropFilter, style.webkitBackdropFilter].some(value => value && value !== 'none');
  };
  const unfrosted = [];
  for (const selector of panes) {
    const el = document.querySelector(selector);
    if (!el || !el.getClientRects().length) unfrosted.push(`${selector} is missing`);
    else if (!['', '::before', '::after'].some(pseudo => blurs(el, pseudo))) unfrosted.push(`${selector} has no backdrop blur`);
  }
  const overflow = [];
  if (document.documentElement.scrollWidth > innerWidth + 1) overflow.push(`page is ${document.documentElement.scrollWidth}px wide in a ${innerWidth}px window`);
  for (const el of document.querySelectorAll('.miy-body')) if (el.scrollWidth > el.clientWidth + 1) overflow.push(`${name(el)} scrolls sideways`);
  return { white: [...white], unfrosted, overflow };
}

function readText(scope) {
  const root = scope ? document.querySelector(scope) : document.body;
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
  const draw = canvas.getContext('2d', { willReadFrequently: true });
  const rgba = color => { draw.clearRect(0, 0, 1, 1); draw.fillStyle = color; draw.fillRect(0, 0, 1, 1); const d = draw.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const out = []; const seen = new Set();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode; const el = node.parentElement;
    if (!el || seen.has(el) || node.textContent.trim().length < 2) continue;
    if (el.closest('[aria-hidden="true"], svg, .sr-only, option, script, style, next-route-announcer, button:disabled, [aria-disabled="true"]')) continue;
    const range = document.createRange(); range.selectNodeContents(node);
    const r = range.getClientRects()[0];
    if (!r || r.width < 6 || r.height < 6 || r.top < 0 || r.left < 0 || r.bottom > innerHeight || r.right > innerWidth) continue;
    const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    if (top && !el.contains(top) && !top.contains(el)) continue; // under something else
    const style = getComputedStyle(el);
    let opacity = 1; for (let n = el; n; n = n.parentElement) opacity *= Number(getComputedStyle(n).opacity);
    if (style.visibility === 'hidden' || opacity < 1) continue;
    seen.add(el);
    const size = parseFloat(style.fontSize);
    out.push({ x: r.x, y: r.y, w: r.width, h: r.height, color: rgba(style.color), need: size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700) ? 3 : 4.5, label: node.textContent.trim().slice(0, 30) });
  }
  return out;
}

// The ratio at the 5th percentile of the pixels behind each word, so one stray line or icon pixel is not a failure.
async function measure([png, boxes]) {
  const image = new Image(); image.src = `data:image/png;base64,${png}`; await image.decode();
  const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
  const context = canvas.getContext('2d', { willReadFrequently: true }); context.drawImage(image, 0, 0);
  const linear = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const light = (r, g, b) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  return boxes.map(({ x, y, w, h, color: [r, g, b, a], need, label }) => {
    const { data } = context.getImageData(Math.round(x), Math.round(y), Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
    const ratios = [];
    for (let i = 0; i < data.length; i += 8) {
      const under = light(data[i], data[i + 1], data[i + 2]);
      const text = light(r * a + data[i] * (1 - a), g * a + data[i + 1] * (1 - a), b * a + data[i + 2] * (1 - a));
      ratios.push((Math.max(under, text) + 0.05) / (Math.min(under, text) + 0.05));
    }
    ratios.sort((p, q) => p - q);
    return { label, need, ratio: Math.floor(ratios[Math.floor(ratios.length * 0.05)] * 100) / 100 };
  });
}

// ---------- the run ----------
async function session(browser, combo) {
  const context = await browser.newContext({ viewport: VIEWPORT, colorScheme: combo.appearance, reducedMotion: 'reduce' });
  const state = createState(true);
  state.newShell = true;
  state.meta = { cordia: { v: 1, at: Date.now(), look: combo.settings, done: [], used: [], tips: [], first: Date.now() - 864e5 } };
  await install(context, state);
  await context.addInitScript(([token, user, cache, appearance]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r');
    localStorage.setItem('theme', appearance); localStorage.setItem('cordiaLook:' + user, cache);
    localStorage.setItem('cordiaShell', JSON.stringify({ user: 'u1', on: true }));
  }, [TOKEN, USER, JSON.stringify(combo.cache), combo.appearance]);
  return context;
}

async function cell(context, combo, view) {
  const page = await context.newPage();
  const failures = []; const errors = [];
  const fail = (check, detail) => failures.push({ check, detail });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() !== 'error') return;
    const url = message.location().url || '';
    // Not there outside production: Vercel's own scripts, and routes the mock API leaves unanswered (404).
    if (url.includes('/_vercel/') || message.text().includes('/_vercel/')) return;
    if (/status of 404/.test(message.text()) && /localhost:8000\/|\/api\/guide-notes/.test(url)) return;
    errors.push(`${message.text()} ${url}`);
  });
  let shot = null;
  try {
    await page.goto(BASE + view.url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector(view.ready, { state: 'visible', timeout: 30000 });
    if (view.act) await view.act(page);
    await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
    // Settle: the same picture every time (no half-faded panes, no caret).
    await page.addStyleTag({ content: '*, *::before, *::after { animation-duration: 0s !important; animation-delay: 0s !important; transition: none !important; caret-color: transparent !important; }' });
    const look = { attributes: combo.cache.a, theme: combo.appearance };
    const settled = await page.waitForFunction(({ attributes, theme }) => {
      const root = document.documentElement;
      return document.fonts.status === 'loaded' && root.getAttribute('data-theme') === theme
        && ['data-accent', 'data-bg', 'data-font', 'data-glass', 'data-look'].every(name => root.getAttribute(name) === (attributes[name] || null))
        && document.getAnimations().every(animation => animation.playState !== 'running');
    }, look, { timeout: 10000 }).then(() => true, () => false);
    const wrong = await page.evaluate(({ attributes, theme }) => {
      const root = document.documentElement;
      return [['data-theme', theme], ...['data-accent', 'data-bg', 'data-font', 'data-glass', 'data-look'].map(name => [name, attributes[name] || null])]
        .filter(([name, want]) => root.getAttribute(name) !== want).map(([name, want]) => `${name} is ${root.getAttribute(name)}, not ${want}`);
    }, look);
    if (!settled && !wrong.length) fail('render', 'fonts or animations did not settle in 10s');
    for (const detail of wrong) fail('theme', detail);
    shot = await page.screenshot({ type: 'jpeg', quality: 70 });
    const surfaces = await page.evaluate(scanSurfaces, { minArea: WHITE_AREA, panes: view.panes });
    for (const detail of surfaces.white) fail('white', detail);
    for (const detail of surfaces.overflow) fail('overflow', detail);
    if (combo.glass !== 'solid') for (const detail of surfaces.unfrosted) fail('frost', detail);
    const boxes = await page.evaluate(readText, view.scope);
    if (boxes.length < 3) fail('contrast', `only ${boxes.length} text nodes found to measure`);
    await page.addStyleTag({ content: '*, *::before, *::after { color: transparent !important; -webkit-text-fill-color: transparent !important; text-shadow: none !important; } ::placeholder { color: transparent !important; }' });
    await page.waitForTimeout(100);
    const png = (await page.screenshot()).toString('base64');
    for (const { label, ratio, need } of await page.evaluate(measure, [png, boxes])) if (ratio < need) fail('contrast', `"${label}" ${ratio}:1, needs ${need}:1`);
  } catch (error) {
    fail('render', String(error.message || error).split('\n')[0]);
    shot = shot || await page.screenshot({ type: 'jpeg', quality: 70 }).catch(() => null);
  }
  for (const detail of new Set(errors)) fail('console', detail.slice(0, 200));
  await page.close();
  return { combo: combo.id, page: view.id, failures, shot };
}

const allowed = (entry, result, failure) => entry.check === failure.check
  && new RegExp(entry.page || '').test(result.page) && new RegExp(entry.combo || '').test(result.combo) && new RegExp(entry.match).test(failure.detail);

async function contactSheet(browser, list, results) {
  const page = await browser.newPage({ viewport: { width: 1480, height: 900 } });
  await blockLive(page);
  const by = new Map(results.map(result => [`${result.combo}/${result.page}`, result]));
  const views = PAGES.filter(view => results.some(result => result.page === view.id));
  const rows = list.map(combo => `<tr><th>${combo.id}</th>${views.map(view => {
    const result = by.get(`${combo.id}/${view.id}`);
    if (!result?.shot) return '<td></td>';
    const bad = result.failures.filter(f => !f.known).length; const known = result.failures.length - bad;
    return `<td class="${bad ? 'bad' : known ? 'known' : ''}"><img width="320" height="200" src="data:image/jpeg;base64,${result.shot.toString('base64')}">${bad ? `<b>${bad} new</b>` : ''}${known ? `<i>${known} known</i>` : ''}</td>`;
  }).join('')}</tr>`).join('');
  await page.setContent(`<style>body{margin:8px;font:12px sans-serif;background:#777}table{border-spacing:6px}th{color:#fff;text-align:left;width:130px}td{position:relative;border:3px solid transparent}td.bad{border-color:#e00}td.known{border-color:#fb0}img{display:block}b,i{position:absolute;right:0;bottom:0;background:#000;color:#fff;padding:2px 6px}i{left:0;right:auto}</style><table><tr><th></th>${views.map(view => `<th>${view.id}</th>`).join('')}</tr>${rows}</table>`);
  await page.screenshot({ path: path.join(OUT, 'contact-sheet.png'), fullPage: true });
  await page.close();
}

async function serve() {
  if (process.env.BASE) return null;
  const busy = await new Promise(resolve => { const socket = net.connect(PORT, 'localhost', () => { socket.end(); resolve(true); }); socket.on('error', () => resolve(false)); });
  if (busy) throw new Error(`port ${PORT} is in use: set PORT, or BASE for a server already running`);
  const server = spawn(process.execPath, [path.join(ROOT, 'web/node_modules/next/dist/bin/next'), 'start', '-p', String(PORT)], { cwd: path.join(ROOT, 'web'), stdio: 'ignore' });
  for (let i = 0; i < 60; i += 1) {
    if (server.exitCode !== null) throw new Error('next start exited: build web first');
    if (await fetch(BASE + '/login').then(r => r.ok, () => false)) return server;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  server.kill();
  throw new Error('next start did not answer');
}

(async () => {
  const started = Date.now();
  const list = await combos();
  const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
  const jobs = list.flatMap(combo => PAGES.filter(view => !only || only.test(`${combo.id}/${view.id}`)).map(view => ({ combo, view })));
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT, 'failed'), { recursive: true });
  const server = await serve();
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  const results = [];
  try {
    let next = 0;
    await Promise.all(Array.from({ length: JOBS }, async () => {
      while (next < jobs.length) {
        const { combo, view } = jobs[next++];
        const context = await session(browser, combo);
        const result = await cell(context, combo, view);
        await context.close();
        for (const failure of result.failures) failure.known = ALLOW.some(entry => allowed(entry, result, failure) && (entry.used = true));
        const fresh = result.failures.filter(failure => !failure.known);
        if (fresh.length && result.shot) fs.writeFileSync(path.join(OUT, 'failed', `${combo.id}-${view.id}.jpg`), result.shot);
        console.log(`${fresh.length ? 'FAIL' : 'ok  '} ${combo.id}/${view.id}${result.failures.length > fresh.length ? ` (${result.failures.length - fresh.length} known)` : ''}`);
        for (const failure of fresh) console.log(`       ${failure.check}: ${failure.detail}`);
        results.push(result);
      }
    }));
    await contactSheet(browser, list, results);
  } finally {
    await browser.close();
    server?.kill();
  }
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results.map(({ shot, ...rest }) => rest), null, 1));
  const bad = results.filter(result => result.failures.some(failure => !failure.known));
  if (!only) for (const entry of ALLOW.filter(item => !item.used)) console.log(`note: allowlist entry no longer needed: ${entry.check} ${entry.match}`);
  console.log(`\n${list.length} looks, ${results.length} renders, ${bad.length} with new failures, ${Math.round((Date.now() - started) / 1000)}s. Sheet: ${path.join(OUT, 'contact-sheet.png')}`);
  process.exitCode = bad.length || !results.length ? 1 : 0;
})().catch(error => { console.error(error); process.exit(1); });
