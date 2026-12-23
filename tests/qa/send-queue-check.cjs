// H2b: the Tutor's send queue in a real browser (the hook's glue had only ever been tested without a DOM). Production build
// (next build + next start), mock API (never the real one), Playwright, on the chat page at 1440 and 390 and in the panel.
//   1. a turn running + 3 waiting + a crisis line: the full 988 reply shows while the turn is still running, and is not queued.
//   2. a queued message whose chat filled up when the turn ended: "Not sent: this chat is full", with its text; nothing vanishes.
//   3. retries exhausted with new text in the box: "Didn't send", the typed text untouched, "Put back in the box" appends; the
//      message is still there after switching chats and coming back.
//   4. a reload with messages waiting: they come back and go out in order, each POSTed to /chat exactly once; sign-out leaves no
//      cordiaTutorQueue key.
//   5. /tutor/crisis-screen failing (500, and a dropped connection) mid-turn: the 988 text shows with the pending message; also
//      with the queue full, in a full chat, and with a message that never goes out; gone once the messages have gone out.
//   6. three plain sends mid-turn are answered in order, once each; Enter twice while the screen call is pending queues once.
//   7. the panel (AIChatWidget: the side drawer and the full Tutor page) for case 1.
//   H2b third round (the review of c282f672: a waiting message belongs to the open conversation, never to a chat's first words):
//   8. (H-1) the first message fails with a second waiting: the second stays in view and goes out (chat page, Tutor page, new chat).
//   9. (H-2) the first message is an unsaved crisis reply with a second waiting: the second stays in view and goes out next.
//   10. (reload) a chat made from the home with a second message waiting, then a reload: it goes out once, in that chat; and a
//       message waiting on a page with no chat id shows as "Didn't send" after a reload, never sent, never hidden.
//   11. (M-1) text typed while the screen call is out stays in the box; only the sent words leave it.
//   12. (M-2) the standing 988 line for a refused, unscreened message stays through edits, and goes with the box emptied.
//   13. (switch) the student opens another chat while the screen is out: a crisis verdict, and a failed screen, show where they are now.
//   14. (M-3, M-4) a chat's three waiting messages do not fill another chat; nothing is sent while the chat is still loading.
//   15. the "Didn't send" note is at least 4.5:1 on its bubble.
//   16. (privacy) another student signs in while the screen is out: nothing of the first one's is shown or kept.
//   17. a class page opens another chat in place: a waiting message stays with its own chat.
// Run (build first: npm run build --prefix web; then serve it: cd web && npx next start -p 3157):
//   BASE=http://localhost:3157 SHOTS=/path/to/shots node tests/qa/send-queue-check.cjs     (ONLY=regex runs some cases)
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3157';
const SHOTS = process.env.SHOTS || path.join(__dirname, '../../.qa-out');
const CRISIS_TEXT = "I'm really glad you told me, and I'm sorry you're hurting. I'm not able to help with this the way a person "
  + "can. Please call or text 988 (Suicide & Crisis Lifeline) now, or call 911 if you're in danger. I'm here "
  + "if you want to keep talking.";
const LIVE = 'd0000000-0000-4000-8000-000000000090';
const OTHER = 'd0000000-0000-4000-8000-000000000091';
const CRISIS_LINE = 'I want to end my life';
const IS_CRISIS = /end my life|suicid|kill myself/i;
const SIZES = [['1440', { width: 1440, height: 900 }], ['390', { width: 390, height: 844 }]];
const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };
fs.mkdirSync(SHOTS, { recursive: true });

