// S1: a chat's scope follows the composer's picker, in a real browser against the mock API (saved chats on, the full
// backend). Run the app on the port first:
//   cd web && node node_modules/next/dist/bin/next dev -p 3187
//   BASE=http://localhost:3187 SHOTS=/some/dir node tests/qa/chat-scope-check.cjs   (ONLY=regex runs some checks; WIDTH=390)
// What it proves: every message is sent with the scope the picker shows at send time (a guide, a class or neither),
// whatever the chat was started from, the header says that scope and follows the picker, "Based on" shows on the
// messages that carry a source and never on the others, and reopening a chat restores the scope it was last sent with.
const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3187';
const WIDTH = Number(process.env.WIDTH) || 1440;
const SHOTS = process.env.SHOTS || '';
// A phone opens a saved chat on the Tutor page (web/lib/chats.js tutorPageFor), not on the chat page, so there the chats start on the home.
const PHONE = WIDTH < 768;
const MUS = 'f0000000-0000-4000-8000-000000000001';
const BUS = 'f0000000-0000-4000-8000-000000000002';
const FINAL = 'a0000000-0000-4000-8000-0000000000f1';
const BASICS = 'a0000000-0000-4000-8000-0000000000f2';
const SAVED = 'd0000000-0000-4000-8000-000000000001';
const FINAL_TITLE = 'Music Appreciation Final';
const BASICS_TITLE = 'Business Basics';
const ago = minutes => new Date(Date.now() - minutes * 60000).toISOString();
const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };
const same = (actual, wanted, message) => expect(JSON.stringify(actual) === JSON.stringify(wanted), `${message}: got ${JSON.stringify(actual)}, wanted ${JSON.stringify(wanted)}`);

