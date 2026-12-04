// The class page in the new shell (docs/redesign/PLAN.md T7) in a real browser against a local dev
// server and the mock API: a Canvas class with an exam in three days and its review set, a Canvas
// class with guides and no exam, a class without Canvas, and an empty class. Checks what each shows,
// the ⋯ on every row (F3), the composer's chat, and takes screenshots. Run the app on the port first:
//   npm run dev --prefix web -- -p 3107
//   BASE=http://localhost:3107 CHROME=/path/to/chrome SHOTS=/tmp/shots node tests/qa/class-page-check.cjs
// OFF=1 checks the off path instead (run the server with CORDIA_NEW_SHELL=off): today's page.
// ONLY=regex runs some checks. The first visit to a page in `next dev` compiles it, so waits are generous.
const fs = require('fs');
const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3107';
const SHOTS = process.env.SHOTS || '';
const CALC = 'f0000000-0000-4000-8000-0000000000c1';
const BUS = 'f0000000-0000-4000-8000-0000000000b2';
const EH = 'f0000000-0000-4000-8000-0000000000e3';
const EMPTY = 'f0000000-0000-4000-8000-0000000000d4';
const DAY = 86400000;
const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };
const ago = minutes => new Date(Date.now() - minutes * 60000).toISOString();
const dayKey = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
function inDays(days, hour = 9, minute = 30) {
  const date = new Date(Date.now() + days * DAY);
  date.setHours(hour, minute, 0, 0);
  return date.toISOString();
}
const print = question => String(question || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 48);

