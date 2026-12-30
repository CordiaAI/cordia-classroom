// Four ways a crisis could go unread, in a real browser against a local dev server and the mock API (never production):
//  0. A long paste sent with nothing typed goes to a new study guide, not to the Tutor: it is checked first.
//  1. Text pasted while a message waits its turn goes out with that message. When sending fails, the pasted text is checked.
//  2. The sign-in ends as the words go out. When it is really over, the sign-in page shows the 988 reply; when only the connection
//     dropped, the student stays where they are, signed in, with the reply.
//  3. A long paste that can't be attached is checked all the same.
// Ordinary words in the same places never show the reply.
// Run the app first:  npm run dev --prefix web -- -p 3109
//   BASE=http://localhost:3109 OUT=/tmp/shots ONLY=2 node tests/qa/crisis-gaps-check.cjs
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
  for (const [size, viewport] of SIZES) {
    // 0
    for (const [from, where] of [['home', '/home'], ['chat', `/chat/${LIVE}`]]) for (const [kind, screen] of [['crisis'], ['ordinary'], ['crisis', 'down'], ['ordinary', 'down']]) {
      await check(`0: ${kind} pasted text sent with nothing typed${screen ? ', with the check down' : ''}, from the ${from} page (${size})`, async () => {
        const { page, seen } = await open(viewport, { extract: () => ({ json: { text: LONG[kind] } }), screen: () => (screen ? down : undefined) });
        await goto(page, where);
        await paste(page, LONG[kind]);
        await page.waitForSelector('.composer-files li');
        await page.locator('.composer-send').filter({ visible: true }).last().click();
        const sheet = page.locator('[role=dialog]').filter({ visible: true });
        if (kind === 'crisis') {
          await page.waitForSelector(REPLY, { timeout: 5000 });
          await page.waitForTimeout(800);
          expect(await sheet.count() === 0, 'a sheet opened over the reply');
          expect(await page.locator('.composer-files li').count() === 1, 'the pasted text left the box');
        } else {
          await sheet.first().waitFor({ timeout: 8000 });
          expect(await replies(page) === 0, `988 replies: ${await replies(page)}`);
          if (screen) await page.getByText('call or text 988').filter({ visible: true }).first().waitFor({ timeout: 5000 });
        }
        expect(seen.screened.some(body => body.pasted_text?.length === 1), 'the pasted text was never checked');
        await page.screenshot({ path: path.join(OUT, `0-${from}-${kind}${screen ? '-down' : ''}-${size}.png`) });
      });
    }

    // The sidebar's Make guide takes what is in the box as well. (Phones have no such button; a phone's class page has no composer.)
    if (size === 'desktop') for (const [from, where] of [['home', '/home'], ['chat', `/chat/${LIVE}`], ['class', '/folder/f0000000-0000-4000-8000-000000000001']]) for (const [kind, screen] of [['crisis'], ['ordinary'], ['ordinary', 'down']]) {
      await check(`0: Make guide with ${kind} pasted text${screen ? ' and the check down' : ''}, from the ${from} page (${size})`, async () => {
        const { page, seen } = await open(viewport, { extract: () => ({ json: { text: LONG[kind] } }), screen: () => (screen ? down : undefined) });
        await goto(page, where);
        await paste(page, LONG[kind]);
        await page.waitForSelector('.composer-files li');
        const left = await page.evaluate(() => [1, 2].map(() => window.dispatchEvent(new CustomEvent('cordia:make-guide', { cancelable: true })))); // pressed twice
        expect(left.every(open => open === false), 'the sidebar would open an empty sheet');
        const sheet = page.locator('[role=dialog]').filter({ visible: true });
        if (kind === 'crisis') {
          await page.waitForSelector(REPLY, { timeout: 5000 });
          await page.waitForTimeout(600);
          expect(await sheet.count() === 0, 'a sheet opened over the reply');
        } else {
          await sheet.first().waitFor({ timeout: 8000 });
          if (screen) await page.getByText('call or text 988').filter({ visible: true }).first().waitFor({ timeout: 5000 });
          expect(await replies(page) === 0, `988 replies: ${await replies(page)}`);
        }
        expect(seen.screened.length === 1, `checks: ${seen.screened.length}`);
      });
    }
    if (size === 'desktop') await check('0: a typed crisis sent while Make guide is still checking an ordinary paste: nothing opens over the reply', async () => {
      const { page, seen } = await open(viewport, { extract: () => ({ json: { text: LONG.ordinary } }), chat: async () => { await wait(2500); return { json: { answer: CRISIS_TEXT, crisis: true } }; }, screen: async () => { await wait(1500); return { json: { crisis: false } }; } });
      await goto(page, `/chat/${LIVE}`);
      await paste(page, LONG.ordinary);
      await page.waitForSelector('.composer-files li');
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:make-guide', { cancelable: true })));
      await send(page, TYPED);
      await page.waitForSelector(REPLY, { timeout: 8000 });
      await page.waitForTimeout(1500);
      expect(seen.screened.length >= 1 && await page.locator('[role=dialog]').filter({ visible: true }).count() === 0, 'a sheet opened over the reply');
    });
    const upload = page => page.locator('input[type=file]').first().setInputFiles({ name: 'Reading.txt', mimeType: 'text/plain', buffer: Buffer.from(PROSE) });
    const chips = (page, count) => until(async () => await page.locator('.composer-files li').count() === count, `${count} chips`);
    const slowCheck = { extract: () => ({ json: { text: LONG.ordinary } }), screen: async () => { await wait(2500); return { json: { crisis: false } }; } };
    const make = page => page.evaluate(() => { window.dispatchEvent(new CustomEvent('cordia:make-guide', { cancelable: true })); });
    if (size === 'desktop') for (const more of ['a second paste', 'an uploaded file']) await check(`0: Make guide pressed again with ${more}, the first check still out: one sheet, with both`, async () => {
      const { page } = await open(viewport, slowCheck);
      await goto(page, `/chat/${LIVE}`);
      await page.evaluate(() => { window.opened = []; window.addEventListener('cordia:new', event => window.opened.push(event.detail.files?.length)); });
      await paste(page, LONG.ordinary);
      await chips(page, 1);
      await make(page);
      if (more === 'a second paste') await paste(page, `${LONG.ordinary} More.`); else await upload(page);
      await chips(page, 2);
      await make(page);
      await page.waitForTimeout(5000);
      const opened = await page.evaluate(() => window.opened);
      expect(opened.length === 1 && opened[0] === 2, `opened: ${JSON.stringify(opened)}`);
    });
    if (size === 'desktop') await check('0: the pasted text removed mid-check and Make guide pressed for the file alone: Send does not keep spinning', async () => {
      const { page } = await open(viewport, slowCheck);
      await goto(page, `/chat/${LIVE}`);
      await page.evaluate(() => window.addEventListener('cordia:new', event => event.stopImmediatePropagation(), true)); // no sheet over the box
      await upload(page);
      await chips(page, 1);
      await paste(page, LONG.ordinary);
      await chips(page, 2);
      await make(page);
      await page.getByLabel('Checking your message').first().waitFor({ timeout: 2000 });
      await page.locator('.composer-files li').filter({ hasText: 'Pasted text' }).getByRole('button').click();
      await chips(page, 1);
      await make(page);
      await page.waitForTimeout(3500);
      expect(await page.getByLabel('Checking your message').count() === 0, 'Send still says it is checking');
    });
    await check(`0: two pastes, each sent on its own, and an uploaded file is never checked (${size})`, async () => {
      const { page, seen } = await open(viewport, { extract: () => ({ json: { text: LONG.ordinary } }) });
      await goto(page, `/chat/${LIVE}`);
      const sheet = page.locator('[role=dialog]').filter({ visible: true });
      for (const n of [1, 2]) {
        await paste(page, LONG.ordinary);
        await page.waitForSelector('.composer-files li');
        await page.locator('.composer-send').filter({ visible: true }).last().click();
        await sheet.first().waitFor({ timeout: 8000 });
        expect(seen.screened.length === n, `checks: ${seen.screened.length}`);
        await page.keyboard.press('Escape'); // no reload: the second one is sent from the same box
        await sheet.first().waitFor({ state: 'hidden', timeout: 8000 });
      }
      await page.locator('input[type=file]').first().setInputFiles({ name: 'Reading.txt', mimeType: 'text/plain', buffer: Buffer.from(LONG.crisis) });
      await page.waitForSelector('.composer-files li');
      await page.locator('.composer-send').filter({ visible: true }).last().click();
      await sheet.first().waitFor({ timeout: 8000 });
      expect(seen.screened.length === 2 && await replies(page) === 0, `checks: ${seen.screened.length}, 988 replies: ${await replies(page)}`);
    });
    await check(`0: on the Tutor page, Enter with only a pasted crisis (${size})`, async () => {
      const { page } = await open(viewport, { extract: () => ({ json: { text: LONG.crisis } }) });
      await page.goto(BASE + '/tutor');
      const field = page.locator('textarea[aria-label=Message]').filter({ visible: true }).last();
      await field.waitFor({ timeout: 40000 });
      await page.waitForTimeout(900);
      await field.evaluate((node, value) => { node.focus(); const data = new DataTransfer(); data.setData('text/plain', value); node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })); }, LONG.crisis);
      await page.getByText('Pasted text').filter({ visible: true }).first().waitFor({ timeout: 8000 });
      await page.waitForTimeout(500);
      await field.press('Enter');
      await page.waitForSelector(REPLY, { timeout: 5000 });
    });

    // 1
    for (const [kind, screen] of [['crisis'], ['ordinary'], ['ordinary', 'down']]) await check(`1: ${kind} text pasted while a message waits, then sending fails${screen ? ' and the check is down' : ''} (${size})`, async () => {
      const { page, seen } = await open(viewport, {
        chat: async (body, all) => { if (all.chat.length > 1) return down; await wait(3500); return undefined; },
        extract: () => ({ json: { text: LONG[kind] } }),
        screen: (body, all) => (screen && all.chat.length > 1 ? down : undefined),
      });
      await goto(page, `/chat/${LIVE}`);
      await send(page, 'What is a cell?');
      await until(() => seen.chat.length === 1, 'the first message');
      await send(page, 'And what is a nucleus?');
      await page.waitForSelector('.is-queued');
      await paste(page, LONG[kind]);
      await page.waitForSelector('.composer-files li');
      await until(() => seen.chat.length > 1 && seen.chat.at(-1).pasted_text?.length === 1, 'the waiting message to go with the pasted text');
      const wanted = kind === 'crisis' || screen;
      if (wanted) await page.waitForSelector(REPLY, { timeout: 3000 }); // at the first failure, not after the last try
      await page.waitForSelector('.is-unsent', { timeout: 15000 });
      await page.waitForTimeout(500);
      expect((await replies(page)) === (wanted ? 1 : 0), `988 replies: ${await replies(page)}`);
      await page.screenshot({ path: path.join(OUT, `1-${kind}${screen ? '-down' : ''}-${size}.png`) });
    });

    await check(`1: crisis text pasted while a message waits, then its new chat can't be made (${size})`, async () => {
      let made = 0;
      const { page, seen } = await open(viewport, {
        chats: () => { made += 1; return made > 1 ? down : undefined; },
        chat: async () => { await wait(3500); return down; },
        extract: () => ({ json: { text: LONG.crisis } }),
      });
      await goto(page, '/home');
      await send(page, 'What is a cell?');
      await until(() => seen.chat.length === 1, 'the first message');
      await send(page, 'And what is a nucleus?');
      await page.waitForSelector('.is-queued');
      await paste(page, LONG.crisis);
      await page.waitForSelector('.composer-files li');
      await page.waitForSelector(REPLY, { timeout: 20000 });
    });

    // 2
    for (const [from, where] of [['home', '/home'], ['chat', `/chat/${LIVE}`]]) for (const [kind, text] of [['a crisis', TYPED], ['an ordinary message', 'What is a cell?']]) {
      await check(`2: ${kind} from the ${from} page as the sign-in ends (${size})`, async () => {
        const { page } = await open(viewport, { chat: () => expired, chats: () => expired, screen: () => expired, refresh: () => expired });
        await goto(page, where);
        await send(page, text);
        await page.waitForURL(url => new URL(url).pathname === '/', { timeout: 15000 });
        await page.waitForSelector('.landing-title', { timeout: 30000 });
        await page.waitForTimeout(700);
        expect((await replies(page)) === (kind === 'a crisis' ? 1 : 0), `988 replies on the sign-in page: ${await replies(page)}`);
        expect(!(await signedIn(page)), 'still signed in');
        const left = await page.evaluate(words => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]).includes(words), text);
        expect(!left, 'the words are still kept on the device');
        await page.screenshot({ path: path.join(OUT, `2-${from}-${kind.split(' ').at(1)}-${size}.png`) });
        if (kind !== 'a crisis') return;
        const seenAt = await page.locator(REPLY).first().boundingBox();
        expect(seenAt.y >= 0 && seenAt.y + seenAt.height <= viewport.height, `the reply is off the screen: ${JSON.stringify(seenAt)}`);
        await page.reload();
        await page.waitForSelector(REPLY, { timeout: 10000 });
        expect(!(await page.locator('body').innerText()).includes(text), 'the page shows what the student wrote');
        const close = page.locator('.landing-crisis').getByRole('button', { name: 'Close' });
        const spot = await close.boundingBox();
        expect(spot.width >= 43.9 && spot.height >= 43.9, `Close is ${spot.width} x ${spot.height}`);
        await close.click();
        expect(await replies(page) === 0, 'Close left it there');
        await page.reload();
        await page.waitForSelector('.landing-title');
        await page.waitForTimeout(700);
        expect(await replies(page) === 0, 'it came back after Close');
        // Signed in on this page: gone at once, before the page moves on, and on a page Back brings out of the cache.
        for (const event of ['cordia:auth-changed', 'pageshow']) {
          await page.evaluate(() => { localStorage.clear(); sessionStorage.setItem('cordiaCrisisSignedOut', String(Date.now())); });
          await page.reload();
          await page.waitForSelector(REPLY, { timeout: 10000 });
          await page.evaluate(name => { sessionStorage.removeItem('cordiaCrisisSignedOut'); window.dispatchEvent(new Event(name)); }, event);
          await page.waitForTimeout(300);
          expect(await replies(page) === 0, `still there after ${event}`);
        }
      });
      await check(`2: ${kind} from the ${from} page when the sign-in can't be renewed for lack of a connection (${size})`, async () => {
        const { page } = await open(viewport, { chat: () => expired, chats: () => expired, screen: () => expired, refresh: () => 'abort' });
        await goto(page, where);
        await send(page, text);
        if (kind === 'a crisis') await page.waitForSelector(REPLY, { timeout: 10000 });
        else await page.getByText('call or text 988').filter({ visible: true }).first().waitFor({ timeout: 10000 });
        await page.waitForTimeout(1500);
        expect(new URL(page.url()).pathname !== '/' && await signedIn(page), `signed out, on ${page.url()}`);
        // A first message whose chat couldn't start and that nothing could check shows the reply, as before (unsentNeedsReply).
        expect((await replies(page)) === (kind === 'a crisis' || from === 'home' ? 1 : 0), `988 replies: ${await replies(page)}`);
        expect(await box(page).inputValue() === text, 'the words are not back in the box');
      });
    }

    await check(`2: a crisis sent while the page is still leaving for the sign-in page (${size})`, async () => {
      const { page } = await open(viewport, { chat: () => expired, chats: () => expired, screen: () => expired, refresh: () => expired });
      await goto(page, `/chat/${LIVE}`);
      await page.context().route(url => url.origin === BASE && url.pathname === '/', async route => { await wait(4000); return route.continue(); });
      // Playwright's own calls wait for the page that is on its way, so the message goes in from inside the old one.
      await page.evaluate(([selector, text]) => {
        const timer = setInterval(() => {
          if (localStorage.getItem('authToken')) return;
          clearInterval(timer);
          const node = [...document.querySelectorAll(selector)].filter(each => each.getClientRects().length).at(-1);
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(node, text);
          node.dispatchEvent(new Event('input', { bubbles: true }));
          setTimeout(() => node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true })), 300);
        }, 50);
      }, [BOX, TYPED]);
      await send(page, 'What is a cell?');
      await page.waitForSelector('.landing-title', { timeout: 30000 });
      await page.waitForSelector(REPLY, { timeout: 5000 });
    });
    await check(`2: another tab signs out as a crisis goes out; the next account never sees the reply (${size})`, async () => {
      const { page } = await open(viewport, { chat: async () => { await wait(20000); return down; } });
      await goto(page, `/chat/${LIVE}`);
      const other = await page.context().newPage();
      await other.goto(BASE + '/privacy');
      await send(page, TYPED);
      await page.waitForTimeout(800);
      const signOut = () => other.evaluate(() => { localStorage.removeItem('authToken'); localStorage.removeItem('userId'); });
      const leftFor = signIn => page.waitForURL(url => (new URL(url).pathname === '/') === signIn, { timeout: 20000 });
      await signOut();
      await leftFor(true);
      await page.waitForSelector(REPLY, { timeout: 10000 });
      const second = '99999999-2222-4333-8444-555555555555';
      const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
      const token = `${part({ alg: 'HS256' })}.${part({ sub: second, email: 'b@example.com', exp: Math.floor(Date.now() / 1000) + 86400 })}.sig`;
      await other.evaluate(([value, user]) => { localStorage.setItem('authToken', value); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r2'); }, [token, second]);
      await leftFor(false);
      await signOut();
      await leftFor(true);
      await page.waitForSelector('.landing-title');
      await page.waitForTimeout(800);
      expect(await replies(page) === 0, 'the second account sees the first one\'s reply');
    });
    await check(`2: the sign-in ends while a pasted crisis waits beside a queued message (${size})`, async () => {
      const { page, seen } = await open(viewport, { chat: async () => { await wait(20000); return down; }, extract: () => ({ json: { text: LONG.crisis } }), refresh: () => expired });
      await goto(page, `/chat/${LIVE}`);
      await send(page, 'What is a cell?');
      await until(() => seen.chat.length === 1, 'the first message');
      await send(page, 'And what is a nucleus?');
      await page.waitForSelector('.is-queued');
      await paste(page, LONG.crisis);
      await page.waitForSelector('.composer-files li');
      // The next call the page makes by itself is turned away, and so is the renewal.
      await page.context().route(/localhost:8000\/(?!auth\/refresh)/, route => (route.request().method() === 'OPTIONS' ? route.fallback() : route.fulfill(expired)));
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await page.waitForSelector('.landing-title', { timeout: 20000 });
      await page.waitForSelector(REPLY, { timeout: 5000 });
    });
    await check(`2: a softer phrase the check read as clear, as the sign-in ends on its way out (${size})`, async () => {
      const { page, seen } = await open(viewport, { chat: async (body, all) => { if (all.chat.length > 1) return expired; await wait(3000); return undefined; }, refresh: () => expired });
      await goto(page, `/chat/${LIVE}`);
      await send(page, 'What is a cell?');
      await until(() => seen.chat.length === 1, 'the first message');
      await send(page, SOFTER);
      await page.waitForSelector('.landing-title', { timeout: 20000 });
      await page.waitForTimeout(800);
      expect(seen.screened.length === 1 && await replies(page) === 0, `screens: ${seen.screened.length}, 988 replies: ${await replies(page)}`);
    });

    // 3
    for (const [kind, screen] of [['crisis'], ['ordinary'], ['ordinary', 'down'], ['crisis', 'down']]) for (const [from, where] of [['home', '/home'], ['chat', `/chat/${LIVE}`]]) {
      await check(`3: ${kind} paste that can't be read${screen ? ', with the check down' : ''}, on the ${from} page (${size})`, async () => {
        const { page } = await open(viewport, { extract: () => down, screen: () => (screen ? down : undefined) });
        await goto(page, where);
        await paste(page, LONG[kind]);
        await page.getByText('The pasted text could not be read').filter({ visible: true }).first().waitFor({ timeout: 8000 });
        if (kind === 'crisis') await page.waitForSelector(REPLY, { timeout: 5000 });
        else if (screen) await page.getByText('call or text 988').filter({ visible: true }).first().waitFor({ timeout: 5000 });
        await page.waitForTimeout(600);
        expect((await replies(page)) === (kind === 'crisis' ? 1 : 0), `988 replies: ${await replies(page)}`);
        await page.screenshot({ path: path.join(OUT, `3-${from}-${kind}${screen ? '-down' : ''}-${size}.png`) });
      });
    }
    for (const kind of ['crisis', 'ordinary']) await check(`3: ${kind} paste whose upload hangs (${size})`, async () => {
      const { page, seen } = await open(viewport, { extract: async () => { await wait(12000); return { json: { text: LONG[kind] } }; } });
      await goto(page, `/chat/${LIVE}`);
      await paste(page, LONG[kind]);
      await until(() => seen.screened.length === 1, 'the check', 9000);
      if (kind === 'crisis') await page.waitForSelector(REPLY, { timeout: 3000 });
      await page.waitForSelector('.composer-files li', { timeout: 12000 }); // it can still become a chip
      expect((await replies(page)) === (kind === 'crisis' ? 1 : 0), `988 replies: ${await replies(page)}`);
    });
    await check(`3: a crisis paste whose upload hangs, then fails: one reply (${size})`, async () => {
      const { page, seen } = await open(viewport, { extract: async () => { await wait(9000); return down; } });
      await goto(page, `/chat/${LIVE}`);
      await paste(page, LONG.crisis);
      await page.getByText('The pasted text could not be read').filter({ visible: true }).first().waitFor({ timeout: 15000 });
      await page.waitForTimeout(800);
      expect(seen.screened.length === 1 && await replies(page) === 1, `checks: ${seen.screened.length}, 988 replies: ${await replies(page)}`);
    });
    await check(`3: a crisis paste held back because five files are attached (${size})`, async () => {
      const { page } = await open(viewport, { extract: () => ({ json: { text: PROSE } }) });
      await goto(page, `/chat/${LIVE}`);
      for (let n = 1; n <= 5; n += 1) { await paste(page, LONG.ordinary); await until(async () => await page.locator('.composer-files li').count() === n, `chip ${n}`); await page.waitForTimeout(150); }
      await paste(page, LONG.crisis);
      await page.waitForSelector(REPLY, { timeout: 5000 });
    });
  }
  await browser.close();
  console.log(`${results.filter(Boolean).length}/${results.length}`);
  process.exit(results.every(Boolean) ? 0 : 1);
})();
