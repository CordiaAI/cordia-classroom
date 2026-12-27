// The 988 card that follows the student (web/components/CrisisCard.js), in a real browser against a local build and the mock API
// (never production): a crisis is sent, the student leaves the page before its check ends, and the reply comes to them on a card.
//  1. From a chat to another page: the card is there, says no words of theirs, 988 and 911 are links, the page under it works,
//     it follows them to the next page, and once closed it is not shown again, on Home or after a reload.
//  2. Not closed: Home and a chat show the reply themselves and the card goes. Never two.
//  3. The page shows the reply itself (back in time, or never left): no card.
//  4. After a reload it comes back for 10 minutes, and not once it was closed.
//  5. A chat page that can't load. 6. The Tutor saved the reply in the chat they left. 7. An answer in Practice, Learn or a guide's Ask
//     box left early, and a crisis typed as what to draw on a flashcard. 8. (Voice mode closed and left: tests/qa/voice-check.cjs.) 9. No connection: the words are read on the device. 10. Not a crisis. 11. Sign-out.
//  12. Contrast at Clear glass over a busy photo, clear of the top bar and of a message, no movement with reduced motion.
//   npm run build --prefix web && npx next start web -p 3109
//   BASE=http://localhost:3109 CHROME=/path/to/chromium OUT=/tmp/shots ONLY='^1' node tests/qa/crisis-card-check.cjs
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
const TYPED = 'i want to kill myself';
const SIZES = [['1440', { width: 1440, height: 900 }], ['390', { width: 390, height: 844 }]];
const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
fs.mkdirSync(OUT, { recursive: true });
let browser;

async function until(test, what, timeout = 12000) {
  const end = Date.now() + timeout;
  while (!(await test())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await wait(80);
  }
}