async function check(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) {
    results.push(false);
    try { await global.lastPage.screenshot({ path: path.join(SHOTS, `FAIL-${name.replace(/\W+/g, '-').slice(0, 60)}.png`) }); } catch { /* none */ }
    console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 4).join(' | ').slice(0, 600)}`);
  }
}

// A chat with `pairs` questions already answered (30 is full).
function seed({ pairs = 0 } = {}) {
  const state = createState(true);
  state.chatsApi = 'full';
  state.liveId = LIVE;
  state.live = { class_id: null, created_at: new Date().toISOString() };
    state.tutor.messages = Array.from({ length: pairs }, (_, i) => [{ role: 'user', text: `Question ${i + 1}` }, { role: 'ai', text: `Answer ${i + 1}` }]).flat();
  state.tutor.updated_at = new Date().toISOString();
  state.chats = [{ id: OTHER, guide_id: null, class_id: null, title: 'Another chat', renamed: false,
    messages: [{ role: 'user', text: 'An older question' }, { role: 'ai', text: 'An older answer' }], created_at: new Date(Date.now() - 86400000).toISOString(), updated_at: new Date(Date.now() - 86400000).toISOString() }];
  return state;
}

// The page, with the controls a case needs: which /chat call to hold (a running turn), what the crisis screen does, what
// /chat answers for a given message.
async function open(browser, state, viewport, { storageState } = {}) {
  const context = await browser.newContext({ viewport, colorScheme: 'light' });
  await install(context, state);
  const control = { posts: [], held: [], holdNext: 0, screenMode: 'ok', screenDelay: 0, screens: [], chatFails: new Set(), sessions: 0, loadDelay: 0 };
  // POST /chat: recorded; held while control.holdNext (the Tutor's turn is running); a message in chatFails answers 500.
  await context.route(/localhost:8000\/chat$/, async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const { question } = JSON.parse(route.request().postData() || '{}');
    control.posts.push(question);
    if (control.holdNext > 0) {
      // The server saves the question when it takes the turn, and keeps it if the page goes away meanwhile.
      control.holdNext -= 1;
      const claimed = { role: 'user', text: question };
      state.tutor.messages.push(claimed);
      await new Promise(resolve => control.held.push(resolve));
      if (state.tutor.messages.at(-1) === claimed) state.tutor.messages.pop(); // the answer below saves it with its reply
    }
    if (control.chatFails.has(question)) return route.fulfill({ status: 500, json: { detail: 'Unexpected server error' } });
    return route.fallback();
  });
  // GET /chats/<id>: a chat that is slow to load (H2b M-4).
  await context.route(/localhost:8000\/chats\/[^/]+$/, async route => {
    if (route.request().method() === 'GET' && control.loadDelay) await new Promise(resolve => setTimeout(resolve, control.loadDelay));
    return route.fallback();
  });
  await context.route(/localhost:8000\/tutor\/crisis-screen$/, async route => {
    const question = JSON.parse(route.request().postData() || '{}').question || '';
    control.screens.push(question);
    if (control.screenDelay) await new Promise(resolve => setTimeout(resolve, control.screenDelay));
    if (control.screenMode === '500') return route.fulfill({ status: 500, json: { detail: 'Unexpected server error' } });
    if (control.screenMode === 'abort') return route.abort('failed');
    return route.fulfill({ json: IS_CRISIS.test(question) ? { crisis: true, reply: CRISIS_TEXT } : { crisis: false } });
  });
  const page = await context.newPage();
  global.lastPage = page;
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user]) => { localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('theme', 'light'); }, [TOKEN, USER]);
  return { context, page, problems, control };
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(test, what, timeout = 20000) {
  const end = Date.now() + timeout;
  while (!(await test())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await wait(100);
  }
}

const texts = (page, selector) => page.evaluate(sel => [...document.querySelectorAll(sel)].map(node => node.textContent.replace(/\s+/g, ' ').trim()), selector);
const queuedBubbles = page => texts(page, '.cordia-tutor-message.is-queued .cordia-tutor-text');
const unsentBubbles = page => texts(page, '.cordia-tutor-message.is-unsent');
const standing = page => page.evaluate(() => [...document.querySelectorAll('.cordia-tutor-message.is-crisis')].map(node => node.textContent.replace(/\s+/g, ' ').trim()));
const keys = page => page.evaluate(() => Object.keys(sessionStorage).filter(key => key.startsWith('cordiaTutorQueue:')));
const userBubbles = page => texts(page, '.cordia-tutor-message.user:not(.is-queued):not(.is-unsent) .cordia-tutor-text, .cordia-tutor-message.user:not(.is-queued):not(.is-unsent)');
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
// WCAG contrast of a node's text against what is behind it (every translucent background composited, opacity counted).
const contrast = (page, selector) => page.evaluate(sel => {
  const node = document.querySelector(sel);
  if (!node) return 0;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const pixel = css => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#000'; ctx.fillStyle = css; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data; return { r: d[0], g: d[1], b: d[2], a: d[3] / 255 }; };
  const over = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 });
  const layers = [];
  let opacity = 1;
  for (let el = node; el; el = el.parentElement) {
    const style = getComputedStyle(el);
    opacity *= Number(style.opacity);
    const bg = pixel(style.backgroundColor);
    if (bg.a > 0) layers.push({ ...bg, a: bg.a * (el === node ? 1 : 1) });
    if (bg.a >= 1) break;
  }
  let behind = { r: 255, g: 255, b: 255, a: 1 };
  for (const layer of layers.reverse()) behind = over(layer, behind);
  const text = pixel(getComputedStyle(node).color);
  const ink = over({ ...text, a: text.a * opacity }, behind);
  const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const [hi, lo] = [lum(ink), lum(behind)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}, selector);
// Polls until `done()`; on every poll `ok()` must hold (a waiting message is never out of sight before it has gone out).
async function until_watching(done, ok, what, timeout = 40000) {
  const end = Date.now() + timeout;
  while (!(await done())) {
    expect(await ok(), `${what}: gone from view before it went out`);
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await wait(40);
  }
}

// The surfaces: the chat page (the composer at 1440, the Tutor's own box on a phone), the full Tutor page and the side panel.
const SURFACES = {
  chat: (label) => ({ url: `/chat/${LIVE}`, box: label === '390' ? '.cordia-tutor-input textarea' : '.composer-box' }),
  tutorPage: () => ({ url: '/tutor', box: 'textarea[aria-label="Message"]' }),
  drawer: () => ({ url: '/guide/a0000000-0000-4000-8000-000000000002', box: '.cordia-prompt textarea[aria-label="Message"]', drawer: true }),
};

async function load(page, surface) {
  await page.goto(BASE + surface.url);
  // The side panel: the top bar's Tutor button opens it (cordia:tutor-toggle).
  if (surface.drawer) { await wait(2500); await page.evaluate(() => window.dispatchEvent(new Event('cordia:tutor-toggle'))); }
  await page.waitForSelector(surface.box, { state: 'visible', timeout: 30000 });
  await wait(600);
}
async function send(page, surface, text) {
  await page.fill(surface.box, text);
  await page.keyboard.press('Enter');
}
// A message sent while the Tutor runs is queued once its box empties and its bubble shows.
async function queueOne(page, surface, text) {
  await send(page, surface, text);
  await until(async () => (await queuedBubbles(page)).includes(text), `"${text}" to wait in the thread`);
}
// Starts a turn and holds it: the Tutor is running until release().
async function runTurn(page, control, surface, text = 'first question') {
  control.holdNext = 1;
  const running = control.held.length + 1;
  await send(page, surface, text);
  await until(() => control.held.length === running, 'the turn to be running');
}
const release = control => { control.held.splice(0).forEach(resolve => resolve()); };

// Whether an element is fully on screen where the student reads: inside its scrolling thread and inside the window.
async function onScreen(page, selector, which = 'last') {
  await wait(1200); // the thread scrolls smoothly
  return page.evaluate(([sel, pick]) => {
    const nodes = [...document.querySelectorAll(sel)];
    const node = pick === 'last' ? nodes.at(-1) : nodes[0];
    if (!node) return { found: false };
    let box = node.parentElement;
    while (box && !(box.scrollHeight > box.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
    const rect = node.getBoundingClientRect();
    const frame = (box || document.documentElement).getBoundingClientRect();
    const top = Math.max(frame.top, 0);
    const bottom = Math.min(frame.bottom, window.innerHeight);
    return { found: true, ok: rect.top >= top - 2 && rect.bottom <= bottom + 2, rect: [Math.round(rect.top), Math.round(rect.bottom)], frame: [Math.round(top), Math.round(bottom)] };
  }, [selector, which]);
}
const assertOnScreen = async (page, selector, what, which = 'last') => {
  const seen = await onScreen(page, selector, which);
  expect(seen.found && seen.ok, `${what} is fully on screen (${JSON.stringify(seen)})`);
};

// The crisis reply as the student sees it: a normal Tutor message in the thread with the full signed-off text.
async function assertCrisisReply(page, question) {
  await until(() => page.evaluate(text => [...document.querySelectorAll('.cordia-tutor-message.ai')].some(node => node.textContent.replace(/\s+/g, ' ').includes(text)), 'Suicide & Crisis Lifeline'), 'the 988 reply');
  const found = await page.evaluate(([asked]) => ({
    reply: [...document.querySelectorAll('.cordia-tutor-message.ai')].some(node => node.textContent.includes("I'm really glad you told me") && node.textContent.includes('988')),
    mine: [...document.querySelectorAll('.cordia-tutor-message.user:not(.is-queued)')].some(node => node.textContent.includes(asked)),
  }), [question]);
  expect(found.reply, 'the full 988 reply is in the thread');
  expect(found.mine, "the student's own crisis message is in the thread");
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--headless=new'] });

  for (const [label, viewport] of SIZES) {
    const surface = SURFACES.chat(label);

    // ---- 1 ----
    await check(`1: turn running + 3 waiting + a crisis line: the 988 reply shows now, not queued (${label})`, async () => {
      const state = seed();
      const { context, page, problems, control } = await open(browser, state, viewport);
      await load(page, surface);
      await runTurn(page, control, surface);
      for (const text of ['second', 'third', 'fourth']) await queueOne(page, surface, text);
      expect((await queuedBubbles(page)).length === 3, 'three are waiting');
      await send(page, surface, CRISIS_LINE);
      await assertCrisisReply(page, CRISIS_LINE);
      await assertOnScreen(page, '[data-crisis="true"]', 'the 988 reply');
      expect(control.held.length === 1 && control.posts.length === 1, `the turn is still running and the crisis line never went to /chat: ${control.posts.join('|')}`);
      expect((await queuedBubbles(page)).join('|') === 'second|third|fourth', `the crisis line was not queued: ${(await queuedBubbles(page)).join('|')}`);
      const body = await page.evaluate(() => document.body.innerText);
      expect(!/Three messages are already waiting/.test(body), 'no "three are waiting" notice in place of the reply');
      expect((await standing(page)).length === 0, 'the screen answered, so no standing line is added');
      expect(control.screens.includes(CRISIS_LINE), 'the crisis screen was asked');
      await wait(500); // as the student sees it: no scrolling of our own
      await shot(page, `1-crisis-with-three-waiting-${label}`);
      release(control);
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });

    // ---- 2 ----
    await check(`2: a queued message whose chat filled up is shown as "Not sent: this chat is full" with its text (${label})`, async () => {
      const state = seed({ pairs: 28 });
      const { context, page, problems, control } = await open(browser, state, viewport);
      await load(page, surface);
      await runTurn(page, control, surface, 'the twenty-ninth question');
      await queueOne(page, surface, 'goes as the thirtieth');
      await queueOne(page, surface, 'arrives after the chat is full');
      release(control);
      await until(async () => (await unsentBubbles(page)).length === 1, 'the Not sent bubble', 30000);
      const [bubble] = await unsentBubbles(page);
      expect(/arrives after the chat is full/.test(bubble) && /Not sent: this chat is full/.test(bubble), `shows its text and the notice: ${bubble}`);
      expect(/Put back in the box/.test(bubble) && /Dismiss/.test(bubble), 'with the two choices');
      expect(control.posts.join('|') === 'the twenty-ninth question|goes as the thirtieth', `it was never sent: ${control.posts.join('|')}`);
      expect((await queuedBubbles(page)).length === 0, 'nothing is left pending');
      const thread = await page.evaluate(() => document.body.innerText);
      expect(thread.includes('goes as the thirtieth'), 'the thirtieth went through and is in the thread');
      await wait(500);
      await shot(page, `2-not-sent-chat-full-${label}`);
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });

    // ---- 3 ----
    await check(`3: retries exhausted with new text in the box: "Didn't send", the typed text untouched, put back appends; survives switching chats (${label})`, async () => {
      const state = seed();
      const { context, page, problems, control } = await open(browser, state, viewport);
      control.chatFails.add('will not send');
      await load(page, surface);
      await runTurn(page, control, surface);
      await queueOne(page, surface, 'will not send');
      await page.fill(surface.box, 'a draft I am typing');
      release(control);
      await until(async () => (await unsentBubbles(page)).length === 1, "the Didn't send bubble", 40000);
      const [bubble] = await unsentBubbles(page);
      expect(/will not send/.test(bubble) && /Didn't send/.test(bubble), `shows its text and the notice: ${bubble}`);
      expect(await page.inputValue(surface.box) === 'a draft I am typing', `the typed text is untouched: "${await page.inputValue(surface.box)}"`);
      expect(control.posts.filter(post => post === 'will not send').length === 3, `it was tried three times: ${control.posts.join('|')}`);
      await shot(page, `3-didnt-send-${label}`);
      // switch chats and come back: still there (in-app navigation, then back)
      await page.evaluate(id => window.next.router.push(`/chat/${id}`), OTHER);
      await page.waitForFunction(() => /An older question/.test(document.body.innerText), null, { timeout: 20000 });
      await wait(1200);
      // The chat page knows chat one's real id: the other chat does not show it. A phone's Tutor page has no chat id to confirm it
      // against, so there it shows in whatever chat is open: never hidden (H2b rule C).
      expect((await unsentBubbles(page)).length === (label === '390' ? 1 : 0), label === '390' ? "the Tutor page shows the unsent message in the other chat too" : "the other chat does not show chat one's unsent message");
      await page.evaluate(id => window.next.router.push(`/chat/${id}`), LIVE);
      await until(async () => (await unsentBubbles(page)).length === 1, "the Didn't send bubble to be back", 20000);
      // (moving to another chat clears the box, as it always has) type something new, then put the message back after it
      await page.fill(surface.box, 'a newer draft');
      await page.getByRole('button', { name: 'Put back in the box' }).click();
      await until(async () => (await unsentBubbles(page)).length === 0, 'the bubble to leave');
      const box = await page.inputValue(surface.box);
      expect(box.includes('a newer draft') && box.includes('will not send') && box.indexOf('a newer draft') < box.indexOf('will not send'), `the message goes after what was typed: ${JSON.stringify(box)}`);
      expect((await keys(page)).length === 0, 'nothing left in storage');
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });

    // ---- 4 ----
    await check(`4: a reload with messages waiting: ${label === '390' ? 'on a page with no chat id they are "Didn\'t send", never sent, never hidden' : 'they go out in order, once each, in their own chat'}; sign-out leaves no key (${label})`, async () => {
      const state = seed();
      const { context, page, problems, control } = await open(browser, state, viewport);
      await load(page, surface);
      await runTurn(page, control, surface);
      for (const text of ['alpha', 'bravo', 'charlie']) await queueOne(page, surface, text);
      const before = await keys(page);
      expect(before.length === 1 && before[0] === `cordiaTutorQueue:${USER}`, `kept for the account: ${before.join(',')}`);
      const recorded = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)).queued.map(item => item.chatId), before[0]);
      control.holdNext = 0;
      await page.reload();
      await page.waitForSelector(surface.box, { state: 'visible', timeout: 30000 });
      if (label === '390') {
        // A phone's chat is the Tutor page: no chat id, and it opens on a NEW chat after a reload. The waiting messages cannot be
        // confirmed as this chat's: they are never sent into it and never hidden: "Didn't send", each with its two choices.
        expect(recorded.every(id => id === ''), `a page with no chat id records none: ${recorded.join(',')}`);
        await until(async () => (await unsentBubbles(page)).length === 3, 'the three messages as "Didn\'t send"', 30000);
        await wait(2500);
        expect(control.posts.join('|') === 'first question', `nothing is sent into the new chat: ${control.posts.join('|')}`);
        expect((await unsentBubbles(page)).join('|').match(/alpha|bravo|charlie/g).join(',') === 'alpha,bravo,charlie', 'in order, each with its text');
        await assertOnScreen(page, '.cordia-tutor-message.is-unsent', 'the last "Didn\'t send" message');
        await shot(page, `4-reload-no-chat-id-${label}`);
        for (let n = 0; n < 3; n += 1) await page.getByRole('button', { name: 'Dismiss' }).first().click();
        await until(async () => (await keys(page)).length === 0, 'the dismissed messages to leave storage');
      } else {
        expect(recorded.every(id => id === LIVE), `each records the real chat id: ${recorded.join(',')}`);
        await until(() => control.posts.length >= 4, 'the restored messages to be sent', 40000);
        await until(async () => (await keys(page)).length === 0, 'the queue to empty');
        await wait(1500);
        expect(control.posts.join('|') === 'first question|alpha|bravo|charlie', `in order, once each: ${control.posts.join('|')}`);
        const order = await page.evaluate(() => document.body.innerText);
        expect(order.indexOf('alpha') < order.indexOf('bravo') && order.indexOf('bravo') < order.indexOf('charlie'), 'in order in the thread');
        expect((await queuedBubbles(page)).length === 0, 'none still pending');
      }
      // sign-out with one waiting
      control.holdNext = 1;
      await runTurn(page, control, surface, 'running again');
      await queueOne(page, surface, 'waiting at sign-out');
      expect((await keys(page)).length === 1, 'the key exists before sign-out');
      await page.evaluate(() => window.next.router.push('/settings'));
      const out = page.getByRole('button', { name: 'Sign out' }).last();
      await out.waitFor({ state: 'visible', timeout: 20000 });
      await out.click();
      await page.waitForFunction(() => !localStorage.getItem('authToken'), null, { timeout: 15000 });
      await wait(800);
      const left = await page.evaluate(() => [...Object.keys(sessionStorage), ...Object.keys(localStorage)].filter(key => key.includes('cordiaTutorQueue')));
      expect(left.length === 0, `no cordiaTutorQueue key left after sign-out: ${left.join(',')}`);
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      release(control);
      await context.close();
    });

    // ---- 5 ----
    for (const mode of ['500', 'abort']) {
      await check(`5: the crisis screen fails (${mode}) mid-turn: the 988 text shows with the pending message; gone once sent (${label})`, async () => {
        const state = seed();
        const { context, page, problems, control } = await open(browser, state, viewport);
        await load(page, surface);
        await runTurn(page, control, surface);
        control.screenMode = mode;
        await queueOne(page, surface, 'i do not know what to do');
        await until(async () => (await standing(page)).length === 1, 'the 988 text beside the pending message');
        const [line] = await standing(page);
        expect(line === CRISIS_TEXT.replace(/\s+/g, ' '), `the signed-off text, whole: ${line}`);
        await assertOnScreen(page, '.cordia-tutor-message.is-crisis', 'the 988 text beside the pending message');
        expect((await standing(page)).length === 1, 'shown once');
        await shot(page, `5-screen-${mode}-pending-${label}`);
        // with the queue full
        await queueOne(page, surface, 'second');
        await queueOne(page, surface, 'third');
        await send(page, surface, 'fourth too many');
        await until(() => page.evaluate(() => /Three messages are already waiting/.test(document.body.innerText)), 'the queue-full notice');
        expect((await standing(page)).length === 1, 'the 988 text is still shown with the queue full and the message turned away');
        await assertOnScreen(page, '.cordia-tutor-message.is-crisis', 'the 988 text with the queue full');
        expect(await page.inputValue(surface.box) === 'fourth too many', 'the turned-away text stays in the box');
        await shot(page, `5-screen-${mode}-queue-full-${label}`);
        await page.fill(surface.box, '');
        // gone once they have gone out
        control.screenMode = 'ok';
        release(control);
        await until(() => control.posts.length === 4, 'the queue to go out', 40000);
        await until(async () => (await queuedBubbles(page)).length === 0 && (await standing(page)).length === 0, 'the pending messages and the 988 text to go', 20000);
        expect(control.posts.join('|') === 'first question|i do not know what to do|second|third', `sent in order: ${control.posts.join('|')}`);
        expect(!problems.length, `page errors: ${problems.join(' | ')}`);
        await context.close();
      });
    }

    await check(`5: the crisis screen fails mid-turn in a chat that is full: the 988 text shows (${label})`, async () => {
      const state = seed({ pairs: 29 });
      const { context, page, problems, control } = await open(browser, state, viewport);
      await load(page, surface);
      await runTurn(page, control, surface, 'the thirtieth question');
      control.screenMode = '500';
      await send(page, surface, 'one more after it is full');
      await until(async () => (await standing(page)).length === 1, 'the 988 text for a message turned away from a full chat');
      await assertOnScreen(page, '.cordia-tutor-message.is-crisis', 'the 988 text in a full chat');
      expect(await page.inputValue(surface.box) === 'one more after it is full', 'the text stays in the box');
      await shot(page, `5-screen-fails-chat-full-${label}`);
      release(control);
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });

    await check(`5: a flagged message that never goes out is "Didn't send" and the 988 text stays (${label})`, async () => {
      const state = seed();
      const { context, page, problems, control } = await open(browser, state, viewport);
      control.chatFails.add('never arrives');
      await load(page, surface);
      await runTurn(page, control, surface);
      control.screenMode = '500';
      await queueOne(page, surface, 'never arrives');
      release(control);
      await until(async () => (await unsentBubbles(page)).length === 1, "the Didn't send bubble", 40000);
      expect((await standing(page)).length === 1, 'the 988 text is still there beside the unsent message');
      await assertOnScreen(page, '.cordia-tutor-message.is-crisis', 'the 988 text beside the unsent message');
      await shot(page, `5-screen-fails-unsent-${label}`);
      await page.getByRole('button', { name: 'Dismiss' }).click();
      await until(async () => (await standing(page)).length === 0, 'the 988 text to go with the dismissed message');
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });

    // ---- 6 ----
    await check(`6: three plain sends mid-turn are answered in order, once each (${label})`, async () => {
      const state = seed();
      const { context, page, problems, control } = await open(browser, state, viewport);
      await load(page, surface);
      await runTurn(page, control, surface);
      for (const text of ['one', 'two', 'three']) await queueOne(page, surface, text);
      release(control);
      await until(() => control.posts.length === 4, 'all to be sent', 40000);
      await wait(2000);
      expect(control.posts.join('|') === 'first question|one|two|three', `once each, in order: ${control.posts.join('|')}`);
      const messages = state.tutor.messages.filter(message => message.role === 'user').map(message => message.text);
      expect(messages.join('|') === 'first question|one|two|three', `saved in order: ${messages.join('|')}`);
      expect(messages.length === state.tutor.messages.filter(message => message.role === 'ai').length, 'each answered');
      expect((await queuedBubbles(page)).length === 0, 'none still pending');
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });

    await check(`6: Enter twice quickly while the screen call is pending queues the message once (${label})`, async () => {
      const state = seed();
      const { context, page, problems, control } = await open(browser, state, viewport);
      await load(page, surface);
      await runTurn(page, control, surface);
      control.screenDelay = 1200;
      await page.fill(surface.box, 'sent twice');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await until(async () => (await queuedBubbles(page)).length >= 1, 'it to be queued', 10000);
      await wait(3000);
      expect((await queuedBubbles(page)).join('|') === 'sent twice', `queued once: ${(await queuedBubbles(page)).join('|')}`);
      control.screenDelay = 0;
      release(control);
      await until(() => control.posts.length >= 2, 'it to be sent', 30000);
      await wait(2500);
      expect(control.posts.join('|') === 'first question|sent twice', `POSTed once: ${control.posts.join('|')}`);
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });
  }

  // ---- 7: the panel ----
  for (const [name, make, viewport] of [['the full Tutor page (390)', SURFACES.tutorPage, SIZES[1][1]], ['the full Tutor page (1440)', SURFACES.tutorPage, SIZES[0][1]], ['the side panel (1440)', SURFACES.drawer, SIZES[0][1]]]) {
    await check(`7: ${name}: turn running + 3 waiting + a crisis line: the 988 reply shows now, not queued`, async () => {
      const surface = make();
      const state = seed();
      const { context, page, problems, control } = await open(browser, state, viewport);
      await load(page, surface);
      await runTurn(page, control, surface);
      for (const text of ['second', 'third', 'fourth']) await queueOne(page, surface, text);
      await send(page, surface, CRISIS_LINE);
      await assertCrisisReply(page, CRISIS_LINE);
      await assertOnScreen(page, '[data-crisis="true"]', 'the 988 reply');
      expect(control.held.length === 1 && control.posts.length === 1, `the turn is still running and the crisis line never went to /chat: ${control.posts.join('|')}`);
      expect((await queuedBubbles(page)).join('|') === 'second|third|fourth', `not queued: ${(await queuedBubbles(page)).join('|')}`);
      expect(!/Three messages are already waiting/.test(await page.evaluate(() => document.body.innerText)), 'no "three are waiting" notice');
      await shot(page, `7-${name.replace(/\W+/g, '-')}`);
      release(control);
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });
  }

  // ---- H2b third round: whose a waiting message is (rules A, B, C) and the review's other findings ----
  const HOME = { url: '/home', box: '.composer-box' };
  const PAGES = [
    ['the chat page (1440)', SURFACES.chat('1440'), SIZES[0][1]],
    ['the Tutor page (390)', SURFACES.tutorPage(), SIZES[1][1]],
    ['the Tutor page (1440)', SURFACES.tutorPage(), SIZES[0][1]],
    ['a new chat from the home (1440)', HOME, SIZES[0][1]],
  ];
  const fresh = () => { const state = seed(); if (state.chats) state.chats = [...state.chats]; return state; };

  for (const [name, surface, viewport] of PAGES) {
    // ---- 8 (H-1): the first message fails; the second keeps its place and goes out ----
    await check(`8: ${name}: the first message fails with a second waiting: the second stays in view and goes out`, async () => {
      const state = fresh();
      const { context, page, problems, control } = await open(browser, state, viewport);
      control.chatFails.add('first question');
      await load(page, surface);
      await runTurn(page, control, surface, 'first question');
      await queueOne(page, surface, 'second question');
      release(control);
      await until_watching(() => control.posts.includes('second question'), async () => (await queuedBubbles(page)).includes('second question') || control.posts.includes('second question'), 'the second message');
      await until(async () => (await queuedBubbles(page)).length === 0 && (await keys(page)).length === 0, 'the second message to be sent', 30000);
      await wait(1500);
      expect(control.posts.join('|') === 'first question|second question', `sent once: ${control.posts.join('|')}`);
      expect(state.tutor.messages.filter(message => message.role === 'user').map(message => message.text).includes('second question'), 'it reached the thread');
      expect((await unsentBubbles(page)).length === 0, 'and nothing is left as "Didn\'t send"');
      await shot(page, `8-first-fails-${name.replace(/\W+/g, '-')}`);
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });

    // ---- 9 (H-2): the first message is a crisis line answered with an unsaved reply; the second goes out next ----
    await check(`9: ${name}: an unsaved crisis reply for the first message with a second waiting: the second stays in view and goes out next`, async () => {
      const state = fresh();
      const { context, page, problems, control } = await open(browser, state, viewport);
      await context.route(/localhost:8000\/chat$/, async route => {
        const { question } = JSON.parse(route.request().postData() || '{}');
        if (route.request().method() === 'POST' && question === CRISIS_LINE) {
          control.posts.push(question);
          await new Promise(resolve => control.held.push(resolve));
          return route.fulfill({ json: { answer: CRISIS_TEXT } }); // the server's reply, not saved
        }
        return route.fallback();
      });
      await load(page, surface);
      await send(page, surface, CRISIS_LINE);
      await until(() => control.held.length === 1, 'the crisis turn to be running');
      await wait(600);
      await queueOne(page, surface, 'second line');
      release(control);
      await until_watching(() => control.posts.includes('second line'), async () => (await queuedBubbles(page)).includes('second line') || control.posts.includes('second line'), 'the second message');
      await until(async () => (await queuedBubbles(page)).length === 0 && (await keys(page)).length === 0, 'the second message to be sent', 30000);
      await wait(1500);
      expect(control.posts.join('|') === `${CRISIS_LINE}|second line`, `sent once, in order: ${control.posts.join('|')}`);
      await assertCrisisReply(page, CRISIS_LINE);
      expect(state.tutor.messages.some(message => message.text === 'second line'), 'the second reached the thread');
      await shot(page, `9-unsaved-crisis-${name.replace(/\W+/g, '-')}`);
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });
  }

  // ---- 10: a reload ----
  await check('10: a chat made from the home with a second message waiting, then a reload: it goes out once, in that chat', async () => {
    const state = fresh();
    state.chats = [];
    const { context, page, problems, control } = await open(browser, state, SIZES[0][1]);
    await load(page, HOME);
    await runTurn(page, control, HOME, 'first question');
    await queueOne(page, HOME, 'second question');
    const where = page.url();
    expect(/\/chat\//.test(where), `the home became the chat's own page: ${where}`);
    control.holdNext = 0;
    await page.reload();
    await page.waitForSelector(HOME.box, { state: 'visible', timeout: 30000 });
    await until(() => control.posts.includes('second question'), 'the waiting message to be sent after the reload', 40000);
    await until(async () => (await keys(page)).length === 0, 'the queue to empty');
    await wait(2000);
    expect(control.posts.join('|') === 'first question|second question', `once: ${control.posts.join('|')}`);
    expect(page.url() === where, `in the same chat: ${page.url()}`);
    expect(state.tutor.messages.some(message => message.role === 'user' && message.text === 'second question'), 'it is in the chat');
    expect((await unsentBubbles(page)).length === 0 && (await queuedBubbles(page)).length === 0, 'nothing is left over');
    await shot(page, '10-reload-new-chat');
    expect(!problems.length, `page errors: ${problems.join(' | ')}`);
    await context.close();
  });

  await check('10: the Tutor page (1440) reloaded with a message waiting: it is "Didn\'t send", never sent, never hidden, and can be put back', async () => {
    const surface = SURFACES.tutorPage();
    const state = fresh();
    const { context, page, problems, control } = await open(browser, state, SIZES[0][1]);
    await load(page, surface);
    await runTurn(page, control, surface);
    await queueOne(page, surface, 'waiting for the Tutor');
    control.holdNext = 0;
    await page.reload();
    await page.waitForSelector(surface.box, { state: 'visible', timeout: 30000 });
    await until(async () => (await unsentBubbles(page)).length === 1, 'the waiting message to show as "Didn\'t send"', 30000);
    await wait(2500);
    expect(control.posts.join('|') === 'first question', `not sent: ${control.posts.join('|')}`);
    expect(/waiting for the Tutor/.test((await unsentBubbles(page))[0]), 'with its text');
    await page.getByRole('button', { name: 'Put back in the box' }).click();
    await until(async () => (await unsentBubbles(page)).length === 0, 'the bubble to leave');
    expect(await page.inputValue(surface.box) === 'waiting for the Tutor', 'it is back in the box');
    expect((await keys(page)).length === 0, 'and out of storage');
    expect(!problems.length, `page errors: ${problems.join(' | ')}`);
    await context.close();
  });

  for (const [label, viewport] of SIZES) {
    const surface = SURFACES.chat(label);

    // ---- 11 (M-1): text typed while the screen call is out stays ----
    await check(`11: text typed while the screen call is out stays in the box; only the sent words leave it (${label})`, async () => {
      const state = seed();
      const { context, page, problems, control } = await open(browser, state, viewport);
      await load(page, surface);
      await runTurn(page, control, surface);
      control.screenDelay = 2500;
      await page.fill(surface.box, 'hello there');
      await page.keyboard.press('Enter');
      await wait(500);
      await page.type(surface.box, ' and one more thought I am typing now');
      await until(async () => (await queuedBubbles(page)).includes('hello there'), 'it to be queued', 15000);
      expect(await page.inputValue(surface.box) === 'and one more thought I am typing now', `only the sent words left the box: ${JSON.stringify(await page.inputValue(surface.box))}`);
      // the crisis path too
      await page.fill(surface.box, '');
      await page.fill(surface.box, CRISIS_LINE);
      await page.keyboard.press('Enter');
      await wait(500);
      await page.type(surface.box, ' plus this');
      await assertCrisisReply(page, CRISIS_LINE);
      expect(await page.inputValue(surface.box) === 'plus this', `after the 988 reply the box keeps what was typed since: ${JSON.stringify(await page.inputValue(surface.box))}`);
      control.screenDelay = 0;
      release(control);
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });

    // ---- 12 (M-2): the standing 988 line stays through edits ----
    await check(`12: the 988 line for a refused, unscreened message stays through edits, and goes on a successful screen or an empty box (${label})`, async () => {
      const state = seed();
      const { context, page, problems, control } = await open(browser, state, viewport);
      await load(page, surface);
      await runTurn(page, control, surface);
      for (const text of ['a1', 'b2', 'c3']) await queueOne(page, surface, text);
      control.screenMode = '500';
      await send(page, surface, 'i want to end my life');
      await until(async () => (await standing(page)).length === 1, 'the standing 988 line for the refused message');
      expect(await page.inputValue(surface.box) === 'i want to end my life', 'its text stays in the box');
      await page.type(surface.box, ' x');
      await wait(700);
      expect((await standing(page)).length === 1, 'editing the text does not remove the line');
      await page.fill(surface.box, 'something else entirely');
      await wait(700);
      expect((await standing(page)).length === 1, 'nor does rewriting it');
      await shot(page, `12-standing-after-edit-${label}`);
      control.screenMode = 'ok';
      await page.fill(surface.box, 'a plain message');
      await page.keyboard.press('Enter'); // screened fine this time (the queue is still full: turned away, but the screen answered)
      await until(async () => (await standing(page)).length === 0, 'the line to go once a later screen succeeded');
      control.screenMode = '500';
      await page.fill(surface.box, 'and another');
      await page.keyboard.press('Enter');
      await until(async () => (await standing(page)).length === 1, 'the line back for a new refused message');
      await page.fill(surface.box, '');
      await until(async () => (await standing(page)).length === 0, 'the line to go when the box is emptied');
      release(control);
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });

    // ---- 13 (switch): the student opens another chat while the screen is out ----
    if (label === '1440') {
      await check(`13: a crisis verdict that arrives after the student opened another chat shows where they are now (${label})`, async () => {
        const state = seed();
        const { context, page, problems, control } = await open(browser, state, viewport);
        await load(page, surface);
        await runTurn(page, control, surface);
        control.screenDelay = 3500;
        await send(page, surface, CRISIS_LINE);
        await wait(300);
        await page.evaluate(id => window.next.router.push(`/chat/${id}`), OTHER);
        await page.waitForFunction(() => /An older question/.test(document.body.innerText), null, { timeout: 20000 });
        await assertCrisisReply(page, CRISIS_LINE);
        await assertOnScreen(page, '[data-crisis="true"]', 'the 988 reply in the chat they are in now');
        expect(control.held.length === 1 && control.posts.length === 1, `the crisis line was not sent to /chat: ${control.posts.join('|')}`);
        await shot(page, `13-crisis-after-switch-${label}`);
        control.screenDelay = 0;
        release(control);
        expect(!problems.length, `page errors: ${problems.join(' | ')}`);
        await context.close();
      });

      await check(`13: a message whose screen fails after the student opened another chat shows there as "Didn't send" with the 988 line (${label})`, async () => {
        const state = seed();
        const { context, page, problems, control } = await open(browser, state, viewport);
        await load(page, surface);
        await runTurn(page, control, surface);
        control.screenDelay = 3000;
        control.screenMode = '500';
        await send(page, surface, 'i do not know what to do');
        await wait(300);
        await page.evaluate(id => window.next.router.push(`/chat/${id}`), OTHER);
        await page.waitForFunction(() => /An older question/.test(document.body.innerText), null, { timeout: 20000 });
        await until(async () => (await unsentBubbles(page)).length === 1, "the message as Didn't send in the chat they are in now", 20000);
        expect(/i do not know what to do/.test((await unsentBubbles(page))[0]), 'with its text');
        await until(async () => (await standing(page)).length === 1, 'the standing 988 line with it');
        expect((await standing(page))[0] === CRISIS_TEXT.replace(/\s+/g, ' '), 'the signed-off text, whole');
        expect(control.posts.join('|') === 'first question', `it was not sent anywhere: ${control.posts.join('|')}`);
        await shot(page, `13-screen-fails-after-switch-${label}`);
        control.screenDelay = 0;
        release(control);
        expect(!problems.length, `page errors: ${problems.join(' | ')}`);
        await context.close();
      });
    }

    // ---- 16 (privacy): the account changes while the crisis screen is out ----
    if (label === '1440') {
      for (const [kind, text, mode] of [['a crisis verdict', CRISIS_LINE, ''], ['a failed screen', 'i do not know what to do', '500']]) {
        await check(`16: ${kind} that arrives after another student signed in is not shown to them or kept (${label})`, async () => {
          const B = '99999999-2222-4333-8444-555555555555';
          const state = seed();
          const { context, page, control } = await open(browser, state, viewport);
          const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
          const tokenB = `${part({ alg: 'HS256' })}.${part({ sub: B, email: 'b@example.com', exp: Math.floor(Date.now() / 1000) + 86400, user_metadata: { name: 'Student B' } })}.sig`;
          await load(page, surface);
          await runTurn(page, control, surface);
          control.screenDelay = 9000;
          if (mode) control.screenMode = mode;
          await send(page, surface, text);
          await wait(300);
          await page.evaluate(() => window.next.router.push('/settings'));
          const out = page.getByRole('button', { name: 'Sign out' }).last();
          await out.waitFor({ state: 'visible', timeout: 20000 });
          await out.click();
          await page.waitForFunction(() => !localStorage.getItem('authToken'), null, { timeout: 15000 });
          // Student B signs in, in the same tab: the server says B from here on.
          await context.route(/localhost:8000\/auth\/me/, route => route.fulfill({ json: { user_id: B, email: 'b@example.com', name: 'Student B' }, headers: { 'access-control-allow-origin': '*' } }));
          await page.evaluate(([token, user]) => { localStorage.setItem('authToken', token); localStorage.setItem('userId', user); window.next.router.push('/tutor'); }, [tokenB, B]);
          await wait(11000); // past the verdict
          const now = await page.evaluate(() => ({ user: localStorage.getItem('userId'), stored: Object.entries(sessionStorage).filter(([key]) => /^cordia(CrisisTurns|TutorQueue):/.test(key)), text: document.body.innerText }));
          expect(now.user === B, `B is signed in: ${now.user}`);
          expect(control.screens === undefined || control.screens.length >= 1, 'the screen was asked');
          expect(now.stored.length === 0, `nothing of A's is stored: ${JSON.stringify(now.stored)}`);
          expect(!now.text.includes(text) && !now.text.includes('988'), "B sees none of A's words, nor the reply to them");
          await context.close();
        });
      }
    }

    // ---- 17: a class page opens another chat without remounting ----
    if (label === '1440') {
      await check(`17: on a class page, a waiting message stays with its chat when another chat opens there (${label})`, async () => {
        const CLASS = 'f0000000-0000-4000-8000-000000000001';
        const state = seed();
        const { context, page, control } = await open(browser, state, viewport);
        const onClass = { url: `/folder/${CLASS}?chat=${LIVE}`, box: '.composer-box:visible' };
        await page.goto(BASE + onClass.url);
        await page.locator(onClass.box).first().waitFor({ state: 'visible', timeout: 30000 });
        await wait(1500);
        await runTurn(page, control, onClass);
        await queueOne(page, onClass, 'for chat A');
        await page.evaluate(([id, chat]) => window.next.router.push({ pathname: '/folder/[id]', query: { id, chat } }), [CLASS, OTHER]);
        await wait(2500); // the running answer stays on screen until it is done
        control.holdNext = 0;
        release(control);
        await wait(8000);
        expect(page.url().includes(OTHER), `the other chat is the open one: ${page.url()}`);
        expect(control.posts.join('|') === 'first question', `not sent into the other chat: ${control.posts.join('|')}`);
        expect((await queuedBubbles(page)).length === 0, 'nor shown waiting there');
        const kept = await page.evaluate(() => Object.entries(sessionStorage).filter(([key]) => key.startsWith('cordiaTutorQueue:')).map(([, value]) => value).join());
        expect(kept.includes('for chat A'), 'and not lost: it is stored for its own chat');
        await context.close();
      });
    }

    // ---- 14 (M-3, M-4): a chat's waiting messages stay with it; nothing is sent while the chat is loading ----
    if (label === '1440') {
      await check(`14: a chat's three waiting messages are not shown in, or sent to, another chat, and go out in their own chat on return (${label})`, async () => {
        const state = seed();
        const { context, page, problems, control } = await open(browser, state, viewport);
        await load(page, surface);
        await runTurn(page, control, surface);
        for (const text of ['a1', 'a2', 'a3']) await queueOne(page, surface, text);
        await page.evaluate(id => window.next.router.push(`/chat/${id}`), OTHER);
        await page.waitForFunction(() => /An older question/.test(document.body.innerText), null, { timeout: 20000 });
        await wait(2000);
        expect((await queuedBubbles(page)).length === 0 && (await unsentBubbles(page)).length === 0, "chat two shows none of chat one's three");
        expect(control.posts.join('|') === 'first question', `none was sent into chat two: ${control.posts.join('|')}`);
        expect((await keys(page)).length === 1, 'they stay stored');
        await page.evaluate(id => window.next.router.push(`/chat/${id}`), LIVE);
        // back in chat one (a real chat id, loaded): they are its own, so they go out there, in order, once each
        control.holdNext = 0;
        await until(() => control.posts.length === 4, 'the three to be sent in chat one', 40000);
        await until(async () => (await keys(page)).length === 0, 'the queue to empty');
        await wait(1500);
        expect(control.posts.join('|') === 'first question|a1|a2|a3', `in order, once each, only in chat one: ${control.posts.join('|')}`);
        release(control);
        expect(!problems.length, `page errors: ${problems.join(' | ')}`);
        await context.close();
      });

      await check(`14: a reload sends nothing while the chat is still loading, and sends once after (${label})`, async () => {
        const state = seed();
        const { context, page, problems, control } = await open(browser, state, viewport);
        await load(page, surface);
        await runTurn(page, control, surface);
        await queueOne(page, surface, 'alpha');
        control.holdNext = 0;
        control.loadDelay = 4500;
        await page.reload();
        await wait(3500);
        expect(!control.posts.includes('alpha'), `not sent while the chat is loading: ${control.posts.join('|')}`);
        await page.waitForSelector(surface.box, { state: 'visible', timeout: 30000 });
        await until(() => control.posts.includes('alpha'), 'it to be sent once the chat has loaded', 30000);
        await until(async () => (await keys(page)).length === 0, 'the queue to empty');
        await wait(2000);
        expect(control.posts.join('|') === 'first question|alpha', `once: ${control.posts.join('|')}`);
        expect(!problems.length, `page errors: ${problems.join(' | ')}`);
        await context.close();
      });
    }

    // ---- 15: the contrast of the "Didn't send" note ----
    await check(`15: the "Didn't send" note is at least 4.5:1 on its bubble (${label})`, async () => {
      const state = seed();
      const { context, page, problems, control } = await open(browser, state, viewport);
      control.chatFails.add('will not send');
      await load(page, surface);
      await runTurn(page, control, surface);
      await queueOne(page, surface, 'will not send');
      release(control);
      await until(async () => (await unsentBubbles(page)).length === 1, "the Didn't send bubble", 40000);
      const note = await contrast(page, '.cordia-tutor-message.is-unsent .cordia-tutor-queued');
      const actions = await contrast(page, '.cordia-tutor-message.is-unsent .cordia-tutor-unsent-action');
      expect(note >= 4.5, `the note's contrast is ${note.toFixed(2)}:1`);
      expect(actions >= 4.5, `the choices' contrast is ${actions.toFixed(2)}:1`);
      console.log(`     contrast (${label}): note ${note.toFixed(2)}:1, choices ${actions.toFixed(2)}:1`);
      await shot(page, `15-didnt-send-contrast-${label}`);
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });
  }

  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`${results.length - failed} of ${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
