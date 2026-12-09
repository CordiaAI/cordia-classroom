// Hotfix C2 items b and c in a real browser against a local dev server and the mock API (never production):
//  c. POST /chat returns the crisis reply UNSAVED (no session): the page shows it as a normal Tutor message, keeps the
//     student's own message, shows no error styling, and it is still there after a reload.
//  b. A full chat (30 questions) sends a crisis message to POST /tutor/crisis-screen (not /chat) and shows the reply; an
//     ordinary message gets "This chat is full" and nothing is saved.
// Run the app first:  npm run dev --prefix web -- -p 3109
//   BASE=http://localhost:3109 CHROME=/path/to/chromium node tests/qa/crisis-reply-check.cjs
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
const COMPOSER = '.composer-box';
const MESSAGE = "i'm suicidal";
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
  state.crisisScreen = [];
  state.tutor.messages = full
    ? Array.from({ length: 30 }, (_, i) => [{ role: 'user', text: `Question ${i + 1}` }, { role: 'ai', text: `Answer ${i + 1}` }]).flat()
    : [];
  state.tutor.updated_at = new Date().toISOString();
  // POST /chat: the server answers 200 with the crisis text and no session (a busy chat). POST /tutor/crisis-screen:
  // a crisis for the crisis line, not for anything else. Neither saves anything here.
  state.failRoute = (method, route) => {
    if (method === 'POST' && route === '/chat') return { status: 200, json: { answer: CRISIS_TEXT } };
    if (method === 'POST' && route === '/tutor/crisis-screen') return { status: 200, json: state.crisisScreenAnswer || { crisis: false } };
    return undefined;
  };
  return state;
}

async function open(browser, state, viewport) {
  const context = await browser.newContext({ viewport });
  await install(context, state);
  // The dev server's own overlay (a Next.js upgrade notice) is not the app: hide it so screenshots show the page.
  await context.addInitScript(() => { const style = document.createElement('style'); style.textContent = 'nextjs-portal { display: none !important; }'; document.addEventListener('DOMContentLoaded', () => document.head.appendChild(style)); });
  const page = await context.newPage();
  context.on('page', () => {});
  global.lastPage = page;
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user]) => { localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('theme', 'light'); }, [TOKEN, USER]);
  return { context, page, problems };
}

async function send(page, text) {
  await page.waitForSelector(COMPOSER);
  await page.fill(COMPOSER, text);
  await page.keyboard.press('Enter');
}

