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
  const control = { posts: [], held: [], holdNext: 0, screenMode: 'ok', screenDelay: 0, screens: [], chatFails: new Set(), sessions: 0 };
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

// The surfaces: the chat page (the composer at 1440, the Tutor's own box on a phone), the full Tutor page and the side panel.
const SURFACES = {
  chat: (label) => ({ url: `/chat/${LIVE}`, box: label === '390' ? '.cordia-tutor-input textarea' : '.composer-box' }),
  tutorPage: () => ({ url: '/tutor', box: 'textarea[aria-label="Message"]' }),
  drawer: () => ({ url: '/guide/a0000000-0000-4000-8000-000000000002', box: '.tutor-drawer textarea[aria-label="Message"]', drawer: true }),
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
      expect((await unsentBubbles(page)).length === 0, "the other chat does not show chat one's unsent message");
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
    await check(`4: a reload with messages waiting: they come back and go out in order, once each; sign-out leaves no key (${label})`, async () => {
      const state = seed();
      const { context, page, problems, control } = await open(browser, state, viewport);
      await load(page, surface);
      await runTurn(page, control, surface);
      for (const text of ['alpha', 'bravo', 'charlie']) await queueOne(page, surface, text);
      const before = await keys(page);
      // the chat page keys it by the chat; the Tutor page (a phone) by the live conversation, with the messages' anchor inside
      expect(before.length === 1 && [`cordiaTutorQueue:${USER}:${LIVE}`, `cordiaTutorQueue:${USER}:s1`].includes(before[0]), `kept for the account and chat: ${before.join(',')}`);
      control.holdNext = 0;
      await page.reload();
      await page.waitForSelector(surface.box, { state: 'visible', timeout: 30000 });
      if (label === '390') {
        // A phone's chat is the Tutor page, which opens on a NEW chat after a reload (by design: the old one goes to Past chats).
        // The waiting messages belong to the old chat: they are not sent into the new one, and are there when it is reopened.
        await wait(3000);
        expect(control.posts.join('|') === 'first question', `nothing is sent into the new chat: ${control.posts.join('|')}`);
        expect((await queuedBubbles(page)).length === 0, "the new chat does not show the old chat's waiting messages");
        expect((await keys(page)).length === 1, 'they stay stored for their chat');
        await page.goto(BASE + `/tutor?chat=${LIVE}`);
        await page.waitForSelector(surface.box, { state: 'visible', timeout: 30000 });
      }
      await until(() => control.posts.length >= 4, 'the restored messages to be sent', 40000);
      await until(async () => (await keys(page)).length === 0, 'the queue to empty');
      await wait(1500);
      expect(control.posts.join('|') === 'first question|alpha|bravo|charlie', `in order, once each: ${control.posts.join('|')}`);
      const order = await page.evaluate(() => document.body.innerText);
      expect(order.indexOf('alpha') < order.indexOf('bravo') && order.indexOf('bravo') < order.indexOf('charlie'), 'in order in the thread');
      expect((await queuedBubbles(page)).length === 0, 'none still pending');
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

  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`${results.length - failed} of ${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
