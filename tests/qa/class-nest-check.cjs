// Browser check for the chats under each class in the sidebar (mock API): the arrow, five chats and See all, the
// keyboard, what a reload remembers, the folded sidebar, and the class page's composer taking focus.
//   BASE=http://localhost:3108 CHROME=/path/to/chrome node tests/qa/class-nest-check.cjs   (SHOTS=/some/dir saves pictures)
const { chromium } = require('playwright');
const { createState } = require('./mock-api.cjs');
const { openCell } = require('./matrix-setup.cjs');

const BASE = process.env.BASE || 'http://localhost:3108';
const F = n => `f0000000-0000-4000-8000-00000000000${n}`;
const results = [];
const expect = (value, message) => { if (!value) throw new Error(message); };
async function check(name, fn) {
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 3).join(' | ')}`); }
}

// Biology has seven chats, Law one, Art none.
function account() {
  const state = createState(true);
  state.chatsApi = 'full';
  state.folders = ['Biology 101', 'Business Law 201', 'Art 110'].map((name, i) => ({ id: F(i + 1), name }));
  state.liveId = 'c0000000-0000-4000-8000-000000000999';
  state.chats = [...Array(7).fill(F(1)), F(2)].map((class_id, i) => {
    const at = new Date(Date.now() - i * 3600000).toISOString();
    return { id: `d0000000-0000-4000-8000-00000000000${i + 1}`, title: `Chat ${i + 1}`, class_id, messages: [{ role: 'user', text: `Chat ${i + 1}` }], updated_at: at, created_at: at };
  });
  return state;
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  const state = account();
  const { context, page } = await openCell(browser, { base: BASE, device: 'desktop', scheme: 'light', bg: 'clouds', state });
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  const row = n => `.c-side-class-row:has([data-agent-target="sidebar.class:${F(n)}"])`;
  const link = n => `[data-agent-target="sidebar.class:${F(n)}"]`;
  const arrow = n => `[data-agent-target="sidebar.class.toggle:${F(n)}"]`;
  const isOpen = async n => (await page.getAttribute(arrow(n), 'aria-expanded')) === 'true';
  const height = n => page.$eval(`${row(n)} .c-side-nest`, el => el.getBoundingClientRect().height);
  const focused = () => page.evaluate(() => document.activeElement?.dataset?.agentTarget || document.activeElement?.tagName);
  const go = async url => { await page.goto(BASE + url); await page.waitForSelector(arrow(1), { state: 'attached' }); await page.waitForTimeout(600); };
  await go('/dashboard');

  await check('the arrow opens five chats and See all; a class with no chats has no arrow', async () => {
    expect(!(await isOpen(1)) && (await height(1)) === 0, 'open at first');
    expect(!(await page.$(arrow(3))), 'Art has an arrow');
    await page.click(arrow(1));
    await page.waitForTimeout(400);
    const labels = await page.$$eval(`${row(1)} .c-side-nested`, items => items.map(item => item.textContent.trim()));
    expect(labels.join() === 'Chat 1,Chat 2,Chat 3,Chat 4,Chat 5,See all', 'rows ' + labels);
    expect(new URL(page.url()).pathname === '/dashboard', 'the arrow opened a page');
    await page.click(arrow(2));
    await page.waitForTimeout(400);
    expect((await page.$$(`${row(2)} .c-side-nested`)).length === 1, 'Law rows');
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/nest-open.png` });
  });

  await check('a reload remembers the open classes', async () => {
    await go('/dashboard');
    expect((await isOpen(1)) && (await isOpen(2)) && (await height(1)) > 150, 'closed after a reload');
  });

  await check('keyboard: Left closes, Right opens then goes in, Left from a chat comes back; closed chats are out of the Tab order', async () => {
    await page.focus(link(1));
    await page.keyboard.press('ArrowLeft');
    expect(!(await isOpen(1)), 'Left did not close');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    expect((await focused()) === `sidebar.class:${F(2)}`, 'Tab went to ' + (await focused()));
    await page.focus(link(1));
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(100);
    await page.keyboard.press('ArrowRight');
    expect((await focused()).startsWith('sidebar.class.chat:'), 'Right went to ' + (await focused()));
    await page.keyboard.press('ArrowLeft');
    expect((await focused()) === `sidebar.class:${F(1)}` && !(await isOpen(1)), 'Left from a chat');
  });

  await check('See all opens the class page on its chats, all of them listed', async () => {
    await page.click(arrow(1));
    await page.waitForTimeout(400);
    await page.click(`${row(1)} .c-side-nested-all`);
    await page.waitForSelector('.cls-panel .cls-row');
    expect(/\/folder\/.*tab=chats/.test(page.url()), page.url());
    expect((await page.$$('.cls-panel .cls-row')).length === 7, 'rows');
  });

  await check('a class click opens its page with focus in the composer; a chat click opens the chat', async () => {
    await go('/dashboard');
    await page.click(link(1));
    await page.waitForFunction(() => document.activeElement?.matches('.cls-composer textarea'), null, { timeout: 10000 });
    await page.click(`${row(1)} .c-side-nested`);
    await page.waitForURL(/\/chat\/d0000000/);
    await page.waitForSelector(`${row(1)} .c-side-nested[aria-current="page"]`, { timeout: 5000 });
  });

  await check('opening a class leaves the keyboard and an open menu where they are', async () => {
    await go('/dashboard');
    await page.focus(link(1));
    await page.keyboard.press('Enter');
    await page.waitForSelector('.cls-composer textarea');
    await page.waitForTimeout(500);
    expect((await focused()) === `sidebar.class:${F(1)}`, 'Enter moved focus to ' + (await focused()));
    await page.goto(`${BASE}/folder/${F(1)}`, { waitUntil: 'commit' });
    await page.click('.c-side-account');
    await page.waitForSelector('.cls-composer textarea');
    await page.waitForTimeout(500);
    expect(!(await page.evaluate(() => document.activeElement?.matches('.cls-composer textarea'))), 'the composer took focus from the menu');
  });

  await check('a class whose chats are older than 30 newer ones still has its arrow; Recent chats draws 30, then Show more', async () => {
    const old = state.chats;
    state.chats = [...Array.from({ length: 34 }, (_, i) => ({ ...old[0], id: `e0000000-0000-4000-8000-0000000000${10 + i}`, title: `Newer ${i}` })), old[7]];
    await go('/dashboard');
    expect(await page.$(arrow(2)), 'Law has no arrow');
    const drawn = () => page.$$eval('.c-side-chat-list [data-chat-row]', rows => rows.length);
    expect((await drawn()) === 30, 'drew ' + (await drawn()));
    await page.click('.c-side-more-btn');
    expect((await drawn()) === 35, 'Show more drew ' + (await drawn()));
    // The open chat stays in the short list, marked, when it is older than those 30.
    await go(`/chat/${old[7].id}`);
    const marked = await page.$$eval('.c-side-chat-list [aria-current="page"]', rows => rows.map(row => row.textContent.trim()));
    expect(marked.join() === old[7].title && (await drawn()) === 31, `open chat: ${marked} of ${await drawn()}`);
    state.chats = old;
  });

  await check('a class opened from Library: a click puts the cursor in the composer, Enter does not', async () => {
    const card = `main a[href^="/folder/${F(1)}"]`;
    const composing = () => page.evaluate(() => document.activeElement?.matches('.cls-composer textarea') || false);
    for (const key of [false, true]) {
      await go('/library');
      if (key) { await page.focus(card); await page.keyboard.press('Enter'); } else await page.click(card);
      await page.waitForSelector('.cls-composer textarea');
      await page.waitForTimeout(500);
      expect((await composing()) === !key, key ? 'Enter moved focus to the composer' : 'a click left the composer alone');
    }
  });

  await check('chats that fail to load say so, with Retry', async () => {
    await page.route(/\/chats\?.*class_id=/, route => route.fulfill({ status: 500, json: { detail: 'x' } }));
    await go(`/folder/${F(1)}`);
    await page.waitForSelector('.cls-empty');
    expect(/didn’t load/.test(await page.textContent('.cls-empty')), await page.textContent('.cls-empty'));
    await page.unroute(/\/chats\?.*class_id=/);
    await page.click('.cls-empty .c-btn');
    await page.waitForSelector('.cls-panel .cls-row', { timeout: 10000 });
  });

  await check('folded: no arrows and no chats', async () => {
    await page.evaluate(() => localStorage.setItem('cordiaSide', 'collapsed'));
    await go('/dashboard');
    expect(!(await page.locator(arrow(1)).isVisible()), 'arrow shows');
    expect(!(await page.locator(`${row(1)} .c-side-nested`).first().isVisible()), 'chat shows');
  });

  await check('no page errors', async () => expect(!problems.length, problems.join(' | ')));
  await context.close();
  await browser.close();
  const passed = results.filter(Boolean).length;
  console.log(`\n${passed}/${results.length} checks passed`);
  process.exit(passed === results.length ? 0 : 1);
})();
