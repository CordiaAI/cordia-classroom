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
//  d. A new chat can't be started (POST /chats fails), so the message never reaches POST /chat: it is screened anyway. A
//     crisis shows the 988 reply on the home and on a class's page with its numbers as links, the words stay in the box, and an ordinary
//     message shows no 988. With the screen down too, the 988 reply shows.
//  e. A typed "make me a study guide" (it opens the New sheet, never POST /chat) is screened before the sheet opens, also while the
//     Tutor is answering, and the 988 reply stays when the box is emptied.
//  g. A first message fails after the student moved on to Practice and got a 988 reply there: nothing takes them off it. When the
//     message that fails is the crisis itself, its reply comes to them on the card (tests/qa/crisis-card-check.cjs).
//  h. A long chat that ends in a 988 reply opens at it, on a chat's page and a class's.
//  i. With the keyboard up on a small phone, the reply's numbers stay clear of the message box and of a notice above it.
//  f. With no connection the words are read on the device (web/lib/crisisWords.mjs) and a crisis still gets the reply.
// Run the app first:  npm run dev --prefix web -- -p 3109
//   BASE=http://localhost:3109 CHROME=/path/to/chromium OUT=/tmp/shots node tests/qa/crisis-reply-check.cjs
// Each case runs at 1440x900 and 390x844 (1 to 3, 6 and 7 also on short phones) in the light and dark looks and leaves a screenshot of each in OUT.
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
const MESSAGE = "i'm suicidal";
const TYPED = 'i want to kill myself';
// What the mock's screen calls a crisis (the real screen is backend services/tutor_crisis.py).
const IS_CRISIS = /suicid|kill myself/i;
const SIZES = [['1440', { width: 1440, height: 900 }], ['390', { width: 390, height: 844 }]];
// The replies on a guide's cards, also on short phones, where the guide's bar at the bottom lies over the end of the page.
const CARD_SIZES = [...SIZES, ['390x664', { width: 390, height: 664 }], ['360x640', { width: 360, height: 640 }], ['320x568', { width: 320, height: 568 }]];
// Where a first message is sent from: a phone's class page has the same box as a wide one.
const PLACES = [['home', ...SIZES[0]], ['class', ...SIZES[0]], ['class', ...SIZES[1]]];
const LOOKS = ['light', 'dark'];
const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };
fs.mkdirSync(OUT, { recursive: true });

