// Every tool inside the shell (docs/redesign/PLAN.md T8) in a real browser against a local dev server and the
// mock API. Run the app on the port first:
//   npm run dev --prefix web -- -p 3108
//   BASE=http://localhost:3108 node tests/qa/tools-in-shell-check.cjs   (ONLY=regex runs some checks; SHOTS=dir saves screenshots)
// Checks: every page in criterion 1 opens inside the shell (sidebar showing, nothing sideways);
// the study screens open with the sidebar folded to 72px, the guide's current tab lit, and a button that
// brings the sidebar back (from the keyboard too); Learn's round as screens/4-learn-in-shell.html, with
// "Ask the Tutor about this" opening the Tutor with the question; Practice's floating toolbar; phones keep
// today's layout (no sidebar).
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

// The pages in criterion 1, with the sidebar item that is current on each ('' for none) and, on a guide's study screens, the tab.
const STUDY = [
  { name: 'Learn', url: `/learn/${GUIDE}`, side: 'library', tab: 'learn' },
  { name: 'Flashcards', url: `/flashcards/study?guideId=${GUIDE}`, side: 'library', tab: 'flashcards' },
  { name: 'Quiz', url: `/quiz/${GUIDE}`, side: 'library', tab: 'quiz' },
  { name: 'Practice', url: `/practice/${GUIDE}`, side: 'library', tab: 'practice' },
  { name: 'NCLEX', url: `/nclex/${NURSING}`, side: 'library', tab: 'nclex' },
  { name: 'Study now', url: '/session', side: 'more' },
];
const OTHER = [
  { name: 'Library', url: '/library', side: 'library' },
  { name: 'Calendar', url: '/calendar', side: 'calendar' },
  { name: 'Plan my week', url: '/week', side: 'week' },
  { name: 'Progress', url: '/progress', side: 'progress' },
  { name: 'Write cards and Import', url: '/create', side: 'more' },
  { name: 'Notes', url: '/smartnotes', side: 'library' },
  { name: 'Assistant settings', url: '/assistant', side: 'more' },
  { name: 'Settings', url: '/settings', side: '' },
];

async function session(browser, { width = 1440, height = 900, theme = 'light', reduced = false, billing = null, chat = false, canvas = false, lockedPro = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  const state = createState(true);
  if (billing) state.billing = billing;
  // Canvas not connected yet: Settings › Connectors shows its tile and the connect sheet.
  if (canvas) state.canvas = { connected: false, status: 'not_connected' };
  // A free account with no Pro question types left this month: Quiz locks them (they open the upgrade).
  if (lockedPro) state.billing = { plan: 'free', tier: 'free', features: { guide: { used: 1, limit: 3 }, tutor: { used: 2, limit: 10 }, retain_types: { remaining: 0 } }, trial_available: true };
  if (chat) seedChat(state);
  await install(context, state);
  // Practice's ten problems (the mock answers nothing for them), as tests/qa/tool-pane-check.cjs gives them.
  await context.route(/localhost:8000\/practice(\/[^/]+\/state)?$/, route => {
    if (route.request().method() === 'PUT') return route.fulfill({ json: { ok: true } });
    if (/\/state$/.test(route.request().url())) return route.fulfill({ json: { practice: state.practiceMade ? { problems: PROBLEMS, progress: {} } : null } });
    state.practiceMade = true;
    return route.fulfill({ json: { problems: PROBLEMS, subject_area: 'Calculus', domain: 'math' } });
  });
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

const PROBLEMS = Array.from({ length: 10 }, (_, i) => ({
  prompt: `A spherical balloon's volume grows at ${100 + i * 10} cm³ per second. How fast is the radius growing when the radius is 5 cm?`,
  answer: `${(100 + i * 10) / 100}/π cm per second`, worked_solution: 'Differentiate V = 4/3 π r³ with the chain rule.', practice_type: 'math', answer_format: 'short',
}));
const LIVE = 'd0000000-0000-4000-8000-000000000090';
// A chat whose Tutor opens Practice beside it (the pane, T6), as tests/qa/tool-pane-check.cjs seeds it.
function seedChat(state) {
  const guide = state.guides[0];
  state.chatsApi = 'full';
  state.chats = [];
  state.tutor.messages = [{ role: 'user', text: 'Can I start my practice?' }, { role: 'ai', text: 'Your Biology 101 guides are ready.' }];
  state.tutor.updated_at = new Date().toISOString();
  state.tutor.active_guide_id = guide.id;
  state.liveId = LIVE;
  state.live = { class_id: guide.folder_id, created_at: new Date().toISOString() };
  state.chatReply = body => (String(body.question || '').toLowerCase().includes('practice')
    ? { answer: 'Here are 10 problems.', action: 'navigate', link: { href: `/practice/${guide.id}`, label: guide.title }, pane: { tool: 'practice', guide_id: guide.id, title: guide.title, class_id: guide.folder_id } }
    : { answer: 'Sure.' });
}
// Generates Practice's problems on the page (so Tidy is enabled) and waits for the board.
async function practiceReady(page) {
  const generate = page.locator('[data-agent-target="practice.generate"]').first();
  if (/Generate/.test(await generate.textContent())) await generate.click();
  await page.waitForFunction(() => /Regenerate/.test(document.querySelector('[data-agent-target="practice.generate"]')?.textContent || ''), null, { timeout: 15000 });
  await page.waitForTimeout(400);
}
// The Practice board's toolbar in this frame: floating (one row) or today's above the board.
const toolbarState = (page, scope = 'body') => page.evaluate(sel => {
  const root = document.querySelector(sel);
  root.querySelector('.practice-board').scrollIntoView({ block: 'center' });
  const board = root.querySelector('.practice-board').getBoundingClientRect();
  const panel = root.querySelector('.practice-problem-panel').getBoundingClientRect();
  const floating = Boolean(root.querySelector('.practice-stage.is-floating'));
  const bar = root.querySelector(floating ? '.practice-tools' : '.practice-toolbar').getBoundingClientRect();
  const tidy = root.querySelector('[data-agent-target="practice.tidy"]').getBoundingClientRect();
  const x = board.left + 60, y = board.bottom - 60;
  const hit = document.elementFromPoint(x, y);
  const overflow = [...root.querySelectorAll('.practice-toolbar, .practice-toolbar *')].filter(el => el.offsetParent && !el.closest('.practice-more-pop'))
    .some(el => { const r = el.getBoundingClientRect(); return r.right > panel.right + 0.5 || r.left < panel.left - 0.5; });
  const segOut = [...root.querySelectorAll('.practice-toolbar .c-seg button')].some(b => { const r = b.getBoundingClientRect(); return r.right > bar.right + 0.5 || r.bottom > bar.bottom + 0.5; });
  return { floating, barH: Math.round(bar.height), barTop: bar.top, boardBottom: board.bottom, tidy: [tidy.left, tidy.right, tidy.top, tidy.bottom], barRight: bar.right,
    drawable: hit?.tagName === 'CANVAS' && hit.closest('.practice-board') !== null, hitTag: hit?.tagName + '.' + (hit?.className || ''), overflow, segOut };
}, scope);
// Every visible, enabled control in the page's main area without an id, by its name.
const untagged = page => page.evaluate(() => {
  const vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  return [...document.querySelectorAll('#classroom-main :is(button, a[href], [role=tab], [role=button], input:not([type=hidden]), textarea, select)')]
    // A control passes with exactly one of the two attributes: data-agent-target (click) or data-agent-wait (point only).
    .filter(vis).filter(e => !e.disabled).filter(e => { const t = e.closest('[data-agent-target]'), w = e.closest('[data-agent-wait]'); return !(t || w) || Boolean(t && w); })
    .map(e => (e.getAttribute('aria-label') || e.textContent || e.placeholder || e.type).trim().replace(/\s+/g, ' ').slice(0, 40));
});

const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); } };
const slug = name => name.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '');

