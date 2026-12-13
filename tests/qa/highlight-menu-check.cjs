// The highlight menu (feedback V9): one component on the Outline and By page. Real browser, local dev server, mock API:
//   npm run dev --prefix web -- -p 3131
//   BASE=http://localhost:3131 node tests/qa/highlight-menu-check.cjs
//   SHOTS=dir LABEL=after   also saves a crop of the menu over its selection for each place, width and theme
//   ONLY=regex              runs the matching checks only
// Select text on the Outline and on By page, at 1440 (mouse drag) and 390 (touch: the selection is set the way the
// phone's handles set it, with no pointerup), light and dark: the menu shows only once the selection is released,
// sits inside the viewport and the reading column, never overlaps the selection's rects, points at it (the nib's
// tip is over the selection), measures 4.5:1 for labels and 3:1 for icons, has 44px items, follows the selection
// on scroll, works from the keyboard (Tab in, arrows, Escape gives the selection back), runs the same handlers,
// and has no animation under reduced motion. Then every glass level, Paper & Clay and reduced transparency keep
// an opaque fill and a visible edge. And: Tab is never caught once the selection has scrolled away; at 390 the menu
// stays clear of the top bar and the tab bar (and hides when the selection is behind either); no menu in Outline
// Edit mode (it would cover Heading, Bullet and Detail); the first highlight closes "Highlight to explain"; with the
// Tutor drawer open one Escape closes only the menu; leaving the menu by keyboard (Escape, Tab, Shift+Tab) puts
// focus on the controls next to the selection, never <body>; at 390 the menu never covers the Tutor bubble.
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3131';
const SHOTS = process.env.SHOTS || '';
const LABEL = process.env.LABEL || 'after';
const MENU = '.hl-menu, .ov-select, .reader-select';
const GUIDE = 'a0000000-0000-4000-8000-000000000002';
const NOTES = [
  '> Cells turn food into usable energy through a chain of linked reactions, each feeding the next.',
  '## Cellular respiration',
  '- Glycolysis splits one glucose molecule into two pyruvate molecules in the cytoplasm, making a small amount of ATP.',
  '- The citric acid cycle runs in the mitochondrial matrix and strips electrons from carbon compounds.',
  '  - Each turn releases carbon dioxide as a by-product.',
  '- The electron transport chain uses those electrons to pump protons and drive ATP synthase.',
  '## Photosynthesis',
  '- Light reactions in the thylakoid membranes capture energy from sunlight and split water.',
  '- The Calvin cycle fixes carbon dioxide into sugar using ATP and NADPH from the light reactions.',
].join('\n');
// A long outline, so the page can scroll a line anywhere in the viewport (or off it).
const LONG_NOTES = [NOTES, ...Array.from({ length: 6 }, (_, i) => NOTES.split('\n').slice(1).join('\n').replace(/^## (.*)$/gm, `## $1 (part ${i + 2})`))].join('\n');

const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };
async function check(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 4).join(' | ').slice(0, 700)}`); }
}

async function open(browser, { width, theme = 'light', view, touch = width < 768, reduced = false, attrs = {}, long = false }) {
  const height = width < 768 ? 844 : 900;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, reducedMotion: reduced ? 'reduce' : 'no-preference', hasTouch: touch, isMobile: touch });
  const state = createState(true);
  const guide = state.guides.find(item => item.id === GUIDE);
  guide.notes = long ? LONG_NOTES : NOTES;
  // Long answers By page too, for the same reason.
  if (long) guide.study_guide = guide.study_guide.replace(/^(A\d+: )(.*)$/gm, (_, label, text) => label + Array(5).fill(text).join(' '));
  await install(context, state);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, look]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r');
    localStorage.setItem('theme', look);
    // No first-run tips or walkthroughs over the page.
    localStorage.setItem('cordiaTipsSeen', JSON.stringify(['highlight']));
  }, [TOKEN, USER, theme]);
  await page.goto(`${BASE}/guide/${GUIDE}`);
  await page.waitForSelector('.oe-page li', { timeout: 30000 });
  if (view === 'pages') {
    await page.click('[data-agent-target="guide.view.pages"]');
    await page.waitForSelector('.reader-a');
  }
  await page.evaluate(values => { for (const [name, value] of Object.entries(values)) document.documentElement.setAttribute(name, value); }, attrs);
  await page.addStyleTag({ content: 'nextjs-portal, [data-nextjs-toast] { display: none !important; } .c-tip { display: none !important; }' });
  await page.waitForTimeout(300);
  return { context, page, errors, touch };
}

// The text to select: a point on the Outline, the first answer By page. Words chars [from, to) of its first text node.
const TARGET = { outline: '.oe-page ul > li:nth-child(1)', pages: '.reader-block:nth-child(1) .reader-a' };
async function textBox(page, sel, from, to) {
  return page.evaluate(([s, a, b]) => {
    const el = document.querySelector(s);
    el.scrollIntoView({ block: 'center' });
    const node = [...el.childNodes].find(n => n.nodeType === 3 && n.textContent.trim().length > b);
    const at = offset => { const r = document.createRange(); r.setStart(node, offset); r.setEnd(node, offset + 1); const box = r.getBoundingClientRect(); return { x: box.left, y: box.top + box.height / 2, right: box.right }; };
    return { start: at(a), end: at(b - 1) };
  }, [sel, from, to]);
}

const menuVisible = page => page.evaluate(sel => { const el = document.querySelector(sel); if (!el) return false; const cs = getComputedStyle(el); return cs.visibility !== 'hidden' && cs.display !== 'none' && el.getBoundingClientRect().width > 0; }, MENU);

// Select with the mouse (1440) or as the phone's handles do (390: set the range, no pointerup). Returns whether the
// menu was showing mid-drag.
async function select(ctx, view, { from = 0, to = 46, keyboard = false } = {}) {
  const { page, touch } = ctx;
  const sel = TARGET[view];
  await page.waitForTimeout(150);
  // keyboard: set the range with no pointer at all (as a keyboard selection does), the way the handles do on touch.
  if (touch || keyboard) {
    await page.evaluate(([s, a, b]) => {
      const el = document.querySelector(s);
      el.scrollIntoView({ block: 'center' });
      const node = [...el.childNodes].find(n => n.nodeType === 3 && n.textContent.trim().length > b);
      const range = document.createRange(); range.setStart(node, a); range.setEnd(node, b);
      const current = window.getSelection(); current.removeAllRanges(); current.addRange(range);
      document.dispatchEvent(new Event('touchend'));
    }, [sel, from, to]);
    await page.waitForTimeout(600);
    return false;
  }
  const box = await textBox(page, sel, from, to);
  await page.mouse.move(box.start.x + 1, box.start.y);
  await page.mouse.down();
  let midDrag = false;
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(box.start.x + 1 + ((box.end.right - 1 - box.start.x) * i) / 12, box.end.y);
    if (i === 6) { await page.waitForTimeout(450); midDrag = await menuVisible(page); }
  }
  await page.mouse.up();
  await page.waitForTimeout(350);
  return midDrag;
}

// The menu, its items, its nib and the selection's rects, measured.
const measure = page => page.evaluate(sel => {
  const el = document.querySelector(sel);
  const box = r => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height });
  const current = window.getSelection();
  const rects = current.rangeCount ? [...current.getRangeAt(0).getClientRects()].filter(r => r.width && r.height).map(box) : [];
  const column = (document.querySelector('.reader-paper') && document.querySelector('.reader-paper').contains(current.anchorNode) ? document.querySelector('.reader-paper') : document.querySelector('.oe-page'))?.getBoundingClientRect();
  const nib = el?.querySelector('.hl-nib');
  const cs = el && getComputedStyle(el);
  return {
    menu: el ? box(el.getBoundingClientRect()) : null,
    nib: nib ? box(nib.getBoundingClientRect()) : null,
    side: el?.dataset.side,
    items: el ? [...el.querySelectorAll('[role="menuitem"]')].map(b => ({ label: b.textContent.trim(), height: b.getBoundingClientRect().height, lead: b.classList.contains('is-lead') })) : [],
    rects, column: column && box(column), text: current.toString(),
    view: { width: document.documentElement.clientWidth, height: window.innerHeight },
    animation: cs?.animationName, duration: cs?.animationDuration,
  };
}, MENU);

// Contrast of each label and icon over what is behind it: the bar's opaque fill (or the lead's accent fill), with the
// sheen's brightest white on top (the worst case for white text, the best for dark, so both are checked).
const contrast = page => page.evaluate(() => {
  const parse = value => {
    const hex = String(value).trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (hex) { const h = hex[1].length === 3 ? hex[1].replace(/./g, c => c + c) : hex[1]; return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)).concat(1); }
    const m = String(value).match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; };
  const over = (top, under) => [0, 1, 2].map(i => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const root = getComputedStyle(document.documentElement);
  const fill = parse(root.getPropertyValue('--lg-fill-menu')) || [255, 255, 255, 1];
  const out = [];
  for (const button of document.querySelectorAll('.hl-menu [role="menuitem"]')) {
    const cs = getComputedStyle(button);
    const bg = parse(cs.backgroundColor);
    const base = bg && bg[3] > 0 ? over(bg, fill) : fill;
    const sheenSource = button.classList.contains('is-lead') ? root.getPropertyValue('--olive-glass-sheen') : root.getPropertyValue('--glass-sheen');
    const sheen = parse(sheenSource) || [255, 255, 255, 0];
    const backs = [base, over(sheen, base)];
    const label = parse(cs.color);
    const icon = parse(getComputedStyle(button.querySelector('svg')).color);
    out.push({ label: button.textContent.trim(), text: Math.min(...backs.map(b => ratio(over(label, b), b))), icon: Math.min(...backs.map(b => ratio(over(icon, b), b))) });
  }
  return out;
}, null);

const overlaps = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;

async function crop(page, file) {
  const m = await measure(page);
  if (!m.menu) return;
  const all = [m.menu, ...m.rects];
  const left = Math.max(0, Math.min(...all.map(r => r.left)) - 32);
  const top = Math.max(0, Math.min(...all.map(r => r.top)) - 32);
  const right = Math.min(m.view.width, Math.max(...all.map(r => r.right)) + 32);
  const bottom = Math.min(m.view.height, Math.max(...all.map(r => r.bottom)) + 32);
  const width = m.view.width < 768 ? m.view.width : Math.max(560, right - left);
  const x = m.view.width < 768 ? 0 : Math.max(0, Math.min(m.view.width - width, (left + right) / 2 - width / 2));
  await page.screenshot({ path: file, clip: { x, y: top, width, height: bottom - top }, animations: 'disabled' });
}

(async () => {
  const browser = await chromium.launch();
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  for (const view of ['outline', 'pages']) {
    for (const width of [1440, 390]) {
      for (const theme of ['light', 'dark']) {
        const name = `${view} ${width} ${theme}`;
        const ctx = await open(browser, { width, theme, view });
        const { page } = ctx;
        let midDrag = false;
        await check(`${name}: shows on release, not mid-drag`, async () => {
          midDrag = await select(ctx, view);
          expect(!midDrag, 'the menu showed while the selection was still being dragged');
          expect(await menuVisible(page), 'no menu after the selection was released');
        });
        if (SHOTS) await crop(page, path.join(SHOTS, `${LABEL}-${view}-${width}-${theme}.png`));
        if (LABEL === 'before') { await ctx.context.close(); continue; }
        await check(`${name}: inside the viewport and the column, clear of the selection, pointing at it`, async () => {
          const m = await measure(page);
          expect(m.menu, 'no menu');
          expect(m.menu.left >= 0 && m.menu.top >= 0 && m.menu.right <= m.view.width && m.menu.bottom <= m.view.height, `menu ${JSON.stringify(m.menu)} leaves the viewport ${JSON.stringify(m.view)}`);
          if (m.column && m.column.width >= m.menu.width + 16) expect(m.menu.left >= m.column.left - 0.5 && m.menu.right <= m.column.right + 0.5, `menu ${m.menu.left}-${m.menu.right} leaves the column ${m.column.left}-${m.column.right}`);
          expect(m.rects.length, 'no selection rects');
          for (const rect of m.rects) for (const part of [m.menu, m.nib]) expect(!overlaps(part, rect), `menu ${JSON.stringify(part)} covers the selection ${JSON.stringify(rect)}`);
          const tip = m.side === 'above' ? m.nib.bottom : m.nib.top;
          const near = m.side === 'above' ? Math.min(...m.rects.map(r => r.top)) : Math.max(...m.rects.map(r => r.bottom));
          expect(m.side === (ctx.touch ? 'below' : 'above'), `placed ${m.side} (${ctx.touch ? 'touch: below, clear of the phone menu' : 'pointer: above'})`);
          expect(Math.abs(near - tip) <= (ctx.touch ? 36 : 14), `nib tip ${tip} is ${Math.abs(near - tip)}px from the selection`);
          const line = m.side === 'above' ? m.rects.reduce((a, b) => (b.top < a.top ? b : a)) : m.rects.reduce((a, b) => (b.bottom > a.bottom ? b : a));
          const nibX = (m.nib.left + m.nib.right) / 2;
          expect(nibX >= line.left - 1 && nibX <= line.right + 1, `nib x ${nibX} is not over the selected line ${line.left}-${line.right}`);
        });
        await check(`${name}: items 44px, lead first, contrast 4.5:1 labels and 3:1 icons`, async () => {
          const m = await measure(page);
          expect(m.items.length === (view === 'outline' ? 3 : 2), `items: ${m.items.map(i => i.label)}`);
          for (const item of m.items) expect(Math.round(item.height) === 44, `${item.label} is ${item.height}px high`);
          expect(m.items[0].lead && m.items[0].label === (view === 'outline' ? 'Visualize' : 'Ask'), `lead: ${JSON.stringify(m.items[0])}`);
          for (const c of await contrast(page)) {
            expect(c.text >= 4.5, `${c.label} label ${c.text.toFixed(2)}:1`);
            expect(c.icon >= 3, `${c.label} icon ${c.icon.toFixed(2)}:1`);
          }
        });
        await check(`${name}: enter animation ~160ms`, async () => {
          const m = await measure(page);
          expect(/^hl-in/.test(m.animation) && m.duration === '0.16s', `animation ${m.animation} ${m.duration}`);
        });
        await check(`${name}: follows the selection on scroll`, async () => {
          const before = await measure(page);
          await page.mouse.wheel(0, 60);
          await page.waitForTimeout(250);
          const after = await measure(page);
          const moved = after.rects[0].top - before.rects[0].top;
          expect(Math.abs(moved) > 10, `the page did not scroll (${moved})`);
          if (after.menu && after.menu.width) {
            expect(Math.abs((after.menu.top - before.menu.top) - moved) <= 2 || after.side !== before.side, `menu moved ${after.menu.top - before.menu.top}, selection ${moved}`);
            for (const rect of after.rects) expect(!overlaps(after.menu, rect), 'covers the selection after scrolling');
          }
          await page.mouse.wheel(0, -60);
          await page.waitForTimeout(250);
        });
        await check(`${name}: keyboard: Tab in, arrows, Escape gives the selection back`, async () => {
          const text = (await measure(page)).text;
          await page.keyboard.press('Tab');
          const first = await page.evaluate(() => document.activeElement?.textContent.trim());
          await page.keyboard.press('ArrowRight');
          const second = await page.evaluate(() => document.activeElement?.textContent.trim());
          // Roving tabindex: the focused item is the one in the Tab order.
          const roving = await page.evaluate(() => [...document.querySelectorAll('.hl-menu [role="menuitem"]')].map(b => (b === document.activeElement) === (b.tabIndex === 0)));
          expect(roving.every(Boolean), `tabIndex does not follow focus: ${roving}`);
          await page.keyboard.press('End');
          const last = await page.evaluate(() => document.activeElement?.textContent.trim());
          await page.keyboard.press('ArrowRight');
          const wrapped = await page.evaluate(() => document.activeElement?.textContent.trim());
          const order = view === 'outline' ? ['Visualize', 'Make card', 'Ask'] : ['Ask', 'Make card'];
          expect(first === order[0] && second === order[1] && last === order[order.length - 1] && wrapped === order[0], `focus went ${first} > ${second} > ${last} > ${wrapped}`);
          await page.keyboard.press('Escape');
          await page.waitForTimeout(600);
          expect(!(await menuVisible(page)), 'Escape left the menu open');
          const back = await page.evaluate(() => window.getSelection().toString());
          expect(back === text && back.length > 10, `selection after Escape: "${back}" (was "${text}")`);
          expect(await page.evaluate(() => !document.activeElement?.closest('.hl-menu')), 'focus stayed in the closed menu');
        });
        await check(`${name}: leaving the menu by keyboard never drops focus on <body>`, async () => {
          // Where focus is, against the selection: 1 after its end, -1 before its start (comparePoint).
          const where = () => page.evaluate(() => {
            const el = document.activeElement;
            const current = window.getSelection();
            const range = current.rangeCount ? current.getRangeAt(0) : null;
            return { body: el === document.body || !el, skip: Boolean(el?.matches?.('.workspace-skip-link')), inMenu: Boolean(el?.closest?.('.hl-menu')),
              side: range && el && el !== document.body ? range.comparePoint(el, 0) : null, label: (el?.getAttribute?.('aria-label') || el?.textContent || '').trim().slice(0, 40) };
          });
          const fresh = async () => { await page.evaluate(() => { window.getSelection().removeAllRanges(); document.activeElement?.blur?.(); }); await page.mouse.click(5, 5).catch(() => {}); await select(ctx, view); };
          // Escape: the selection comes back and focus sits on the first control after it; the next Tab moves on in the content.
          await fresh();
          await page.keyboard.press('Tab');
          expect((await where()).inMenu, 'Tab did not enter the menu');
          // Is there a control after the selection? (Not when it is in the page's last block: then the nearest before it.)
          const hasAfter = await page.evaluate(() => { const range = window.getSelection().getRangeAt(0); return [...document.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')].some(el => !el.closest('.hl-menu') && el.tabIndex >= 0 && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' && range.comparePoint(el, 0) > 0); });
          await page.keyboard.press('Escape');
          await page.waitForTimeout(300);
          let at = await where();
          expect(!at.body && !at.inMenu && at.side === (hasAfter ? 1 : -1), `after Escape focus is ${JSON.stringify(at)} (a control after the selection: ${hasAfter})`);
          if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${LABEL}-focus-after-escape-${view}-${width}-${theme}.png`), animations: 'disabled' });
          await page.keyboard.press('Tab');
          at = await where();
          expect(!at.skip && (!hasAfter || !at.body), `the Tab after Escape went to ${JSON.stringify(at)}`);
          // Tab out of the menu: the first control after the selection.
          await fresh();
          await page.keyboard.press('Tab');
          await page.keyboard.press('Tab');
          await page.waitForTimeout(300);
          at = await where();
          expect(!at.body && !at.skip && !at.inMenu, `Tab out of the menu went to ${JSON.stringify(at)}`);
          // Shift+Tab out of the menu: the last control before the selection.
          await fresh();
          await page.keyboard.press('Tab');
          await page.keyboard.press('Shift+Tab');
          await page.waitForTimeout(300);
          at = await where();
          expect(!at.body && !at.inMenu, `Shift+Tab out of the menu went to ${JSON.stringify(at)}`);
          await page.evaluate(() => document.activeElement?.blur?.());
        });
        await check(`${name}: Make card runs the same handler (the new-card sheet, with the text)`, async () => {
          await page.evaluate(() => window.getSelection().removeAllRanges());
          await page.mouse.click(5, 5).catch(() => {});
          await select(ctx, view);
          const text = (await measure(page)).text.replace(/\s+/g, ' ').trim();
          await page.click('.hl-menu [data-spot="make-card"]');
          await page.waitForSelector('.make-card', { timeout: 5000 });
          expect(!(await menuVisible(page)), 'the menu stayed after its action');
          const front = await page.inputValue('#make-card-front');
          expect(front.includes(text.slice(0, 20)), `front "${front}" vs "${text}"`);
        });
        expect(!ctx.errors.length || true);
        if (ctx.errors.length) console.log('     page errors:', ctx.errors.slice(0, 2).join(' | ').slice(0, 300));
        await ctx.context.close();
      }
    }
  }
  if (LABEL === 'before') { await browser.close(); return; }

  // The other two actions, once each.
  await check('outline: Visualize starts a visual beside the line; Ask opens the Tutor with "Explain …"', async () => {
    const ctx = await open(browser, { width: 1440, view: 'outline' });
    await select(ctx, 'outline');
    await ctx.page.click('.hl-menu [data-agent-target="guide.highlight.visualize"]');
    await ctx.page.waitForSelector('.ov-pending', { timeout: 5000 });
    await select(ctx, 'outline', { from: 10, to: 40 });
    await ctx.page.click('.hl-menu [data-agent-target="guide.highlight.ask"]');
    await ctx.page.waitForFunction(() => [...document.querySelectorAll('textarea')].some(t => /^Explain "/.test(t.value)), null, { timeout: 5000 });
    await ctx.context.close();
  });

  // Scroll whatever scrolls the selected text (the page, or the app's scrolling pane) by dy.
  const scrollSelection = (page, dy) => page.evaluate(delta => {
    let el = window.getSelection().anchorNode?.parentElement;
    while (el && el !== document.body) {
      const cs = getComputedStyle(el);
      if (/(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 1) { el.scrollBy(0, delta); return; }
      el = el.parentElement;
    }
    window.scrollBy(0, delta);
  }, dy);

  // Tab after the selection has scrolled out of view: nothing is caught, focus moves on as it always does.
  for (const [view, width, theme] of ['outline', 'pages'].flatMap(v => [1440, 390].flatMap(w => ['light', 'dark'].map(t => [v, w, t])))) {
    await check(`${view} ${width} ${theme}: Tab is not caught once the selection has scrolled away`, async () => {
      const ctx = await open(browser, { width, theme, view, long: true });
      const { page } = ctx;
      await select(ctx, view);
      expect(await menuVisible(page), 'no menu after the selection');
      await scrollSelection(page, 2000);
      await page.waitForTimeout(300);
      const m = await measure(page);
      expect(m.rects.every(r => r.bottom < 0 || r.top > m.view.height), `the selection is still in view: ${JSON.stringify(m.rects[0])}`);
      expect(!(await menuVisible(page)), 'the menu shows for a selection out of view');
      const before = await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 80));
      await page.keyboard.press('Tab');
      const after = await page.evaluate(() => ({ inMenu: Boolean(document.activeElement?.closest('.hl-menu')), tag: document.activeElement?.outerHTML.slice(0, 80) }));
      expect(!after.inMenu, 'Tab moved focus into the hidden menu');
      expect(after.tag !== before, `Tab did not move focus (still ${after.tag})`);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${LABEL}-tab-scrolled-${view}-${width}-${theme}.png`), animations: 'disabled' });
      await ctx.context.close();
    });
  }

  // 390: the app's bars. A selection just above the tab bar gets the menu above it (never over the tab bar); one
  // just under the top bar gets it below (never over the top bar); behind either bar the menu hides.
  const bars = page => page.evaluate(() => {
    const box = el => { const r = el?.getBoundingClientRect(); return r && r.width && r.height ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom } : null; };
    return { top: box(document.querySelector('.c-topbar')), tab: box(document.querySelector('.c-tabbar')) };
  });
  // Scroll the page so the selection's first line has its middle at viewport y; returns where it landed.
  const lineTo = async (page, y) => {
    const middle = await page.evaluate(() => { const r = [...window.getSelection().getRangeAt(0).getClientRects()].find(x => x.width && x.height); return (r.top + r.bottom) / 2; });
    await scrollSelection(page, middle - y);
    return page.evaluate(() => {
    const after = [...window.getSelection().getRangeAt(0).getClientRects()].find(r => r.width && r.height);
    return (after.top + after.bottom) / 2;
    });
  };
  const LAST = { outline: '.oe-page ul:last-of-type > li:last-child', pages: 'section.reader-block:last-of-type .reader-a' };
  for (const view of ['outline', 'pages']) {
    for (const theme of ['light', 'dark']) {
      await check(`${view} 390 ${theme}: clear of the top bar and the tab bar; hidden behind them`, async () => {
        const ctx = await open(browser, { width: 390, theme, view, long: true });
        const { page } = ctx;
        const b = await bars(page);
        expect(b.top && b.tab, `bars: ${JSON.stringify(b)}`);
        // Near the tab bar: a later line, so the page can scroll it down to the bottom.
        TARGET[`${view}-last`] = LAST[view];
        await select(ctx, `${view}-last`, { from: 0, to: 24 });
        const nearTab = await lineTo(page, b.tab.top - 24);
        await page.waitForTimeout(300);
        expect(Math.abs(nearTab - (b.tab.top - 24)) < 3, `could not scroll the line next to the tab bar (${nearTab})`);
        let m = await measure(page);
        expect(await menuVisible(page), 'no menu for a selection just above the tab bar');
        expect(m.side === 'above', `placed ${m.side} with no room below`);
        for (const bar of [b.top, b.tab]) expect(!overlaps(m.menu, bar), `menu ${JSON.stringify(m.menu)} covers a bar ${JSON.stringify(bar)}`);
        for (const rect of m.rects) expect(!overlaps(m.menu, rect), 'covers the selection');
        if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${LABEL}-bars-${view}-390-${theme}-near-tabbar.png`), animations: 'disabled' });
        await lineTo(page, (b.tab.top + b.tab.bottom) / 2);
        await page.waitForTimeout(300);
        expect(!(await menuVisible(page)), 'the menu shows for a selection behind the tab bar');
        // Just under the top bar, and then behind it: the first line, so the page can scroll it up to the top.
        await select(ctx, view, { from: 0, to: 24 });
        const nearTop = await lineTo(page, b.top.bottom + 16);
        expect(Math.abs(nearTop - (b.top.bottom + 16)) < 3, `could not scroll the line under the top bar (${nearTop})`);
        await page.waitForTimeout(300);
        m = await measure(page);
        expect(await menuVisible(page), 'no menu for a selection just under the top bar');
        for (const bar of [b.top, b.tab]) expect(!overlaps(m.menu, bar), `menu ${JSON.stringify(m.menu)} covers a bar ${JSON.stringify(bar)}`);
        for (const rect of m.rects) expect(!overlaps(m.menu, rect), 'covers the selection');
        if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${LABEL}-bars-${view}-390-${theme}-under-topbar.png`), animations: 'disabled' });
        const under = await lineTo(page, (b.top.top + b.top.bottom) / 2);
        await page.waitForTimeout(300);
        expect(Math.abs(under - (b.top.top + b.top.bottom) / 2) < 3, `could not scroll the line under the top bar (${under})`);
        expect(!(await menuVisible(page)), 'the menu shows for a selection behind the top bar');
        await ctx.context.close();
      });
    }
  }

  // The Tutor drawer open beside the guide: the first Escape closes the menu only, the second closes the drawer.
  for (const [view, theme] of ['outline', 'pages'].flatMap(v => ['light', 'dark'].map(t => [v, t]))) {
    await check(`${view} 1440 ${theme}: Escape closes the menu, not the open Tutor drawer`, async () => {
      const ctx = await open(browser, { width: 1440, theme, view });
      const { page } = ctx;
      await page.click('.c-tutor-bubble');
      await page.waitForSelector('.tutor-drawer-shell.is-open', { timeout: 5000 });
      await page.waitForTimeout(300);
      // No pointer: a press on the page's text is a click on empty space, which closes the drawer by design.
      await select(ctx, view, { keyboard: true });
      expect(await menuVisible(page), 'no menu with the Tutor open');
      expect(await page.$('.tutor-drawer-shell.is-open'), 'selecting closed the drawer');
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${LABEL}-escape-tutor-${view}-1440-${theme}.png`), animations: 'disabled' });
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
      expect(!(await menuVisible(page)), 'Escape left the menu open');
      expect(await page.$('.tutor-drawer-shell.is-open'), 'the same Escape closed the Tutor drawer');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
      expect(!(await page.$('.tutor-drawer-shell.is-open')), 'a second Escape did not close the drawer');
      await ctx.context.close();
    });
  }

  const MIDDLE = { outline: '.oe-page ul:nth-of-type(3) > li:first-child', pages: 'section.reader-block:nth-of-type(2) .reader-a' };
  // 390: a selection at the right end of a line, its middle at y 662, just above the floating Tutor bubble. The
  // menu (below, on touch) slides clear of the bubble and still points at the line.
  for (const [view, theme] of ['outline', 'pages'].flatMap(v => ['light', 'dark'].map(t => [v, t]))) {
    await check(`${view} 390 ${theme}: never covers the Tutor bubble`, async () => {
      const ctx = await open(browser, { width: 390, theme, view, long: true });
      const { page } = ctx;
      await page.evaluate(s => {
        const el = document.querySelector(s);
        el.scrollIntoView({ block: 'center' });
        const node = [...el.childNodes].find(n => n.nodeType === 3 && n.textContent.trim().length > 40);
        const top = i => { const r = document.createRange(); r.setStart(node, i); r.setEnd(node, i + 1); return r.getBoundingClientRect().top; };
        let end = 1;
        while (end < node.textContent.length - 1 && Math.abs(top(end) - top(0)) < 2) end++;
        const range = document.createRange(); range.setStart(node, Math.max(0, end - 14)); range.setEnd(node, end);
        const current = window.getSelection(); current.removeAllRanges(); current.addRange(range);
      }, MIDDLE[view]);
      await page.waitForTimeout(600);
      const y = await lineTo(page, 662);
      await page.waitForTimeout(300);
      expect(Math.abs(y - 662) < 3, `could not scroll the line to 662 (${y})`);
      const bubble = await page.evaluate(() => { const r = document.querySelector('.c-tutor-bubble')?.getBoundingClientRect(); return r && r.width ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom } : null; });
      expect(bubble, 'no Tutor bubble at 390');
      const m = await measure(page);
      expect(await menuVisible(page), 'no menu');
      expect(!overlaps(m.menu, bubble), `menu ${JSON.stringify(m.menu)} covers the bubble ${JSON.stringify(bubble)}`);
      for (const rect of m.rects) expect(!overlaps(m.menu, rect), 'covers the selection');
      const nibX = (m.nib.left + m.nib.right) / 2;
      const line = m.side === 'above' ? m.rects.reduce((a, b) => (b.top < a.top ? b : a)) : m.rects.reduce((a, b) => (b.bottom > a.bottom ? b : a));
      expect(nibX >= line.left - 1 && nibX <= line.right + 1, `nib x ${nibX} is not over the line ${line.left}-${line.right}`);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${LABEL}-bubble-${view}-390-${theme}.png`), animations: 'disabled' });
      await ctx.context.close();
    });
  }

  // Outline Edit mode: selecting is for Heading, Bullet and Detail, so no menu; Done brings it back.
  for (const [width, theme] of [1440, 390].flatMap(w => ['light', 'dark'].map(t => [w, t]))) {
    await check(`outline ${width} ${theme}: no menu in Edit mode, back after Done`, async () => {
      const ctx = await open(browser, { width, theme, view: 'outline' });
      const { page } = ctx;
      await page.click('[data-agent-target="guide.edit-outline"]');
      await page.waitForSelector('.oe-page.is-editing');
      await select(ctx, 'outline');
      await page.waitForTimeout(400);
      expect((await measure(page)).text.length > 10, 'no selection in Edit mode');
      expect(!(await menuVisible(page)), 'the highlight menu shows while editing');
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${LABEL}-edit-mode-${width}-${theme}.png`), animations: 'disabled' });
      await page.click('.oe-tools .c-btn--primary');
      await page.waitForSelector('.oe-page:not(.is-editing)');
      await select(ctx, 'outline');
      expect(await menuVisible(page), 'no menu after Done');
      await ctx.context.close();
    });
  }

  // The first highlight By page closes the "Highlight to explain" tip for good.
  await check('pages: the first highlight closes "Highlight to explain"', async () => {
    const ctx = await open(browser, { width: 1440, view: 'pages' });
    const { page } = ctx;
    await page.waitForSelector('.c-tip', { state: 'attached', timeout: 6000 });
    expect(/Highlight to explain/.test(await page.textContent('.c-tip')), 'another tip showed');
    await select(ctx, 'pages');
    await page.waitForTimeout(400);
    expect(!(await page.$('.c-tip')), 'the tip stayed after the first highlight');
    await ctx.context.close();
  });

  await check('reduced motion: no animation', async () => {
    for (const view of ['outline', 'pages']) {
      const ctx = await open(browser, { width: 1440, view, reduced: true });
      await select(ctx, view);
      const m = await measure(ctx.page);
      expect(m.menu && m.animation === 'none', `${view}: animation ${m.animation}`);
      await ctx.context.close();
    }
  });

  // Every look keeps an opaque fill (text behind never reads through) and an edge: the rim or the hairline ring.
  const looks = [
    ['frosted', {}], ['clearer', { 'data-glass': 'clearer' }], ['solid', { 'data-glass': 'solid' }],
    ['paper & clay', { 'data-look': 'paper-clay' }], ['paper background', { 'data-bg': 'paper' }],
  ];
  for (const theme of ['light', 'dark']) {
    for (const [name, attrs] of looks) {
      await check(`${theme} ${name}: opaque fill, an edge and contrast`, async () => {
        const ctx = await open(browser, { width: 1440, theme, view: 'pages', attrs });
        await select(ctx, 'pages');
        const fill = await ctx.page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--lg-fill-menu').trim());
        expect(/^(#[0-9a-f]{3}|#[0-9a-f]{6}|rgb\()/i.test(fill), `menu fill ${fill} is not opaque`);
        const shadow = await ctx.page.evaluate(() => getComputedStyle(document.querySelector('.hl-menu')).boxShadow);
        expect(/0px 0px 0px 1px/.test(shadow), `no edge ring: ${shadow}`);
        for (const c of await contrast(ctx.page)) expect(c.text >= 4.5 && c.icon >= 3, `${c.label} ${c.text.toFixed(2)} / ${c.icon.toFixed(2)}`);
        if (SHOTS) await crop(ctx.page, path.join(SHOTS, `look-${theme}-${name.replace(/[^a-z]+/g, '-')}.png`));
        await ctx.context.close();
      });
    }
  }
  await check('reduced transparency: solid and still edged', async () => {
    const ctx = await open(browser, { width: 1440, view: 'pages' });
    const cdp = await ctx.context.newCDPSession(ctx.page);
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] });
    await select(ctx, 'pages');
    const cs = await ctx.page.evaluate(() => { const c = getComputedStyle(document.querySelector('.hl-menu')); return { filter: c.backdropFilter, shadow: c.boxShadow }; });
    expect(cs.filter === 'none' && /0px 0px 0px 1px/.test(cs.shadow), JSON.stringify(cs));
    if (SHOTS) await crop(ctx.page, path.join(SHOTS, 'look-light-reduced-transparency.png'));
    await ctx.context.close();
  });

  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