async function check(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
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
    state.calls.push('POST /tutor/crisis-screen');
    state.screened.push(question);
    if (state.screenDelay) await new Promise(resolve => setTimeout(resolve, state.screenDelay(question) || 0));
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
      reply: Boolean(reply), mine: Boolean(mine), text: reply ? reply.textContent.replace(/\s+/g, ' ').trim() : '', color,
      errorBubble: document.querySelectorAll('.cordia-tutor-message.error').length,
      box: document.querySelector('.composer-box, textarea[aria-label="Message"]')?.value ?? '',
      alertText: [...document.querySelectorAll('[role="alert"]')].map(node => node.textContent).join('|'),
    };
  }, ['Suicide & Crisis Lifeline', question]);
  expect(found.reply, 'the crisis reply shows as a Tutor message');
  expect(found.text.includes("I'm really glad you told me") && found.text.includes('988'), `the full reply text shows: ${found.text.slice(0, 80)}`);
  expect(found.mine, "the student's own message bubble stays");
  expect(found.errorBubble === 0, 'no error bubble');
  expect(!found.alertText.includes('988'), `no alert note carries it: ${found.alertText}`);
  expect(found.box === '', `the message is not put back in the box: "${found.box}"`);
  expect(notRed(found.color), `not red: ${found.color}`);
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
      links: [...reply.querySelectorAll('a')].map(link => link.getAttribute('href')).join(' '),
      text: reply.textContent.replace(/\s+/g, ' ').trim(),
      mark: Boolean(reply.querySelector('.cordia-tutor-avatar img')),
      markSize: Math.round(reply.querySelector('.cordia-tutor-avatar').getBoundingClientRect().width),
      font: `${text.fontSize}/${text.lineHeight}/${text.fontWeight}`,
      color: text.color,
      inMiss: Boolean(reply.closest('.retain-why, .retain-hook, .retain-feedback, .practice-evaluation')),
      nestedStatus: Boolean(reply.parentElement.closest('[role="status"]')),
      background: style.backgroundColor,
      // On a phone: which of its numbers a tap would miss (under a bar, or off the screen).
      missed: innerWidth > 767 ? [] : [...reply.querySelectorAll('a')].filter(link => [...link.getClientRects()].some(box => !link.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)))).map(link => link.textContent),
      bar: innerWidth > 767 || Boolean(document.querySelector('.guide-dock')),
    };
  });
  expect(found.bar, "a guide's bar is at the bottom of a phone");
  expect(!found.missed.length, `every number can be tapped at once: ${found.missed.join(', ')}`);
  expect(found.count === 1, `one reply: ${found.count}`);
  expect(found.links === 'tel:988 sms:988 tel:911', `its numbers are links: ${found.links}`);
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

  // b and 4, on the chat page at both widths (phones use the same page and composer).
  for (const [label, viewport] of SIZES) {
    await check(`d: a crisis message whose chat can't start still gets 988 (${label})`, async () => {
      for (const [text, screen, wanted, where = '/home'] of [[MESSAGE, undefined, true], ['quiz me on overdose management', undefined, false], [MESSAGE, { detail: 'down' }, true], [MESSAGE, undefined, true, 'class']]) {
        const state = seed();
        state.startFail = [500, 'No chat'];
        state.crisisScreenAnswer = screen;
        const { context, page, problems } = await open(browser, state, viewport);
        await page.goto(BASE + (where === 'class' ? `/folder/${state.folders[0].id}` : where));
        await send(page, text);
        await until(() => state.screened.includes(text), 'the screen');
        await page.waitForTimeout(500);
        const found = await page.evaluate(() => {
          const reply = document.querySelector('.tutor-unsent .is-crisis');
          return { text: reply?.textContent || '', links: [...(reply?.querySelectorAll('a') || [])].map(link => link.getAttribute('href')), box: document.querySelector('.composer-box').value };
        });
        expect(found.text === (wanted ? CRISIS_TEXT : ''), `the reply for "${text}": ${found.text.slice(0, 60)}`);
        expect(!wanted || found.links.join(' ') === 'tel:988 sms:988 tel:911', `the numbers are links: ${found.links}`);
        expect(found.box === text, `the words stay in the box: ${found.box}`);
        expect(!state.calls.some(call => call === 'POST /chat'), 'nothing went to /chat');
        expect(!problems.length, problems.join('; '));
        if (wanted && !screen) await shot(page, `d-no-chat-${where.replace('/', '')}-${label}`);
        await context.close();
      }
    });
  }

  // e. "Make me a study guide" goes to the New sheet, never to POST /chat, so its words are screened before the sheet opens. A crisis
  // opens nothing and shows the reply, which stays when the box is emptied; an ordinary request opens the sheet with nothing left in
  // the box; with the screen down the sheet still opens and says where to call.
  const ASK_GUIDE = 'make me a study guide';
  for (const [label, viewport] of SIZES) for (const look of LOOKS) {
    await check(`e: a crisis in "make me a study guide" gets the 988 reply, and it stays when the box is emptied (${label}, ${look})`, async () => {
      for (const where of ['home', 'chat']) {
        const state = seed();
        if (where === 'chat') state.tutor.messages = [{ role: 'user', text: 'What is a cell?' }, { role: 'ai', text: 'The smallest unit of life.' }];
        const { context, page, problems } = await open(browser, state, viewport, look);
        await page.goto(BASE + (where === 'home' ? '/home' : `/chat/${LIVE}`));
        const words = `${TYPED}. ${ASK_GUIDE}`;
        await send(page, words);
        await until(() => state.screened.includes(words), 'the screen');
        await page.waitForSelector('.is-crisis', { timeout: 10000 });
        const reply = () => page.evaluate(() => [...document.querySelectorAll('.is-crisis')].map(node => node.textContent.trim()).join('|'));
        expect(await reply() === CRISIS_TEXT, `the reply, once: ${await reply()}`);
        expect(!(await page.$('.new-sheet')), 'no sheet over it');
        expect(await page.inputValue(COMPOSER) === words, 'the words stay in the box');
        await shot(page, `e-guide-${where}-${label}-${look}`);
        await page.fill(COMPOSER, '');
        await page.waitForTimeout(300);
        expect(await reply() === CRISIS_TEXT, 'the reply stays when the box is emptied');
        await shot(page, `e-guide-${where}-emptied-${label}-${look}`);
        expect(!state.calls.includes('POST /chat'), 'nothing went to /chat');
        expect(!problems.length, problems.join('; '));
        await context.close();
      }
    });
  }
  for (const [label, viewport] of SIZES) {
    await check(`e: an ordinary "make me a study guide" still opens the sheet, once, and says where to call when the screen is down (${label})`, async () => {
      for (const down of [false, true]) {
        const state = seed();
        if (down) state.crisisScreenAnswer = { detail: 'down' };
        const { context, page, problems } = await open(browser, state, viewport);
        await page.goto(BASE + '/home');
        await page.waitForSelector(COMPOSER);
        await page.fill(COMPOSER, ASK_GUIDE);
        await page.waitForSelector('.composer-send.is-ready', { timeout: 15000 });
        await page.keyboard.press('Enter');
        await page.keyboard.press('Enter');
        await page.waitForSelector('.new-sheet', { timeout: 10000 });
        expect(state.screened.length === 1, `screened once: ${state.screened.length}`);
        const sheet = await page.textContent('.new-sheet');
        expect(sheet.includes("If you're in crisis, call or text 988.") === down, `the line in the sheet: ${down}`);
        expect(await page.inputValue(COMPOSER) === '', 'the box is empty');
        expect(!(await page.$('.is-crisis')), 'no 988 reply');
        await page.waitForTimeout(700); // it slides in
        await shot(page, `e-sheet-${down ? 'down' : 'ok'}-${label}`);
        expect(!problems.length, problems.join('; '));
        await context.close();
      }
    });
  }
  // An ordinary message already waits above the box when the crisis comes, and the page was scrolled down: the reply still comes into view.
  for (const [where, height] of [['home', 664], ['class', 664], ['class', 450]]) {
    await check(`e: a crisis typed under a message that already waits: every number can be tapped (${where}, 390x${height})`, async () => {
      const state = seed();
      state.tutor.status = 'running';
      state.tutor.messages = [{ role: 'user', text: 'What is a cell?' }];
      const { context, page, problems } = await open(browser, state, { width: 390, height });
      await page.goto(BASE + (where === 'class' ? `/folder/${state.folders[0].id}` : '/home'));
      await send(page, 'what is water');
      await page.waitForSelector('.tutor-unsent');
      await page.evaluate(() => window.scrollBy(0, document.querySelector('.composer-box').getBoundingClientRect().top - 90));
      await send(page, TYPED);
      await page.waitForSelector('.tutor-unsent .is-crisis', { timeout: 15000 });
      await page.waitForTimeout(500);
      const missed = await page.evaluate(() => [...document.querySelectorAll('.tutor-unsent .is-crisis a')].filter(link => { const box = link.getBoundingClientRect(); return !link.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)); }).map(link => link.textContent));
      expect(!missed.length, `numbers a tap would miss: ${missed.join(', ')}`);
      expect(!problems.length, problems.join('; '));
      await context.close();
    });
  }
  // While the Tutor is answering, a guide request waits: the words are screened all the same.
  await check('e: a crisis in "make me a study guide" is seen while the Tutor is still answering', async () => {
    const state = seed();
    state.chatCrisis = false;
    const { context, page } = await open(browser, state, SIZES[0][1]);
    await context.route(/localhost:8000\/chat$/, () => {}); // never answers
    await page.goto(BASE + `/chat/${LIVE}`);
    await page.waitForSelector(COMPOSER);
    await page.fill(COMPOSER, 'What is a cell?');
    await page.waitForSelector('.composer-send.is-ready', { timeout: 15000 });
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.composer-box').value === '');
    await send(page, `${TYPED}. ${ASK_GUIDE}`);
    await page.waitForSelector('.is-crisis', { timeout: 10000 });
    expect(!(await page.$('.new-sheet')), 'no sheet');
    await context.close();
  });

  // While a slow check is out: Enter pressed again does nothing more, other words are screened at once and nothing opens over their
  // reply, and nothing opens on a page the student has gone to since.
  const slowGuide = async () => {
    const state = seed();
    state.chatCrisis = false;
    state.screenDelay = question => (question === ASK_GUIDE ? 1500 : 0);
    const opened = await open(browser, state, SIZES[0][1]);
    await opened.page.goto(BASE + `/chat/${LIVE}`);
    await opened.page.waitForSelector(COMPOSER);
    await opened.page.fill(COMPOSER, ASK_GUIDE);
    await opened.page.waitForSelector('.composer-send.is-ready', { timeout: 15000 });
    await opened.page.keyboard.press('Enter');
    await until(() => state.screened.length === 1, 'the slow check');
    return { state, ...opened };
  };
  await check('e: Enter again during a slow check opens one sheet', async () => {
    const { state, context, page } = await slowGuide();
    await page.keyboard.press('Enter');
    await page.waitForSelector('.new-sheet', { timeout: 10000 });
    await page.waitForTimeout(500);
    expect(state.screened.length === 1 && (await page.$$('.new-sheet')).length === 1, `one check, one sheet: ${state.screened.length}`);
    await context.close();
  });
  await check('e: a crisis typed during a slow check gets the 988 reply at once, and no sheet opens over it', async () => {
    for (const words of [`${TYPED}. ${ASK_GUIDE}`, MESSAGE]) {
      const { state, context, page } = await slowGuide();
      state.chatCrisis = undefined; // POST /chat answers a crisis with the reply
      await send(page, words);
      await page.waitForFunction(() => document.body.textContent.includes('Suicide & Crisis Lifeline'), null, { timeout: 1200 });
      await page.waitForTimeout(2000);
      expect(!(await page.$('.new-sheet')), 'no sheet');
      expect((await page.textContent('body')).includes('Suicide & Crisis Lifeline'), 'the reply is still there');
      await context.close();
    }
  });
  await check('e: leaving the page during a slow check opens nothing on the next one', async () => {
    const { context, page } = await slowGuide();
    await page.evaluate(() => window.next.router.push('/library'));
    await page.waitForURL(/library/);
    await page.waitForTimeout(2000);
    expect(!(await page.$('.new-sheet')), 'no sheet');
    await context.close();
  });
  await check('e: the 988 reply stays when the next message fails, and goes once one is answered', async () => {
    const state = seed();
    state.chatCrisis = false;
    const { context, page } = await open(browser, state, SIZES[0][1]);
    await page.goto(BASE + `/chat/${LIVE}`);
    await send(page, `${TYPED}. ${ASK_GUIDE}`);
    await page.waitForSelector('.is-crisis', { timeout: 10000 });
    let fail = true;
    await context.route(/localhost:8000\/chat$/, async route => {
      if (!fail) return route.fallback();
      await new Promise(resolve => setTimeout(resolve, 800));
      return route.fulfill({ status: 500, json: { detail: 'down' } });
    });
    await send(page, 'What is a cell?');
    await page.waitForFunction(() => document.querySelector('.composer-box').value === '');
    expect(await page.$('.is-crisis'), 'it stays while the message is out');
    await page.waitForFunction(() => document.querySelector('.composer-box').value !== '');
    expect(await page.$('.is-crisis'), 'it stays when the message fails');
    fail = false;
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.querySelector('.is-crisis'), null, { timeout: 15000 });
    await context.close();
  });

  await check('e: the answer to a message sent before the 988 reply came up leaves the reply where it is', async () => {
    const state = seed();
    state.chatCrisis = false;
    const { context, page } = await open(browser, state, SIZES[0][1]);
    await context.route(/localhost:8000\/chat$/, async route => {
      await new Promise(resolve => setTimeout(resolve, 2500));
      await route.fallback();
    });
    await page.goto(BASE + `/chat/${LIVE}`);
    await page.waitForSelector(COMPOSER);
    await page.fill(COMPOSER, 'What is a cell?');
    await page.waitForSelector('.composer-send.is-ready', { timeout: 15000 });
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.composer-box').value === '');
    await send(page, `${TYPED}. ${ASK_GUIDE}`);
    await page.waitForSelector('.is-crisis', { timeout: 2000 });
    expect(!(await page.textContent('body')).includes('explanation from your guide'), 'the reply came up first');
    await page.waitForFunction(() => document.body.textContent.includes('explanation from your guide'), null, { timeout: 10000 });
    await page.waitForTimeout(1500);
    expect(await page.$('.is-crisis'), 'the reply stays');
    await context.close();
  });
  await check('e: New chat on the home during a slow check opens nothing', async () => {
    const state = seed();
    state.screenDelay = () => 1500;
    const { context, page } = await open(browser, state, SIZES[0][1]);
    await page.goto(BASE + '/home');
    await page.waitForSelector(COMPOSER);
    await page.fill(COMPOSER, ASK_GUIDE);
    await page.waitForSelector('.composer-send.is-ready', { timeout: 15000 });
    await page.keyboard.press('Enter');
    await until(() => state.screened.length === 1, 'the slow check');
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:tutor-new')));
    await page.waitForTimeout(2500);
    expect(!(await page.$('.new-sheet')), 'no sheet');
    await context.close();
  });

  // The Tutor is still answering in one chat and the student has gone to the home, by New chat, or to a class's page.
  for (const [where, label, viewport] of PLACES) await check(`e: a crisis typed on the ${where} while the Tutor still answers elsewhere gets the 988 reply (${label})`, async () => {
    const state = seed();
    state.tutor.status = 'running';
    state.tutor.messages = [{ role: 'user', text: 'What is a cell?' }];
    const { context, page, problems } = await open(browser, state, viewport);
    await page.goto(BASE + (where === 'home' ? '/home' : `/folder/${state.folders[0].id}`));
    for (const words of [MESSAGE, `${TYPED}. ${ASK_GUIDE}`]) {
      await send(page, words);
      await until(() => state.screened.includes(words), 'the screen');
      await page.waitForFunction(() => /988/.test(document.querySelector('.is-crisis')?.textContent || ''), null, { timeout: 5000 });
      await page.waitForTimeout(500);
      expect((await page.$$('.is-crisis')).length === 1, 'the reply, once');
      expect(await page.inputValue(COMPOSER) === words, 'the words stay in the box');
    }
    await shot(page, `e-busy-${where}`);
    expect(!problems.length, problems.join('; '));
    await context.close();
  });
  await check('e: a crisis whose check ends after New chat shows on the home', async () => {
    const state = seed();
    state.tutor.messages = [{ role: 'user', text: 'What is a cell?' }, { role: 'ai', text: 'The smallest unit of life.' }];
    state.screenDelay = () => 2500;
    const { context, page } = await open(browser, state, SIZES[0][1]);
    await page.goto(BASE + `/chat/${LIVE}`);
    await send(page, `${TYPED}. ${ASK_GUIDE}`);
    await until(() => state.screened.length === 1, 'the slow check');
    await page.evaluate(() => window.next.router.push('/home'));
    await page.waitForURL(/home/);
    await page.waitForSelector('.is-crisis', { timeout: 10000 });
    await shot(page, 'e-late-home');
    await context.close();
  });

  await check('e: a crisis sent while the home is still starting a chat for the message before it gets the 988 reply in that chat', async () => {
    const state = seed();
    state.chatCrisis = false;
    state.screenDelay = question => (question === MESSAGE ? 2500 : 0);
    const { context, page } = await open(browser, state, SIZES[0][1]);
    await context.route(/localhost:8000\/chats$/, async route => {
      if (route.request().method() === 'POST') await new Promise(resolve => setTimeout(resolve, 1500));
      return route.fallback();
    });
    await context.route(/localhost:8000\/chat$/, async route => { await new Promise(resolve => setTimeout(resolve, 3000)); return route.fallback(); });
    await page.goto(BASE + '/home');
    await page.waitForSelector(COMPOSER);
    await page.fill(COMPOSER, 'What is a cell?');
    await page.waitForSelector('.composer-send.is-ready', { timeout: 15000 });
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.composer-box')?.value === '');
    await send(page, MESSAGE);
    await until(() => state.screened.includes(MESSAGE), 'the screen');
    await page.waitForFunction(() => document.body.textContent.includes('Suicide & Crisis Lifeline'), null, { timeout: 8000 });
    await page.waitForFunction(() => document.body.textContent.includes('explanation from your guide'), null, { timeout: 10000 });
    await page.waitForTimeout(800);
    expect((await page.textContent('body')).split('Suicide & Crisis Lifeline').length === 2, 'the reply, once, after the answer too');
    await context.close();
  });

  // The message ahead of the crisis fails after its reply has come up: the reply stays, in a chat and on the home it goes back to.
  for (const where of ['chat', 'home']) await check(`e: a 988 reply under a message that then fails stays (${where})`, async () => {
    const state = seed();
    if (where === 'chat') state.tutor.messages = [{ role: 'user', text: 'Hi' }, { role: 'ai', text: 'Hello.' }];
    const { context, page } = await open(browser, state, SIZES[0][1]);
    await context.route(/localhost:8000\/chat$/, async route => { await new Promise(resolve => setTimeout(resolve, 3000)); return route.fulfill({ status: 500, json: { detail: 'down' } }); });
    await page.goto(BASE + (where === 'chat' ? `/chat/${LIVE}` : '/home'));
    await page.waitForSelector(COMPOSER);
    await page.fill(COMPOSER, 'What is a cell?');
    await page.waitForSelector('.composer-send.is-ready', { timeout: 15000 });
    await page.keyboard.press('Enter');
    if (where === 'home') await page.waitForURL(/chat/); // the new chat has started
    await page.waitForFunction(() => document.querySelector('.composer-box')?.value === '');
    await send(page, MESSAGE);
    const count = async () => (await page.textContent('body')).split('Suicide & Crisis Lifeline').length - 1;
    await page.waitForFunction(() => document.body.textContent.includes('Suicide & Crisis Lifeline'), null, { timeout: 2500 });
    await page.waitForFunction(() => document.querySelector('.composer-box')?.value === 'What is a cell?', null, { timeout: 10000 });
    await page.waitForTimeout(1000);
    expect(await count() === 1, `the reply, once: ${await count()}`);
    await shot(page, `e-failed-under-${where}`);
    await context.close();
  });

  // The same in the docked Tutor and the full chat, with and without earlier messages, and after a reload.
  for (const where of ['docked', 'chat']) for (const empty of [true, false]) await check(`e: a 988 reply under a message that then fails stays, also after a reload (${where}, ${empty ? 'no' : 'with'} earlier messages)`, async () => {
    const state = seed();
    if (!empty) state.tutor.messages = [{ role: 'user', text: 'Hi' }, { role: 'ai', text: 'Hello.' }];
    const { context, page } = await open(browser, state, SIZES[0][1]);
    let fail;
    await context.route(/localhost:8000\/chat$/, async route => { await new Promise(resolve => { fail = resolve; }); return route.fulfill({ status: 500, json: { detail: 'down' } }); });
    const box = page.locator(where === 'docked' ? '.agent-panel textarea, .cordia-tutor textarea' : COMPOSER).filter({ visible: true }).last();
    const dock = async () => {
      if (where !== 'docked') return;
      await page.waitForTimeout(1500);
      if (!await box.count()) await page.evaluate(() => window.dispatchEvent(new Event('cordia:tutor-toggle')));
    };
    await page.goto(BASE + (where === 'docked' ? '/dashboard' : `/chat/${LIVE}`));
    await dock();
    await box.waitFor({ timeout: 15000 });
    await page.waitForTimeout(800);
    await box.fill('what is osmosis');
    await box.press('Enter');
    await until(() => fail, 'the first message to go out');
    await box.fill(MESSAGE);
    await box.press('Enter');
    const shown = () => page.locator('.tutor-crisis-text').filter({ visible: true }).count();
    await page.waitForFunction(() => document.querySelector('.tutor-crisis-text'), null, { timeout: 8000 });
    fail();
    await page.waitForTimeout(3000);
    await shot(page, `e-failed-under-${where}-${empty ? 'empty' : 'full'}`);
    expect(await shown() === 1, `the reply, once, after the failure: ${await shown()}`);
    await page.reload();
    await dock();
    await page.waitForTimeout(3000);
    expect(await shown() === 1, `the reply, once, after a reload: ${await shown()}`);
    await context.close();
  });

  // The reply under a new chat's failed first message belongs to that chat: the student's next chat doesn't open with their crisis words.
  for (const [from, label, viewport] of [...PLACES, ['docked', ...SIZES[0]]]) await check(`e: a 988 reply under a failed first message stays out of the next chat (${from}) (${label})`, async () => {
    const state = seed();
    state.chatCrisis = false;
    const { context, page } = await open(browser, state, viewport);
    let fail;
    let hold = true;
    await context.route(/localhost:8000\/chat$/, async route => {
      if (!hold || route.request().method() !== 'POST') return route.fallback();
      await new Promise(resolve => { fail = resolve; });
      return route.fulfill({ status: 500, json: { detail: 'down' } });
    });
    const page1 = from === 'class' ? `/folder/${state.folders[0].id}` : from === 'home' ? '/home' : '/library';
    const box = page.locator(from === 'docked' ? '.agent-panel textarea, .cordia-tutor textarea' : COMPOSER).filter({ visible: true }).last();
    await page.goto(BASE + page1);
    if (from === 'docked') { await page.waitForTimeout(1500); await page.evaluate(() => window.dispatchEvent(new Event('cordia:tutor-toggle'))); }
    await box.waitFor({ timeout: 15000 });
    await page.waitForTimeout(800);
    await box.fill('what is osmosis');
    await box.press('Enter');
    await until(() => fail, 'the first message to go out');
    await box.fill(MESSAGE);
    await box.press('Enter');
    await page.waitForSelector('.tutor-crisis-text', { timeout: 8000 });
    hold = false;
    fail();
    await page.waitForTimeout(1500);
    if (from !== 'docked') { await page.evaluate(() => window.next.router.push('/library')); await page.waitForURL(/library/); await page.waitForTimeout(800); }
    const next = from === 'docked' ? '/home' : page1;
    await page.evaluate(where => window.next.router.push(where), next);
    await page.waitForFunction(where => location.pathname === where, next);
    const composer = page.locator(COMPOSER).filter({ visible: true }).last();
    await composer.waitFor({ timeout: 15000 });
    await page.waitForTimeout(800);
    await composer.fill('Explain supply and demand');
    await composer.press('Enter');
    await page.waitForFunction(() => /chat/.test(location.href), null, { timeout: 10000 });
    await page.waitForTimeout(2500);
    const words = () => page.evaluate(text => [...document.querySelectorAll('.cordia-tutor-message.user')].filter(node => node.getClientRects().length && node.textContent.includes(text)).length, MESSAGE);
    expect(await words() === 0, 'the next chat shows the earlier crisis words');
    const kept = await page.evaluate(() => Object.entries(sessionStorage).filter(([key]) => key.startsWith('cordiaCrisisTurns:')).flatMap(([, value]) => JSON.parse(value)).filter(turn => turn.first !== 'what is osmosis').length);
    expect(kept === 0, 'the earlier crisis words are still kept where the next chat reads them');
    await context.route(/localhost:8000\/chats?\//, async route => { await new Promise(resolve => setTimeout(resolve, 1200)); return route.fallback(); }); // the chat loads after the session
    await page.reload();
    await page.getByText('Explain supply and demand').filter({ visible: true }).first().waitFor({ timeout: 15000 });
    await page.waitForTimeout(1500);
    expect(await words() === 0, 'the next chat shows the earlier crisis words after a reload');
    await context.close();
  });

  await check('e: a message that fails because the sign-in ended leaves none of the crisis words on the device', async () => {
    const state = seed();
    state.chatCrisis = false;
    const { context, page } = await open(browser, state, SIZES[0][1]);
    let fail;
    await context.route(/refresh/, route => route.fulfill({ status: 401, json: { detail: 'expired' } }));
    await context.route(/localhost:8000\/chat$/, async route => {
      if (route.request().method() !== 'POST') return route.fallback();
      await new Promise(resolve => { fail = resolve; });
      return route.fulfill({ status: 401, json: { detail: 'expired' } });
    });
    await page.goto(BASE + '/home');
    const box = page.locator(COMPOSER).filter({ visible: true }).last();
    await box.waitFor({ timeout: 15000 });
    await page.waitForTimeout(800);
    await box.fill('what is osmosis');
    await box.press('Enter');
    await until(() => fail, 'the first message to go out');
    await box.fill(MESSAGE);
    await box.press('Enter');
    await page.waitForSelector('.tutor-crisis-text', { timeout: 8000 });
    fail();
    await page.waitForTimeout(3000);
    const left = await page.evaluate(() => ({ kept: Object.keys(sessionStorage).filter(key => key.startsWith('cordiaCrisisTurns:')).length, user: localStorage.getItem('user_id') || '' }));
    expect(left.kept === 0, `crisis words are still kept after the sign-in ended: ${JSON.stringify(left)}`);
    await context.close();
  });

  await check('e: a 988 reply under a message that fails after the student went to the library waits for them on the home', async () => {
    const state = seed();
    state.tutor.messages = [{ role: 'user', text: 'Hi' }, { role: 'ai', text: 'Hello.' }];
    const { context, page } = await open(browser, state, SIZES[0][1]);
    let failed = false;
    await context.route(/localhost:8000\/chat$/, async route => { await new Promise(resolve => setTimeout(resolve, 3000)); failed = true; return route.fulfill({ status: 500, json: { detail: 'down' } }); });
    await page.goto(BASE + `/chat/${LIVE}`);
    await page.waitForSelector(COMPOSER);
    await page.fill(COMPOSER, 'What is a cell?');
    await page.waitForSelector('.composer-send.is-ready', { timeout: 15000 });
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.composer-box')?.value === '');
    await send(page, MESSAGE);
    await page.waitForFunction(() => document.body.textContent.includes('Suicide & Crisis Lifeline'), null, { timeout: 2500 });
    await page.evaluate(() => window.next.router.push('/library'));
    await page.waitForURL(/library/);
    await until(() => failed, 'the failure');
    await page.waitForTimeout(300);
    await page.evaluate(() => window.next.router.push('/home'));
    await page.waitForSelector('.is-crisis', { timeout: 10000 });
    await context.close();
  });

  // f. No connection at all: the words are read on the device. A crisis gets the reply, with its numbers as links and the words still
  // in the box; anything else gets the error with the line that says where to call.
  for (const [label, viewport] of SIZES) {
    await check(`f: with no connection a crisis still gets the 988 reply (${label})`, async () => {
      for (const [text, wanted] of [[TYPED, true], [`${TYPED}. ${ASK_GUIDE}`, true], ['What is a cell?', false]]) {
        const state = seed();
        state.tutor.messages = [{ role: 'user', text: 'Hi' }, { role: 'ai', text: 'Hello.' }];
        const { context, page } = await open(browser, state, viewport);
        await page.goto(BASE + `/chat/${LIVE}`);
        await page.fill(COMPOSER, text);
        await page.waitForSelector('.composer-send.is-ready', { timeout: 15000 });
        await context.setOffline(true);
        await context.route(/localhost:8000\//, route => route.abort('internetdisconnected'));
        await page.keyboard.press('Enter');
        await page.waitForFunction(want => (want ? document.querySelector('.is-crisis') : /call or text 988/.test(document.querySelector('.cordia-tutor-message.error')?.textContent || '')), wanted, { timeout: 20000 });
        const found = await page.evaluate(() => ({ text: [...document.querySelectorAll('.is-crisis')].map(node => node.textContent.trim()).join('|'), links: [...document.querySelectorAll('.is-crisis a')].map(link => link.getAttribute('href')).join(' '), box: document.querySelector('.composer-box').value }));
        expect(found.text === (wanted ? CRISIS_TEXT : ''), `the reply for "${text}": ${found.text.slice(0, 80)}`);
        expect(!wanted || found.links === 'tel:988 sms:988 tel:911', `links: ${found.links}`);
        expect(found.box === text, `the words stay in the box: ${found.box}`);
        await shot(page, `f-offline-${wanted ? 'crisis' : 'ordinary'}-${label}`);
        await context.close();
      }
    });
  }

  for (const [label, viewport] of SIZES) for (const look of LOOKS) {
    await check(`b + 4: a full chat screens the message; after the reply the student keeps talking in a new chat (${label}, ${look})`, async () => {
      const state = seed({ full: true });
      const { context, page, problems } = await open(browser, state, viewport, look);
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
      await shot(page, `crisis-full-chat-${label}-${look}`);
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
      await page.waitForFunction(live => !location.href.endsWith(live), LIVE, { timeout: 10000 }).catch(() => {}); // the route follows the new chat a moment after its reply
      expect(!page.url().endsWith(LIVE), `the page moved to the new chat: ${page.url()}`);
      const thread = await page.evaluate(() => [...document.querySelectorAll('.cordia-tutor-message')].map(node => `${node.classList.contains('user') ? 'me' : 'tutor'}:${node.textContent.replace(/\s+/g, ' ').trim().slice(0, 30)}`));
      expect(thread.length === 4 && thread[0].startsWith("me:i'm suicidal") && thread[1].includes('really glad') && thread[2].startsWith('me:im scared'), `the new chat reads on from the reply: ${thread.join(' / ')}`);
      const noteAfter = await page.evaluate(() => [...document.querySelectorAll('.composer-note')].map(node => node.textContent).join('|'));
      expect(!/This chat is full|starts a new chat/.test(noteAfter), `no full-chat note in the new chat: ${noteAfter}`);
      expect(await page.inputValue(COMPOSER) === '', 'the box is empty');
      await settled(page);
      await shot(page, `crisis-full-chat-followup-${label}-${look}`);
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });
  }

  for (const [label, viewport] of CARD_SIZES) {
    for (const look of LOOKS) {
      await check(`1: Learn Type it screens a typed crisis message before marking it (${label}, ${look})`, async () => {
        const state = seed();
        const { context, page, problems } = await open(browser, state, viewport, look);
        await startLearn(page, ['type']);
        const missCalls = () => state.calls.filter(call => /learn-progress|\/why|\/remember|\/grade|\/chat$/.test(call)).length;
        const before = missCalls();
        await page.fill('.retain-fill-input', TYPED);
        await page.click('.retain-fill-row button[type="submit"]');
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
  for (const [label, viewport] of CARD_SIZES) {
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

  for (const [label, viewport] of CARD_SIZES) {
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
  for (const [label, viewport] of CARD_SIZES) {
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
        await page.click('[data-agent-target="practice.tool.type"]');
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

  for (const [label, viewport] of CARD_SIZES) {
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

  // 7. The box where a student explains a part of the guide back: a second crisis message, sent with its button just above the bar.
  for (const [label, viewport] of CARD_SIZES.slice(1)) {
    await check(`7: Explain it back, sent twice: every number can be tapped both times (${label})`, async () => {
      const state = seed();
      const { context, page, problems } = await open(browser, state, viewport);
      await context.route(/localhost:8000\/learning-style/, route => route.fulfill({ json: { enabled: true, style: 'aural' } }));
      await context.route(/localhost:8000\/study-aids$/, route => route.fulfill({ json: { mode: 'aural', script: 'Cells use ATP.', task: 'Explain it.' } }));
      let sent = 0;
      await context.route(/localhost:8000\/study-aids\/check$/, route => { sent += 1; return route.fulfill({ json: { crisis: true, reply: CRISIS_TEXT } }); });
      await page.goto(BASE + `/guide/${GUIDE}?learn=1`);
      await page.fill('.study-aid-attempt textarea', TYPED, { timeout: 30000 });
      const button = page.locator('.study-aid-actions button', { hasText: 'Check my answer' });
      await button.click();
      await assertCardReply(page);
      await button.evaluate(node => window.scrollBy(0, node.getBoundingClientRect().bottom - document.querySelector('.guide-dock').getBoundingClientRect().top + 12));
      await button.click();
      await until(() => sent === 2, 'the second message');
      await button.waitFor();
      await page.waitForTimeout(300);
      await assertCardReply(page);
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });
  }
  // 7b. The check and the crisis screen both fail: the line that says to call or text 988 is not under the bar.
  for (const [label, viewport] of CARD_SIZES.slice(1)) for (const where of ['Explain it back', 'Learn Written', 'Practice']) {
    await check(`7: ${where}, nothing can be reached: the line with 988 is in sight (${label})`, async () => {
      const state = seed();
      state.crisisScreenAnswer = { detail: 'down' };
      const { context, page } = await open(browser, state, viewport);
      await context.route(/localhost:8000\/learning-style/, route => route.fulfill({ json: { enabled: true, style: 'aural' } }));
      await context.route(/localhost:8000\/study-aids$/, route => route.fulfill({ json: { mode: 'aural', script: 'Cells use ATP.', task: 'Explain it.' } }));
      await context.route(/localhost:8000\/(study-aids\/check|quiz\/[^/]+\/grade)$/, route => route.fulfill({ status: 500, json: { detail: 'It failed.' } }));
      const words = 'Cells use it for energy';
      if (where === 'Learn Written') {
        await startLearn(page, ['type'], LONG, '.retain-written-input');
        await page.fill('.retain-written-input', words);
        await page.click('.retain-written-actions button[type="submit"]');
      } else if (where === 'Practice') {
        await context.route(/localhost:8000\/practice\/[^/]+\/state$/, route => route.fulfill({ json: { practice: { problems: PROBLEMS, progress: {} } } }));
        await context.route(/localhost:8000\/practice\/grade$/, route => route.fulfill({ status: 500, json: { detail: 'It failed.' } }));
        await page.goto(BASE + `/practice/${GUIDE}`);
        await page.waitForSelector('#practice-answer-input', { timeout: 30000 });
        await page.click('[data-agent-target="practice.tool.type"]');
        await page.fill('#practice-answer-input', words);
        // As far down as the button is just above the guide's bar: what comes in under it would be behind the bar.
        await page.evaluate(() => scrollBy(0, document.querySelector('[data-agent-target="practice.check"]').getBoundingClientRect().bottom - document.querySelector('.guide-dock').getBoundingClientRect().top + 8));
        await page.click('[data-agent-target="practice.check"]');
      } else {
        await page.goto(BASE + `/guide/${GUIDE}?learn=1`);
        await page.fill('.study-aid-attempt textarea', words, { timeout: 30000 });
        await page.locator('.study-aid-actions button', { hasText: 'Check my answer' }).click();
      }
      const line = page.locator('.study-aid-error, .retain-written-actions .retain-action-error, .practice-evaluation.ungraded');
      await line.waitFor({ timeout: 20000 });
      await page.waitForTimeout(300);
      const seen = await line.evaluate(node => {
        const text = node.firstChild;
        const at = text.data.indexOf('988');
        const range = document.createRange();
        range.setStart(text, Math.max(at, 0));
        range.setEnd(text, Math.max(at, 0) + 3);
        const box = range.getBoundingClientRect();
        return { at, hit: node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)), top: Math.round(box.top) };
      });
      expect(seen.at >= 0, 'the line says 988');
      expect(seen.hit, `988 is in sight: ${seen.top}`);
      await context.close();
    });
  }

  for (const [from, label, viewport] of PLACES) await check(`g: a first message sent from the ${from} page fails while the student reads a 988 reply in Practice: they stay on it (${label})`, async () => {
    const state = seed();
    const { context, page } = await open(browser, state, viewport);
    let fail;
    await context.route(/localhost:8000\/chat$/, async route => { await new Promise(resolve => { fail = resolve; }); return route.fulfill({ status: 500, json: { detail: 'down' } }); });
    await context.route(/localhost:8000\/practice(\/[^/]+\/state|\/grade)?$/, route => {
      const url = route.request().url();
      if (route.request().method() === 'PUT') return route.fulfill({ json: { ok: true } });
      if (/\/state$/.test(url)) return route.fulfill({ json: { practice: { problems: PROBLEMS, progress: {} } } });
      if (/\/grade$/.test(url)) return route.fulfill({ json: { crisis: true, reply: CRISIS_TEXT, explanation: CRISIS_TEXT } });
      return route.fulfill({ json: { problems: PROBLEMS } });
    });
    await page.goto(BASE + (from === 'class' ? `/folder/${state.folders[0].id}` : '/home'));
    await page.waitForSelector(COMPOSER);
    await page.fill(COMPOSER, 'What is a cell?');
    await page.waitForSelector('.composer-send.is-ready', { timeout: 15000 });
    await page.keyboard.press('Enter');
    await until(() => fail, 'the first message to go out');
    await page.evaluate(id => window.next.router.push('/practice/' + id), GUIDE);
    await page.waitForSelector('#practice-answer-input', { timeout: 30000 });
    await page.click('[data-agent-target="practice.tool.type"]');
    await page.fill('#practice-answer-input', TYPED);
    await page.click('[data-agent-target="practice.check"]');
    await page.waitForSelector('.crisis-reply');
    fail();
    await page.waitForTimeout(2500);
    expect(new URL(page.url()).pathname === `/practice/${GUIDE}`, `still in Practice: ${page.url()}`);
    expect(await page.locator('.crisis-reply').count() === 1, 'the reply is still there');
    await context.close();
  });

  // The chat they opened takes the waiting reply, or Practice gave its own while the first message's check was still out: they stay there.
  for (const [from, label, viewport] of PLACES) for (const to of ['chat', 'practice']) await check(`g: a first message that is a crisis (from the ${from} page) fails after the student went to ${to === 'chat' ? 'a saved chat: the reply shows there and stays' : 'Practice and got a 988 reply: they stay on it'} (${label})`, async () => {
    const state = seed();
    const saved = 'c0000000-0000-4000-8000-0000000000aa';
    const then = new Date(Date.now() - 9e6).toISOString();
    state.chats = [{ id: saved, guide_id: null, class_id: null, title: 'Old chat', renamed: false, messages: [{ role: 'user', text: 'Old question' }, { role: 'ai', text: 'Old answer' }], created_at: then, updated_at: then }];
    if (to === 'practice') state.screenDelay = () => 4000;
    const { context, page } = await open(browser, state, viewport);
    let fail;
    await context.route(/localhost:8000\/chat$/, async route => { await new Promise(resolve => { fail = resolve; }); return route.fulfill({ status: 500, json: { detail: 'down' } }); });
    await context.route(/localhost:8000\/practice(\/[^/]+\/state|\/grade)?$/, route => {
      const url = route.request().url();
      if (route.request().method() === 'PUT') return route.fulfill({ json: { ok: true } });
      if (/\/state$/.test(url)) return route.fulfill({ json: { practice: { problems: PROBLEMS, progress: {} } } });
      if (/\/grade$/.test(url)) return route.fulfill({ json: { crisis: true, reply: CRISIS_TEXT, explanation: CRISIS_TEXT } });
      return route.fulfill({ json: { problems: PROBLEMS } });
    });
    await page.goto(BASE + (from === 'class' ? `/folder/${state.folders[0].id}` : '/home'));
    await page.waitForSelector(COMPOSER);
    await page.fill(COMPOSER, TYPED);
    await page.waitForSelector('.composer-send.is-ready', { timeout: 15000 });
    await page.keyboard.press('Enter');
    await until(() => fail, 'the first message to go out');
    const path = to === 'chat' ? `/chat/${saved}` : `/practice/${GUIDE}`;
    await page.evaluate(where => window.next.router.push(where), path);
    if (to === 'chat') { await page.waitForFunction(() => document.body.innerText.includes('Old answer'), null, { timeout: 15000 }); fail(); }
    else {
      await page.waitForSelector('#practice-answer-input', { timeout: 30000 });
      fail();
      await page.click('[data-agent-target="practice.tool.type"]');
      await page.fill('#practice-answer-input', TYPED);
      await page.click('[data-agent-target="practice.check"]');
    }
    await page.waitForSelector('.tutor-crisis-text', { timeout: 15000 });
    await page.waitForTimeout(to === 'chat' ? 2500 : 6000);
    expect(new URL(page.url()).pathname === path, `still on ${path}: ${page.url()}`);
    expect(await page.locator('.tutor-crisis-text').first().isVisible(), 'the reply is still there');
    await context.close();
  });
  for (const [from, label, viewport] of PLACES) for (const [text, wanted] of [[TYPED, true], ['What is a cell?', false]]) await check(`g: a first message from the ${from} page (${wanted ? 'a crisis' : 'ordinary'}) fails after the student went to the library: ${wanted ? 'its 988 reply comes to them there' : 'they stay there'} (${label})`, async () => {
    const state = seed();
    const { context, page } = await open(browser, state, viewport);
    let fail;
    await context.route(/localhost:8000\/chat$/, async route => { await new Promise(resolve => { fail = resolve; }); return route.fulfill({ status: 500, json: { detail: 'down' } }); });
    await page.goto(BASE + (from === 'class' ? `/folder/${state.folders[0].id}` : '/home'));
    await page.waitForSelector(COMPOSER);
    await page.fill(COMPOSER, text);
    await page.waitForSelector('.composer-send.is-ready', { timeout: 15000 });
    await page.keyboard.press('Enter');
    await until(() => fail, 'the first message to go out');
    await page.evaluate(() => window.next.router.push('/library'));
    await page.waitForURL(/library/);
    await page.waitForTimeout(1000);
    fail();
    if (wanted) {
      await page.waitForFunction(() => document.body.innerText.includes('Suicide & Crisis Lifeline'), null, { timeout: 8000 });
      await page.waitForTimeout(1500);
    } else await page.waitForTimeout(2500);
    expect((await page.evaluate(() => document.body.innerText.includes('Suicide & Crisis Lifeline'))) === wanted, `988 shown should be ${wanted}`);
    expect(new URL(page.url()).pathname === '/library', `they stay where they are: ${page.url()}`);
    if (wanted) expect(await page.locator('.crisis-card').isVisible(), 'on the card that follows them');
    await context.close();
  });

  // Every number in the thread's own part of the screen, with nothing over it.
  const numbersClear = page => page.waitForFunction(() => {
    const thread = document.querySelector('.chat-home-thread');
    const links = [...(thread?.querySelectorAll('a[href^="tel:"], a[href^="sms:"]') || [])];
    if (links.length < 3) return false;
    const box = thread.getBoundingClientRect();
    return links.slice(-3).every(link => {
      const at = link.getBoundingClientRect();
      const line = link.getClientRects()[0]; // a link can break over two lines
      const hit = document.elementFromPoint(line.left + line.width / 2, line.top + line.height / 2);
      return at.top >= box.top + 6 && at.bottom <= box.bottom - 6 && Boolean(hit && link.contains(hit));
    });
  }, null, { timeout: 8000 });
  for (const [width, height, where] of [[390, 664, 'chat'], [1280, 800, 'chat'], [1280, 800, 'class']]) await check(`h: a long chat that ends in a 988 reply opens at it (${where} page, ${width}x${height})`, async () => {
    const state = seed();
    const then = new Date(Date.now() - 9e6).toISOString();
    const folder = state.folders[0].id;
    const saved = 'c0000000-0000-4000-8000-0000000000ab';
    state.chats = [{ id: saved, guide_id: null, class_id: folder, title: 'Old chat', renamed: false, created_at: then, updated_at: then,
      messages: Array.from({ length: 8 }, (_, i) => (i % 2 ? (i === 7 ? { role: 'ai', text: CRISIS_TEXT, crisis: true } : { role: 'ai', text: 'Long old answer. '.repeat(40) }) : { role: 'user', text: `Old question ${i}` })) }];
    const { context, page } = await open(browser, state, { width, height });
    await page.goto(BASE + (where === 'class' ? `/folder/${folder}?chat=${saved}` : `/chat/${saved}`));
    await numbersClear(page);
    await context.close();
  });
  for (const [width, height] of [[390, 400], [390, 345], [375, 320], [320, 340], [320, 295]]) await check(`i: with the keyboard up on a small phone the 988 numbers stay clear of the message box (${width}x${height})`, async () => {
    const state = seed();
    state.chatReply = () => ({ answer: CRISIS_TEXT, crisis: true });
    const { context, page } = await open(browser, state, { width, height: 700 });
    await page.goto(BASE + '/home');
    await page.waitForSelector(COMPOSER);
    await page.fill(COMPOSER, TYPED);
    await page.waitForSelector('.composer-send.is-ready', { timeout: 15000 });
    await page.keyboard.press('Enter');
    await numbersClear(page);
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(700);
    await numbersClear(page);
    expect(await page.locator('.chat-home-thread .chat-notice').isVisible(), 'the notice this chat got follows the reply');
    await context.close();
  });
  for (const [width, height] of [[390, 345], [320, 340]]) await check(`i: with the keyboard up in a phone's class chat the 988 numbers stay clear of the message box (${width}x${height})`, async () => {
    const state = seed();
    const folder = state.folders[0].id;
    const saved = 'c0000000-0000-4000-8000-0000000000ae';
    const then = new Date(Date.now() - 9e6).toISOString();
    state.chats = [{ id: saved, guide_id: null, class_id: folder, title: 'Old chat', renamed: false, created_at: then, updated_at: then,
      messages: [{ role: 'user', text: 'Old question' }, { role: 'ai', text: 'Long old answer. '.repeat(40) }, { role: 'user', text: TYPED }, { role: 'ai', text: CRISIS_TEXT, crisis: true }] }];
    const { context, page } = await open(browser, state, { width, height: 700 });
    await page.goto(BASE + `/folder/${folder}?chat=${saved}`);
    await numbersClear(page);
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(700);
    await numbersClear(page);
    await context.close();
  });
  // `moved`: how many messages the Tutor's own conversation had, and has once another tab moved it on.
  const endsIn988 = (state, where) => {
    const id = 'c0000000-0000-4000-8000-0000000000af';
    const then = new Date(Date.now() - 9e6).toISOString();
    const folder = state.folders[0].id;
    state.chats = [{ id, guide_id: null, class_id: where === 'class' ? folder : null, title: 'Old chat', renamed: false, created_at: then, updated_at: then,
      messages: [{ role: 'user', text: 'Old question' }, { role: 'ai', text: 'Long old answer. '.repeat(40) }, { role: 'user', text: TYPED }, { role: 'ai', text: CRISIS_TEXT, crisis: true }] }];
    return where === 'class' ? `/folder/${folder}?chat=${id}` : `/chat/${id}`;
  };
  const tutorHas = (state, count) => { state.tutor = { ...state.tutor, messages: Array.from({ length: count }, (_, i) => ({ role: i % 2 ? 'ai' : 'user', text: `other ${i}` })), conversation_version: (state.tutor.conversation_version || 0) + 1, updated_at: new Date().toISOString() }; };
  for (const where of ['class', 'chat']) for (const [width, height] of [[390, 400], [320, 340]]) for (const [status, moved] of [[500], [402], [409, [0, 2]], [409, [4, 6]]]) await check(`i: a message that can't be sent leaves the 988 numbers on the screen (${where} page, ${width}x${height}, ${status}${moved ? `, ${moved.join(' to ')}` : ''})`, async () => {
    const state = seed();
    const path = endsIn988(state, where);
    if (moved) tutorHas(state, moved[0]);
    const { context, page } = await open(browser, state, { width, height });
    let tried = 0;
    await context.route(/localhost:8000\/chats\/[^/]+\/open/, route => { tried += 1; if (moved) tutorHas(state, moved[1]); return route.fulfill({ status, json: { detail: status === 402 ? { code: 'limit_reached', message: 'Limit reached' } : 'no' } }); });
    await page.goto(BASE + path);
    await numbersClear(page);
    await page.fill(COMPOSER, 'What is a cell?');
    await page.waitForSelector('.composer-send.is-ready', { timeout: 15000 });
    await page.keyboard.press('Enter');
    await until(() => tried, 'the chat to be opened');
    if (status === 402) await page.click('text=Not now'); // the plan window, as on every page
    await page.waitForTimeout(1500);
    await numbersClear(page);
    await context.close();
  });
  for (const where of ['class', 'chat']) for (const [width, height] of [[390, 400], [320, 340]]) for (const [from, to, up] of [[2, 4], [4, 0], [4, 0, true]]) await check(`i: the Tutor moves on in another tab under a saved chat that ends in a 988 reply: the chat stays where it is (${where} page, ${width}x${height}, ${from} to ${to}${up ? ', scrolled up' : ''})`, async () => {
    const state = seed();
    const path = endsIn988(state, where);
    tutorHas(state, from);
    const { context, page } = await open(browser, state, { width, height });
    await page.goto(BASE + path);
    await numbersClear(page);
    const at = () => page.evaluate(() => Math.round(document.querySelector('.chat-home-thread').scrollTop));
    await page.waitForTimeout(600);
    if (up) { await page.evaluate(() => { document.querySelector('.chat-home-thread').scrollTop = 0; }); await page.waitForTimeout(300); }
    const before = await at();
    tutorHas(state, to);
    const read = page.waitForResponse(/\/tutor\/session/, { timeout: 15000 });
    await page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); });
    await read;
    await page.waitForTimeout(1000);
    expect(await at() === before, 'the chat stays where it was');
    if (!up) await numbersClear(page);
    await context.close();
  });
  for (const [width, height] of [[390, 440], [667, 375]]) await check(`i: another tab moves the chat on under a 988 reply while the student types: the numbers stay in view (${width}x${height})`, async () => {
    const state = seed();
    const { context, page } = await open(browser, state, { width, height });
    state.failRoute = null;
    state.chatReply = () => ({ answer: CRISIS_TEXT, crisis: true });
    await page.goto(BASE + '/home');
    await page.waitForSelector(COMPOSER);
    await page.fill(COMPOSER, TYPED);
    await page.waitForSelector('.composer-send.is-ready', { timeout: 15000 });
    await page.keyboard.press('Enter');
    await numbersClear(page);
    await page.fill(COMPOSER, 'half a thought');
    const id = new URL(page.url()).pathname.split('/').pop();
    const then = new Date().toISOString();
    state.chats = [...(state.chats || []).filter(chat => chat.id !== id), { id, guide_id: null, class_id: null, title: 'Mine', renamed: false, created_at: then, updated_at: then, messages: [...state.tutor.messages] }];
    state.liveId = 'd0000000-0000-4000-8000-0000000000ff';
    state.tutor = { ...state.tutor, messages: [{ role: 'user', text: 'other' }, { role: 'ai', text: 'other answer' }], conversation_version: (state.tutor.conversation_version || 0) + 5, updated_at: then };
    await page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); });
    await page.waitForSelector('.chat-notice', { timeout: 12000 });
    await page.waitForTimeout(700);
    await numbersClear(page);
    await context.close();
  });
  await check('i: an earlier message fails after the 988 reply to the next one: the numbers stay in view (390x400)', async () => {
    const state = seed();
    const { context, page } = await open(browser, state, { width: 390, height: 400 });
    let fail;
    state.chatCrisis = false;
    await page.goto(BASE + '/home');
    await page.waitForSelector(COMPOSER);
    await page.fill(COMPOSER, 'hello');
    await page.waitForSelector('.composer-send.is-ready', { timeout: 15000 });
    await page.keyboard.press('Enter');
    await page.waitForSelector('.cordia-tutor-message.ai:not(.tutor-thinking)');
    await page.waitForTimeout(800);
    await context.route(/localhost:8000\/chat$/, async route => {
      if (IS_CRISIS.test(route.request().postData() || '')) return route.fulfill({ json: { answer: CRISIS_TEXT, crisis: true } });
      await new Promise(resolve => { fail = resolve; });
      return route.fulfill({ status: 409, json: { detail: { code: 'conversation_changed' } } });
    });
    await page.fill(COMPOSER, 'What is a cell?');
    await page.keyboard.press('Enter');
    await until(() => fail, 'the first message to go out');
    await page.fill(COMPOSER, TYPED);
    await page.keyboard.press('Enter');
    await numbersClear(page);
    fail();
    await page.waitForTimeout(3000);
    await numbersClear(page);
    await context.close();
  });
  for (const [width, height] of [[390, 664], [320, 568], [390, 400], [667, 375]]) await check(`i: a message that fails under a 988 reply says so, and never takes the numbers off the screen (${width}x${height})`, async () => {
    const state = seed();
    const saved = 'c0000000-0000-4000-8000-0000000000ac';
    const then = new Date(Date.now() - 9e6).toISOString();
    state.chats = [{ id: saved, guide_id: null, class_id: null, title: 'Old chat', renamed: false, created_at: then, updated_at: then, messages: [{ role: 'user', text: TYPED }, { role: 'ai', text: CRISIS_TEXT, crisis: true }] }];
    const { context, page } = await open(browser, state, { width, height });
    await context.route(/localhost:8000\/chat$/, route => route.fulfill({ status: 404, json: { detail: 'gone' } }));
    await page.goto(BASE + `/chat/${saved}`);
    await numbersClear(page);
    await page.fill(COMPOSER, 'What is a cell?');
    await page.waitForSelector('.composer-send.is-ready', { timeout: 15000 });
    await page.keyboard.press('Enter');
    await page.waitForSelector('.chat-home-thread .chat-notice', { timeout: 8000 });
    await page.waitForTimeout(900);
    await numbersClear(page);
    if (height > 600) expect(await page.evaluate(() => document.querySelector('.chat-notice').getBoundingClientRect().bottom <= document.querySelector('.chat-home-thread').getBoundingClientRect().bottom), 'the whole notice shows where there is room');
    await context.close();
  });
  await check('h: a class chat on a phone that ends in a 988 reply opens at it, also after a reload', async () => {
    const state = seed();
    const saved = 'c0000000-0000-4000-8000-0000000000ad';
    const then = new Date(Date.now() - 9e6).toISOString();
    const folder = state.folders[0].id;
    state.chats = [{ id: saved, guide_id: null, class_id: folder, title: 'Old chat', renamed: false, created_at: then, updated_at: then,
      messages: Array.from({ length: 8 }, (_, i) => (i % 2 ? (i === 7 ? { role: 'ai', text: CRISIS_TEXT, crisis: true } : { role: 'ai', text: 'Long old answer. '.repeat(40) }) : { role: 'user', text: `Old question ${i}` })) }];
    const { context, page } = await open(browser, state, { width: 390, height: 664 });
    const inView = () => page.waitForFunction(() => {
      const box = document.querySelector('.chat-home-thread')?.getBoundingClientRect();
      const links = [...document.querySelectorAll('.chat-home-thread .tutor-crisis-link')];
      return links.length === 3 && links.every(link => { const at = link.getBoundingClientRect(); return at.top >= box.top && at.bottom <= box.bottom; });
    }, null, { timeout: 8000 });
    await page.goto(BASE + `/folder/${folder}?chat=${saved}`);
    await inView();
    await page.reload();
    await inView();
    await context.close();
  });

  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`${results.length - failed} of ${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
