// The tool pane (docs/redesign/PLAN.md T6, DESIGN-SPEC 4.3 and 6.3) in a real browser against a local dev
// server and the mock API. Run the app on the port first:
//   npm run dev --prefix web -- -p 3127
//   BASE=http://localhost:3127 node tests/qa/tool-pane-check.cjs   (ONLY=regex runs some checks; SHOTS=dir saves screenshots)
// With the switch off (CORDIA_NEW_SHELL=off npm run dev …), OFF=1 runs only the checks that the old app is unchanged.
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3127';
const SHOTS = process.env.SHOTS || '';
const CALC = 'f0000000-0000-4000-8000-000000000001';
const LIVE = 'd0000000-0000-4000-8000-000000000090';
const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };

async function check(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 3).join(' | ').slice(0, 400)}`); }
}

const PROBLEMS = Array.from({ length: 10 }, (_, i) => ({
  prompt: `A spherical balloon's volume grows at ${100 + i * 10} cm³ per second. How fast is the radius growing when the radius is 5 cm?`,
  answer: `${(100 + i * 10) / 100}/π cm per second`, worked_solution: 'Differentiate V = 4/3 π r³ with the chain rule.', practice_type: 'math', answer_format: 'short',
}));

function seed() {
  const state = createState(true);
  state.folders = [{ id: CALC, name: 'MA 125 MA-125-004: Calculus I' }];
  state.guides[0].folder_id = CALC;
  state.guides[0].title = 'Exam 3 review';
  state.chatsApi = 'full';
  state.chats = [];
  state.tutor.messages = [{ role: 'user', text: 'Can I start my math practice for Thursday’s exam?' }, { role: 'ai', text: 'Exam 3 covers 3.9 through 4.4 in your MA 125 guides.' }];
  state.tutor.updated_at = new Date().toISOString();
  state.tutor.active_guide_id = state.guides[0].id;
  state.tutor.conversation_version = 4;
  state.liveId = LIVE;
  state.live = { class_id: CALC, created_at: new Date().toISOString() };
  return state;
}

// What the Tutor answers, by what was asked: the new backend's replies carry `pane`; "live" ones are the
// backend that is live now (a link and no pane).
function replies(state) {
  const guide = state.guides[0];
  const pane = tool => ({ tool, guide_id: guide.id, title: guide.title, class_id: CALC });
  return body => {
    const q = String(body.question || '').toLowerCase();
    if (q.includes('revise it')) return { answer: 'Done. Your notes are updated.', action: 'outline_updated', guide: { id: guide.id } };
    if (q.includes('practice')) return { answer: 'Here are 10 problems. Work on the board.', action: 'navigate', link: { href: `/practice/${guide.id}`, label: guide.title }, pane: pane('practice') };
    if (q.includes('quiz')) return { answer: `Opening ${guide.title}.`, action: 'navigate', link: { href: `/quiz/${guide.id}`, label: guide.title }, pane: pane('quiz') };
    if (q.includes('cards')) return { answer: `Opening ${guide.title}.`, action: 'navigate', link: { href: `/flashcards/study?guideId=${guide.id}`, label: guide.title }, pane: pane('flashcards') };
    if (q.includes('outline')) return { answer: `Opening ${guide.title}.`, action: 'navigate', link: { href: `/guide/${guide.id}`, label: guide.title }, pane: pane('outline') };
    if (q.includes('week')) return { answer: 'Opening Plan my week.', action: 'navigate', link: { href: '/week', label: 'Plan my week' }, pane: { tool: 'week' } };
    if (q.includes('live learn')) return { answer: `Opening Learn for ${guide.title}. It starts with a short check-in quiz.`, action: 'navigate', link: { href: `/learn/${guide.id}?checkin=1`, label: `Learn for ${guide.title}` } };
    return { answer: 'The chain rule multiplies the outer rate by the inner rate.' };
  };
}

async function session(browser, { width = 1440, height = 900, reduced = false, theme = 'light' } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: reduced ? 'reduce' : 'no-preference', colorScheme: theme });
  const state = seed();
  state.chatReply = replies(state);
  await install(context, state);
  // Practice's ten problems (the mock answers nothing for them): made sets are kept, as the backend keeps them,
  // and each PUT of progress is recorded.
  state.practicePuts = [];
  await context.route(/localhost:8000\/practice(\/[^/]+\/state)?$/, route => {
    const method = route.request().method();
    if (method === 'PUT') {
      state.practicePuts.push(JSON.parse(route.request().postData() || '{}'));
      state.practiceSaved = state.practicePuts.at(-1).progress;
      return route.fulfill({ json: { ok: true } });
    }
    if (/\/state$/.test(route.request().url())) return route.fulfill({ json: { practice: state.practiceMade ? { problems: PROBLEMS, progress: state.practiceSaved || {} } : null } });
    state.practiceMade = true;
    return route.fulfill({ json: { problems: PROBLEMS, subject_area: 'Calculus', domain: 'math' } });
  });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/Failed to load resource|favicon|webpack-hmr|Download the React DevTools|_clientMiddlewareManifest|vercel-scripts|Content Security Policy/i.test(message.text())) problems.push(message.text()); });
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, look]) => { localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('theme', look); localStorage.removeItem('cordiaPaneWidth'); }, [TOKEN, USER, theme]);
  return { context, page, state, problems };
}

async function openChat(page) {
  await page.goto(BASE + '/chat/' + LIVE);
  await page.waitForSelector('.chat-home.is-chat .composer-box', { timeout: 60000 });
  await page.waitForTimeout(800);
}

