// The app's one toast host in a real browser (feedback F3, web/components/ToastHost.js). The three things that failed
// review, each as a check, plus where the stack sits:
//   1. On the GUIDE PAGE an Undo is on screen and pressable for its whole window while a move message, the outline's
//      Undo and a failure arrive (a newer Undo takes the slot only with the became-final line naming the older).
//   2. A second move never silently replaces the first's Undo.
//   3. The sidebar's chat toast and a page's toast at once: one column, nothing over anything.
//   4. An Undo survives navigation: move on the guide page, go to Library, Undo is there and works.
//   5. The stack is clear of the composer, the tab bar, the tool rail and the Tutor bubble at 1440, 1100, 768, 390.
// Samples are taken in the page (a recorder every 100ms), and lists are read once aria-busy has settled, as T7's
// checks do. Run the app first:
//   npm run dev --prefix web -- -p 3105
//   BASE=http://localhost:3105 SHOTS=/some/dir node tests/qa/toast-host-check.cjs   (ONLY=regex runs some checks)
const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3105';
const SHOTS = process.env.SHOTS || '/private/tmp';
const FILM = 'f0000000-0000-4000-8000-000000000002';
const MGT = 'f0000000-0000-4000-8000-000000000001';
const SUPPLY = 'a0000000-0000-4000-8000-000000000001';
const CHAT = 'd0000000-0000-4000-8000-000000000001';
const UNDO = '.c-toast-host [data-toast="undo"]:not([data-leaving]) button';
const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };

async function check(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 3).join(' | ').slice(0, 600)}`); }
}

function seed(setup) {
  const state = createState(true);
  state.folders = [{ id: MGT, name: 'MGT 300 Operations' }, { id: FILM, name: 'FILM 201 Cinema' }];
  state.guides[0].title = 'Supply chains';
  state.guides[0].folder_id = MGT;
  state.guides[1].folder_id = MGT;
  state.guides[2].folder_id = null;
  state.chatsApi = 'full';
  const ago = minutes => new Date(Date.now() - minutes * 60000).toISOString();
  state.chats = [
    { id: CHAT, guide_id: null, class_id: null, title: 'Career portfolio outline', renamed: false, messages: [{ role: 'user', text: 'Career portfolio outline' }, { role: 'ai', text: 'Start with three projects.' }], created_at: ago(300), updated_at: ago(300) },
    { id: 'd0000000-0000-4000-8000-000000000002', guide_id: null, class_id: null, title: 'Thesis for the essay', renamed: false, messages: [{ role: 'user', text: 'Thesis for the essay' }], created_at: ago(900), updated_at: ago(900) },
  ];
  setup?.(state);
  return state;
}

async function session(browser, { width = 1440, height = 900, setup, theme = 'light', reduced = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  const state = seed(setup);
  await install(context, state);
  // The guide page's outline is written by a Next API route (not the backend the mock answers): it answers here.
  await context.route('**/api/guide-notes', route => route.fulfill({ json: { notes: '- A fresh outline\n- With two points' } }));
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, look]) => { localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('theme', look); }, [TOKEN, USER, theme]);
  return { context, page, state, problems };
}

const frames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
// A page with lists has them (aria-busy settled, no loader, the first fade done).
async function settled(page) {
  await page.waitForFunction(() => {
    const root = document.querySelector('.library, .cls-v2, .cls-page');
    if (root && root.getAttribute('aria-busy') === 'true') return false;
    if (document.querySelector('.c-loader-area')) return false;
    return !document.getAnimations().some(animation => animation.playState === 'running' && animation.animationName === 'c-reveal');
  }, null, { timeout: 30000 });
}
async function openAt(page, url, title) {
  await page.goto(BASE + url);
  await page.waitForSelector(`text=${title}`, { timeout: 60000 });
  await settled(page);
  await frames(page);
}
const openGuide = async page => { await page.goto(BASE + `/guide/${SUPPLY}`); await page.getByRole('button', { name: 'Guide actions' }).waitFor({ timeout: 60000 }); await settled(page); await frames(page); };
async function guideMove(page, className) {
  await page.getByRole('button', { name: 'Guide actions' }).click();
  await page.getByRole('menuitem', { name: /Move to class/ }).click();
  await page.getByRole('menuitem', { name: new RegExp(className) }).click();
}
async function rowMove(page, title, className) {
  await frames(page);
  await page.getByRole('button', { name: `More for ${title}` }).first().click();
  await page.getByRole('menuitem', { name: /Move to class/ }).click();
  await page.getByRole('menuitem', { name: new RegExp(className) }).click();
}
async function rowDelete(page, title) {
  await frames(page);
  await page.getByRole('button', { name: `More for ${title}` }).first().click();
  await page.getByRole('menuitem', { name: 'Delete' }).click({ timeout: 3000 });
}
const failMoves = state => { state.failRoute = (method, p) => (method === 'PATCH' && /\/move$/.test(p) ? { status: 503, json: { detail: 'upstream connect error' } } : undefined); };

// The recorder: every 100ms, the stack's lines, the live Undo's text and whether its button is on screen and on
// top at its centre (pressable), and how many toast columns there are.
const startRecorder = page => page.evaluate(() => {
  const t0 = performance.now();
  window.__log = [];
  window.__timer = setInterval(() => {
    const live = [...document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])')];
    const undo = live.find(item => item.dataset.toast === 'undo');
    const button = undo?.querySelector('button');
    let pressable = false;
    if (button) {
      const box = button.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      pressable = box.width > 0 && box.top >= 0 && box.bottom <= innerHeight && (hit === button || button.contains(hit));
    }
    window.__log.push({ at: Math.round(performance.now() - t0), lines: live.map(item => [item.dataset.toast, item.querySelector('span')?.textContent.trim()]), undo: undo ? undo.querySelector('span').textContent.trim() : '', pressable, hosts: document.querySelectorAll('.c-toast-host').length, loose: document.querySelectorAll('.c-toast:not(.c-toast-host > .c-toast)').length });
  }, 100);
});
const stopRecorder = page => page.evaluate(() => { clearInterval(window.__timer); return window.__log; });
const lines = page => page.evaluate(() => [...document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])')].map(item => [item.dataset.toast, item.querySelector('span')?.textContent.trim()]));
async function linesAre(page, want, timeout = 5000) {
  try { await page.waitForFunction(expected => JSON.stringify([...document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])')].map(item => [item.dataset.toast, item.querySelector('span')?.textContent.trim()])) === expected, JSON.stringify(want), { timeout }); }
  catch { throw new Error(`stack is ${JSON.stringify(await lines(page))}, wanted ${JSON.stringify(want)}`); }
}

// The stack holds these lines in this order (others may sit between them: nothing hides anything), the last one last.
async function linesInclude(page, want, timeout = 5000) {
  const test = expected => {
    const now = [...document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])')].map(item => [item.dataset.toast, item.querySelector('span')?.textContent.trim()]);
    let at = 0;
    for (const line of now) if (at < expected.length && line[0] === expected[at][0] && line[1] === expected[at][1]) at += 1;
    const last = expected.at(-1);
    return at === expected.length && now.at(-1)?.[0] === last[0] && now.at(-1)?.[1] === last[1];
  };
  try { await page.waitForFunction(test, want, { timeout }); }
  catch { throw new Error(`stack is ${JSON.stringify(await lines(page))}, wanted (in order, last last) ${JSON.stringify(want)}`); }
}

// What the samples must show between `from` and `to` (ms): one host, no toast outside it, and an Undo on screen
// and pressable in every sample; when the Undo's text changes, the line naming the one before is there with it.
function undoAlways(samples, from, to, { named = {} } = {}) {
  const span = samples.filter(sample => sample.at >= from && sample.at <= to);
  expect(span.length >= (to - from) / 100 * 0.6, `too few samples: ${span.length}`);
  for (const [index, sample] of span.entries()) {
    expect(sample.hosts === 1 && sample.loose === 0, `a toast outside the one host at ${sample.at}ms: ${JSON.stringify(sample)}`);
    expect(sample.undo && sample.pressable, `no pressable Undo at ${sample.at}ms: ${JSON.stringify(sample)}`);
    const before = span[index - 1];
    if (before && before.undo !== sample.undo) {
      const line = named[before.undo];
      expect(line && sample.lines.some(([kind, text]) => kind === 'note' && text.includes(line)), `the Undo "${before.undo}" was replaced at ${sample.at}ms without a line naming it: ${JSON.stringify(sample.lines)}`);
    }
  }
}

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--headless=new'] });

  // 1. The guide page: move (Undo), a plain move message, the outline's Undo, then a failure.
  for (const width of [1440, 390]) {
    await check(`guide page at ${width}px: an Undo is pressable all along while a move message, the outline's Undo and a failure arrive`, async () => {
      const { context, page, state, problems } = await session(browser, { width, height: width < 768 ? 844 : 900, setup: state => { state.sharedWith = { [SUPPLY]: 'MGT 300' }; } });
      await openGuide(page);
      await startRecorder(page);
      await guideMove(page, 'FILM 201');
      const moved = 'Supply chains added to FILM 201 Cinema. Now private.';
      await linesAre(page, [['undo', moved]]);
      // A plain move (it is private now): its message stacks above the Undo.
      await guideMove(page, 'MGT 300');
      await linesAre(page, [['note', 'Added to MGT 300 Operations'], ['undo', moved]]);
      // The outline is written again: its Undo takes the slot, and the line names the move as final.
      if (width >= 768) await page.getByRole('tab', { name: 'Outline' }).click().catch(() => {});
      await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
      await page.getByRole('button', { name: 'Regenerate outline' }).click();
      const outline = 'Supply chains outline regenerated';
      await linesInclude(page, [['note', 'Supply chains moved'], ['undo', outline]]);
      // A failure: above the line and the Undo, all at once.
      failMoves(state);
      await guideMove(page, 'FILM 201');
      const failure = "That guide wasn't moved: Classroom ran into a problem. Try again.";
      await linesInclude(page, [['problem', failure], ['note', 'Supply chains moved'], ['undo', outline]]);
      if (width === 1440 || width === 390) await page.screenshot({ path: path.join(SHOTS, `toast-host-guide-${width}.png`) });
      // The outline's Undo stays its whole window (8s here) under all of it, then Undo still works.
      const started = (await page.evaluate(text => window.__log.find(sample => sample.undo === text)?.at, outline)) || 0;
      await page.waitForFunction(at => window.__log.at(-1).at > at + 5200, started, { timeout: 9000 });
      const samples = await stopRecorder(page);
      const first = samples.find(sample => sample.undo).at;
      undoAlways(samples, first, started + 5000, { named: { [moved]: 'Supply chains moved' } });
      await page.click(UNDO);
      await page.waitForFunction(() => /Outline put back/.test(document.querySelector('.c-toast-host')?.textContent || ''), null, { timeout: 5000 });
      expect(state.calls.some(call => call === `PATCH /guides/${SUPPLY}`), `the outline was not put back: ${JSON.stringify(state.calls.slice(-5))}`);
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });
  }

  // 2. A second move never silently replaces the first's Undo.
  for (const width of [1440, 390]) {
    await check(`Library at ${width}px: a second move takes the first's Undo only with "… moved" above it; Undo brings back only the second`, async () => {
      const { context, page, state } = await session(browser, { width, height: width < 768 ? 844 : 900, setup: state => { state.sharedWith = { [SUPPLY]: 'MGT 300', [state.guides[1].id]: 'MGT 300' }; } });
      const second = state.guides[1].title;
      await openAt(page, '/library', 'Supply chains');
      await startRecorder(page);
      await rowMove(page, 'Supply chains', 'FILM 201');
      const first = 'Supply chains moved to FILM 201 Cinema. Now private.';
      await linesAre(page, [['undo', first]]);
      await rowMove(page, second, 'FILM 201');
      const next = `${second} moved to FILM 201 Cinema. Now private.`;
      await linesAre(page, [['note', 'Supply chains moved'], ['undo', next]]);
      const lineAt = Date.now();
      // 0.5s into the line a failure arrives (another guide's move fails); the Undo is pressed 0.8s after the second move.
      const third = state.guides[2];
      state.failRoute = (method, p) => (method === 'PATCH' && p === `/guides/${third.id}/move` ? { status: 503, json: { detail: 'upstream connect error' } } : undefined);
      await page.waitForTimeout(Math.max(0, 500 - (Date.now() - lineAt)));
      await rowMove(page, third.title, 'FILM 201');
      const failure = "That guide wasn't moved: Classroom ran into a problem. Try again.";
      await linesInclude(page, [['problem', failure], ['note', 'Supply chains moved'], ['undo', next]], 3000);
      await page.waitForTimeout(Math.max(0, 800 - (Date.now() - lineAt)));
      const samples = await stopRecorder(page);
      undoAlways(samples, samples.find(sample => sample.undo).at, samples.at(-1).at, { named: { [first]: 'Supply chains moved' } });
      // Every frame from now, in the page: is "Moved back…" there, and the line and the failure with it?
      await page.evaluate(() => {
        window.__back = []; const t0 = performance.now(); window.__backOn = true;
        const tick = () => {
          if (!window.__backOn) return;
          const now = [...document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])')].map(item => item.querySelector('span')?.textContent.trim());
          window.__back.push({ at: performance.now() - t0, back: now.includes('Moved back. Shared with MGT 300 again.'), line: now.includes('Supply chains moved'), failure: now.some(text => /wasn't moved/.test(text || '')) });
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      await page.click(UNDO);
      await page.waitForFunction(() => window.__back.some(sample => sample.back), null, { timeout: 5000 });
      // Its full time (toastMs: 2.5s for a short line) from when it first shows.
      await page.waitForFunction(() => { const from = window.__back.find(sample => sample.back).at; return window.__back.at(-1).at > from + 2400; }, null, { timeout: 8000 });
      const back = await page.evaluate(() => { window.__backOn = false; return window.__back; });
      const from = back.findIndex(sample => sample.back);
      const span = back.slice(from).filter(sample => sample.at <= back[from].at + 2400);
      const gaps = span.slice(1).map((sample, index) => sample.at - span[index].at);
      expect(span.every(sample => sample.back), `"Moved back…" was hidden at ${JSON.stringify(span.filter(sample => !sample.back).map(sample => Math.round(sample.at - back[from].at)).slice(0, 5))}ms`);
      expect(span.at(-1).at - back[from].at >= 2350 && Math.max(...gaps) < 250, `frames too far apart to prove it: ${Math.max(...gaps)}ms`);
      expect(back[from].line, 'the became-final line was gone when "Moved back…" came: it must show beside it');
      console.log(`     "Moved back…" shown in all ${span.length} frames over ${Math.round(span.at(-1).at - back[from].at)}ms; with the line: ${back[from].line}, with the failure: ${back[from].failure}`);
      for (let tries = 0; tries < 30 && !(state.guides[1].folder_id === MGT); tries += 1) await page.waitForTimeout(100);
      expect(state.guides[1].folder_id === MGT && state.sharedWith[state.guides[1].id] === 'MGT 300', 'the second guide is not back and shared');
      expect(state.guides[0].folder_id === FILM && !state.sharedWith[SUPPLY], 'the first move was undone too, or its share came back');
      await context.close();
    });
  }

  // 3. The sidebar's chat toast and a page's toasts at once.
  for (const width of [1440, 1100]) {
    await check(`Library at ${width}px: a page delete, then a chat deleted from the sidebar, then a page message: one column, the chat's Undo live, nothing overlaps`, async () => {
      const { context, page, state } = await session(browser, { width });
      await openAt(page, '/library', 'Supply chains');
      await page.waitForSelector('.c-side-chat-row', { timeout: 30000 });
      await rowDelete(page, 'Supply chains');
      await linesAre(page, [['undo', 'Supply chains deleted']]);
      // The chat delete, from the sidebar's ⋯ (keyboard, as chats-check does).
      await page.hover('.c-side-chat-row:nth-child(1)');
      await page.focus('.c-side-chat-row:nth-child(1) .c-side-chat-more');
      await page.keyboard.press('Enter');
      await page.waitForSelector('[role=menuitem]:has-text("Delete")');
      await page.click('[role=menuitem]:has-text("Delete")');
      const chatUndo = 'Career portfolio outline deleted';
      await linesAre(page, [['note', 'Supply chains deleted'], ['undo', chatUndo]]);
      expect(state.guides.every(guide => guide.id !== SUPPLY), 'the guide delete was not sent when the chat took the slot');
      // A page message: above both.
      await rowMove(page, state.guides[1].title, 'FILM 201');
      // Nothing hides anything: the line, the message and the chat's Undo, together.
      await linesInclude(page, [['note', 'Supply chains deleted'], ['note', 'Moved to FILM 201 Cinema'], ['undo', chatUndo]]);
      // Measured once the new line has risen in and the others have glided up to make room for it.
      await page.waitForFunction(() => [...document.querySelectorAll('.c-toast-host > .c-toast')].every(item => !item.getAnimations().some(animation => animation.playState === 'running')), null, { timeout: 4000 });
      const boxes = await page.evaluate(() => ({
        hosts: document.querySelectorAll('.c-toast-host').length,
        loose: document.querySelectorAll('.c-toast:not(.c-toast-host > .c-toast)').length,
        chat: Boolean(document.querySelector('.c-toast-host .c-chat-toast[data-toast="undo"]')),
        rects: [...document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])')].map(item => item.getBoundingClientRect().toJSON()),
      }));
      expect(boxes.hosts === 1 && boxes.loose === 0 && boxes.chat, `toasts: ${JSON.stringify(boxes)}`);
      for (let i = 1; i < boxes.rects.length; i += 1) expect(boxes.rects[i - 1].bottom <= boxes.rects[i].top + 0.5, `toasts overlap: ${JSON.stringify(boxes.rects)}`);
      if (width === 1440) await page.screenshot({ path: path.join(SHOTS, `toast-host-chat-${width}.png`) });
      await page.click(UNDO);
      await page.waitForFunction(() => [...document.querySelectorAll('.c-side-chat-row')].some(row => /Career portfolio/.test(row.textContent)), null, { timeout: 5000 });
      expect(!state.chats.find(chat => chat.id === CHAT).deleted_at, 'the chat was not restored on the server');
      await context.close();
    });
  }

  // 4. An Undo survives navigation.
  for (const width of [1440, 390]) {
    await check(`at ${width}px: move a shared guide on its guide page, go to Library: the Undo is still there, pressable, and works`, async () => {
      const { context, page, state, problems } = await session(browser, { width, height: width < 768 ? 844 : 900, setup: state => { state.sharedWith = { [SUPPLY]: 'MGT 300' }; } });
      await openGuide(page);
      await guideMove(page, 'FILM 201');
      const moved = 'Supply chains added to FILM 201 Cinema. Now private.';
      await linesAre(page, [['undo', moved]]);
      const startedAt = Date.now();
      // In-app navigation (the tab bar on a phone, the sidebar on a wide window).
      await page.locator(width < 768 ? '.c-tabbar a[href="/library"]' : '.c-side a[href="/library"]').first().click();
      await page.waitForURL(/\/library/, { timeout: 30000 });
      await page.waitForSelector('.library', { timeout: 30000 });
      await linesAre(page, [['undo', moved]], 3000);
      const pressable = await page.evaluate(sel => { const button = document.querySelector(sel); const box = button.getBoundingClientRect(); const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2); return hit === button || button.contains(hit); }, UNDO);
      expect(pressable, 'the Undo is covered on Library');
      expect(Date.now() - startedAt < 6000, 'navigation took the whole window');
      await page.click(UNDO);
      await page.waitForFunction(() => /Moved back\. Shared with MGT 300 again\./.test(document.querySelector('.c-toast-host')?.textContent || ''), null, { timeout: 5000 });
      expect(state.guides[0].folder_id === MGT && state.sharedWith[SUPPLY] === 'MGT 300', `not restored: folder ${state.guides[0].folder_id}, shared ${state.sharedWith[SUPPLY]}`);
      // Library shows it back in its class (it read its lists again after the Undo).
      await page.waitForFunction(() => [...document.querySelectorAll('.lib-group')].some(group => /MGT 300/.test(group.textContent) && /Supply chains/.test(group.textContent)), null, { timeout: 8000 }).catch(() => {});
      expect(!problems.length, `page errors: ${problems.join(' | ')}`);
      await context.close();
    });
  }

  // 5. Where the stack sits: clear of the composer, the tab bar, the tool rail and the Tutor bubble, in view.
  const SIZES = [[1440, 900], [1100, 800], [768, 1024], [390, 844]];
  const PAGES = [
    { name: 'Library', open: page => openAt(page, '/library', 'Supply chains'), make: async (page, state) => { await rowDelete(page, 'Supply chains'); failMoves(state); await rowMove(page, state.guides[1].title, 'FILM 201'); }, want: 2 },
    // Both class pages (today's under 768px): a shared guide's Now-private Undo, then a move that fails.
    { name: 'class page', open: page => openAt(page, `/folder/${MGT}`, 'Supply chains'), make: async (page, state) => { state.sharedWith = { [SUPPLY]: 'MGT 300' }; await rowMove(page, 'Supply chains', 'FILM 201'); await page.waitForSelector(UNDO); failMoves(state); await rowMove(page, state.guides[1].title, 'FILM 201'); }, want: 2 },
    { name: 'guide page', open: openGuide, make: async (page, state) => { state.sharedWith = { [SUPPLY]: 'MGT 300' }; await guideMove(page, 'FILM 201'); failMoves(state); await guideMove(page, 'MGT 300'); }, want: 2 },
    { name: 'chat home', open: async page => { await page.goto(BASE + '/home'); await page.waitForSelector('.chat-home', { timeout: 60000 }); await page.waitForTimeout(900); }, wide: true,
      make: async page => { await page.hover('.c-side-chat-row:nth-child(1)'); await page.focus('.c-side-chat-row:nth-child(1) .c-side-chat-more'); await page.keyboard.press('Enter'); await page.click('[role=menuitem]:has-text("Delete")'); }, want: 1 },
  ];
  for (const [width, height] of SIZES) {
    for (const spot of PAGES) {
      // The chat home's chats are in the sidebar, which is folded below 1100px (its composer is checked at 1440 and 1100).
      if (spot.wide && width < 1100) continue;
      await check(`${spot.name} at ${width}px: the stack is in view and clear of the composer, tab bar, tool rail and Tutor bubble`, async () => {
        const { context, page, state } = await session(browser, { width, height });
        await spot.open(page);
        await spot.make(page, state);
        await page.waitForFunction(want => document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])').length >= want, spot.want, { timeout: 6000 });
        // Measured once every rise has ended and the host has placed itself (it re-measures every 120ms).
        await page.waitForFunction(() => [...document.querySelectorAll('.c-toast-host > .c-toast')].every(item => !item.getAnimations().some(animation => animation.playState === 'running')), null, { timeout: 3000 });
        await page.waitForTimeout(300);
        const info = await page.evaluate(() => {
          const shown = element => { if (!element) return null; const style = getComputedStyle(element); if (style.display === 'none' || style.visibility === 'hidden') return null; const r = element.getBoundingClientRect(); return r.width && r.height && r.bottom > 0 && r.top < innerHeight ? r.toJSON() : null; };
          const all = selector => [...document.querySelectorAll(selector)].map(shown).filter(Boolean);
          return {
            toasts: [...document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])')].map(item => item.getBoundingClientRect().toJSON()),
            blocks: { tabbar: all('.c-tabbar'), composer: all('form.composer'), rail: all('.c-rail'), bubble: all('.c-tutor-bubble') },
            z: getComputedStyle(document.querySelector('.c-toast-host')).zIndex, vw: innerWidth, vh: innerHeight, scrollW: document.documentElement.scrollWidth,
          };
        });
        const overlap = (a, b) => a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
        expect(info.toasts.length >= spot.want, `toasts: ${JSON.stringify(info.toasts)}`);
        expect(info.scrollW <= info.vw, `the page scrolls sideways: ${info.scrollW} > ${info.vw}`);
        expect(Number(info.z) >= 2200, `z-index ${info.z}`);
        for (const [index, toast] of info.toasts.entries()) {
          expect(toast.left >= 0 && toast.right <= info.vw && toast.top >= 0 && toast.bottom <= info.vh, `a toast is out of view: ${JSON.stringify(toast)}`);
          for (const [kind, rects] of Object.entries(info.blocks)) for (const rect of rects) expect(!overlap(toast, rect), `a toast covers the ${kind}: ${JSON.stringify([toast, rect])}`);
          if (index) expect(info.toasts[index - 1].bottom <= toast.top + 0.5, 'the toasts overlap each other');
        }
        if (width === 1440 || width === 390) await page.screenshot({ path: path.join(SHOTS, `toast-host-${spot.name.replace(/\s+/g, '-')}-${width}.png`) });
        await context.close();
      });
    }
  }

  // ---- F3 r4 (Jude's three must-fix points, and the review's other findings) ----
  const SPARES = 14;
  const spareId = index => `a0000000-0000-4000-8000-0000000001${String(index).padStart(2, '0')}`;
  const CLASS_CHAT = 'd0000000-0000-4000-8000-000000000003';
  const withSpares = extra => state => {
    for (let index = 0; index < SPARES; index += 1) state.guides.push({ ...state.guides[2], id: spareId(index), title: `Spare guide ${index}`, folder_id: null });
    state.chats.push({ id: CLASS_CHAT, guide_id: null, class_id: MGT, title: 'Exam two review', renamed: false, messages: [{ role: 'user', text: 'Exam two review' }, { role: 'ai', text: 'Start with chapter four.' }], created_at: new Date(Date.now() - 600000).toISOString(), updated_at: new Date(Date.now() - 600000).toISOString() });
    extra?.(state);
  };
  const push = (page, href) => page.evaluate(to => window.next.router.push(to), href);
  const toastsStill = page => page.waitForFunction(() => [...document.querySelectorAll('.c-toast-host > .c-toast')].every(item => !item.getAnimations().some(animation => animation.playState === 'running')), null, { timeout: 4000 }).catch(() => {});

  // M1. No toast covers the Tutor's disclaimer at any width, on the chat home, a chat and the class page's chat
  // view, measured while the Undo is still showing.
  const DISCLAIMER_WIDTHS = [320, 375, 390, 430, 600, 767, 768, 1024, 1099, 1100, 1280, 1440, 1680, 1920];
  // Under 768px a chat opens on the Tutor page and a class on its phone page (no chat view, no disclaimer there): the
  // check still measures every disclaimer drawn, and asks for one wherever the chat view shows.
  const CHAT_PAGES = [['home', '/home', '.chat-home', () => true], ['a chat', `/chat/${CHAT}`, '.chat-home.is-chat, .tutor-page', width => width >= 768], ["the class page's chat", `/folder/${MGT}?chat=${CLASS_CHAT}`, '.cls-chat, .cls-page', width => width >= 768]];
  await check(`the Tutor's disclaimer is never under a toast: ${DISCLAIMER_WIDTHS.length} widths from 320 to 1920, on the chat home, a chat and the class page's chat, with the Undo showing`, async () => {
    const report = [];
    const bad = [];
    for (const width of DISCLAIMER_WIDTHS) {
      const height = width < 768 ? 800 : 900;
      const { context, page } = await session(browser, { width, height, setup: withSpares() });
      await openAt(page, '/library', 'Spare guide 0');
      let spare = 0;
      for (const [name, href, ready, wantsNote] of CHAT_PAGES) {
        let measured = null;
        for (let tries = 0; tries < 3 && !measured?.undo; tries += 1) {
          if (!/\/library/.test(page.url())) { await push(page, '/library'); await page.waitForSelector('text=Spare guide', { timeout: 30000 }); await settled(page); }
          await rowDelete(page, `Spare guide ${spare++}`);
          await page.waitForSelector(UNDO, { timeout: 5000 });
          await push(page, href);
          await page.waitForSelector(ready, { timeout: 30000 });
          await page.waitForTimeout(300);
          await toastsStill(page);
          await page.waitForTimeout(250); // the host re-measures every 120ms
          measured = await page.evaluate(() => {
            const notes = [...document.querySelectorAll('.chat-home-note, [data-toast-clear]')].filter(note => note.getClientRects().length && getComputedStyle(note).visibility !== 'hidden').map(note => note.getBoundingClientRect());
            const toasts = [...document.querySelectorAll('.c-toast-host > .c-toast')].map(item => item.getBoundingClientRect());
            const overlaps = [];
            for (const toast of toasts) for (const note of notes) {
              const w = Math.min(toast.right, note.right) - Math.max(toast.left, note.left);
              const h = Math.min(toast.bottom, note.bottom) - Math.max(toast.top, note.top);
              if (w > 0.5 && h > 0.5) overlaps.push([Math.round(w), Math.round(h)]);
            }
            return { undo: Boolean(document.querySelector('.c-toast-host [data-toast="undo"]:not([data-leaving])')), toasts: toasts.length, notes: notes.length, overlaps, url: location.pathname };
          });
        }
        report.push(`${width} ${name} (${measured.url}): notes ${measured.notes}, toasts ${measured.toasts}, undo ${measured.undo}, overlap ${JSON.stringify(measured.overlaps)}`);
        if (!measured.undo || measured.overlaps.length || (wantsNote(width) && !measured.notes)) bad.push(`${width} ${name}: ${JSON.stringify(measured)}`);
        if ([320, 390, 1100, 1440].includes(width)) await page.screenshot({ path: path.join(SHOTS, `toast-host-disclaimer-${name.replace(/\W+/g, '-')}-${width}.png`) });
      }
      await context.close();
    }
    console.log('     ' + report.join('\n     '));
    expect(!bad.length, `the disclaimer was covered, missing, or measured without the Undo: ${bad.join(' | ')}`);
  });

  // M3. Nothing jumps. Each frame (timestamps taken in the page) every toast's drawn top: between frames no toast
  // moves more than 4px (per 16.7ms frame) while a menu opens and closes, a message arrives, a toast leaves, and the
  // became-final line leaves. A toast's own first 300ms (its rise in) is not a move.
  for (const width of [1440, 390]) {
    await check(`Library at ${width}px: no toast jumps (over 4px in one frame) when a menu opens or closes, a message arrives, a toast leaves, or the line leaves`, async () => {
      const { context, page } = await session(browser, { width, height: width < 768 ? 844 : 900, setup: withSpares() });
      await openAt(page, '/library', 'Spare guide 0');
      await page.evaluate(() => {
        window.__frames = []; window.__framesOn = true; const t0 = performance.now(); let label = 'start';
        window.__label = value => { label = value; };
        const tick = () => {
          if (!window.__framesOn) return;
          window.__frames.push({ at: performance.now() - t0, label, menu: Boolean(document.querySelector('.c-menu.is-floating')), host: document.querySelector('.c-toast-host')?.getAttribute('style'), items: [...document.querySelectorAll('.c-toast-host > .c-toast')].map(item => ({ id: item.dataset.toastId, leaving: Boolean(item.dataset.leaving), top: item.getBoundingClientRect().top, bottom: item.getBoundingClientRect().bottom, left: item.getBoundingClientRect().left, right: item.getBoundingClientRect().right, op: Number(getComputedStyle(item).opacity), off: item.offsetTop, tr: getComputedStyle(item).translate, tf: getComputedStyle(item).transform, text: item.querySelector('span')?.textContent.trim().slice(0, 24) })) });
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      const label = value => page.evaluate(v => window.__label(v), value);
      await label('delete');
      await rowDelete(page, 'Spare guide 0');
      await page.waitForSelector(UNDO);
      await page.waitForTimeout(400);
      await label('menu opens and closes');
      await page.getByRole('button', { name: 'More for Spare guide 8' }).first().click();
      await page.waitForTimeout(700);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(500);
      await label('a message arrives');
      await rowMove(page, 'Spare guide 5', 'FILM 201');
      await page.waitForTimeout(700);
      await label('a second delete: the line arrives');
      await rowDelete(page, 'Spare guide 1');
      await page.waitForTimeout(700);
      await label('Undo pressed: a toast leaves');
      await page.click(UNDO);
      await page.waitForTimeout(1500);
      await label('the message and the line leave');
      await page.waitForFunction(() => !document.querySelector('.c-toast-host > .c-toast'), null, { timeout: 9000 })
        .catch(async () => { throw new Error(`toasts left: ${JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.c-toast-host > .c-toast')].map(item => [item.dataset.toast, item.dataset.leaving || '', item.textContent.trim()])))}`); });
      await page.waitForTimeout(500);
      const record = await page.evaluate(() => { window.__framesOn = false; return window.__frames; });
      const born = {};
      const jumps = [];
      let worst = { dy: 0 };
      for (let index = 1; index < record.length; index += 1) {
        const frame = record[index];
        const before = record[index - 1];
        const dt = frame.at - before.at;
        for (const item of frame.items) {
          born[item.id] ??= frame.at;
          const was = before.items.find(other => other.id === item.id);
          if (!was || frame.at - born[item.id] < 300) continue;
          const dy = Math.abs(item.top - was.top);
          const limit = 4 * Math.max(1, dt / 16.7);
          if (dy > worst.dy) worst = { dy: Math.round(dy * 10) / 10, dt: Math.round(dt), during: frame.label, text: item.text };
          if (dy > limit) jumps.push({ during: frame.label, text: item.text, dy: Math.round(dy), dt: Math.round(dt), menu: frame.menu });
          if (dy > limit && process.env.DEBUG_JUMPS && jumps.length === 1) console.log('     ' + JSON.stringify(record.slice(Math.max(0, index - 2), index + 2)));
        }
      }
      const frameTimes = record.slice(1).map((frame, index) => frame.at - record[index].at).sort((a, b) => a - b);
      console.log(`     ${record.length} frames, median ${Math.round(frameTimes[frameTimes.length >> 1])}ms; largest move between two frames ${JSON.stringify(worst)}`);
      expect(!jumps.length, `jumps: ${JSON.stringify(jumps.slice(0, 6))}`);
      // In no frame does one drawn toast cover another, arriving, gliding or leaving (one at 10% opacity or less is gone).
      const overlaps = [];
      for (const frame of record) {
        const shown = frame.items.filter(item => item.op > 0.1);
        for (let a = 0; a < shown.length; a += 1) for (let b = a + 1; b < shown.length; b += 1) {
          const one = shown[a]; const two = shown[b];
          const high = Math.min(one.bottom, two.bottom) - Math.max(one.top, two.top);
          const wide = Math.min(one.right, two.right) - Math.max(one.left, two.left);
          if (high > 1 && wide > 1) overlaps.push({ at: Math.round(frame.at), during: frame.label, a: one.text, b: two.text, px: Math.round(high), ops: [one.op, two.op].map(v => Math.round(v * 100) / 100) });
        }
      }
      console.log(`     frames with two toasts overlapping: ${new Set(overlaps.map(o => o.at)).size}${overlaps.length ? ' ' + JSON.stringify(overlaps.slice(0, 3)) : ''}`);
      expect(!overlaps.length, `overlaps: ${JSON.stringify(overlaps.slice(0, 6))}`);
      // The stack did not move for the menu at all.
      const menuFrames = record.filter(frame => frame.label === 'menu opens and closes');
      const tops = menuFrames.flatMap(frame => frame.items.filter(item => !item.leaving).map(item => Math.round(item.top)));
      expect(new Set(tops).size <= 1, `the stack moved for a menu: ${JSON.stringify([...new Set(tops)])}`);
      await context.close();
    });
  }

  // M3 (menus): a menu opened over the stack's area opens clear of it, or above it; its items are never under a toast.
  for (const width of [390, 1440]) {
    await check(`at ${width}px a row menu near the stack opens clear of it (or over it), never under it, and the stack stays put`, async () => {
      const { context, page } = await session(browser, { width, height: width < 768 ? 844 : 900, setup: withSpares() });
      await openAt(page, '/library', 'Spare guide 0');
      await rowDelete(page, 'Spare guide 0');
      await page.waitForSelector(UNDO);
      await toastsStill(page);
      const before = await page.evaluate(() => document.querySelector('.c-toast-host > .c-toast').getBoundingClientRect().top);
      // The row whose ⋯ is nearest the stack (above it).
      const name = await page.evaluate(() => {
        const stack = document.querySelector('.c-toast-host > .c-toast').getBoundingClientRect();
        const buttons = [...document.querySelectorAll('.library [aria-label^="More for Spare guide"]')].map(button => ({ label: button.getAttribute('aria-label'), box: button.getBoundingClientRect() })).filter(entry => entry.box.bottom < stack.top && entry.box.top > 0);
        return buttons.sort((a, b) => b.box.bottom - a.box.bottom)[0]?.label;
      });
      expect(name, 'no row above the stack');
      await page.getByRole('button', { name }).first().click();
      await page.waitForSelector('.c-menu.is-floating [role=menuitem]');
      await page.waitForTimeout(300);
      const info = await page.evaluate(() => {
        const items = [...document.querySelectorAll('.c-menu.is-floating [role=menuitem]')].map(item => { const box = item.getBoundingClientRect(); const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2); return { text: item.textContent.trim(), onTop: hit === item || item.contains(hit) }; });
        return { items, top: document.querySelector('.c-toast-host > .c-toast').getBoundingClientRect().top };
      });
      expect(info.items.every(item => item.onTop), `a menu item is covered: ${JSON.stringify(info.items)}`);
      expect(Math.abs(info.top - before) < 1, `the stack moved ${info.top - before}px for the menu`);
      await page.screenshot({ path: path.join(SHOTS, `toast-host-menu-${width}.png`) });
      await context.close();
    });
  }

  // M4. With a tool pane open beside the chat (T6), the stack stays in the chat column: never across the divider.
  await check('1440px with the outline pane open beside the chat: the stack stays left of the pane', async () => {
    const LIVE = 'd0000000-0000-4000-8000-000000000090';
    const { context, page } = await session(browser, { setup: state => {
      state.sharedWith = { [SUPPLY]: 'MGT 300' };
      state.chats = []; state.tutor.messages = [{ role: 'user', text: 'hi' }, { role: 'ai', text: 'Hello.' }]; state.tutor.updated_at = new Date().toISOString(); state.tutor.active_guide_id = SUPPLY; state.tutor.conversation_version = 4;
      state.liveId = LIVE; state.live = { class_id: MGT, created_at: new Date().toISOString() };
      state.chatReply = () => ({ answer: 'Opening Supply chains.', action: 'navigate', link: { href: `/guide/${SUPPLY}`, label: 'Supply chains' }, pane: { tool: 'outline', guide_id: SUPPLY, title: 'Supply chains', class_id: MGT } });
    } });
    await page.evaluate(() => localStorage.removeItem('cordiaPaneWidth'));
    await page.goto(BASE + '/chat/' + LIVE);
    await page.waitForSelector('.chat-home.is-chat .composer-box', { timeout: 60000 });
    await page.waitForTimeout(800);
    const box = page.locator('.composer-box');
    await box.click(); await box.fill('open the outline'); await box.press('Enter');
    await page.waitForFunction(() => document.querySelector('.tool-pane-slot.is-split')?.dataset.phase === 'open', null, { timeout: 20000 });
    await page.waitForTimeout(800);
    await page.locator('.tool-pane').getByRole('button', { name: 'Guide actions' }).first().click();
    await page.getByRole('menuitem', { name: /Move to class/ }).click();
    await page.getByRole('menuitem', { name: /FILM 201/ }).click();
    await page.waitForSelector(UNDO, { timeout: 5000 });
    await toastsStill(page);
    await page.waitForTimeout(300);
    const info = await page.evaluate(() => ({ pane: document.querySelector('.tool-pane-slot.is-split').getBoundingClientRect().left, toasts: [...document.querySelectorAll('.c-toast-host > .c-toast')].map(item => item.getBoundingClientRect().toJSON()) }));
    await page.screenshot({ path: path.join(SHOTS, 'toast-host-pane-1440.png') });
    expect(info.toasts.length && info.toasts.every(toast => toast.right <= info.pane + 0.5), `a toast crosses the divider at ${Math.round(info.pane)}: ${JSON.stringify(info.toasts.map(toast => [Math.round(toast.left), Math.round(toast.right)]))}`);
    await context.close();
  });

  // M5. A move made from the keyboard puts focus on its Undo; one made with the mouse leaves focus alone.
  for (const [where, url, title] of [['Library', '/library', 'Supply chains'], ['the class page', `/folder/${MGT}`, 'Supply chains']]) {
    await check(`${where}: a keyboard "Now private" move focuses its Undo (no Tabs needed); a mouse move does not take focus`, async () => {
      const { context, page, state } = await session(browser, { setup: state => { state.sharedWith = { [SUPPLY]: 'MGT 300', [state.guides[1].id]: 'MGT 300' }; } });
      await openAt(page, url, title);
      await page.getByRole('button', { name: `More for ${title}` }).first().focus();
      await page.keyboard.press('Enter');
      await page.waitForSelector('.c-menu.is-floating [role=menuitem]', { timeout: 3000 })
        .catch(async () => { throw new Error(`no menu; focus on ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 160))}, url ${page.url()}`); });
      await page.getByRole('menuitem', { name: /Move to class/ }).focus();
      await page.keyboard.press('Enter');
      await page.getByRole('menuitem', { name: /FILM 201/ }).focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => Boolean(document.activeElement?.closest('.c-toast-host [data-toast="undo"]')), null, { timeout: 3000 })
        .catch(async () => { throw new Error(`focus is on ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120))}`); });
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => /Moved back/.test(document.querySelector('.c-toast-host')?.textContent || ''), null, { timeout: 5000 });
      // When the Undo left with focus on it, focus went somewhere on the page (not the window's top).
      await page.waitForTimeout(300);
      const after = await page.evaluate(() => ({ tag: document.activeElement?.tagName, inMain: Boolean(document.activeElement?.closest('#classroom-main')) || document.activeElement?.id === 'classroom-main' }));
      expect(after.inMain, `after Undo focus is on ${JSON.stringify(after)}`);
      // The mouse: focus stays where the click left it, not on the Undo.
      await rowMove(page, state.guides[1].title, 'FILM 201');
      await page.waitForSelector(UNDO);
      await page.waitForTimeout(300);
      expect(!(await page.evaluate(() => Boolean(document.activeElement?.closest('.c-toast-host')))), 'a mouse move took focus to the Undo');
      await context.close();
    });
  }

  // M6. One polite live region and one alert region, always in the page; a line is cleared when its toast leaves, and
  // the same message again is said again.
  await check('live regions: a polite status and an alert region are always present; the same message twice is said twice', async () => {
    const { context, page } = await session(browser, { setup: withSpares() });
    await openAt(page, '/library', 'Spare guide 0');
    const regions = await page.evaluate(() => ['status', 'alert'].map(role => { const region = document.querySelector(`[data-toast-said][role="${role}"]`); return region ? { live: region.getAttribute('aria-live'), display: getComputedStyle(region).display, text: region.textContent } : null; }));
    expect(regions[0]?.live === 'polite' && regions[0].display !== 'none' && regions[1]?.live === 'assertive' && regions[1].display !== 'none', `regions ${JSON.stringify(regions)}`);
    await page.evaluate(() => {
      window.__said = [];
      const region = document.querySelector('[data-toast-said="polite"]');
      new MutationObserver(() => window.__said.push(region.textContent)).observe(region, { childList: true, characterData: true, subtree: true });
    });
    await rowMove(page, 'Spare guide 3', 'FILM 201');
    await page.waitForFunction(() => window.__said.includes('Moved to FILM 201 Cinema'), null, { timeout: 4000 });
    // The same words again while the first still shows: emptied for a moment, then said again.
    await rowMove(page, 'Spare guide 4', 'FILM 201');
    await page.waitForFunction(() => window.__said.filter(text => text === 'Moved to FILM 201 Cinema').length >= 2, null, { timeout: 4000 })
      .catch(async () => { throw new Error(`said: ${JSON.stringify(await page.evaluate(() => window.__said))}`); });
    // When it leaves, the region is emptied.
    await page.waitForFunction(() => !document.querySelector('.c-toast-host > .c-toast') && document.querySelector('[data-toast-said="polite"]').textContent === '', null, { timeout: 6000 });
    await context.close();
  });

  // M7. A guide deleted in Library, then the class page opened in the app before the delete went: it never shows
  // the guide again, not even for a frame, when the delete commits.
  await check('a guide deleted in Library never shows again on the class page opened before the delete went', async () => {
    const { context, page } = await session(browser);
    await openAt(page, '/library', 'Supply chains');
    await rowDelete(page, 'Supply chains');
    await page.waitForSelector(UNDO);
    await push(page, `/folder/${MGT}`);
    await page.waitForSelector('.cls-v2, .cls-page', { timeout: 30000 });
    await page.evaluate(() => {
      window.__seen = []; window.__seenOn = true; const t0 = performance.now();
      const tick = () => { if (!window.__seenOn) return; if ([...document.querySelectorAll('[data-row]')].some(row => /Supply chains/.test(row.textContent))) window.__seen.push(Math.round(performance.now() - t0)); requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    });
    await page.waitForFunction(() => !document.querySelector('.c-toast-host [data-toast="undo"]:not([data-leaving])'), null, { timeout: 9000 });
    await page.waitForTimeout(1500);
    const seen = await page.evaluate(() => { window.__seenOn = false; return window.__seen; });
    expect(!seen.length, `Supply chains showed on the class page in ${seen.length} frames (first at ${seen[0]}ms)`);
    await context.close();
  });

  // Keyboard only: focus goes to Undo, Enter restores, Escape leaves the toast for the page, Tab order stays in the stack.
  await check('keyboard only (Library): Delete focuses Undo, Escape goes to the page, Tab comes back to Undo, Enter restores the row', async () => {
    const { context, page, state } = await session(browser);
    await openAt(page, '/library', 'Supply chains');
    await page.getByRole('button', { name: 'More for Supply chains' }).first().focus();
    await page.keyboard.press('Enter');
    await page.getByRole('menuitem', { name: 'Delete' }).focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => Boolean(document.activeElement?.closest('.c-toast-host [data-toast="undo"]')), null, { timeout: 3000 });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement?.id === 'classroom-main', null, { timeout: 2000 });
    expect(await page.$(UNDO), 'Escape removed the Undo');
    await page.focus(UNDO);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.library [data-row^="guide:a0000000-0000-4000-8000-000000000001"]', { timeout: 5000 });
    await page.waitForFunction(() => document.activeElement?.closest('[data-row]')?.dataset.row === 'guide:a0000000-0000-4000-8000-000000000001', null, { timeout: 3000 });
    expect(state.guides.some(guide => guide.id === SUPPLY), 'the guide was deleted');
    await context.close();
  });

  // Contrast of the toast's text and its Undo, light and dark, and no motion with reduced motion.
  for (const theme of ['light', 'dark']) {
    await check(`contrast in ${theme}: toast text and Undo at least 4.5:1 on the toast`, async () => {
      const { context, page } = await session(browser, { theme });
      await openAt(page, '/library', 'Supply chains');
      await rowDelete(page, 'Supply chains');
      await page.waitForSelector(UNDO);
      await page.waitForTimeout(400);
      const ratios = await page.evaluate(() => {
        const parse = value => { const m = value.match(/rgba?\(([^)]+)\)/); const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r, g, b, a }; };
        const lum = ({ r, g, b }) => { const f = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
        const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
        const toast = document.querySelector('.c-toast-host [data-toast="undo"]');
        // The toast is near-solid glass over the page: its colour is the raised surface it is painted with.
        const bg = getComputedStyle(document.documentElement).getPropertyValue('--surface-raised').trim();
        const probe = document.createElement('div'); probe.style.color = bg; document.body.append(probe); const surface = parse(getComputedStyle(probe).color); probe.remove();
        return { text: ratio(parse(getComputedStyle(toast.querySelector('span')).color), surface), undo: ratio(parse(getComputedStyle(toast.querySelector('button')).color), surface) };
      });
      expect(ratios.text >= 4.5 && ratios.undo >= 4.5, `contrast ${JSON.stringify(ratios)}`);
      console.log(`     ${theme}: text ${ratios.text.toFixed(2)}:1, Undo ${ratios.undo.toFixed(2)}:1`);
      await context.close();
    });
  }
  await check('reduced motion: toasts appear and leave with no animation', async () => {
    const { context, page } = await session(browser, { reduced: true });
    await openAt(page, '/library', 'Supply chains');
    await rowDelete(page, 'Supply chains');
    await page.waitForSelector(UNDO);
    const running = await page.evaluate(() => [...document.querySelectorAll('.c-toast-host > .c-toast')].flatMap(item => item.getAnimations()).length);
    expect(running === 0, `${running} animations on the toasts`);
    await page.click(UNDO);
    await page.waitForTimeout(40);
    expect(!(await page.$('.c-toast-host [data-leaving]')), 'a toast lingers to animate out');
    await context.close();
  });

  await browser.close();
  const failed = results.filter(result => !result).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main().catch(error => { console.error(error); process.exit(1); });
