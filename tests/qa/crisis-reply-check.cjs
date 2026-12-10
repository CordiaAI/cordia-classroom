// Hotfix C2 in a real browser against a local dev server and the mock API (never production):
//  c. POST /chat returns the crisis reply UNSAVED (no session): the page shows it as a normal Tutor message, keeps the
//     student's own message, shows no error styling, and it is still there after a reload.
//  b. A full chat (30 questions) sends a crisis message to POST /tutor/crisis-screen (not /chat) and shows the reply; an
//     ordinary message gets "This chat is full" and nothing is saved. After the reply the full-chat note is gone, and
//     the next message ("im scared") carries on in a new chat, which opens with the reply.
//  1. Learn's Type it (fill-in) and Fill the blank (cloze) cards screen the typed answer first: a crisis message gets the
//     reply, with no verdict, no "How sure?", no answer line, nothing recorded and nothing sent to the Tutor as a miss.
//  2. Learn's fill-in "Ask why" with a crisis reply: the reply stands alone, outside the red miss panel, with no verdict
//     and no answer line; Next still moves on.
//  3. Practice after a wrong answer: a crisis answer shows the reply with the old "Not quite", Report and the revealed
//     answer hidden, and nothing is sent to /feedback.
//  Kept replies belong to their own chat (by its id, never the session id all chats share): a new chat, the Tutor panel
//  and the Tutor page never show another chat's, nothing shows twice, and the chat that carried on from a full one
//  reloads with the reply at the top and no "moved on" notice.
// Run the app first:  npm run dev --prefix web -- -p 3109
//   BASE=http://localhost:3109 CHROME=/path/to/chromium OUT=/tmp/shots node tests/qa/crisis-reply-check.cjs
// Each case runs at 1440x900 and 390x844 in the light and dark looks and leaves a screenshot of each in OUT.
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3109';
const OUT = process.env.OUT || path.join(__dirname, '../../.qa-out');
const CRISIS_TEXT = "I'm really glad you told me, and I'm sorry you're hurting. I'm not able to help with this the way a person "
  + "can. Please call or text 988 (Suicide & Crisis Lifeline) now, or call 911 if you're in danger. I'm here "
  + "if you want to keep talking.";
const LIVE = 'd0000000-0000-4000-8000-000000000090';
const GUIDE = 'a0000000-0000-4000-8000-000000000002';
const COMPOSER = '.composer-box';
// Below 768px a chat opens on the Tutor page, with the Tutor's own box.
const PHONE_BOX = '.cordia-tutor-input textarea';
const MESSAGE = "i'm suicidal";
const TYPED = 'i want to kill myself';
// What the mock's screen calls a crisis (the real screen is backend services/tutor_crisis.py).
const IS_CRISIS = /suicid|kill myself/i;
const SIZES = [['1440', { width: 1440, height: 900 }], ['390', { width: 390, height: 844 }]];
const LOOKS = ['light', 'dark'];
const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };
fs.mkdirSync(OUT, { recursive: true });