async function ask(page, text) {
  const box = page.locator('.composer-box');
  await box.click();
  await box.fill(text);
  await box.press('Enter');
}

const box = (page, selector) => page.evaluate(sel => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null; }, selector);
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); } };
// Open, and the 240ms move finished.
const settled = async page => { await page.waitForFunction(() => document.querySelector('.tool-pane-slot')?.dataset.phase === 'open', null, { timeout: 15000 }); await page.waitForTimeout(300); };
const gone = page => page.waitForFunction(() => !document.querySelector('.tool-pane-slot'), null, { timeout: 5000 });
// The divider's grip against the background beside it, from the pixels on screen (WCAG contrast ratio).
async function gripContrast(page) {
  const d = await box(page, '.tool-pane-divider');
  const clip = { x: Math.round(d.x), y: Math.round(d.y + d.h / 2 - 10), width: 12, height: 20 };
  const png = (await page.screenshot({ clip })).toString('base64');
  return page.evaluate(async data => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + data;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const scale = image.width / 12;
    const pixel = (x, y) => [...context.getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1).data];
    const lum = ([r, g, b]) => [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
    const grip = pixel(6, 10);
    return Math.min(ratio(grip, pixel(1, 10)), ratio(grip, pixel(11, 10)));
  }, png);
}

// The brightness (r + g + b) of each pixel along a short line on screen, from a screenshot.
async function pixelLine(page, { x, y, dx = 0, dy = 1, length }) {
  const clip = { x: Math.round(Math.min(x, x + dx * length)), y: Math.round(Math.min(y, y + dy * length)), width: Math.max(1, Math.abs(dx * length)), height: Math.max(1, Math.abs(dy * length)) };
  const png = (await page.screenshot({ clip })).toString('base64');
  return page.evaluate(async ([data, horizontal]) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + data;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const count = horizontal ? image.width : image.height;
    return Array.from({ length: count }, (_, i) => { const d = context.getImageData(horizontal ? i : 0, horizontal ? 0 : i, 1, 1).data; return d[0] + d[1] + d[2]; });
  }, [png, Boolean(dx)]);
}

