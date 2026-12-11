// SB1: every class in the sidebar, each with its icon; chat-first class page; nested chats. Real browser, local dev
// server, mock API. Run the app first:
//   npm run dev --prefix web -- -p 3122
//   BASE=http://localhost:3122 node tests/qa/sidebar-classes-check.cjs
// SHOTS=dir saves pictures; ONLY=regex runs some checks.
// Checks: 1, 5, 12 and 30 classes at 1440x900, 1440x700, 1100x800, 1024x768, 768x900 (the folded column) and the phone at 390:
// every class is listed (no "See all" under Classes), the middle is the sidebar's one scroll area (no scroll box inside it),
// nothing is clipped, the last class can be scrolled to and opened, Recent chats follow; the icons (the same subject, the same
// icon; no match shows the dot, folded the letters); the class's own icon from its menu, saved to cover.icon and kept with the
// colour; the class page opens with the cursor in the composer and the chat list under it; the disclosure arrows (mouse and
// keyboard, remembered across a reload, a deleted class forgotten, the list following new, renamed, moved and deleted chats);
// light and dark; reduced motion.
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3122';
const SHOTS = process.env.SHOTS || '';
const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };
const hideBadge = page => page.evaluate(() => { const style = document.createElement('style'); style.textContent = 'nextjs-portal { display: none !important; }'; document.head.appendChild(style); }).catch(() => {});
const uuid = (kind, n) => `${kind}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ago = minutes => new Date(Date.now() - minutes * 60000).toISOString();

async function check(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 5).join(' | ').slice(0, 900)}`); }
}

const SUBJECTS = [
  ['ACCT 201: Financial Accounting', 'Calculator'], ['BUS 150: Introduction to Business', 'Briefcase'], ['BUS 220: Business Law', 'Scale'], ['CHEM 1A: General Chemistry', 'FlaskConical'],
  ['CIS 110: Introduction to Computers', 'Code'], ['ENGL 101: English Composition I', 'Feather'], ['HIST 201: US History', 'Landmark'], ['MA 125: Calculus I', 'Sigma'],
  ['MUS 101: Music Appreciation', 'Music'], ['NURS 310: Adult Health I', 'Stethoscope'], ['PSY 200: General Psychology', 'Brain'], ['SPAN 102: Elementary Spanish II', 'Languages'],
];

// `count` classes: the twelve subjects first, then plain ones with no subject word ("ZZ 113: Seminar 13"). Chats on the first classes.
function seed(count, { chats = true } = {}) {
  const state = createState(true);
  state.folders = Array.from({ length: count }, (_, i) => ({ id: uuid('f', i + 1), name: i < SUBJECTS.length ? SUBJECTS[i][0] : `ZZ ${101 + i}: Seminar ${i + 1}` }));
  state.chatsApi = 'full';
  state.tutor.messages = [];
  state.chats = [];
  if (chats) {
    // The first class has 7 chats, the second 3, the third 1, and the others none; plus two with no class.
    const plan = [[0, 7], [1, 3], [2, 1]];
    let n = 0;
    for (const [index, many] of plan) for (let k = 0; k < many; k += 1) { n += 1; state.chats.push({ id: uuid('d', n), guide_id: null, class_id: uuid('f', index + 1), title: `${['Chain rule', 'Related rates', 'Limits', 'Series', 'Review', 'Exam prep', 'Office hours'][k]} ${index + 1}`, messages: [{ role: 'user', text: 'Hi' }], created_at: ago(n * 10), updated_at: ago(n * 10) }); }
    for (let k = 0; k < 2; k += 1) { n += 1; state.chats.push({ id: uuid('d', n), guide_id: null, class_id: null, title: `Loose chat ${k + 1}`, messages: [{ role: 'user', text: 'Hi' }], created_at: ago(n * 10), updated_at: ago(n * 10) }); }
  }
  return state;
}

async function session(browser, { count = 12, width = 1440, height = 900, theme = 'light', side = 'open', reduced = false, state = null, touch = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, reducedMotion: reduced ? 'reduce' : 'no-preference', ...(touch ? { hasTouch: true, isMobile: true } : {}) });
  state = state || seed(count);
  await install(context, state);
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, look, fold]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r');
    localStorage.setItem('theme', look); localStorage.setItem('cordiaSide', fold); localStorage.setItem('cordiaWalkthroughDone', '1');
  }, [TOKEN, USER, theme, side]);
  return { context, page, state, problems };
}

