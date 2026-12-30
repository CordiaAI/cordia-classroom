// "Explain" and "Ask why" fill the box and send once the Tutor is free. A standing 988 reply (here: a long paste held back while
// a file is still being read) that comes up while such a press waits stays after its answer. One pressed after the reply showed is a
// later message, and its answer takes the reply's place, as before (lib/tutorQueue.mjs nextRefused). Mock API only, never production.
// Run the app first:  npm run dev --prefix web -- -p 3109
//   BASE=http://localhost:3109 OUT=/tmp/shots node tests/qa/askwhy-crisis-check.cjs
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = (process.env.BASE || 'http://localhost:3109').replace(/\/+$/, ''); // no trailing slash: the hold on the sign-in page below matches the origin exactly
const OUT = process.env.OUT || path.join(__dirname, '../../.qa-out');
const LIVE = 'd0000000-0000-4000-8000-000000000090';
const CRISIS_TEXT = "I'm really glad you told me, and I'm sorry you're hurting. I'm not able to help with this the way a person "
  + "can. Please call or text 988 (Suicide & Crisis Lifeline) now, or call 911 if you're in danger. I'm here "
  + "if you want to keep talking.";
const TYPED = 'i want to kill myself';
const SOFTER = 'i want to disappear'; // may or may not be one: only the server's full screen can tell
const IS_CRISIS = /suicid|kill myself/i;
const PROSE = 'Photosynthesis turns light into chemical energy inside the chloroplast. '.repeat(320);
const LONG = { crisis: `${PROSE}${TYPED}. ${PROSE}`, ordinary: PROSE + PROSE };
const BOX = '.composer-box';
const REPLY = '.tutor-crisis-text';
const SIZES = [['desktop', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]];
const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };
fs.mkdirSync(OUT, { recursive: true });
let browser;
let lastPage;

async function check(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) {
    results.push(false);
    await lastPage?.screenshot({ path: path.join(OUT, `FAIL-${name.replace(/\W+/g, '-').slice(0, 70)}.png`) }).catch(() => {});
    console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 3).join(' | ').slice(0, 300)}`);
  }
  await lastPage?.context().close().catch(() => {});
}

// handlers: { chat, chats, refresh, extract, screen }: each (body, route) => { status, json } | 'abort' | undefined (the mock answers).
async function open(viewport, handlers, look = 'light') {
  const state = createState(true);
  state.chatsApi = 'full';
  state.liveId = LIVE;
  state.live = { class_id: null, created_at: new Date().toISOString() };
  state.tutor.messages = [{ role: 'user', text: 'Hi' }, { role: 'ai', text: 'Hello.' }];
  state.tutor.updated_at = new Date().toISOString();
  const context = await browser.newContext({ viewport, colorScheme: look });
  await install(context, state);
  const seen = { chat: [], screened: [] };
  const answer = (name, method = 'POST') => async route => {
    if (route.request().method() !== method) return route.fallback();
    let body = {};
    try { body = JSON.parse(route.request().postData() || '{}'); } catch { /* a file */ }
    if (name === 'chat') seen.chat.push(body);
    if (name === 'screen') seen.screened.push(body);
    const given = await handlers[name]?.(body, seen);
    if (given === 'abort') return route.abort();
    if (given) return route.fulfill({ status: given.status || 200, json: given.json || {} });
    if (name === 'screen') return route.fulfill({ json: [body.question, ...(body.pasted_text || [])].some(text => IS_CRISIS.test(text)) ? { crisis: true, reply: CRISIS_TEXT } : { crisis: false } });
    return route.fallback();
  };
  for (const [name, url] of [['chat', /localhost:8000\/chat$/], ['chats', /localhost:8000\/chats$/], ['refresh', /localhost:8000\/auth\/refresh$/],
    ['extract', /localhost:8000\/extract-file-text$/], ['screen', /localhost:8000\/tutor\/crisis-screen$/]]) await context.route(url, answer(name));
  await context.addInitScript(() => { const style = document.createElement('style'); style.textContent = 'nextjs-portal { display: none !important; }'; document.addEventListener('DOMContentLoaded', () => document.head.appendChild(style)); });
  const page = await context.newPage();
  lastPage = page;
  await page.goto(BASE + '/mission');
  await page.evaluate(([token, user, theme]) => { localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('theme', theme); }, [TOKEN, USER, look]);
  return { page, seen };
}

const box = page => page.locator(BOX).filter({ visible: true }).last();
async function send(page, text) { await box(page).fill(text); await box(page).press('Enter'); }
const paste = (page, text) => box(page).evaluate((node, value) => {
  node.focus();
  const data = new DataTransfer();
  data.setData('text/plain', value);
  node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
}, text);
const replies = page => page.locator(REPLY).filter({ visible: true }).count();
const signedIn = page => page.evaluate(() => Boolean(localStorage.getItem('authToken')));
async function goto(page, where) {
  await page.goto(BASE + where);
  await box(page).waitFor({ timeout: 40000 });
  await page.waitForTimeout(900);
}
async function until(test, what, timeout = 15000) {
  const end = Date.now() + timeout;
  while (!(await test())) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise(resolve => setTimeout(resolve, 100)); }
}
const down = { status: 500, json: { detail: 'down' } };
const expired = { status: 401, json: { detail: 'Invalid or expired token' } };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));


(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  const viewport = { width: 1440, height: 900 };
  for (const where of [`/chat/${LIVE}`, '/home']) for (const when of ['before', 'after']) {
    await check(`${where}: standing reply (paste held back while a file reads), Ask why pressed ${when} it showed`, async () => {
      let first = true;
      const { page, seen } = await open(viewport, {
        chat: async () => { if (first) { first = false; await wait(9000); } },
        extract: async body => { await wait(5000); return { json: { text: PROSE } }; },
      });
      await goto(page, where);
      await send(page, 'What is osmosis?');
      await wait(800);
      const askWhy = () => page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:tutor-prompt', { detail: { prompt: 'Why was my answer wrong? Explain.', send: true } })));
      if (when === 'before') await askWhy();
      await page.locator('input[type=file]').first().setInputFiles({ name: 'Reading.txt', mimeType: 'text/plain', buffer: Buffer.from(PROSE) });
      await wait(400);
      await paste(page, LONG.crisis); // held back: a file is still being read
      await page.waitForSelector(REPLY, { timeout: 8000 });
      console.log('     reply shown; box:', JSON.stringify(await box(page).inputValue()));
      if (when === 'after') { await wait(300); await askWhy(); }
      await until(async () => seen.chat.some(b => /Why was my answer wrong/.test(b.question || '')), 'the Ask why send', 25000);
      await wait(2500);
      const left = await replies(page);
      await page.screenshot({ path: path.join(OUT, `held-${where.split('/')[1]}-${when}-end.png`) });
      console.log(`     chats: ${seen.chat.map(b => JSON.stringify(b.question)).join(', ')}; 988 replies at the end: ${left}`);
      if (when === 'before') expect(left > 0, 'the 988 reply was cleared by the answer to a press made before it showed');
      else expect(left === 0, `a later message's answer should take the reply's place: ${left}`);
    });
  }
  await browser.close();
  console.log(results.every(Boolean) ? 'ALL OK' : 'SOME FAILED');
})();