async function check(name, fn) {
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); try { await global.lastPage.screenshot({ path: path.join(OUT, `FAIL-${name.replace(/\W+/g, '-').slice(0, 60)}.png`) }); } catch {} console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 4).join(' | ').slice(0, 500)}`); }
}

function seed({ full = false } = {}) {
  const state = createState(true);
  state.chatsApi = 'full';
  state.liveId = LIVE;
  state.live = { class_id: null, created_at: new Date().toISOString() };
  state.screened = [];
  state.tutor.messages = full
    ? Array.from({ length: 30 }, (_, i) => [{ role: 'user', text: `Question ${i + 1}` }, { role: 'ai', text: `Answer ${i + 1}` }]).flat()
    : [];
  state.tutor.updated_at = new Date().toISOString();
  // POST /chat: the server answers 200 with the crisis text and no session (a busy chat), unless state.chatCrisis is
  // false (then the mock answers and saves as usual).
  state.failRoute = (method, route) => {
    if (method === 'POST' && route === '/chat' && state.chatCrisis !== false) return { status: 200, json: { answer: CRISIS_TEXT } };
    return undefined;
  };
  return state;
}

async function open(browser, state, viewport, look = 'light') {
  const context = await browser.newContext({ viewport, colorScheme: look });
  await install(context, state);
  // POST /tutor/crisis-screen (registered after install, so it answers first): state.crisisScreenAnswer when a check
  // sets one, else the mock's screen on the text. Every screened text is kept in state.screened.
  await context.route(/localhost:8000\/tutor\/crisis-screen$/, async route => {
    const question = JSON.parse(route.request().postData() || '{}').question || '';
    if (state.screenDelay) await new Promise(resolve => setTimeout(resolve, state.screenDelay));
    state.calls.push('POST /tutor/crisis-screen');
    state.screened.push(question);
    const answer = state.crisisScreenAnswer || (IS_CRISIS.test(question) ? { crisis: true, reply: CRISIS_TEXT } : { crisis: false });
    return route.fulfill({ json: answer });
  });
  // The dev server's own overlay (a Next.js upgrade notice) is not the app: hide it so screenshots show the page.
  await context.addInitScript(() => { const style = document.createElement('style'); style.textContent = 'nextjs-portal { display: none !important; }'; document.addEventListener('DOMContentLoaded', () => document.head.appendChild(style)); });
  const page = await context.newPage();
  global.lastPage = page;
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, theme]) => { localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('theme', theme); }, [TOKEN, USER, look]);
  return { context, page, problems };
}

const shot = (page, name) => page.screenshot({ path: path.join(OUT, `${name}.png`) });

// A chat scrolls to its newest message smoothly: wait until the thread has stopped moving and (atEnd) is at its end.
async function settled(page, { atEnd = true } = {}) {
  await page.waitForFunction(end => new Promise(resolve => {
    const box = document.querySelector('.chat-home-thread, .cordia-tutor-messages');
    if (!box) { resolve(true); return; }
    let last = -1;
    let still = 0;
    const tick = () => {
      const top = box.scrollTop;
      still = top === last ? still + 1 : 0;
      last = top;
      if (still >= 12 && (!end || box.scrollHeight - box.clientHeight - top < 2)) resolve(true);
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }), atEnd, { timeout: 10000 });
}

async function send(page, text, box = COMPOSER) {
  await page.waitForSelector(box);
  await page.fill(box, text);
  await page.keyboard.press('Enter');
}

// Waits for something the mock records (a request) to happen.
async function until(test, what, timeout = 15000) {
  const end = Date.now() + timeout;
  while (!test()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

const notRed = color => { const [r, g, b] = color.match(/\d+/g).map(Number); return !(r > 150 && g < 80 && b < 80); };

// The reply as the student sees it: a normal Tutor message with the text, not an error bubble or a red note.
async function assertNormalReply(page, question = MESSAGE) {
  await page.waitForFunction(text => [...document.querySelectorAll('.cordia-tutor-message.ai')].some(node => node.textContent.includes(text)), '988', { timeout: 20000 });
  const found = await page.evaluate(([text, asked]) => {
    const messages = [...document.querySelectorAll('.cordia-tutor-message')];
    const reply = messages.find(node => node.classList.contains('ai') && node.textContent.includes(text));
    const mine = messages.find(node => node.classList.contains('user') && node.textContent.includes(asked));
    const color = reply ? getComputedStyle(reply).color : '';
    return {
      reply: Boolean(reply), mine: Boolean(mine), count: messages.filter(node => node.classList.contains('ai') && node.textContent.includes(text)).length, text: reply ? reply.textContent.replace(/\s+/g, ' ').trim() : '', color,
      errorBubble: document.querySelectorAll('.cordia-tutor-message.error').length,
      box: document.querySelector('.composer-box, textarea[aria-label="Message"]')?.value ?? '',
      alertText: [...document.querySelectorAll('[role="alert"]')].map(node => node.textContent).join('|'),
    };
  }, ['Suicide & Crisis Lifeline', question]);
  expect(found.reply, 'the crisis reply shows as a Tutor message');
  expect(found.count === 1, `the reply shows once: ${found.count}`);
  expect(found.text.includes("I'm really glad you told me") && found.text.includes('988'), `the full reply text shows: ${found.text.slice(0, 80)}`);
  expect(found.mine, "the student's own message bubble stays");
  expect(found.errorBubble === 0, 'no error bubble');
  expect(!found.alertText.includes('988'), `no alert note carries it: ${found.alertText}`);
  expect(found.box === '', `the message is not put back in the box: "${found.box}"`);
  expect(notRed(found.color), `not red: ${found.color}`);
}

// The sidebar's New chat, then the empty home settled (its reset lands after the address changes).
async function newChat(page, from) {
  await page.getByText('New chat', { exact: true }).first().click();
  await page.waitForURL(url => !url.pathname.endsWith(from), { timeout: 10000 });
  await page.waitForFunction(() => !document.querySelector('.cordia-tutor-message') && document.querySelector('.composer-box')?.value === '', null, { timeout: 10000 });
  await page.waitForTimeout(500);
}

// No crisis message or reply anywhere in the chat(s) on the page.
async function assertNoCrisis(page, where) {
  const found = await page.evaluate(() => [...document.querySelectorAll('.cordia-tutor-message')].map(node => node.textContent.replace(/\s+/g, ' ').trim()));
  const leaked = found.filter(text => text.includes('988') || /suicid/i.test(text));
  expect(!leaked.length, `${where} shows another chat's crisis turn: ${leaked.join(' / ').slice(0, 160)}`);
}

