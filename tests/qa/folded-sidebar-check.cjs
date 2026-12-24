// The folded sidebar's buttons are one set of round buttons (feedback V4); More is the reference the others match. Real browser, local dev
// server, mock API. Run the app first:
//   npm run dev --prefix web -- -p 3122
//   BASE=http://localhost:3122 node tests/qa/folded-sidebar-check.cjs
// BASELINE=dir saves the expanded sidebar and phone screenshots (run it against a server on main); COMPARE=dir
// checks this branch's against them, pixel for pixel. With OFF=1 (servers started with CORDIA_NEW_SHELL=off)
// the same for the shell-off layout. SHOTS=dir saves the folded column in light and dark.
// ONLY=regex runs some checks.
// Checks, folded at 1440 (the fold toggle), 1100 (the same) and on a study screen (Learn, folded on open),
// and at 1000 (always folded): every button in the column
// is a circle the More button's size (width = height = 44, radius at least half), on one centre line,
// even gaps; the icon buttons match the More button's computed background, shadow,
// colour, transform, outline and icon size at rest, hover, keyboard focus, pressed and open
// (aria-expanded) and current (aria-current); New chat and the class initials are 44px circles whose
// hover and current marks are circles; tooltips and menus open beside the round buttons.
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3122';
const SHOTS = process.env.SHOTS || '';
const BASELINE = process.env.BASELINE || '';
const NOISE = 3;
const COMPARE = process.env.COMPARE || '';
const GUIDE = 'a0000000-0000-4000-8000-000000000001';
const CLASS = 'f0000000-0000-4000-8000-000000000001';
const LIVE = 'd0000000-0000-4000-8000-000000000090';
const results = [];
// The dev server's badge sits over the account button; hide it (a style element, so a console error elsewhere can't fail it).
const hideBadge = page => page.evaluate(() => { const style = document.createElement('style'); style.textContent = 'nextjs-portal { display: none !important; }'; document.head.appendChild(style); }).catch(() => {});
const expect = (condition, message) => { if (!condition) throw new Error(message); };

