// Cordia's cursor (docs/redesign/AGENT-CURSOR.md, TU4a) in a real browser against `next start` and the mock API.
// Never calls a model: every Tutor reply is the mock's (state.chatReply).
//   npm run build --prefix web && npx --prefix web next start web -p 3141
//   BASE=http://localhost:3141 node tests/qa/cursor-check.cjs        ONLY=regex runs some checks
//   SHOTS=dir saves the contact sheets, the flow recording and the numbers (contrast.json, trace.json).
//   THROTTLE=4 slows the page's CPU 4x (Chrome's own emulation), to see how the timing holds on a busy machine.
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');
const { blockLive } = require('./no-live.cjs');

const BASE = process.env.BASE || 'http://localhost:3141';
const SHOTS = process.env.SHOTS || '';
const C = 'f0000000-0000-4000-8000-000000000001';
const G = 'a0000000-0000-4000-8000-000000000001'; // in class C
const G2 = 'a0000000-0000-4000-8000-000000000002'; // in no class
const GONE = 'a0000000-0000-4000-8000-0000000000ff'; // not in the library: its row never appears
const results = [];
const numbers = {};
const expect = (condition, message) => { if (!condition) throw new Error(message); };

async function check(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 4).join(' | ').slice(0, 600)}`); }
}

const pane = tool => ({ tool, guide_id: G, title: 'Pledge Test', class_id: C });
function reply(body) {
  const q = String(body.question || '').toLowerCase();
  if (q.includes('learn')) return { answer: 'Opening Learn for Pledge Test.', action: 'navigate', link: { href: `/learn/${G}`, label: 'Learn for Pledge Test' }, pane: pane('learn'), guide: { id: G, title: 'Pledge Test', folder_id: C } };
  if (q.includes('quiz')) return { answer: 'Opening Quiz for Pledge Test.', action: 'navigate', link: { href: `/quiz/${G}`, label: 'Pledge Test' }, pane: pane('quiz') };
  if (q.includes('cards')) return { answer: 'Opening Flashcards for Pledge Test.', action: 'navigate', link: { href: `/flashcards/study?guideId=${G}`, label: 'Pledge Test' }, pane: pane('flashcards') };
  if (q.includes('class')) return { answer: 'Opening Biology 101.', action: 'navigate', link: { href: `/folder/${C}`, label: 'Biology 101' } };
  if (q.includes('week')) return { answer: 'Opening Plan my week.', action: 'navigate', link: { href: '/week', label: 'Plan my week' }, pane: { tool: 'week' } };
  if (q.includes('dashboard')) return { answer: 'Opening Today.', action: 'navigate', link: { href: '/dashboard', label: 'Today' } };
  if (q.includes('cell')) return { answer: 'Opening Cell Biology Basics.', action: 'navigate', link: { href: `/guide/${G2}`, label: 'Cell Biology Basics' }, pane: { tool: 'outline', guide_id: G2, title: 'Cell Biology Basics', class_id: null } };
  if (q.includes('lost')) return { answer: 'Opening Learn.', action: 'navigate', link: { href: `/learn/${GONE}`, label: 'Learn' }, pane: { tool: 'learn', guide_id: GONE, title: 'Lost', class_id: null } };
  return { answer: 'Here is an answer.' };
}

// Every event the page sees on a registered element: the cursor's own (untrusted) and the student's.
function recorder() {
  window.__events = [];
  for (const type of ['pointerover', 'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
    document.addEventListener(type, event => {
      const el = event.target instanceof Element ? event.target : null;
      if (!el) return;
      const entry = { type, trusted: event.isTrusted, id: el.getAttribute('data-agent-target'), wait: el.getAttribute('data-agent-wait'), tag: el.tagName, t: performance.now(), active: document.activeElement?.tagName };
      window.__events.push(entry);
      // After each of the cursor's clicks: did it take focus, does it show a keyboard ring?
      if (type === 'click' && !event.isTrusted) {
        const style = getComputedStyle(el);
        entry.focused = document.activeElement === el;
        entry.focusVisible = el.matches(':focus-visible');
        entry.outline = style.outlineStyle === 'none' || parseFloat(style.outlineWidth) === 0 ? 'none' : `${style.outlineStyle} ${style.outlineWidth}`;
      }
    }, true);
  }
  // The cursor's misses (its own event) and every caption it showed, in order (TU4a-fix8: a walk must never say "Went straight there").
  window.__misses = [];
  window.__captions = [];
  window.addEventListener('cordia:cursor-miss', event => window.__misses.push(event.detail));
  new MutationObserver(() => {
    const text = document.querySelector('.agent-cursor-caption')?.getAttribute('data-text');
    if (text && window.__captions[window.__captions.length - 1] !== text) window.__captions.push(text);
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-text'] });
  window.__frames = [];
  const tick = now => { window.__frames.push(now); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
}

async function session(browser, { width = 1440, height = 900, reduced = false, theme = 'light', shell = true, prefs = null, touch = false, video = '', scale = 1, firstRun = false, mobile = null, setup = null, local = null } = {}) {
  const context = await browser.newContext({
    viewport: { width, height }, deviceScaleFactor: scale, reducedMotion: reduced ? 'reduce' : 'no-preference', colorScheme: theme, hasTouch: touch, isMobile: mobile === null ? touch : mobile,
    ...(video ? { recordVideo: { dir: video, size: { width, height } } } : {}),
  });
  const state = createState(true);
  state.newShell = shell;
  state.chatReply = reply;
  if (setup) setup(state);
  state.meta = { cordia: { v: 1, at: Date.now(), used: firstRun ? [] : ['agent-cursor'], done: [], tips: [], prefs: prefs ? { cursor: prefs } : {}, wt: null } };
  await install(context, state);
  await context.addInitScript(recorder);
  const page = await context.newPage();
  if (process.env.THROTTLE && browser.browserType().name() === 'chromium') await (await context.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.THROTTLE) });
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  page.on('console', message => { if (message.text().includes('[cordia-cursor] missed')) problems.push('miss: ' + message.text()); });
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, look, on, extra]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r');
    localStorage.setItem('theme', look); localStorage.setItem('cordiaShell', JSON.stringify({ user, on }));
    sessionStorage.setItem('cordiaCursorTest', '1');
    for (const [key, value] of Object.entries(extra || {})) localStorage.setItem(key, value);
  }, [TOKEN, USER, theme, shell, local]);
  return { context, page, state, problems };
}

const pathname = page => page.evaluate(() => location.pathname);
const clicked = page => page.evaluate(() => window.__events.filter(e => e.type === 'click' && !e.trusted).map(e => e.id));
async function idle(page, ms = 20000) {
  await page.waitForFunction(() => window.cordiaCursor && !window.cordiaCursor.state().running, null, { timeout: ms });
}
async function started(page) { await page.waitForFunction(() => window.cordiaCursor?.state().running, null, { timeout: 20000 }); }

// Ask the Tutor: on the chat home its composer, elsewhere the Tutor drawer.
// send: 'enter' (a key), 'tap' (touch on Send) or 'click' (a pointer on Send).
async function ask(page, text, { send = 'enter' } = {}) {
  const own = page.locator('textarea.composer-box:not(#cordia-prompt *)');
  const home = await own.count();
  let box;
  if (home) box = own.first();
  else {
    const drawer = page.locator('#cordia-prompt textarea');
    if (!(await drawer.isVisible().catch(() => false))) await page.evaluate(() => window.dispatchEvent(new Event('cordia:tutor-toggle')));
    await drawer.waitFor({ state: 'visible', timeout: 10000 });
    box = drawer;
  }
  if (send === 'tap') await box.tap(); else await box.click();
  await box.fill(text);
  if (send === 'enter') { await box.press('Enter'); return; }
  const button = home ? page.locator('.composer-send').first() : page.locator('#cordia-prompt .cordia-tutor-send');
  if (send === 'tap') await button.tap(); else await button.click();
}

async function open(page, url) {
  await page.goto(BASE + url);
  await page.waitForFunction(() => Boolean(window.cordiaCursor), null, { timeout: 60000 });
  await page.waitForTimeout(1200);
  await page.evaluate(() => { window.__events = []; });
}

// A flow: from a page, the Tutor's reply, the real elements clicked in order, and where it ended.
async function flow(browser, { start, question, ids, end, ...options }) {
  const { context, page, problems } = await session(browser, options);
  try {
    await open(page, start);
    await ask(page, question);
    await started(page);
    await idle(page);
    const got = await clicked(page);
    expect(JSON.stringify(got) === JSON.stringify(ids), `clicked ${JSON.stringify(got)}, wanted ${JSON.stringify(ids)}`);
    // Each click came with its press on the same real element, and nothing point-only was touched.
    const events = await page.evaluate(() => window.__events.filter(e => !e.trusted));
    for (const id of ids) expect(['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].every(type => events.some(e => e.id === id && e.type === type)), `${id}: a full press`);
    expect(!events.some(e => e.wait), 'an event on a point-only control');
    if (end) await page.waitForFunction(want => location.pathname === want, end, { timeout: 5000 }).catch(async () => { throw new Error('ended at ' + await pathname(page)); });
    // Round 5 (Jude): never a chat tool card or the pane: the real page, every time.
    expect(!events.some(e => /^(pane\.|tool-card|chat\.card|toolpane\.)/.test(e.id || '')), 'the cursor touched a chat card or the pane');
    expect(!(await page.evaluate(() => Boolean(document.querySelector('.tool-pane-slot')))), 'a tool pane opened');
    expect(!problems.some(p => p.startsWith('miss')), problems.join(' | '));
    return { page, context };
  } finally { if (!options.keep) await context.close(); }
}


// ---- TU4a-fix8: every step of every walk is clicked, on a realistic account on a slow API ----
// Jude, 2026-12-11: the cursor clicked the first one or two steps, then went straight to the target. The account that
// shows it: more classes than the sidebar lists (it shows five, by course code), a class with a dozen guides, and an
// API that takes a second or two to answer. Music 101 sorts sixth, so it is in Library only.
const CLASS_IDS = Array.from({ length: 7 }, (_, i) => `f0000000-0000-4000-8000-00000000000${i + 1}`);
const MUSIC = CLASS_IDS[5];
const ANTHRO = CLASS_IDS[1];
const MUSIC_TITLES = ['Music 101: Rhythm, Meter and Tempo', 'Music 101: Intervals and Scales', 'Music 101: Triads and Seventh Chords', 'Music 101: Major and Minor Keys', 'Music 101: Cadences and Phrase Structure',
  'Music 101: Reading Treble and Bass Clef', 'Music 101: Dynamics and Articulation', 'Music 101: Form, Binary and Ternary', 'Music 101: Baroque to Classical Listening List', 'Music 101: Midterm Review', 'Music 101: Ear Training Drills', 'Music 101: Final Exam Review'];
const MG = i => `a0000000-0000-4000-8000-0000000002${String(i + 1).padStart(2, '0')}`;
const MUSIC_GUIDE = MG(7); // the eighth: far down the class's list
const slowApi = (method, route) => (/^\/guides\/[^/?]+$/.test(route) ? 700 : route === '/calendar/coursework' ? 1500 : route === '/calendar/connection' ? 1200 : 350);
function realAccount(state, { latency = slowApi } = {}) {
  const names = ['Biology 101', 'Anthropology 101', 'Art 110', 'Chemistry 201', 'English 102', 'Music 101', 'Psychology 200'];
  state.folders = CLASS_IDS.map((id, i) => ({ id, name: names[i] }));
  const base = state.guides[0];
  const mine = MUSIC_TITLES.map((title, i) => ({ ...base, id: MG(i), title, folder_id: MUSIC, created_at: new Date(Date.now() - 86400000 * (i + 1)).toISOString(), read_progress: 0 }));
  const anthro = ['Fieldwork Methods', 'Kinship Systems'].map((title, i) => ({ ...base, id: `a0000000-0000-4000-8000-0000000003${String(i + 1).padStart(2, '0')}`, title, folder_id: ANTHRO }));
  state.guides = [...state.guides, ...mine, ...anthro];
  state.latency = latency;
}
const ANTHRO_GUIDE = 'a0000000-0000-4000-8000-000000000301';
const TOOL_HREF = { learn: id => `/learn/${id}`, quiz: id => `/quiz/${id}`, flashcards: id => `/flashcards/study?guideId=${id}`, practice: id => `/practice/${id}` };
// Every destination the resolver (lib/agentPaths.mjs) has a path for: each study tool on a guide in a sidebar class, in a class
// only Library lists, and in no class; each guide's page; each class; each page; Record lecture.
function everyDestination() {
  const list = [];
  for (const [where, guideId, classId] of [['a sidebar class', G, C], ['a second sidebar class', ANTHRO_GUIDE, ANTHRO], ['a class beyond the sidebar', MUSIC_GUIDE, MUSIC], ['no class', G2, '']]) {
    for (const tool of ['learn', 'flashcards', 'quiz', 'practice']) list.push({ label: `${tool} on a guide in ${where}`, destination: { kind: 'tool', tool, guideId, classId, href: TOOL_HREF[tool](guideId) }, href: TOOL_HREF[tool](guideId), end: TOOL_HREF[tool](guideId).split('?')[0] });
    list.push({ label: `the page of a guide in ${where}`, destination: { kind: 'guide', guideId, classId, href: `/guide/${guideId}` }, href: `/guide/${guideId}`, end: `/guide/${guideId}` });
  }
  for (const [where, id] of [['a sidebar class', C], ['a class beyond the sidebar', MUSIC]]) list.push({ label: `${where}`, destination: { kind: 'class', classId: id, href: `/folder/${id}` }, href: `/folder/${id}`, end: `/folder/${id}` });
  for (const page of ['library', 'calendar', 'progress', 'dashboard', 'assistant']) list.push({ label: `the ${page} page`, destination: { kind: 'page', page, href: '/' + page }, href: '/' + page, end: '/' + page, start: page === 'progress' ? '/calendar' : '/progress' });
  list.push({ label: 'the planner on Today', destination: { kind: 'page', page: 'week', href: '/dashboard?plan=week' }, href: '/dashboard?plan=week', end: '/dashboard', start: '/progress' });
  list.push({ label: 'Record lecture', destination: { kind: 'record' }, href: '', end: null });
  return list;
}
let resolver = null;
async function agentPaths() { resolver ||= await import(require('url').pathToFileURL(path.join(process.env.WEB_LIB || path.join(__dirname, '../../web/lib'), 'agentPaths.mjs')).href); return resolver; }
// The page's own state for the resolver (what lib/agentCursor.js readState reads).
const pageState = page => page.evaluate(() => ({
  pathname: window.next.router.pathname, query: window.next.router.query,
  layout: window.matchMedia('(max-width: 767px)').matches ? 'phone' : document.documentElement.getAttribute('data-shell') === 'new' && document.querySelector('[data-agent-target="sidebar.more"]') ? 'shell' : 'legacy',
  sidebarClassIds: [...document.querySelectorAll('[data-agent-target^="sidebar.class:"]')].map(el => el.getAttribute('data-agent-target').slice('sidebar.class:'.length)),
  folded: false, paneHost: false, tutorOpen: false,
  phoneMenu: [...document.querySelectorAll('[data-agent-target="phone.menu"]')].some(el => el.getClientRects().length > 0),
}));
// Walk one destination from a page and say what happened: the ids it clicked, in order, its misses and its captions.
async function walkOne(page, entry, start) {
  const { resolvePath } = await agentPaths();
  await open(page, entry.start || start);
  await page.evaluate(() => { window.__misses = []; window.__captions = []; });
  const plan = resolvePath(entry.destination, await pageState(page));
  const result = await Promise.race([
    page.evaluate(([destination, href]) => window.cordiaCursor.walk(destination, href), [entry.destination, entry.href]),
    new Promise(resolve => setTimeout(() => resolve({ status: 'timeout' }), 120000)),
  ]);
  await page.waitForTimeout(300);
  const now = await page.evaluate(() => ({ clicked: window.__events.filter(e => e.type === 'click' && !e.trusted).map(e => e.id), misses: window.__misses, captions: window.__captions, at: location.pathname }));
  return { label: entry.label, wanted: plan.steps.map(step => step.target), direct: plan.direct, status: result?.status, ...now, end: entry.end };
}
// The closed places a walk may open on the way (a real click each, a step of the walk): Library's Miscellaneous card and group fold.
const REVEALS = new Set(['library.misc', 'library.class-toggle:none']);
// A walk fails on any skipped step: it clicked exactly the resolver's steps in order (plus any closed place it had to
// open), nothing missed, never "Went straight there".
function walkProblem(r, { expectReveal = false } = {}) {
  if (r.direct) return '';
  const core = r.clicked.filter(id => !REVEALS.has(id));
  if (JSON.stringify(core) !== JSON.stringify(r.wanted)) return `clicked ${JSON.stringify(r.clicked)}, wanted ${JSON.stringify(r.wanted)}${r.misses.length ? ', missed ' + JSON.stringify(r.misses) : ''}`;
  if (r.misses.length) return 'missed ' + JSON.stringify(r.misses);
  if (r.captions.includes('Went straight there')) return 'said "Went straight there"';
  if (r.status !== 'done') return 'status ' + r.status;
  if (r.end && r.at !== r.end) return `ended at ${r.at}, wanted ${r.end}`;
  if (expectReveal && !r.clicked.some(id => REVEALS.has(id))) return 'the closed place was never opened with a click: ' + JSON.stringify(r.clicked);
  return '';
}
async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  const learnPath = [`sidebar.class:${C}`, 'class.tab.guides', `guide.row:${G}`, 'guide.tab.learn'];

  // ---- 10 flows ----
  await check('flow 1: Open Learn from Progress walks sidebar class, Guides tab, the guide\'s row, Learn', () => flow(browser, { start: '/progress', question: 'open learn on pledge test', ids: learnPath, end: `/learn/${G}` }));
  await check('flow 2 (round 5): in a chat, a Quiz reply walks the real navigation to Quiz: sidebar class, Guides tab, the guide\'s row, the guide\'s Quiz tab (never the tool card or a pane)', () => flow(browser, { start: '/home', question: 'quiz me on pledge test', ids: [`sidebar.class:${C}`, 'class.tab.guides', `guide.row:${G}`, 'guide.tab.quiz'], end: `/quiz/${G}` }));
  await check('round 5: after a build, the walk also goes to the real page (Learn through the class), never the pane', () => flow(browser, { start: '/home', question: 'open learn on pledge test', ids: learnPath, end: `/learn/${G}` }));
  await check('round 5 desktop: the chat is kept: one Back from the tool the cursor opened returns to the chat, with its messages', async () => {
    const { page, context } = await flow(browser, { start: '/home', question: 'quiz me on pledge test', ids: [`sidebar.class:${C}`, 'class.tab.guides', `guide.row:${G}`, 'guide.tab.quiz'], end: `/quiz/${G}`, keep: true });
    try {
      const chatPath = await page.evaluate(() => [...document.querySelectorAll('a[href^="/chat/"]')].map(a => a.getAttribute('href'))[0] || '');
      await page.waitForTimeout(400);
      await page.goBack();
      await page.waitForFunction(() => /^\/(chat\/|home)/.test(location.pathname), null, { timeout: 10000 });
      await page.waitForFunction(() => [...document.querySelectorAll('.cordia-tutor-message')].some(m => /quiz me on pledge test/i.test(m.textContent)), null, { timeout: 10000 });
      const back = await page.evaluate(() => ({ path: location.pathname, messages: [...document.querySelectorAll('.cordia-tutor-message')].map(m => m.textContent.trim().slice(0, 60)) }));
      // The student's own Back on the next page is the browser's again (used once).
      numbers.keptChatDesktop = { chatPath, back };
      expect(back.messages.length >= 2, JSON.stringify(back));
      // The sidebar's Recent chats also has it (two clicks while the sidebar is folded on a tool's page).
    } finally { await context.close(); }
  });
  await check('round 5: with the cursor off, a Quiz reply in a chat opens the real Quiz page (not the pane)', async () => {
    const { context, page } = await session(browser, { prefs: { show: false, speed: 'normal', sound: true, captions: true } });
    try {
      await open(page, '/home');
      await ask(page, 'quiz me on pledge test');
      await page.waitForFunction(want => location.pathname === want, `/quiz/${G}`, { timeout: 20000 });
      expect(!(await page.evaluate(() => Boolean(document.querySelector('.tool-pane-slot')))), 'a tool pane opened');
      expect((await clicked(page)).length === 0, 'the cursor clicked with the cursor off');
    } finally { await context.close(); }
  });
  await check('flow 3: in a chat, "open my class" goes through the sidebar', () => flow(browser, { start: '/home', question: 'open my class', ids: [`sidebar.class:${C}`], end: `/folder/${C}` }));
  await check('flow 4: Plan my week from Calendar, through Today', () => flow(browser, { start: '/calendar', question: 'plan my week', ids: ['sidebar.dashboard', 'today.plan'], end: '/dashboard' }));
  await check('flow 5: Flashcards from the guide page, its own tab', () => flow(browser, { start: `/guide/${G}`, question: 'open cards', ids: ['guide.tab.flashcards'], end: '/flashcards/study' }));
  await check('flow 6: Quiz from Learn on the same guide (folded sidebar), the guide\'s tab', () => flow(browser, { start: `/learn/${G}`, question: 'open quiz', ids: ['guide.tab.quiz'], end: `/quiz/${G}` }));
  await check('flow 7: Today from Progress, through the sidebar', () => flow(browser, { start: '/progress', question: 'open dashboard', ids: ['sidebar.dashboard'], end: '/dashboard' }));
  await check('flow 8: a guide in no class, through Library', () => flow(browser, { start: '/progress', question: 'open cell biology', ids: ['sidebar.library', `library.row:guide:${G2}`], end: `/guide/${G2}` }));
  await check('flow 9: Flashcards from Today: sidebar class, Guides tab, the guide\'s row, Flashcards', () => flow(browser, { start: '/dashboard', question: 'open cards', ids: [`sidebar.class:${C}`, 'class.tab.guides', `guide.row:${G}`, 'guide.tab.flashcards'], end: '/flashcards/study' }));
  await check('flow 10: today\'s navigation (switch off): a class through Library', () => flow(browser, { start: '/progress', question: 'open my class', ids: ['nav.library', `library.class:${C}`], end: `/folder/${C}`, shell: false }));
  await check('phone: a class through the menu, with the touch dot; the full-screen Tutor is closed first with its own Close (M1)', async () => {
    const { page, context } = await flow(browser, { start: '/progress', question: 'open my class', ids: ['tutor.close', 'phone.menu', `menu.class:${C}`], end: `/folder/${C}`, width: 390, height: 844, touch: true, keep: true });
    const hovers = await page.evaluate(() => window.__events.filter(e => !e.trusted && e.type === 'pointerover').length);
    const drawerOpen = await page.evaluate(() => document.querySelector('#cordia-prompt')?.getAttribute('aria-hidden') === 'false');
    await context.close();
    expect(hovers === 0, 'no hover on a phone');
    expect(!drawerOpen, 'the Tutor drawer is still over the page');
  });
  await check('phone: from a full-screen chat, through its own menu button', async () => {
    await flow(browser, { start: '/home', question: 'open my class', ids: ['phone.menu', `menu.class:${C}`], end: `/folder/${C}`, width: 390, height: 844, touch: true });
  });
  await check('phone: the top pill is one line, with Stop (L8)', async () => {
    const { context, page } = await session(browser, { width: 390, height: 844, touch: true });
    try {
      await open(page, '/progress');
      await page.evaluate(() => window.cordiaCursor.pose({ x: 200, y: 400, caption: 'Opening Library', touch: true, top: true }));
      const pill = page.locator('.agent-cursor-top');
      await pill.waitFor({ state: 'visible', timeout: 5000 });
      const box = await pill.boundingBox();
      const text = await pill.innerText();
      numbers.phoneTopPill = { height: Math.round(box.height), width: Math.round(box.width), text: text.replace(/\s+/g, ' ') };
      expect(box.height <= 46, `the pill is ${box.height}px tall`);
      expect(/Cordia is working/.test(text) && /Stop/.test(text) && !/Esc/.test(text), text);
    } finally { await context.close(); }
  });

  // ---- Round 3 (H1, M1, L1): the phone Tutor the cursor closed ----
  // The drawer messages as the student sees them (text of each), and the box's draft.
  const drawerChat = page => page.evaluate(() => ({
    messages: [...document.querySelectorAll('#cordia-prompt .cordia-tutor-message')].map(m => m.textContent.trim()),
    draft: document.querySelector('#cordia-prompt textarea')?.value ?? null,
  }));
  // Where the floating note is, and whether the student can see it.
  const floatingNote = page => page.evaluate(() => {
    const el = document.querySelector('.cordia-cursor-note.is-floating');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { text: el.textContent, onScreen: r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth,
      inert: Boolean(el.closest('[inert], [aria-hidden="true"]')), onTop: Boolean(hit && el.contains(hit)) };
  });
  const drawerClosed = page => page.evaluate(() => document.querySelector('#cordia-prompt')?.getAttribute('aria-hidden') === 'true');
  const phone = { width: 375, height: 812, touch: true };
  for (const [how, act] of [
    ['Stop', page => page.locator('.agent-cursor-top .agent-cursor-stop').tap()],
    ['a tap on the page', async page => { const box = await page.locator('h1').first().boundingBox(); await page.touchscreen.tap(box.x + 8, box.y + box.height / 2); }],
  ]) {
    await check(`H1 phone: ${how} after the cursor closed the Tutor floats the note on screen; reopening shows the note, the same chat and the same draft (M1)`, async () => {
      const { context, page, problems } = await session(browser, phone);
      try {
        await open(page, '/progress');
        await ask(page, 'open my class');
        await started(page);
        // The student starts their next message while the cursor works (typed, no key presses that would stop it).
        await page.locator('#cordia-prompt textarea').fill('and then quiz me');
        await page.waitForFunction(() => window.__events.some(e => !e.trusted && e.type === 'click' && e.id === 'tutor.close'), null, { timeout: 15000 });
        const before = await drawerChat(page);
        await page.waitForFunction(() => document.querySelector('#cordia-prompt')?.getAttribute('aria-hidden') === 'true', null, { timeout: 5000 });
        await page.waitForTimeout(120);
        await act(page);
        await idle(page);
        await page.waitForTimeout(600);
        const floating = await floatingNote(page);
        const closed = await drawerClosed(page);
        if (SHOTS && how === 'Stop') { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, 'phone-stop-note.png') }); }
        expect(closed, 'the drawer is open');
        expect(floating && /^Stopped while /.test(floating.text) && floating.onScreen && !floating.inert && floating.onTop, `note: ${JSON.stringify(floating)}`);
        // Reopen with the tab bar's own Tutor control when there is one, else the top bar's toggle.
        await page.evaluate(() => window.dispatchEvent(new Event('cordia:tutor-toggle')));
        await page.locator('#cordia-prompt textarea').waitFor({ state: 'visible', timeout: 5000 });
        await page.waitForTimeout(800);
        const after = await drawerChat(page);
        const inChat = await page.evaluate(() => { const el = document.querySelector('#cordia-prompt .cordia-cursor-note'); return el ? el.textContent : null; });
        const stillFloating = await floatingNote(page);
        numbers.phoneStop = { ...(numbers.phoneStop || {}), [how]: { floating, before, after, inChat, stillFloating: Boolean(stillFloating) } };
        expect(before.messages.length >= 2 && JSON.stringify(after.messages) === JSON.stringify(before.messages), `chat changed: ${JSON.stringify(before.messages)} -> ${JSON.stringify(after.messages)}`);
        expect(after.draft === 'and then quiz me', `draft: ${JSON.stringify(after.draft)}`);
        expect(inChat && /^Stopped while /.test(inChat), `note in the chat: ${inChat}`);
        expect(!stillFloating, 'the note floats over the open chat as well');
        expect(!problems.length, problems.join(' | '));
      } finally { await context.close(); }
    });
  }
  await check('H1 desktop: a stop with the Tutor closed floats the note; reopened, it is in the chat and no longer floats', async () => {
    const { context, page } = await session(browser);
    try {
      await open(page, '/progress');
      expect(await drawerClosed(page), 'the drawer starts open');
      // A walk with the Tutor closed (Dashboard, from the sidebar), stopped with Esc after its first click.
      await page.evaluate(() => { window.__w = window.cordiaCursor.walk({ kind: 'page', page: 'dashboard', href: '/dashboard' }, '/dashboard'); });
      await page.waitForFunction(() => window.__events.some(e => !e.trusted && e.type === 'click'), null, { timeout: 15000 });
      await page.keyboard.press('Escape');
      await idle(page);
      await page.waitForTimeout(600);
      expect(await drawerClosed(page), 'the drawer is open');
      const floating = await floatingNote(page);
      expect(floating && /^Stopped while /.test(floating.text) && floating.onScreen && floating.onTop, JSON.stringify(floating));
      await page.evaluate(() => window.dispatchEvent(new Event('cordia:tutor-toggle')));
      await page.locator('#cordia-prompt textarea').waitFor({ state: 'visible', timeout: 5000 });
      await page.waitForTimeout(800);
      const inChat = await page.evaluate(() => document.querySelector('#cordia-prompt .cordia-cursor-note')?.textContent || null);
      expect(inChat && /^Stopped while /.test(inChat), `note in the chat: ${inChat}`);
      expect(!(await floatingNote(page)), 'still floating over the open chat');
      numbers.desktopStop = { floating, inChat };
    } finally { await context.close(); }
  });
  await check('H1: the first-run line floats on a phone once the cursor has closed the Tutor', async () => {
    const { context, page } = await session(browser, { ...phone, firstRun: true });
    try {
      await open(page, '/progress');
      await ask(page, 'open my class');
      await started(page);
      const note = await page.evaluate(() => window.cordiaCursor.state().note);
      expect(note && note.kind === 'first', `no first-run line: ${JSON.stringify(note)}`);
      await page.waitForFunction(() => document.querySelector('#cordia-prompt')?.getAttribute('aria-hidden') === 'true', null, { timeout: 15000 });
      await page.waitForTimeout(600);
      const floating = await floatingNote(page);
      numbers.firstRunPhone = { floating };
      expect(floating && /That's me/.test(floating.text) && floating.onScreen && !floating.inert, JSON.stringify(floating));
    } finally { await context.close(); }
  });
  await check('round 5: the first-run line shows once per account: not under the second reply, not in a second session, and the account holds the flag', async () => {
    const { context, page, state } = await session(browser, { firstRun: true });
    try {
      await open(page, '/progress');
      await ask(page, 'open my class');
      await started(page);
      const first = await page.evaluate(() => window.cordiaCursor.state().note);
      expect(first?.kind === 'first', `first walk: ${JSON.stringify(first)}`);
      await idle(page);
      await page.waitForTimeout(1800); // the account save (1.5s)
      expect((state.meta?.cordia?.used || []).includes('agent-cursor'), 'the account flag was written');
      await ask(page, 'open dashboard');
      await started(page);
      const second = await page.evaluate(() => window.cordiaCursor.state().note);
      expect(!second || second.kind !== 'first', `second reply: ${JSON.stringify(second)}`);
      await idle(page);
      const lines = await page.evaluate(() => [...document.querySelectorAll('.cordia-cursor-note')].map(n => n.textContent));
      expect(!lines.some(text => /That's me/.test(text)), `still shown: ${JSON.stringify(lines)}`);
      // A second session on another device (fresh storage), the same account: the flag comes from the account.
      const other = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await install(other, state);
      await other.addInitScript(recorder);
      const page2 = await other.newPage();
      await page2.goto(BASE + '/login');
      await page2.evaluate(([token, user]) => { localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); sessionStorage.setItem('cordiaCursorTest', '1'); }, [TOKEN, USER]);
      await open(page2, '/progress');
      await ask(page2, 'open my class');
      await started(page2);
      const device2 = await page2.evaluate(() => window.cordiaCursor.state().note);
      await idle(page2);
      await other.close();
      numbers.firstRunOnce = { first, second, device2 };
      expect(!device2 || device2.kind !== 'first', `second device: ${JSON.stringify(device2)}`);
    } finally { await context.close(); }
  });
  await check('round 6: a stop during the pre-walk await (the account read slowed to 2.5s) opens nothing, clicks nothing, says so, and does not spend the first-run line (Esc, a click, a key)', async () => {
    const results = {};
    for (const how of ['Escape', 'click', 'key']) {
      const { context, page, state } = await session(browser, { firstRun: true });
      try {
        // The slow read is the one the page started when it loaded: held until the ask, then 2.5s. (Held from the page's
        // load it was already over by the ask on a busy machine, the account had answered, and the walk began at once.)
        let arm;
        const armed = new Promise(resolve => { arm = resolve; });
        await context.route(/supabase\.co\/auth\/v1\/user/, async route => { if (route.request().method() === 'GET') { await armed; await new Promise(resolve => setTimeout(resolve, 2500)); } return route.fallback(); });
        await open(page, '/progress');
        await page.evaluate(() => { window.__events = []; });
        arm();
        await ask(page, 'open my class');
        await page.waitForTimeout(400); // inside the 1.5s wait for the account
        const runningBefore = await page.evaluate(() => window.cordiaCursor.state().running);
        if (how === 'Escape') await page.keyboard.press('Escape');
        else if (how === 'click') await page.mouse.click(700, 500);
        else await page.keyboard.press('x');
        await page.waitForTimeout(4000);
        const end = await pathname(page);
        const clicks = await clicked(page);
        const note = await page.evaluate(() => window.cordiaCursor.state().note);
        results[how] = { runningBefore, end, clicks, note: note?.text || '', flag: (state.meta?.cordia?.used || []).includes('agent-cursor') };
        expect(!runningBefore, `${how}: the walk had not started yet`);
        expect(end === '/progress', `${how}: stayed on /progress, got ${end}`);
        expect(!clicks.length, `${how}: no cursor click (${clicks})`);
        expect(/Nothing was opened yet/.test(note?.text || ''), `${how}: note ${JSON.stringify(note)}`);
        expect(!results[how].flag, `${how}: the first-run line was not spent`);
      } finally { await context.close(); }
    }
    numbers.preWalkStop = results;
  });
  await check('L1 phone: after the walk focus is on the destination\'s own element (not BODY), no ring, and "Cordia: opened" is announced; reopened, the Tutor has the same chat and draft (M1)', async () => {
    const { context, page } = await session(browser, phone);
    try {
      await open(page, '/progress');
      await ask(page, 'open my class', { send: 'tap' }); // a phone student taps Send: a touch, so no ring
      await started(page);
      await page.locator('#cordia-prompt textarea').fill('and then quiz me');
      await page.waitForFunction(() => window.__events.some(e => !e.trusted && e.type === 'click' && e.id === 'tutor.close'), null, { timeout: 15000 });
      const before = await drawerChat(page);
      await idle(page);
      await page.waitForTimeout(600); // read when the reviewer's probe reads it: 600ms after the walk ends
      const got = await page.evaluate(() => {
        const a = document.activeElement;
        const style = a ? getComputedStyle(a) : null;
        return { active: a?.tagName, id: a?.getAttribute('data-agent-target') || a?.id || a?.className?.toString().slice(0, 60), focusVisible: a?.matches(':focus-visible'),
          outline: style && (style.outlineStyle === 'none' || parseFloat(style.outlineWidth) === 0) ? 'none' : style?.outlineStyle,
          live: document.querySelector('.agent-cursor-live')?.textContent, arrival: window.cordiaCursor.lastArrival() };
      });
      expect(got.active && got.active !== 'BODY', `focus on ${got.active}: ${JSON.stringify(got.arrival)}`);
      expect(got.outline === 'none', `ring: ${JSON.stringify(got)}`);
      expect(/^Cordia: opened /.test(got.live || ''), `live region: ${got.live}`);
      // M1 after the whole phone flow (on the class page): the Tutor reopens on the same chat and draft.
      await page.evaluate(() => window.dispatchEvent(new Event('cordia:tutor-toggle')));
      await page.locator('#cordia-prompt textarea').waitFor({ state: 'visible', timeout: 5000 });
      await page.waitForTimeout(800);
      const after = await drawerChat(page);
      numbers.phoneArrivalFocus = { ...got, reopened: { before, after } };
      expect(before.messages.length >= 2 && JSON.stringify(after.messages) === JSON.stringify(before.messages), `chat changed: ${JSON.stringify(before.messages)} -> ${JSON.stringify(after.messages)}`);
      expect(after.draft === 'and then quiz me', `draft: ${JSON.stringify(after.draft)}`);
    } finally { await context.close(); }
  });
  await check('L1 desktop: a field the student still holds keeps focus after the walk; the arrival is only announced', async () => {
    const { context, page } = await session(browser);
    try {
      await open(page, '/progress');
      await page.evaluate(() => window.dispatchEvent(new Event('cordia:tutor-toggle')));
      const box = page.locator('#cordia-prompt textarea');
      await box.waitFor({ state: 'visible', timeout: 10000 });
      await box.click();
      await box.fill('a draft the student is writing');
      // Calendar keeps the Tutor drawer (a class page in the new shell has its own Tutor, so the drawer's box goes).
      await page.evaluate(() => window.cordiaCursor.walk({ kind: 'page', page: 'calendar', href: '/calendar' }, '/calendar'));
      await page.waitForFunction(() => window.cordiaCursor.lastArrival?.(), null, { timeout: 5000 });
      const got = await page.evaluate(() => ({ active: document.activeElement?.tagName, inDrawer: Boolean(document.activeElement?.closest('#cordia-prompt')), value: document.activeElement?.value, live: document.querySelector('.agent-cursor-live')?.textContent, arrival: window.cordiaCursor.lastArrival() }));
      numbers.desktopArrivalFocus = got;
      expect(got.active === 'TEXTAREA' && got.inDrawer && got.arrival.focused === 'kept', JSON.stringify(got));
      expect(/^Cordia: opened /.test(got.live || ''), `live region: ${got.live}`);
    } finally { await context.close(); }
  });
  // ---- Round 4 ----
  // M-a: every way a phone student gets back to the Tutor after the cursor closed it shows the same chat and draft.
  const tutorPageChat = page => page.evaluate(() => ({
    messages: [...document.querySelectorAll('.cordia-tutor-message')].filter(m => !m.closest('#cordia-prompt')).map(m => m.textContent.trim()),
    draft: [...document.querySelectorAll('textarea')].find(t => !t.closest('#cordia-prompt'))?.value ?? null,
  }));
  for (const [how, arrived, back] of [
    ['the Tutor bubble', page => page.waitForFunction(() => location.pathname.startsWith('/chat/'), null, { timeout: 15000 }), async page => { await page.goBack(); await page.waitForTimeout(800); await page.locator('.c-cordia-btn').tap(); }],
    ['/tutor opened directly', page => page.waitForFunction(() => location.pathname === '/tutor', null, { timeout: 15000 }), async page => { await page.goto(BASE + '/tutor'); }],
  ]) {
    await check(`M-a phone: after the cursor closed the Tutor, ${how} shows the same chat and the draft`, async () => {
      const { context, page, problems } = await session(browser, phone);
      try {
        await open(page, '/progress');
        await ask(page, 'open my class', { send: 'tap' });
        await started(page);
        await page.locator('#cordia-prompt textarea').fill('and then quiz me');
        await page.waitForFunction(() => window.__events.some(e => !e.trusted && e.type === 'click' && e.id === 'tutor.close'), null, { timeout: 15000 });
        const before = await drawerChat(page);
        await idle(page);
        await page.waitForTimeout(600);
        await back(page);
        await arrived(page);
        await page.waitForFunction(() => document.querySelectorAll('.cordia-tutor-message').length > 0, null, { timeout: 15000 }).catch(() => {});
        await page.waitForTimeout(1500);
        const after = await tutorPageChat(page);
        if (SHOTS && how === 'the Tutor bubble') { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, 'phone-tutor-return.png') }); }
        numbers.tutorReturn = { ...(numbers.tutorReturn || {}), [how]: { before, after } };
        expect(before.messages.length >= 2 && JSON.stringify(after.messages) === JSON.stringify(before.messages), `chat: ${JSON.stringify(before.messages)} -> ${JSON.stringify(after.messages)}`);
        expect(after.draft === 'and then quiz me', `draft: ${JSON.stringify(after.draft)}`);
        expect(!problems.length, problems.join(' | '));
      } finally { await context.close(); }
    });
  }
  await check('M-a phone: the student\'s own close (a real tap on Close) still starts fresh: the bubble then opens a new chat', async () => {
    const { context, page } = await session(browser, phone);
    try {
      await open(page, '/progress');
      await ask(page, 'open my class', { send: 'tap' });
      await started(page);
      await page.waitForFunction(() => window.__events.some(e => !e.trusted && e.type === 'click' && e.id === 'tutor.close'), null, { timeout: 15000 });
      await idle(page);
      await page.waitForTimeout(600);
      // The student opens the Tutor again (the kept chat) and closes it themselves with a real tap.
      await page.evaluate(() => window.dispatchEvent(new Event('cordia:tutor-toggle')));
      await page.locator('#cordia-prompt [aria-label="Close Tutor"]').waitFor({ state: 'visible', timeout: 5000 });
      await page.waitForTimeout(500);
      await page.locator('#cordia-prompt [aria-label="Close Tutor"]').tap();
      await page.waitForTimeout(600);
      const flags = await page.evaluate(() => ({ kept: sessionStorage.getItem('cordiaTutorKept'), keep: sessionStorage.getItem('cordiaTutorKeep'), draft: sessionStorage.getItem('cordiaTutorDraft') }));
      numbers.ownClose = flags;
      expect(!flags.kept && !flags.keep && !flags.draft, JSON.stringify(flags));
    } finally { await context.close(); }
  });
  // L-a and L-c: a walk ends with focus on the page's heading, so a screen reader starts there. A title is not a control, so
  // it draws no ring, however the walk was started (styles/system.css). Chromium and WebKit.
  for (const engine of ['chromium', 'webkit']) {
    for (const how of ['keyboard', 'pointer']) {
      await check(`L-a/L-c ${engine}: a walk started with the ${how} lands on the page heading, with no ring`, async () => {
        const pw = require(path.join(__dirname, '../../node_modules/playwright'));
        const own = engine === 'chromium' ? null : await pw.webkit.launch();
        const { context, page } = await session(own || browser);
        try {
          await open(page, '/progress');
          const send = how === 'keyboard' ? 'enter' : 'click';
          if (how === 'keyboard') {
            // Into the Tutor's box with the keyboard only: open it, Tab to the box, type, Enter.
            await page.evaluate(() => window.dispatchEvent(new Event('cordia:tutor-toggle')));
            const box = page.locator('#cordia-prompt textarea');
            await box.waitFor({ state: 'visible', timeout: 10000 });
            await box.focus();
            await page.keyboard.type('open my class');
            await page.keyboard.press('Enter');
          } else await ask(page, 'open my class', { send });
          await started(page);
          await idle(page);
          await page.waitForFunction(() => window.cordiaCursor.lastArrival?.(), null, { timeout: 10000 });
          await page.waitForTimeout(300);
          const got = await page.evaluate(() => {
            const a = document.activeElement; const st = a ? getComputedStyle(a) : null;
            return { tag: a?.tagName, text: a?.textContent?.trim().slice(0, 40), focusVisible: a?.matches(':focus-visible'), outline: st && (st.outlineStyle === 'none' || parseFloat(st.outlineWidth) === 0) ? 'none' : `${st?.outlineStyle} ${st?.outlineWidth}`, quiet: document.documentElement.hasAttribute('data-cursor-focus'), arrival: window.cordiaCursor.lastArrival?.(), live: document.querySelector('.agent-cursor-live')?.textContent };
          });
          numbers.arrivalFocus = { ...(numbers.arrivalFocus || {}), [`${engine}:${how}`]: got };
          expect(got.tag === 'H1' && got.arrival?.focused === 'heading', `not on the heading: ${JSON.stringify(got)}`);
          expect(/^Cordia: opened /.test(got.live || ''), `live: ${got.live}`);
          expect(got.outline === 'none', `a ring on the title: ${JSON.stringify(got)}`);
          // The next Tab from there must show its ring after a keyboard walk: only a pointer's walk quiets it.
          if (how === 'keyboard') expect(!got.quiet, `focus rings are off after a keyboard walk: ${JSON.stringify(got)}`);
          else expect(!got.focusVisible, `a pointer walk left keyboard focus: ${JSON.stringify(got)}`);
        } finally { await context.close(); if (own) await own.close(); }
      });
    }
  }
  // Round 6, L-3: a touch laptop (a touch screen and a trackpad): a tap into the box, then typing and Enter on the real
  // keyboard ends as a keyboard walk does: on the title, with focus rings on for the next Tab.
  await check('round 6 L-3: a touch laptop: tap the box, type and press Enter on the keyboard: the walk ends as a keyboard walk does', async () => {
    const { context, page } = await session(browser, { touch: true, mobile: false });
    // Headless Chromium with touch reports no fine pointer; a touch laptop has its trackpad: say so, as the laptop would.
    await context.addInitScript(() => {
      const real = window.matchMedia.bind(window);
      window.matchMedia = query => (/any-pointer:\s*fine/.test(query) ? { matches: true, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : real(query));
    });
    try {
      await open(page, '/progress');
      const fine = await page.evaluate(() => matchMedia('(any-pointer: fine)').matches);
      await page.evaluate(() => window.dispatchEvent(new Event('cordia:tutor-toggle')));
      const box = page.locator('#cordia-prompt textarea');
      await box.waitFor({ state: 'visible', timeout: 10000 });
      await box.tap();
      await page.keyboard.type('open my class');
      await page.keyboard.press('Enter');
      await started(page);
      await idle(page);
      // Focus settles when the place has drawn (up to a few seconds on a busy machine): wait for that, not a fixed 900ms.
      await page.waitForFunction(() => window.cordiaCursor.lastArrival?.(), null, { timeout: 10000 });
      await page.waitForTimeout(300);
      const got = await page.evaluate(() => { const a = document.activeElement; const st = a ? getComputedStyle(a) : null; return { tag: a?.tagName, focusVisible: a?.matches(':focus-visible'), outline: st && (st.outlineStyle === 'none' || parseFloat(st.outlineWidth) === 0) ? 'none' : `${st?.outlineStyle} ${st?.outlineWidth}`, quiet: document.documentElement.hasAttribute('data-cursor-focus') }; });
      numbers.touchLaptop = { fine, ...got };
      expect(fine, 'this context has a fine pointer (a touch laptop)');
      expect(got.tag === 'H1' && got.focusVisible && got.outline === 'none' && !got.quiet, `not a keyboard arrival after tap then keyboard: ${JSON.stringify(got)}`);
    } finally { await context.close(); }
  });
  // L-d: the pill keeps its blur while it fades (the fade is on the pill, not on a parent).
  await check('L-d: while the cursor fades out, no ancestor of the pill has opacity below 1 (its blur stays)', async () => {
    const { context, page } = await session(browser);
    try {
      await open(page, '/library');
      await page.evaluate(() => window.cordiaCursor.pose({ x: 400, y: 300, caption: 'Opening Learn' }));
      await page.waitForTimeout(400);
      const sample = () => page.evaluate(() => { const pill = document.querySelector('.agent-cursor-pill'); const chain = []; for (let el = pill.parentElement; el && el !== document.documentElement; el = el.parentElement) { const st = getComputedStyle(el); if (+st.opacity < 1 || (st.filter && st.filter !== 'none')) chain.push(`${el.className} opacity ${st.opacity} filter ${st.filter}`); } return { pill: +getComputedStyle(pill).opacity, blur: getComputedStyle(pill).backdropFilter, chain }; });
      const rest = await sample();
      await page.evaluate(() => document.querySelector('.agent-cursor-layer').setAttribute('data-phase', 'out'));
      await page.waitForTimeout(110);
      const fading = await sample();
      numbers.pillFade = { rest, fading };
      expect(!rest.chain.length && !fading.chain.length, JSON.stringify({ rest, fading }));
      expect(fading.pill > 0 && fading.pill < 1 && fading.blur.includes('blur'), `the pill itself fades: ${JSON.stringify(fading)}`);
    } finally { await context.close(); }
  });

  await check('L4: in a browser that ignores focus({focusVisible:false}) the cursor\'s clicks still draw no ring, and a real key brings rings back', async () => {
    const { context, page } = await session(browser);
    await context.addInitScript(() => {
      const real = HTMLElement.prototype.focus;
      HTMLElement.prototype.focus = function focus(options) { return real.call(this, options ? { preventScroll: options.preventScroll } : undefined); };
      window.__focusPatched = true;
    });
    try {
      await open(page, '/progress');
      expect(await page.evaluate(() => window.__focusPatched), 'the patch did not load');
      await page.evaluate(() => document.activeElement?.blur());
      await page.evaluate(([c]) => window.cordiaCursor.walk({ kind: 'class', classId: c, href: `/folder/${c}` }, `/folder/${c}`), [C]);
      const clicks = await page.evaluate(() => window.__events.filter(e => !e.trusted && e.type === 'click'));
      expect(clicks.length, 'no clicks');
      for (const e of clicks) expect(e.outline === 'none', `${e.id}: ${JSON.stringify(e)}`);
      const flagged = await page.evaluate(() => document.documentElement.hasAttribute('data-cursor-focus'));
      await page.keyboard.press('Tab');
      const after = await page.evaluate(() => ({ flag: document.documentElement.hasAttribute('data-cursor-focus'), outline: getComputedStyle(document.activeElement).outlineStyle }));
      numbers.focusIgnored = { clicks: clicks.map(e => ({ id: e.id, focusVisible: e.focusVisible, outline: e.outline })), flaggedBeforeKey: flagged, afterTab: after };
      expect(!after.flag, 'the quiet-focus flag outlived a real key');
    } finally { await context.close(); }
  });
  await check('L3: the streak is never longer than 48px on the longest glides of a real walk', async () => {
    const { context, page } = await session(browser);
    try {
      await open(page, '/progress');
      await page.evaluate(() => {
        window.__streak = [];
        const tick = () => {
          const t = document.querySelector('.agent-cursor-trail');
          if (t) { const m = /scaleX\(([\d.]+)\)/.exec(t.style.transform || ''); window.__streak.push({ len: m ? parseFloat(m[1]) * 100 : 0, o: parseFloat(getComputedStyle(t).opacity) }); }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      await ask(page, 'open learn on pledge test');
      await started(page);
      await idle(page);
      const s = await page.evaluate(() => window.__streak);
      const visible = s.filter(f => f.o > 0.02 && f.len > 0);
      const longest = Math.max(0, ...visible.map(f => f.len));
      numbers.streak = { frames: s.length, visibleFrames: visible.length, longest: Math.round(longest * 10) / 10 };
      expect(visible.length > 0, 'no streak was drawn');
      expect(longest <= 48.5, `streak ${longest}px`);
    } finally { await context.close(); }
  });

  // ---- No focus rings from the cursor's clicks; a field the student holds keeps focus ----
  await check('focus: the sidebar class row and the Guides tab show no ring after the cursor clicks them; the Tutor box the student typed in keeps focus', async () => {
    const { context, page } = await session(browser);
    try {
      await open(page, '/progress');
      await ask(page, 'open learn on pledge test');
      await started(page);
      await idle(page);
      const clicks = await page.evaluate(() => window.__events.filter(e => !e.trusted && e.type === 'click'));
      const byId = id => clicks.find(e => e.id === id);
      for (const id of [`sidebar.class:${C}`, 'class.tab.guides']) {
        const e = byId(id);
        expect(e, `${id} was not clicked`);
        expect(!e.focusVisible && e.outline === 'none', `${id}: ${JSON.stringify(e)}`);
      }
      numbers.focus = { tutorRun: clicks.map(e => ({ id: e.id, focused: e.focused, focusVisible: e.focusVisible, outline: e.outline, active: e.active })) };
    } finally { await context.close(); }
  });
  await check('focus: a field the student holds before the run keeps focus through the cursor\'s first click', async () => {
    const { context, page } = await session(browser);
    try {
      await open(page, '/progress');
      await page.evaluate(() => window.dispatchEvent(new Event('cordia:tutor-toggle')));
      const box = page.locator('#cordia-prompt textarea');
      await box.waitFor({ state: 'visible', timeout: 10000 });
      await box.click();
      await box.fill('a draft the student is writing');
      await page.evaluate(() => { window.__events = []; });
      await page.evaluate(([c]) => { window.__w = window.cordiaCursor.walk({ kind: 'class', classId: c, href: `/folder/${c}` }, `/folder/${c}`); }, [C]);
      await page.waitForFunction(() => window.__events.some(e => !e.trusted && e.type === 'click'), null, { timeout: 15000 });
      const first = await page.evaluate(() => window.__events.find(e => !e.trusted && e.type === 'click'));
      expect(first.active === 'TEXTAREA' && !first.focused && !first.focusVisible, JSON.stringify(first));
      numbers.focus = { ...(numbers.focus || {}), fieldHeld: first };
    } finally { await context.close(); }
  });
  await check('focus: with no field held, focus follows the click (for a screen reader) and still draws no ring', async () => {
    const { context, page } = await session(browser);
    try {
      await open(page, '/progress');
      await page.evaluate(() => document.activeElement?.blur());
      await page.evaluate(([c]) => window.cordiaCursor.walk({ kind: 'class', classId: c, href: `/folder/${c}` }, `/folder/${c}`), [C]);
      const e = await page.evaluate(id => window.__events.find(x => !x.trusted && x.type === 'click' && x.id === id), `sidebar.class:${C}`);
      expect(e && e.focused && !e.focusVisible && e.outline === 'none', JSON.stringify(e));
      numbers.focus = { ...(numbers.focus || {}), noFieldHeld: e };
    } finally { await context.close(); }
  });

  // ---- The student stays in charge ----
  for (const [how, act] of [['a click', page => page.mouse.click(700, 300)], ['a key', page => page.keyboard.press('a')], ['Esc', page => page.keyboard.press('Escape')]]) {
    await check(`stopping mid-run with ${how}: nothing after the current step, and the chat says where it stopped`, async () => {
      const { context, page } = await session(browser);
      try {
        await open(page, '/progress');
        await ask(page, 'open learn on pledge test');
        await started(page);
        await page.waitForFunction(() => window.__events.some(e => !e.trusted && e.type === 'click'), null, { timeout: 10000 });
        await page.waitForTimeout(150);
        await act(page);
        await idle(page);
        const before = await clicked(page);
        await page.waitForTimeout(3500);
        const after = await clicked(page);
        expect(after.length === before.length && before.length < 4, `clicks went on: ${JSON.stringify(after)}`);
        expect((await pathname(page)) !== `/learn/${G}`, 'it still got to Learn');
        const note = await page.locator('.cordia-cursor-note').first().textContent({ timeout: 5000 });
        expect(/^Stopped while /.test(note) && /Done: opened your class/.test(note), note);
        expect(!(await page.locator('.agent-cursor-top').count()), 'the top pill stayed');
      } finally { await context.close(); }
    });
  }
  await check('the top pill says "Cordia is working · Esc to stop" and Stop stops it', async () => {
    const { context, page } = await session(browser);
    try {
      await open(page, '/progress');
      await ask(page, 'open learn on pledge test');
      await started(page);
      const text = await page.locator('.agent-cursor-top').textContent();
      expect(text.includes('Cordia is working · Esc to stop'), text);
      await page.locator('.agent-cursor-stop').click();
      await idle(page);
      expect((await pathname(page)) !== `/learn/${G}`);
    } finally { await context.close(); }
  });

  await check('a missing target: straight there after 3s, "Went straight there", the miss logged, nothing else clicked', async () => {
    const { context, page } = await session(browser);
    try {
      await open(page, '/progress');
      await ask(page, 'open lost guide');
      await started(page);
      await page.waitForFunction(() => document.querySelector('.agent-cursor-caption')?.textContent === 'Went straight there', null, { timeout: 15000 });
      await page.waitForFunction(want => location.pathname === want, `/learn/${GONE}`, { timeout: 8000 });
      const misses = await page.evaluate(() => window.cordiaCursor.misses());
      expect(misses.length === 1 && misses[0].target === `library.row:guide:${GONE}` && misses[0].page === '/library' && misses[0].tool === 'learn', JSON.stringify(misses));
      const ids = await clicked(page);
      expect(JSON.stringify(ids) === JSON.stringify(['sidebar.library']), JSON.stringify(ids));
    } finally { await context.close(); }
  });

  // ---- Fix round 2 (review of 592978e2) ----
  await check('M1: Search open over the page: the cursor never presses sidebar.library through its scrim; it misses', async () => {
    const { context, page } = await session(browser);
    try {
      await open(page, '/progress');
      await page.keyboard.press('Control+k');
      await page.waitForFunction(() => document.querySelector('[role="dialog"]'), null, { timeout: 5000 });
      const result = await page.evaluate(() => window.cordiaCursor.steps([{ target: 'sidebar.library', caption: 'Opening Library' }]));
      expect(result.status === 'missed', JSON.stringify(result));
      const through = await page.evaluate(() => window.__events.filter(e => !e.trusted && e.id === 'sidebar.library').map(e => e.type));
      expect(through.length === 0, 'events through the scrim: ' + through.join(','));
      expect((await pathname(page)) === '/progress', 'it went to ' + await pathname(page));
    } finally { await context.close(); }
  });
  await check('M2: a second reply during a walk: the first stops (no open, no note), only reply 2\'s place ends open', async () => {
    const { context, page } = await session(browser);
    try {
      await open(page, '/progress');
      await page.evaluate(([c]) => {
        window.__opens = [];
        window.__first = window.cordiaCursor.walkOpen({ kind: 'class', classId: c, href: '/folder/' + c }, () => window.__opens.push('reply 1'));
      }, [C]);
      await started(page);
      await page.waitForTimeout(300);
      await page.evaluate(() => { window.__second = window.cordiaCursor.walkOpen({ kind: 'page', page: 'calendar', href: '/calendar' }, () => window.__opens.push('reply 2')); });
      const [first, second] = await page.evaluate(async () => [await window.__first, await window.__second]);
      expect(first.status === 'stopped' && first.reason === 'superseded', JSON.stringify(first));
      expect(second.status === 'done', JSON.stringify(second));
      await page.waitForTimeout(3500); // past walk 1's 3s fallback
      expect((await pathname(page)) === '/calendar', 'ended at ' + await pathname(page));
      const opens = await page.evaluate(() => window.__opens);
      expect(!opens.includes('reply 1'), JSON.stringify(opens));
      const note = await page.evaluate(() => window.cordiaCursor.state().note);
      expect(!note || note.kind !== 'stopped', JSON.stringify(note));
      expect(JSON.stringify(await clicked(page)).endsWith('"sidebar.calendar"]'), JSON.stringify(await clicked(page)));
    } finally { await context.close(); }
  });
  await check('M3: a walk that fails part-way still opens the place exactly once, and the top pill goes', async () => {
    const { context, page } = await session(browser);
    try {
      await open(page, '/progress');
      const result = await page.evaluate(async () => {
        window.__opens = 0;
        const broken = { kind: 'page', page: 'calendar', href: '/calendar', get tool() { throw new Error('broken destination'); } };
        return window.cordiaCursor.walkOpen(broken, () => { window.__opens += 1; });
      });
      expect(result.status === 'error', JSON.stringify(result));
      expect(await page.evaluate(() => window.__opens) === 1, 'opens: ' + await page.evaluate(() => window.__opens));
      expect(!(await page.evaluate(() => window.cordiaCursor.state().running)), 'still running');
      expect(await page.locator('.agent-cursor-top').count() === 0, 'the top pill stayed');
      // A link the parser can't read opens as before, without a throw (probe P9).
      const malformed = await page.evaluate(async () => { let n = 0; const r = await window.cordiaCursor.walkOpen(null, () => { n += 1; }); return { r, n }; });
      expect(malformed.n === 1, JSON.stringify(malformed));
    } finally { await context.close(); }
  });
  await check('L1: Esc during "Your turn" stops it with the note', async () => {
    const { context, page } = await session(browser);
    try {
      await open(page, '/progress');
      await page.evaluate(() => { window.__record = window.cordiaCursor.walk({ kind: 'record' }); });
      await page.waitForFunction(() => window.cordiaCursor.state().turn, null, { timeout: 20000 });
      await page.keyboard.press('Escape');
      const result = await page.evaluate(() => window.__record);
      expect(result.status === 'stopped' && result.reason === 'esc', JSON.stringify(result));
      const note = await page.evaluate(() => window.cordiaCursor.state().note);
      expect(note?.kind === 'stopped' && /^Stopped while /.test(note.text), JSON.stringify(note));
    } finally { await context.close(); }
  });
  await check('L2/M4: Instant rings the destination\'s own element once it has drawn: a tool, a guide, a class, Settings', async () => {
    const { context, page } = await session(browser, { prefs: { show: true, speed: 'instant', sound: true, captions: true } });
    try {
      const rings = {};
      const cases = [
        ['tool', { kind: 'tool', tool: 'learn', guideId: G, classId: C, href: `/learn/${G}` }, ['learn.start', 'learn.set', 'learn.overview', 'guide.tab.learn']],
        ['guide', { kind: 'guide', guideId: G, classId: C, href: `/guide/${G}` }, ['guide.title']],
        ['class', { kind: 'class', classId: C, href: `/folder/${C}` }, ['class.tab.guides', `sidebar.class:${C}`]],
        ['settings (no path: a direct open)', { kind: 'page', page: 'settings', href: '/settings' }, ['settings.tab.account']],
      ];
      for (const [name, destination, want] of cases) {
        await open(page, '/progress');
        const result = await page.evaluate(d => window.cordiaCursor.walkOpen(d, () => window.next.router.push(d.href)), destination);
        expect(['instant', 'direct'].includes(result.status), name + ' ' + JSON.stringify(result));
        // The ring lives 600ms: read where it is against its element in the same page tick it appears (one round trip
        // later is too late on a busy machine, and the check would be reading a ring that had already faded).
        const sampled = await page.waitForFunction(() => {
          const id = window.cordiaCursor.lastRing();
          const ring = document.querySelector('.agent-cursor-ring');
          if (!id || !ring || !ring.classList.contains('is-on')) return false;
          const at = (ring.style.transform || '').match(/translate3d\(([-\d.]+)px, ([-\d.]+)px/);
          const el = [...document.querySelectorAll(`[data-agent-target="${id}"]`)].map(node => node.getBoundingClientRect()).find(r => r.width > 0);
          return { id, on: Boolean(at && el) && Math.abs(Number(at[1]) + 4 - el.left) < 2 && Math.abs(Number(at[2]) + 4 - el.top) < 2, ring: at && [Number(at[1]) + 4, Number(at[2]) + 4], el: el && [el.left, el.top] };
        }, null, { timeout: 8000, polling: 'raf' }).then(handle => handle.jsonValue()).catch(() => null);
        const id = sampled ? sampled.id : await page.evaluate(() => window.cordiaCursor.lastRing());
        rings[name] = id;
        expect(want.includes(id), `${name}: rang ${id}, wanted one of ${want.join(', ')}`);
        expect(sampled && sampled.on, `${name}: the ring is not on ${id}: ${JSON.stringify(sampled)}`);
        expect((await clicked(page)).length === 0, name + ': it clicked');
        await page.evaluate(() => { window.cordiaCursor.hide(); });
      }
      numbers.instantRings = rings;
    } finally { await context.close(); }
  });

  // ---- Speeds ----
  await check('Instant: today\'s open at once, no cursor clicks, the 600ms ring', async () => {
    const { context, page } = await session(browser, { prefs: { show: true, speed: 'instant', sound: true, captions: true } });
    try {
      await open(page, '/progress');
      await ask(page, 'open my class');
      await page.waitForFunction(want => location.pathname === want, `/folder/${C}`, { timeout: 15000 });
      await page.waitForFunction(() => document.querySelector('.agent-cursor-ring.is-on'), null, { timeout: 3000 });
      expect((await clicked(page)).length === 0, 'it clicked');
      expect(!(await page.evaluate(() => document.querySelector('.agent-cursor-layer').classList.contains('is-shown'))), 'the cursor showed');
    } finally { await context.close(); }
  });
  await check('Show the cursor off: the same as Instant', async () => {
    const { context, page } = await session(browser, { prefs: { show: false, speed: 'normal', sound: true, captions: true } });
    try {
      await open(page, '/progress');
      await ask(page, 'open my class');
      await page.waitForFunction(want => location.pathname === want, `/folder/${C}`, { timeout: 15000 });
      expect((await clicked(page)).length === 0, 'it clicked');
    } finally { await context.close(); }
  });
  const timed = async prefs => {
    const { context, page } = await session(browser, { prefs });
    try {
      await open(page, '/progress');
      await ask(page, 'open learn on pledge test');
      await started(page);
      await idle(page);
      const events = await page.evaluate(() => window.__events.filter(e => !e.trusted && e.type === 'click').map(e => e.t));
      const ids = await clicked(page);
      expect(JSON.stringify(ids) === JSON.stringify(learnPath), JSON.stringify(ids));
      return events.at(-1) - events[0];
    } finally { await context.close(); }
  };
  await check('Fast: the same real clicks in clearly less time than Normal', async () => {
    const normal = await timed(null);
    const fast = await timed({ show: true, speed: 'fast', sound: true, captions: true });
    numbers.speed = { normalMs: Math.round(normal), fastMs: Math.round(fast) };
    expect(fast < normal * 0.75, `fast ${fast}ms, normal ${normal}ms`);
  });
  await check('reduced motion: no glide and no trail; the ring shows before each click', async () => {
    const { context, page } = await session(browser, { reduced: true });
    try {
      await open(page, '/progress');
      await page.evaluate(() => {
        window.__trail = 0; window.__rings = 0;
        new MutationObserver(() => {
          if ([...document.querySelectorAll('.agent-cursor-trail')].some(el => Number(el.style.opacity) > 0)) window.__trail += 1;
          if (document.querySelector('.agent-cursor-ring.is-on')) window.__rings += 1;
        }).observe(document.body, { attributes: true, subtree: true, attributeFilter: ['style', 'class'] });
      });
      await ask(page, 'open learn on pledge test');
      await started(page);
      await idle(page);
      expect(JSON.stringify(await clicked(page)) === JSON.stringify(learnPath));
      const { trail, rings } = await page.evaluate(() => ({ trail: window.__trail, rings: window.__rings }));
      expect(trail === 0 && rings > 0, `trail ${trail}, rings ${rings}`);
    } finally { await context.close(); }
  });

  // ---- Never the student's turn (non-negotiable 2), on the real rendered controls ----
  await check('Record lecture walks More, Record lecture, Record; the consent is the student\'s turn and is never touched', async () => {
    const { context, page } = await session(browser);
    try {
      await open(page, '/progress');
      // No saved consent: Record asks for it first (components/LectureRecorder.js).
      const result = await page.evaluate(() => window.cordiaCursor.walk({ kind: 'record' }));
      expect(result.status === 'turn', JSON.stringify(result));
      expect(JSON.stringify(await clicked(page)) === JSON.stringify(['sidebar.more', 'sidebar.record', 'record.start']), JSON.stringify(await clicked(page)));
      const waits = await page.evaluate(() => window.__events.filter(e => e.wait));
      expect(waits.length === 0, JSON.stringify(waits));
      expect(await page.locator('[data-agent-wait="wait.record.consent"]').count() === 1, 'the consent is up');
    } finally { await context.close(); }
  });
  await check('every point-only control on screen: the executor sent to it dispatches no click and no pointer event', async () => {
    const { context, page } = await session(browser);
    try {
      const seen = new Set();
      const visit = async (url, prepare) => {
        await open(page, url);
        if (prepare) await prepare();
        const ids = await page.evaluate(() => [...new Set([...document.querySelectorAll('[data-agent-wait]')].filter(el => el.getBoundingClientRect().width > 0).map(el => el.getAttribute('data-agent-wait')))]);
        for (const id of ids) {
          await page.evaluate(() => { window.__events = []; });
          // Sent there with a click step: it must only point and wait (the student's turn), never press.
          await page.evaluate(target => { window.__p = window.cordiaCursor.steps([{ target, caption: 'Opening it' }]); }, id);
          await page.waitForFunction(() => window.cordiaCursor.state().turn || !window.cordiaCursor.state().running, null, { timeout: 8000 }).catch(() => {});
          await page.waitForTimeout(400);
          const touched = await page.evaluate(target => window.__events.filter(e => !e.trusted && (e.wait === target || e.wait)), id);
          expect(touched.length === 0, `${id}: ${JSON.stringify(touched)}`);
          await page.evaluate(() => window.cordiaCursor.stop());
          const result = await page.evaluate(() => Promise.race([window.__p, new Promise(r => setTimeout(() => r('timeout'), 5000))]));
          expect(result && result !== 'timeout' && result.status !== 'done', `${id}: ${JSON.stringify(result)}`);
          seen.add(id);
        }
      };
      await visit('/progress', async () => {
        await page.evaluate(() => { window.__r = window.cordiaCursor.walk({ kind: 'record' }); });
        await page.waitForFunction(() => window.cordiaCursor.state().turn || document.querySelector('[data-agent-wait="wait.record.consent"]'), null, { timeout: 20000 });
        await page.waitForTimeout(1500);
        await page.evaluate(() => window.cordiaCursor.stop());
        await page.evaluate(() => Promise.race([window.__r, new Promise(r => setTimeout(r, 5000))]));
      });
      await visit('/settings?section=account');
      await visit('/settings?section=plan');
      await visit('/settings?section=connectors');
      numbers.waitIdsDriven = [...seen];
      expect(seen.size >= 4, 'only ' + [...seen].join(', '));
    } finally { await context.close(); }
  });

  // ---- Settings › Tutor › Cordia's cursor: saved on the account ----
  await check('Settings › Tutor: Cordia\'s cursor, saved on the account', async () => {
    const { context, page, state } = await session(browser);
    try {
      await open(page, '/settings?section=tutor');
      await page.getByRole('heading', { name: "Cordia's cursor" }).waitFor({ timeout: 15000 });
      await page.getByRole('radio', { name: 'Fast' }).click();
      await page.getByRole('switch', { name: 'Click sound' }).click({ force: true });
      await page.waitForFunction(() => true);
      await page.waitForTimeout(2500);
      const saved = state.meta?.cordia?.prefs?.cursor;
      expect(saved && saved.speed === 'fast' && saved.sound === false && saved.show === true, JSON.stringify(saved));
    } finally { await context.close(); }
  });

  // ---- Screen readers ----
  await check('screen readers: the cursor is aria-hidden, each caption is announced once, focus follows the clicks', async () => {
    const { context, page } = await session(browser);
    try {
      await open(page, '/progress');
      await page.evaluate(() => {
        window.__said = [];
        const region = document.querySelector('.agent-cursor-live');
        new MutationObserver(() => window.__said.push(region.textContent)).observe(region, { childList: true, characterData: true, subtree: true });
      });
      await ask(page, 'open my class');
      await started(page); await idle(page);
      await page.waitForFunction(() => window.cordiaCursor.lastArrival?.(), null, { timeout: 5000 }).catch(() => {});
      const said = await page.evaluate(() => [...new Set(window.__said.filter(Boolean))]);
      // Each caption once, then the arrival (L1).
      expect(said[0] === 'Cordia: opening your class' && said.length === 2 && /^Cordia: opened /.test(said[1]), JSON.stringify(said));
      numbers.announced = said;
      expect(await page.evaluate(() => document.querySelector('.agent-cursor-layer').getAttribute('aria-hidden')) === 'true');
    } finally { await context.close(); }
  });

  // ---- The look: every accent, light and dark, with measured contrast; the states sheet ----
  // ---- The look: glass on every accent, light and dark, contrast measured over the photo backdrop, at rest and gliding ----
  // The backdrop's lightest and darkest pixel on this screen (the app hidden, the photo backdrop only): the worst
  // things the glass can have behind it, before its blur averages them.
  async function backdropExtremes(page) {
    // The photo backdrop is body::before and body::after: hide the app (body's children) and keep those.
    const hide = await page.addStyleTag({ content: 'body > * { visibility: hidden !important; }' });
    const shot = (await page.screenshot()).toString('base64');
    await hide.evaluate(node => node.remove());
    return page.evaluate(async b64 => {
      const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0);
      const d = x.getImageData(0, 0, c.width, c.height).data;
      const lum = (r, g, b) => [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
      let lo = [1e9], hi = [-1];
      for (let i = 0; i < d.length; i += 16) { const l = lum(d[i], d[i + 1], d[i + 2]); if (l < lo[0]) lo = [l, d[i], d[i + 1], d[i + 2]]; if (l > hi[0]) hi = [l, d[i], d[i + 1], d[i + 2]]; }
      return { lightest: hi.slice(1), darkest: lo.slice(1) };
    }, shot);
  }
  // The pill-sized window of the backdrop (app hidden) with the most change in brightness: where glass is hardest to read.
  async function busiestSpot(page) {
    const shot = (await page.screenshot({ scale: 'css' })).toString('base64');
    return page.evaluate(async b64 => {
      const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0);
      const d = x.getImageData(0, 0, c.width, c.height).data;
      const L = (px, py) => { const i = (py * c.width + px) * 4; return 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; };
      let best = { x: 600, y: 300, v: -1 };
      for (let y = 40; y < c.height - 100; y += 20) for (let x = 40; x < c.width - 260; x += 20) {
        let s = 0, s2 = 0, n = 0;
        for (let yy = y; yy < y + 40; yy += 4) for (let xx = x; xx < x + 180; xx += 4) { const l = L(xx, yy); s += l; s2 += l * l; n += 1; }
        const v = s2 / n - (s / n) ** 2;
        if (v > best.v) best = { x, y, v };
      }
      return { x: best.x, y: best.y };
    }, shot);
  }
  // Caption contrast: the glass tint composited over the backdrop's lightest and darkest pixel, with the top light at
  // the glyphs' top edge; the worst of the two. White and black are reported too, as the worst any app content could be.
  function measureGlass(extremes) {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const rgba = color => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#000'; ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
    const over = (top, under) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = under; ctx.fillRect(0, 0, 1, 1); ctx.fillStyle = top; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2]]; };
    const lum = ([r, g, b]) => [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
    const ratio = (a, b) => { const [p, q] = [lum(a), lum(b)].sort((m, n) => n - m); return (p + 0.05) / (q + 0.05); };
    const rgb = a => `rgb(${a.join(',')})`;
    const pill = document.querySelector('.agent-cursor-pill');
    const layer = document.querySelector('.agent-cursor-layer');
    const probe = document.createElement('span'); probe.style.color = 'var(--cursor-fill)'; pill.appendChild(probe);
    const fill = getComputedStyle(probe).color; probe.remove();
    const ink = rgba(getComputedStyle(pill).color).slice(0, 3);
    const cap = pill.querySelector('.agent-cursor-caption') || pill;
    const p = pill.getBoundingClientRect(), g = cap.getBoundingClientRect();
    const sheen = getComputedStyle(document.documentElement).getPropertyValue('--cursor-sheen');
    const top = Number((sheen.match(/rgba\(255, 255, 255, ([\d.]+)\)/) || [])[1] || 0.24);
    const fadeAt = Number((sheen.match(/0\) (\d+)%\)/) || [])[1] || 25) / 100;
    const alpha = +(top * Math.max(0, 1 - ((g.top - p.top) / p.height) / fadeAt)).toFixed(3);
    const worst = backgrounds => Math.min(...backgrounds.flatMap(bg => { const base = over(fill, rgb(bg)); return [base, over(`rgba(255,255,255,${alpha})`, rgb(base))]; }).map(bg => ratio(ink, bg)));
    const state = () => ({ blur: getComputedStyle(pill).backdropFilter, overBackdrop: +worst([extremes.lightest, extremes.darkest]).toFixed(2), overWhiteAndBlack: +worst([[255, 255, 255], [0, 0, 0]]).toFixed(2) });
    const resting = state();
    layer.setAttribute('data-moving', '');
    const gliding = state();
    layer.removeAttribute('data-moving');
    const fillAlpha = rgba(fill)[3];
    const page0 = rgba(getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim()).slice(0, 3);
    const onPage = over(fill, rgb(page0));
    const edge = document.documentElement.dataset.theme === 'dark' ? Math.max(ratio([255, 255, 255], page0), ratio(onPage, page0)) : Math.max(ratio(onPage, page0), ratio([255, 255, 255], page0));
    const arrow = document.querySelector('.agent-cursor-arrow')?.getBoundingClientRect();
    return { caption: Math.min(resting.overBackdrop, gliding.overBackdrop), resting, gliding, fillAlpha: +fillAlpha.toFixed(2), edge: +edge.toFixed(2), sheenAtGlyphs: alpha, backdrop: extremes, pointerBoxPx: arrow ? [arrow.width, arrow.height] : null, ink: rgb(ink), fill };
  }

  // M2 (round 3): the caption's contrast read off the screen, not computed. Behind the pill a solid cover in the worst
  // colours (white, black, the photo backdrop's lightest and darkest pixel); shot A as drawn, shot B with the glyphs made
  // transparent (the text-side edge still draws). The ink mask is where A and B differ, grown by 1.5 CSS px; the ratio is
  // the caption colour against every B pixel under it, worst one kept. The pads (where the reviewer samples: pl+5, pl+8,
  // cl+cw+3, pl+pw-6) are reported as the see-through: how much of the backdrop shows through the glass.
  async function pixelContrast(page, extremes) {
    const covers = { white: [255, 255, 255], black: [0, 0, 0], photoLightest: extremes.lightest, photoDarkest: extremes.darkest };
    const out = {};
    for (const moving of [false, true]) {
      const state = moving ? 'moving' : 'rest';
      out[state] = {};
      for (const [name, rgb] of Object.entries(covers)) {
        await page.evaluate(([c, mv]) => {
          let cover = document.getElementById('__cover');
          if (!cover) { cover = document.createElement('div'); cover.id = '__cover'; cover.style.cssText = 'position:fixed;inset:0;z-index:2147482000;pointer-events:none'; document.body.appendChild(cover); }
          cover.style.background = `rgb(${c.join(',')})`;
          const layer = document.querySelector('.agent-cursor-layer');
          if (mv) layer.setAttribute('data-moving', ''); else layer.removeAttribute('data-moving');
        }, [rgb, moving]);
        await page.waitForTimeout(120);
        const box = await page.evaluate(() => { const p = document.querySelector('.agent-cursor-pill').getBoundingClientRect(); const c = document.querySelector('.agent-cursor-caption').getBoundingClientRect(); return { x: Math.floor(p.x) - 2, y: Math.floor(p.y) - 2, width: Math.ceil(p.width) + 4, height: Math.ceil(p.height) + 4, pl: p.x, pw: p.width, cl: c.x, cw: c.width, py: p.y + p.height / 2 }; });
        const clip = { x: box.x, y: box.y, width: box.width, height: box.height };
        const a = (await page.screenshot({ clip })).toString('base64');
        await page.evaluate(() => { document.querySelector('.agent-cursor-caption').style.color = 'transparent'; });
        const b = (await page.screenshot({ clip })).toString('base64');
        await page.evaluate(() => { document.querySelector('.agent-cursor-caption').style.color = ''; });
        out[state][name] = await page.evaluate(async ([a64, b64, bx]) => {
          const read = async b64 => { const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode(); const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0); return { w: img.width, h: img.height, d: x.getImageData(0, 0, img.width, img.height).data }; };
          const A = await read(a64), B = await read(b64);
          const scale = A.w / bx.width;
          const lum = (r, g, b) => [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
          const ratio = (l1, l2) => (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
          const probe = document.createElement('canvas').getContext('2d'); probe.fillStyle = getComputedStyle(document.querySelector('.agent-cursor-caption')).color; probe.fillRect(0, 0, 1, 1);
          const ink = probe.getImageData(0, 0, 1, 1).data; const inkL = lum(ink[0], ink[1], ink[2]);
          const mask = new Uint8Array(A.w * A.h);
          for (let i = 0; i < A.w * A.h; i++) { const j = i * 4; if (Math.abs(A.d[j] - B.d[j]) + Math.abs(A.d[j + 1] - B.d[j + 1]) + Math.abs(A.d[j + 2] - B.d[j + 2]) > 24) mask[i] = 1; }
          // The reviewer's mask grown 1.5 CSS px: every pixel whose centre lies within 1.5 CSS px of a glyph pixel's centre
          // (a disc; a square of round(1.5) = 2 px at 1x would reach 2.8 px on the diagonals, past 1.5).
          const reach = 1.5 * scale, grow = Math.ceil(reach);
          let worst = 99, n = 0, at0 = null;
          const all = [];
          for (let y = 0; y < A.h; y++) for (let x = 0; x < A.w; x++) {
            let hit = false;
            for (let dy = -grow; dy <= grow && !hit; dy++) for (let dx = -grow; dx <= grow && !hit; dx++) { if (dx * dx + dy * dy > reach * reach + 1e-6) continue; const yy = y + dy, xx = x + dx; if (yy >= 0 && yy < A.h && xx >= 0 && xx < A.w && mask[yy * A.w + xx]) hit = true; }
            if (!hit) continue;
            const j = (y * A.w + x) * 4; n += 1;
            const r = ratio(inkL, lum(B.d[j], B.d[j + 1], B.d[j + 2]));
            all.push(r);
            if (r < worst) { worst = r; at0 = [x, y, B.d[j], B.d[j + 1], B.d[j + 2], A.d[j], A.d[j + 1], A.d[j + 2]]; }
          }
          let maskUrl = null;
          if (bx.debug) { const c = document.createElement('canvas'); c.width = A.w; c.height = A.h; const x = c.getContext('2d'); const img = x.createImageData(A.w, A.h); for (let i = 0; i < A.w * A.h; i++) { img.data[i * 4] = mask[i] ? 255 : 0; img.data[i * 4 + 3] = 255; } x.putImageData(img, 0, 0); maskUrl = c.toDataURL(); }
          const at = cssX => { const x = Math.round((cssX - bx.x) * scale), y = Math.round((bx.py - bx.y) * scale); const j = (y * B.w + x) * 4; return ratio(inkL, lum(B.d[j], B.d[j + 1], B.d[j + 2])); };
          const pads = [bx.pl + 5, bx.pl + 8, bx.cl + bx.cw + 3, bx.pl + bx.pw - 6].map(at);
          all.sort((p, q) => p - q);
          const p1 = all.length ? all[Math.floor(all.length * 0.01)] : 99;
          return { glyphs: +worst.toFixed(2), p1: +p1.toFixed(2), maskPx: n, pads: pads.map(v => +v.toFixed(2)), worstAt: at0, ink: [ink[0], ink[1], ink[2]], maskUrl };
        }, [a, b, { ...box, debug: Boolean(process.env.PIXEL_DEBUG) }]);
        const res = out[state][name];
        if (process.env.PIXEL_DEBUG) {
          const tag = `${await page.evaluate(() => document.documentElement.dataset.theme)}-${await page.evaluate(() => document.documentElement.getAttribute('data-accent') || document.documentElement.getAttribute('data-look') || 'olive')}-${state}-${name}`;
          fs.mkdirSync(process.env.PIXEL_DEBUG, { recursive: true });
          fs.writeFileSync(path.join(process.env.PIXEL_DEBUG, tag + '-A.png'), Buffer.from(a, 'base64'));
          fs.writeFileSync(path.join(process.env.PIXEL_DEBUG, tag + '-B.png'), Buffer.from(b, 'base64'));
          fs.writeFileSync(path.join(process.env.PIXEL_DEBUG, tag + '-mask.png'), Buffer.from(res.maskUrl.split(',')[1], 'base64'));
        }
        delete res.maskUrl;
      }
    }
    await page.evaluate(() => { document.getElementById('__cover')?.remove(); document.querySelector('.agent-cursor-layer').removeAttribute('data-moving'); });
    return out;
  }

  if (SHOTS || process.env.ONLY === undefined || /look|pixel/.test(process.env.ONLY || '')) {
    await check('look (pixels): every accent, light and dark, at rest and moving, the caption holds 4.5:1 over white, black and the photo\'s lightest and darkest pixel; the pill is see-through', async () => {
      const { deriveAccent, accentVariables } = await import(path.join(__dirname, '../../web/lib/accentMath.mjs'));
      const custom = accentVariables(deriveAccent('#C0306A'));
      const accents = process.env.PIXEL_DEBUG ? ['olive'] : ['olive', 'ocean', 'indigo', 'clay', 'rose', 'plum', 'graphite', 'teal', 'custom', 'paper-clay'];
      numbers.pixelContrast = {};
      const low = [];
      for (const theme of ['light', 'dark']) {
        const { context, page } = await session(browser, { theme, width: 1440, height: 900, scale: 2 });
        try {
          await open(page, '/library');
          for (const accent of accents) {
            await page.evaluate(([a, vars, dark]) => {
              const root = document.documentElement;
              root.removeAttribute('data-accent'); root.removeAttribute('data-look');
              for (const name of Object.keys(vars)) root.style.removeProperty(name);
              root.setAttribute('data-theme', dark ? 'dark' : 'light');
              if (a === 'paper-clay') root.setAttribute('data-look', 'paper-clay');
              else if (a === 'custom') { root.setAttribute('data-accent', 'custom'); for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value); }
              else if (a !== 'olive') root.setAttribute('data-accent', a);
              window.cordiaCursor.hide();
            }, [accent, custom, theme === 'dark']);
            await page.waitForTimeout(250);
            const extremes = await backdropExtremes(page);
            await page.evaluate(() => window.cordiaCursor.pose({ x: 640, y: 300, caption: 'Opening Learn' }));
            await page.waitForTimeout(350);
            const fill = await page.evaluate(() => { const probe = document.createElement('span'); probe.style.color = 'var(--cursor-fill)'; document.body.appendChild(probe); const c = getComputedStyle(probe).color; probe.remove(); return c; });
            const m = await pixelContrast(page, extremes);
            const worst = Math.min(...Object.values(m).flatMap(st => Object.values(st).map(v => v.glyphs)));
            const p1 = Math.min(...Object.values(m).flatMap(st => Object.values(st).map(v => v.p1)));
            numbers.pixelContrast[`${theme}:${accent}`] = { worst, p1, mask: 'grown 1.5 CSS px', fill, backdrop: extremes, ...m };
            if (worst < 4.5) low.push(`${theme}:${accent} ${worst}`);
          }
        } finally { await context.close(); }
      }
      expect(!low.length, 'under 4.5:1 on the glyphs: ' + low.join(', '));
    });
  }

  if (SHOTS || process.env.ONLY === undefined || /look|sheet|close/.test(process.env.ONLY || '')) {
    await check('look: accent glass on every accent, light and dark; translucent and frosted, edge 3:1 in dark (light reported); pointer 24px', async () => {
      const { deriveAccent, accentVariables } = await import(path.join(__dirname, '../../web/lib/accentMath.mjs'));
      const custom = accentVariables(deriveAccent('#C0306A'));
      const accents = ['olive', 'ocean', 'indigo', 'clay', 'rose', 'plum', 'graphite', 'teal', 'custom', 'paper-clay'];
      numbers.contrast = {};
      for (const theme of ['light', 'dark']) {
        const { context, page } = await session(browser, { theme, width: 1440, height: 900 });
        const tiles = [];
        try {
          await open(page, '/library');
          for (const accent of accents) {
            await page.evaluate(([a, vars, dark]) => {
              const root = document.documentElement;
              root.removeAttribute('data-accent'); root.removeAttribute('data-look');
              for (const name of Object.keys(vars)) root.style.removeProperty(name);
              root.setAttribute('data-theme', dark ? 'dark' : 'light');
              if (a === 'paper-clay') root.setAttribute('data-look', 'paper-clay');
              else if (a === 'custom') { root.setAttribute('data-accent', 'custom'); for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value); }
              else if (a !== 'olive') root.setAttribute('data-accent', a);
              window.cordiaCursor.hide();
            }, [accent, custom, theme === 'dark']);
            await page.waitForTimeout(250);
            const extremes = await backdropExtremes(page);
            await page.evaluate(() => window.cordiaCursor.pose({ x: 640, y: 300, caption: 'Opening Learn' }));
            await page.waitForTimeout(350);
            const measured = await page.evaluate(measureGlass, extremes);
            numbers.contrast[`${theme}:${accent}`] = measured;
            if (SHOTS) tiles.push({ accent, data: (await page.screenshot({ clip: { x: 590, y: 250, width: 260, height: 110 } })).toString('base64'), measured });
          }
        } finally { await context.close(); }
        if (SHOTS) await sheet(browser, `sheet-accents-${theme}.png`, `Cordia's cursor, every accent, ${theme}`, tiles.map(t => ({ label: `${t.accent} · caption ${numbers.pixelContrast?.[theme + ':' + t.accent]?.worst ?? '?'}:1 worst on its glyphs (pixels) · the bare tint (see-through) ${t.measured.resting.overBackdrop}:1 · edge ${t.measured.edge}:1`, data: t.data })), 5, theme);
      }
      // The caption's 4.5:1 is read off the pixels (the check above, with the text-side halo); this model of the tint
      // alone is kept as the see-through figure. The pill's edge still holds 3:1 against the page.
      // Round 3: the light pill is now see-through (46% tint), so over a light page its fill no longer holds 3:1 as an
      // edge; it is told apart by the white rim and its shadow. The light figures are reported (numbers.edgeLight) for
      // the director to decide on; dark still holds 3:1.
      numbers.edgeLight = Object.fromEntries(Object.entries(numbers.contrast).filter(([k]) => k.startsWith('light:')).map(([k, m]) => [k, m.edge]));
      const low = Object.entries(numbers.contrast).filter(([k, m]) => k.startsWith('dark:') && m.edge < 3);
      if (low.length) throw new Error('under 3:1 (edge, dark): ' + JSON.stringify(low.map(([k, m]) => [k, m.edge])));
      const tall = Object.values(numbers.contrast).map(m => m.pointerBoxPx?.[1]);
      expect(tall.every(h => h === 27), 'pointer box (24px arrow + tip inset) ' + JSON.stringify(tall));
      const glass = Object.values(numbers.contrast).every(m => m.fillAlpha < 0.9 && m.resting.blur.includes('blur') && m.gliding.blur.includes('blur'));
      expect(glass, 'translucent and frosted in both states');
    });

    if (SHOTS) await check('close-ups at 3x over the photo backdrop, light and dark (pointer, pill at rest and gliding, the streak, the waiting mark, the touch dot)', async () => {
      for (const theme of ['light', 'dark']) {
        const tiles = [];
        const { context, page } = await session(browser, { theme, width: 1440, height: 900, scale: 3 });
        const grab = async (label, clip) => tiles.push({ label, data: (await page.screenshot({ clip })).toString('base64') });
        try {
          await open(page, '/library');
          // Over a text row of the app (Library's "Biology 101"), at rest and gliding.
          const row = await page.evaluate(() => { const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); const range = document.createRange(); for (let n = walker.nextNode(); n; n = walker.nextNode()) { if (!/Biology 101/.test(n.textContent)) continue; range.selectNodeContents(n); const r = range.getBoundingClientRect(); if (r.width > 0 && r.top > 0 && r.top < innerHeight) return { x: r.x + 4, y: r.y - 14 }; } return { x: 400, y: 300 }; });
          await page.evaluate(b => window.cordiaCursor.pose({ x: b.x, y: b.y, caption: 'Opening Biology 101' }), row);
          await page.waitForTimeout(400);
          await grab('Over a text row, at rest: the row\'s text shows through the pill around the letters', { x: Math.max(0, row.x - 15), y: Math.max(0, row.y - 15), width: 230, height: 70 });
          await page.evaluate(b => window.cordiaCursor.pose({ x: b.x, y: b.y, caption: 'Opening Biology 101' }), row);
          await page.evaluate(() => document.querySelector('.agent-cursor-layer').setAttribute('data-moving', ''));
          await page.waitForTimeout(300);
          await grab('Over a text row, gliding (lighter blur)', { x: Math.max(0, row.x - 15), y: Math.max(0, row.y - 15), width: 230, height: 70 });
          await page.evaluate(() => document.querySelector('.agent-cursor-layer').removeAttribute('data-moving'));
          // Only the backdrop and the cursor: the app is hidden so the glass is judged over the photo itself.
          await page.addStyleTag({ content: 'body * { visibility: hidden; } .agent-cursor-layer, .agent-cursor-layer * { visibility: visible; }' });
          const extremes = await backdropExtremes(page);
          // The busiest part of the photo (the most change in brightness in a pill-sized window).
          const busy = await busiestSpot(page);
          await page.evaluate(b => window.cordiaCursor.pose({ x: b.x, y: b.y, caption: 'Opening Learn' }), busy);
          await page.waitForTimeout(400);
          const m = await page.evaluate(measureGlass, extremes);
          await grab(`Over the busiest part of the photo, at rest (${m.resting.blur})`, { x: busy.x - 15, y: busy.y - 15, width: 190, height: 70 });
          await page.evaluate(() => document.querySelector('.agent-cursor-layer').setAttribute('data-moving', ''));
          await page.waitForTimeout(300);
          await grab(`Over the busiest part of the photo, gliding (${m.gliding.blur})`, { x: busy.x - 15, y: busy.y - 15, width: 190, height: 70 });
          await page.evaluate(() => document.querySelector('.agent-cursor-layer').removeAttribute('data-moving'));
          await page.evaluate(() => window.cordiaCursor.pose({ x: 600, y: 300, caption: 'Opening Learn' }));
          await page.waitForTimeout(400);
          await grab(`At rest over the photo: full glass (${m.resting.blur})`, { x: 585, y: 285, width: 190, height: 70 });
          // Gliding: lighter blur, the streak behind the tip (captured mid-move).
          // Mid-glide, held still for the 3x screenshot: animation frames are held (not run) while it is taken, then
          // released, so the frame shows the glide exactly where it was (the streak, the lighter glass).
          await page.evaluate(() => { const raf = window.requestAnimationFrame.bind(window); window.__held = []; window.requestAnimationFrame = cb => (window.__freeze ? (window.__held.push(cb), 0) : raf(cb)); });
          const moving = page.evaluate(() => window.cordiaCursor.move({ x: 300, y: 650 }, { x: 1100, y: 250 }, 2000));
          await page.waitForTimeout(260);
          await page.evaluate(() => { window.__freeze = true; });
          await page.waitForTimeout(60);
          const at = await page.evaluate(() => { const r = document.querySelector('.agent-cursor-pointer').getBoundingClientRect(); return { x: r.x, y: r.y, moving: document.querySelector('.agent-cursor-layer').hasAttribute('data-moving') }; });
          expect(at.moving, 'not mid-glide');
          await grab(`Gliding: lighter glass (${m.gliding.blur}); the streak; caption on its glyphs ${numbers.pixelContrast?.[theme + ':olive']?.worst ?? '?'}:1 worst (pixels); the pads ${m.gliding.overBackdrop}:1 (see-through)`, { x: Math.max(0, at.x - 170), y: Math.max(0, at.y - 80), width: 470, height: 170 });
          await page.evaluate(() => { window.__freeze = false; const held = window.__held; window.__held = []; held.forEach(cb => requestAnimationFrame(cb)); });
          await moving;
          await page.evaluate(() => window.cordiaCursor.pose({ x: 600, y: 500, caption: 'Your turn: press Allow', waiting: true }));
          await page.waitForTimeout(700);
          await grab('Waiting: the mark (no name), "Your turn: press Allow"', { x: 585, y: 485, width: 240, height: 70 });
          await page.evaluate(() => window.cordiaCursor.pose({ x: 600, y: 300, caption: '' }));
          await page.waitForTimeout(300);
          await grab('The pointer alone, 24px tall at 1440', { x: 590, y: 290, width: 40, height: 40 });
          await page.evaluate(() => window.cordiaCursor.hide());
        } finally { await context.close(); }
        const phone = await session(browser, { theme, width: 390, height: 844, touch: true, scale: 3 });
        try {
          await open(phone.page, '/library');
          // On a row's title, so its text shows under the dot.
          const box = await phone.page.evaluate(() => { const el = [...document.querySelectorAll('[data-agent-target^="library.row"], [data-agent-target^="library.class"]')].find(e => e.getBoundingClientRect().height > 0); const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); const range = document.createRange(); let r = null; for (let n = walker.nextNode(); n && !r; n = walker.nextNode()) { if (n.textContent.trim() !== 'Biology 101') continue; range.selectNodeContents(n); const box = range.getBoundingClientRect(); if (box.width > 0 && box.top > 0 && box.top < innerHeight) r = box; } if (!r) r = el.getBoundingClientRect(); return { x: r.x + Math.min(30, r.width / 3), y: r.y + r.height / 2 }; });
          await phone.page.evaluate(b => window.cordiaCursor.pose({ x: b.x, y: b.y, caption: 'Opening Biology 101', touch: true }), box);
          await phone.page.waitForTimeout(400);
          tiles.push({ label: 'Phone: the touch dot on a row, its text under it', data: (await phone.page.screenshot({ clip: { x: Math.max(0, box.x - 60), y: box.y - 40, width: 300, height: 90 } })).toString('base64') });
        } finally { await phone.context.close(); }
        await sheet(browser, `closeup-${theme}.png`, `Cordia's cursor at 3x, ${theme}, over the photo backdrop`, tiles, 2, theme);
      }
    });

    // The caption's letter edge as drawn: 1x and 2x, light and dark, Chromium and WebKit, over the photo backdrop, the
    // pixels kept whole (no smoothing) so the band round each glyph can be inspected.
    if (SHOTS) await check('glyphs: the caption at 1x and 2x, light and dark, Chromium and WebKit', async () => {
      const tiles = [];
      const pw = require(path.join(__dirname, '../../node_modules/playwright'));
      for (const engine of ['chromium', 'webkit']) {
        const own = engine === 'chromium' ? null : await pw.webkit.launch();
        try {
          for (const theme of ['light', 'dark']) for (const scale of [1, 2]) {
            const { context, page } = await session(own || browser, { theme, scale });
            try {
              await open(page, '/library');
              await page.evaluate(() => window.cordiaCursor.pose({ x: 600, y: 300, caption: 'Opening Learn quiz' }));
              await page.waitForTimeout(500);
              const r = await page.evaluate(() => { const p = document.querySelector('.agent-cursor-pill').getBoundingClientRect(); return { x: Math.floor(p.x) - 6, y: Math.floor(p.y) - 6, width: Math.ceil(p.width) + 12, height: Math.ceil(p.height) + 12 }; });
              tiles.push({ label: `${engine} ${theme} ${scale}x`, data: (await page.screenshot({ clip: r })).toString('base64') });
            } finally { await context.close(); }
          }
        } finally { if (own) await own.close(); }
      }
      await sheet(browser, 'glyphs-1x-2x.png', "The caption's letter edge: 1x and 2x, light and dark, Chromium and WebKit (pixels enlarged, not smoothed)", tiles, 2, 'light', true);
    });

    if (SHOTS) await check('sheet: the states (moving with the streak, arriving, ripple, waiting, top pill, phone dot)', async () => {
      const tiles = [];
      const grab = async (page, label, clip) => tiles.push({ label, data: (await page.screenshot({ clip })).toString('base64') });
      const { context, page } = await session(browser, { width: 1440, height: 900 });
      try {
        await open(page, '/library');
        const moving = page.evaluate(() => window.cordiaCursor.move({ x: 200, y: 600 }, { x: 900, y: 200 }, 2400));
        await page.evaluate(() => window.cordiaCursor.pose({ x: 200, y: 600, caption: 'Opening Library' }));
        await page.waitForTimeout(300);
        const at = await page.evaluate(() => { const r = document.querySelector('.agent-cursor-pointer').getBoundingClientRect(); return { x: r.x, y: r.y }; });
        await grab(page, 'Moving, with its streak', { x: Math.max(0, at.x - 180), y: Math.max(0, at.y - 60), width: 360, height: 160 });
        await moving;
        await grab(page, 'Arriving (settled on the target)', { x: 780, y: 150, width: 360, height: 160 });
        await page.evaluate(() => window.cordiaCursor.ripple({ x: 900, y: 200 }));
        await page.waitForTimeout(110);
        await grab(page, 'Click ripple', { x: 780, y: 150, width: 360, height: 160 });
        await page.evaluate(() => window.cordiaCursor.pose({ x: 500, y: 400, caption: 'Your turn: press Allow', waiting: true }));
        await page.waitForTimeout(400);
        await grab(page, 'Waiting: "Your turn: press Allow"', { x: 380, y: 350, width: 360, height: 160 });
        await page.evaluate(() => window.cordiaCursor.pose({ x: 500, y: 400, caption: 'Opening Learn', top: true }));
        await page.waitForTimeout(400);
        await grab(page, 'The top pill', { x: 480, y: 0, width: 480, height: 70 });
        await page.evaluate(() => window.cordiaCursor.hide());
      } finally { await context.close(); }
      await sheet(browser, 'sheet-states.png', "Cordia's cursor: states", tiles, 3, 'light');
    });
  }

  // ---- Performance: a 4-click path, frame by frame ----
  await check('performance: no dropped frames on the 4-click path', async () => {
    // Its own browser with the GPU on (Metal through ANGLE), as a student's Chrome has; headless defaults to software.
    const gpu = await chromium.launch({ args: ['--enable-gpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu-rasterization'] }).catch(() => null);
    const { context, page } = await session(gpu || browser);
    try {
      await open(page, '/progress');
      // The machine's own baseline: one idle second on the same page, before the run.
      const idleFrom = await page.evaluate(() => performance.now());
      await page.waitForTimeout(1000);
      const idleFrames = await page.evaluate(t => window.__frames.filter(f => f >= t), idleFrom);
      const idleDeltas = idleFrames.slice(1).map((f, i) => f - idleFrames[i]);
      numbers.idle = { frames: idleDeltas.length, over25ms: idleDeltas.filter(d => d > 25).length, worstMs: +Math.max(...idleDeltas).toFixed(1) };
      await ask(page, 'open learn on pledge test');
      await started(page);
      const from = await page.evaluate(() => performance.now());
      await idle(page);
      // The cursor's own glides (performance measures from components/AgentCursor.js); the page loads between steps are the app's work.
      const { frames, moves } = await page.evaluate(t => ({
        frames: window.__frames.filter(f => f >= t),
        moves: performance.getEntriesByName('cordia-cursor-move').filter(m => m.startTime >= t).map(m => [m.startTime, m.startTime + m.duration]),
      }), from);
      const deltas = [];
      const slow = [];
      for (let i = 1; i < frames.length; i++) {
        const glide = moves.findIndex(([a, b]) => frames[i - 1] >= a && frames[i] <= b + 1);
        if (glide < 0) continue;
        const delta = frames[i] - frames[i - 1];
        deltas.push(delta);
        if (delta > 25) slow.push({ glide, atMs: Math.round(frames[i - 1] - moves[glide][0]), ms: Math.round(delta) });
      }
      const all = frames.slice(1).map((f, i) => f - frames[i]);
      const dropped = deltas.filter(d => d > 16.7 * 1.5).length;
      const sorted = deltas.slice().sort((a, b) => a - b);
      const ms = list => (list.length ? +Math.max(...list).toFixed(1) : null);
      numbers.trace = { slow, glideMs: moves.map(([a, b]) => Math.round(b - a)), glides: moves.length, glideFrames: deltas.length, dropped, worstMs: ms(deltas), medianMs: sorted.length ? +sorted[Math.floor(sorted.length / 2)].toFixed(1) : null, wholeRun: { frames: all.length, over25ms: all.filter(d => d > 25).length, worstMs: ms(all) } };
      numbers.trace.gpu = Boolean(gpu);
      numbers.trace.load1 = +require('os').loadavg()[0].toFixed(1);
      // A run that glided nowhere (a target never drew, so it went straight) has no frames to count: that is a failure
      // to measure, said as one, never a pass and never a crash.
      expect(deltas.length > 0, 'no cursor glide frames were measured: ' + JSON.stringify(numbers.trace));
      expect(dropped === 0, JSON.stringify(numbers.trace));
    } finally { await context.close(); if (gpu) await gpu.close(); }
  });


  // ---- TU4a-fix8: a walk clicks every step, on every path, on a realistic slow account ----
  // The full matrix at 1440 and 390; then the Library's other states (Cards view, closed groups) for the places only Library reaches.
  const beyond = entry => (entry.destination.classId === MUSIC || entry.destination.classId === '' || entry.destination.kind === 'record') && (entry.destination.kind !== 'tool' || ['learn', 'quiz'].includes(entry.destination.tool));
  for (const [name, options, subset, local, reveals] of [
    ['1440 (the shell)', { width: 1440, height: 900 }, null, null],
    ['390 (the phone)', { width: 390, height: 844, touch: true }, null, null],
    ['1440, Library in Cards view', { width: 1440, height: 900 }, beyond, { cordiaLibraryView: 'cards' }, true],
    ['1440, Library groups closed', { width: 1440, height: 900 }, beyond, { cordiaClosedClasses: JSON.stringify([MUSIC, 'none']) }, true],
    ['1440, Library in Cards view with Miscellaneous closed', { width: 1440, height: 900 }, beyond, { cordiaLibraryView: 'cards', cordiaClosedClasses: JSON.stringify(['none']) }, true],
    ['390, Library in Cards view', { width: 390, height: 844, touch: true }, beyond, { cordiaLibraryView: 'cards' }, true],
    ['1440, today\'s navigation (switch off)', { width: 1440, height: 900, shell: false }, beyond, null],
  ]) {
    await check(`fix8 ${name}: every path in the resolver is walked step by step on a slow account with 7 classes and a 12-guide class, never "Went straight there"`, async () => {
      const { context, page } = await session(browser, { ...options, setup: realAccount, local });
      const problems = [];
      try {
        for (const entry of everyDestination().filter(item => item.destination.kind !== 'record' && (!subset || subset(item)))) {
          const got = await walkOne(page, entry, '/progress');
          numbers.sweep = { ...(numbers.sweep || {}), [name]: [...(numbers.sweep?.[name] || []), { label: got.label, wanted: got.wanted, clicked: got.clicked, misses: got.misses, ended: got.at }] };
          const problem = walkProblem(got, { expectReveal: Boolean(reveals) && entry.destination.classId === '' && ['tool', 'guide'].includes(entry.destination.kind) });
          if (problem) problems.push(`${got.label}: ${problem}`);
        }
        expect(!problems.length, `${problems.length} walks skipped a step:\n${problems.join('\n')}`);
      } finally { await context.close(); }
    });
  }

  // The sidebar scrolls its places, classes and chats together: a row scrolled out of it is still inside the window.
  await check('sidebar: rows scrolled out of a short sidebar are scrolled to and clicked, both ways', async () => {
    const { context, page } = await session(browser, { width: 1280, height: 720, setup: realAccount });
    const problems = [];
    try {
      const last = `/folder/${CLASS_IDS[6]}`;
      const walks = [
        ...CLASS_IDS.map(id => [{ label: `class ${id.slice(-1)}`, destination: { kind: 'class', classId: id, href: `/folder/${id}` }, href: `/folder/${id}`, end: `/folder/${id}` }, '/progress']),
        ...['dashboard', 'library', 'calendar'].map(name => [{ label: `${name} from the last class`, destination: { kind: 'page', page: name, href: '/' + name }, href: '/' + name, end: '/' + name, start: last }, last]),
      ];
      for (const [entry, from] of walks) {
        const problem = walkProblem(await walkOne(page, entry, from), {});
        if (problem) problems.push(`${entry.label}: ${problem}`);
      }
      expect(!problems.length, problems.join('\n'));
    } finally { await context.close(); }
  });

  if (SHOTS) await check('recording: flow-open-learn (4 clicks from Progress)', async () => {
    const dir = path.join(SHOTS, 'video');
    const { context, page } = await session(browser, { video: dir });
    await open(page, '/progress');
    await ask(page, 'open learn on pledge test');
    await started(page);
    await idle(page);
    await page.waitForTimeout(1800);
    const video = page.video();
    await context.close();
    fs.copyFileSync(await video.path(), path.join(SHOTS, 'flow-open-learn.webm'));
  });

  if (SHOTS) fs.writeFileSync(path.join(SHOTS, 'numbers.json'), JSON.stringify(numbers, null, 2));
  // The run-alone trace (no SHOTS): its numbers on their own, to be merged with its load into SHOTS/numbers.json.
  if (process.env.NUMBERS_OUT) fs.writeFileSync(process.env.NUMBERS_OUT, JSON.stringify(numbers, null, 2));
  console.log(JSON.stringify(numbers, null, 1).slice(0, 4000));
  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

// A contact sheet: the real screenshots in a grid, each with its label.
async function sheet(browser, name, title, tiles, columns, theme, pixelated = false) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await blockLive(page);
  const dark = theme === 'dark';
  await page.setContent(`<html><body style="margin:0;padding:24px;font:14px system-ui;background:${dark ? '#1a1d20' : '#f4f6f3'};color:${dark ? '#eee' : '#222'}">
    <h1 style="font-size:18px;margin:0 0 16px">${title}</h1>
    <div style="display:grid;grid-template-columns:repeat(${columns},1fr);gap:16px">${tiles.map(t => `<figure style="margin:0"><img style="width:100%;border-radius:8px;display:block${pixelated ? ';image-rendering:pixelated' : ''}" src="data:image/png;base64,${t.data}"><figcaption style="margin-top:6px;font-size:12px">${t.label}</figcaption></figure>`).join('')}</div></body></html>`);
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name), fullPage: true });
  await page.close();
}

main().catch(error => { console.error(error); process.exit(1); });