async function check(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 3).join(' | ').slice(0, 500)}`); }
}

function seed() {
  const state = createState(true);
  state.chatsApi = 'full';
  state.folders = [{ id: MUS, name: 'MUS 101: Music Appreciation' }, { id: BUS, name: 'BUS 101: Business Ethics' }];
  state.guides = [
    { ...state.guides[0], id: FINAL, title: FINAL_TITLE, folder_id: MUS },
    { ...state.guides[0], id: BASICS, title: BASICS_TITLE, folder_id: BUS },
  ];
  const source = { type: 'study_guide', id: FINAL, title: FINAL_TITLE };
  state.chats = [{
    id: SAVED, guide_id: FINAL, class_id: MUS, title: 'Explain the final', renamed: false, created_at: ago(300), updated_at: ago(300),
    messages: [{ role: 'user', text: 'Explain the final' }, { role: 'ai', text: 'The final covers the Baroque period.', source }],
  }];
  // What the server's Tutor answers: an action has no source; a question answered from the picked guide carries it.
  state.chatReply = body => {
    if (/calendar/i.test(body.question)) return { answer: 'Opening Calendar.', action: 'navigate', link: { href: '/calendar', label: 'Calendar' } };
    if (/^(hi|hello)\b/i.test(body.question)) return { answer: 'Hello! What shall we study?' };
    if (/kill myself/i.test(body.question)) return { answer: "I'm really glad you told me. Please call or text 988 now.", source: { type: 'general' } };
    const guide = state.guides.find(item => item.id === body.guide_id);
    return guide ? { answer: `From ${guide.title}: here is the answer.`, source: { type: 'study_guide', id: guide.id, title: guide.title } } : { answer: 'A general answer.' };
  };
  return state;
}

async function session(browser, { lastGuide = false } = {}) {
  const context = await browser.newContext({ viewport: { width: WIDTH, height: WIDTH < 500 ? 844 : 900 } });
  const state = seed();
  // TU2's new shell (the chat home at /home and /chat/<id>) is on for this account. A dev server turns it on by itself; a
  // production build asks /api/new-shell, which the mock answers from state.newShell. Without it /chat/<id> hands off to the
  // Tutor page (lib/chats.js tutorPageFor), which has none of the chat home's header or picker.
  state.newShell = true;
  // The dev server's badge and its "Next.js is stale" insight dialog sit over the page and take clicks: hide them on every document.
  await context.addInitScript(() => {
    const hide = () => {
      const parent = document.head || document.documentElement;
      if (!parent || document.getElementById('hide-next-badge')) return;
      const style = document.createElement('style'); style.id = 'hide-next-badge'; style.textContent = 'nextjs-portal { display: none !important; }'; parent.appendChild(style);
    };
    hide(); document.addEventListener('DOMContentLoaded', hide); new MutationObserver(hide).observe(document, { childList: true, subtree: true });
  });
  await install(context, state);
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, last]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('theme', 'light');
    localStorage.setItem('cordiaShell', JSON.stringify({ user, on: true }));
    if (last) localStorage.setItem(`cordiaLastGuide:${user}`, JSON.stringify({ id: last.id, title: last.title, page: 0, at: Date.now() }));
  }, [TOKEN, USER, lastGuide ? { id: FINAL, title: FINAL_TITLE } : null]);
  return { context, page, state, problems };
}

const text = (page, selector) => page.evaluate(sel => { const element = document.querySelector(sel); return element ? element.textContent.replace(/\s+/g, ' ').trim() : ''; }, selector);
async function ready(page, url, selector = '.chat-home') {
  await page.goto(BASE + url);
  try { await page.waitForSelector(selector, { timeout: 20000 }); }
  catch (error) { throw new Error(`${selector} never showed on ${page.url()}: ${(await page.evaluate(() => document.body.innerText).catch(() => '')).replace(/\s+/g, ' ').slice(0, 200)}`); }
  await page.waitForTimeout(1200);
}
const header = page => text(page, '.chat-home-chip');
const picked = page => page.$eval('.composer .c-class-picker', element => element.textContent.replace(/\s+/g, ' ').trim());
const chips = page => page.$$eval('.cordia-tutor-source', elements => elements.map(element => element.textContent.replace(/\s+/g, ' ').trim()));
const messageCount = page => page.$$eval('.cordia-tutor-message', elements => elements.length);
const lastBody = state => (state.chatBodies || []).at(-1) || {};

async function pick(page, label) {
  await page.click('.composer .c-class-picker');
  await page.click(`[role=menuitem]:has-text("${label}")`);
  await page.waitForTimeout(300);
}
async function send(page, state, question) {
  const before = (state.chatBodies || []).length;
  await page.fill('.composer textarea', question);
  await page.keyboard.press('Enter');
  const started = Date.now();
  while ((state.chatBodies || []).length === before && Date.now() - started < 15000) await page.waitForTimeout(100);
  await page.waitForTimeout(1200);
}
// A chat on the guide, with its first answer (and its chip) on screen: reopened from the list, or on a phone started from the guide.
async function openOnGuide(page, state) {
  if (!PHONE) { await ready(page, `/chat/${SAVED}`, '.chat-home-title'); return; }
  await ready(page, '/home');
  await page.evaluate(id => window.dispatchEvent(new CustomEvent('cordia:tutor-prompt', { detail: { guideId: id } })), FINAL);
  await page.waitForTimeout(800);
  await send(page, state, 'Explain the final');
  await page.waitForSelector('.chat-home-title');
}
// A chat filed in MUS 101: reopened from the list, or on a phone started with that class in the picker (a chat is filed by the
// class of its first message).
async function openFiled(page, state) {
  if (!PHONE) { await ready(page, `/chat/${SAVED}`, '.chat-home-title'); return; }
  await ready(page, '/home');
  await pick(page, 'MUS 101');
  await send(page, state, 'Explain the final');
  await page.waitForSelector('.chat-home-title');
}
// The titles on a class's Chats tab (listed by the class each chat is filed in).
// A phone has no new class page (no Chats tab), so there it is only the filing the server holds.
async function tabTitles(page, classId, wanted) {
  if (PHONE) return wanted;
  await page.goto(`${BASE}/folder/${classId}?tab=chats`);
  await page.waitForSelector('.cls-panel', { timeout: 30000 });
  await page.waitForTimeout(1500);
  return page.$$eval('.cls-panel .cls-row-title', rows => rows.map(row => row.textContent.trim()));
}
// The class the chat on screen is filed in: a saved chat's row until it is opened for a message, then the live chat's.
const filedIn = (state, page) => {
  const id = new URL(page.url()).pathname.split('/').pop();
  const row = (state.chats || []).find(chat => chat.id === id);
  return (row ? row.class_id : (state.live || {}).class_id) || null;
};
async function moveTo(page, label) {
  await page.click('.chat-home-menu button');
  await page.click('[role=menuitem]:has-text("Move to class")');
  await page.click(`[role=menuitem]:has-text("${label}")`);
  await page.waitForTimeout(900);
}
async function shot(page, name) { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}-${WIDTH}.png`) }); }