async function check(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 4).join(' | ').slice(0, 700)}`); }
}

// Five classes, as in Jude's screenshot, and one saved chat.
function seed(state) {
  state.folders = [
    { id: CLASS, name: 'Biology 101' },
    { id: 'f0000000-0000-4000-8000-000000000002', name: 'AP Psychology' },
    { id: 'f0000000-0000-4000-8000-000000000003', name: 'Business Law' },
    { id: 'f0000000-0000-4000-8000-000000000004', name: 'Civics' },
    { id: 'f0000000-0000-4000-8000-000000000005', name: 'English Literature' },
  ];
  const guide = state.guides[0];
  state.chatsApi = 'full';
  state.chats = [];
  state.tutor.messages = [{ role: 'user', text: 'What is osmosis?' }, { role: 'ai', text: 'Water moving across a membrane.' }];
  state.tutor.updated_at = new Date().toISOString();
  state.tutor.active_guide_id = guide.id;
  state.liveId = LIVE;
  state.live = { class_id: guide.folder_id, created_at: new Date().toISOString() };
}

async function session(browser, { width = 1440, height = 900, theme = 'light', side = 'collapsed', reduced = false, shell = true } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  const state = createState(true);
  seed(state);
  if (!shell) state.newShell = false;
  await install(context, state);
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, look, fold]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r');
    localStorage.setItem('theme', look); localStorage.setItem('cordiaSide', fold);
  }, [TOKEN, USER, theme, side]);
  return { context, page, state, problems };
}

async function open(page, url) {
  await page.goto(BASE + url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.c-side', { state: 'visible', timeout: 60000 });
  await page.waitForFunction(() => document.querySelectorAll('.c-side .c-side-class').length >= 5, null, { timeout: 20000 });
  await hideBadge(page);
  await page.waitForTimeout(700);
  await page.mouse.move(700, 450);
}

// The column's buttons, top to bottom, as the student sees them.
const BUTTONS = [
  ['bell', '.c-side .nb-side'], ['toggle', '.c-side .c-side-toggle'], ['new', '.c-side .c-side-new'], ['search', '.c-side [data-nav-item="search"]'],
  ['make', '.c-side [data-agent-target="sidebar.make"]'], ['place', '.c-side .c-side-nav > .c-side-list .c-side-link'], ['class', '.c-side .c-side-class'], ['chats', '.c-side .c-side-chats-icon'], ['account', '.c-side .c-side-account'],
];
// Icon buttons: More's states exactly. New chat (olive) and the class initials (their colours) keep their fills.
const ICON_KEYS = ['bell', 'toggle', 'search', 'make', 'place', 'chats', 'account'];

const measure = (page, selector, index = 0) => page.evaluate(([sel, i]) => {
  const el = document.querySelectorAll(sel)[i];
  if (!el || !el.offsetParent) return null;
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  const svg = el.querySelector('svg.lucide');
  const sc = svg && getComputedStyle(svg);
  return {
    x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, radius: parseFloat(cs.borderTopLeftRadius),
    background: cs.backgroundColor + ' ' + cs.backgroundImage, shadow: cs.boxShadow, color: sc ? sc.color : cs.color, transform: cs.transform,
    outline: cs.outlineStyle === 'none' ? 'none' : `${cs.outlineStyle} ${cs.outlineWidth} ${cs.outlineColor} ${cs.outlineOffset}`,
    icon: svg ? `${sc.width}x${sc.height} ${sc.strokeWidth}` : null,
  };
}, [selector, index]);

const MORE = '.c-side [data-agent-target="sidebar.more"]';
const LOOK = ['background', 'shadow', 'color', 'transform', 'outline', 'icon'];
function same(a, b, label) {
  const off = LOOK.filter(key => a[key] !== null && b[key] !== null && a[key] !== b[key]);
  expect(!off.length, `${label}: ${off.map(key => `${key} ${a[key]} ≠ more ${b[key]}`).join('; ')}`);
}

// A button's look in a state. 'focus': keyboard focus (a key first, so :focus-visible holds); 'press': held
// down with the pointer moved off before release, so nothing is clicked.
async function inState(page, selector, state, index = 0) {
  const el = page.locator(selector).nth(index);
  await page.mouse.move(700, 450);
  await page.evaluate(() => document.activeElement?.blur());
  await page.waitForTimeout(250);
  if (state === 'hover') { await el.hover(); await page.waitForTimeout(300); }
  if (state === 'focus') { await page.keyboard.press('Shift'); await el.focus(); await page.waitForTimeout(300); }
  let look;
  if (state === 'press') {
    await el.hover(); await page.mouse.down(); await page.waitForTimeout(300);
    look = await measure(page, selector, index);
    await page.mouse.move(700, 450); await page.mouse.up();
    return look;
  }
  look = await measure(page, selector, index);
  if (state === 'focus') await page.evaluate(() => document.activeElement?.blur());
  return look;
}

async function columnGeometry(page, label) {
  const more = await measure(page, MORE);
  const gap = await page.evaluate(() => {
    const items = [...document.querySelectorAll('.c-side-nav > .c-side-list .c-side-link')].map(el => el.getBoundingClientRect());
    return items[1].top - items[0].bottom;
  });
  expect(more.w === 44 && more.h === 44, `${label}: more button ${more.w}x${more.h}`);
  const side = await page.evaluate(() => document.querySelector('.c-side').getBoundingClientRect().width);
  expect(side === 72, `${label}: column ${side}px wide`);
  const list = [];
  for (const [key, selector] of BUTTONS) {
    const count = await page.locator(selector).count();
    for (let i = 0; i < count; i++) {
      const m = await measure(page, selector, i);
      if (m) list.push({ key, ...m });
    }
  }
  const shown = list.map(item => item.key);
  for (const key of ['bell', 'new', 'search', 'make', 'place', 'class', 'chats', 'account']) expect(shown.includes(key), `${label}: no ${key} button`);
  for (const item of list) {
    expect(item.w === more.w && item.h === more.h, `${label}: ${item.key} is ${item.w}x${item.h}, more ${more.w}x${more.h}`);
    expect(item.radius >= item.w / 2, `${label}: ${item.key} radius ${item.radius}`);
    expect(Math.abs(item.cx - list[0].cx) <= 1, `${label}: ${item.key} centre ${item.cx} vs ${list[0].cx}`);
  }
  // Even gaps between the stacked buttons of a group (the account sits alone at the bottom).
  const stack = list.filter(item => item.key !== 'account').sort((a, b) => a.y - b.y);
  const gaps = stack.slice(1).map((item, i) => Math.round((item.y - (stack[i].y + stack[i].h)) * 10) / 10);
  // Between the places and the classes sits a 1px line with its own room: one wider gap.
  const wide = gaps.filter(g => Math.abs(g - gap) > 0.5);
  expect(wide.length <= 1 && wide.every(g => g > gap && g <= gap * 2 + 12), `${label}: gaps ${gaps.join(', ')} (more ${gap})`);
  // The class initials' discs are the button's size.
  const discs = await page.evaluate(() => [...document.querySelectorAll('.c-side .c-side-class .c-side-dot')].map(el => { const r = el.getBoundingClientRect(); return [r.width, r.height, parseFloat(getComputedStyle(el).borderTopLeftRadius)]; }));
  expect(discs.every(([w, h, r]) => w === 44 && h === 44 && r >= 22), `${label}: class discs ${JSON.stringify(discs)}`);
  return { list, gap, more };
}

async function statesMatch(page, label, keys = ICON_KEYS) {
  const moreSel = MORE;
  for (const state of ['rest', 'hover', 'focus', 'press']) {
    const more = await inState(page, moreSel, state);
    for (const key of keys) {
      const selector = BUTTONS.find(([k]) => k === key)[1];
      if (!(await page.locator(selector).first().isVisible())) continue;
      const look = await inState(page, selector, state);
      same(look, more, `${label} ${key} ${state}`);
    }
  }
}

// Open (aria-expanded): the More menu, then each of the column's menus.
async function expandedMatch(page, label) {
  await page.click(MORE);
  await page.mouse.move(700, 450);
  await page.waitForTimeout(400);
  const more = await measure(page, MORE);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  for (const key of ['bell', 'chats', 'account']) {
    const selector = BUTTONS.find(([k]) => k === key)[1];
    await page.click(selector);
    await page.mouse.move(700, 450);
    await page.waitForTimeout(400);
    const look = await measure(page, selector);
    const expanded = await page.getAttribute(selector, 'aria-expanded');
    expect(expanded === 'true', `${label} ${key}: not open`);
    same({ ...look, outline: null }, { ...more, outline: null }, `${label} ${key} open`);
    // The menu or panel opens beside the round button, to its right, not over it.
    const box = await page.evaluate(sel => {
      const button = document.querySelector(sel).getBoundingClientRect();
      const pop = [...document.querySelectorAll('.c-menu.is-floating, .nb-panel, [role="menu"]')].map(el => el.getBoundingClientRect()).find(r => r.width > 0);
      return pop ? { gap: pop.left - button.right, top: pop.top, bottom: pop.bottom, buttonTop: button.top, buttonBottom: button.bottom } : null;
    }, selector);
    expect(box && box.gap >= 8, `${label} ${key}: menu ${JSON.stringify(box)}`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    if ((await page.getAttribute(selector, 'aria-expanded')) === 'true') await page.click(selector);
    await page.waitForTimeout(200);
  }
}

// Tooltips: beside the button, vertically centred on it.
async function tipsBeside(page, label) {
  for (const [key, selector] of BUTTONS) {
    const el = page.locator(selector).first();
    if (!(await el.isVisible())) continue;
    await page.mouse.move(700, 450); await page.waitForTimeout(200);
    // In view first: the column scrolls with many classes, and scrolling rightly hides a tip.
    await el.scrollIntoViewIfNeeded(); await page.waitForTimeout(100);
    await el.hover(); await page.waitForTimeout(500);
    const box = await page.evaluate(sel => {
      const button = document.querySelector(sel).getBoundingClientRect();
      const tip = [...document.querySelectorAll('.c-shell-tip')].filter(el => Number(getComputedStyle(el).opacity) > 0.5)
        .map(el => el.getBoundingClientRect()).find(r => r.left > 0 && r.top > 0 && r.left < innerWidth / 2);
      return tip ? { gap: tip.left - button.right, dy: (tip.top + tip.height / 2) - (button.top + button.height / 2) } : null;
    }, selector);
    expect(box && box.gap >= 8 && Math.abs(box.dy) <= 2, `${label} ${key}: tip ${JSON.stringify(box)}`);
  }
  await page.mouse.move(700, 450);
}

async function shot(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await hideBadge(page);
  const box = await page.evaluate(() => { const r = document.querySelector('.c-side').getBoundingClientRect(); return { x: r.left - 12, y: 0, width: r.width + 24, height: innerHeight }; });
  await page.screenshot({ path: path.join(SHOTS, name + '.png'), clip: box });
}

// Pixel comparison of two PNGs, in the page (no image library needed).
async function samePixels(page, a, b) {
  const [da, db] = [a, b].map(file => 'data:image/png;base64,' + fs.readFileSync(file).toString('base64'));
  return page.evaluate(async ([x, y]) => {
    const load = src => new Promise(resolve => { const img = new Image(); img.onload = () => resolve(img); img.src = src; });
    const [ia, ib] = await Promise.all([load(x), load(y)]);
    if (ia.width !== ib.width || ia.height !== ib.height) return { diff: -1, size: `${ia.width}x${ia.height} vs ${ib.width}x${ib.height}` };
    const read = img => { const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.drawImage(img, 0, 0); return g.getImageData(0, 0, c.width, c.height).data; };
    const pa = read(ia); const pb = read(ib);
    let diff = 0; let worst = 0; const box = [1e9, 1e9, -1, -1];
    for (let i = 0; i < pa.length; i += 4) if (pa[i] !== pb[i] || pa[i + 1] !== pb[i + 1] || pa[i + 2] !== pb[i + 2] || pa[i + 3] !== pb[i + 3]) {
      diff++; const x = (i / 4) % ia.width; const y = Math.floor(i / 4 / ia.width);
      worst = Math.max(worst, Math.abs(pa[i] - pb[i]), Math.abs(pa[i + 1] - pb[i + 1]), Math.abs(pa[i + 2] - pb[i + 2]), Math.abs(pa[i + 3] - pb[i + 3]));
      box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y);
    }
    return { diff, worst, size: diff ? `at ${box.join(',')}, largest channel change ${worst}` : '' };
  }, [da, db]);
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });

  // The expanded sidebar, phones and the shell-off layout: unchanged against main.
  const unchanged = [
    { name: 'expanded-1440-light', opts: { side: 'open' }, url: '/home', clip: 'side' },
    { name: 'expanded-1440-dark', opts: { side: 'open', theme: 'dark' }, url: '/home', clip: 'side' },
    { name: 'expanded-1440-class', opts: { side: 'open' }, url: `/folder/${CLASS}`, clip: 'side' },
    { name: 'phone-390', opts: { width: 390, height: 844 }, url: '/home', clip: null },
  ];
  // The switch off is the server's (CORDIA_NEW_SHELL=off): OFF=1 with a server started that way checks only this.
  if (process.env.OFF) unchanged.splice(0, unchanged.length, { name: 'shell-off-1440', opts: { side: 'collapsed' }, url: '/dashboard', clip: null, off: true });
  if (BASELINE || COMPARE) {
    for (const item of unchanged) {
      // Main against itself differs now and then by a level or three of 255 under the glass (the rounded top
      // corners' antialiasing, the backdrop behind the class page; measured main against main), so a capture gets
      // up to three tries. It passes on an exact pixel match, or with every element's box and drawing styles
      // identical and no pixel more than 3 of 255 apart (NOISE).
      await check(`unchanged: ${item.name}`, async () => {
        let last = null;
        for (let attempt = 0; attempt < (COMPARE ? 3 : 1); attempt++) {
          const s = await session(browser, item.opts);
          await s.page.goto(BASE + item.url, { waitUntil: 'domcontentloaded' });
          await s.page.waitForTimeout(2500);
          if (item.off) expect(await s.page.evaluate(() => !document.documentElement.dataset.shell), 'the new shell is on; start the server with CORDIA_NEW_SHELL=off');
          await s.page.mouse.move(700, 450);
          await hideBadge(s.page);
          await s.page.evaluate(() => { document.activeElement?.blur(); document.querySelectorAll('.c-chat-toast, .c-toast').forEach(el => el.remove()); });
          await s.page.waitForTimeout(400);
          const dir = BASELINE || path.join(require('os').tmpdir(), 'folded-sidebar-after');
          fs.mkdirSync(dir, { recursive: true });
          const file = path.join(dir, item.name + '.png');
          const opts = { path: file, animations: 'disabled', caret: 'hide' };
          if (item.clip) opts.clip = await s.page.evaluate(() => { const r = document.querySelector('.c-side').getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; });
          await s.page.screenshot(opts);
          // Every element in the sidebar (or the page): its box and the computed styles that draw it.
          const styles = await s.page.evaluate(scope => [...document.querySelectorAll(scope + ' *')].filter(el => el.getClientRects().length).map(el => {
            const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
            return [el.tagName, el.className && String(el.className), Math.round(r.left * 10), Math.round(r.top * 10), Math.round(r.width * 10), Math.round(r.height * 10),
              cs.backgroundColor, cs.backgroundImage, cs.boxShadow, cs.borderRadius, cs.color, cs.outlineStyle, cs.transform, cs.fontSize, cs.fontWeight].join('|');
          }), item.clip ? '.c-side' : 'body');
          fs.writeFileSync(file.replace(/\.png$/, '.json'), JSON.stringify(styles));
          if (COMPARE) {
            last = await samePixels(s.page, path.join(COMPARE, item.name + '.png'), file);
            const before = JSON.parse(fs.readFileSync(path.join(COMPARE, item.name + '.json'), 'utf8'));
            const changed = before.filter((line, i) => line !== styles[i]);
            last.styles = changed.length || before.length !== styles.length ? `${changed.length} elements differ, first ${changed[0]} → ${styles[before.indexOf(changed[0])]}` : '';
            if (last.diff && !last.styles && last.worst <= NOISE) { last.noise = `${last.diff} pixels within ${last.worst}/255`; last.diff = 0; }
          }
          await s.context.close();
          if (!COMPARE || (last.diff === 0 && !last.styles)) break;
        }
        if (COMPARE) expect(last.diff === 0 && !last.styles, `${item.name}: ${last.diff} pixels differ ${last.size || ''} ${last.styles}`);
        if (COMPARE && last.noise) console.log(`     (${item.name}: styles identical; ${last.noise})`);
      });
    }
    if (BASELINE) { await browser.close(); console.log(`\n${results.filter(Boolean).length}/${results.length} baseline captures`); return; }
  }

  for (const theme of ['light', 'dark']) {
    await check(`folded 1440 ${theme}: circles on one line, the More button's states`, async () => {
      const s = await session(browser, { theme });
      await open(s.page, '/home');
      await shot(s.page, `folded-1440-${theme}`);
      await columnGeometry(s.page, `1440 ${theme}`);
      await statesMatch(s.page, `1440 ${theme}`);
      await expandedMatch(s.page, `1440 ${theme}`);
      await tipsBeside(s.page, `1440 ${theme}`);
      // Hover on New chat and a class: the mark around each is a circle.
      for (const [key, sel] of [['new', '.c-side .c-side-new'], ['class', '.c-side .c-side-class .c-side-dot']]) {
        await s.page.hover(key === 'class' ? '.c-side .c-side-class' : sel); await s.page.waitForTimeout(300);
        const m = await measure(s.page, sel);
        expect(m.radius >= m.w / 2 && m.shadow !== 'none', `${theme} ${key} hover: radius ${m.radius} shadow ${m.shadow}`);
      }
      expect(!s.problems.length, s.problems.join(' | '));
      await s.context.close();
    });
  }

  await check('folded 1100: circles on one line, the More button\'s states', async () => {
    const s = await session(browser, { width: 1100, height: 800 });
    await open(s.page, '/home');
    await columnGeometry(s.page, '1100');
    await statesMatch(s.page, '1100');
    await s.context.close();
  });

  await check('always folded at 1000: circles on one line', async () => {
    const s = await session(browser, { width: 1000, height: 800, side: 'open' });
    await open(s.page, '/home');
    await columnGeometry(s.page, '1000');
    await statesMatch(s.page, '1000', ['bell', 'search', 'make', 'place', 'chats', 'account']);
    await s.context.close();
  });

  await check('study screen (Learn, folded on open): circles, the More button\'s states, current tool', async () => {
    const s = await session(browser, { side: 'open' });
    await open(s.page, `/learn/${GUIDE}`);
    const folded = await s.page.evaluate(() => document.querySelector('.app-shell.is-study-fold') !== null);
    expect(folded, 'Learn did not open folded');
    await columnGeometry(s.page, 'study');
    await statesMatch(s.page, 'study');
    await s.context.close();
  });

  await check('current: the account (Settings), a class and a chat take the More button\'s current look', async () => {
    const s = await session(browser);
    await open(s.page, `/learn/${GUIDE}`);
    const more = await measure(s.page, '.c-side .c-side-nav > .c-side-list [aria-current="page"]');
    expect(more, 'Library is not current on Learn');
    await open(s.page, '/settings');
    const account = await measure(s.page, '.c-side .c-side-account');
    expect((await s.page.getAttribute('.c-side .c-side-account', 'aria-current')) === 'page', 'account not current');
    same({ ...account, icon: null, color: null }, { ...more, icon: null, color: null }, 'account current');
    await open(s.page, '/chat/' + LIVE);
    if ((await s.page.getAttribute('.c-side .c-side-chats-icon', 'aria-current')) === 'page') {
      // The glass is the More button's; the icon is olive as DESIGN-SPEC 3.2 asks (the More button's own icon stays muted:
      // refine.css colours every svg.lucide muted, which nothing overrides — out of scope here).
      same({ ...(await measure(s.page, '.c-side .c-side-chats-icon')), color: null }, { ...more, color: null }, 'chats current');
    }
    await open(s.page, `/folder/${CLASS}`);
    const cls = s.page.locator('.c-side .c-side-class[aria-current="page"]');
    expect(await cls.count() === 1, 'no current class');
    const ring = await s.page.evaluate(() => { const el = document.querySelector('.c-side .c-side-class[aria-current="page"] .c-side-dot'); const cs = getComputedStyle(el); return { r: parseFloat(cs.borderTopLeftRadius), w: el.getBoundingClientRect().width, shadow: cs.boxShadow }; });
    expect(ring.r >= ring.w / 2 && /, rgb|, rgba|\) 0px 0px 0px 2px/.test(ring.shadow), `class current ring ${JSON.stringify(ring)}`);
    await s.context.close();
  });

  await check('reduced motion: no press scale; reduced transparency look stays round', async () => {
    const s = await session(browser, { reduced: true });
    await open(s.page, '/home');
    const pressed = await inState(s.page, '.c-side [data-nav-item="search"]', 'press');
    expect(pressed.transform === 'none', `pressed transform ${pressed.transform}`);
    await s.page.evaluate(() => document.documentElement.setAttribute('data-glass', 'solid'));
    await s.page.waitForTimeout(200);
    await columnGeometry(s.page, 'solid');
    await s.context.close();
  });

  await check('keyboard order and names unchanged', async () => {
    const s = await session(browser);
    await open(s.page, '/home');
    const names = await s.page.evaluate(() => [...document.querySelectorAll('.c-side a[href], .c-side button')].filter(el => el.offsetParent).map(el => el.getAttribute('aria-label') || el.textContent.trim()));
    const order = [];
    await s.page.focus('.c-side .c-side-brand');
    for (let i = 0; i < names.length; i++) {
      order.push(await s.page.evaluate(() => document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent.trim()));
      await s.page.keyboard.press('Tab');
    }
    expect(String(order) === String(names), `order ${order.join(' → ')} vs DOM ${names.join(' → ')}`);
    await s.context.close();
  });

  await browser.close();
  const passed = results.filter(Boolean).length;
  console.log(`\n${passed}/${results.length} checks passed`);
  process.exit(passed === results.length ? 0 : 1);
})();