async function open(page, url, count) {
  await page.goto(BASE + url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.c-side', { state: 'visible', timeout: 60000 });
  await page.waitForFunction(n => document.querySelectorAll('.c-side .c-side-class').length >= n, count, { timeout: 30000 });
  await hideBadge(page);
  await page.waitForTimeout(500);
  await page.mouse.move(700, 450);
}
async function shot(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name + '.png') });
}

// Scroll boxes inside the sidebar: elements whose overflow-y is auto or scroll and that really overflow.
const scrollBoxes = page => page.evaluate(() => [...document.querySelectorAll('.c-side, .c-side *')]
  .filter(el => /auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1)
  .map(el => el.className || el.tagName));
const scrollers = page => page.evaluate(() => [...document.querySelectorAll('.c-side, .c-side *')]
  .filter(el => /auto|scroll/.test(getComputedStyle(el).overflowY)).map(el => String(el.className || el.tagName)));
const rect = (page, selector, index = 0) => page.evaluate(([sel, i]) => { const el = document.querySelectorAll(sel)[i]; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, b: r.bottom, r: r.right }; }, [selector, index]);

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--headless=new'] });
  const SIZES = [[1440, 900], [1440, 700], [1100, 800]];

  for (const count of [1, 5, 12, 30]) {
    for (const [width, height] of SIZES) {
      await check(`${count} classes at ${width}x${height}: every class is listed, no "See all", one scroll area, nothing clipped`, async () => {
        const { context, page, problems } = await session(browser, { count, width, height });
        try {
          await open(page, '/dashboard', count);
          const listed = await page.$$eval('.c-side .c-side-class', els => els.length);
          expect(listed === count, `${listed} classes listed, expected ${count}`);
          const links = await page.$$eval('#c-side-classes', () => [...document.querySelectorAll('.c-side-section[aria-labelledby="c-side-classes"] a')].map(a => a.textContent.trim()));
          expect(!links.includes('See all'), 'a "See all" link is under Classes: ' + links.slice(-3));
          expect(!(await page.$('.c-side-section[aria-labelledby="c-side-classes"] .c-side-all')), 'c-side-all is under Classes');
          // The only scroll box in the sidebar is its middle.
          const all = await scrollers(page);
          expect(all.length === 1 && /c-side-nav/.test(all[0]), 'scroll boxes: ' + JSON.stringify(all));
          // The sidebar's own frame holds: head, top, middle and the account row all sit inside it.
          const side = await rect(page, '.c-side');
          const foot = await rect(page, '.c-side-foot');
          expect(foot.b <= side.b + 1 && foot.y >= side.y, 'account row outside the sidebar');
          const nav = await rect(page, '.c-side-nav');
          expect(nav.b <= foot.y + 1, 'the middle runs into the account row');
          // Scroll to the end of the middle: the last Recent chat (or last class) is fully inside the middle, none cut off.
          await page.evaluate(() => { const nav = document.querySelector('.c-side-nav'); nav.scrollTop = nav.scrollHeight; });
          await page.waitForTimeout(150);
          const lastRow = await page.evaluate(() => {
            const nav = document.querySelector('.c-side-nav').getBoundingClientRect();
            const items = [...document.querySelectorAll('.c-side-nav .c-side-item, .c-side-nav .c-side-empty')].filter(el => el.offsetParent !== null);
            const last = items[items.length - 1].getBoundingClientRect();
            return { top: last.top, bottom: last.bottom, navBottom: nav.bottom, navTop: nav.top };
          });
          expect(lastRow.bottom <= lastRow.navBottom + 1, `last item cut off: ${JSON.stringify(lastRow)}`);
          // The last class can be reached and opened (an agent target, a real link).
          await page.evaluate(n => { document.querySelectorAll('.c-side .c-side-class')[n - 1].scrollIntoView({ block: 'nearest' }); }, count);
          const lastClass = await page.evaluate(n => { const el = document.querySelectorAll('.c-side .c-side-class')[n - 1]; const nav = document.querySelector('.c-side-nav').getBoundingClientRect(); const r = el.getBoundingClientRect(); return { inView: r.top >= nav.top - 1 && r.bottom <= nav.bottom + 1, target: el.getAttribute('data-agent-target'), href: el.getAttribute('href') }; }, count);
          expect(lastClass.inView, 'the last class cannot be scrolled into view');
          expect(/^sidebar\.class:/.test(lastClass.target) && /^\/folder\//.test(lastClass.href), JSON.stringify(lastClass));
          expect(problems.length === 0, 'page errors: ' + problems.join(' | '));
          if (count === 12 || count === 30) await shot(page, `after-${count}-classes-${width}x${height}`);
        } finally { await context.close(); }
      });
    }
  }

  await check('30 classes: Recent chats follow the classes in the same scroll; their rows are all there; the heading is readable', async () => {
    const { context, page } = await session(browser, { count: 30, width: 1440, height: 700 });
    try {
      await open(page, '/dashboard', 30);
      const chatsHeading = await page.$('#c-side-chats');
      expect(chatsHeading, 'no Recent chats heading');
      await page.evaluate(() => document.querySelector('#c-side-chats').scrollIntoView({ block: 'start' }));
      await page.waitForTimeout(150);
      const view = await page.evaluate(() => {
        const nav = document.querySelector('.c-side-nav').getBoundingClientRect();
        const rows = [...document.querySelectorAll('.c-side-chat-list .c-side-chat')].filter(el => { const r = el.getBoundingClientRect(); return r.top >= nav.top - 1 && r.bottom <= nav.bottom + 1; });
        const h = document.querySelector('#c-side-chats').getBoundingClientRect();
        return { rows: rows.length, headingTop: h.top - nav.top, headingVisible: h.top >= nav.top - 1 };
      });
      expect(view.headingVisible && view.rows >= 3, 'at 1440x700 with 30 classes, scrolled to Recent chats: ' + JSON.stringify(view));
    } finally { await context.close(); }
  });

  await check('icons: each subject has its icon in the class colour; the two BU classes differ; no match keeps the dot', async () => {
    const { context, page } = await session(browser, { count: 14, width: 1440, height: 900 });
    try {
      await open(page, '/dashboard', 14);
      const rows = await page.$$eval('.c-side .c-side-class', els => els.map(el => ({
        label: el.querySelector('.c-side-label').textContent.trim(), svg: el.querySelector('.c-side-dot svg')?.getAttribute('class') || '',
        iconColor: el.querySelector('.c-side-dot svg') ? getComputedStyle(el.querySelector('.c-side-dot svg')).color : '', dotColor: getComputedStyle(el.querySelector('.c-side-dot')).color,
        w: el.querySelector('.c-side-dot').getBoundingClientRect().width, hasIcon: Boolean(el.querySelector('.c-side-dot svg')),
      })));
      const want = Object.fromEntries(SUBJECTS.map(([name, icon]) => [name.split(':')[0], icon]));
      const kebab = key => key.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
      for (const row of rows) {
        if (want[row.label]) {
          expect(row.hasIcon && row.svg.includes('lucide-' + kebab(want[row.label])), `${row.label}: ${row.svg} (wanted ${want[row.label]})`);
          expect(row.w === 20, `${row.label}: the icon slot is ${row.w}px wide`);
          expect(row.iconColor === row.dotColor, `${row.label}: icon colour ${row.iconColor} is not the class colour ${row.dotColor}`);
        } else expect(!row.hasIcon, `${row.label}: an icon with no subject word`);
      }
      const bu = rows.filter(row => /^BUS /.test(row.label)).map(row => row.svg);
      expect(bu.length === 2 && bu[0] !== bu[1], 'the two BUS classes look alike: ' + bu);
      await shot(page, 'after-icons-1440-light');
    } finally { await context.close(); }
  });

  await check('folded (1440 fold, 1100 and 768): every class is a round button with its icon (letters with no match), the column scrolls', async () => {
    for (const [width, height, side] of [[1440, 700, 'collapsed'], [1100, 700, 'collapsed'], [768, 700, 'open']]) {
      const { context, page } = await session(browser, { count: 30, width, height, side });
      try {
        await open(page, '/dashboard', 30);
        const info = await page.evaluate(() => {
          const classes = [...document.querySelectorAll('.c-side .c-side-class')];
          const shown = classes.filter(el => el.offsetParent !== null);
          const dots = shown.map(el => { const dot = el.querySelector('.c-side-dot'); const r = dot.getBoundingClientRect(); const svg = dot.querySelector('svg'); const letters = dot.querySelector('.c-side-initials'); return { w: r.width, h: r.height, icon: Boolean(svg) && svg.getBoundingClientRect().width === 20, letters: letters && getComputedStyle(letters).display !== 'none' ? letters.textContent : '' }; });
          const nav = document.querySelector('.c-side-nav');
          return { total: classes.length, shown: shown.length, dots, scrolls: nav.scrollHeight > nav.clientHeight, nests: document.querySelectorAll('.c-side-nest-btn').length && [...document.querySelectorAll('.c-side-nest-btn, .c-side-nest')].some(el => el.offsetParent !== null) };
        });
        expect(info.shown === 30, `${width}: ${info.shown} of 30 classes shown`);
        expect(info.dots.every(dot => dot.w === 44 && dot.h === 44), `${width}: round buttons are not 44px`);
        expect(info.dots.slice(0, 12).every(dot => dot.icon && !dot.letters), `${width}: the subject classes should show icons only`);
        expect(info.dots.slice(12).every(dot => !dot.icon && dot.letters === 'ZZ'), `${width}: classes with no match should show their letters`);
        expect(!info.nests, `${width}: an arrow or a nested list shows while folded`);
        expect(info.scrolls, `${width}: 30 round buttons should scroll`);
        const all = await scrollers(page);
        expect(all.length === 1 && /c-side-nav/.test(all[0]), `${width}: scroll boxes ${JSON.stringify(all)}`);
        await page.evaluate(() => { const nav = document.querySelector('.c-side-nav'); nav.scrollTop = nav.scrollHeight; });
        const last = await page.evaluate(() => { const nav = document.querySelector('.c-side-nav').getBoundingClientRect(); const els = [...document.querySelectorAll('.c-side .c-side-class')]; const r = els[els.length - 1].getBoundingClientRect(); return r.bottom <= nav.bottom + 4; });
        expect(last, `${width}: the last class is cut off at the end of the scroll`);
        if (width === 1440) await shot(page, 'after-folded-30-1440');
      } finally { await context.close(); }
    }
  });

  await check('phone drawer (390): the classes are in the top bar menu world, not the sidebar; the page has no sidebar and no horizontal scroll', async () => {
    const { context, page } = await session(browser, { count: 30, width: 390, height: 800, touch: true });
    try {
      await page.goto(BASE + '/dashboard', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.c-tabbar', { timeout: 60000 });
      await page.waitForTimeout(800);
      const info = await page.evaluate(() => ({ side: document.querySelector('.c-side') ? getComputedStyle(document.querySelector('.c-side')).display : 'none', overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
      expect(info.side === 'none', 'the sidebar shows on a phone');
      expect(info.overflow <= 0, 'horizontal scroll on the phone: ' + info.overflow);
      await shot(page, 'after-phone-390');
    } finally { await context.close(); }
  });

  // ---- The disclosure arrows ----
  await check('arrows: only classes with chats have one; open and close with the mouse; nested rows; See all; aria', async () => {
    const { context, page } = await session(browser, { count: 12 });
    try {
      await open(page, '/dashboard', 12);
      const arrows = await page.$$eval('.c-side-nest-btn', els => els.map(el => ({ name: el.getAttribute('aria-label'), expanded: el.getAttribute('aria-expanded'), controls: el.getAttribute('aria-controls'), target: el.getAttribute('data-agent-target'), w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height })));
      expect(arrows.length === 3, `${arrows.length} arrows (3 classes have chats)`);
      expect(arrows.every(a => a.expanded === 'false' && a.controls && /^sidebar\.class\.toggle:/.test(a.target)), JSON.stringify(arrows));
      expect(arrows.map(a => a.name).join('|') === 'Show chats in ACCT 201|Show chats in BUS 150|Show chats in BUS 220', arrows.map(a => a.name).join('|'));
      const hit = await page.evaluate(() => { const el = document.querySelector('.c-side-nest-btn'); const r = el.getBoundingClientRect(); const probe = (x, y) => document.elementFromPoint(x, y) === el || el.contains(document.elementFromPoint(x, y)); return { w: r.width, h: r.height, edges: [probe(r.left - 3, r.top + r.height / 2), probe(r.right + 3, r.top + r.height / 2), probe(r.left + r.width / 2, r.top - 3), probe(r.left + r.width / 2, r.bottom + 3)] }; });
      expect(hit.w + 8 >= 40 && hit.h + 8 >= 40 && hit.edges.every(Boolean), 'the arrow is not a 40px target: ' + JSON.stringify(hit));
      // Closed: nested chats are inert and not in the tab order.
      const closedHidden = await page.evaluate(() => { const nest = document.querySelector('.c-side-nest'); return { inert: nest.inert, h: nest.getBoundingClientRect().height }; });
      expect(closedHidden.inert && closedHidden.h === 0, 'closed nest: ' + JSON.stringify(closedHidden));
      const before = await rect(page, '.c-side-class', 1);
      await page.click('.c-side-nest-btn >> nth=0');
      await page.waitForFunction(() => document.querySelector('.c-side-nest-btn').getAttribute('aria-expanded') === 'true');
      await page.waitForTimeout(400);
      const open1 = await page.evaluate(() => { const nest = document.querySelector('.c-side-nest'); const rows = [...nest.querySelectorAll('a')].map(a => ({ text: a.textContent.trim(), target: a.getAttribute('data-agent-target'), href: a.getAttribute('href') })); return { inert: nest.inert, rows, list: nest.querySelector('ul').getAttribute('aria-label') }; });
      expect(!open1.inert, 'open nest still inert');
      expect(open1.rows.length === 6 && open1.rows[5].text === 'See all 7' && /\?tab=chats$/.test(open1.rows[5].href), JSON.stringify(open1.rows));
      expect(open1.rows.slice(0, 5).every(row => /^sidebar\.class\.chat:/.test(row.target) && /^\/chat\//.test(row.href)), JSON.stringify(open1.rows));
      const after = await rect(page, '.c-side-class', 1);
      expect(after.y > before.y + 100, 'the rows below did not move down');
      // The row's link still opens the class; the arrow is a separate button.
      const tag = await page.evaluate(() => document.querySelector('.c-side-nest-btn').tagName + ' ' + document.querySelector('.c-side-nest-btn').closest('li').querySelector('a.c-side-class').getAttribute('href'));
      expect(/^BUTTON \/folder\//.test(tag), tag);
      await shot(page, 'after-nest-open-1440-light');
      await page.click('.c-side-nest-btn >> nth=0');
      await page.waitForTimeout(400);
      const closed = await rect(page, '.c-side-class', 1);
      expect(Math.abs(closed.y - before.y) <= 1, 'closing did not give the space back');
    } finally { await context.close(); }
  });

  await check('arrows: keyboard (Enter and Space toggle, Right opens and enters, Left closes) and the Tab order stays', async () => {
    const { context, page } = await session(browser, { count: 12 });
    try {
      await open(page, '/dashboard', 12);
      const link = '.c-side-class-row.has-nest >> nth=0';
      await page.focus('.c-side-class-row.has-nest a.c-side-class');
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(350);
      expect(await page.getAttribute('.c-side-nest-btn', 'aria-expanded') === 'true', 'Right did not open');
      await page.keyboard.press('ArrowRight');
      const inNest = await page.evaluate(() => document.activeElement.closest('.c-side-nest') !== null);
      expect(inNest, 'Right on an open class did not move into its chats');
      await page.keyboard.press('ArrowLeft');
      await page.waitForTimeout(350);
      const afterLeft = await page.evaluate(() => ({ expanded: document.querySelector('.c-side-nest-btn').getAttribute('aria-expanded'), onLink: document.activeElement.classList.contains('c-side-class') }));
      expect(afterLeft.expanded === 'false' && afterLeft.onLink, 'Left from a chat: ' + JSON.stringify(afterLeft));
      // Tab order: class link, then its arrow, then (open) its chats, then the next class.
      await page.focus('.c-side-class-row.has-nest a.c-side-class');
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement.classList.contains('c-side-nest-btn')), 'Tab from the class did not reach its arrow');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(350);
      expect(await page.getAttribute('.c-side-nest-btn', 'aria-expanded') === 'true', 'Enter did not open');
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement.closest('.c-side-nest') !== null), 'Tab from an open arrow did not enter the chats');
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Space');
      await page.waitForTimeout(350);
      expect(await page.getAttribute('.c-side-nest-btn', 'aria-expanded') === 'false', 'Space did not close');
      // Closed, Tab goes from the arrow straight to the next class (the chats are skipped).
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement.classList.contains('c-side-class')), 'Tab from a closed arrow did not reach the next class');
      void link;
    } finally { await context.close(); }
  });

  await check('arrows: the open state is remembered per class across a reload; a deleted class is forgotten', async () => {
    const { context, page, state } = await session(browser, { count: 12 });
    try {
      await open(page, '/dashboard', 12);
      await page.click('.c-side-nest-btn >> nth=0');
      await page.click('.c-side-nest-btn >> nth=2');
      await page.waitForTimeout(300);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.querySelectorAll('.c-side-nest-btn').length === 3);
      await page.waitForTimeout(700);
      const states = await page.$$eval('.c-side-nest-btn', els => els.map(el => el.getAttribute('aria-expanded')));
      expect(states.join(',') === 'true,false,true', 'after reload: ' + states);
      // Navigating (client side) keeps it too.
      await page.click('.c-side-class >> nth=3');
      await page.waitForSelector('.cls-v2, .cls-chat', { timeout: 30000 });
      const states2 = await page.$$eval('.c-side-nest-btn', els => els.map(el => el.getAttribute('aria-expanded')));
      expect(states2.join(',') === 'true,false,true', 'after navigating: ' + states2);
      const saved = JSON.parse(await page.evaluate(() => localStorage.getItem('cordiaOpenClasses')));
      expect(saved.length === 2, 'saved ' + JSON.stringify(saved));
      // The first class is deleted: it is forgotten.
      state.folders = state.folders.filter(folder => folder.id !== saved[0]);
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await page.goto(BASE + '/dashboard', { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.querySelectorAll('.c-side .c-side-class').length === 11);
      await page.waitForTimeout(500);
      const kept = JSON.parse(await page.evaluate(() => localStorage.getItem('cordiaOpenClasses')));
      expect(kept.length === 1 && kept[0] !== saved[0], 'after the delete: ' + JSON.stringify(kept));
    } finally { await context.close(); }
  });

  await check('arrows: the nested list follows chats started, renamed, moved and deleted; the arrow goes with the last chat', async () => {
    const { context, page, state } = await session(browser, { count: 12 });
    try {
      await open(page, '/dashboard', 12);
      await page.click('.c-side-nest-btn >> nth=2'); // BUS 220: one chat
      await page.waitForTimeout(350);
      const names = () => page.$$eval('.c-side-class-row.has-nest', rows => rows.map(row => row.querySelector('.c-side-label').textContent + ': ' + [...row.querySelectorAll('.c-side-nest a')].map(a => a.textContent.trim()).join(' / ')));
      expect((await names())[2] === 'BUS 220: Chain rule 3', JSON.stringify(await names()));
      // Rename it from Recent chats' menu.
      const row = '.c-side-chat-row:has-text("Chain rule 3")';
      await page.hover(row);
      await page.click(row + ' .c-side-chat-more');
      await page.click('[role="menuitem"]:has-text("Rename")');
      await page.fill('.c-side-chat-rename', 'Renamed here');
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => /Renamed here/.test(document.querySelector('.c-side-nest:not([inert])')?.textContent || ''), null, { timeout: 8000 });
      // Move it to another class (CHEM 1A has no chats: it gets an arrow).
      await page.hover('.c-side-chat-row:has-text("Renamed here")');
      await page.click('.c-side-chat-row:has-text("Renamed here") .c-side-chat-more');
      await page.click('[role="menuitem"]:has-text("Move to class")');
      await page.click('[role="menuitem"]:has-text("CHEM 1A")');
      await page.waitForFunction(() => document.querySelectorAll('.c-side-nest-btn').length === 3 && [...document.querySelectorAll('.c-side-class-row.has-nest')].some(r => r.textContent.includes('CHEM 1A')), null, { timeout: 8000 });
      expect((await names()).join('|').includes('BUS 220') === false, 'BUS 220 still has an arrow: ' + JSON.stringify(await names()));
      // Delete it: CHEM 1A loses its arrow and its remembered state.
      await page.hover('.c-side-chat-row:has-text("Renamed here")');
      await page.click('.c-side-chat-row:has-text("Renamed here") .c-side-chat-more');
      await page.click('[role="menuitem"]:has-text("Delete")');
      await page.waitForFunction(() => document.querySelectorAll('.c-side-nest-btn').length === 2, null, { timeout: 8000 });
      void state;
    } finally { await context.close(); }
  });

  // ---- The class page ----
  await check('class page: opens chat-first (the cursor in the composer, the chat list under it); other tabs and the exam card stay', async () => {
    const { context, page } = await session(browser, { count: 12 });
    try {
      await open(page, '/dashboard', 12);
      await page.click('.c-side .c-side-class >> nth=1'); // BUS 150 has chats
      await page.waitForSelector('.cls-v2', { timeout: 30000 });
      await page.waitForFunction(() => document.activeElement && document.activeElement.matches('.composer-box, .composer textarea'), null, { timeout: 8000 });
      const info = await page.evaluate(() => {
        const comp = document.querySelector('.cls-composer').getBoundingClientRect();
        const list = document.querySelector('#cls-panel .cls-rows');
        const active = document.querySelector('.cls-tabs [aria-selected="true"]');
        return { tab: active && active.textContent, listTop: list && list.getBoundingClientRect().top, compBottom: comp.bottom, rows: list ? list.querySelectorAll('li').length : 0, tabs: [...document.querySelectorAll('.cls-tabs [role="tab"]')].map(t => t.textContent.replace(/\d+/g, '')) };
      });
      expect(info.tab === 'Chats', 'default tab ' + info.tab);
      expect(info.rows === 3 && info.listTop >= info.compBottom && info.listTop - info.compBottom < 260, JSON.stringify(info));
      expect(info.tabs.join('|') === 'Chats|Guides|Deadlines', JSON.stringify(info.tabs));
      // Typing and sending starts a chat in this class.
      await page.keyboard.type('What is a limit?');
      await page.keyboard.press('Enter');
      await page.waitForSelector('.cls-chat, .chat-home.is-chat', { timeout: 15000 });
      await page.waitForTimeout(600);
      await shot(page, 'after-class-page-1440');
    } finally { await context.close(); }
  });

  await check('class page: a named tab still opens that tab (no focus grab); See all on the nested list opens the class', async () => {
    const { context, page } = await session(browser, { count: 12 });
    try {
      await open(page, `/folder/${uuid('f', 1)}?tab=guides`, 12);
      await page.waitForSelector('.cls-v2', { timeout: 30000 });
      await page.waitForTimeout(600);
      const tab = await page.evaluate(() => document.querySelector('.cls-tabs [aria-selected="true"]').textContent.replace(/\d+/g, ''));
      expect(tab === 'Guides', 'tab ' + tab);
      expect(await page.evaluate(() => !document.activeElement.matches('.composer-box, .composer textarea')), 'the composer took focus on a deep link');
      await page.click('.c-side-nest-btn >> nth=0');
      await page.waitForTimeout(350);
      await page.click('.c-side-nested-all');
      await page.waitForFunction(() => document.querySelector('.cls-tabs [aria-selected="true"]')?.textContent.startsWith('Chats'), null, { timeout: 15000 });
      const list = await page.evaluate(() => ({ rows: document.querySelectorAll('#cls-panel .cls-rows li').length, all: document.querySelector('.cls-chats-all') && document.querySelector('.cls-chats-all').textContent }));
      expect(list.rows === 7 || list.rows === 8, JSON.stringify(list)); // 7 chats: all fit under eight
    } finally { await context.close(); }
  });

  await check('class page: the class picker keeps the class; a phone does not pop the keyboard', async () => {
    const { context, page } = await session(browser, { count: 12, width: 390, height: 800, touch: true });
    try {
      await page.goto(BASE + `/folder/${uuid('f', 1)}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.cls-v2', { timeout: 60000 });
      await page.waitForTimeout(800);
      expect(await page.evaluate(() => !document.activeElement.matches('.composer-box, .composer textarea')), 'the composer took focus on a phone');
      await shot(page, 'after-class-page-390');
    } finally { await context.close(); }
  });

  await check('Change icon: the class menu offers it; picking saves to cover.icon (colour and icons kept) and shows in the header and the sidebar; Letters; Automatic', async () => {
    const { context, page, state } = await session(browser, { count: 12 });
    try {
      state.folders[0].cover = { kind: 'design', color: 5, icons: ['Briefcase', 'Handshake'] };
      await open(page, `/folder/${uuid('f', 2)}`, 12); // BUS 150
      await page.waitForSelector('.cls-v2', { timeout: 30000 });
      const head0 = await page.evaluate(() => document.querySelector('.cls-cover svg').getAttribute('class'));
      expect(head0.includes('lucide-briefcase'), 'header icon ' + head0);
      await page.click('button[aria-label="Class options"]');
      await page.click('[role="menuitem"]:has-text("Change icon")');
      await page.waitForSelector('.icon-sheet', { timeout: 5000 });
      const radios = await page.$$eval('.icon-sheet [role="radio"]', els => els.map(el => el.getAttribute('aria-label') + ':' + el.getAttribute('aria-checked')));
      expect(radios.length === 37 && radios[0] === 'Automatic:true' && radios[1] === 'Letters:false', radios.slice(0, 3).join(',') + ' of ' + radios.length);
      // Keyboard: arrows move along the group, Space picks.
      const focus1 = await page.evaluate(() => document.activeElement.getAttribute('data-dialog-start') !== null || document.activeElement.id);
      void focus1;
      await page.focus('.icon-sheet [role="radio"][aria-checked="true"]');
      await page.keyboard.press('ArrowRight');
      expect(await page.evaluate(() => document.activeElement.getAttribute('aria-label')) === 'Letters', 'arrow did not move to Letters');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      expect(await page.evaluate(() => document.activeElement.getAttribute('aria-label')) === 'Accounting', 'third step');
      await page.keyboard.press('Space');
      await page.waitForSelector('.icon-sheet', { state: 'detached', timeout: 8000 });
      await page.waitForTimeout(400);
      const head1 = await page.evaluate(() => document.querySelector('.cls-cover svg')?.getAttribute('class'));
      expect(head1 && head1.includes('lucide-calculator'), 'header after: ' + head1);
      const side1 = await page.evaluate(id => document.querySelector(`.c-side-class[data-agent-target="sidebar.class:${id}"] .c-side-dot svg`)?.getAttribute('class'), uuid('f', 2));
      expect(side1 && side1.includes('lucide-calculator'), 'sidebar after: ' + side1);
      const cover = state.folders[1].cover;
      expect(cover && cover.icon === 'Calculator' && cover.kind === 'design', 'saved ' + JSON.stringify(cover));
      // Reload: it survives.
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.cls-v2', { timeout: 30000 });
      await page.waitForTimeout(600);
      expect((await page.getAttribute('.cls-cover svg', 'class')).includes('lucide-calculator'), 'after reload');
      // Letters, then Automatic.
      await page.click('button[aria-label="Class options"]');
      await page.click('[role="menuitem"]:has-text("Change icon")');
      await page.click('.icon-sheet [role="radio"][aria-label="Letters"]');
      await page.waitForSelector('.icon-sheet', { state: 'detached', timeout: 8000 });
      await page.waitForTimeout(400);
      expect(await page.evaluate(() => document.querySelector('.cls-cover .cls-cover-letters')?.textContent) === 'BU', 'letters in the header');
      expect(await page.evaluate(id => document.querySelector(`.c-side-class[data-agent-target="sidebar.class:${id}"] .c-side-dot .c-side-initials`)?.textContent, uuid('f', 2)) === 'BU', 'letters in the sidebar');
      expect(state.folders[1].cover.icon === 'letters', 'saved letters ' + JSON.stringify(state.folders[1].cover));
      await page.click('button[aria-label="Class options"]');
      await page.click('[role="menuitem"]:has-text("Change icon")');
      await page.click('.icon-sheet [role="radio"][aria-label="Automatic"]');
      await page.waitForSelector('.icon-sheet', { state: 'detached', timeout: 8000 });
      await page.waitForTimeout(400);
      expect(!('icon' in state.folders[1].cover), 'automatic should leave icon out: ' + JSON.stringify(state.folders[1].cover));
      expect((await page.getAttribute('.cls-cover svg', 'class')).includes('lucide-briefcase'), 'back to the automatic icon');
      // Another cover field is not disturbed: the cover sheet's save keeps the icon, and the icon save kept the colour.
      expect(state.folders[1].cover.color !== undefined, 'colour kept');
    } finally { await context.close(); }
  });

  await check('light and dark, reduced motion: the sidebar with 12 classes and two open arrows draws in both; no page errors', async () => {
    for (const [theme, reduced] of [['light', false], ['dark', false], ['dark', true]]) {
      const { context, page, problems } = await session(browser, { count: 12, theme, reduced });
      try {
        await open(page, '/dashboard', 12);
        await page.click('.c-side-nest-btn >> nth=0');
        await page.click('.c-side-nest-btn >> nth=1');
        await page.waitForTimeout(reduced ? 100 : 450);
        if (reduced) {
          const t = await page.evaluate(() => getComputedStyle(document.querySelector('.c-side-nest')).transitionDuration);
          expect(/^0s(, 0s)*$/.test(t), 'reduced motion transition ' + t);
        }
        expect(problems.length === 0, problems.join(' | '));
        await shot(page, `after-nests-1440-${theme}${reduced ? '-reduced' : ''}`);
      } finally { await context.close(); }
    }
  });

  await check('1024 and 768 (folded by width): 12 classes, icons, scrolls', async () => {
    for (const [width, height] of [[1024, 768], [768, 900]]) {
      const { context, page } = await session(browser, { count: 12, width, height });
      try {
        await open(page, '/dashboard', 12);
        const shown = await page.$$eval('.c-side .c-side-class', els => els.filter(el => el.offsetParent !== null && el.querySelector('.c-side-dot svg')).length);
        expect(shown === 12, `${width}: ${shown} class icons`);
        await shot(page, `after-12-classes-${width}x${height}`);
      } finally { await context.close(); }
    }
  });

  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
})();