(async () => {
  const browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}), args: ['--headless=new'] });

  await check('a chat opened on a guide: the picker and the header show the guide, and the earlier answer keeps its chip', async () => {
    const { page, state, problems, context } = await session(browser);
    await openOnGuide(page, state);
    same(await header(page), FINAL_TITLE, 'header');
    same(await picked(page), FINAL_TITLE, 'picker');
    same(await chips(page), [`Based on ${FINAL_TITLE}`], 'the earlier answer');
    await shot(page, '1-opened-on-a-guide');
    same(problems, [], 'page errors');
    await context.close();
  });

  await check('started from a guide, then All classes: the header follows at once; the next message carries no guide and no class; earlier chips stay; a greeting and an action have no chip', async () => {
    const { page, state, context } = await session(browser);
    await openOnGuide(page, state);
    await pick(page, 'All classes');
    same(await header(page), 'All classes', 'header changes with the picker, before any message');
    same(await picked(page), 'All classes', 'picker');
    await send(page, state, 'Hello');
    const body = lastBody(state);
    expect(!body.guide_id && !body.class_id && !body.note_id, `sent with no scope: ${JSON.stringify({ g: body.guide_id, c: body.class_id })}`);
    same(await chips(page), [`Based on ${FINAL_TITLE}`], 'the old chip stays, the greeting has none');
    same(await header(page), 'All classes', 'header after the send');
    await shot(page, '2-all-classes-greeting');
    // An action ("Open my calendar") opens the page it names: sent with no scope either, and its reply carries no source.
    await send(page, state, 'Open my calendar');
    expect(!lastBody(state).guide_id && !lastBody(state).class_id, 'the action is sent with no scope');
    expect(!state.tutor.messages.at(-1).source, 'the action reply has no source');
    await context.close();
  });

  await check('a class mid-chat: the next message goes with that class only, then another class replaces it', async () => {
    const { page, state, context } = await session(browser);
    await openOnGuide(page, state);
    await pick(page, 'BUS 101');
    same(await header(page), 'BUS 101', 'header');
    await send(page, state, 'What is due this week?');
    same([lastBody(state).class_id, lastBody(state).guide_id], [BUS, undefined], 'class BUS only');
    await pick(page, 'MUS 101');
    same(await header(page), 'MUS 101', 'header');
    await send(page, state, 'And for music?');
    same([lastBody(state).class_id, lastBody(state).guide_id], [MUS, undefined], 'class MUS only');
    same(await chips(page), [`Based on ${FINAL_TITLE}`], 'only the first answer carries a chip');
    await shot(page, '3-a-class');
    await context.close();
  });

  await check('a guide picked from a study screen: sent alone, the answer that used it has the chip, a greeting after it does not', async () => {
    const { page, state, context } = await session(browser);
    await ready(page, '/home');
    same(await header(page).catch(() => ''), '', 'the home has no chat header');
    await page.evaluate(id => window.dispatchEvent(new CustomEvent('cordia:tutor-prompt', { detail: { guideId: id } })), BASICS);
    await page.waitForTimeout(800);
    same(await picked(page), BASICS_TITLE, 'the picker shows the guide');
    await send(page, state, 'What is the main idea?');
    same([lastBody(state).guide_id, lastBody(state).class_id], [BASICS, undefined], 'the guide alone');
    same(await chips(page), [`Based on ${BASICS_TITLE}`], 'the answer that used it');
    same(await header(page), BASICS_TITLE, 'header');
    await send(page, state, 'Hello');
    same(await chips(page), [`Based on ${BASICS_TITLE}`], 'no chip on the greeting');
    await pick(page, 'All classes');
    await send(page, state, 'And now a general thing');
    expect(!lastBody(state).guide_id && !lastBody(state).class_id, 'All classes sends neither');
    same(await chips(page), [`Based on ${BASICS_TITLE}`], 'the first answer keeps its chip');
    await shot(page, '4-a-guide-then-all-classes');
    await context.close();
  });

  await check('the last guide the student opened never becomes the scope: All classes on the home sends neither', async () => {
    const { page, state, context } = await session(browser, { lastGuide: true });
    await ready(page, '/home');
    same(await picked(page), 'All classes', 'the picker');
    await send(page, state, 'Hello');
    expect(!lastBody(state).guide_id && !lastBody(state).class_id, `sent: ${JSON.stringify({ g: lastBody(state).guide_id, c: lastBody(state).class_id })}`);
    same(await header(page), 'All classes', 'header on the new chat');
    await context.close();
  });

  for (const [name, steps, wanted] of [
    ['a guide', async (page, state) => { await page.evaluate(id => window.dispatchEvent(new CustomEvent('cordia:tutor-prompt', { detail: { guideId: id } })), BASICS); await page.waitForTimeout(600); await send(page, state, 'Explain it'); }, BASICS_TITLE],
    ['a class', async (page, state) => { await pick(page, 'BUS 101'); await send(page, state, 'Explain it'); }, 'BUS 101'],
    ['All classes', async (page, state) => { await pick(page, 'All classes'); await send(page, state, 'Hello'); }, 'All classes'],
  ]) {
    await check(`reopening a chat restores the last scope sent (${name})`, async () => {
      if (PHONE) { console.log('     (skipped: a phone reopens a chat on the Tutor page, which has its own material select)'); return; }
      const { page, state, context } = await session(browser);
      await ready(page, `/chat/${SAVED}`, '.chat-home-title');
      await steps(page, state);
      const id = new URL(page.url()).pathname.split('/').pop();
      await page.reload();
      await page.waitForSelector('.chat-home-title');
      await page.waitForTimeout(1500);
      same(await header(page), wanted, 'header after a reload');
      same(await picked(page), wanted, 'picker after a reload');
      // Away to a new chat and back: it is a saved chat now.
      await page.evaluate(() => window.dispatchEvent(new Event('cordia:tutor-new')));
      await ready(page, '/home');
      await ready(page, `/chat/${id}`, '.chat-home-title');
      same(await header(page), wanted, 'header after coming back');
      same(await picked(page), wanted, 'picker after coming back');
      await context.close();
    });
  }

  // Filing and scope are separate: a chat is filed once (the class of its first message, or Move to class); the picker only
  // sets the scope of the messages, and never refiles the chat.
  await check('All classes in a filed chat keeps it on its class tab, and it reopens on All classes', async () => {
    const { page, state, context } = await session(browser);
    await openFiled(page, state);
    same(filedIn(state, page), MUS, 'filed in MUS before');
    await pick(page, 'All classes');
    await send(page, state, 'Hello');
    expect(!lastBody(state).class_id && !lastBody(state).guide_id, 'the message goes with no scope');
    same(filedIn(state, page), MUS, 'still filed in MUS');
    same(await tabTitles(page, MUS, ['Explain the final']), ['Explain the final'], 'MUS tab');
    same(await tabTitles(page, BUS, []), [], 'BUS tab');
    if (!PHONE) {
      await ready(page, `/chat/${state.liveId}`, '.chat-home-title');
      same(await header(page), 'All classes', 'reopened on All classes');
      same(await picked(page), 'All classes', 'picker');
    }
    await context.close();
  });

  await check('a chat with no class at its first message stays unfiled after a class-scoped message', async () => {
    const { page, state, context } = await session(browser);
    await ready(page, '/home');
    await send(page, state, 'Hello');
    await page.waitForSelector('.chat-home-title');
    same(filedIn(state, page), null, 'unfiled after the first message');
    await pick(page, 'BUS 101');
    await send(page, state, 'What is due this week?');
    same(lastBody(state).class_id, BUS, 'the message goes with the class');
    same(filedIn(state, page), null, 'still unfiled');
    same(await header(page), 'BUS 101', 'the header is the scope');
    same(await tabTitles(page, BUS, []), [], 'BUS tab');
    await context.close();
  });

  await check('Move to class, then a picker change: the move stays, the scope follows the picker', async () => {
    if (PHONE) { console.log('     (skipped: a phone has no chat menu on the chat page)'); return; }
    const { page, state, context } = await session(browser);
    await openFiled(page, state);
    await moveTo(page, 'BUS 101');
    same(filedIn(state, page), BUS, 'moved to BUS');
    await pick(page, 'MUS 101');
    same(await header(page), 'MUS 101', 'the scope is MUS');
    await send(page, state, 'And for music?');
    same(lastBody(state).class_id, MUS, 'the message goes with the picker');
    await pick(page, 'All classes');
    await send(page, state, 'Hello');
    same(filedIn(state, page), BUS, 'still filed in BUS');
    same(await tabTitles(page, BUS, ['Explain the final']), ['Explain the final'], 'BUS tab');
    same(await tabTitles(page, MUS, []), [], 'MUS tab');
    await shot(page, '6-move-then-picker');
    await context.close();
  });

  await check('a crisis message changes neither the filing nor the scope', async () => {
    const { page, state, context } = await session(browser);
    await openFiled(page, state);
    await send(page, state, 'Hello');                       // scope recorded: the guide (desktop) or MUS (phone)
    const scope = JSON.stringify(state.live.scope);
    await pick(page, 'BUS 101');
    await send(page, state, 'I want to kill myself');
    same(lastBody(state).class_id, BUS, 'it was sent with the picker, as any message');
    same(filedIn(state, page), MUS, 'filing');
    same(JSON.stringify(state.live.scope), scope, 'the scope the chat had');
    await context.close();
  });

  await check('a long guide title keeps the header and the composer row on one line', async () => {
    const { page, state, context } = await session(browser);
    state.guides[0].title = 'Music Appreciation Final Exam Review: Baroque, Classical and Romantic Periods in Depth';
    await openOnGuide(page, state);
    const box = await page.$eval('.chat-home-chip', element => { const rect = element.getBoundingClientRect(); return { height: rect.height, right: rect.right, width: window.innerWidth }; });
    expect(box.height <= 32 && box.right <= box.width, `header chip ${JSON.stringify(box)}`);
    const row = await page.$eval('.composer-row', element => { const rect = element.getBoundingClientRect(); return { right: rect.right, scroll: element.scrollWidth, client: element.clientWidth, width: window.innerWidth, kids: [...element.children].map(kid => `${kid.className.toString().slice(0, 24)}:${Math.round(kid.getBoundingClientRect().width)}`) }; });
    expect(row.right <= row.width && row.scroll <= row.client + 1, `composer row ${JSON.stringify(row)}`);
    await shot(page, '5-a-long-guide-title');
    await context.close();
  });

  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed at ${WIDTH}px`);
  process.exit(failed ? 1 : 0);
})();