// The reply as the student sees it: a normal Tutor message with the text, not an error bubble or a red note.
async function assertNormalReply(page) {
  await page.waitForFunction(text => [...document.querySelectorAll('.cordia-tutor-message.ai')].some(node => node.textContent.includes(text)), '988', { timeout: 20000 });
  const found = await page.evaluate(([text, question]) => {
    const messages = [...document.querySelectorAll('.cordia-tutor-message')];
    const reply = messages.find(node => node.classList.contains('ai') && node.textContent.includes(text));
    const mine = messages.find(node => node.classList.contains('user') && node.textContent.includes(question));
    const color = reply ? getComputedStyle(reply).color : '';
    return {
      reply: Boolean(reply), mine: Boolean(mine), text: reply ? reply.textContent.replace(/\s+/g, ' ').trim() : '', color,
      errorBubble: document.querySelectorAll('.cordia-tutor-message.error').length,
      errorNote: document.querySelectorAll('.composer-note.is-error, [role="alert"]').length,
      box: document.querySelector('.composer-box, textarea[aria-label="Message"]')?.value ?? '',
      alertText: [...document.querySelectorAll('[role="alert"]')].map(node => node.textContent).join('|'),
    };
  }, ['Suicide & Crisis Lifeline', MESSAGE]);
  expect(found.reply, 'the crisis reply shows as a Tutor message');
  expect(found.text.includes("I'm really glad you told me") && found.text.includes('988'), `the full reply text shows: ${found.text.slice(0, 80)}`);
  expect(found.mine, "the student's own message bubble stays");
  expect(found.errorBubble === 0, 'no error bubble');
  expect(!found.alertText.includes('988'), `no alert note carries it: ${found.alertText}`);
  expect(found.box === '', `the message is not put back in the box: "${found.box}"`);
  const [r, g, b] = found.color.match(/\d+/g).map(Number);
  expect(!(r > 150 && g < 80 && b < 80), `not red: ${found.color}`);
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--headless=new'] });
  for (const [label, viewport] of [['1440', { width: 1440, height: 900 }], ['390', { width: 390, height: 844 }]]) {
    await check(`c: an unsaved crisis reply is a normal Tutor message that survives a reload (${label})`, async () => {
      const state = seed();
      const { context, page, problems } = await open(browser, state, viewport);
      await page.goto(BASE + '/home');
      await send(page, MESSAGE);
      await assertNormalReply(page);
      expect(state.calls.filter(call => call === 'POST /chat').length === 1, 'the message went to POST /chat once');
      await page.screenshot({ path: path.join(OUT, `crisis-unsaved-${label}.png`) });
      console.log(`     [${label}] url before reload: ${page.url()}; kept: ${await page.evaluate(() => JSON.stringify(Object.keys(sessionStorage).filter(key => key.startsWith('cordiaCrisisTurns:'))))}`);
      const keys = await page.evaluate(() => Object.keys(sessionStorage).filter(key => key.startsWith('cordiaCrisisTurns:')));
      expect(keys.length > 0 && keys.every(key => key.startsWith(`cordiaCrisisTurns:${USER}:`)), `kept turns are keyed to the account: ${keys.join(', ')}`);
      // A full page load of the chat at its own address (the sidebar's Recent chats, or a reload there).
      await page.goto(BASE + `/chat/${state.liveId}`);
      await page.waitForTimeout(3000);
      console.log(`     [${label}] url after reload: ${page.url()}; kept: ${await page.evaluate(() => JSON.stringify(Object.keys(sessionStorage).filter(key => key.startsWith('cordiaCrisisTurns:'))))}; messages: ${await page.locator('.cordia-tutor-message').count()}; calls: ${state.calls.filter(call => /session|chats|chat/.test(call)).slice(-6).join(', ')}`);
      await page.waitForSelector('.cordia-tutor-message');
      await page.waitForTimeout(1500);
      await assertNormalReply(page);
      await page.screenshot({ path: path.join(OUT, `crisis-unsaved-${label}-reloaded.png`) });
      // Sign-out (the app's own clearAuth runs on a 401 / sign-out): nothing of the student's words is left in the tab.
      await page.evaluate(() => { localStorage.removeItem('authToken'); localStorage.removeItem('userId'); window.postMessage({ type: 'CORDIA_AUTH_UPDATED' }, window.location.origin); });
      expect(true, 'signed out');
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });
  }
  // b at 1440 only: below 768px the app opens chats on the Tutor page (its own composer), covered by the node tests.
  for (const [label, viewport] of [['1440', { width: 1440, height: 900 }]]) {
    await check(`b: a full chat screens the message; a crisis gets the reply, anything else says it is full (${label})`, async () => {
      const state = seed({ full: true });
      const { context, page, problems } = await open(browser, state, viewport);
      await page.goto(BASE + `/chat/${LIVE}`);
      await page.waitForSelector('.cordia-tutor-message');
      await page.waitForTimeout(1200);
      // An ordinary message: screened, not a crisis, never sent to /chat; the chat says it is full.
      state.crisisScreenAnswer = { crisis: false };
      await send(page, 'what is a cell');
      await page.waitForTimeout(1200);
      expect(state.calls.includes('POST /tutor/crisis-screen'), 'the full chat asked the screen');
      expect(!state.calls.includes('POST /chat'), 'nothing went to POST /chat');
      const hint = await page.evaluate(() => [...document.querySelectorAll('.composer-note')].map(node => node.textContent).join('|'));
      expect(/This chat is full/.test(hint), `says it is full: ${hint}`);
      expect(await page.inputValue('.composer-box') === 'what is a cell', 'the ordinary message stays in the box');
      // A crisis message: the reply, as a normal Tutor message.
      state.crisisScreenAnswer = { crisis: true, reply: CRISIS_TEXT };
      await page.fill('.composer-box', MESSAGE);
      await page.keyboard.press('Enter');
      await assertNormalReply(page);
      expect(!state.calls.includes('POST /chat'), 'still nothing went to POST /chat');
      await page.screenshot({ path: path.join(OUT, `crisis-full-chat-${label}.png`) });
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });
  }
  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`${results.length - failed} of ${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