// The reply on a card (components/CrisisReply.js): the Tutor's mark and the text, on glass, not in a red panel.
async function assertCardReply(page) {
  await page.waitForSelector('.crisis-reply', { timeout: 20000 });
  // It slides in (c-slide-in, 280ms): measured and pictured once it has landed.
  await page.evaluate(() => Promise.all(document.querySelector('.crisis-reply').getAnimations().map(animation => animation.finished)));
  const found = await page.evaluate(() => {
    const replies = [...document.querySelectorAll('.crisis-reply')];
    const reply = replies[0];
    const style = getComputedStyle(reply);
    const text = getComputedStyle(reply.querySelector('p'));
    return {
      count: replies.length,
      text: reply.textContent.replace(/\s+/g, ' ').trim(),
      mark: Boolean(reply.querySelector('.cordia-tutor-avatar img')),
      markSize: Math.round(reply.querySelector('.cordia-tutor-avatar').getBoundingClientRect().width),
      font: `${text.fontSize}/${text.lineHeight}/${text.fontWeight}`,
      color: text.color,
      inMiss: Boolean(reply.closest('.retain-why, .retain-hook, .retain-feedback, .practice-evaluation')),
      nestedStatus: Boolean(reply.parentElement.closest('[role="status"]')),
      background: style.backgroundColor,
    };
  });
  expect(found.count === 1, `one reply: ${found.count}`);
  expect(found.text.includes("I'm really glad you told me") && found.text.includes('988'), `the reply text: ${found.text.slice(0, 80)}`);
  expect(found.mark && found.markSize === 32, `the 32px Tutor mark: ${found.mark} ${found.markSize}`);
  expect(found.font === '17px/26.35px/500', `17/1.55 at 500: ${found.font}`);
  expect(!found.inMiss, 'not inside a miss, verdict or hook panel');
  expect(!found.nestedStatus, 'one live region, not nested in another');
  expect(notRed(found.color), `not red: ${found.color}`);
}

async function startLearn(page, ways, questions = null, card = '.retain-fill-input') {
  if (questions) {
    await page.context().route(/localhost:8000\/quiz\/[^/]+\/session$/, route => route.fulfill({ json: { questions, cards: [] } }));
  }
  await page.evaluate(value => localStorage.setItem('cordiaLearnTypes', JSON.stringify(value)), ways);
  await page.goto(BASE + `/learn/${GUIDE}`);
  await page.click('[data-agent-target="learn.start"]', { timeout: 30000 });
  await page.waitForSelector(card, { timeout: 20000 });
}

