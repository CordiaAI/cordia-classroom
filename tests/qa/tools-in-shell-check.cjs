// Every tool inside the shell (docs/redesign/PLAN.md T8) in a real browser against a local dev server and the
// mock API. Run the app on the port first:
//   npm run dev --prefix web -- -p 3108
//   BASE=http://localhost:3108 node tests/qa/tools-in-shell-check.cjs   (ONLY=regex runs some checks; SHOTS=dir saves screenshots)
// Checks: every page in criterion 1 opens inside the shell (sidebar and rail showing, nothing sideways);
// the study screens open with the sidebar folded to 72px, the rail's current tool lit, and a button that
// brings the sidebar back (from the keyboard too); Learn's round as screens/4-learn-in-shell.html, with
// "Ask the Tutor about this" opening the Tutor with the question; Practice's floating toolbar; phones keep
// today's layout (no sidebar, no rail).
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3108';
const SHOTS = process.env.SHOTS || '';
const GUIDE = 'a0000000-0000-4000-8000-000000000001';
const NURSING = 'a0000000-0000-4000-8000-000000000003';
const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };

async function check(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 3).join(' | ').slice(0, 400)}`); }
}

// The pages in criterion 1, with the rail button that is current on each ('' for none).
const STUDY = [
  { name: 'Learn', url: `/learn/${GUIDE}`, rail: 'learn' },
  { name: 'Flashcards', url: `/flashcards/study?guideId=${GUIDE}`, rail: 'flashcards' },
  { name: 'Quiz', url: `/quiz/${GUIDE}`, rail: 'quiz' },
  { name: 'Practice', url: `/practice/${GUIDE}`, rail: 'practice' },
  { name: 'NCLEX', url: `/nclex/${NURSING}`, rail: 'more' },
  { name: 'Study now', url: '/session', rail: 'more' },
];
const OTHER = [
  { name: 'Library', url: '/library', rail: 'library' },
  { name: 'Calendar', url: '/calendar', rail: 'calendar' },
  { name: 'Plan my week', url: '/week', rail: 'week' },
  { name: 'Progress', url: '/progress', rail: 'progress' },
  { name: 'Write cards and Import', url: '/create', rail: 'more' },
  { name: 'Notes', url: '/smartnotes', rail: 'library' },
  { name: 'Assistant settings', url: '/assistant', rail: 'more' },
  { name: 'Settings', url: '/settings', rail: '' },
];

async function session(browser, { width = 1440, height = 900, theme = 'light', reduced = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  const state = createState(true);
  await install(context, state);
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, look]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r');
    localStorage.setItem('theme', look); localStorage.removeItem('cordiaSide');
  }, [TOKEN, USER, theme]);
  return { context, page, state, problems };
}

const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); } };
const slug = name => name.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '');

async function open(page, url) {
  await page.goto(BASE + url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.c-side', { state: 'visible', timeout: 60000 });
  await page.waitForSelector('.c-rail', { state: 'visible', timeout: 60000 });
  // The page itself has rendered (its own heading or content inside the workspace).
  await page.waitForFunction(() => document.querySelector('#classroom-main .workspace-route')?.innerText.trim().length > 20, null, { timeout: 60000 });
  await page.waitForTimeout(600);
}

const shellState = page => page.evaluate(() => {
  const side = document.querySelector('.c-side').getBoundingClientRect();
  const rail = document.querySelector('.c-rail').getBoundingClientRect();
  const main = document.querySelector('#classroom-main').getBoundingClientRect();
  const toggle = document.querySelector('[data-agent-target="sidebar.toggle"]');
  return {
    sideW: Math.round(side.width), railW: Math.round(rail.width), mainLeft: Math.round(main.left), mainRight: Math.round(main.right),
    fold: Boolean(document.querySelector('.app-shell.is-study-fold')),
    current: document.querySelector('.c-rail [aria-current="page"]')?.dataset.agentTarget || '',
    toggle: toggle ? toggle.getAttribute('aria-label') : null, toggleVisible: Boolean(toggle && toggle.offsetParent),
    scrollW: document.documentElement.scrollWidth, width: window.innerWidth,
  };
});

(async () => {
  const browser = await chromium.launch();
  const { context, page, problems } = await session(browser);

  for (const item of [...STUDY, ...OTHER]) {
    await check(`${item.name} opens inside the shell`, async () => {
      await open(page, item.url);
      const s = await shellState(page);
      expect(s.railW === 64, `rail ${s.railW}px`);
      expect(s.mainLeft >= s.sideW && s.mainRight <= s.width - s.railW, `page sits under the shell: main ${s.mainLeft}-${s.mainRight}, side ${s.sideW}`);
      expect(s.scrollW <= s.width, `page scrolls sideways (${s.scrollW}px)`);
      expect(s.current === (item.rail ? 'rail.' + item.rail : ''), `rail current is "${s.current}", wanted rail.${item.rail}`);
      await shot(page, `${slug(item.name)}-1440`);
    });
  }

  await check('Record lecture opens inside the shell (More tools › Record lecture)', async () => {
    await open(page, '/library');
    await page.click('[data-agent-target="rail.more"]');
    await page.click('[data-agent-target="rail.record"]');
    await page.waitForSelector('[data-agent-target="record.start"]', { timeout: 15000 });
    const s = await shellState(page);
    expect(s.railW === 64 && s.sideW >= 72, 'shell still showing under the sheet');
    await shot(page, 'record-lecture-1440');
    await page.keyboard.press('Escape');
  });

  for (const item of STUDY) {
    await check(`${item.name}: sidebar folded, rail lit, a button brings the sidebar back (keyboard)`, async () => {
      await open(page, item.url);
      let s = await shellState(page);
      expect(s.fold && s.sideW === 72, `sidebar not folded (${s.sideW}px)`);
      expect(s.toggle === 'Expand sidebar' && s.toggleVisible, `restore button: ${s.toggle}`);
      await page.focus('[data-agent-target="sidebar.toggle"]');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(150);
      s = await shellState(page);
      expect(!s.fold && s.sideW === 264, `sidebar did not come back (${s.sideW}px)`);
      expect(s.toggle === 'Collapse sidebar', `toggle now says ${s.toggle}`);
      expect(s.mainLeft >= 264, 'page moved over for the sidebar');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(150);
      s = await shellState(page);
      expect(s.fold && s.sideW === 72, 'folds again');
      // The saved choice for other pages is untouched: Library opens with the sidebar open.
      await open(page, '/library');
      s = await shellState(page);
      expect(s.sideW === 264 && !s.fold, `Library sidebar ${s.sideW}px`);
    });
  }

  await check('Learn matches screens/4-learn-in-shell.html: back to the set, round progress, the card, Ask the Tutor', async () => {
    await open(page, `/learn/${GUIDE}`);
    await page.click('[data-agent-target="learn.start"]');
    await page.waitForSelector('.learn-shell-top', { timeout: 15000 });
    const info = await page.evaluate(() => ({
      set: document.querySelector('[data-agent-target="learn.set"]')?.textContent.trim(),
      setHref: document.querySelector('[data-agent-target="learn.set"]')?.getAttribute('href'),
      cls: document.querySelector('.learn-shell-class')?.textContent.trim(),
      count: document.querySelector('.learn-shell-count')?.textContent.trim(),
      pips: [...document.querySelectorAll('.learn-shell-pip')].map(p => [...p.classList].find(name => name.startsWith('is-'))?.slice(3)),
      card: document.querySelector('.learn-round.is-shell .learn-card')?.getBoundingClientRect().width,
      radius: getComputedStyle(document.querySelector('.learn-round.is-shell .learn-card')).borderTopLeftRadius,
      ask: Boolean(document.querySelector('[data-agent-target="learn.ask-tutor"]')),
      end: Boolean(document.querySelector('[data-agent-target="learn.end-round"]')),
      ways: document.querySelectorAll('.learn-shell-way').length,
      ready: document.querySelector('.learn-shell-ready')?.textContent.trim(),
      question: document.querySelector('.learn-card h2, .learn-card .quiz-question, .learn-card [class*="question"]')?.textContent.trim(),
    }));
    expect(info.set === 'Pledge Test' && info.setHref === `/guide/${GUIDE}`, `back link: ${info.set} → ${info.setHref}`);
    expect(info.cls === 'Biology 101', `class: ${info.cls}`);
    expect(/^Round 1 · question 1 of \d+$/.test(info.count), `count: ${info.count}`);
    expect(info.pips[0] === 'current' && info.pips.slice(1).every(p => p === 'rest'), `dots: ${info.pips}`);
    expect(info.card > 700 && info.radius === '28px', `card ${info.card}px, ${info.radius}`);
    expect(info.ask && info.end && info.ways >= 3, 'ask, end round and ways');
    expect(/% ready/.test(info.ready) && /ideas? left/.test(info.ready), `readiness: ${info.ready}`);
    await shot(page, 'learn-round-1440');
    // Ask the Tutor: the Tutor opens beside the page with this question in its box, on this set.
    const asked = await page.evaluate(() => document.querySelector('.learn-card')?.innerText.split('\n').find(line => /\?$/.test(line.trim())) || '');
    await page.click('[data-agent-target="learn.ask-tutor"]');
    await page.waitForSelector('.tutor-drawer-shell.is-open', { timeout: 10000 });
    await page.waitForTimeout(400);
    const box = await page.evaluate(() => document.querySelector('.tutor-drawer textarea')?.value || '');
    expect(box.includes(asked.trim()) && /Help me understand this question/.test(box), `Tutor box: "${box}" (question "${asked}")`);
    await shot(page, 'learn-ask-tutor-1440');
    await page.keyboard.press('Escape');
    // Ending the round returns to the overview.
    await page.click('[data-agent-target="learn.end-round"]');
    await page.waitForSelector('[data-agent-target="learn.start"]', { timeout: 5000 });
  });

  await check('Learn round works with the keyboard alone', async () => {
    await open(page, `/learn/${GUIDE}`);
    // A round left mid-way resumes (lib/resume.js); otherwise start one from the keyboard.
    if (!(await page.$('.learn-shell-top'))) {
      await page.focus('[data-agent-target="learn.start"]');
      await page.keyboard.press('Enter');
    }
    await page.waitForSelector('.learn-shell-top', { timeout: 15000 });
    // Tab reaches the set link, the end-round button, an answer and Ask the Tutor in order.
    const order = [];
    await page.focus('[data-agent-target="learn.set"]');
    for (let i = 0; i < 14; i++) {
      order.push(await page.evaluate(() => document.activeElement?.dataset.agentTarget || document.activeElement?.className || ''));
      await page.keyboard.press('Tab');
    }
    expect(order.includes('learn.end-round'), `end round not reached: ${order.join(' | ')}`);
    expect(order.some(item => /learn\.way/.test(item)) || order.includes('learn.ask-tutor'), `ways/ask not reached: ${order.join(' | ')}`);
    const ring = await page.evaluate(() => { const el = document.activeElement; return el ? getComputedStyle(el).outlineStyle + ' ' + getComputedStyle(el).boxShadow : ''; });
    expect(!/^none none$/.test(ring), 'focused control shows a focus ring');
  });

  await check('Practice: the tools float on the board, bottom left, with Tidy bottom right', async () => {
    await open(page, `/practice/${GUIDE}`);
    const r = await page.evaluate(() => {
      const box = sel => document.querySelector(sel).getBoundingClientRect();
      const board = box('.practice-board'), tools = box('.practice-tools'), tidy = box('[data-agent-target="practice.tidy"]');
      return { board: [board.left, board.right, board.bottom], tools: [tools.left, tools.right, tools.bottom], tidy: [tidy.left, tidy.right, tidy.bottom, tidy.height] };
    });
    expect(Math.abs(r.tools[0] - r.board[0] - 12) <= 2 && Math.abs(r.board[2] - r.tools[2] - 12) <= 2, `tools at ${r.tools} on board ${r.board}`);
    expect(Math.abs(r.board[1] - r.tidy[1] - 12) <= 2 && Math.abs(r.board[2] - r.tidy[2] - 12) <= 2 && r.tidy[3] >= 44, `Tidy at ${r.tidy}`);
    expect(r.tools[1] < r.tidy[0], 'tools and Tidy do not overlap');
    await shot(page, 'practice-toolbar-1440');
  });

  await check('no page errors at 1440', async () => { expect(!problems.length, problems.slice(0, 3).join(' | ')); });
  await context.close();

  // Dark theme screenshots of the two pages with new layout.
  if (SHOTS) {
    const dark = await session(browser, { theme: 'dark' });
    await open(dark.page, `/learn/${GUIDE}`);
    await dark.page.click('[data-agent-target="learn.start"]');
    await dark.page.waitForSelector('.learn-shell-top');
    await dark.page.waitForTimeout(500);
    await shot(dark.page, 'learn-round-1440-dark');
    await open(dark.page, `/practice/${GUIDE}`);
    await shot(dark.page, 'practice-toolbar-1440-dark');
    await dark.context.close();
  }

  // Phones keep today's layout: no sidebar, no rail, the study screens full screen as before.
  const phone = await session(browser, { width: 390, height: 844 });
  for (const item of [...STUDY, ...OTHER]) {
    await check(`${item.name} at 390px: today's phone layout, nothing sideways`, async () => {
      await phone.page.goto(BASE + item.url, { waitUntil: 'domcontentloaded' });
      await phone.page.waitForFunction(() => document.querySelector('#classroom-main .workspace-route')?.innerText.trim().length > 20, null, { timeout: 60000 });
      await phone.page.waitForTimeout(500);
      const s = await phone.page.evaluate(() => ({
        side: Boolean(document.querySelector('.c-side')?.offsetParent), rail: Boolean(document.querySelector('.c-rail')?.offsetParent),
        scrollW: document.documentElement.scrollWidth, shellTop: Boolean(document.querySelector('.learn-shell-top')),
      }));
      expect(!s.side && !s.rail, 'sidebar or rail showing on a phone');
      expect(s.scrollW <= 390, `sideways scroll ${s.scrollW}px`);
      await shot(phone.page, `${slug(item.name)}-390`);
    });
  }
  await check('Practice at 390px (new shell): Draw, Erase and Type 44px tall, 5px padding, no sideways scroll', async () => {
    await phone.page.goto(BASE + `/practice/${GUIDE}`);
    await phone.page.waitForSelector('.practice-toolbar .c-seg button');
    const s = await phone.page.evaluate(() => ({
      h: Math.min(...[...document.querySelectorAll('.practice-toolbar .c-seg button')].map(b => b.getBoundingClientRect().height)),
      pad: getComputedStyle(document.querySelector('.practice-toolbar .c-seg')).paddingTop,
      before: getComputedStyle(document.querySelector('.practice-toolbar'), '::before').content,
      tb: document.querySelector('.practice-toolbar').scrollWidth <= document.querySelector('.practice-toolbar').clientWidth + 1,
    }));
    expect(s.h >= 44 && s.pad === '5px', `segments ${s.h}px, padding ${s.pad}`);
    expect(s.before === 'none', 'flat rim at 390');
    expect(s.tb, 'toolbar scrolls sideways');
  });
  await phone.context.close();

  // Wider than a phone, the toolbar keeps its rim layers (the flat scrolling rim is for 480px and below).
  await check('Practice toolbar rim: layered above 480px, flat at 480px and below', async () => {
    const mid = await session(browser, { width: 600, height: 900 });
    await mid.page.goto(BASE + `/practice/${GUIDE}`);
    await mid.page.waitForSelector('.practice-toolbar');
    const before = await mid.page.evaluate(() => getComputedStyle(document.querySelector('.practice-toolbar'), '::before').content);
    await mid.context.close();
    expect(before !== 'none', `600px: ::before ${before}`);
  });

  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