async function open(page, url) {
  await page.goto(BASE + url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.c-side', { state: 'visible', timeout: 60000 });
  await page.waitForSelector('[data-agent-target="sidebar.more"]', { state: 'visible', timeout: 60000 });
  // The page itself has rendered (its own heading or content inside the workspace).
  await page.waitForFunction(() => document.querySelector('#classroom-main .workspace-route')?.innerText.trim().length > 20, null, { timeout: 60000 });
  await page.waitForTimeout(600);
}

const shellState = page => page.evaluate(() => {
  const side = document.querySelector('.c-side').getBoundingClientRect();
  const main = document.querySelector('#classroom-main').getBoundingClientRect();
  const toggle = document.querySelector('[data-agent-target="sidebar.toggle"]');
  return {
    sideW: Math.round(side.width), mainLeft: Math.round(main.left), mainRight: Math.round(main.right),
    fold: Boolean(document.querySelector('.app-shell.is-study-fold')),
    current: document.querySelector('.c-side [aria-current="page"][data-agent-target]')?.dataset.agentTarget || '',
    tab: document.querySelector('.guide-strip [aria-current="page"]')?.dataset.agentTarget || '',
    toggle: toggle ? toggle.getAttribute('aria-label') : null, toggleVisible: Boolean(toggle && toggle.offsetParent),
    scrollW: document.documentElement.scrollWidth, width: window.innerWidth,
  };
});

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  if (process.env.OFF) {
    // The new shell switched off (CORDIA_NEW_SHELL=off on the server): Practice's toolbar is today's, in main's order.
    const MAIN_ORDER = ['Draw', 'Erase', 'Type', 'Add +', 'Add −', 'Add ×', 'Add ÷', 'Add =', 'Add √', 'Add π', 'Add Σ', 'Add →', 'Add exponent', 'Add text tile', 'Tidy', 'Clear work', 'Ink'];
    await check('M1 Practice (shell off): tab order through the toolbar equals main\'s (… Add text tile, Tidy, Clear work …)', async () => {
      const s = await session(browser);
      await s.page.goto(BASE + `/practice/${GUIDE}`, { waitUntil: 'domcontentloaded' });
      await s.page.waitForSelector('.practice-toolbar .c-seg button', { timeout: 60000 });
      await practiceReady(s.page);
      const shell = await s.page.evaluate(() => ({ attr: document.documentElement.dataset.shell || '', floating: Boolean(document.querySelector('.practice-stage.is-floating')), side: Boolean(document.querySelector('.c-side')?.offsetParent) }));
      expect(!shell.attr && !shell.floating, `shell is on (${JSON.stringify(shell)})`);
      await s.page.focus('[data-agent-target="practice.tool.draw"]');
      const order = [];
      for (let i = 0; i < MAIN_ORDER.length; i++) {
        order.push(await s.page.evaluate(() => (document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent || '').trim()));
        await s.page.keyboard.press('Tab');
      }
      await shot(s.page, 'fix-practice-shell-off-1440');
      await s.context.close();
      expect(String(order) === String(MAIN_ORDER), `order: ${order.join(' → ')}`);
    });
    await check('L1 NCLEX results at 1440px (shell off): main\'s layout (no phone rules)', async () => {
      const s = await session(browser);
      await s.page.goto(BASE + `/nclex/${NURSING}`, { waitUntil: 'domcontentloaded' });
      await s.page.waitForSelector('[data-agent-target="nclex.choice:0"]', { timeout: 60000 });
      await s.page.click('[data-agent-target="nclex.choice:0"]');
      await s.page.click('[data-agent-target="nclex.next"]');
      await s.page.click('[data-agent-target="nclex.choice:0"]');
      await s.page.click('[data-agent-target="nclex.submit"]');
      await s.page.waitForSelector('.nclex-result');
      const r = await s.page.evaluate(() => { const el = document.querySelector('.nclex-result'); const b = el.getBoundingClientRect(); return { maxWidth: getComputedStyle(el).maxWidth, wrap: getComputedStyle(el.querySelector('.completion-actions')).flexWrap, left: Math.round(b.left), width: Math.round(b.width) }; });
      console.log(`     NCLEX result box at 1440 (shell off): left ${r.left}, width ${r.width}`);
      await shot(s.page, 'fix3-nclex-results-shell-off-1440');
      await s.context.close();
      expect(r.maxWidth === '480px' && r.wrap === 'nowrap', JSON.stringify(r));
    });
    await browser.close();
    const failedOff = results.filter(ok => !ok).length;
    console.log(`\n${results.length - failedOff} passed, ${failedOff} failed`);
    process.exit(failedOff ? 1 : 0);
  }
  const { context, page, problems } = await session(browser);

  for (const item of [...STUDY, ...OTHER]) {
    await check(`${item.name} opens inside the shell`, async () => {
      await open(page, item.url);
      const s = await shellState(page);
      expect(s.mainLeft >= s.sideW && s.mainRight <= s.width, `page sits under the shell: main ${s.mainLeft}-${s.mainRight}, side ${s.sideW}`);
      expect(s.scrollW <= s.width, `page scrolls sideways (${s.scrollW}px)`);
      expect(s.current === (item.side ? 'sidebar.' + item.side : ''), `sidebar current is "${s.current}", wanted sidebar.${item.side}`);
      expect(s.tab === (item.tab ? 'guide.tab.' + item.tab : ''), `tab is "${s.tab}", wanted guide.tab.${item.tab}`);
      await shot(page, `${slug(item.name)}-1440`);
    });
  }

  await check('Record lecture opens inside the shell (More › Record lecture)', async () => {
    await open(page, '/library');
    await page.click('[data-agent-target="sidebar.more"]');
    await page.click('[data-agent-target="sidebar.record"]');
    await page.waitForSelector('[data-agent-target="record.start"]', { timeout: 15000 });
    const s = await shellState(page);
    expect(s.sideW >= 72, 'shell still showing under the sheet');
    await shot(page, 'record-lecture-1440');
    await page.keyboard.press('Escape');
  });

  for (const item of STUDY) {
    await check(`${item.name}: sidebar folded, tab lit, a button brings the sidebar back (keyboard)`, async () => {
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

  await check('Practice: the tools float in one row under the drawing area, bottom left, with Tidy bottom right', async () => {
    await open(page, `/practice/${GUIDE}`);
    const r = await page.evaluate(() => {
      const box = sel => document.querySelector(sel).getBoundingClientRect();
      const board = box('.practice-board'), stage = box('.practice-stage'), tools = box('.practice-tools'), tidy = box('[data-agent-target="practice.tidy"]');
      return { board: [board.left, board.right, board.bottom], stage: [stage.left, stage.right, stage.bottom], tools: [tools.left, tools.right, tools.top, tools.bottom, tools.height], tidy: [tidy.left, tidy.right, tidy.bottom, tidy.height] };
    });
    expect(Math.abs(r.tools[0] - r.stage[0] - 12) <= 2 && Math.abs(r.stage[2] - r.tools[3] - 12) <= 2 && r.tools[2] >= r.board[2] - 0.5 && r.tools[4] <= 64, `tools at ${r.tools} on ${r.stage}, board bottom ${r.board[2]}`);
    expect(Math.abs(r.stage[1] - r.tidy[1] - 12) <= 2 && Math.abs(r.stage[2] - r.tidy[2] - 12) <= 2 && r.tidy[3] >= 44, `Tidy at ${r.tidy}`);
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

  // Phones: no sidebar and no tabs across the top. A guide's study screens have the same tabs in a bar at the bottom.
  const phone = await session(browser, { width: 390, height: 844 });
  for (const item of [...STUDY, ...OTHER]) {
    await check(`${item.name} at 390px: the phone layout, nothing sideways`, async () => {
      await phone.page.goto(BASE + item.url, { waitUntil: 'domcontentloaded' });
      await phone.page.waitForFunction(() => document.querySelector('#classroom-main .workspace-route')?.innerText.trim().length > 20, null, { timeout: 60000 });
      await phone.page.waitForTimeout(500);
      const s = await phone.page.evaluate(() => ({
        side: Boolean(document.querySelector('.c-side')?.offsetParent), strip: Boolean(document.querySelector('.guide-strip')?.offsetParent),
        dock: document.querySelector('.guide-dock [aria-current]')?.dataset.agentTarget || '',
        scrollW: document.documentElement.scrollWidth, shellTop: Boolean(document.querySelector('.learn-shell-top')),
      }));
      expect(!s.side && !s.strip, 'sidebar or top tabs showing on a phone');
      expect(s.dock === (item.tab ? 'guide.tab.' + item.tab : ''), `the bottom bar's current tab is "${s.dock}", wanted ${item.tab || 'none'}`);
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

  // ---------- Review fixes, round 1 ----------
  // H1: the Tutor bubble never covers "Ask the Tutor about this"; it is hidden while a round shows.
  for (const width of [1440, 1100, 1000, 768]) {
    await check(`H1 Learn at ${width}px: Ask the Tutor overlaps nothing and its whole label shows`, async () => {
      const s = await session(browser, { width, height: 900 });
      await open(s.page, `/learn/${GUIDE}`);
      if (!(await s.page.$('.learn-shell-top'))) await s.page.click('[data-agent-target="learn.start"]');
      await s.page.waitForSelector('[data-agent-target="learn.ask-tutor"]');
      await s.page.waitForTimeout(300);
      const r = await s.page.evaluate(() => {
        const button = document.querySelector('[data-agent-target="learn.ask-tutor"]');
        const box = button.getBoundingClientRect();
        // Inside the pill's rounded ends: its left and right ends, its top and bottom edges, its centre.
        const mid = box.top + box.height / 2, half = box.height / 2;
        const points = [[box.left + half, mid], [box.right - half, mid], [box.left + box.width / 2, box.top + 2], [box.left + box.width / 2, box.bottom - 2], [box.left + box.width / 2, mid]];
        const covered = points.filter(([x, y]) => { const hit = document.elementFromPoint(x, y); return !hit || !(hit === button || button.contains(hit)); }).length;
        const bubble = document.querySelector('.c-tutor-bubble');
        const others = [...document.querySelectorAll('.c-tutor-bubble, .c-side, .guide-jobs')].filter(el => el.offsetParent || getComputedStyle(el).position === 'fixed')
          .filter(el => { const r = el.getBoundingClientRect(); return r.width && r.height && r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top; }).map(el => el.className);
        return { covered, others, cut: button.scrollWidth > button.clientWidth + 1, inView: box.right <= window.innerWidth && box.bottom <= window.innerHeight, bubble: bubble ? getComputedStyle(bubble).display : 'none' };
      });
      await shot(s.page, `fix-learn-ask-${width}`);
      await s.context.close();
      expect(r.covered === 0 && !r.others.length, `covered at ${r.covered} points; overlaps ${r.others.join(', ')}`);
      expect(!r.cut, 'label is cut');
      expect(r.bubble === 'none', `the bubble shows (${r.bubble})`);
    });
  }

  // M2: answering doesn't move the card or its question.
  for (const width of [1440, 1100]) {
    await check(`M2 Learn at ${width}px: the card and question stay put when the student answers`, async () => {
      const s = await session(browser, { width, height: 900 });
      await open(s.page, `/learn/${GUIDE}`);
      if (!(await s.page.$('.learn-shell-top'))) await s.page.click('[data-agent-target="learn.start"]');
      await s.page.waitForSelector('[data-agent-target="learn.choice:0"]');
      await s.page.waitForTimeout(300);
      const tops = () => s.page.evaluate(() => [document.querySelector('.learn-round.is-shell .learn-card').getBoundingClientRect().top, document.querySelector('.learn-card .quiz-question-text').getBoundingClientRect().top].map(Math.round));
      const before = await tops();
      await s.page.click('[data-agent-target="learn.choice:0"]');
      await s.page.waitForTimeout(250);
      const picked = await tops();
      const sure = await s.page.$('[data-agent-target="learn.sure:sure"]');
      if (sure) { await sure.click(); await s.page.waitForTimeout(400); }
      const after = await tops();
      await shot(s.page, `fix-learn-answered-${width}`);
      await s.context.close();
      expect(String(before) === String(picked) && String(before) === String(after), `card/question top ${before} → ${picked} → ${after}`);
    });
  }

  // H2: the floating bar is one row no taller than 64px, nothing drawable sits under it, nothing spills out;
  // where one row doesn't fit, today's toolbar shows above the board.
  for (const width of [1440, 1100, 1000, 768]) {
    await check(`H2 Practice at ${width}px: drawable 60px in from the board's bottom left, one row ≤64px or today's toolbar, no overflow`, async () => {
      const s = await session(browser, { width, height: 900 });
      await open(s.page, `/practice/${GUIDE}`);
      await practiceReady(s.page);
      const t = await toolbarState(s.page);
      await shot(s.page, `fix-practice-${width}`);
      await s.context.close();
      expect(t.drawable, `point 60px in is ${t.hitTag}`);
      expect(!t.overflow && !t.segOut, 'toolbar spills out of the panel');
      if (t.floating) expect(t.barH <= 64 && t.barTop >= t.boardBottom - 0.5, `floating bar ${t.barH}px tall, top ${t.barTop} vs board bottom ${t.boardBottom}`);
      else expect(t.barTop < t.boardBottom - 100, "today's toolbar sits above the board");
    });
  }
  await check('H2 Practice in the chat pane at 1100x800: the same rules', async () => {
    const s = await session(browser, { width: 1100, height: 800, chat: true });
    await s.page.goto(BASE + '/chat/' + LIVE);
    await s.page.waitForSelector('.chat-home.is-chat .composer-box', { timeout: 60000 });
    await s.page.waitForTimeout(800);
    const composer = s.page.locator('.composer-box');
    await composer.click(); await composer.fill('practice please'); await composer.press('Enter');
    await s.page.waitForFunction(() => document.querySelector('.tool-pane-slot')?.dataset.phase === 'open', null, { timeout: 20000 });
    await s.page.waitForSelector('.tool-pane .practice-board', { timeout: 20000 });
    const generate = s.page.locator('.tool-pane [data-agent-target="practice.generate"]');
    if (/Generate/.test(await generate.textContent())) await generate.click();
    await s.page.waitForFunction(() => /Regenerate/.test(document.querySelector('.tool-pane [data-agent-target="practice.generate"]')?.textContent || ''), null, { timeout: 15000 });
    await s.page.waitForTimeout(500);
    const t = await toolbarState(s.page, '.tool-pane');
    await shot(s.page, 'fix-practice-pane-1100x800');
    await s.context.close();
    expect(t.drawable, `point 60px in is ${t.hitTag}`);
    expect(!t.overflow && !t.segOut, 'toolbar spills out of the panel');
    if (t.floating) expect(t.barH <= 64 && t.barTop >= t.boardBottom - 0.5, `floating bar ${t.barH}px`);
  });

  await check('H2 Practice: when one row no longer fits the board, today\'s toolbar shows above it, and the bar comes back with room', async () => {
    const s = await session(browser);
    await open(s.page, `/practice/${GUIDE}`);
    await practiceReady(s.page);
    expect(await s.page.$('.practice-stage.is-floating'), 'floating at 1440');
    await s.page.evaluate(() => { document.querySelector('.practice-problem-panel').style.width = '400px'; });
    await s.page.waitForTimeout(400);
    const narrow = await toolbarState(s.page);
    await shot(s.page, 'fix-practice-fallback');
    await s.page.evaluate(() => { document.querySelector('.practice-problem-panel').style.width = ''; });
    await s.page.waitForTimeout(400);
    const back = Boolean(await s.page.$('.practice-stage.is-floating'));
    await s.context.close();
    expect(!narrow.floating && narrow.drawable && !narrow.overflow, `narrow: ${JSON.stringify(narrow)}`);
    expect(back, 'the floating bar comes back');
  });

  await check('H2 Practice: the bar\'s popover opens from the keyboard, Escape closes it and returns focus', async () => {
    const s = await session(browser);
    await open(s.page, `/practice/${GUIDE}`);
    await practiceReady(s.page);
    await s.page.focus('[data-agent-target="practice.more"]');
    await s.page.keyboard.press('Enter');
    await s.page.waitForSelector('.practice-more-pop');
    await s.page.keyboard.press('Tab');
    const inside = await s.page.evaluate(() => Boolean(document.activeElement?.closest('.practice-more-pop')) && document.activeElement.dataset.agentTarget);
    expect(inside === 'practice.symbol:0', `Tab after More lands on ${inside}`);
    await s.page.keyboard.press('Escape');
    await s.page.waitForTimeout(100);
    const after = await s.page.evaluate(() => ({ open: Boolean(document.querySelector('.practice-more-pop')), focus: document.activeElement?.dataset.agentTarget }));
    await s.context.close();
    expect(!after.open && after.focus === 'practice.more', `after Escape: open ${after.open}, focus ${after.focus}`);
  });

  // M1 (shell on): focus moves through the floating bar in its visual order, left to right.
  await check('M1 Practice (shell on): focus order through the floating bar follows the visual order', async () => {
    const s = await session(browser);
    await open(s.page, `/practice/${GUIDE}`);
    await practiceReady(s.page);
    await s.page.focus('[data-agent-target="practice.tool.draw"]');
    const seen = [];
    for (let i = 0; i < 6; i++) {
      seen.push(await s.page.evaluate(() => ({ id: document.activeElement?.dataset.agentTarget || document.activeElement?.getAttribute('aria-label'), x: Math.round(document.activeElement.getBoundingClientRect().left), y: Math.round(document.activeElement.getBoundingClientRect().top) })));
      await s.page.keyboard.press('Tab');
    }
    await s.context.close();
    const ids = seen.map(item => item.id);
    const end = ids.indexOf('practice.tidy');
    expect(end > 0, `Tidy reached: ${ids.join(' → ')}`);
    for (let i = 1; i <= end; i++) expect(seen[i].x > seen[i - 1].x, `focus goes back left at ${ids[i]} (${ids.join(' → ')})`);
  });

  // L2: floating Tidy's hover and pressed states work.
  await check('L2 Practice: floating Tidy lifts on hover and presses to 0.97', async () => {
    const s = await session(browser);
    await open(s.page, `/practice/${GUIDE}`);
    await practiceReady(s.page);
    const tidy = s.page.locator('[data-agent-target="practice.tidy"]');
    expect(await tidy.isEnabled(), 'Tidy is enabled');
    const rest = await tidy.evaluate(el => getComputedStyle(el).backgroundImage);
    await tidy.hover();
    await s.page.waitForTimeout(250);
    const hover = await tidy.evaluate(el => ({ transform: getComputedStyle(el).transform, shadow: getComputedStyle(el).boxShadow, bg: getComputedStyle(el).backgroundImage }));
    const box = await tidy.boundingBox();
    await s.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await s.page.mouse.down();
    await s.page.waitForTimeout(250);
    const pressed = await tidy.evaluate(el => getComputedStyle(el).transform);
    await s.page.mouse.move(5, 5);
    await s.page.mouse.up();
    await s.context.close();
    expect(/matrix\(1, 0, 0, 1, 0, -1\)/.test(hover.transform), `hover transform ${hover.transform}`);
    expect(/gradient/.test(rest), 'Tidy is glass at rest');
    expect(/matrix\(0\.97, 0, 0, 0\.97/.test(pressed), `pressed transform ${pressed}`);
  });

  // L1: the current round dot stands 3:1 or better against what is around it, light and dark. (V5: it is told by shape,
  // a short accent bar, not a ring, so the bar's own pixels are measured against the pane beside it.)
  for (const theme of ['light', 'dark']) {
    await check(`L1 Learn (${theme}): the current dot is at least 3:1 against what is around it`, async () => {
      const s = await session(browser, { theme });
      await open(s.page, `/learn/${GUIDE}`);
      if (!(await s.page.$('.learn-shell-top'))) await s.page.click('[data-agent-target="learn.start"]');
      await s.page.waitForSelector('.learn-shell-pip.is-current');
      await s.page.waitForTimeout(300);
      const pip = await s.page.locator('.learn-shell-pip.is-current').boundingBox();
      const png = await s.page.screenshot({ clip: { x: Math.round(pip.x) - 7, y: Math.round(pip.y + pip.height / 2), width: 7 + Math.round(pip.width / 2), height: 1 }, scale: 'css' });
      const ratio = await s.page.evaluate(async data => {
        const img = new Image(); img.src = 'data:image/png;base64,' + data; await img.decode();
        const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.drawImage(img, 0, 0);
        const px = i => [...g.getImageData(i, 0, 1, 1).data].slice(0, 3);
        const lum = ([r, gg, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(gg) + 0.0722 * f(b); };
        const outside = px(0), ring = px(c.width - 1);
        const a = lum(outside), b2 = lum(ring);
        return (Math.max(a, b2) + 0.05) / (Math.min(a, b2) + 0.05);
      }, png.toString('base64'));
      await s.context.close();
      expect(ratio >= 3, `current dot ${ratio.toFixed(2)}:1`);
    });
  }

  // M3: on every page touched, each visible enabled control carries an id, except the documented never-click ones.
  // Never-click controls (Remove card N, Sign out, Delete account) now carry data-agent-wait, so none is left out.
  const NEVER = {};

  const PAGES = [
    ['learn overview', `/learn/${GUIDE}`, 'learn'], ['practice', `/practice/${GUIDE}`, 'practice'], ['quiz', `/quiz/${GUIDE}`, 'quiz'],
    ['week', '/week', 'week'], ['create', '/create', 'create'], ['library', '/library', 'library'], ['guide', `/guide/${GUIDE}`, 'guide'],
    ['nclex', `/nclex/${NURSING}`, 'nclex'], ['settings', '/settings', 'settings'],
  ];
  {
    const s = await session(browser);
    for (const [name, url, key] of PAGES) {
      await check(`M3 ${name}: every control has an id except the never-click list`, async () => {
        await open(s.page, url);
        if (key === 'practice') await practiceReady(s.page);
        const left = (await untagged(s.page)).filter(label => !(NEVER[key] || []).some(rule => rule.test(label)));
        expect(!left.length, `no id: ${left.join(' | ')}`);
      });
    }
    await check('M3 learn round: every control has an id', async () => {
      await open(s.page, `/learn/${GUIDE}`);
      if (!(await s.page.$('.learn-shell-top'))) await s.page.click('[data-agent-target="learn.start"]');
      await s.page.waitForSelector('[data-agent-target="learn.choice:0"]');
      let left = await untagged(s.page);
      expect(!left.length, `no id: ${left.join(' | ')}`);
      await s.page.click('[data-agent-target="learn.choice:0"]');
      await s.page.waitForTimeout(200);
      left = await untagged(s.page);
      expect(!left.length, `after a pick, no id: ${left.join(' | ')}`);
    });
    await s.context.close();
  }

  // A: NCLEX with nursing material: in More, inside the shell, folded, ids on its controls, nothing covered.
  await check('A NCLEX: More › NCLEX opens it inside the shell, folded, with its tab lit', async () => {
    const s = await session(browser);
    await open(s.page, `/guide/${NURSING}`);
    expect(await s.page.locator('[data-agent-target="guide.tab.nclex"]').count() === 1, 'guide.tab.nclex on the nursing guide');
    await s.page.click('[data-agent-target="sidebar.more"]');
    await s.page.click('[data-agent-target="sidebar.nclex"]');
    await s.page.waitForURL(/\/nclex\//);
    await s.page.waitForSelector('[data-agent-target="nclex.choice:0"]', { timeout: 30000 });
    const st = await shellState(s.page);
    expect(st.fold && st.sideW === 72 && st.current === 'sidebar.library' && st.tab === 'guide.tab.nclex', `fold ${st.fold}, ${st.sideW}px, current ${st.current}`);
    await s.page.click('[data-agent-target="nclex.choice:0"]');
    await s.page.waitForSelector('[data-agent-target="nclex.next"]');
    const left = await untagged(s.page);
    expect(!left.length, `no id: ${left.join(' | ')}`);
    await s.page.click('[data-agent-target="nclex.next"]');
    await s.page.waitForSelector('[data-agent-target="nclex.submit"]');
    expect(!(await untagged(s.page)).length, 'select-all question: every control has an id');
    await s.context.close();
  });
  for (const width of [390, 1100, 1440]) {
    await check(`A NCLEX at ${width}px: nothing covered by the bubble or sidebar, no sideways scroll`, async () => {
      const s = await session(browser, { width, height: width === 390 ? 844 : 900 });
      await s.page.goto(BASE + `/nclex/${NURSING}`, { waitUntil: 'domcontentloaded' });
      await s.page.waitForSelector('[data-agent-target="nclex.choice:0"]', { timeout: 60000 });
      await s.page.click('[data-agent-target="nclex.choice:0"]');
      await s.page.waitForSelector('[data-agent-target="nclex.next"]');
      await s.page.waitForTimeout(300);
      const r = await s.page.evaluate(() => {
        // Controls that take clicks (answered choices stop taking them: pointer-events none).
        const covered = [...document.querySelectorAll('#classroom-main [data-agent-target]')].filter(el => el.offsetParent && getComputedStyle(el).pointerEvents !== 'none').filter(el => {
          el.scrollIntoView({ block: 'center' });
          const b = el.getBoundingClientRect();
          const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
          return !hit || !(hit === el || el.contains(hit) || hit.contains(el) && hit.tagName === 'LABEL');
        }).map(el => el.dataset.agentTarget);
        return { covered, scrollW: document.documentElement.scrollWidth, width: window.innerWidth };
      });
      await shot(s.page, `fix-nclex-${width}`);
      await s.context.close();
      expect(!r.covered.length, `covered: ${r.covered.join(', ')}`);
      expect(r.scrollW <= r.width, `sideways scroll ${r.scrollW}px`);
    });
  }

  // B: Settings › Plan & billing keeps settings.tab.plan; nothing inside that pays or changes the plan has an id.
  for (const [label, billing] of [['free', null], ['paid', { plan: 'classroom_plus', tier: 'pro', source: 'stripe', on_trial: false, period_end: new Date(Date.now() + 20 * 86400000).toISOString(), features: {}, trial_available: false }]]) {
    await check(`B Settings › Plan & billing (${label} account): the tab has its id, no control inside it does`, async () => {
      const s = await session(browser, { billing });
      await open(s.page, '/settings');
      await s.page.click('[data-agent-target="settings.tab.plan"]');
      await s.page.waitForSelector('#panel-plan');
      await s.page.waitForTimeout(800);
      const controls = await s.page.evaluate(() => [...document.querySelectorAll('#panel-plan :is(button, a[href], [role=button], input, select)')].filter(e => e.offsetParent)
        .map(e => ({ text: (e.getAttribute('aria-label') || e.textContent || '').trim().replace(/\s+/g, ' '), id: e.closest('[data-agent-target]')?.dataset.agentTarget || null, wait: e.getAttribute('data-agent-wait') })));
      console.log(`     ${label} Plan & billing controls: ${controls.map(c => `"${c.text}" ${c.id ? 'id ' + c.id : 'no id'}, ${c.wait ? 'wait ' + c.wait : 'no wait'}`).join('; ')}`);
      expect(controls.every(c => c.wait), `without data-agent-wait: ${controls.filter(c => !c.wait).map(c => c.text).join(', ')}`);
      await s.context.close();
      expect(controls.length > 0, 'the panel shows its controls');
      const tagged = controls.filter(c => c.id);
      expect(!tagged.length, `ids inside Plan & billing: ${tagged.map(c => c.text + ' ' + c.id).join(', ')}`);
    });
  }

  // ---------- Review fixes, round 2 ----------
  // N1: every control in Practice's "More board tools" popover can be hit and clicked, on the page and in the pane.
  async function popoverReach(s, scope) {
    const root = scope === 'body' ? s.page : s.page.locator(scope);
    await s.page.evaluate(sel => document.querySelector(sel).querySelector('.practice-tools').scrollIntoView({ block: 'center' }), scope);
    await s.page.waitForTimeout(200);
    await root.locator('[data-agent-target="practice.more"]').click();
    await s.page.waitForSelector('.practice-more-pop');
    const controls = await s.page.evaluate(() => [...document.querySelectorAll('.practice-more-pop :is(button, input)')].map(el => el.dataset.agentTarget));
    const missed = [];
    for (const id of controls) {
      if (!(await s.page.$('.practice-more-pop'))) { await root.locator('[data-agent-target="practice.more"]').click(); await s.page.waitForSelector('.practice-more-pop'); }
      const hit = await s.page.evaluate(target => {
        const el = document.querySelector(`.practice-more-pop [data-agent-target="${target}"]`);
        const b = el.getBoundingClientRect();
        const x = b.left + b.width / 2, y = b.top + b.height / 2;
        const at = document.elementFromPoint(x, y);
        return { ok: Boolean(at && (at === el || el.contains(at))), x, y, at: at ? at.tagName + '.' + at.className : 'none' };
      }, id);
      if (!hit.ok) { missed.push(`${id} (hit ${hit.at})`); continue; }
      const before = await s.page.evaluate(() => ({ tokens: document.querySelectorAll('.practice-token').length, pressed: [...document.querySelectorAll('.practice-more-pop [aria-pressed="true"]')].map(el => el.dataset.agentTarget) }));
      let download = null;
      if (id === 'practice.save') download = s.page.waitForEvent('download', { timeout: 5000 }).catch(() => null);
      await s.page.mouse.click(hit.x, hit.y);
      await s.page.waitForTimeout(150);
      const after = await s.page.evaluate(() => ({ tokens: document.querySelectorAll('.practice-token').length, pressed: [...document.querySelectorAll('.practice-more-pop [aria-pressed="true"]')].map(el => el.dataset.agentTarget) }));
      // A token tile takes focus; press Escape-free: click the More button area again only when the popover closed.
      if (id.startsWith('practice.symbol')) { if (after.tokens !== before.tokens + 1) missed.push(`${id} (no token added)`); }
      else if (id.startsWith('practice.colour')) { if (!after.pressed.includes(id)) missed.push(`${id} (not chosen)`); }
      else if (id === 'practice.save') { if (!(await download)) missed.push(`${id} (no download)`); }
    }
    return { count: controls.length, missed };
  }
  for (const width of [768, 820, 900, 1100, 1180, 1440]) {
    await check(`N1 Practice at ${width}px: every control in the popover is reachable and works`, async () => {
      const s = await session(browser, { width, height: 900 });
      await open(s.page, `/practice/${GUIDE}`);
      await practiceReady(s.page);
      expect(await s.page.$('.practice-stage.is-floating'), 'floating bar');
      const r = await popoverReach(s, 'body');
      if (!(await s.page.$('.practice-more-pop'))) await s.page.click('[data-agent-target="practice.more"]');
      await shot(s.page, `fix2-popover-${width}`);
      await s.context.close();
      expect(r.count >= 20 && !r.missed.length, `${r.count} controls; missed: ${r.missed.join(', ')}`);
    });
  }
  for (const [width, height] of [[1100, 800], [1280, 800], [1440, 900]]) {
    await check(`N1 Practice in the pane at ${width}x${height}: every control in the popover is reachable and works`, async () => {
      const s = await session(browser, { width, height, chat: true });
      await s.page.goto(BASE + '/chat/' + LIVE);
      await s.page.waitForSelector('.chat-home.is-chat .composer-box', { timeout: 60000 });
      await s.page.waitForTimeout(800);
      const composer = s.page.locator('.composer-box');
      await composer.click(); await composer.fill('practice please'); await composer.press('Enter');
      await s.page.waitForFunction(() => document.querySelector('.tool-pane-slot')?.dataset.phase === 'open', null, { timeout: 20000 });
      await s.page.waitForSelector('.tool-pane .practice-board', { timeout: 20000 });
      const generate = s.page.locator('.tool-pane [data-agent-target="practice.generate"]');
      if (/Generate/.test(await generate.textContent())) await generate.click();
      await s.page.waitForFunction(() => /Regenerate/.test(document.querySelector('.tool-pane [data-agent-target="practice.generate"]')?.textContent || ''), null, { timeout: 15000 });
      await s.page.waitForTimeout(400);
      expect(await s.page.$('.tool-pane .practice-stage.is-floating'), 'floating bar in the pane');
      const r = await popoverReach(s, '.tool-pane');
      if (!(await s.page.$('.practice-more-pop'))) await s.page.click('.tool-pane [data-agent-target="practice.more"]');
      await shot(s.page, `fix2-popover-pane-${width}x${height}`);
      await s.context.close();
      expect(r.count >= 20 && !r.missed.length, `${r.count} controls; missed: ${r.missed.join(', ')}`);
    });
  }

  // N2 and N4: NCLEX select-all toggles once per activation, works from the keyboard, and the results fit a phone.
  async function nclexToSata(page) {
    await page.goto(BASE + `/nclex/${NURSING}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-agent-target="nclex.choice:0"]', { timeout: 60000 });
    await page.click('[data-agent-target="nclex.choice:0"]');
    await page.click('[data-agent-target="nclex.next"]');
    await page.waitForSelector('[data-agent-target="nclex.submit"]');
  }
  const sataChecked = page => page.evaluate(() => [...document.querySelectorAll('input[data-agent-target^="nclex.choice"]')].map(el => el.checked));
  await check('N2 NCLEX select-all: Space, a click on the box, a click on the label text each toggle once', async () => {
    const s = await session(browser);
    await nclexToSata(s.page);
    await s.page.focus('[data-agent-target="nclex.choice:0"]');
    await s.page.keyboard.press('Space');
    expect(String(await sataChecked(s.page)) === 'true,false,false,false', `Space: ${await sataChecked(s.page)}`);
    await s.page.keyboard.press('Space');
    expect(String(await sataChecked(s.page)) === 'false,false,false,false', `Space again: ${await sataChecked(s.page)}`);
    await s.page.click('[data-agent-target="nclex.choice:1"]');
    expect(String(await sataChecked(s.page)) === 'false,true,false,false', `click on the box: ${await sataChecked(s.page)}`);
    const label = await s.page.locator('label.nclex-sata-checkbox').nth(2).boundingBox();
    await s.page.mouse.click(label.x + label.width - 40, label.y + label.height / 2);
    expect(String(await sataChecked(s.page)) === 'false,true,true,false', `click on the label text: ${await sataChecked(s.page)}`);
    await s.context.close();
  });
  await check('N2 NCLEX: the whole quiz, select-all included, answers and submits with the keyboard alone', async () => {
    const s = await session(browser);
    await s.page.goto(BASE + `/nclex/${NURSING}`, { waitUntil: 'domcontentloaded' });
    await s.page.waitForSelector('[data-agent-target="nclex.choice:0"]', { timeout: 60000 });
    await s.page.focus('[data-agent-target="nclex.back"]');
    const tabTo = async target => {
      for (let i = 0; i < 30; i++) {
        await s.page.keyboard.press('Tab');
        if (await s.page.evaluate(t => document.activeElement?.dataset.agentTarget === t, target)) return;
      }
      throw new Error(`Tab never reached ${target}`);
    };
    await tabTo('nclex.choice:0'); await s.page.keyboard.press('Enter');
    await tabTo('nclex.next'); await s.page.keyboard.press('Enter');
    await s.page.waitForSelector('[data-agent-target="nclex.submit"]');
    await s.page.focus('[data-agent-target="nclex.back"]');
    for (const n of [0, 1, 2]) { await tabTo(`nclex.choice:${n}`); await s.page.keyboard.press('Space'); }
    expect(String(await sataChecked(s.page)) === 'true,true,true,false', `picked ${await sataChecked(s.page)}`);
    await tabTo('nclex.submit'); await s.page.keyboard.press('Enter');
    await s.page.waitForSelector('.nclex-result', { timeout: 10000 });
    const score = await s.page.textContent('.nclex-result .quiz-score');
    await s.context.close();
    expect(score.trim() === '100%', `score ${score}`);
  });
  for (const width of [390, 320]) {
    await check(`N4 NCLEX results at ${width}px: no sideways scroll, every control inside the screen, with the save form open too`, async () => {
      const s = await session(browser, { width, height: 844 });
      await nclexToSata(s.page);
      await s.page.click('[data-agent-target="nclex.choice:0"]');
      await s.page.click('[data-agent-target="nclex.submit"]');
      await s.page.waitForSelector('.nclex-result');
      const fits = () => s.page.evaluate(() => ({
        scrollW: document.documentElement.scrollWidth, width: window.innerWidth,
        out: [...document.querySelectorAll('.nclex-result :is(button, input, select, a)')].filter(el => el.offsetParent).filter(el => { const b = el.getBoundingClientRect(); return b.left < 0 || b.right > window.innerWidth + 0.5; }).map(el => el.dataset.agentTarget || el.textContent.trim()),
        score: document.querySelector('.nclex-result .quiz-score')?.textContent.trim(),
      }));
      const result = await fits();
      await s.page.click('[data-agent-target="nclex.save-guide"]');
      await s.page.waitForSelector('[data-agent-target="nclex.save-title"]');
      const form = await fits();
      await shot(s.page, `fix2-nclex-results-${width}`);
      await s.context.close();
      expect(result.score === '50%', `score ${result.score}`);
      expect(result.scrollW <= result.width && !result.out.length, `results: ${result.scrollW}px wide, out: ${result.out.join(', ')}`);
      expect(form.scrollW <= form.width && !form.out.length, `save form: ${form.scrollW}px wide, out: ${form.out.join(', ')}`);
    });
  }

  // N3: Quiz in progress and Settings › Tutor: every control has an id; Connectors' Connect and Get extension have none.
  await check('N3 Quiz in progress: every control has an id', async () => {
    const s = await session(browser);
    await open(s.page, `/quiz/${GUIDE}`);
    await s.page.click('[data-agent-target="quiz.start"]');
    await s.page.waitForSelector('[data-agent-target="quiz.choice:0"]', { timeout: 15000 });
    let left = await untagged(s.page);
    expect(!left.length, `no id: ${left.join(' | ')}`);
    await s.page.click('[data-agent-target="quiz.choice:0"]');
    await s.page.waitForTimeout(200);
    left = await untagged(s.page);
    await s.context.close();
    expect(!left.length, `after a pick, no id: ${left.join(' | ')}`);
  });
  await check('N3 Settings › Tutor: every control has an id (modes, voices, the explanation style)', async () => {
    const s = await session(browser);
    await open(s.page, '/settings');
    await s.page.click('[data-agent-target="settings.tab.tutor"]');
    await s.page.waitForSelector('[data-agent-target="settings.explain-style"]');
    await s.page.waitForTimeout(400);
    const left = await untagged(s.page);
    const ids = await s.page.evaluate(() => [...document.querySelectorAll('[data-agent-target^="settings.tutor."]')].map(el => el.dataset.agentTarget));
    await s.context.close();
    expect(!left.length, `no id: ${left.join(' | ')}`);
    for (const id of ['settings.tutor.mode:auto', 'settings.tutor.mode:explain', 'settings.tutor.mode:practice', 'settings.tutor.mode:retain', 'settings.tutor.mode:plan', 'settings.tutor.voice:matilda', 'settings.tutor.voice:eric', 'settings.tutor.voice:alice', 'settings.tutor.voice:george']) expect(ids.includes(id), `${id} missing`);
  });
  await check('N3 Settings › Connectors: Connect and Get extension carry no id', async () => {
    const s = await session(browser);
    await open(s.page, '/settings');
    await s.page.click('[data-agent-target="settings.tab.connectors"]');
    await s.page.waitForSelector('#panel-connectors');
    await s.page.waitForTimeout(800);
    const tagged = await s.page.evaluate(() => [...document.querySelectorAll('#panel-connectors :is(button, a)')].filter(el => /^(Connect|Get extension|Add access token)$/.test(el.textContent.trim()) || /Connect/.test(el.textContent)).filter(el => el.closest('[data-agent-target]')).map(el => el.textContent.trim()));
    const count = await s.page.evaluate(() => [...document.querySelectorAll('#panel-connectors :is(button, a)')].filter(el => /Connect|Get extension/.test(el.textContent)).length);
    await s.context.close();
    expect(count > 0 && !tagged.length, `${count} connect controls; tagged: ${tagged.join(', ')}`);
  });

  // N5: point-only targets. In each never-click state, every never-click control has data-agent-wait, none has
  // data-agent-target, and no element on the page has both.
  const pointOnly = (page, selector) => page.evaluate(sel => {
    const both = [...document.querySelectorAll('[data-agent-target][data-agent-wait]')].map(el => el.outerHTML.slice(0, 80));
    const found = [...document.querySelectorAll(sel)].filter(el => el.getClientRects().length);
    return {
      count: found.length, both,
      noWait: found.filter(el => !el.getAttribute('data-agent-wait')).map(el => (el.getAttribute('aria-label') || el.textContent).trim().slice(0, 40)),
      target: found.filter(el => el.closest('[data-agent-target]')).map(el => (el.getAttribute('aria-label') || el.textContent).trim().slice(0, 40)),
      ids: found.map(el => el.getAttribute('data-agent-wait')),
    };
  }, selector);
  const expectPointOnly = (r, what) => {
    expect(r.count > 0, `${what}: no never-click control found`);
    expect(!r.noWait.length, `${what}: no data-agent-wait on ${r.noWait.join(', ')}`);
    expect(!r.target.length, `${what}: data-agent-target on ${r.target.join(', ')}`);
    expect(!r.both.length, `${what}: an element has both: ${r.both.join(' | ')}`);
    console.log(`     ${what}: ${r.ids.join(', ')}`);
  };
  {
    const s = await session(browser);
    await check('N5 Settings › Connectors: Connect and Get extension are point-only', async () => {
      await open(s.page, '/settings');
      await s.page.click('[data-agent-target="settings.tab.connectors"]');
      await s.page.waitForSelector('#panel-connectors');
      await s.page.waitForTimeout(800);
      const mark = () => s.page.evaluate(() => document.querySelectorAll(':is(#panel-connectors, .c-sheet) :is(button, a)').forEach(el => { if (/^(Connect|Subscribe|Reconnect|Add access token|Get extension)$/.test(el.textContent.trim())) el.setAttribute('data-n5', '1'); }));
      await mark();
      expectPointOnly(await pointOnly(s.page, '[data-n5]'), 'Connectors: Get extension');
      // Each connector's own Connect (or Subscribe) is inside its sheet.
      const tiles = await s.page.evaluate(() => [...document.querySelectorAll('[data-agent-target^="settings.connector:"]')].filter(el => !el.classList.contains('is-soon')).map(el => el.dataset.agentTarget));
      let sheets = 0;
      for (const id of tiles) {
        await s.page.click(`[data-agent-target="${id}"]`);
        await s.page.waitForTimeout(400);
        await mark();
        const r = await pointOnly(s.page, '[data-n5]:not([data-agent-wait="wait.extension"])');
        if (r.count) { expectPointOnly(r, id); sheets++; }
        await s.page.click('.cn-close');
        await s.page.waitForTimeout(300);
        await s.page.evaluate(() => document.querySelectorAll('[data-n5]').forEach(el => el.removeAttribute('data-n5')));
      }
      expect(sheets >= 3, `only ${sheets} connector sheets had a Connect`);
    });
    await check('N5 the upgrade modal: checkout, trial and switch are point-only', async () => {
      await open(s.page, '/library');
      await s.page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:upgrade', { detail: {} })));
      await s.page.waitForSelector('.upgrade-dialog', { timeout: 10000 });
      expectPointOnly(await pointOnly(s.page, '.upgrade-dialog :is(.btn-upgrade, .btn-outline, .upgrade-tiers [role="radio"])'), 'Upgrade modal');
      const quiet = await s.page.evaluate(() => [...document.querySelectorAll('.upgrade-dialog :is(.upgrade-later, .upgrade-close)')].map(el => [el.textContent.trim() || el.getAttribute('aria-label'), el.getAttribute('data-agent-wait'), el.getAttribute('data-agent-target')]));
      expect(quiet.length >= 2 && quiet.every(([, wait, target]) => !wait && !target), `Not now / close: ${JSON.stringify(quiet)}`);
      const tiers = await s.page.evaluate(() => [...document.querySelectorAll('.upgrade-tiers [role="radio"]')].map(el => el.getAttribute('data-agent-wait')));
      expect(String(tiers) === 'wait.upgrade.tier:pro,wait.upgrade.tier:weapon', `tier choices: ${tiers}`);
      await s.page.keyboard.press('Escape');
    });
    await check('N5 a delete confirm (guide ⋯ › Delete) is point-only, and so is Delete in the menu', async () => {
      await open(s.page, `/guide/${GUIDE}`);
      await s.page.click('[data-agent-target="guide.actions"]');
      await s.page.waitForSelector('[role="menuitem"].is-danger');
      expectPointOnly(await pointOnly(s.page, '[role="menuitem"].is-danger'), 'Guide menu Delete');
      await s.page.click('[role="menuitem"].is-danger');
      await s.page.waitForSelector('.confirm-danger');
      expectPointOnly(await pointOnly(s.page, '.confirm-danger'), 'Delete confirm');
      await s.page.keyboard.press('Escape');
    });
    await check('N5 the guide sharing menu: Public, Link and class choices are point-only', async () => {
      await open(s.page, `/guide/${GUIDE}`);
      await s.page.click('[data-agent-target="guide.visibility"]');
      await s.page.waitForSelector('[role="menuitem"][data-item="public"]');
      expectPointOnly(await pointOnly(s.page, '[role="menuitem"]:is([data-item="public"], [data-item="link"], [data-item="classroom"])'), 'Sharing menu');
      await s.page.keyboard.press('Escape');
    });
    await check('N5 the account menu: Sign out is point-only', async () => {
      await open(s.page, '/library');
      await s.page.click('.c-side-account');
      await s.page.waitForSelector('[role="menuitem"]');
      await s.page.evaluate(() => document.querySelectorAll('[role="menuitem"]').forEach(el => { if (/Sign out/.test(el.textContent)) el.setAttribute('data-n5', '1'); }));
      expectPointOnly(await pointOnly(s.page, '[data-n5]'), 'Account menu');
      await s.page.keyboard.press('Escape');
    });
    await check('N5 Settings › Account: Sign out, Delete account and its dialog are point-only', async () => {
      await open(s.page, '/settings');
      await s.page.evaluate(() => document.querySelectorAll('#classroom-main button').forEach(el => { if (/^(Sign out|Delete account)$/.test(el.textContent.trim())) el.setAttribute('data-n5', '1'); }));
      expectPointOnly(await pointOnly(s.page, '[data-n5]'), 'Settings Account');
      await s.page.click('.settings-danger');
      await s.page.waitForSelector('.delete-confirm');
      expectPointOnly(await pointOnly(s.page, ':is(.delete-confirm, input[data-agent-wait="wait.account.delete.type"])'), 'Delete account dialog');
      await s.page.keyboard.press('Escape');
    });
    await s.context.close();
  }
  await check('N5 Record lecture: the consent and the "Allow the microphone" phase are point-only', async () => {
    const s = await session(browser);
    // The browser's microphone prompt never answers, so the sheet stays on "Allow the microphone".
    await s.context.addInitScript(() => {
      if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = () => new Promise(() => {});
      if (navigator.permissions) { const query = navigator.permissions.query.bind(navigator.permissions); navigator.permissions.query = d => (d && d.name === 'microphone' ? Promise.resolve({ state: 'prompt', addEventListener() {}, removeEventListener() {} }) : query(d)); }
    });
    await open(s.page, '/library');
    await s.page.click('[data-agent-target="sidebar.more"]');
    await s.page.click('[data-agent-target="sidebar.record"]');
    await s.page.waitForSelector('[data-agent-target="record.start"]');
    await s.page.click('[data-agent-target="record.start"]');
    await s.page.waitForSelector('[data-agent-wait="wait.record.consent"]', { timeout: 10000 });
    expectPointOnly(await pointOnly(s.page, '[data-agent-wait^="wait.record.consent"]'), 'Recording consent');
    await s.page.click('[data-agent-wait="wait.record.consent.check"]');
    await s.page.click('[data-agent-wait="wait.record.consent"]');
    await s.page.waitForSelector('[data-agent-wait="wait.record.mic"]', { timeout: 10000 });
    const mic = await pointOnly(s.page, '.rec-start');
    await s.context.close();
    expectPointOnly(mic, 'Allow the microphone');
    expect(mic.ids[0] === 'wait.record.mic', `Record reads as ${mic.ids[0]}`);
  });

  // ---------- Review fixes, round 3 ----------
  await check('P2 Write cards: Remove photo is clickable (form only) and takes the photo off the card until Save', async () => {
    const s = await session(browser);
    await s.context.route(/\/api\/card-image$/, route => route.fulfill({ json: { url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' } }));
    await open(s.page, '/create');
    const input = s.page.locator('[data-agent-target="create.term-photo:0"] ~ input[type=file], [data-agent-target="create.term-photo:0"] + input[type=file]').first();
    await input.setInputFiles({ name: 'cell.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') });
    await s.page.waitForSelector('[data-agent-target="create.term-photo.clear:0"]', { timeout: 10000 });
    const remove = await s.page.evaluate(() => { const el = document.querySelector('[data-agent-target="create.term-photo.clear:0"]'); return { wait: el.getAttribute('data-agent-wait'), label: el.getAttribute('aria-label') }; });
    expect(!remove.wait && /Remove photo/.test(remove.label), JSON.stringify(remove));
    const calls = s.state.calls.length;
    await s.page.click('[data-agent-target="create.term-photo.clear:0"]');
    await s.page.waitForSelector('[data-agent-target="create.term-photo:0"]');
    const after = s.state.calls.slice(calls).map(String);
    await shot(s.page, 'fix3-create-photo-removed');
    await s.context.close();
    expect(!after.some(call => /DELETE|card-image/.test(call)), `removing called the server: ${after.join(', ')}`);
  });

  for (const width of [1440, 390]) {
    await check(`L1 NCLEX results at ${width}px: the phone rules apply only below 768px`, async () => {
      const s = await session(browser, { width, height: 900 });
      await nclexToSata(s.page);
      await s.page.click('[data-agent-target="nclex.choice:0"]');
      await s.page.click('[data-agent-target="nclex.submit"]');
      await s.page.waitForSelector('.nclex-result');
      const r = await s.page.evaluate(() => ({ maxWidth: getComputedStyle(document.querySelector('.nclex-result')).maxWidth, wrap: getComputedStyle(document.querySelector('.nclex-result .completion-actions')).flexWrap }));
      await s.context.close();
      // Main's result is 480px at most (globals.css .quiz-result) and never wraps its buttons; the phone rules change both.
      if (width >= 768) expect(r.maxWidth === '480px' && r.wrap === 'nowrap', `desktop keeps main's layout: ${JSON.stringify(r)}`);
      else expect(r.maxWidth === '100%' && r.wrap === 'wrap', `phone rules: ${JSON.stringify(r)}`);
    });
  }

  await check('L2 Settings › Connectors › Canvas: the sheet\'s final Connect is point-only', async () => {
    const s = await session(browser, { canvas: true });
    await open(s.page, '/settings');
    await s.page.click('[data-agent-target="settings.tab.connectors"]');
    await s.page.waitForSelector('[data-agent-target="settings.connector:canvas"]', { timeout: 15000 });
    await s.page.click('[data-agent-target="settings.connector:canvas"]');
    await s.page.waitForSelector('[data-agent-wait="wait.connect:canvas"]');
    expectPointOnly(await pointOnly(s.page, '[data-agent-wait="wait.connect:canvas"]'), 'Canvas Connect');
    await s.page.click('[data-agent-wait="wait.connect:canvas"]');
    await s.page.waitForSelector('.ccs-form button[type="submit"]', { timeout: 10000 });
    expectPointOnly(await pointOnly(s.page, '.ccs-form button[type="submit"]'), 'Canvas sheet Connect');
    await shot(s.page, 'fix3-canvas-sheet');
    await s.context.close();
  });

  await check('L2 the guide sharing menu › Public: the Agree and publish sheet renders and its button is point-only', async () => {
    const s = await session(browser);
    await open(s.page, `/guide/${GUIDE}`);
    await s.page.click('[data-agent-target="guide.visibility"]');
    await s.page.click('[role="menuitem"][data-item="public"]');
    await s.page.waitForSelector('[data-agent-wait="wait.share.publish"]', { timeout: 10000 });
    expectPointOnly(await pointOnly(s.page, '[data-agent-wait="wait.share.publish"]'), 'Agree and publish');
    await shot(s.page, 'fix3-publish-sheet');
    await s.context.close();
  });

  await check('L2 Quiz on a free account with no Pro types left: the locked types are point-only', async () => {
    const s = await session(browser, { lockedPro: true });
    await open(s.page, `/quiz/${GUIDE}`);
    await s.page.waitForSelector('[data-agent-wait^="wait.upgrade.locked:"]', { timeout: 15000 });
    expectPointOnly(await pointOnly(s.page, '[data-agent-wait^="wait.upgrade.locked:"]'), 'Locked Pro types');
    const free = await s.page.evaluate(() => document.querySelectorAll('[data-agent-target^="quiz.type:"]').length);
    await s.context.close();
    expect(free >= 1, 'the free types stay clickable');
  });

  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