(async () => {
  // Full Chrome headless (channel 'chromium'): the headless shell draws no backdrop blur, so glass reads wrong in shots.
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME, args: ['--headless=new'] } : { channel: 'chromium' });

  if (process.env.OFF) {
    // The switch off: the Dashboard home, tool pages with their own way back, and no pane anywhere.
    await check('switch off: /home goes to the Dashboard and Learn is its own page as before', async () => {
      const { context, page, problems } = await session(browser);
      await page.goto(BASE + '/home');
      await page.waitForURL(/\/dashboard/, { timeout: 60000 });
      await page.goto(BASE + '/learn/a0000000-0000-4000-8000-000000000001');
      await page.waitForSelector('.learn-page h1.c-title', { timeout: 60000 });
      expect(await page.locator('.learn-page [aria-label="Back to guide"]').count() === 1, 'Learn keeps its back button');
      expect(await page.locator('.tool-pane, .chat-split .tool-pane-slot').count() === 0, 'no pane');
      await page.goto(BASE + '/week');
      await page.waitForSelector('.week h1.c-title', { timeout: 60000 });
      await shot(page, 'off-week');
      expect(!problems.length, 'page errors: ' + problems.join(' | '));
      await context.close();
    });
    await browser.close();
    const failed = results.filter(ok => !ok).length;
    console.log(`\n${results.length - failed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  }

  await check('a reply that starts Practice opens it beside the chat, with its card ringed and the rail on Practice', async () => {
    const { context, page, problems } = await session(browser);
    await openChat(page);
    await shot(page, 'chat-closed-1440');
    await ask(page, 'Start my practice for Thursday');
    await page.waitForSelector('.tool-pane-slot.is-split');
    await settled(page);
    await page.waitForSelector('.tool-pane .practice-page', { timeout: 60000 });
    expect(await page.evaluate(() => document.activeElement?.id) === 'tool-pane-title', 'focus moves to the pane heading');
    expect(await page.locator('.tool-card.is-open').count() === 1, 'the card is lit (V5: no ring)');
    expect((await page.textContent('.tool-card-title')).includes('Practice · Exam 3 review'), 'card title');
    expect(await page.getAttribute('.c-rail a[aria-label="Practice"]', 'aria-current') === 'page', 'rail Practice is current');
    expect((await page.textContent('.tool-pane-line')).trim() === 'Exam 3 review · MA 125', 'set and class: ' + await page.textContent('.tool-pane-line'));
    const chat = await box(page, '.chat-home');
    const pane = await box(page, '.tool-pane');
    expect(chat.w >= 400 && pane.w >= 520, `chat ${chat.w}px, pane ${pane.w}px`);
    expect(pane.x >= chat.x + chat.w + 11, 'the pane sits after the chat with the divider between');
    // Generate the problems: the header shows the progress and ten segments.
    await page.click('.tool-pane .practice-head .c-btn--primary');
    await page.waitForFunction(() => /Problem 1 of 10/.test(document.querySelector('.tool-pane-progress')?.textContent || ''), null, { timeout: 15000 });
    expect(await page.locator('.tool-pane-bar > span').count() === 10, 'ten segments');
    expect(await page.locator('.tool-pane-bar > .is-current').count() === 1, 'one current segment');
    expect(await page.getAttribute('.tool-pane a[aria-label="Open full screen"]', 'href') === '/practice/a0000000-0000-4000-8000-000000000001?problem=1', 'full screen is the tool page, on the problem showing');
    expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight + 1), 'nothing but the pane body and the messages scroll');
    await shot(page, 'practice-open-1440');
    expect(await page.evaluate(() => { const h = document.querySelector('.chat-home-title'); return h && h.getBoundingClientRect().height < 30; }), 'the chat title stays on one line');
    expect(!problems.length, 'page errors: ' + problems.join(' | '));
    await context.close();
  });

  await check('the divider resizes with the keyboard and the pointer, within the 400px chat and 520px pane', async () => {
    const { context, page } = await session(browser);
    await openChat(page);
    await ask(page, 'practice please');
    await settled(page);
    const start = (await box(page, '.tool-pane')).w;
    await page.focus('.tool-pane-divider');
    await page.keyboard.press('ArrowLeft');
    // A key's change shows on the next frame, with no transition (DESIGN-SPEC 6.1).
    await page.waitForTimeout(60);
    expect(Math.round((await box(page, '.tool-pane')).w) === Math.round(start + 24), 'Left widens the pane 24px at once');
    await page.keyboard.press('End');
    await page.waitForTimeout(350);
    expect(Math.round((await box(page, '.tool-pane')).w) === 520, 'End: the pane at its 520px');
    await page.keyboard.press('Home');
    await page.waitForTimeout(350);
    expect(Math.round((await box(page, '.chat-home')).w) === 400, 'Home: the chat at its 400px');
    const divider = await box(page, '.tool-pane-divider');
    await page.mouse.move(divider.x + 6, divider.y + divider.h / 2);
    await page.mouse.down();
    await page.mouse.move(divider.x + 106, divider.y + divider.h / 2, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(350);
    expect(Math.round((await box(page, '.chat-home')).w) === 500, 'dragging 100px right gives the chat 100px: ' + (await box(page, '.chat-home')).w);
    expect(await page.evaluate(() => localStorage.getItem('cordiaPaneWidth')) !== null, 'the width is kept');
    await context.close();
  });

  await check('Escape closes the pane, focus goes back to its card, and the card opens it again', async () => {
    const { context, page } = await session(browser);
    await openChat(page);
    await ask(page, 'quiz me');
    await settled(page);
    await page.waitForSelector('.tool-pane .quiz-page', { timeout: 60000 });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('.tool-pane-slot')?.dataset.phase === 'exit');
    await gone(page);
    expect(await page.evaluate(() => document.activeElement?.classList.contains('tool-card')), 'focus is on the card');
    expect(await page.locator('.tool-card.is-open').count() === 0, 'the card is no longer lit');
    expect(await page.getAttribute('.c-rail a[aria-label="Quiz"]', 'aria-current') === null, 'the rail lets go of Quiz');
    await page.keyboard.press('Enter');
    await settled(page);
    expect(await page.evaluate(() => document.activeElement?.id) === 'tool-pane-title', 'Enter on the card opens it, focus in the heading');
    // The card of an open pane moves focus to it rather than opening another.
    await page.click('.tool-card');
    expect(await page.locator('.tool-pane').count() === 1, 'one pane');
    await page.click('.tool-pane button[aria-label="Close Quiz"]');
    await gone(page);
    await context.close();
  });

  await check('a reply from the backend that is live now (a link and no pane) still opens Learn beside the chat', async () => {
    const { context, page, problems } = await session(browser);
    await openChat(page);
    await ask(page, 'live learn for my exam');
    await settled(page);
    await page.waitForSelector('.tool-pane .learn-page', { timeout: 60000 });
    await page.waitForTimeout(600);
    expect((await page.textContent('.tool-pane-title')).trim() === 'Learn', 'Learn');
    expect((await page.textContent('.tool-card-title')).includes('Learn · Exam 3 review'), 'card title from the link label');
    expect((await page.getAttribute('.tool-pane a[aria-label="Open full screen"]', 'href')).startsWith('/learn/a0000000-0000-4000-8000-000000000001'), 'full screen Learn');
    await shot(page, 'learn-open-1440');
    expect(!problems.length, 'page errors: ' + problems.join(' | '));
    await context.close();
  });

  await check('a reply with no action is plain text, with no card', async () => {
    const { context, page } = await session(browser);
    await openChat(page);
    await ask(page, 'why does the chain rule work');
    await page.waitForFunction(() => /outer rate/.test(document.querySelector('.chat-home-thread')?.textContent || ''));
    expect(await page.locator('.tool-card').count() === 0, 'no card');
    expect(await page.locator('.tool-pane-slot').count() === 0, 'no pane');
    await context.close();
  });

  await check('Outline, Flashcards and Plan my week open in the pane; a study tab in the Outline opens in the pane too', async () => {
    const { context, page, problems } = await session(browser);
    await openChat(page);
    await ask(page, 'open the outline');
    await settled(page);
    await page.waitForSelector('.tool-pane .guide.is-in-pane', { timeout: 60000 });
    await page.waitForTimeout(600);
    expect(new URL(page.url()).pathname === '/chat/' + LIVE, 'the address stays the chat');
    await shot(page, 'outline-open-1440');
    await page.click('.tool-pane nav[aria-label="Study this guide"] a:has-text("Flashcards")');
    await page.waitForSelector('.tool-pane .fc', { timeout: 60000 });
    expect((await page.textContent('.tool-pane-title')).trim() === 'Flashcards', 'Flashcards in the pane');
    await page.waitForFunction(() => /Card 1 of 8/.test(document.querySelector('.tool-pane-progress')?.textContent || ''), null, { timeout: 15000 });
    expect(new URL(page.url()).pathname === '/chat/' + LIVE, 'still the chat');
    await shot(page, 'flashcards-open-1440');
    await ask(page, 'plan my week');
    await page.waitForFunction(() => (document.querySelector('.tool-pane-title')?.textContent || '').trim() === 'Plan my week', null, { timeout: 30000 });
    await page.waitForSelector('.tool-pane .week', { timeout: 60000 });
    await page.waitForTimeout(600);
    expect(await page.locator('.tool-pane .week h1').count() === 0, 'the pane names it, not the page');
    await shot(page, 'week-open-1440');
    expect(!problems.length, 'page errors: ' + problems.join(' | '));
    await context.close();
  });

  await check('a rail tool in a chat opens as a pane on the chat’s guide', async () => {
    const { context, page } = await session(browser);
    await openChat(page);
    await page.click('.c-rail a[aria-label="Flashcards"]');
    await settled(page);
    expect(new URL(page.url()).pathname === '/chat/' + LIVE, 'still the chat');
    expect((await page.textContent('.tool-pane-title')).trim() === 'Flashcards', 'Flashcards');
    expect(await page.getAttribute('.c-rail a[aria-label="Flashcards"]', 'aria-current') === 'page', 'rail current');
    await page.click('.c-rail a[aria-label="Calendar"]');
    await page.waitForURL(/\/calendar/, { timeout: 60000 });
    await context.close();
  });

  for (const [width, height] of [[1024, 768], [1440, 640]]) {
    await check(`${width}x${height}: ${width < 1100 ? 'the pane opens over the chat with a back button' : 'the split still fits and only the pane body scrolls'}`, async () => {
      const { context, page, problems } = await session(browser, { width, height });
      await openChat(page);
      await shot(page, `chat-closed-${width}x${height}`);
      await ask(page, 'practice please');
      await settled(page);
      if (width < 1100) {
        expect(await page.locator('.tool-pane-slot.is-over').count() === 1, 'over the chat');
        expect(await page.evaluate(() => document.querySelector('.chat-home').inert), 'the chat underneath is inert');
        expect(await page.evaluate(() => getComputedStyle(document.querySelector('.chat-home')).visibility === 'hidden'), 'the chat does not read through the glass');
        expect(await page.evaluate(() => document.querySelector('.composer-box')?.placeholder === 'Ask the Tutor'), 'the short hint beside a pane');
        await shot(page, `practice-over-${width}x${height}`);
        await page.click('.tool-pane button[aria-label="Back to the chat"]');
        await gone(page);
        expect(!(await page.evaluate(() => document.querySelector('.chat-home').inert)), 'the chat is back');
      } else {
        expect(await page.locator('.tool-pane-slot.is-split').count() === 1, 'split');
        expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight + 1), 'the page does not scroll');
        await shot(page, `practice-open-${width}x${height}`);
      }
      expect(!problems.length, 'page errors: ' + problems.join(' | '));
      await context.close();
    });
  }

  await check('Flashcards: open full screen carries on at the same card, with the same Got it count and progress', async () => {
    const { context, page, problems } = await session(browser);
    await openChat(page);
    await ask(page, 'cards please');
    await settled(page);
    await page.waitForSelector('.tool-pane .fc', { timeout: 60000 });
    expect(await page.locator('.tool-pane .fc-bar').count() === 0, 'no toolbar strip in the pane');
    expect(await page.locator('.tool-pane .fc-progress .fc-tools button[aria-label="Shuffle"]').count() === 1, 'the tools sit between the tallies');
    await page.focus('#tool-pane-title');
    for (let i = 0; i < 3; i += 1) {
      await page.keyboard.press('Space'); await page.waitForTimeout(350);
      await page.keyboard.press('2'); await page.waitForTimeout(450);
    }
    await page.waitForFunction(() => /Card 4 of 8/.test(document.querySelector('.tool-pane-progress')?.textContent || ''), null, { timeout: 5000 });
    const front = (await page.textContent('.tool-pane .fc-front p')).trim();
    await page.click('.tool-pane a[aria-label="Open full screen"]');
    await page.waitForURL(/\/flashcards\/study/, { timeout: 60000 });
    await page.waitForSelector('.fc .fc-front p', { timeout: 60000 });
    expect(await page.getAttribute('.fc-count.is-know strong', 'aria-label') === 'Got it: 3', 'Got it count: ' + await page.getAttribute('.fc-count.is-know strong', 'aria-label'));
    expect(await page.getAttribute('.fc [role=progressbar]', 'aria-valuenow') === '3', 'progress 3 of 8');
    expect((await page.textContent('.fc-front p')).trim() === front, 'the same card');
    expect((await page.textContent('.fc-progress .c-meta')).replace(/\s/g, '') === '4/8', 'card 4 of 8');
    expect(!problems.length, 'page errors: ' + problems.join(' | '));
    await context.close();
  });

  await check('Practice: open full screen sends an edit made just before, and opens on the same problem with its work', async () => {
    const { context, page, state, problems } = await session(browser);
    await openChat(page);
    await ask(page, 'practice please');
    await settled(page);
    await page.click('.tool-pane .practice-head .c-btn--primary');
    await page.waitForFunction(() => /Problem 1 of 10/.test(document.querySelector('.tool-pane-progress')?.textContent || ''), null, { timeout: 15000 });
    await page.click('.tool-pane button[aria-label="Next problem"]');
    await page.click('.tool-pane button[aria-label="Next problem"]');
    await page.waitForFunction(() => /Problem 3 of 10/.test(document.querySelector('.tool-pane-progress')?.textContent || ''));
    expect((await page.getAttribute('.tool-pane a[aria-label="Open full screen"]', 'href')).endsWith('?problem=3'), 'full screen names the problem');
    const before = state.practicePuts.length;
    await page.fill('.tool-pane #practice-answer-input', '1.2/π cm per second');
    await page.click('.tool-pane a[aria-label="Open full screen"]');
    await page.waitForURL(/\/practice\//, { timeout: 60000 });
    await page.waitForFunction(() => /^3 \/ 10$/.test(document.querySelector('.practice-problem-heading .c-meta')?.textContent?.trim() || ''), null, { timeout: 30000 });
    const sent = state.practicePuts.slice(before).at(-1)?.progress;
    expect(sent && sent.problemIndex === 2 && sent.answers?.[2] === '1.2/π cm per second', 'the waiting edit was sent: ' + JSON.stringify(sent));
    expect(await page.inputValue('#practice-answer-input') === '1.2/π cm per second', 'the unsolved work is back');
    await page.waitForFunction(() => !location.search.includes('problem='), null, { timeout: 5000 });
    expect(!problems.length, 'page errors: ' + problems.join(' | '));
    await context.close();
  });

  await check('1440x640: after the pane opens the thread stays at its end, the new tool card clear of the composer', async () => {
    const { context, page, problems } = await session(browser, { height: 640 });
    await openChat(page);
    await ask(page, 'cards please');
    await settled(page);
    await page.waitForTimeout(500);
    const card = await box(page, '.tool-card');
    const composer = await box(page, '.chat-home-composer');
    expect(card.y + card.h <= composer.y + 1, `card bottom ${Math.round(card.y + card.h)}, composer top ${Math.round(composer.y)}`);
    expect(await page.evaluate(() => { const t = document.querySelector('.chat-home-thread'); return t.scrollHeight - t.scrollTop - t.clientHeight <= 2; }), 'the thread is at its end');
    // Flashcards in the pane: no toolbar strip, and the keys hint (when it shows) sits under Flip, off the card.
    expect(await page.locator('.tool-pane .fc-bar').count() === 0, 'no toolbar strip');
    const tip = await page.waitForSelector('.c-tip', { timeout: 6000 }).then(() => box(page, '.c-tip'), () => null);
    if (tip) expect(tip.y >= (await box(page, '.tool-pane .fc-actions')).y + 40, 'the keys hint is under Flip');
    await shot(page, 'flashcards-open-1440x640');
    expect(!problems.length, 'page errors: ' + problems.join(' | '));
    await context.close();
  });

  await check('1280x800: the sidebar folds so the split fits, and opens again when the pane closes', async () => {
    const { context, page, problems } = await session(browser, { width: 1280, height: 800 });
    await openChat(page);
    const sideBefore = (await box(page, '.c-side')).w;
    expect(sideBefore > 200, 'the sidebar starts open: ' + sideBefore);
    await ask(page, 'practice please');
    await page.waitForSelector('.tool-pane-slot.is-split', { timeout: 15000 });
    await settled(page);
    expect(await page.locator('.tool-pane-slot.is-over').count() === 0, 'never over the chat');
    expect(await page.evaluate(() => 'paneFold' in document.documentElement.dataset), 'folded for the pane');
    expect(Math.round((await box(page, '.c-side')).w) === 72, 'the sidebar is 72px');
    const chat = await box(page, '.chat-home');
    const pane = await box(page, '.tool-pane');
    expect(chat.w >= 400 && pane.w >= 520, `chat ${chat.w}px, pane ${pane.w}px`);
    expect(await page.locator('.c-side .c-side-toggle:visible').count() === 0, 'no fold toggle while folded for the pane');
    await shot(page, 'practice-open-1280x800');
    await page.click('.tool-pane button[aria-label="Close Practice"]');
    await gone(page);
    expect(!(await page.evaluate(() => 'paneFold' in document.documentElement.dataset)), 'unfolded');
    expect(Math.round((await box(page, '.c-side')).w) === Math.round(sideBefore), 'the sidebar is open again');
    expect(!problems.length, 'page errors: ' + problems.join(' | '));
    await context.close();
  });

  for (const width of [1100, 1110, 1116]) {
    await check(`${width}x800: the split shows beside the folded sidebar, the chat at 400px or more and the pane at 504px or more`, async () => {
      const { context, page, problems } = await session(browser, { width, height: 800 });
      await page.evaluate(() => localStorage.setItem('cordiaSide', 'open'));
      await openChat(page);
      await ask(page, 'practice please');
      await settled(page);
      expect(await page.locator('.tool-pane-slot.is-split').count() === 1 && await page.locator('.tool-pane-slot.is-over').count() === 0, 'split, not over the chat');
      expect(await page.evaluate(() => 'paneFold' in document.documentElement.dataset), 'folded for the pane');
      expect(Math.round((await box(page, '.c-side')).w) === 72, 'the sidebar is 72px');
      const chat = await box(page, '.chat-home');
      const pane = await box(page, '.tool-pane');
      expect(chat.w >= 400 - 0.5 && pane.w >= 504 - 0.5, `chat ${chat.w}px, pane ${pane.w}px`);
      expect(pane.x + pane.w <= width - 64 - 12 + 0.5, 'the pane ends at the rail’s gap');
      await shot(page, `practice-open-${width}x800`);
      expect(!problems.length, 'page errors: ' + problems.join(' | '));
      await context.close();
    });
  }

  // Each frame from the reply to the pane settled (and from Close to gone): the chat's width and the sidebar's.
  const frameLog = page => page.evaluate(() => {
    window.__frames = [];
    const t0 = performance.now();
    const tick = () => {
      const slot = document.querySelector('.tool-pane-slot');
      window.__frames.push({ t: Math.round(performance.now() - t0), chat: Math.round(document.querySelector('.chat-home').getBoundingClientRect().width), side: Math.round(document.querySelector('.c-side').getBoundingClientRect().width), slot: slot ? slot.dataset.phase : '' });
      if (performance.now() - t0 < 3000) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const frames = async page => { await page.waitForFunction(() => window.__frames.at(-1).t >= 3000 - 40, null, { timeout: 8000 }); return page.evaluate(() => window.__frames); };
  for (const reduced of [false, true]) {
    await check(`1280x800${reduced ? ', reduced motion' : ''}: the sidebar folds in step with the pane, so the chat narrows once on open and widens once on close`, async () => {
      const { context, page } = await session(browser, { width: 1280, height: 800, reduced });
      await page.evaluate(() => localStorage.setItem('cordiaSide', 'open'));
      await openChat(page);
      const start = Math.round((await box(page, '.chat-home')).w);
      await frameLog(page);
      await ask(page, 'cards please');
      const open = (await frames(page)).filter(frame => frame.slot);
      expect(open.length > 0, 'the pane came');
      expect(open[0].side === 72, `the sidebar is folded in the pane’s first frame: ${open[0].side}px`);
      expect(open.every((frame, i) => frame.chat <= (i ? open[i - 1].chat : start) + 1), 'the chat only narrows: ' + [start, ...open.map(frame => frame.chat)].filter((w, i, all) => w !== all[i - 1]).join(' → '));
      const settledChat = open.at(-1).chat;
      if (reduced) expect(open[0].chat === settledChat, `reduced motion: at its width at once (${open[0].chat} then ${settledChat})`);
      else expect(open.filter(frame => frame.chat !== settledChat && frame.chat !== start).length >= 3, 'it moves over the 240ms');
      await frameLog(page);
      await page.click('.tool-pane button[aria-label="Close Flashcards"]');
      const close = await frames(page);
      const last = close.findIndex(frame => !frame.slot);
      expect(last > -1, 'the pane went');
      expect(close.every((frame, i) => !i || frame.chat >= close[i - 1].chat - 1), 'the chat only widens: ' + close.map(frame => frame.chat).filter((w, i, all) => w !== all[i - 1]).join(' → '));
      expect(close.at(-1).chat === start && close.at(-1).side > 200, `back to the chat’s ${start}px beside the open sidebar: ${close.at(-1).chat}px, sidebar ${close.at(-1).side}px`);
      if (reduced) expect(last === 0 || close.slice(0, last).every(frame => frame.chat === close[0].chat), 'reduced motion: gone at once');
      await context.close();
    });
  }

  await check('1280x800: Expand sidebar while a pane is open opens the sidebar, the pane covers the chat, and focus stays on the toggle', async () => {
    const { context, page, problems } = await session(browser, { width: 1280, height: 800 });
    await page.evaluate(() => localStorage.setItem('cordiaSide', 'collapsed'));
    await openChat(page);
    await ask(page, 'practice please');
    await settled(page);
    expect(await page.locator('.tool-pane-slot.is-split').count() === 1, 'split beside the sidebar the student folded');
    await page.evaluate(() => {
      window.__frames = [];
      const t0 = performance.now();
      const tick = () => { const slot = document.querySelector('.tool-pane-slot'); window.__frames.push({ side: Math.round(document.querySelector('.c-side').getBoundingClientRect().width), chat: Math.round(document.querySelector('.chat-home').getBoundingClientRect().width), mode: slot?.classList.contains('is-over') ? 'over' : 'split' }); if (performance.now() - t0 < 500) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    });
    await page.click('.c-side-toggle[aria-label="Expand sidebar"]');
    await page.waitForTimeout(600);
    const squeezed = (await page.evaluate(() => window.__frames)).filter(frame => frame.side > 200 && frame.mode === 'split');
    expect(!squeezed.length, 'no frame of the open sidebar beside a squeezed split: ' + JSON.stringify(squeezed[0]));
    expect(Math.round((await box(page, '.c-side')).w) === 264, 'the sidebar is open: ' + (await box(page, '.c-side')).w);
    expect(!(await page.evaluate(() => 'paneFold' in document.documentElement.dataset)), 'not folded for the pane');
    expect(await page.locator('.tool-pane-slot.is-over').count() === 1, 'the pane covers the chat');
    expect(await page.locator('.tool-pane button[aria-label="Back to the chat"]').isVisible(), 'with its back button');
    expect(await page.evaluate(() => document.activeElement?.matches('.c-side-toggle[aria-label="Collapse sidebar"]')), 'focus stays on the toggle: ' + await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 80)));
    expect(await page.locator('.c-side-toggle').isVisible(), 'the toggle shows');
    await shot(page, 'practice-over-1280-sidebar-opened');
    await page.click('.tool-pane button[aria-label="Back to the chat"]');
    await gone(page);
    await page.waitForTimeout(400);
    expect(Math.round((await box(page, '.c-side')).w) === 264, 'the sidebar stays open');
    expect(await page.locator('.chat-home.is-covered').count() === 0 && await page.locator('.chat-home').isVisible(), 'the chat is back');
    // The normal layout: the next pane folds the sidebar for the split again.
    await page.click('.tool-card');
    await settled(page);
    expect(await page.locator('.tool-pane-slot.is-split').count() === 1 && Math.round((await box(page, '.c-side')).w) === 72, 'the next pane folds it for the split again');
    expect(!problems.length, 'page errors: ' + problems.join(' | '));
    await context.close();
  });

  await check('Practice in the pane: no seam left of its old card, the kind chip lines up with the prompt, and closing leaves no hand-off', async () => {
    for (const theme of ['light', 'dark']) {
      const { context, page, problems } = await session(browser, { theme });
      await openChat(page);
      await ask(page, 'practice please');
      await settled(page);
      await page.click('.tool-pane .practice-head .c-btn--primary');
      await page.waitForSelector('.tool-pane .practice-kind', { timeout: 15000 });
      await page.waitForTimeout(400);
      const panel = await page.evaluate(() => { const c = getComputedStyle(document.querySelector('.tool-pane .practice-problem-panel')); return [c.borderTopLeftRadius, c.backgroundColor, c.boxShadow, c.borderTopWidth].join(' | '); });
      expect(panel === '0px | rgba(0, 0, 0, 0) | none | 0px', `${theme}: the old card has no shape left: ${panel}`);
      const chip = await box(page, '.tool-pane .practice-kind');
      const prompt = await box(page, '.tool-pane .practice-prompt');
      expect(Math.abs(chip.x - prompt.x) < 0.5, `${theme}: chip at ${chip.x}, prompt at ${prompt.x}`);
      // On screen: no line along the old card's top edge (above the prompt, clear of the chip) or its right edge.
      const card = await box(page, '.tool-pane .practice-problem-panel');
      const top = await pixelLine(page, { x: card.x + card.w / 2, y: card.y - 6, dy: 1, length: 12 });
      const right = await pixelLine(page, { x: card.x + card.w - 6, y: prompt.y + prompt.h + 12, dx: 1, length: 12 });
      const jump = line => Math.max(...line.slice(1).map((value, i) => Math.abs(value - line[i])));
      expect(jump(top) < 24 && jump(right) < 24, `${theme}: an edge shows where the old card was (top ${top.join(' ')}; right ${right.join(' ')})`);
      await shot(page, `practice-pane-${theme}`);
      await page.click('.tool-pane button[aria-label="Close Practice"]');
      await gone(page);
      expect(await page.evaluate(() => Object.keys(sessionStorage).filter(key => key.startsWith('practiceHandoff:')).length === 0), `${theme}: closing the pane writes no hand-off`);
      expect(!problems.length, 'page errors: ' + problems.join(' | '));
      await context.close();
    }
  });

  await check('visible scrollbars: clicks 3px and 8px inside the chat’s right edge scroll the thread; the divider answers only on the pane’s side', async () => {
    const shown = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME, args: ['--headless=new'], ignoreDefaultArgs: ['--hide-scrollbars'] } : { channel: 'chromium', ignoreDefaultArgs: ['--hide-scrollbars'] });
    try {
      const { context, page, state } = await session(shown, { height: 700 });
      state.tutor.messages = Array.from({ length: 10 }, (_, i) => [{ role: 'user', text: 'Question ' + i }, { role: 'ai', text: 'The chain rule multiplies the outer rate by the inner rate. '.repeat(4) }]).flat();
      await openChat(page);
      await ask(page, 'quiz me');
      await settled(page);
      await page.waitForTimeout(400);
      // Classic scrollbars whatever the machine's setting (overlay scrollbars take no width; the app's thin setting would ignore ::-webkit-scrollbar), so the check never depends on it.
      await page.addStyleTag({ content: '.chat-home-thread { scrollbar-width: auto !important; scrollbar-color: auto !important; } .chat-home-thread::-webkit-scrollbar { width: 12px; }' });
      await page.waitForTimeout(200);
      const edge = await page.evaluate(() => { const t = document.querySelector('.chat-home-thread'); const r = t.getBoundingClientRect(); return { right: r.right, top: r.top, bar: t.offsetWidth - t.clientWidth }; });
      expect(edge.bar > 0, 'the thread shows a scrollbar: ' + edge.bar + 'px');
      const top = () => page.evaluate(() => document.querySelector('.chat-home-thread').scrollTop);
      for (const inset of [3, 8]) {
        const x = edge.right - inset;
        const y = edge.top + 30;
        expect(await page.evaluate(([px, py]) => !document.elementFromPoint(px, py)?.closest('.tool-pane-divider'), [x, y]), `${inset}px: not the divider`);
        const before = await top();
        await page.mouse.click(x, y);
        await page.waitForTimeout(500);
        const after = await top();
        expect(after !== before, `${inset}px in from the chat’s edge scrolls the thread (${before} → ${after})`);
        await page.evaluate(() => { const t = document.querySelector('.chat-home-thread'); t.scrollTop = t.scrollHeight; });
        await page.waitForTimeout(200);
      }
      const d = await box(page, '.tool-pane-divider');
      const hits = await page.evaluate(({ x, y, w, h }) => [x + 1, x + w + 11].map(px => Boolean(document.elementFromPoint(px, y + h / 2)?.closest('.tool-pane-divider'))), d);
      expect(hits.every(Boolean), 'the divider answers across its 12px and 12px into the pane: ' + hits);
      await context.close();
    } finally {
      await shown.close();
    }
  });

  await check('pane details: one counter, 20px header icons, one glass for Practice, cards counted as cards, two stats to a row, an edited Outline named', async () => {
    const { context, page, state, problems } = await session(browser);
    await openChat(page);
    await ask(page, 'quiz me');
    await settled(page);
    await page.waitForSelector('.tool-pane .quiz-page', { timeout: 60000 });
    await page.waitForTimeout(800);
    const start = page.locator('.tool-pane .quiz-page button:has-text("Start")').first();
    if (await start.count()) await start.click();
    await page.waitForSelector('.tool-pane .quiz-question-card', { timeout: 60000 });
    await page.waitForFunction(() => /cleared/.test(document.querySelector('.tool-pane-progress')?.textContent || ''));
    expect(await page.locator('.tool-pane .quiz-progress .c-bar, .tool-pane .quiz-progress .c-meta:not(.quiz-repeat)').count() === 0, 'Quiz shows no counter of its own');
    expect(await page.evaluate(() => [...document.querySelectorAll('.tool-pane-head .tool-pane-btn svg')].every(svg => svg.getAttribute('width') === '20')), 'header icons are 20px');
    await ask(page, 'live learn for my exam');
    await page.waitForSelector('.tool-pane .learn-card', { timeout: 60000 });
    await page.waitForFunction(() => /Round 1/.test(document.querySelector('.tool-pane-progress')?.textContent || ''), null, { timeout: 15000 });
    expect(await page.locator('.tool-pane .learn-card > .c-bar').count() === 0 && !/Round \d/.test(await page.textContent('.tool-pane .learn-card-head')), 'Learn shows no counter of its own');
    await ask(page, 'practice please');
    await page.waitForSelector('.tool-pane .practice-problem-panel', { timeout: 60000 });
    const panel = await page.evaluate(() => { const c = getComputedStyle(document.querySelector('.tool-pane .practice-problem-panel')); return [c.backgroundColor, c.backgroundImage, c.paddingLeft, c.boxShadow].join(' | '); });
    expect(panel === 'rgba(0, 0, 0, 0) | none | 0px | none', 'Practice’s problem card has no second surface: ' + panel);
    await ask(page, 'plan my week');
    await page.waitForSelector('.tool-pane .week-stats', { timeout: 60000 });
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('.tool-pane .week-stats')).gridTemplateColumns.split(' ').length === 2), 'two stats to a row');
    await page.click('.tool-pane button[aria-label="Close Plan my week"]');
    await gone(page);
    await ask(page, 'revise it to add a summary');
    await page.waitForFunction(() => /notes are updated/.test(document.querySelector('.chat-home-thread')?.textContent || ''), null, { timeout: 30000 });
    expect((await page.locator('.tool-card-title').last().textContent()).trim() === 'Outline · Exam 3 review', 'the edited Outline is named: ' + await page.locator('.tool-card-title').last().textContent());
    state.tutor.active_guide_id = null;
    await context.close();
    // The rail's picker counts a guide's cards as cards.
    const second = await session(browser);
    second.state.tutor.active_guide_id = null;
    await openChat(second.page);
    await second.page.click('.c-rail a[aria-label="Flashcards"]');
    await settled(second.page);
    const meta = await second.page.locator('.tool-pane-picker-meta').first().textContent().catch(() => '');
    expect(/^\d+ cards?$/.test(meta.trim()), 'picker counts cards: ' + meta);
    expect(!problems.length && !second.problems.length, 'page errors: ' + [...problems, ...second.problems].join(' | '));
    await second.context.close();
  });

  for (const theme of ['light', 'dark']) {
    await check(`${theme}: the divider's grip reads at 3:1 or better and its target is 24px wide, on the pane's side`, async () => {
      const { context, page } = await session(browser, { theme });
      await openChat(page);
      await ask(page, 'quiz me');
      await settled(page);
      const ratio = await gripContrast(page);
      expect(ratio >= 3, `grip contrast ${ratio.toFixed(2)}:1`);
      const d = await box(page, '.tool-pane-divider');
      const hits = await page.evaluate(({ x, y, w, h }) => [x - 1, x + w + 11].map(px => document.elementFromPoint(px, y + h / 2)?.classList.contains('tool-pane-divider')), d);
      expect(!hits[0] && hits[1], 'the divider answers 12px into the pane and not over the chat: ' + hits);
      expect(Math.round(d.w) === 12, 'the gap stays 12px');
      await context.close();
    });
  }

  await check('reduced motion: the pane appears and goes with no movement or fade', async () => {
    const { context, page } = await session(browser, { reduced: true });
    await openChat(page);
    await ask(page, 'quiz me');
    await page.waitForSelector('.tool-pane-slot[data-phase="open"]');
    const transition = await page.evaluate(() => getComputedStyle(document.querySelector('.tool-pane')).transitionDuration);
    expect(/^0s(, 0s)*$/.test(transition), 'no transition: ' + transition);
    await page.keyboard.press('Escape');
    expect(await page.locator('.tool-pane-slot').count() === 0, 'gone at once');
    await context.close();
  });

  await check('dark theme: the pane opens and reads', async () => {
    const { context, page, problems } = await session(browser, { theme: 'dark' });
    await openChat(page);
    await ask(page, 'practice please');
    await settled(page);
    await page.click('.tool-pane .practice-head .c-btn--primary');
    await page.waitForFunction(() => /Problem 1 of 10/.test(document.querySelector('.tool-pane-progress')?.textContent || ''), null, { timeout: 15000 });
    await shot(page, 'practice-open-1440-dark');
    expect(!problems.length, 'page errors: ' + problems.join(' | '));
    await context.close();
  });

  await check('390x844: phones keep opening the tool page from the home chat, no pane', async () => {
    const { context, page } = await session(browser, { width: 390, height: 844 });
    await page.goto(BASE + '/home');
    await page.waitForSelector('.composer-box', { timeout: 60000 });
    await page.waitForTimeout(600);
    await ask(page, 'quiz me');
    await page.waitForURL(/\/quiz\//, { timeout: 60000 });
    expect(await page.locator('.tool-pane').count() === 0, 'no pane');
    await shot(page, 'phone-quiz');
    await context.close();
  });

  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