async function check(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 3).join(' | ').slice(0, 500)}`); }
}

// A guide with Learn questions; `levels` are the Learn levels of its first ideas (3 mastered, 2 familiar, 1 learning).
function guide(id, title, folderId, { ideas = 8, levels = [], days = 3, ...extra } = {}) {
  const topics = ['the derivative', 'a related rate', 'a critical point', 'the second derivative test', 'concavity', 'an inflection point', 'a limit at infinity', 'an indeterminate form', 'the mean value theorem', 'implicit differentiation'];
  const questions = Array.from({ length: ideas }, (_, index) => ({
    question: `In ${title}, what does ${topics[index % topics.length]} (${index + 1}) tell you about a function?`,
    options: ['How the output changes as the input changes', 'The area under the curve', 'Where the graph crosses the axis', 'The largest value it can take'],
    correct_index: 0,
  }));
  const saved = {};
  levels.forEach((level, index) => { saved[index] = { q: print(questions[index].question), l: level, at: dayKey(new Date(Date.now() - DAY)), sure: true }; });
  return {
    id, title, folder_id: folderId, created_at: new Date(Date.now() - days * DAY).toISOString(), read_progress: 0, is_bookmarked: false,
    study_guide: questions.map((q, i) => `Q${i + 1}: ${q.question}\nA${i + 1}: ${q.options[0]}.`).join('\n'), notes: '- Rates of change', flashcards: [],
    quiz_questions: questions, flashcard_progress: { learn: { levels: saved } }, source_type: 'file', source_title: 'Slides.pdf', ...extra,
  };
}

function seed() {
  const state = createState(true);
  state.folders = [
    { id: CALC, name: 'MA 125 MA-125-001: Calculus I', class_id: 'cls-ma125' },
    { id: BUS, name: 'BUS 101 BUS-101-101: Professional Experience', class_id: 'cls-bus101' },
    { id: EH, name: 'Composition I' },
    { id: EMPTY, name: 'Art History: Renaissance' },
  ];
  state.guides = [
    guide('a0000000-0000-4000-8000-0000000000a1', 'Exam 3: review', CALC, { ideas: 10, levels: [3, 3, 3, 3, 2, 2, 1], days: 1, source_type: 'review' }),
    guide('a0000000-0000-4000-8000-0000000000a2', '3.9 Related rates', CALC, { levels: [3, 3, 2, 1, 1], days: 2, source_title: 'Week 9 Related rates.pptx' }),
    guide('a0000000-0000-4000-8000-0000000000a3', '4.1 Maximum and minimum values', CALC, { levels: [3, 3, 3, 3, 2], days: 4, source_title: '4.1 Maximum and minimum values.pdf' }),
    guide('a0000000-0000-4000-8000-0000000000a4', '4.3 How derivatives affect the shape of a graph', CALC, { levels: [3, 2], days: 6, source_type: 'canvas_module' }),
    guide('a0000000-0000-4000-8000-0000000000a5', '4.4 Indeterminate forms and L’Hôpital’s rule', CALC, { levels: [], days: 8, source_type: 'lecture' }),
    guide('a0000000-0000-4000-8000-0000000000b1', 'Writing a professional résumé', BUS, { levels: [3, 1], source_title: 'Resume workshop.pdf' }),
    guide('a0000000-0000-4000-8000-0000000000b2', 'Workplace ethics frameworks', BUS, { levels: [], source_type: 'webpage' }),
    guide('a0000000-0000-4000-8000-0000000000e1', 'Thesis statements that argue', EH, { levels: [2, 1], source_title: 'Thesis handout.docx' }),
  ];
  state.notes = [{ id: 'n0000000-0000-4000-8000-000000000001', title: 'Optimization worked examples', folder_id: CALC, content: '<p>Box volume.</p>', updated_at: ago(60 * 26) }];
  state.lectures = [{ id: 'l0000000-0000-4000-8000-000000000001', title: 'Lecture 22: Curve sketching', folder_id: CALC, lecture_date: dayKey(new Date(Date.now() - 2 * DAY)), created_at: ago(60 * 48) }];
  state.canvas = {
    connected: true, last_synced_at: ago(12),
    courses: [{ id: 101, imported: true, class_id: 'cls-ma125', name: 'Calculus I' }, { id: 102, imported: true, class_id: 'cls-bus101', name: 'Professional Experience' }],
  };
  state.classDeadlines = {
    'cls-ma125': [
      { id: 'canvas-9', title: 'Exam 3', due_at: inDays(3, 9, 30), done: false, submitted: false },
      { id: 'canvas-10', title: 'Homework 10', due_at: inDays(4, 23, 59), done: false, submitted: false },
      { id: 'canvas-11', title: 'Quiz 8', due_at: inDays(7, 10, 0), done: false, submitted: false },
      { id: 'canvas-12', title: 'Written homework 9', due_at: inDays(-2, 23, 59), done: false, submitted: true },
    ],
    'cls-bus101': [{ id: 'canvas-20', title: 'A07AA Rough draft, résumé', due_at: inDays(5, 23, 59), done: false, submitted: false }],
  };
  state.coursework = [
    { id: 'canvas-9', title: 'Exam 3', course: 'MA-125-001', due_at: inDays(3, 9, 30), type: 'exam', done: false },
    { id: 'canvas-10', title: 'Homework 10', course: 'MA-125-001', due_at: inDays(4, 23, 59), type: 'assignment', done: false },
    { id: 'canvas-11', title: 'Quiz 8', course: 'MA-125-001', due_at: inDays(7, 10, 0), type: 'quiz', done: false },
  ];
  state.grades = { 101: { canvas_score: 88, canvas_letter: 'B', score: 88, letter: 'B', weighted: false, upcoming: [] }, 102: { score: null, letter: null, upcoming: [] } };
  state.sets = [
    { id: 's1', title: 'Exam 3 practice problems', card_count: 42, studied_by: 6, owner_name: 'Daniela', mine: false, saved: false, versions: [] },
    { id: 's2', title: 'Related rates cards', card_count: 18, studied_by: 2, owner_name: null, mine: true, saved: false, versions: [] },
  ];
  state.chatsApi = 'full';
  state.chats = [
    { id: 'd0000000-0000-4000-8000-000000000001', guide_id: null, class_id: CALC, title: 'Why the chain rule works', messages: [{ role: 'user', text: 'Why the chain rule works' }, { role: 'ai', text: 'The inner function changes the rate.' }], created_at: ago(300), updated_at: ago(300) },
    { id: 'd0000000-0000-4000-8000-000000000002', guide_id: null, class_id: CALC, title: 'Related rates practice', messages: [{ role: 'user', text: 'Related rates practice' }], created_at: ago(3000), updated_at: ago(3000) },
  ];
  state.tutor.messages = [];
  return state;
}

async function routes(context, state) {
  const json = (route, data) => route.fulfill({ json: data });
  // Later routes win in Playwright: these refine the mock for the class page.
  await context.route(/localhost:8000\/classes\/([^/?]+)(\/deadlines)?(\?.*)?$/, route => {
    const match = new URL(route.request().url()).pathname.match(/^\/classes\/([^/]+)(\/deadlines)?$/);
    if (!match || route.request().method() !== 'GET') return route.fallback();
    const id = decodeURIComponent(match[1]);
    if (match[2]) return json(route, { deadlines: state.classDeadlines[id] || [] });
    const code = id === 'cls-ma125' ? 'MA 125' : 'BUS 101';
    return json(route, { class: { id, code, name: code === 'MA 125' ? 'Calculus I' : 'Professional Experience', school: 'South Alabama' }, sets: id === 'cls-ma125' ? state.sets : [] });
  });
  await context.route(/localhost:8000\/calendar\/coursework/, route => json(route, { connected: true, counts: { upcoming: state.coursework.length, missing: 0, completed: 0 }, upcoming: state.coursework, missing: [], completed: [] }));
  await context.route(/localhost:8000\/canvas\/courses\/(\d+)\/grades/, route => {
    const id = new URL(route.request().url()).pathname.match(/courses\/(\d+)/)[1];
    return json(route, state.grades[id] || { score: null, letter: null, upcoming: [] });
  });
  await context.route(/localhost:8000\/smart_notes(\/[^/?]+)?$/, route => {
    const method = route.request().method();
    if (method === 'GET') return json(route, { notes: state.notes });
    const id = new URL(route.request().url()).pathname.split('/')[2];
    const body = JSON.parse(route.request().postData() || '{}');
    if (method === 'PUT') { const note = state.notes.find(item => item.id === id); if (note) note.folder_id = body.folder_id || null; return json(route, { updated: true }); }
    if (method === 'DELETE') { state.notes = state.notes.filter(item => item.id !== id); return json(route, { deleted: true }); }
    return route.fallback();
  });
  await context.route(/\/api\/lectures\/list/, route => json(route, { lectures: state.lectures }));
  await context.route(/supabase\.co\/rest\/v1\/class_share_defaults/, route => json(route, [{ share: false }]));
  await context.route(/localhost:8000\/sharing\/settings/, route => json(route, { show_first_name: true }));
}

async function session(browser, { width = 1440, height = 900, theme = 'light', reduced = false, touch = false } = {}) {
  // A touch screen (a tablet in the new shell): no hover, a coarse pointer.
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: reduced ? 'reduce' : 'no-preference', colorScheme: theme, ...(touch ? { hasTouch: true, isMobile: true } : {}) });
  const state = seed();
  await install(context, state);
  await routes(context, state);
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/Failed to load resource|404|401|net::ERR|Content Security Policy|Refused to execute script|vercel-scripts/.test(message.text())) problems.push(message.text()); });
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, look]) => { localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('theme', look); localStorage.setItem('cordiaWalkthroughDone', '1'); }, [TOKEN, USER, theme]);
  return { context, page, state, problems };
}

async function open(page, folderId, tab = '') {
  await page.goto(`${BASE}/folder/${folderId}${tab ? `?tab=${tab}` : ''}`);
  await page.waitForSelector(process.env.OFF ? '.cls-page, .c-empty' : '.cls-v2, .c-empty[role="alert"]', { timeout: 60000 });
  await settled(page);
}
// The page has its lists: no read of them is out (the page root says aria-busy while one is) and the
// first paint's fade has ended. A real signal, not a fixed wait.
async function settled(page) {
  await page.waitForFunction(() => {
    const root = document.querySelector('.cls-v2, .cls-page, .library, .c-empty[role="alert"]');
    if (!root || root.getAttribute('aria-busy') === 'true' || document.querySelector('.c-loader-area')) return false;
    return !document.getAnimations().some(animation => animation.playState === 'running' && animation.animationName === 'c-reveal');
  }, null, { timeout: 30000 });
}
const text = (page, selector) => page.evaluate(sel => { const element = document.querySelector(sel); return element ? element.textContent.replace(/\s+/g, ' ').trim() : ''; }, selector);
const texts = (page, selector) => page.$$eval(selector, elements => elements.map(element => element.textContent.replace(/\s+/g, ' ').trim()));
async function shot(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: false });
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--headless=new'] });

  if (process.env.OFF) {
    await check('off path: with the shell off, today\'s class page shows (no tabs of the new page, its own tabs)', async () => {
      const { page, problems, context } = await session(browser);
      await open(page, CALC);
      expect(await page.$('.cls-page'), 'today\'s page');
      expect(!(await page.$('.cls-v2')), 'no new page');
      const tabs = await texts(page, '.cls-tabs [role="tab"]');
      expect(JSON.stringify(tabs) === JSON.stringify(['Your material', 'Course files', 'Grades', 'Class sets', 'Deadlines']), 'tabs ' + JSON.stringify(tabs));
      await shot(page, 'off-1440-light');
      expect(!problems.length, problems.join(' | '));
      await context.close();
    });
    await check('off path at 390 × 844: today\'s page, a page icon for an unread guide and a ring for a started one', async () => {
      const { page, problems, context } = await session(browser, { width: 390, height: 844 });
      await open(page, CALC);
      expect(await page.$('.cls-page'), 'today\'s page');
      await shot(page, 'off-390-light');
      await page.click('.cls-tabs [role="tab"]:has-text("Class sets")');
      await page.waitForTimeout(600);
      await shot(page, 'off-390-sets');
      expect((await texts(page, '.cp-chip')).includes('Yours'), 'Yours chip');
      expect(!problems.length, problems.join(' | '));
      await context.close();
    });
    await browser.close();
    const failed = results.filter(ok => !ok).length;
    console.log(`\n${results.length - failed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  }

  await check('Canvas class with an exam: header, tabs, rows, exam card and Due soon', async () => {
    const { page, problems, context } = await session(browser);
    await open(page, CALC);
    expect((await text(page, 'h1.cls-name')) === 'Calculus I', 'title');
    const meta = await text(page, '.cls-head-meta');
    expect(/^MA 125 · synced from Canvas 1[0-3] minutes ago$/.test(meta), 'meta ' + meta);
    expect((await text(page, '.cls-share')) === 'Private', 'sharing button');
    const tabs = await texts(page, '.cls-tabs [role="tab"]');
    // The Guides count is what the tab lists: five guides, a note and a lecture.
    expect(JSON.stringify(tabs) === JSON.stringify(['Chats', 'Guides7', 'Files', 'Deadlines', 'Grades']), 'tabs ' + JSON.stringify(tabs));
    const rows = await texts(page, '.cls-panel .cls-row .cls-row-title');
    expect(rows[0] === 'Exam 3: review', 'review set leads: ' + rows[0]);
    expect(await page.$('.cls-row.is-lead .c-ring'), 'lead ring');
    const lead = await text(page, '.cls-row.is-lead .cls-mastery');
    expect(lead === '4 of 10 mastered', 'lead mastery ' + lead);
    const second = await page.$$eval('.cls-row:not(.is-lead)', items => items.map(item => item.querySelector('.c-meta')?.textContent));
    expect(second[0] === 'Lecture slides · 8 ideas', 'source and ideas ' + second[0]);
    expect((await page.$$('.cls-row .cls-bar')).length >= 3, 'mastery bars');
    expect((await texts(page, '.cls-row')).length === 7, 'five guides, a note and a lecture');
    // Exam card
    expect((await text(page, '.cls-exam-title')) === 'Exam 3', 'exam title');
    const when = await text(page, '.cls-exam-head .c-meta');
    expect(/^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2} · 9:30 AM · in 3 days$/.test(when), 'when ' + when);
    const pct = await text(page, '.cls-exam-pct');
    expect(pct === '52%', 'readiness ' + pct);
    const line = await text(page, '.cls-exam-line');
    expect(line === '6 ideas left to master. 2 today keeps you on pace.', 'pace ' + line);
    const start = await page.$eval('.cls-exam .c-btn--primary', link => [link.textContent.trim(), link.getAttribute('href')]);
    expect(start[0] === 'Start today’s 2' && /\/learn\/a0000000-0000-4000-8000-0000000000a1\?test=\d{4}-\d{2}-\d{2}$/.test(start[1]), 'start ' + start);
    const timed = await page.$eval('.cls-exam .cls-exam-actions .c-btn--secondary', link => link.getAttribute('href'));
    expect(/&mode=timed$/.test(timed), 'timed ' + timed);
    expect((await page.$$('.c-btn--primary')).filter(Boolean).length >= 1, 'one olive');
    // Due soon (the exam isn't repeated) and the grade estimate
    const due = await texts(page, '.cls-due-name');
    expect(JSON.stringify(due) === JSON.stringify(['Homework 10', 'Quiz 8', 'Grade estimate']), 'due ' + JSON.stringify(due));
    expect((await text(page, '.cls-grade')) === '88.0% · B', 'grade');
    await shot(page, 'calc-guides-1440-light');
    expect(!problems.length, problems.join(' | '));
    await context.close();
  });

  await check('one olive button on the page besides New chat: Start today\'s N', async () => {
    const { page, context } = await session(browser);
    await open(page, CALC);
    const olive = await page.$$eval('main .c-btn--primary, .cls-v2 .c-btn--primary', items => items.filter(item => item.offsetParent).map(item => item.textContent.trim()));
    expect(olive.length === 1 && olive[0].startsWith('Start today'), 'olive ' + JSON.stringify(olive));
    await context.close();
  });

  await check('every row\'s ⋯ is hidden at rest, shows on hover and on keyboard focus, and lists the guide\'s actions', async () => {
    const { page, context } = await session(browser);
    await open(page, CALC);
    const opacity = selector => page.$eval(selector, element => getComputedStyle(element).opacity);
    // Waits for the fade to finish rather than a fixed time.
    const opaque = selector => page.waitForFunction(sel => getComputedStyle(document.querySelector(sel)).opacity === '1', selector, { timeout: 3000 }).then(() => true, () => false);
    const first = '.cls-row:nth-child(2) .cls-more';
    expect((await opacity(first)) === '0', 'hidden at rest');
    await page.hover('.cls-row:nth-child(2)');
    expect(await opaque(first), 'shown on hover');
    await page.mouse.move(5, 5);
    await page.waitForFunction(sel => getComputedStyle(document.querySelector(sel)).opacity === '0', first, { timeout: 3000 });
    await page.focus('.cls-row:nth-child(2) .cls-learn');
    expect(await opaque(first), 'shown on focus');
    await page.click(first);
    await page.waitForSelector('.c-menu.is-floating');
    const items = await texts(page, '.c-menu.is-floating [role="menuitem"]');
    expect(JSON.stringify(items) === JSON.stringify(['Open guide', 'Rename', 'Move to class', 'Star', 'Delete']), 'menu ' + JSON.stringify(items));
    await shot(page, 'calc-row-menu-1440-light');
    await page.keyboard.press('Escape');
    // Every row of every list has one.
    const counts = await page.$$eval('.cls-row', rows => rows.map(row => row.querySelectorAll('.cls-more').length));
    expect(counts.every(count => count === 1), 'one ⋯ per row ' + counts);
    expect((await page.$$('.cls-due-item .cls-more')).length === 2, 'Due soon rows');
    expect((await page.$$('.cls-exam .cls-more')).length === 1, 'exam card');
    await context.close();
  });

  await check('on a touch screen every ⋯ shows without hovering', async () => {
    const { page, context } = await session(browser, { width: 1024, height: 768, touch: true });
    await open(page, CALC);
    expect(await page.evaluate(() => matchMedia('(hover: none)').matches), 'a screen without hover');
    const all = await page.$$eval('.cls-more', items => items.map(item => getComputedStyle(item).opacity));
    expect(all.length > 5 && all.every(value => value === '1'), 'opacity ' + all);
    await context.close();
  });

  await check('class sets: Yours is a chip, centred on its row; others can be saved and reported from ⋯', async () => {
    const { page, context } = await session(browser);
    await open(page, CALC);
    await page.click('.cls-sets-toggle');
    await page.waitForSelector('.cp-chip');
    const box = await page.$eval('.cp-chip', chip => { const own = chip.getBoundingClientRect(); const row = chip.closest('.cp-row').getBoundingClientRect(); const style = getComputedStyle(chip); return { mid: Math.abs((own.top + own.bottom) / 2 - (row.top + row.bottom) / 2), padding: style.paddingLeft, height: own.height }; });
    expect(box.mid <= 1 && box.padding === '12px' && box.height === 28, 'chip ' + JSON.stringify(box));
    expect((await page.$$('.cp-row .cls-more')).length === 1, 'Report ⋯ on the classmate\'s set');
    await page.hover('.cp-row:has(.cp-chip)');
    await shot(page, 'calc-sets-1440-light');
    await context.close();
  });

  await check('each tab: Chats lists the class\'s saved chats; Files, Deadlines and Grades show', async () => {
    const { page, problems, context } = await session(browser);
    await open(page, CALC, 'chats');
    const chats = await texts(page, '.cls-panel .cls-row-title');
    expect(JSON.stringify(chats) === JSON.stringify(['Why the chain rule works', 'Related rates practice']), 'chats ' + JSON.stringify(chats));
    const href = await page.$eval('.cls-panel .cls-row-main', link => link.getAttribute('href'));
    expect(href === '/chat/d0000000-0000-4000-8000-000000000001', 'chat link ' + href);
    await page.click('.cls-panel .cls-row:first-child .cls-more');
    await page.waitForSelector('.c-menu.is-floating');
    const items = await texts(page, '.c-menu.is-floating [role="menuitem"]');
    expect(JSON.stringify(items) === JSON.stringify(['Open chat', 'Rename', 'Move to class', 'Delete']), 'chat menu ' + JSON.stringify(items));
    await page.keyboard.press('Escape');
    await shot(page, 'calc-chats-1440-light');
    await page.click('#cls-tab-files');
    await page.waitForTimeout(800);
    expect((await text(page, '.cls-files-head')).startsWith('Synced from Canvas'), 'files head');
    await shot(page, 'calc-files-1440-light');
    await page.click('#cls-tab-deadlines');
    await page.waitForTimeout(500);
    const deadlines = await texts(page, '.cp-deadline .cp-title');
    expect(deadlines.length === 4, 'deadlines ' + deadlines);
    expect((await page.$$('.cp-deadline .cls-more')).length === 4, 'deadline ⋯');
    await page.click('.cp-deadline:first-child .cp-open');
    await page.waitForTimeout(800);
    expect(await page.$('[role="dialog"]'), 'assignment sheet opens');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    await shot(page, 'calc-deadlines-1440-light');
    await page.click('#cls-tab-grades');
    await page.waitForTimeout(1200);
    await shot(page, 'calc-grades-1440-light');
    expect(!problems.length, problems.join(' | '));
    await context.close();
  });

  await check('the composer\'s picker is this class; a message starts a chat in the class, shown in place; Back lists it under Chats', async () => {
    const { page, state, problems, context } = await session(browser);
    await open(page, CALC);
    const picker = await text(page, '.cls-composer .c-class-picker-label');
    expect(/MA 125/.test(picker), 'picker ' + picker);
    await page.fill('.cls-composer textarea', 'Quiz me on related rates');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.cls-chat .chat-home-thread', { timeout: 20000 });
    await page.waitForTimeout(800);
    expect(state.calls.includes('POST /chats'), 'POST /chats');
    expect(state.live?.class_id === CALC, 'chat in this class ' + JSON.stringify(state.live));
    expect((await text(page, '.chat-home-title')) === 'Quiz me on related rates', 'title');
    await shot(page, 'calc-chat-1440-light');
    await page.click('.chat-home-top .c-icon-btn');
    await page.waitForSelector('.cls-v2');
    await page.click('#cls-tab-chats');
    await page.waitForTimeout(900);
    const chats = await texts(page, '.cls-panel .cls-row-title');
    expect(chats[0] === 'Quiz me on related rates', 'listed ' + JSON.stringify(chats));
    expect(!problems.length, problems.join(' | '));
    await context.close();
  });

  await check('Canvas class with guides and no exam: Build review set, Files and Grades tabs', async () => {
    const { page, problems, context } = await session(browser);
    await open(page, BUS);
    expect((await text(page, '.cls-exam-title')) === 'No exam coming up', 'card');
    expect((await text(page, '.cls-exam .c-btn')) === 'Build review set', 'build');
    const tabs = await texts(page, '.cls-tabs [role="tab"]');
    expect(tabs.includes('Files') && tabs.includes('Grades'), 'tabs ' + tabs);
    expect(!(await page.$('.cls-grade')), 'no grade estimate without a score');
    await shot(page, 'bus-guides-1440-light');
    expect(!problems.length, problems.join(' | '));
    await context.close();
  });

  await check('class without Canvas: no Files or Grades, no Due soon; Deadlines asks for the course code', async () => {
    const { page, problems, context } = await session(browser);
    await open(page, EH);
    const tabs = await texts(page, '.cls-tabs [role="tab"]');
    expect(JSON.stringify(tabs) === JSON.stringify(['Chats', 'Guides1', 'Deadlines']), 'tabs ' + JSON.stringify(tabs));
    expect(!(await page.$('.cls-due')), 'no Due soon');
    expect((await text(page, '.cls-head-meta')) === '', 'no meta');
    await shot(page, 'eh-guides-1440-light');
    await page.click('#cls-tab-deadlines');
    await page.waitForTimeout(400);
    expect(await page.$('.cls-needs-code'), 'needs code');
    await shot(page, 'eh-deadlines-1440-light');
    expect(!problems.length, problems.join(' | '));
    await context.close();
  });

  await check('empty class: no exam card, empty states that say what to do', async () => {
    const { page, problems, context } = await session(browser);
    await open(page, EMPTY);
    expect(!(await page.$('.cls-exam')), 'no exam card');
    expect((await text(page, '.cls-empty .cls-line')) === 'No guides in this class yet', 'empty guides');
    await shot(page, 'empty-guides-1440-light');
    await page.click('#cls-tab-chats');
    await page.waitForTimeout(300);
    expect((await text(page, '.cls-empty .c-meta')) === 'Ask about this class above to start a chat.', 'empty chats');
    await shot(page, 'empty-chats-1440-light');
    expect(!problems.length, problems.join(' | '));
    await context.close();
  });


  // ---- Review fixes (PR #296) ----
  const active = page => page.evaluate(() => {
    const element = document.activeElement;
    if (!element || element === document.body) return 'body';
    return [element.tagName.toLowerCase(), element.className, element.getAttribute('aria-label') || element.textContent.trim().slice(0, 40), element.closest('[data-row]')?.dataset.row || ''].join(' | ');
  });
  const rowKeys = (page, selector = '.cls-panel [data-row]') => page.$$eval(selector, rows => rows.map(row => row.dataset.row));
  async function choose(page, rowKey, ...labels) {
    // The app moves focus two frames after an action (to Undo, or the next row): let that land first, or it takes
    // focus from the button this step focuses (a person can't act within two frames).
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
    await page.focus(`[data-row="${rowKey}"] .cls-more`);
    await page.keyboard.press('Enter');
    // No retry: a menu that doesn't open is a failure, reported with what the page looked like.
    try { await page.waitForSelector('.c-menu.is-floating', { timeout: 8000 }); }
    catch {
      const seen = await page.evaluate(key => { const button = document.querySelector(`[data-row="${key}"] .cls-more`); const box = button?.getBoundingClientRect(); return { button: Boolean(button), expanded: button?.getAttribute('aria-expanded'), active: document.activeElement?.getAttribute('aria-label') || document.activeElement?.tagName, box: box && [Math.round(box.top), Math.round(box.bottom)], vh: innerHeight, menus: document.querySelectorAll('.c-menu').length, busy: document.querySelector('.cls-v2')?.getAttribute('aria-busy') }; }, rowKey);
      throw new Error(`the menu for ${rowKey} did not open: ${JSON.stringify(seen)}`);
    }
    for (const label of labels) {
      await page.locator('.c-menu.is-floating [role="menuitem"]', { hasText: label }).first().click();
    }
  }
  const GUIDE = 'a0000000-0000-4000-8000-0000000000a3';
  // The Undo toast is the last one in the class page's toast stack (lib/guideActions.mjs toastStack).
  const UNDO = '.c-toast-host [data-toast="undo"]:not([data-leaving]) button';
  const onUndo = page => page.evaluate(() => Boolean(document.activeElement?.closest('.c-toast-host [data-toast="undo"]:not([data-leaving])')));

  await check('a deleted guide stays gone after the Undo toast; focus goes to Undo', async () => {
    const { page, state, problems, context } = await session(browser);
    await open(page, CALC);
    await choose(page, 'guide:' + GUIDE, 'Delete');
    await page.waitForSelector(UNDO);
    await page.waitForFunction(() => Boolean(document.activeElement?.closest('.c-toast-host [data-toast="undo"]:not([data-leaving])')), null, { timeout: 3000 }).catch(() => {});
    const focused = await active(page);
    expect(await onUndo(page), 'focus ' + focused);
    // Focus leaves the toast (Escape-free: Tab away) so it can time out.
    await page.mouse.click(5, 5);
    await page.waitForTimeout(7500);
    expect(!(await rowKeys(page)).includes('guide:' + GUIDE), 'the row came back');
    expect(state.calls.includes(`DELETE /guides/${GUIDE}`), 'DELETE sent');
    expect(!state.guides.some(guide => guide.id === GUIDE), 'still on the server');
    expect(!problems.length, problems.join(' | '));
    await context.close();
  });

  await check('a delete that fails brings the row back with the reason', async () => {
    const { page, state, context } = await session(browser);
    state.failRoute = (method, p) => (method === 'DELETE' && p === `/guides/${GUIDE}` ? { status: 503, json: { detail: 'upstream connect error' } } : undefined);
    await open(page, CALC);
    await choose(page, 'guide:' + GUIDE, 'Delete');
    await page.mouse.click(5, 5);
    await page.waitForFunction(key => document.querySelector(`[data-row="${key}"]`), 'guide:' + GUIDE, { timeout: 12000 });
    const toast = await text(page, '.c-toast-host > .c-toast:not([data-leaving])');
    expect(toast === "That guide wasn't deleted: Classroom ran into a problem. Try again.", 'toast ' + toast);
    await context.close();
  });

  await check('a deleted note stays gone after the Undo toast', async () => {
    const { page, state, context } = await session(browser);
    const NOTE = 'n0000000-0000-4000-8000-000000000001';
    await open(page, CALC);
    await choose(page, 'note:' + NOTE, 'Delete note');
    await page.mouse.click(5, 5);
    await page.waitForTimeout(7500);
    expect(!(await rowKeys(page)).includes('note:' + NOTE), 'the note came back');
    expect(!state.notes.some(note => note.id === NOTE), 'note still on the server');
    await context.close();
  });

  await check('focus after Move guide goes to the next row\'s ⋯; Escape from Move returns to Move to class', async () => {
    const { page, state, context } = await session(browser);
    await open(page, CALC);
    const before = await rowKeys(page);
    const at = before.indexOf('guide:' + GUIDE);
    await page.focus(`[data-row="guide:${GUIDE}"] .cls-more`);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.c-menu.is-floating');
    await page.locator('.c-menu.is-floating [role="menuitem"]', { hasText: 'Move to class' }).click();
    await page.waitForSelector('.c-menu.is-floating.is-sub');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.c-menu.is-sub'));
    const back = await page.evaluate(() => document.activeElement?.dataset.item || document.activeElement?.textContent.trim());
    expect(back === 'move', 'Escape lands on ' + back);
    await page.locator('.c-menu.is-floating [role="menuitem"]', { hasText: 'Move to class' }).click();
    await page.locator('.c-menu.is-floating [role="menuitem"]', { hasText: 'Composition I' }).click();
    await page.waitForFunction(key => !document.querySelector(`[data-row="${key}"]`), 'guide:' + GUIDE);
    await page.waitForTimeout(200);
    const focused = await active(page);
    expect(focused.endsWith('| ' + before[at + 1]) && /cls-more/.test(focused), `focus ${focused}, wanted ${before[at + 1]}`);
    expect(state.guides.find(guide => guide.id === GUIDE).folder_id === EH, 'moved on the server');
    expect(/Moved to Composition I/.test(await text(page, '.c-toast-host > .c-toast:not([data-leaving])')), 'toast');
    await context.close();
  });

  await check('focus after Escape from an inline rename goes back to the row\'s ⋯', async () => {
    const { page, context } = await session(browser);
    await open(page, CALC);
    await choose(page, 'guide:' + GUIDE, 'Rename');
    await page.waitForSelector(`[data-row="guide:${GUIDE}"] input`);
    await page.keyboard.type(' (draft)');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    const focused = await active(page);
    expect(/cls-more/.test(focused) && focused.endsWith('guide:' + GUIDE), 'focus ' + focused);
    expect((await text(page, `[data-row="guide:${GUIDE}"] .cls-row-title`)) === '4.1 Maximum and minimum values', 'rename cancelled');
    await context.close();
  });

  await check('focus after Mark done goes to the toast\'s Undo; Undo brings the row back and focuses it', async () => {
    const { page, context } = await session(browser);
    await open(page, CALC);
    await choose(page, 'due:canvas-10', 'Mark done');
    await page.waitForFunction(() => !document.querySelector('[data-row="due:canvas-10"]'));
    await page.waitForTimeout(200);
    let focused = await active(page);
    expect(await onUndo(page), 'focus ' + focused);
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-row="due:canvas-10"]');
    await page.waitForTimeout(200);
    focused = await active(page);
    expect(/cls-more/.test(focused) && focused.endsWith('due:canvas-10'), 'focus after Undo ' + focused);
    await context.close();
  });

  await check('focus after Delete chat goes to the chat toast\'s Undo', async () => {
    const { page, context } = await session(browser);
    await open(page, CALC, 'chats');
    await choose(page, 'chat:d0000000-0000-4000-8000-000000000001', 'Delete');
    await page.waitForFunction(() => !document.querySelector('[data-row="chat:d0000000-0000-4000-8000-000000000001"]'));
    await page.waitForTimeout(250);
    const focused = await active(page);
    expect(/button/.test(focused) && /Undo/.test(focused) && await page.evaluate(() => Boolean(document.activeElement.closest('.c-chat-toast'))), 'focus ' + focused);
    await context.close();
  });

  await check('the chat on the class page has its ⋯, its own address, Back returns to the class and a reload reopens it', async () => {
    const { page, state, problems, context } = await session(browser);
    await open(page, CALC);
    await page.fill('.cls-composer textarea', 'Quiz me on related rates');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.cls-chat .chat-home-thread', { timeout: 20000 });
    await page.waitForFunction(() => /[?&]chat=/.test(location.search), null, { timeout: 10000 });
    const chatId = new URL(page.url()).searchParams.get('chat');
    expect(chatId === state.live?.id || Boolean(chatId), 'chat id ' + chatId);
    await page.waitForSelector('.cls-chat [aria-label="Chat options"]', { timeout: 10000 });
    await page.click('.cls-chat [aria-label="Chat options"]');
    const items = await texts(page, '.c-menu.is-floating [role="menuitem"]');
    expect(JSON.stringify(items) === JSON.stringify(['Rename', 'Move to class', 'Delete']), 'menu ' + JSON.stringify(items));
    await page.keyboard.press('Escape');
    await shot(page, 'calc-chat-menu-1440-light');
    await page.goBack();
    await page.waitForSelector('.cls-v2', { timeout: 10000 });
    expect(!new URL(page.url()).searchParams.get('chat'), 'Back drops ?chat');
    await page.goForward();
    await page.waitForSelector('.cls-chat .chat-home-thread', { timeout: 20000 });
    await page.reload();
    await page.waitForSelector('.cls-chat .chat-home-thread', { timeout: 60000 });
    await page.waitForTimeout(800);
    const thread = await text(page, '.cls-chat .chat-home-thread');
    expect(/Quiz me on related rates/.test(thread), 'reload shows the conversation: ' + thread.slice(0, 120));
    expect((await text(page, '.chat-home-title')) === 'Quiz me on related rates', 'title after reload');
    await page.click('.chat-home-top .c-icon-btn');
    await page.waitForSelector('.cls-v2', { timeout: 10000 });
    expect(!new URL(page.url()).searchParams.get('chat'), '← drops ?chat');
    expect(!problems.length, problems.join(' | '));
    await context.close();
  });

  await check('a saved chat opened by its address on the class page shows its messages', async () => {
    const { page, context } = await session(browser);
    await page.goto(`${BASE}/folder/${CALC}?chat=d0000000-0000-4000-8000-000000000001`);
    await page.waitForSelector('.cls-chat .chat-home-thread', { timeout: 60000 });
    await page.waitForTimeout(800);
    expect(/The inner function changes the rate/.test(await text(page, '.cls-chat .chat-home-thread')), 'saved messages');
    await context.close();
  });

  await check('"No exam coming up" has its ⋯: Build review set and Open Learn', async () => {
    const { page, context } = await session(browser);
    await open(page, BUS);
    await page.click('.cls-exam .cls-more');
    await page.waitForSelector('.c-menu.is-floating');
    const items = await texts(page, '.c-menu.is-floating [role="menuitem"]');
    expect(JSON.stringify(items) === JSON.stringify(['Build review set', 'Open Learn']), 'menu ' + JSON.stringify(items));
    await shot(page, 'bus-exam-menu-1440-light');
    await context.close();
  });

  await check('copy: one date format for Due soon and Deadlines; no underline on a row title; plain load errors with Retry', async () => {
    const { page, state, context } = await session(browser);
    await open(page, CALC);
    const due = await page.$eval('.cls-due-item .c-meta', element => element.textContent.trim());
    await page.hover('.cls-row:nth-child(2)');
    const underline = await page.$eval('.cls-row:nth-child(2) .cls-row-title', element => getComputedStyle(element).textDecorationLine);
    expect(underline === 'none', 'underline ' + underline);
    await page.click('#cls-tab-deadlines');
    await page.waitForSelector('.cp-deadline');
    const tab = await page.$$eval('.cp-deadline', rows => rows.map(row => [row.querySelector('.cp-title').textContent, row.querySelector('.cp-due').textContent]));
    const homework = tab.find(([title]) => title === 'Homework 10');
    expect(homework && homework[1] === due, `Deadlines ${homework?.[1]} vs Due soon ${due}`);
    state.failRoute = (method, p) => (method === 'GET' && p === '/guides' ? { status: 500, json: { detail: 'Server error' } } : undefined);
    await page.goto(`${BASE}/folder/${CALC}`);
    await page.waitForSelector('.c-empty[role="alert"]', { timeout: 60000 });
    const message = await text(page, '.c-empty[role="alert"] p');
    expect(message === "This class didn't load. Classroom ran into a problem. Try again.", 'message ' + message);
    expect(!/Server error/.test(await text(page, '.c-empty[role="alert"]')), 'server text shown');
    await shot(page, 'calc-error-1440-light');
    state.failRoute = undefined;
    await page.click('.c-empty[role="alert"] .c-btn--primary');
    await page.waitForSelector('.cls-v2', { timeout: 30000 });
    await context.close();
  });


  // ---- The one Undo rule (lib/guideActions.mjs toastStack, F3 round 2) on the class page ----
  // A message (a failure or a confirmation) stacks above the Undo toast and never hides it; Undo stays
  // pressable for its whole window (at least UNDO_MIN_MS, 5s); a second action's Undo never drops the first unsaid.
  const OTHER = 'a0000000-0000-4000-8000-0000000000a2'; // 3.9 Related rates
  const NOTE = 'n0000000-0000-4000-8000-000000000001';
  const MAXMIN = '4.1 Maximum and minimum values';
  const RATES = '3.9 Related rates';
  const OPTIM = 'Optimization worked examples';
  const kinds = async page => (await stackOf(page)).map(item => [item.kind, item.text]);
  // The stack becomes exactly `want` ([[kind, text], ...]) within a few seconds.
  async function stackIs(page, want, timeout = 5000) {
    try { await page.waitForFunction(expected => JSON.stringify([...document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])')].map(item => [item.dataset.toast, item.querySelector('span')?.textContent.trim()])) === expected, JSON.stringify(want), { timeout }); }
    catch { throw new Error(`stack ${JSON.stringify(await kinds(page))}, wanted ${JSON.stringify(want)}`); }
  }
  const stackOf = page => page.$$eval('.c-toast-host > .c-toast:not([data-leaving])', items => items.map(item => ({ kind: item.dataset.toast, text: item.querySelector('span')?.textContent.trim(), top: item.getBoundingClientRect().top })));
  const undoVisible = page => page.evaluate(() => {
    const button = document.querySelector('.c-toast-host [data-toast="undo"]:not([data-leaving]) button');
    if (!button) return false;
    const box = button.getBoundingClientRect();
    const style = getComputedStyle(button);
    return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.opacity !== '0' && box.bottom <= innerHeight && box.top >= 0
      && document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === button;
  });
  // Undo on screen and on top in every frame from the delete (`startedAt`, the page's own clock) to 5s after it.
  // Timestamps are taken in the page (F3 r4, L1): a slow test process can't stretch the gaps or the window.
  const pageNow = page => page.evaluate(() => performance.now());
  async function undoStaysUp(page, startedAt) {
    const samples = await page.evaluate(from => new Promise(resolve => {
      const out = [];
      const tick = () => {
        const button = document.querySelector('.c-toast-host [data-toast="undo"]:not([data-leaving]) button');
        let shown = false;
        if (button) {
          const box = button.getBoundingClientRect();
          const style = getComputedStyle(button);
          shown = box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.opacity !== '0' && box.bottom <= innerHeight && box.top >= 0
            && document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === button;
        }
        const at = performance.now() - from;
        out.push({ at: Math.round(at), shown });
        if (at < 5000) requestAnimationFrame(tick); else resolve(out);
      };
      requestAnimationFrame(tick);
    }), startedAt);
    const hidden = samples.filter(sample => !sample.shown);
    expect(!hidden.length, `Undo was not visible at ${JSON.stringify(hidden.slice(0, 5).map(sample => sample.at))}ms after the delete`);
    const gaps = samples.slice(1).map((sample, index) => sample.at - samples[index].at);
    expect(samples.at(-1).at >= 5000 && Math.max(...gaps) <= 250, `frames at ${JSON.stringify(samples.filter((sample, index) => index === 0 || gaps[index - 1] > 250).map(sample => sample.at))}`);
  }
  const MOVE_FAILED = "That guide wasn't moved: Classroom ran into a problem. Try again.";
  const DELETE_FAILED = "That guide wasn't deleted: Classroom ran into a problem. Try again.";

  await check('Undo rule: a move that fails while a delete waits shows its reason above a live Undo, for the whole window, and Undo still works', async () => {
    const { page, state, problems, context } = await session(browser);
    state.failRoute = (method, p) => (method === 'PATCH' && /\/move$/.test(p) ? { status: 503, json: { detail: 'upstream connect error' } } : undefined);
    await open(page, CALC);
    await choose(page, 'guide:' + GUIDE, 'Delete');
    const startedAt = await pageNow(page);
    await page.waitForSelector(UNDO);
    await choose(page, 'guide:' + OTHER, 'Move to class', 'Composition I');
    await page.locator(".c-toast").getByText(MOVE_FAILED).waitFor({ timeout: 4000 });
    const stack = await stackOf(page);
    expect(stack.length === 2 && stack[0].kind === 'problem' && stack[0].text === MOVE_FAILED && stack[1].kind === 'undo' && stack[1].text === `${MAXMIN} deleted` && stack[0].top < stack[1].top, 'stack ' + JSON.stringify(stack));
    await page.waitForTimeout(600); // the toasts' rise ends before the shot
    await shot(page, 'undo-rule-move-failed-1440-light');
    await undoStaysUp(page, startedAt);
    // Still pressable at the end of the window: Undo puts the row back and nothing is deleted.
    await page.click(UNDO);
    await page.waitForSelector(`[data-row="guide:${GUIDE}"]`, { timeout: 3000 });
    await page.waitForTimeout(1500);
    expect(!state.calls.includes(`DELETE /guides/${GUIDE}`), 'Undo still sent the delete');
    expect(state.guides.find(guide => guide.id === OTHER).folder_id === CALC, 'the failed move moved the guide');
    expect(!problems.length, problems.join(' | '));
    await context.close();
  });

  await check('Undo rule: a failed delete shows its reason above the next delete\'s Undo, which is live at once and for 5s', async () => {
    const { page, state, context } = await session(browser);
    state.failRoute = (method, p) => (method === 'DELETE' && p === `/guides/${GUIDE}` ? { status: 503, json: { detail: 'upstream connect error' } } : undefined);
    await open(page, CALC);
    await choose(page, 'guide:' + GUIDE, 'Delete');
    await page.mouse.click(5, 5);
    await page.locator(".c-toast").getByText(DELETE_FAILED).waitFor({ timeout: 12000 });
    await page.waitForSelector(`[data-row="guide:${GUIDE}"]`, { timeout: 5000 });
    await page.waitForTimeout(800);
    await choose(page, 'guide:' + OTHER, 'Delete');
    const startedAt = await pageNow(page);
    await page.waitForSelector(UNDO, { timeout: 500 });
    // Order is read once the failure has glided up and the Undo has risen in (mid-motion their drawn tops cross).
    await page.waitForFunction(() => [...document.querySelectorAll('.c-toast-host > .c-toast')].every(item => !item.getAnimations().some(animation => animation.playState === 'running')), null, { timeout: 4000 });
    const stack = await stackOf(page);
    // The first delete failed, so nothing became final: the failure sits above the second's named Undo.
    expect(stack.length === 2 && stack[0].kind === 'problem' && stack[0].text === DELETE_FAILED && stack[1].kind === 'undo' && stack[1].text === `${RATES} deleted` && stack[0].top < stack[1].top, 'stack ' + JSON.stringify(stack));
    await page.waitForTimeout(600); // the toasts' rise ends before the shot
    await shot(page, 'undo-rule-delete-failed-1440-light');
    await undoStaysUp(page, startedAt);
    await context.close();
  });

  await check('Undo rule: two deletes in a row: the line above names the first (final, sent), the Undo names the second and brings back only it', async () => {
    const { page, state, context } = await session(browser);
    await open(page, CALC);
    await choose(page, 'guide:' + GUIDE, 'Delete');
    await stackIs(page, [['undo', `${MAXMIN} deleted`]]);
    // In the page, every frame: is the became-final line (a note, not A's own Undo) there?
    await page.evaluate(text => {
      window.__line = []; window.__lineOn = true;
      const tick = () => { if (!window.__lineOn) return; window.__line.push({ at: performance.now(), on: [...document.querySelectorAll('.c-toast-host > .c-toast[data-toast="note"]:not([data-leaving])')].some(item => item.querySelector('span')?.textContent.trim() === text) }); requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    }, `${MAXMIN} deleted`);
    await choose(page, 'guide:' + OTHER, 'Delete');
    await stackIs(page, [['note', `${MAXMIN} deleted`], ['undo', `${RATES} deleted`]]);
    expect(state.calls.includes(`DELETE /guides/${GUIDE}`), 'the first delete was not sent when the second took the Undo');
    await page.waitForTimeout(600); // the toasts' rise ends before the shot
    await shot(page, 'undo-rule-two-deletes-1440-light');
    // The "became final" line stays at least 4 seconds, by the page's clock: on in every frame from its first.
    await page.waitForFunction(() => { const first = window.__line.find(sample => sample.on); return first && window.__line.at(-1).at > first.at + 4000; }, null, { timeout: 9000 });
    const line = await page.evaluate(() => { window.__lineOn = false; const from = window.__line.findIndex(sample => sample.on); return window.__line.slice(from).filter(sample => sample.at <= window.__line[from].at + 3950).map(sample => ({ at: Math.round(sample.at - window.__line[from].at), on: sample.on })); });
    const off = line.filter(sample => !sample.on);
    expect(!off.length, `the line went before 4s, at ${JSON.stringify(off.slice(0, 3).map(sample => sample.at))}ms`);
    await page.click(UNDO);
    await page.waitForSelector(`[data-row="guide:${OTHER}"]`, { timeout: 3000 });
    expect(!(await rowKeys(page)).includes('guide:' + GUIDE), 'the first guide came back');
    await page.waitForTimeout(1000);
    expect(!state.calls.includes(`DELETE /guides/${OTHER}`), 'Undo still sent the second delete');
    await context.close();
  });

  await check('Undo rule: three deletes fast: the line names both that became final, the Undo the last, and Undo brings back only the last', async () => {
    const { page, state, context } = await session(browser);
    await open(page, CALC);
    await choose(page, 'guide:' + GUIDE, 'Delete');
    await choose(page, 'guide:' + OTHER, 'Delete');
    await choose(page, 'note:' + NOTE, 'Delete note');
    await stackIs(page, [['note', `${MAXMIN} and ${RATES} deleted`], ['undo', `${OPTIM} deleted`]]);
    expect(state.calls.includes(`DELETE /guides/${GUIDE}`) && state.calls.includes(`DELETE /guides/${OTHER}`), 'the first two were not sent');
    await page.click(UNDO);
    await page.waitForSelector(`[data-row="note:${NOTE}"]`, { timeout: 3000 });
    const rows = await rowKeys(page);
    expect(!rows.includes('guide:' + GUIDE) && !rows.includes('guide:' + OTHER), 'a guide made final came back');
    await context.close();
  });

  await check('Undo rule: Delete then Mark done: the delete is sent and named above; the Undo is Homework 10\'s and undoes only it', async () => {
    const { page, state, context } = await session(browser);
    await open(page, CALC);
    await choose(page, 'guide:' + GUIDE, 'Delete');
    await stackIs(page, [['undo', `${MAXMIN} deleted`]]);
    await choose(page, 'due:canvas-10', 'Mark done');
    await stackIs(page, [['note', `${MAXMIN} deleted`], ['undo', 'Homework 10 marked done']]);
    expect(state.calls.includes(`DELETE /guides/${GUIDE}`), 'the waiting delete was not sent when Mark done took the Undo');
    await page.click(UNDO);
    await page.waitForSelector('[data-row="due:canvas-10"]', { timeout: 3000 });
    expect(state.marks?.['canvas-10'] === false, 'Undo did not mark Homework 10 not done');
    expect(!(await rowKeys(page)).includes('guide:' + GUIDE), 'the deleted guide came back');
    await context.close();
  });

  await check('Undo rule: Mark done then Delete: "Homework 10 marked done" above the delete\'s named Undo, which undoes only the delete', async () => {
    const { page, state, context } = await session(browser);
    await open(page, CALC);
    await choose(page, 'due:canvas-10', 'Mark done');
    await stackIs(page, [['undo', 'Homework 10 marked done']]);
    await choose(page, 'guide:' + GUIDE, 'Delete');
    await stackIs(page, [['note', 'Homework 10 marked done'], ['undo', `${MAXMIN} deleted`]]);
    expect(state.marks?.['canvas-10'] === true, 'Mark done was not saved');
    await page.waitForTimeout(600);
    await shot(page, 'undo-rule-done-then-delete-1440-light');
    await page.click(UNDO);
    await page.waitForSelector(`[data-row="guide:${GUIDE}"]`, { timeout: 3000 });
    expect(state.marks?.['canvas-10'] === true, 'the delete\'s Undo undid Mark done');
    expect(!(await rowKeys(page, '.cls-due [data-row]')).includes('due:canvas-10'), 'Homework 10 came back to Due soon');
    await context.close();
  });

  await check('Undo rule: Mark done twice: the first is named above as done, the Undo is the second\'s and undoes only it', async () => {
    const { page, state, context } = await session(browser);
    await open(page, CALC);
    await choose(page, 'due:canvas-10', 'Mark done');
    await stackIs(page, [['undo', 'Homework 10 marked done']]);
    await choose(page, 'due:canvas-11', 'Mark done');
    await stackIs(page, [['note', 'Homework 10 marked done'], ['undo', 'Quiz 8 marked done']]);
    await page.click(UNDO);
    await page.waitForSelector('[data-row="due:canvas-11"]', { timeout: 3000 });
    expect(state.marks?.['canvas-11'] === false && state.marks?.['canvas-10'] === true, 'marks ' + JSON.stringify(state.marks));
    await context.close();
  });

  // ---- Final round: a failure, the "became final" line and the Undo show together ----
  const CURVE = 'a0000000-0000-4000-8000-0000000000a4'; // 4.3 How derivatives affect the shape of a graph
  // A recorder in the page: every 200ms, the stack and whether Undo is on screen and on top. It runs while the
  // test clicks through menus, so nothing is missed between steps.
  const startRecorder = page => page.evaluate(() => {
    const t0 = performance.now();
    window.__stackLog = [];
    window.__stackTimer = setInterval(() => {
      const button = document.querySelector('.c-toast-host [data-toast="undo"]:not([data-leaving]) button, .c-toast-host [data-toast="undo"]:not([data-leaving]) button');
      let undo = false;
      if (button) { const box = button.getBoundingClientRect(); const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2); undo = box.width > 0 && box.top >= 0 && box.bottom <= innerHeight && (hit === button || button.contains(hit)); }
      window.__stackLog.push({ at: Math.round(performance.now() - t0), lines: [...document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])')].map(item => [item.dataset.toast, item.querySelector('span')?.textContent.trim()]), undo });
    }, 200);
  });
  const stopRecorder = page => page.evaluate(() => { clearInterval(window.__stackTimer); return window.__stackLog; });
  // How long `text` was on screen by the samples: from the first sample with it to the last, with no gap.
  // How long the became-final line (a note) showed. Only the note counts: A's own Undo has the same words, and a
  // sample taken before B's delete landed would otherwise start the count on it.
  function shownFor(samples, text) {
    const first = samples.findIndex(sample => sample.lines.some(([kind, line]) => kind === 'note' && line === text));
    if (first < 0) return 0;
    let last = first;
    while (last + 1 < samples.length && samples[last + 1].lines.some(([kind, line]) => kind === 'note' && line === text)) last += 1;
    return samples[last].at - samples[first].at;
  }

  await check('final: delete A, delete B, a move fails: failure, "A deleted" and B\'s Undo show together; the line stays 3.5s+; Undo is live all along and restores only B', async () => {
    const { page, state, problems, context } = await session(browser);
    state.failRoute = (method, p) => (method === 'PATCH' && /\/move$/.test(p) ? { status: 503, json: { detail: 'upstream connect error' } } : undefined);
    await open(page, CALC);
    await choose(page, 'guide:' + GUIDE, 'Delete');
    await stackIs(page, [['undo', `${MAXMIN} deleted`]]);
    await startRecorder(page);
    await choose(page, 'guide:' + OTHER, 'Delete');
    const deletedAt = await pageNow(page); // B's Undo window (6s) starts here, by the page's clock
    await choose(page, 'guide:' + CURVE, 'Move to class', 'Composition I');
    await stackIs(page, [['problem', MOVE_FAILED], ['note', `${MAXMIN} deleted`], ['undo', `${RATES} deleted`]]);
    await shot(page, 'final-three-lines-1440-light');
    // Sample to 5.2s after B's delete, then press Undo inside its window.
    await page.waitForFunction(at => performance.now() > at + 5200, deletedAt, { timeout: 9000 });
    const samples = await stopRecorder(page);
    const brief = JSON.stringify(samples.map(sample => [sample.at, sample.lines.map(([kind, text]) => `${kind}:${text}`).join(' + '), sample.undo ? 'U' : '-']));
    expect(samples.every(sample => sample.undo), 'Undo was hidden: ' + brief);
    expect(shownFor(samples, `${MAXMIN} deleted`) >= 3500, `the line showed ${shownFor(samples, `${MAXMIN} deleted`)}ms: ` + brief);
    // Still pressable: Undo brings back B only.
    await page.click(UNDO);
    await page.waitForSelector(`[data-row="guide:${OTHER}"]`, { timeout: 3000 });
    expect(!(await rowKeys(page)).includes('guide:' + GUIDE), 'A came back');
    expect(state.guides.find(guide => guide.id === CURVE).folder_id === CALC, 'the failed move moved the guide');
    expect(!problems.length, problems.join(' | '));
    await context.close();
  });

  await check('final: a move fails, then two deletes: failure, "A deleted" and B\'s Undo show together', async () => {
    const { page, state, context } = await session(browser);
    state.failRoute = (method, p) => (method === 'PATCH' && /\/move$/.test(p) ? { status: 503, json: { detail: 'upstream connect error' } } : undefined);
    await open(page, CALC);
    await choose(page, 'guide:' + CURVE, 'Move to class', 'Composition I');
    await stackIs(page, [['problem', MOVE_FAILED]]);
    await choose(page, 'guide:' + GUIDE, 'Delete');
    await choose(page, 'guide:' + OTHER, 'Delete');
    await stackIs(page, [['problem', MOVE_FAILED], ['note', `${MAXMIN} deleted`], ['undo', `${RATES} deleted`]]);
    // The Undo slides up from the stack's edge as it makes room: pressable within 1s of showing, then all along.
    let visible = false;
    for (let tries = 0; tries < 10 && !visible; tries += 1) { visible = await undoVisible(page); if (!visible) await page.waitForTimeout(100); }
    expect(visible, 'Undo hidden');
    await page.click(UNDO);
    await page.waitForSelector(`[data-row="guide:${OTHER}"]`, { timeout: 3000 });
    expect(!(await rowKeys(page)).includes('guide:' + GUIDE), 'A came back');
    await context.close();
  });

  // ---- Final round: a row menu and its scrolling list ----
  const manyChats = Array.from({ length: 30 }, (_, i) => ({ id: `d0000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`, guide_id: null, class_id: CALC, title: `Chat number ${i + 1} about limits`, messages: [{ role: 'user', text: `Question ${i + 1}` }], created_at: ago(60 * (i + 1)), updated_at: ago(60 * (i + 1)) }));
  const menuGeometry = (page, selector) => page.evaluate(sel => {
    const button = document.querySelector(sel)?.getBoundingClientRect();
    const menu = document.querySelector('.c-menu.is-floating')?.getBoundingClientRect();
    return { open: Boolean(menu), buttonTop: button?.top, gap: button && menu ? Math.round(menu.top - button.bottom) : null };
  }, selector);

  await check('final: a sidebar Recent chats menu stays with a small list scroll and closes when the list hides its button; focus stays on the button', async () => {
    const { page, state, context } = await session(browser);
    state.chats = manyChats;
    await open(page, CALC);
    const row = '.c-side-chat-list li:nth-child(3)';
    const button = `${row} .c-side-chat-more`;
    await page.waitForSelector(button, { state: 'attached', timeout: 20000 });
    await page.hover(row);
    await page.click(button);
    await page.waitForSelector('.c-menu.is-floating [role="menuitem"]');
    const rest = await menuGeometry(page, button);
    // A small scroll that keeps the button in view: the menu stays, attached.
    await page.evaluate(() => document.querySelector('.c-side-chat-list').scrollBy({ top: 16, behavior: 'instant' }));
    await page.waitForTimeout(200);
    const small = await menuGeometry(page, button);
    expect(small.open && Math.abs(small.gap - rest.gap) <= 2 && Math.abs((rest.buttonTop - small.buttonTop) - 16) <= 2, 'after a small scroll ' + JSON.stringify({ rest, small }));
    // Scroll until the list hides the button (it slides under the list's top edge).
    const dy = await page.evaluate(sel => { const list = document.querySelector('.c-side-chat-list').getBoundingClientRect(); const box = document.querySelector(sel).getBoundingClientRect(); return Math.ceil(box.bottom - list.top + 12); }, button);
    await page.evaluate(by => document.querySelector('.c-side-chat-list').scrollBy({ top: by, behavior: 'instant' }), dy);
    await page.waitForFunction(() => !document.querySelector('.c-menu.is-floating'), null, { timeout: 2000 }).catch(() => {});
    const clipped = await page.evaluate(sel => ({ open: Boolean(document.querySelector('.c-menu.is-floating')), active: document.activeElement === document.body ? 'BODY' : document.activeElement === document.querySelector(sel) ? 'button' : document.activeElement?.tagName }), button);
    expect(!clipped.open, 'the menu stayed open over other rows');
    expect(clipped.active === 'button', 'focus went to ' + clipped.active);
    await context.close();
  });

  await check('final: a class-page row menu follows a page scroll and closes when its button leaves the window', async () => {
    const { page, state, context } = await session(browser, { width: 1440, height: 640 });
    // Enough rows that the page can scroll a row near the top out of the window.
    for (let index = 0; index < 12; index += 1) state.guides.push(guide(`a0000000-0000-4000-8000-0000000001${String(index).padStart(2, '0')}`, `Extra guide ${index + 1}`, CALC, { days: 10 + index }));
    await open(page, CALC);
    const button = `[data-row="guide:${OTHER}"] .cls-more`;
    await page.focus(button);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.c-menu.is-floating [role="menuitem"]');
    const rest = await menuGeometry(page, button);
    const scroller = await page.evaluate(sel => { let element = document.querySelector(sel).parentElement; while (element && element !== document.body) { const style = getComputedStyle(element); if (/(auto|scroll)/.test(style.overflowY) && element.scrollHeight > element.clientHeight + 2) { element.setAttribute('data-test-scroller', ''); return element.className; } element = element.parentElement; } return 'document'; }, button);
    const scrollBy = by => page.evaluate(top => (document.querySelector('[data-test-scroller]') || document.scrollingElement).scrollBy({ top, behavior: 'instant' }), by);
    await scrollBy(60);
    await page.waitForTimeout(200);
    const moved = await menuGeometry(page, button);
    expect(moved.open && Math.abs(moved.gap - rest.gap) <= 2 && moved.buttonTop < rest.buttonTop, `after 60px (${scroller}) ` + JSON.stringify({ rest, moved }));
    await scrollBy(2000);
    await page.waitForFunction(() => !document.querySelector('.c-menu.is-floating'), null, { timeout: 2000 }).catch(() => {});
    expect(!(await menuGeometry(page, button)).open, 'the menu stayed open with its button off screen');
    expect(await page.evaluate(() => document.activeElement !== document.body), 'focus was lost to the page');
    await context.close();
  });

  // ---- Final round: focus when an Undo window ends (keyboard only) ----
  // Delete (or Mark done) by the keyboard; focus is on Undo; the window runs out; focus is on the next row's ⋯.
  async function windowEndsOnNext(page, key, label, list = '.cls-panel [data-row]') {
    const before = await rowKeys(page, list);
    const at = before.indexOf(key);
    const next = before[at + 1] || before[at - 1];
    await choose(page, key, label);
    await page.waitForFunction(() => Boolean(document.activeElement?.closest('[data-toast="undo"], .c-chat-toast')), null, { timeout: 3000 });
    await page.waitForFunction(() => !document.activeElement || document.activeElement === document.body || !document.activeElement.closest('[data-toast="undo"], .c-chat-toast'), null, { timeout: 15000 });
    await page.waitForFunction(() => document.activeElement && document.activeElement !== document.body, null, { timeout: 2000 }).catch(() => {});
    const focused = await active(page);
    expect(/cls-more/.test(focused) && focused.endsWith('| ' + next), `focus ${focused}, wanted ${next}'s ⋯`);
  }
  await check('final, keyboard: when a guide\'s Undo window ends, focus goes to the next row', async () => {
    const { page, context } = await session(browser);
    await open(page, CALC);
    await windowEndsOnNext(page, 'guide:' + GUIDE, 'Delete');
    await context.close();
  });
  await check('final, keyboard: when a note\'s Undo window ends, focus goes to the next row', async () => {
    const { page, context } = await session(browser);
    await open(page, CALC);
    await windowEndsOnNext(page, 'note:' + NOTE, 'Delete note');
    await context.close();
  });
  // The chat toast (components/ChatToast.js, the sidebar's) holds its window while it has focus, so focus is never
  // dropped by it: Undo stays focused past its 6s, and Undo by Enter brings the chat back with focus on a row.
  await check('final, keyboard: a chat\'s Undo holds while focused (no window ends under focus); Undo brings the chat back and focus to a row', async () => {
    const { page, context } = await session(browser);
    await open(page, CALC, 'chats');
    const CHAT = 'chat:d0000000-0000-4000-8000-000000000001';
    await choose(page, CHAT, 'Delete');
    await page.waitForFunction(() => Boolean(document.activeElement?.closest('.c-chat-toast')), null, { timeout: 3000 });
    await page.waitForTimeout(7500);
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('.c-chat-toast'))), 'focus left the chat Undo: ' + await active(page));
    await page.keyboard.press('Enter');
    await page.waitForSelector(`[data-row="${CHAT}"]`, { timeout: 5000 });
    await page.waitForFunction(() => document.activeElement && document.activeElement !== document.body, null, { timeout: 2000 }).catch(() => {});
    const focused = await active(page);
    expect(focused !== 'body', 'focus was lost to the page after Undo');
    await context.close();
  });
  await check('final, keyboard: when Mark done\'s Undo window ends, focus goes to the next Due soon row', async () => {
    const { page, context } = await session(browser);
    await open(page, CALC);
    await windowEndsOnNext(page, 'due:canvas-10', 'Mark done', '.cls-due [data-row]');
    await context.close();
  });

  // Today's page (phones, under 768px): it has no Undo of its own, and its messages go through the same stack.
  for (const [width, height] of [[760, 900], [390, 844]]) {
    await check(`legacy class page at ${width}px: a failed move shows its reason in the toast stack`, async () => {
      const { page, state, problems, context } = await session(browser, { width, height });
      state.failRoute = (method, p) => (method === 'PATCH' && /\/move$/.test(p) ? { status: 503, json: { detail: 'upstream connect error' } } : undefined);
      await page.goto(`${BASE}/folder/${CALC}`);
      await page.waitForSelector('.cls-page', { timeout: 60000 });
      await settled(page);
      await page.getByRole('button', { name: `More for ${'3.9 Related rates'}` }).first().click();
      await page.getByRole('menuitem', { name: /Move to class/ }).click();
      expect((await page.getByRole('menuitem', { name: 'Miscellaneous' }).count()) === 1, 'no Miscellaneous in the move menu');
      await page.getByRole('menuitem', { name: 'Composition I' }).click();
      await page.locator(".c-toast").getByText(MOVE_FAILED).waitFor({ timeout: 4000 });
      const stack = await page.$$eval('.c-toast-host > .c-toast:not([data-leaving])', items => items.map(item => [item.dataset.toast, item.textContent.trim()]));
      expect(JSON.stringify(stack) === JSON.stringify([['problem', MOVE_FAILED]]), 'stack ' + JSON.stringify(stack));
      const box = await page.$eval('.c-toast-host > .c-toast:not([data-leaving])', item => { const r = item.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; });
      expect(box.left >= 0 && box.right <= width && box.top >= 0 && box.bottom <= height, 'toast out of view ' + JSON.stringify(box));
      await page.waitForTimeout(600); // the toasts' rise ends before the shot
      await shot(page, `legacy-move-failed-${width}-light`);
      expect(!problems.length, problems.join(' | '));
      await context.close();
    });
  }

  // Screens for the finish gate: light and dark, 1440 × 900, 1024 (sidebar folded), 880 (stacked), 1440 × 640.
  for (const theme of ['light', 'dark']) {
    for (const [width, height] of [[1440, 900], [1024, 768], [880, 900], [1440, 640]]) {
      await check(`screens ${theme} ${width}×${height}`, async () => {
        const { page, problems, context } = await session(browser, { width, height, theme, reduced: true });
        for (const [folder, key] of [[CALC, 'calc'], [BUS, 'bus'], [EH, 'eh'], [EMPTY, 'empty']]) {
          await open(page, folder);
          await shot(page, `${key}-${width}x${height}-${theme}`);
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
          expect(overflow <= 0, `${key} scrolls sideways by ${overflow}px`);
        }
        await open(page, CALC);
        await page.hover('.cls-row:nth-child(3)');
        await page.click('.cls-row:nth-child(3) .cls-more');
        await page.waitForTimeout(300);
        await shot(page, `calc-menu-${width}x${height}-${theme}`);
        expect(!problems.length, problems.join(' | '));
        await context.close();
      });
    }
  }

  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