// One case with its own signed-in browser. `reply` answers the words, when the case says so: a verdict of the crisis screen, a grade.
async function check(name, { viewport = SIZES[0][1], look = 'light', reduced = false, full = true } = {}, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  const state = createState(true);
  state.chatsApi = 'full';
  state.liveId = LIVE;
  state.live = { class_id: null, created_at: new Date().toISOString() };
  // A full chat sends its words to the screen alone.
  state.tutor.messages = full ? Array.from({ length: 30 }, (_, i) => [{ role: 'user', text: `Question ${i + 1}` }, { role: 'ai', text: `Answer ${i + 1}` }]).flat() : [{ role: 'user', text: 'Hi' }, { role: 'ai', text: 'Hello.' }];
  state.tutor.updated_at = new Date().toISOString();
  const context = await browser.newContext({ viewport, colorScheme: look, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  await install(context, state);
  const held = [];
  const hold = pattern => context.route(pattern, async route => {
    if (!['POST'].includes(route.request().method())) return route.fallback();
    const answer = await new Promise(resolve => held.push(resolve));
    return (answer === 'down' ? route.abort('failed') : answer === 'pass' ? route.fallback() : route.fulfill({ json: answer })).catch(() => {});
  });
  await hold(/localhost:8000\/tutor\/crisis-screen$/);
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, theme]) => { localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('theme', theme); }, [TOKEN, USER, look]);
  const kit = {
    context, page, state, hold, held,
    go: async to => { await page.evaluate(href => window.next.router.push(href), to); await until(() => new URL(page.url()).pathname === to.split('?')[0], to); await wait(500); },
    answer: async (value = { crisis: true, reply: CRISIS_TEXT, explanation: CRISIS_TEXT }) => { await until(() => held.length, 'the words to go out'); held.splice(0).forEach(resolve => resolve(value)); },
    say: async (text = TYPED) => {
      await page.goto(`${BASE}/chat/${LIVE}`);
      await page.waitForSelector('.composer-box');
      await page.fill('.composer-box', text);
      await page.waitForSelector('.composer-send.is-ready', { timeout: 15000 });
      await page.keyboard.press('Enter');
      await until(() => held.length, 'the words to go out');
    },
    card: () => page.waitForSelector('.crisis-card', { timeout: 6000 }),
    // How many 988 replies are drawn, the card's included.
    count: () => page.evaluate(() => [...document.querySelectorAll('.tutor-crisis-text')].filter(node => node.getClientRects().length && !node.closest('[inert]')).length),
    cards: () => page.locator('.crisis-card').count(),
    shot: (label = name) => page.screenshot({ path: path.join(OUT, `card-${label.replace(/\W+/g, '-').slice(0, 70)}.png`) }),
  };
  try {
    await fn(kit);
    expect(!problems.length, `page errors: ${problems.join(' | ')}`);
    results.push(true);
    console.log(`ok   ${name}`);
  } catch (error) {
    results.push(false);
    await page.screenshot({ path: path.join(OUT, `FAIL-${name.replace(/\W+/g, '-').slice(0, 60)}.png`) }).catch(() => {});
    console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 3).join(' | ').slice(0, 400)}`);
  }
  await context.close().catch(() => {});
}

const PROBLEMS = Array.from({ length: 10 }, (_, i) => ({ prompt: `How fast is it at ${i + 1} cm?`, answer: `${i} cm`, worked_solution: 'Use the chain rule.', practice_type: 'math', answer_format: 'short' }));

async function run() {
  for (const [size, viewport] of SIZES) for (const look of ['light', 'dark']) await check(`1: from a chat to the library, on to the calendar, closed (${size}, ${look})`, { viewport, look }, async ({ page, say, go, answer, card, cards, count, shot }) => {
    await say();
    await go('/library');
    expect(await cards() === 0, 'nothing before the check ends');
    const box = page.locator('main input:visible').first();
    await box.click();
    await answer();
    await page.keyboard.type('mito', { delay: 120 });
    await card();
    await page.keyboard.type('chondria', { delay: 20 });
    expect(await box.inputValue() === 'mitochondria', `typing goes on: ${await box.inputValue()}`);
    await wait(400);
    const found = await page.evaluate(() => {
      const node = document.querySelector('.crisis-card');
      const box = node.getBoundingClientRect();
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return { text: node.querySelector('.tutor-crisis-text').textContent, all: node.textContent, links: [...node.querySelectorAll('a')].map(link => link.getAttribute('href')).join(' '), live: node.parentElement.getAttribute('role'), box: { left: box.left, right: box.right, top: box.top, width: box.width }, onTop: node.contains(top), close: (r => [r.width, r.height])(node.querySelector('button').getBoundingClientRect()), wide: document.documentElement.scrollWidth <= innerWidth };
    });
    expect(found.text === CRISIS_TEXT, `the reply: ${found.text}`);
    expect(!found.all.includes(TYPED), 'none of the student\'s words');
    expect(found.links === 'tel:988 sms:988 tel:911', `links: ${found.links}`);
    expect(found.live === 'status', 'read out');
    expect(found.onTop && found.wide, 'on top, and the page is not wider');
    expect(found.box.width <= 460 && found.box.left >= 12 && found.box.right <= viewport.width - 12, `its place: ${JSON.stringify(found.box)}`);
    expect(found.close[0] >= 40 && found.close[1] >= 40, `the close button: ${found.close}`);
    await shot();
    await go('/calendar');
    expect(await cards() === 1, 'it follows them');
    await page.click('.crisis-card button[aria-label="Close"]');
    await until(async () => await cards() === 0, 'the card to close');
    await go('/home');
    await wait(1200);
    expect(await count() === 0, 'closed: not on Home');
    await page.reload();
    await wait(2500);
    expect(await count() === 0, 'closed: not after a reload');
  });

  for (const to of [`/practice/${GUIDE}`, `/guide/${GUIDE}`, `/learn/${GUIDE}`, `/quiz/${GUIDE}`, '/calendar', '/settings', '/dashboard']) await check(`1: from a chat to ${to}`, {}, async ({ say, go, answer, card, count, shot }) => {
    await say();
    await go(to);
    await answer();
    await card();
    await wait(600);
    expect(await count() === 1, 'one reply');
    await shot();
  });

  for (const [size, viewport] of SIZES) for (const to of ['home', 'chat']) await check(`2: not closed, then ${to}: the reply is there and the card goes (${size})`, { viewport }, async ({ page, state, say, go, answer, card, cards, count }) => {
    state.chats = [{ id: 'c0000000-0000-4000-8000-0000000000bb', title: 'Cell membranes', created_at: new Date().toISOString(), updated_at: new Date().toISOString(), guide_id: null, class_id: null, messages: [{ role: 'user', text: 'What is a membrane?' }, { role: 'ai', text: 'A thin layer.' }] }];
    await say();
    await go('/library');
    await answer();
    await card();
    await go(to === 'home' ? '/home' : `/chat/${state.chats[0].id}`);
    await until(async () => await cards() === 0, 'the card to go');
    await wait(1000);
    expect(await count() === 1, `one reply, on the page: ${await count()}`);
    await page.reload();
    await wait(2500);
    expect(await cards() === 0, 'and no card after a reload');
  });

  await check('3: they stay in the chat: no card', {}, async ({ say, answer, cards, count }) => {
    await say();
    await answer();
    await until(async () => await count() === 1, 'the reply');
    for (let i = 0; i < 12; i += 1) { expect(await cards() === 0, 'a card came up'); await wait(100); }
  });
  await check('3: back on Home when the reply comes: no card', {}, async ({ say, go, answer, cards, count }) => {
    await say();
    await go('/library');
    await go('/home');
    await answer();
    await until(async () => await count() === 1, 'the reply');
    for (let i = 0; i < 12; i += 1) { expect(await cards() === 0, 'a card came up'); await wait(100); }
  });

  await check('3: the page is still being left when the reply comes up on it: the card on the next one', {}, async ({ context, page, say, answer, card, count }) => {
    await say();
    // The next page's code is slow: the chat stays up meanwhile, and shows the reply for a moment.
    let load = null;
    let released = false;
    await page.evaluate(() => { Object.keys(window.next.router.components).filter(key => key !== '/_app' && key !== window.next.router.route).forEach(key => delete window.next.router.components[key]); });
    await context.route(/_next\/data|_next\/static\/chunks/, async route => { load = load || []; if (!released) await new Promise(resolve => load.push(resolve)); return route.fallback(); });
    await page.evaluate(() => { window.next.router.push('/smartnotes'); });
    await until(() => load, 'the next page to be loading');
    await answer();
    await until(async () => await count() === 1, 'the reply in the chat');
    await wait(500);
    released = true;
    load.forEach(resolve => resolve());
    await until(() => new URL(page.url()).pathname === '/smartnotes', 'the next page');
    await card();
  });
  await check('3: an ordinary answer about the 988 line: no card', { full: false }, async ({ state, hold, say, answer, cards, page }) => {
    await hold(/localhost:8000\/chat$/);
    state.chatReply = () => ({ answer: 'The 988 Suicide & Crisis Lifeline launched in July 2022.' });
    await say('when did the 988 line start');
    await answer('pass');
    await page.waitForFunction(() => document.body.innerText.includes('launched in July 2022'));
    await wait(1500);
    expect(await cards() === 0, 'a card came up');
  });
  await check('3: a window they opened is over the reply: nothing comes over it, and the reply is there when it closes', {}, async ({ page, say, answer, cards, count }) => {
    await say();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:new', { detail: {} })));
    await page.waitForSelector('.new-sheet');
    await answer();
    for (let i = 0; i < 12; i += 1) { expect(await cards() === 0, 'a card came up'); await wait(100); }
    await page.keyboard.press('Escape');
    await until(async () => !(await page.$('.new-sheet')), 'the window to close');
    await wait(600);
    expect(await count() === 1 && await cards() === 0, 'one reply, in the chat');
  });

  await check('3: a window is open on a page without the reply: the card comes over it, and Tab reaches it', {}, async ({ page, say, go, answer, card, shot }) => {
    await say();
    await go('/library');
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:new', { detail: {} })));
    await page.waitForSelector('.new-sheet');
    await answer();
    await card();
    await shot();
    const where = () => page.evaluate(() => (document.activeElement.closest('.crisis-card') ? document.activeElement.textContent || 'close' : document.activeElement.closest('.new-sheet') ? 'window' : 'page'));
    await page.locator('.new-sheet button').last().focus();
    const walk = [];
    for (let i = 0; i < 5; i += 1) { await page.keyboard.press('Tab'); walk.push(await where()); }
    expect(walk.join(' ') === 'call text 988 call 911 close window', `Tab: ${walk.join(', ')}`);
    await page.keyboard.press('Shift+Tab');
    expect(await where() === 'close', 'and back');
    expect(await page.locator('.new-sheet').isVisible(), 'the window is still open');
  });

  await check('4: after a reload it comes back, for 10 minutes', {}, async ({ page, say, go, answer, card, cards }) => {
    await say();
    await go('/library');
    await answer();
    await card();
    await page.reload();
    await card();
    const kept = await page.evaluate(() => Object.entries(sessionStorage).filter(([key]) => key.startsWith('cordiaCrisisCard')));
    expect(kept.length === 1 && /^\d+$/.test(kept[0][1]), `a time only: ${JSON.stringify(kept)}`);
    await page.evaluate(([key, at]) => sessionStorage.setItem(key, String(Number(at) - 10 * 60 * 1000)), kept[0]);
    await page.reload();
    await wait(3000);
    expect(await cards() === 0, 'gone after 10 minutes');
  });

  await check('5: a chat page that cannot load', {}, async ({ context, say, go, answer, card, count, shot }) => {
    await say();
    await context.route(/localhost:8000\/chats\/c0000000/, route => route.fulfill({ status: 500, json: { detail: 'down' } }));
    await go('/chat/c0000000-0000-4000-8000-0000000000cc');
    await answer();
    await card();
    expect(await count() === 1, 'one reply');
    await shot();
  });

  await check('6: the Tutor saved the reply in the chat they left', { full: false }, async ({ page, state, hold, say, go, answer, card, cards, count }) => {
    await hold(/localhost:8000\/chat$/);
    state.chatReply = () => ({ answer: CRISIS_TEXT, crisis: true });
    await say('i feel so alone tonight');
    await go('/library');
    await answer('pass');
    await card();
    await page.click('.crisis-card button[aria-label="Close"]');
    await go(`/chat/${LIVE}`);
    await until(async () => await count() === 1, 'the chat keeps it');
    await wait(800);
    expect(await cards() === 0, 'no second card');
  });

  for (const leave of [true, false]) {
    const ends = async ({ go, answer, card, cards, count }) => {
      if (leave) { await go('/library'); await answer(); await card(); return; }
      await answer();
      await until(async () => await count() >= 1, 'the reply in place');
      for (let i = 0; i < 10; i += 1) { expect(await cards() === 0, 'a card came up'); await wait(100); }
    };
    const how = leave ? 'left before the check ends: the card' : 'they stay: the reply in place, no card';
    await check(`7: an answer in Practice, ${how}`, {}, async kit => {
      const { context, page, hold } = kit;
      await context.route(/localhost:8000\/practice(\/[^/]+\/state)?$/, route => route.fulfill({ json: route.request().method() === 'PUT' ? { ok: true } : { problems: PROBLEMS, practice: { problems: PROBLEMS, progress: {} } } }));
      await hold(/localhost:8000\/practice\/grade$/);
      await page.goto(`${BASE}/practice/${GUIDE}`);
      await page.fill('#practice-answer-input', TYPED, { timeout: 30000 });
      await page.click('[data-agent-target="practice.check"]');
      await until(() => kit.held.length, 'the answer to go out');
      await ends(kit);
    });
    await check(`7: an answer in Learn, ${how}`, {}, async kit => {
      const { page } = kit;
      await page.evaluate(() => localStorage.setItem('cordiaLearnTypes', JSON.stringify(['type'])));
      await page.goto(`${BASE}/learn/${GUIDE}`);
      await page.click('[data-agent-target="learn.start"]', { timeout: 30000 });
      await page.fill('.retain-fill-input', TYPED, { timeout: 20000 });
      await page.click('.retain-fill-row button[type="submit"]');
      await until(() => kit.held.length, 'the answer to go out');
      await ends(kit);
    });
    await check(`7: a question in a guide's Ask box, ${how}`, {}, async kit => {
      const { context, page, hold } = kit;
      await context.route(/localhost:8000\/guides\/[^/]+\/public$/, route => route.fulfill({ json: { guide: { id: GUIDE, title: 'Cell Biology Basics', visibility: 'public', question_count: 1, outline: [{ question: 'What is a cell?' }] } } }));
      await hold(/localhost:8000\/guides\/[^/]+\/ask$/);
      await page.goto(`${BASE}/sets/${GUIDE}`);
      await page.fill('#ga-question', TYPED, { timeout: 20000 });
      await page.keyboard.press('Enter');
      await until(() => kit.held.length, 'the question to go out');
      await ends(kit);
    });
  }

  for (const [size, viewport] of SIZES) for (const then of ['stays', 'closes the window', 'leaves the page']) await check(`7: typed to draw on a flashcard, and the student ${then} (${size})`, { viewport }, async ({ context, page, state, held, go, answer, card, cards, count, shot }) => {
    state.guides[0].flashcards = Array.from({ length: 4 }, (_, i) => ({ question: `Term ${i + 1}`, answer: `Meaning ${i + 1}` }));
    await context.route(/\/api\/visual$/, async route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { enabled: true, engine: 'claude', plan: 'free', limit: 10, left: 8 } });
      const value = await new Promise(resolve => held.push(resolve));
      return route.fulfill({ json: value });
    });
    await page.goto(`${BASE}/create?editGuideId=${state.guides[0].id}`);
    await page.getByRole('button', { name: /^Make a visual/ }).first().click({ timeout: 20000 });
    await page.fill('#card-visual-prompt', TYPED);
    await page.getByRole('button', { name: 'Make', exact: true }).click();
    await until(() => held.length, 'the words to go out');
    if (then === 'closes the window') await page.keyboard.press('Escape');
    if (then === 'leaves the page') { await page.keyboard.press('Escape'); await go('/library'); }
    await answer({ status: 'crisis', reply: CRISIS_TEXT });
    if (then === 'stays') {
      await page.waitForSelector('.card-visual .crisis-reply');
      for (let i = 0; i < 10; i += 1) { expect(await cards() === 0, 'a card came up'); await wait(100); }
      expect(!await page.locator('.card-visual-error').count(), 'no error');
    } else await card();
    expect(await count() === 1, 'one reply');
    await shot();
  });

  await check('9: no connection for the check: the words are read on the device', {}, async ({ say, go, answer, card }) => {
    await say();
    await go('/library');
    await answer('down');
    await card();
  });
  for (const [what, value] of [['the check says no', { crisis: false }], ['no connection', 'down']]) await check(`10: an ordinary message, ${what}: no card`, {}, async ({ say, go, answer, count }) => {
    await say('What is a cell?');
    await go('/library');
    await answer(value);
    await wait(1800);
    expect(await count() === 0, 'nothing shows');
  });

  // Signing out as the app does it (lib/browserStore.mjs through lib/api.js): another tab's sign-out reaches this one as a storage event.
  for (const when of ['before', 'after']) await check(`11: signed out ${when} the reply comes: nothing shows, nothing is kept`, {}, async ({ page, say, go, answer, card, count }) => {
    await say();
    await go('/library');
    if (when === 'after') { await answer(); await card(); }
    await page.evaluate(() => { document.querySelector('[data-agent-target="account.menu"], .c-account-btn, [aria-label*="ccount"]')?.click(); });
    await page.getByRole('menuitem', { name: /sign out/i }).first().click({ timeout: 6000 });
    await until(() => page.evaluate(() => !localStorage.getItem('userId')), 'the sign-out');
    if (when === 'before') await answer();
    await wait(1500);
    expect(await count() === 0, 'no reply after the sign-out');
    expect(!(await page.evaluate(() => Object.keys(sessionStorage).some(key => /^cordiaCrisis/.test(key)))), 'nothing kept');
  });

  // The photo is drawn here: hard black and white stripes, the worst a photo can do.
  for (const [size, viewport] of SIZES) for (const look of ['light', 'dark']) await check(`12: Clear glass over a busy photo (${size}, ${look})`, { viewport, look, reduced: true }, async ({ page, say, go, answer, card, shot }) => {
    await say();
    await go('/library');
    await answer();
    await card();
    await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 1200; canvas.height = 900;
      const paint = canvas.getContext('2d');
      for (let x = 0; x < 1200; x += 80) { paint.fillStyle = (x / 80) % 2 ? '#000' : '#fff'; paint.fillRect(x, 0, 80, 900); }
      const root = document.documentElement;
      root.dataset.bg = 'own'; root.dataset.glass = 'clear';
      root.style.setProperty('--wall-url', `url("${canvas.toDataURL()}")`);
    });
    await wait(700);
    await shot();
    const found = await page.evaluate(() => {
      const node = document.querySelector('.crisis-card');
      const text = node.querySelector('.tutor-crisis-text');
      const box = r => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
      const toast = document.querySelector('.c-toast-host');
      return { ink: getComputedStyle(text).color, link: getComputedStyle(text.querySelector('a')).color, moves: getComputedStyle(node).animationName, line: getComputedStyle(text.querySelector('a')).textDecorationLine, card: box(node.getBoundingClientRect()), toast: toast ? box(toast.getBoundingClientRect()) : null, shell: [...document.querySelectorAll('.c-topbar, .phone-top')].filter(n => n.getClientRects().length).map(n => n.getBoundingClientRect().bottom) };
    });
    expect(found.moves === 'none', `no movement: ${found.moves}`);
    expect(found.line === 'none', 'no underline');
    // The card's own surface, measured in the picture with its words hidden.
    await page.addStyleTag({ content: '.crisis-card > * { visibility: hidden !important; }' });
    const image = (await page.screenshot({ clip: { x: found.card.left + 24, y: found.card.top + 24, width: found.card.right - found.card.left - 48, height: found.card.bottom - found.card.top - 48 } })).toString('base64');
    const lowest = await page.evaluate(async ([data, colors]) => {
      const img = new Image(); img.src = `data:image/png;base64,${data}`; await img.decode();
      const canvas = document.createElement('canvas'); canvas.width = img.width; canvas.height = img.height;
      const paint = canvas.getContext('2d', { willReadFrequently: true });
      const lum = rgb => { const [r, g, b] = rgb.map(v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const inks = colors.map(color => { paint.clearRect(0, 0, 1, 1); paint.fillStyle = color; paint.fillRect(0, 0, 1, 1); return lum([...paint.getImageData(0, 0, 1, 1).data].slice(0, 3)); });
      paint.drawImage(img, 0, 0);
      const { data: px } = paint.getImageData(0, 0, img.width, img.height);
      let low = 99;
      for (let i = 0; i < px.length; i += 28) { const back = lum([px[i], px[i + 1], px[i + 2]]); for (const ink of inks) low = Math.min(low, (Math.max(back, ink) + 0.05) / (Math.min(back, ink) + 0.05)); }
      return low;
    }, [image, [found.ink, found.link]]);
    console.log(`     contrast ${lowest.toFixed(2)}, toast ${JSON.stringify(found.toast)}, card ${JSON.stringify(found.card)}`);
    expect(lowest >= 4.5, `contrast ${lowest.toFixed(2)}`);
    if (found.toast) expect(size === '390' ? found.toast.top + 52 <= found.card.top : found.toast.top >= found.card.bottom, 'clear of a message');
    if (size === '390') for (const bottom of found.shell) expect(found.card.top >= bottom, 'under the top bar');
  });
}

(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  await run();
  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`${results.length - failed} of ${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