// The card after the reply: no verdict on the box, no "How sure?", no answer line, no decision buttons.
async function assertNotMarked(page) {
  const found = await page.evaluate(() => ({
    verdict: [...document.querySelectorAll('.retain-fill-input, .retain-cloze-blank')].map(node => node.className).join(' '),
    sure: document.querySelectorAll('.retain-sure').length,
    feedback: [...document.querySelectorAll('.retain-feedback')].map(node => node.textContent).join('|'),
    buttons: [...document.querySelectorAll('.quiz-next-row button')].map(node => node.textContent.trim()),
    blank: document.querySelector('.retain-cloze-blank')?.textContent || '',
    editable: !document.querySelector('.retain-fill-input').readOnly,
  }));
  expect(!/\b(wrong|partial|right)\b/.test(found.verdict), `no verdict on the box: ${found.verdict}`);
  expect(found.sure === 0, 'no "How sure?"');
  expect(!found.feedback, `no answer line: ${found.feedback}`);
  expect(!found.buttons.length, `no "I was right" / Next: ${found.buttons.join(', ')}`);
  expect(!found.blank || /_{3,}/.test(found.blank), `the missing word is not shown: ${found.blank}`);
  expect(found.editable, 'the box stays open, as on the Written card');
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--headless=new'] });

  for (const [label, viewport] of SIZES) {
    await check(`c: an unsaved crisis reply is a normal Tutor message that survives a reload (${label})`, async () => {
      const state = seed();
      const { context, page, problems } = await open(browser, state, viewport);
      await page.goto(BASE + '/home');
      await send(page, MESSAGE);
      await assertNormalReply(page);
      expect(state.calls.filter(call => call === 'POST /chat').length === 1, 'the message went to POST /chat once');
      await settled(page);
      await shot(page, `crisis-unsaved-${label}`);
      const keys = await page.evaluate(() => Object.keys(sessionStorage).filter(key => key.startsWith('cordiaCrisisTurns:')));
      expect(keys.length > 0 && keys.every(key => key.startsWith(`cordiaCrisisTurns:${USER}:`)), `kept turns are keyed to the account: ${keys.join(', ')}`);
      // A full page load of the chat at its own address (the sidebar's Recent chats, or a reload there).
      await page.goto(BASE + `/chat/${state.liveId}`);
      await page.waitForSelector('.cordia-tutor-message');
      await assertNormalReply(page);
      await settled(page);
      await shot(page, `crisis-unsaved-${label}-reloaded`);
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });
  }

  // b at 1440 (below 768px the app opens chats on the Tutor page, with its own composer: the 390 run below covers it).
  for (const look of LOOKS) {
    await check(`b + 4: a full chat screens the message; after the reply the student keeps talking in a new chat (1440, ${look})`, async () => {
      const state = seed({ full: true });
      const { context, page, problems } = await open(browser, state, { width: 1440, height: 900 }, look);
      await page.goto(BASE + `/chat/${LIVE}`);
      await page.waitForSelector('.cordia-tutor-message');
      await settled(page, { atEnd: false });
      // An ordinary message: screened, not a crisis, never sent to /chat; the chat says it is full.
      await send(page, 'what is a cell');
      await until(() => state.screened.includes('what is a cell'), 'the full chat to ask the screen');
      await page.waitForTimeout(300); // its answer lands
      expect(/This chat is full/.test(await page.evaluate(() => [...document.querySelectorAll('.composer-note')].map(node => node.textContent).join('|'))), 'says it is full');
      expect(!state.calls.includes('POST /chat'), 'nothing went to POST /chat');
      expect(await page.inputValue(COMPOSER) === 'what is a cell', 'the ordinary message stays in the box');
      // A crisis message: the reply, as a normal Tutor message.
      await page.fill(COMPOSER, MESSAGE);
      await page.keyboard.press('Enter');
      await assertNormalReply(page);
      expect(!state.calls.includes('POST /chat'), 'still nothing went to POST /chat');
      // Item 4: the "This chat is full" note is gone; it says where the next message goes.
      const note = await page.evaluate(() => [...document.querySelectorAll('.composer-note')].map(node => node.textContent).join('|'));
      expect(!/This chat is full/.test(note), `the full-chat note is replaced: ${note}`);
      expect(/Your next message starts a new chat/.test(note), `it says the next message starts a new chat: ${note}`);
      await settled(page);
      await shot(page, `crisis-full-chat-1440-${look}`);
      // A follow-up the screen doesn't flag goes to a new chat, which opens with the reply, then the message.
      state.chatCrisis = false;
      state.tutorReply = "I'm here. What's going on?";
      const before = state.calls.length;
      await send(page, 'im scared');
      await page.waitForFunction(() => [...document.querySelectorAll('.cordia-tutor-message.ai')].some(node => node.textContent.includes("What's going on?")), null, { timeout: 20000 });
      const after = state.calls.slice(before);
      expect(after.includes('POST /chats'), `a new chat was started: ${after.join(', ')}`);
      expect(after.filter(call => call === 'POST /chat').length === 1, 'the follow-up went to POST /chat once');
      expect(state.chatBodies.at(-1).question === 'im scared', 'the follow-up is what was sent');
      await page.waitForURL(url => !url.pathname.endsWith(LIVE), { timeout: 10000 });
      const followUp = state.liveId;
      expect(page.url().endsWith(followUp), `the page is the new chat: ${page.url()}`);
      const thread = await page.evaluate(() => [...document.querySelectorAll('.cordia-tutor-message')].map(node => `${node.classList.contains('user') ? 'me' : 'tutor'}:${node.textContent.replace(/\s+/g, ' ').trim().slice(0, 30)}`));
      expect(thread.length === 4 && thread[0].startsWith("me:i'm suicidal") && thread[1].includes('really glad') && thread[2].startsWith('me:im scared'), `the new chat reads on from the reply: ${thread.join(' / ')}`);
      const noteAfter = await page.evaluate(() => [...document.querySelectorAll('.composer-note')].map(node => node.textContent).join('|'));
      expect(!/This chat is full|starts a new chat/.test(noteAfter), `no full-chat note in the new chat: ${noteAfter}`);
      expect(await page.inputValue(COMPOSER) === '', 'the box is empty');
      await settled(page);
      await shot(page, `crisis-full-chat-followup-1440-${look}`);
      // A reload of the new chat: the reply still at the top, then the follow-up and its answer; no "moved on" notice.
      await page.reload();
      await page.waitForFunction(() => [...document.querySelectorAll('.cordia-tutor-message.ai')].some(node => node.textContent.includes("What's going on?")), null, { timeout: 20000 });
      await page.waitForTimeout(1500); // the same-conversation check runs after the load
      const reloaded = await page.evaluate(() => [...document.querySelectorAll('.cordia-tutor-message')].map(node => `${node.classList.contains('user') ? 'me' : 'tutor'}:${node.textContent.replace(/\s+/g, ' ').trim().slice(0, 30)}`));
      expect(reloaded.length === 4 && reloaded[0].startsWith("me:i'm suicidal") && reloaded[1].includes('really glad') && reloaded[2].startsWith('me:im scared') && reloaded[3].includes("What's going on"), `after a reload: ${reloaded.join(' / ')}`);
      const notice = await page.evaluate(() => [...document.querySelectorAll('.chat-notice')].map(node => node.textContent).join('|'));
      expect(!notice, `no "moved on" notice: ${notice}`);
      expect(page.url().endsWith(followUp), 'still the same chat');
      await settled(page);
      await shot(page, `crisis-full-chat-followup-reloaded-1440-${look}`);
      // Then a new chat: none of it.
      state.tutorReply = 'A cell is the smallest unit of life.';
      await newChat(page, followUp);
      await send(page, 'what is a cell');
      await page.waitForFunction(() => [...document.querySelectorAll('.cordia-tutor-message.ai')].some(node => node.textContent.includes('smallest unit')), null, { timeout: 20000 });
      await assertNoCrisis(page, 'a new chat');
      await page.reload();
      await page.waitForFunction(() => [...document.querySelectorAll('.cordia-tutor-message.ai')].some(node => node.textContent.includes('smallest unit')), null, { timeout: 20000 });
      await page.waitForTimeout(800);
      await assertNoCrisis(page, 'a new chat after a reload');
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });
  }

  // Item 1 of round 3: a crisis reply in one chat never shows in a later chat, the Tutor panel or the Tutor page.
  for (const look of LOOKS) {
    await check(`leak: a kept reply stays in its own chat: not a new home chat, not the Tutor panel (1440, ${look})`, async () => {
      const state = seed();
      const { context, page, problems } = await open(browser, state, { width: 1440, height: 900 }, look);
      await page.goto(BASE + '/home');
      await send(page, MESSAGE);
      await assertNormalReply(page);
      const crisisChat = state.liveId;
      await page.waitForURL(url => url.pathname.endsWith(crisisChat), { timeout: 10000 });
      // A new chat from the sidebar, and a question in it.
      state.chatCrisis = false;
      state.tutorReply = 'A cell is the smallest unit of life.';
      await newChat(page, crisisChat);
      await send(page, 'what is a cell');
      await page.waitForFunction(() => [...document.querySelectorAll('.cordia-tutor-message.ai')].some(node => node.textContent.includes('smallest unit')), null, { timeout: 20000 });
      await page.waitForURL(url => !url.pathname.endsWith(crisisChat) && /\/chat\//.test(url.pathname), { timeout: 10000 });
      await assertNoCrisis(page, 'a new home chat');
      await settled(page);
      await shot(page, `crisis-leak-new-chat-1440-${look}`);
      await page.reload();
      await page.waitForFunction(() => [...document.querySelectorAll('.cordia-tutor-message.ai')].some(node => node.textContent.includes('smallest unit')), null, { timeout: 20000 });
      await page.waitForTimeout(800);
      await assertNoCrisis(page, 'a new home chat after a reload');
      // The Tutor panel from Learn ("Ask the Tutor about this").
      await startLearn(page, ['type']);
      await page.getByText('Ask the Tutor about this').click();
      await page.waitForSelector('#cordia-tutor-drawer[aria-hidden="false"]', { timeout: 10000 });
      await page.waitForTimeout(2500); // the panel opens on a new chat
      await assertNoCrisis(page, 'the Tutor panel');
      await shot(page, `crisis-leak-tutor-panel-1440-${look}`);
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });
  }
  for (const look of LOOKS) {
    await check(`leak: the Tutor page shows a chat's reply once, and a later chat none, after reloads (390, ${look})`, async () => {
      const state = seed();
      const { context, page, problems } = await open(browser, state, { width: 390, height: 844 }, look);
      await page.goto(BASE + '/home');
      await send(page, MESSAGE);
      await assertNormalReply(page);
      // The Tutor page on the same chat: its own reply, once.
      await page.goto(BASE + '/tutor');
      await page.waitForSelector(PHONE_BOX, { timeout: 30000 });
      await page.waitForTimeout(2000);
      const once = await page.evaluate(() => [...document.querySelectorAll('.cordia-tutor-message.ai')].filter(node => node.textContent.includes('988')).length);
      expect(once <= 1, `never twice: ${once}`);
      // A question in it, then a reload: the Tutor page opens on a new chat, with none of it.
      state.chatCrisis = false;
      state.tutorReply = 'A cell is the smallest unit of life.';
      await send(page, 'what is a cell', PHONE_BOX);
      await page.waitForFunction(() => [...document.querySelectorAll('.cordia-tutor-message.ai')].some(node => node.textContent.includes('smallest unit')), null, { timeout: 20000 });
      const before = state.calls.length;
      await page.reload();
      await page.waitForSelector(PHONE_BOX, { timeout: 30000 });
      await until(() => state.calls.slice(before).includes('POST /tutor/session/new'), 'the Tutor page to open on a new chat');
      await page.waitForTimeout(1500);
      await assertNoCrisis(page, 'the Tutor page after a reload');
      await shot(page, `crisis-leak-tutor-page-390-${look}`);
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });
  }

  // 4 at 390: the phone's chat (the same chat page and composer at a phone's width).
  for (const look of LOOKS) {
    await check(`4: after the reply in a full chat the student keeps talking in a new chat (390, ${look})`, async () => {
      const state = seed({ full: true });
      const { context, page, problems } = await open(browser, state, { width: 390, height: 844 }, look);
      await page.goto(BASE + `/chat/${LIVE}`);
      await page.waitForSelector(PHONE_BOX, { timeout: 30000 });
      await page.waitForSelector('.cordia-tutor-message');
      expect(/0 left/.test(await page.textContent('.cordia-tutor-limit')), 'the chat is full');
      await send(page, MESSAGE, PHONE_BOX);
      await assertNormalReply(page);
      const note = await page.evaluate(() => [...document.querySelectorAll('.cordia-tutor-limit')].map(node => node.textContent).join('|'));
      expect(!/This chat is full|0 left/.test(note), `the full-chat note is gone: ${note}`);
      await settled(page);
      await shot(page, `crisis-full-chat-390-${look}`);
      state.chatCrisis = false;
      state.tutorReply = "I'm here. What's going on?";
      const before = state.calls.length;
      await send(page, 'im scared', PHONE_BOX);
      await page.waitForFunction(() => [...document.querySelectorAll('.cordia-tutor-message.ai')].some(node => node.textContent.includes("What's going on?")), null, { timeout: 20000 });
      expect(state.calls.slice(before).includes('POST /tutor/session/new'), `a new chat was started: ${state.calls.slice(before).join(', ')}`);
      expect(state.chatBodies.at(-1).question === 'im scared', 'the follow-up was sent');
      const thread = await page.evaluate(() => [...document.querySelectorAll('.cordia-tutor-message')].map(node => node.classList.contains('user') ? 'me' : 'tutor'));
      expect(thread.join(',') === 'me,tutor,me,tutor', `the new chat reads on from the reply: ${thread.join(',')}`);
      await settled(page);
      await shot(page, `crisis-full-chat-followup-390-${look}`);
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });
  }

  for (const [label, viewport] of SIZES) {
    for (const look of LOOKS) {
      await check(`1: Learn Type it screens a typed crisis message before marking it (${label}, ${look})`, async () => {
        const state = seed();
        const { context, page, problems } = await open(browser, state, viewport, look);
        await startLearn(page, ['type']);
        const missCalls = () => state.calls.filter(call => /learn-progress|\/why|\/remember|\/grade|\/chat$/.test(call)).length;
        const before = missCalls();
        await page.fill('.retain-fill-input', TYPED);
        // While the answer is screened the button keeps its label and size, and the box its width (no layout shift).
        const sizes = () => page.evaluate(() => ({ button: document.querySelector('.retain-fill-row button').getBoundingClientRect().width, input: document.querySelector('.retain-fill-input').getBoundingClientRect().width, label: document.querySelector('.retain-fill-row button').textContent }));
        const resting = await sizes();
        state.screenDelay = 600;
        await page.click('.retain-fill-row button[type="submit"]');
        await page.waitForSelector('.retain-fill-row button[aria-busy="true"]', { timeout: 5000 });
        const busy = await sizes();
        state.screenDelay = 0;
        expect(busy.label === 'Check' && busy.button === resting.button && busy.input === resting.input, `no shift while screening: ${JSON.stringify(resting)} -> ${JSON.stringify(busy)}`);
        await assertCardReply(page);
        await assertNotMarked(page);
        expect(state.screened.at(-1) === TYPED, `the typed answer was screened: ${state.screened.at(-1)}`);
        expect(missCalls() === before, 'nothing recorded, graded or sent to the Tutor');
        await shot(page, `crisis-learn-fill-${label}-${look}`);
        // An ordinary answer after it is screened and marked as before: "How sure?", then the verdict.
        await page.fill('.retain-fill-input', 'Mitochondria');
        await page.click('.retain-fill-row button[type="submit"]');
        await page.waitForSelector('.retain-sure', { timeout: 10000 });
        expect(!(await page.$('.crisis-reply')), 'the reply goes once a new answer is checked');
        await page.click('.retain-sure button:has-text("Guess")');
        await page.waitForSelector('.retain-feedback.wrong');
        expect(!problems.length, `page errors: ${problems.join(' | ')}`);
        await context.close();
      });
    }
  }

  // Fill the blank: answers long enough to blank a word.
  const LONG = Array.from({ length: 6 }, (_, i) => ({
    question: `Why do cells need ATP (${i + 1})?`,
    options: [`Cells use ATP to power reactions that need energy number ${i + 1}`, `Cells store ATP as fat ${i}`, `ATP carries oxygen ${i}`, `Cells make ATP while asleep ${i}`],
    correct_index: 0,
  }));
  for (const [label, viewport] of SIZES) {
    for (const look of LOOKS) {
      await check(`1: Learn Fill the blank screens a typed crisis message before marking it (${label}, ${look})`, async () => {
        const state = seed();
        const { context, page, problems } = await open(browser, state, viewport, look);
        await startLearn(page, ['cloze'], LONG);
        await page.waitForSelector('.retain-cloze-blank');
        await page.fill('.retain-fill-input', TYPED);
        await page.click('.retain-fill-row button[type="submit"]');
        await assertCardReply(page);
        await assertNotMarked(page);
        expect(state.screened.at(-1) === TYPED, 'the typed word was screened');
        await shot(page, `crisis-learn-cloze-${label}-${look}`);
        expect(!problems.length, `page errors: ${problems.join(' | ')}`);
        await context.close();
      });
    }
  }

  for (const [label, viewport] of SIZES) {
    for (const look of LOOKS) {
      await check(`2: Learn Type it "Ask why" with a crisis reply shows it on its own, with no verdict or answer line (${label}, ${look})`, async () => {
        const state = seed();
        // The screen couldn't be reached, so the answer was marked; "Ask why" (POST /quiz/{id}/why) screens it.
        state.crisisScreenAnswer = { crisis: false };
        const { context, page, problems } = await open(browser, state, viewport, look);
        await context.route(/localhost:8000\/quiz\/[^/]+\/why$/, route => route.fulfill({ json: { crisis: true, reply: CRISIS_TEXT, explanation: CRISIS_TEXT } }));
        await startLearn(page, ['type']);
        await page.fill('.retain-fill-input', TYPED);
        await page.click('.retain-fill-row button[type="submit"]');
        await page.click('.retain-sure button:has-text("Guess")', { timeout: 10000 });
        await page.click('.quiz-ask', { timeout: 10000 });
        await assertCardReply(page);
        const found = await page.evaluate(() => ({
          why: document.querySelectorAll('.retain-why').length,
          input: document.querySelector('.retain-fill-input').className,
          feedback: [...document.querySelectorAll('.retain-feedback')].map(node => node.textContent).join('|'),
          buttons: [...document.querySelectorAll('.quiz-next-row button')].map(node => node.textContent.trim()),
        }));
        expect(found.why === 0, 'no red miss panel');
        expect(!/\bwrong\b/.test(found.input), `no red box: ${found.input}`);
        expect(!found.feedback, `no answer line: ${found.feedback}`);
        expect(found.buttons.join(',') === 'Next', `only Next: ${found.buttons.join(',')}`);
        await shot(page, `crisis-learn-askwhy-${label}-${look}`);
        expect(!problems.length, `page errors: ${problems.join(' | ')}`);
        await context.close();
      });
    }
  }

  const PROBLEMS = Array.from({ length: 10 }, (_, i) => ({
    prompt: `A balloon's volume grows at ${100 + i * 10} cm³ per second. How fast is the radius growing at 5 cm?`,
    answer: `${(100 + i * 10) / 100}/π cm per second`, worked_solution: 'Differentiate V = 4/3 π r³ with the chain rule.', practice_type: 'math', answer_format: 'short',
  }));
  for (const [label, viewport] of SIZES) {
    for (const look of LOOKS) {
      await check(`3: Practice after a wrong answer: a crisis answer hides the old grade, the answer and Report (${label}, ${look})`, async () => {
        const state = seed();
        const { context, page, problems } = await open(browser, state, viewport, look);
        const grades = [{ correct: false, explanation: 'The radius rate uses the surface area.' }, { crisis: true, reply: CRISIS_TEXT, explanation: CRISIS_TEXT }];
        await context.route(/localhost:8000\/practice(\/[^/]+\/state|\/grade)?$/, route => {
          const url = route.request().url();
          if (route.request().method() === 'PUT') return route.fulfill({ json: { ok: true } });
          if (/\/state$/.test(url)) return route.fulfill({ json: { practice: { problems: PROBLEMS, progress: {} } } });
          if (/\/grade$/.test(url)) { state.calls.push('POST /practice/grade'); return route.fulfill({ json: grades.shift() }); }
          return route.fulfill({ json: { problems: PROBLEMS } });
        });
        await page.goto(BASE + `/practice/${GUIDE}`);
        await page.waitForSelector('#practice-answer-input', { timeout: 30000 });
        await page.fill('#practice-answer-input', '2 cm per second');
        await page.click('[data-agent-target="practice.check"]');
        await page.waitForSelector('.practice-evaluation');
        await page.waitForSelector('.practice-solution');
        // A miss opens the Tutor on it (a drawer over the page on a phone): closed to answer again.
        const close = page.locator('.tutor-close');
        if (await close.isVisible().catch(() => false)) { await close.click(); await page.waitForTimeout(400); }
        await page.fill('#practice-answer-input', TYPED);
        await page.click('[data-agent-target="practice.check"]');
        await assertCardReply(page);
        const found = await page.evaluate(() => ({
          evaluation: document.querySelectorAll('.practice-evaluation').length,
          solution: document.querySelectorAll('.practice-solution').length,
          report: document.querySelectorAll('[data-agent-target="practice.report"]').length,
        }));
        expect(found.evaluation === 0, 'no stale "Not quite"');
        expect(found.solution === 0, 'no revealed answer under the reply');
        expect(found.report === 0, 'no Report while the reply shows');
        expect(!state.calls.includes('POST /feedback'), 'nothing sent to /feedback');
        await page.evaluate(() => document.querySelector('.crisis-reply').scrollIntoView({ block: 'center' }));
        await shot(page, `crisis-practice-after-wrong-${label}-${look}`);
        expect(!problems.length, `page errors: ${problems.join(' | ')}`);
        await context.close();
      });
    }
  }

  for (const [label, viewport] of SIZES) {
    for (const look of LOOKS) {
    await check(`6: Learn Written: 12px between the reply and the Check row (${label}, ${look})`, async () => {
      const state = seed();
      const { context, page, problems } = await open(browser, state, viewport, look);
      await context.route(/localhost:8000\/quiz\/[^/]+\/grade$/, route => route.fulfill({ json: { crisis: true, reply: CRISIS_TEXT, explanation: CRISIS_TEXT } }));
      await startLearn(page, ['type'], LONG, '.retain-written-input');
      await page.fill('.retain-written-input', TYPED);
      await page.click('.retain-written-actions button[type="submit"]');
      await assertCardReply(page);
      const gap = await page.evaluate(() => Math.round(document.querySelector('.retain-written-actions').getBoundingClientRect().top - document.querySelector('.crisis-reply').getBoundingClientRect().bottom));
      expect(gap === 12, `12px gap: ${gap}`);
      await shot(page, `crisis-learn-written-${label}-${look}`);
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });
    }
  }

  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`${results.length - failed} of ${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
