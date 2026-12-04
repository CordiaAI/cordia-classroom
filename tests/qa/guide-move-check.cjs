// Moving and deleting guides in a real browser against a local dev server and the mock API (feedback F3).
// Every move from the class page crashed (its handler was named moveGuide and called itself), so the
// first check clicks it through. Run the app on the port first:
//   npm run dev --prefix web -- -p 3125
//   BASE=http://localhost:3125 CHROME=/path/to/chrome node tests/qa/guide-move-check.cjs   (ONLY=regex runs some checks)
// The first visit to a page in `next dev` compiles it, so the waits below are generous.
const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3125';
const FILM = 'f0000000-0000-4000-8000-000000000002';
const MGT = 'f0000000-0000-4000-8000-000000000001';
const SUPPLY = 'a0000000-0000-4000-8000-000000000001';
// The class page checks here are for today's page (components/ClassPageLegacy.js), which shows under
// 768px with the new shell on; the new shell's class page is checked in tests/qa/class-page-check.cjs.
const LEGACY = 760;
const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };

async function check(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 3).join(' | ').slice(0, 500)}`); }
}

function seed(setup) {
  const state = createState(true);
  state.folders = [{ id: MGT, name: 'MGT 300 Operations' }, { id: FILM, name: 'FILM 201 Cinema' }];
  state.guides[0].title = 'Supply chains';
  state.guides[0].folder_id = MGT;
  state.guides[1].folder_id = null;
  state.guides[2].folder_id = null;
  setup?.(state);
  return state;
}

async function session(browser, { width = 1440, height = 900, setup } = {}) {
  const context = await browser.newContext({ viewport: { width, height } });
  const state = seed(setup);
  await install(context, state);
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user]) => { localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('theme', 'light'); }, [TOKEN, USER]);
  return { context, page, state, problems };
}

// The page has its lists: no read of them is out (the page root says aria-busy while one is), no page loader, and
// the first paint's fade has ended. Menus are opened only after this: a real signal, not a fixed wait.
async function settled(page) {
  await page.waitForFunction(() => {
    const root = document.querySelector('.library, .cls-v2, .cls-page');
    if (!root || root.getAttribute('aria-busy') === 'true' || document.querySelector('.c-loader-area')) return false;
    return !document.getAnimations().some(animation => animation.playState === 'running' && animation.animationName === 'c-reveal');
  }, null, { timeout: 30000 });
}
// Open a page and wait for `title` to show and the lists to settle.
async function openAt(page, url, title) {
  await page.goto(BASE + url);
  await page.waitForSelector(`text=${title}`, { timeout: 60000 });
  await settled(page);
}

// A recorder in the page: every 200ms, the stack, whether Undo is on screen and on top, and whether a menu is open.
// It samples the page itself, so a slow round trip to the test doesn't leave a gap.
const startRecorder = page => page.evaluate(() => {
  const t0 = performance.now();
  window.__stackLog = [];
  window.__stackTimer = setInterval(() => {
    const button = document.querySelector('.c-toast-host [data-toast="undo"]:not([data-leaving]) button');
    let undo = false;
    if (button) { const box = button.getBoundingClientRect(); const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2); undo = box.width > 0 && box.top >= 0 && box.bottom <= innerHeight && (hit === button || button.contains(hit)) && Number(getComputedStyle(button.closest('.c-toast')).opacity) >= 0.5; }
    window.__stackLog.push({ at: Math.round(performance.now() - t0), lines: [...document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])')].map(item => [item.dataset.toast, item.querySelector('span')?.textContent.trim()]), undo, menu: Boolean(document.querySelector('.c-menu.is-floating')) });
  }, 200);
});
const stopRecorder = page => page.evaluate(() => { clearInterval(window.__stackTimer); return window.__stackLog; });

const toastText = page => page.evaluate(() => [...document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])')].map(element => element.textContent.replace(/\s+/g, ' ').trim()).join(' | '));
const moves = state => state.calls.filter(call => /^PATCH \/guides\/[^/]+\/move$/.test(call));

// The app moves focus two frames after an action (to Undo, or the next row): let that land before the next step.
const afterFocusMoves = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));

// A row's ⋯ that sits under the toast stack (fixed at the window's bottom) is scrolled up clear of it first, as a
// student would scroll: the stack covers whatever page content is behind it, never another toast.
async function clearOfToasts(page, title) {
  await page.evaluate(label => {
    const button = document.querySelector(`[aria-label="${CSS.escape(label)}"]`);
    const toasts = [...document.querySelectorAll('.c-toast-host > .c-toast')].map(item => item.getBoundingClientRect());
    if (!button || !toasts.length) return;
    const box = button.getBoundingClientRect();
    const top = Math.min(...toasts.map(rect => rect.top));
    if (box.bottom > top - 8) window.scrollBy(0, box.bottom - top + 24);
  }, `More for ${title}`);
}

// Open a row's ⋯ menu, then Move to class, then pick the class by its name.
async function moveFromMenu(page, title, className) {
  await afterFocusMoves(page);
  await clearOfToasts(page, title);
  await page.getByRole('button', { name: `More for ${title}` }).first().click();
  await page.getByRole('menuitem', { name: /Move to class/ }).click();
  await page.getByRole('menuitem', { name: new RegExp(className) }).click();
}

// Delete a row from its ⋯ menu. One try: a menu that closes by itself is a defect to see, not to retry past.
async function deleteFromMenu(page, title) {
  await afterFocusMoves(page);
  await clearOfToasts(page, title);
  await page.getByRole('button', { name: `More for ${title}` }).first().click();
  await page.getByRole('menuitem', { name: 'Delete' }).click({ timeout: 3000 });
}

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--headless=new'] });

  await check('class page: moving a guide sends the PATCH, says Moved to, and the row is in its new class', async () => {
    const { context, page, state, problems } = await session(browser, { width: LEGACY });
    await openAt(page, `/folder/${MGT}`, 'Supply chains');
    await moveFromMenu(page, 'Supply chains', 'FILM 201 Cinema');
    await page.waitForFunction(() => document.querySelector('.c-toast'), null, { timeout: 5000 });
    expect(moves(state).length === 1, `moves sent: ${JSON.stringify(moves(state))}`);
    expect(/Moved to FILM 201 Cinema/.test(await toastText(page)), `toast: ${await toastText(page)}`);
    expect(state.guides[0].folder_id === FILM, `guide is in ${state.guides[0].folder_id}`);
    expect((await page.locator('.folder-row-title', { hasText: 'Supply chains' }).count()) === 0, 'the row is still on the old class page');
    await page.goto(BASE + `/folder/${FILM}`);
    await page.locator('.folder-row-title', { hasText: 'Supply chains' }).waitFor({ timeout: 30000 });
    expect(!problems.length, `page errors: ${problems.join(' | ')}`);
    await context.close();
  });

  await check('class page: a move that fails says what did not happen and why', async () => {
    const { context, page, state } = await session(browser, { width: LEGACY, setup: state => { state.failRoute = (method, p) => (/\/move$/.test(p) ? { status: 503, json: { detail: 'upstream connect error' } } : undefined); } });
    await openAt(page, `/folder/${MGT}`, 'Supply chains');
    await moveFromMenu(page, 'Supply chains', 'FILM 201 Cinema');
    await page.waitForFunction(() => document.querySelector('.c-toast'), null, { timeout: 5000 });
    const text = await toastText(page);
    expect(text === "That guide wasn't moved: Classroom ran into a problem. Try again.", `toast: ${text}`);
    expect(!/upstream/.test(text), 'the 5xx detail leaked into the copy');
    expect(state.guides[0].folder_id === MGT, 'the guide moved anyway');
    expect((await page.locator('.folder-row-title', { hasText: 'Supply chains' }).count()) === 1, 'the row left the page though nothing moved');
    await context.close();
  });

  // A shared guide moved out of its class goes private: the host's named Undo says so, and Undo puts back the class
  // AND the same share (feedback F3, Jude's decision). On both class pages, Library and the guide page.
  const HOST_UNDO = '.c-toast-host [data-toast="undo"]:not([data-leaving]) button';
  const undoRestores = (name, { width = 1440, open, moveIt, said }) => check(`${name}: move a shared guide, see Now private with a named Undo, Undo restores class and sharing`, async () => {
    const { context, page, state, problems } = await session(browser, { width, setup: state => { state.sharedWith = { [SUPPLY]: 'MGT 300' }; } });
    await open(page);
    await moveIt(page);
    await page.waitForSelector(HOST_UNDO, { timeout: 5000 });
    const text = await toastText(page);
    expect(text === `${said}Undo`, `toast: ${text}`);
    expect(state.guides[0].folder_id === FILM && !state.sharedWith[SUPPLY], 'the move did not make it private');
    await page.click(HOST_UNDO);
    await page.waitForFunction(() => /Moved back\./.test([...document.querySelectorAll('.c-toast-host > .c-toast')].map(item => item.textContent).join(' ')), null, { timeout: 5000 });
    expect(/Moved back\. Shared with MGT 300 again\./.test(await toastText(page)), `toast: ${await toastText(page)}`);
    expect(state.guides[0].folder_id === MGT, `guide is in ${state.guides[0].folder_id}`);
    expect(state.sharedWith[SUPPLY] === 'MGT 300', 'the sharing was not restored');
    expect(moves(state).length === 2, `expected the move and its Undo: ${JSON.stringify(moves(state))}`);
    expect(state.moveBodies?.at(-1)?.restore_share === true, `the Undo did not ask for the share back: ${JSON.stringify(state.moveBodies)}`);
    expect((await page.locator(HOST_UNDO).count()) === 0, 'Undo is still on screen after it was used');
    expect(!problems.length, `page errors: ${problems.join(' | ')}`);
    await context.close();
  });
  await undoRestores('class page (today\'s)', { width: LEGACY, open: page => openAt(page, `/folder/${MGT}`, 'Supply chains'), moveIt: page => moveFromMenu(page, 'Supply chains', 'FILM 201 Cinema'), said: 'Supply chains moved to FILM 201 Cinema. Now private.' });
  await undoRestores('class page (new shell)', { open: page => openAt(page, `/folder/${MGT}`, 'Supply chains'), moveIt: page => moveFromMenu(page, 'Supply chains', 'FILM 201'), said: 'Supply chains moved to FILM 201 Cinema. Now private.' });
  await undoRestores('Library', { open: page => openAt(page, '/library', 'Supply chains'), moveIt: page => moveFromMenu(page, 'Supply chains', 'FILM 201'), said: 'Supply chains moved to FILM 201 Cinema. Now private.' });
  const guideMove = async page => {
    await page.getByRole('button', { name: 'Guide actions' }).click();
    await page.getByRole('menuitem', { name: /Move to class/ }).click();
    await page.getByRole('menuitem', { name: /FILM 201/ }).click();
  };
  const openGuide = async page => { await page.goto(BASE + `/guide/${SUPPLY}`); await page.getByRole('button', { name: 'Guide actions' }).waitFor({ timeout: 60000 }); await afterFocusMoves(page); };
  await undoRestores('guide page', { open: openGuide, moveIt: guideMove, said: 'Supply chains added to FILM 201 Cinema. Now private.' });

  await check('Undo after leaving the class: moved back, and it says sharing could not be restored', async () => {
    const { context, page, state } = await session(browser, { width: LEGACY, setup: state => { state.sharedWith = { [SUPPLY]: 'MGT 300' }; state.leftClasses = ['MGT 300']; } });
    await openAt(page, `/folder/${MGT}`, 'Supply chains');
    await moveFromMenu(page, 'Supply chains', 'FILM 201 Cinema');
    await page.click(HOST_UNDO, { timeout: 5000 });
    await page.locator(".c-toast").getByText("Moved back. Sharing couldn't be restored because you're no longer in MGT 300.").waitFor({ timeout: 5000 });
    expect(state.guides[0].folder_id === MGT && !state.sharedWith[SUPPLY], 'it should be back in the class and still private');
    await context.close();
  });

  await check('Library: one move sends only the PATCH (no list is read again)', async () => {
    const { context, page, state, problems } = await session(browser);
    await openAt(page, '/library', 'Supply chains');
    const before = state.calls.length;
    await moveFromMenu(page, 'Supply chains', 'FILM 201');
    await page.waitForFunction(() => document.querySelector('.c-toast'), null, { timeout: 5000 });
    await page.waitForTimeout(1500);
    // A token refresh (the mock answers its Supabase calls with 401, so the app refreshes) is not a list read.
    const sent = state.calls.slice(before).filter(call => call !== 'POST /auth/refresh');
    expect(sent.length === 1 && /^PATCH \/guides\/[^/]+\/move$/.test(sent[0]), `requests after the move: ${JSON.stringify(sent)}`);
    expect(/Moved to FILM 201/.test(await toastText(page)), `toast: ${await toastText(page)}`);
    expect(!problems.length, `page errors: ${problems.join(' | ')}`);
    await context.close();
  });

  await check('Library: a delete right after a move shows Undo at once, and Undo puts the row back', async () => {
    const { context, page, state } = await session(browser);
    await openAt(page, '/library', 'Supply chains');
    await moveFromMenu(page, 'Supply chains', 'FILM 201');
    await page.waitForFunction(() => /Moved to/.test(document.body.innerText), null, { timeout: 5000 });
    await page.getByRole('button', { name: 'More for Cell Biology Basics' }).first().click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    // Undo must be there within a moment, not after the "Moved to" message runs out (2.5 seconds); the message
    // may still show, but above Undo.
    await page.getByRole('button', { name: 'Undo' }).waitFor({ timeout: 700 });
    await page.getByRole('button', { name: 'Undo' }).click();
    await page.waitForSelector('text=Cell Biology Basics');
    expect(!state.calls.some(call => call.startsWith('DELETE /guides/')), 'Undo still sent the delete');
    await context.close();
  });

  await check('Library: a failed delete shows its reason, and the row comes back', async () => {
    const { context, page, state } = await session(browser, { setup: state => { state.failRoute = (method, p) => (method === 'DELETE' && p.startsWith('/guides/') ? { status: 500, json: { detail: 'boom' } } : undefined); } });
    await openAt(page, '/library', 'Cell Biology Basics');
    await page.getByRole('button', { name: 'More for Cell Biology Basics' }).first().click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await page.getByRole('button', { name: 'Undo' }).waitFor({ timeout: 2000 });
    await page.locator(".c-toast").getByText("That guide wasn't deleted: Classroom ran into a problem. Try again.").waitFor({ timeout: 9000 });
    await page.waitForSelector('text=Cell Biology Basics');
    expect(state.guides.some(guide => guide.title === 'Cell Biology Basics'), 'the guide is gone from the server');
    await context.close();
  });

  // The one Undo rule: Undo is never hidden while its window is open. A message stacks above it.
  const failDeletes = state => { state.failRoute = (method, p) => (method === 'DELETE' && p.startsWith('/guides/') ? { status: 500, json: { detail: 'boom' } } : undefined); };
  const undoVisible = page => page.evaluate(() => {
    const button = [...document.querySelectorAll('.c-toast button')].find(element => /^Undo$/.test(element.textContent.trim()));
    if (!button) return false;
    const box = button.getBoundingClientRect();
    const style = getComputedStyle(button);
    return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.opacity !== '0' && box.bottom <= innerHeight && box.top >= 0
      && document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === button;
  });

  await check('Undo rule (1): a failed delete, then a second delete 0.8s later: the second Undo shows at once, with the failure above it, and stays for 5s', async () => {
    const { context, page } = await session(browser, { setup: failDeletes });
    await openAt(page, '/library', 'Cell Biology Basics');
    await deleteFromMenu(page, 'Cell Biology Basics');
    await page.locator(".c-toast").getByText("That guide wasn't deleted: Classroom ran into a problem. Try again.").waitFor({ timeout: 10000 });
    await page.waitForTimeout(800);
    await settled(page);
    await startRecorder(page);
    await deleteFromMenu(page, 'Cell Biology Basics');
    await page.getByRole('button', { name: 'Undo' }).waitFor({ timeout: 500 });
    // Order is read once the failure has glided up and the Undo has risen in (mid-motion their drawn tops cross).
    await page.waitForFunction(() => [...document.querySelectorAll('.c-toast-host > .c-toast')].every(item => !item.getAnimations().some(animation => animation.playState === 'running')), null, { timeout: 4000 });
    const order = await page.evaluate(() => [...document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])')].map(element => ({ kind: element.dataset.toast, top: element.getBoundingClientRect().top })));
    expect(order.length === 2 && order[0].kind === 'problem' && order[1].kind === 'undo' && order[0].top < order[1].top, `stack: ${JSON.stringify(order)}`);
    // Sampled in the page every 200ms: the Undo comes up with the failure as it makes room (on screen at once, sliding
    // up from the stack's edge, never over the failure), so its button can be pressed within 1s of the delete; from
    // then on it is pressable at every sample for at least 5s (a sample taken while the test's own Delete menu was
    // still open over the toasts doesn't count). Coverage is proved by the gaps between samples and the span.
    await page.waitForTimeout(5200);
    const all = await stopRecorder(page);
    const shown = all.findIndex(sample => sample.lines.some(([kind]) => kind === 'undo'));
    const from = all.findIndex(sample => sample.undo);
    let to = from;
    while (to + 1 < all.length && all[to + 1].lines.some(([kind]) => kind === 'undo')) to += 1;
    const samples = all.slice(from, to + 1);
    const brief = JSON.stringify(all.slice(Math.max(0, shown)).map(sample => [sample.at, sample.lines.map(([kind]) => kind).join('+'), sample.undo ? 'U' : '-', sample.menu ? 'menu' : '']));
    expect(shown >= 0 && from >= 0 && all[from].at - all[shown].at <= 1000, 'Undo was not pressable within 1s: ' + brief);
    expect(samples.every(sample => sample.undo || sample.menu), 'Undo was hidden: ' + brief);
    const gaps = samples.slice(1).map((sample, index) => sample.at - samples[index].at);
    expect(samples.at(-1).at - samples[0].at >= 4800 && Math.max(...gaps) <= 600, 'samples: ' + brief);
    await context.close();
  });

  await check('Undo rule (2): a plain message (a move) stacks above Undo and never replaces it', async () => {
    const { context, page } = await session(browser);
    await openAt(page, '/library', 'Supply chains');
    await page.getByRole('button', { name: 'More for Cell Biology Basics' }).first().click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await page.getByRole('button', { name: 'Undo' }).waitFor({ timeout: 700 });
    await moveFromMenu(page, 'Supply chains', 'FILM 201');
    await page.waitForFunction(() => /Moved to/.test(document.body.innerText), null, { timeout: 5000 });
    expect(await undoVisible(page), `Undo is hidden by the move message: ${await toastText(page)}`);
    await context.close();
  });

  // Toasts at a phone width and a desktop width: stacked, in view, and clear of the composer and the tab bar.
  for (const [width, height] of [[390, 844], [1440, 900]]) {
    await check(`stacked toasts fit at ${width}px: full width, in view, not over the tab bar or the composer`, async () => {
      const { context, page } = await session(browser, { width, height, setup: failDeletes });
      await openAt(page, '/library', 'Cell Biology Basics');
      await deleteFromMenu(page, 'Cell Biology Basics');
      await page.locator(".c-toast").getByText("That guide wasn't deleted: Classroom ran into a problem. Try again.").waitFor({ timeout: 10000 });
      await settled(page); // the lists are read again behind the message
      await deleteFromMenu(page, 'Cell Biology Basics');
      await page.getByRole('button', { name: 'Undo' }).waitFor({ timeout: 700 });
      // Measured once the failure has glided up and the Undo has risen in.
      await page.waitForFunction(() => [...document.querySelectorAll('.c-toast-host > .c-toast')].every(item => !item.getAnimations().some(animation => animation.playState === 'running')), null, { timeout: 4000 });
      const info = await page.evaluate(() => {
        const rect = element => { const box = element.getBoundingClientRect(); return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width }; };
        const toasts = [...document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])')].map(rect);
        const bar = document.querySelector('.c-tabbar');
        const composer = document.querySelector('.c-composer, .composer, form textarea, [data-composer]');
        const visible = element => element && element.getBoundingClientRect().height > 0 && getComputedStyle(element).display !== 'none';
        return { toasts, bar: visible(bar) ? rect(bar) : null, composer: visible(composer) ? rect(composer.closest('form') || composer) : null, vw: innerWidth, scrollW: document.documentElement.scrollWidth };
      });
      expect(info.toasts.length === 2, `toasts: ${JSON.stringify(info.toasts)}`);
      for (const toast of info.toasts) {
        expect(toast.left >= 0 && toast.right <= info.vw && toast.top >= 0, `a toast is out of view: ${JSON.stringify(toast)}`);
        if (info.bar) expect(toast.bottom <= info.bar.top + 0.5, `a toast covers the tab bar: ${JSON.stringify([toast, info.bar])}`);
        if (info.composer) expect(toast.bottom <= info.composer.top + 0.5 || toast.top >= info.composer.bottom - 0.5, `a toast covers the composer: ${JSON.stringify([toast, info.composer])}`);
      }
      // The failure message is long: on a phone it uses the width it needs (it was 195px, half of what fits).
      if (width === 390) expect(info.toasts[0].width > 300, `the phone message toast is only ${info.toasts[0].width}px wide`);
      expect(info.toasts[0].bottom <= info.toasts[1].top + 0.5, 'the toasts overlap each other');
      expect(info.scrollW <= info.vw + 1, `the page scrolls sideways (${info.scrollW} > ${info.vw})`);
      await page.screenshot({ path: path.join(process.env.SHOTS || '/private/tmp/claude-501', `f3-toasts-${width}.png`) });
      await context.close();
    });
  }


  // Named Undo and the "became final" line (split round 2): a newer delete makes the waiting one final, and the
  // line above the new Undo names it. Library at a desktop and a phone width.
  const CELL = 'a0000000-0000-4000-8000-000000000002';
  const NURSING = 'a0000000-0000-4000-8000-000000000003';
  const stackKinds = page => page.evaluate(() => [...document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])')].map(item => [item.dataset.toast, item.querySelector('span')?.textContent.trim()]));
  async function stackIs(page, want, timeout = 5000) {
    try { await page.waitForFunction(expected => JSON.stringify([...document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])')].map(item => [item.dataset.toast, item.querySelector('span')?.textContent.trim()])) === expected, JSON.stringify(want), { timeout }); }
    catch { throw new Error(`stack ${JSON.stringify(await stackKinds(page))}, wanted ${JSON.stringify(want)}`); }
  }
  const titles = page => page.$$eval('.lib-row-title', items => items.map(item => item.textContent.trim()));
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    await check(`Library at ${width}px: two deletes: the first is named above as deleted (sent), the Undo names the second and brings back only it`, async () => {
      const { context, page, state } = await session(browser, { width, height });
      await openAt(page, '/library', 'Cell Biology Basics');
      await deleteFromMenu(page, 'Cell Biology Basics');
      await stackIs(page, [['undo', 'Cell Biology Basics deleted']]);
      await deleteFromMenu(page, 'Nursing Pharmacology');
      await stackIs(page, [['note', 'Cell Biology Basics deleted'], ['undo', 'Nursing Pharmacology deleted']]);
      expect(state.calls.includes(`DELETE /guides/${CELL}`), 'the first delete was not sent');
      await page.waitForTimeout(500);
      await page.screenshot({ path: path.join(process.env.SHOTS || '/private/tmp/claude-501', `lib-two-deletes-${width}.png`) });
      await page.getByRole('button', { name: 'Undo' }).click();
      await page.waitForSelector('text=Nursing Pharmacology');
      expect(!(await titles(page)).includes('Cell Biology Basics'), 'the first guide came back');
      await page.waitForTimeout(800);
      expect(!state.calls.includes(`DELETE /guides/${NURSING}`), 'Undo still sent the second delete');
      await context.close();
    });

    await check(`Library at ${width}px: three deletes fast: the line names both that became final; Undo brings back only the last`, async () => {
      const { context, page, state } = await session(browser, { width, height });
      await openAt(page, '/library', 'Cell Biology Basics');
      await deleteFromMenu(page, 'Cell Biology Basics');
      await deleteFromMenu(page, 'Nursing Pharmacology');
      await deleteFromMenu(page, 'Supply chains');
      await stackIs(page, [['note', 'Cell Biology Basics and Nursing Pharmacology deleted'], ['undo', 'Supply chains deleted']]);
      await page.getByRole('button', { name: 'Undo' }).click();
      await page.waitForSelector('text=Supply chains');
      const shown = await titles(page);
      expect(!shown.includes('Cell Biology Basics') && !shown.includes('Nursing Pharmacology'), 'a guide made final came back: ' + shown);
      expect(state.calls.includes(`DELETE /guides/${CELL}`) && state.calls.includes(`DELETE /guides/${NURSING}`), 'the first two were not sent');
      await context.close();
    });

    await check(`Library at ${width}px: a failed delete then a delete: the failure (nothing became final) above the second's named Undo`, async () => {
      const { context, page } = await session(browser, { width, height, setup: state => { state.failRoute = (method, p) => (method === 'DELETE' && p === `/guides/${CELL}` ? { status: 500, json: { detail: 'boom' } } : undefined); } });
      await openAt(page, '/library', 'Cell Biology Basics');
      await deleteFromMenu(page, 'Cell Biology Basics');
      await page.locator(".c-toast").getByText("That guide wasn't deleted: Classroom ran into a problem. Try again.").waitFor({ timeout: 10000 });
      await settled(page);
      await deleteFromMenu(page, 'Nursing Pharmacology');
      await stackIs(page, [['problem', "That guide wasn't deleted: Classroom ran into a problem. Try again."], ['undo', 'Nursing Pharmacology deleted']]);
      await page.getByRole('button', { name: 'Undo' }).click();
      await page.waitForSelector('text=Nursing Pharmacology');
      expect((await titles(page)).includes('Cell Biology Basics'), 'the guide whose delete failed is missing');
      await context.close();
    });
  }

  // Final round: a failure, the "became final" line and the Undo show together, at 1440 and 390, and fit.
  const MOVE_FAILED = "That guide wasn't moved: Classroom ran into a problem. Try again.";
  const failMoves = state => { state.failRoute = (method, p) => (method === 'PATCH' && /\/move$/.test(p) ? { status: 503, json: { detail: 'upstream connect error' } } : undefined); };
  function shownFor(samples, text) {
    const first = samples.findIndex(sample => sample.lines.some(([, line]) => line === text));
    if (first < 0) return 0;
    let last = first;
    while (last + 1 < samples.length && samples[last + 1].lines.some(([, line]) => line === text)) last += 1;
    return samples[last].at - samples[first].at;
  }
  async function fits(page, width) {
    // Measured once every toast's rise has ended (a toast mid-rise sits 12px low).
    await page.waitForFunction(() => [...document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])')].every(item => !item.getAnimations().some(animation => animation.playState === 'running')), null, { timeout: 3000 });
    const info = await page.evaluate(() => {
      const rect = element => { const box = element.getBoundingClientRect(); return { left: box.left, right: box.right, top: box.top, bottom: box.bottom }; };
      const bar = document.querySelector('.c-tabbar');
      const composer = document.querySelector('.c-composer, .composer, form textarea, [data-composer]');
      const visible = element => element && element.getBoundingClientRect().height > 0 && getComputedStyle(element).display !== 'none';
      return { toasts: [...document.querySelectorAll('.c-toast-host > .c-toast:not([data-leaving])')].map(rect), bar: visible(bar) ? rect(bar) : null, composer: visible(composer) ? rect(composer.closest('form') || composer) : null, vw: innerWidth, scrollW: document.documentElement.scrollWidth };
    });
    for (const [index, toast] of info.toasts.entries()) {
      expect(toast.left >= 0 && toast.right <= info.vw && toast.top >= 0, `a toast is out of view: ${JSON.stringify(toast)}`);
      if (info.bar) expect(toast.bottom <= info.bar.top + 0.5, `a toast covers the tab bar: ${JSON.stringify([toast, info.bar])}`);
      if (info.composer) expect(toast.bottom <= info.composer.top + 0.5 || toast.top >= info.composer.bottom - 0.5, `a toast covers the composer: ${JSON.stringify([toast, info.composer])}`);
      if (index) expect(info.toasts[index - 1].bottom <= toast.top + 0.5, 'the toasts overlap each other');
    }
    expect(info.scrollW <= info.vw + 1, `the page scrolls sideways at ${width}px (${info.scrollW} > ${info.vw})`);
  }
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    await check(`Library at ${width}px: delete A, delete B, a move fails: failure, "A deleted" and B's Undo together; the line stays 3.5s+; Undo live all along, restores only B; it fits`, async () => {
      const { context, page, state } = await session(browser, { width, height, setup: failMoves });
      await openAt(page, '/library', 'Cell Biology Basics');
      await deleteFromMenu(page, 'Cell Biology Basics');
      await stackIs(page, [['undo', 'Cell Biology Basics deleted']]);
      await startRecorder(page);
      await deleteFromMenu(page, 'Nursing Pharmacology');
      const deletedAt = Date.now(); // B's Undo window (6s) starts here
      await moveFromMenu(page, 'Supply chains', 'FILM 201');
      await stackIs(page, [['problem', MOVE_FAILED], ['note', 'Cell Biology Basics deleted'], ['undo', 'Nursing Pharmacology deleted']]);
      await fits(page, width);
      await page.screenshot({ path: path.join(process.env.SHOTS || '/private/tmp/claude-501', `lib-three-lines-${width}.png`) });
      // Sample to 5.2s after B's delete, then press Undo inside its window.
      await page.waitForTimeout(Math.max(0, 5200 - (Date.now() - deletedAt)));
      const samples = await stopRecorder(page);
      const brief = JSON.stringify(samples.map(sample => [sample.at, sample.lines.map(([kind, text]) => `${kind}:${text}`).join(' + '), sample.undo ? 'U' : '-', sample.menu ? 'menu' : '']));
      // A menu the test opened (the move's ⋯) can sit over the toasts on a phone: that is the student's own menu, not
      // the stack hiding Undo. Every sample without an open menu must show Undo.
      expect(samples.every(sample => sample.undo || sample.menu), 'Undo was hidden: ' + brief);
      expect(shownFor(samples, 'Cell Biology Basics deleted') >= 3500, `the line showed ${shownFor(samples, 'Cell Biology Basics deleted')}ms: ` + brief);
      await page.getByRole('button', { name: 'Undo' }).click();
      await page.waitForSelector('text=Nursing Pharmacology');
      expect(!(await titles(page)).includes('Cell Biology Basics'), 'A came back');
      expect(state.guides[0].folder_id === MGT, 'the failed move moved the guide');
      await context.close();
    });

    await check(`Library at ${width}px: a move fails, then two deletes: failure, "A deleted" and B's Undo together, and it fits`, async () => {
      const { context, page } = await session(browser, { width, height, setup: failMoves });
      await openAt(page, '/library', 'Cell Biology Basics');
      await startRecorder(page);
      await moveFromMenu(page, 'Supply chains', 'FILM 201');
      await stackIs(page, [['problem', MOVE_FAILED]]);
      await deleteFromMenu(page, 'Cell Biology Basics');
      await deleteFromMenu(page, 'Nursing Pharmacology');
      await page.waitForFunction(() => window.__stackLog.some(sample => sample.lines.some(([kind, text]) => kind === 'note' && text === 'Cell Biology Basics deleted')), null, { timeout: 5000 });
      const samples = await stopRecorder(page);
      const failedAt = samples.find(sample => sample.lines.some(([kind]) => kind === 'problem')).at;
      const lineFrom = samples.find(sample => sample.lines.some(([kind, text]) => kind === 'note' && text === 'Cell Biology Basics deleted'));
      // The failure shows 6s. If the line came while it was still up, all three show at once, in this order.
      if (lineFrom.at - failedAt < 5600) expect(JSON.stringify(lineFrom.lines) === JSON.stringify([['problem', MOVE_FAILED], ['note', 'Cell Biology Basics deleted'], ['undo', 'Nursing Pharmacology deleted']]), 'when the line came: ' + JSON.stringify(lineFrom));
      if ((await stackKinds(page)).length === 3) await fits(page, width);
      await page.getByRole('button', { name: 'Undo' }).click();
      await page.waitForSelector('text=Nursing Pharmacology');
      expect(!(await titles(page)).includes('Cell Biology Basics'), 'A came back');
      await context.close();
    });
  }

  // Final round: a Library row menu on a phone follows a page scroll in the same frame and closes when its button
  // leaves the window.
  const extraGuides = state => { for (let index = 0; index < 12; index += 1) state.guides.push({ ...state.guides[1], id: `a0000000-0000-4000-8000-0000000002${String(index).padStart(2, '0')}`, title: `Extra guide ${index + 1}`, folder_id: null, is_bookmarked: false }); };
  const menuGap = (page, selector) => page.evaluate(sel => { const button = document.querySelector(sel)?.getBoundingClientRect(); const menu = document.querySelector('.c-menu.is-floating')?.getBoundingClientRect(); return { open: Boolean(menu), buttonTop: button?.top, gap: button && menu ? Math.round(menu.top - button.bottom) : null }; }, selector);
  await check('Library at 390px: a row menu moves with its button during a smooth 200px scroll (within 2px each frame) and closes when the button leaves the window', async () => {
    const { context, page } = await session(browser, { width: 390, height: 844, setup: extraGuides });
    await openAt(page, '/library', 'Cell Biology Basics');
    const button = '[aria-label="More for Cell Biology Basics"]';
    await page.evaluate(sel => { document.querySelector(sel).scrollIntoView({ block: 'center' }); }, button);
    await settled(page);
    await page.click(button);
    await page.waitForSelector('.c-menu.is-floating [role="menuitem"]');
    const rest = await menuGap(page, button);
    for (const by of [200, -200]) {
      const gaps = await page.evaluate(([sel, top]) => new Promise(resolve => {
        const gapsSeen = [];
        let frames = 0;
        const tick = () => {
          const b = document.querySelector(sel)?.getBoundingClientRect();
          const m = document.querySelector('.c-menu.is-floating')?.getBoundingClientRect();
          gapsSeen.push(b && m ? Math.round(m.top - b.bottom) : null);
          if (++frames < 45) requestAnimationFrame(tick); else resolve(gapsSeen);
        };
        document.scrollingElement.scrollBy({ top, behavior: 'smooth' });
        requestAnimationFrame(tick);
      }), [button, by]);
      expect(gaps.every(gap => gap !== null && Math.abs(gap - rest.gap) <= 2), `per-frame gaps (rest ${rest.gap}) for ${by}px: ${gaps.join(',')}`);
    }
    await page.evaluate(() => document.scrollingElement.scrollBy({ top: 2000, behavior: 'instant' }));
    await page.waitForFunction(() => !document.querySelector('.c-menu.is-floating'), null, { timeout: 2000 }).catch(() => {});
    expect(!(await menuGap(page, button)).open, 'the menu stayed open with its button off screen');
    await context.close();
  });

  // Keyboard only (M1): Delete from a row's ⋯ puts focus on Undo; Undo returns it to the row; when the window
  // ends with focus on Undo, it goes to the next row's ⋯, never to the page's top.
  await check('Library, keyboard only: Delete focuses Undo, Undo returns to the row, the end of the window goes to the next row', async () => {
    const { context, page, state } = await session(browser);
    await openAt(page, '/library', 'Cell Biology Basics');
    const focused = () => page.evaluate(() => { const element = document.activeElement; return { tag: element?.tagName, label: element?.getAttribute('aria-label') || element?.textContent.trim().slice(0, 40), row: element?.closest('[data-row]')?.dataset.row || '', undo: Boolean(element?.closest('[data-toast="undo"]')) }; });
    const deleteByKeys = async title => {
      await page.focus(`[aria-label="More for ${title}"]`);
      await page.keyboard.press('Enter');
      await page.waitForSelector('.c-menu.is-floating [role="menuitem"]');
      await page.keyboard.press('End'); // Delete is the last item
      await page.keyboard.press('Enter');
    };
    const rowsBefore = await page.$$eval('.library [data-row]', rows => rows.map(row => row.dataset.row));
    const at = rowsBefore.indexOf('guide:' + CELL);
    const next = rowsBefore[at + 1] || rowsBefore[at - 1];
    await deleteByKeys('Cell Biology Basics');
    await page.waitForFunction(() => Boolean(document.activeElement?.closest('[data-toast="undo"]')), null, { timeout: 2000 }).catch(() => {});
    let where = await focused();
    expect(where.undo, 'focus after Delete ' + JSON.stringify(where));
    await page.keyboard.press('Enter');
    await page.waitForSelector(`[data-row="guide:${CELL}"]`);
    await page.waitForFunction(id => document.activeElement?.closest('[data-row]')?.dataset.row === 'guide:' + id, CELL, { timeout: 2000 }).catch(() => {});
    where = await focused();
    expect(where.row === 'guide:' + CELL && where.tag === 'BUTTON', 'focus after Undo ' + JSON.stringify(where));
    expect(!state.calls.includes(`DELETE /guides/${CELL}`), 'Undo still sent the delete');
    // Again, and let the window run out with focus on Undo.
    await deleteByKeys('Cell Biology Basics');
    await page.waitForFunction(() => Boolean(document.activeElement?.closest('[data-toast="undo"]')), null, { timeout: 2000 });
    await page.waitForFunction(() => !document.querySelector('.c-toast-host [data-toast="undo"]:not([data-leaving])'), null, { timeout: 9000 });
    await page.waitForFunction(() => document.activeElement && document.activeElement !== document.body, null, { timeout: 2000 }).catch(() => {});
    where = await focused();
    expect(where.tag !== 'BODY' && where.row === next, `focus after the window ${JSON.stringify(where)}, wanted ${next}`);
    await context.close();
  });

  await check('class page: the move menu and the toast call the no-class place Miscellaneous', async () => {
    const { context, page } = await session(browser);
    await openAt(page, `/folder/${MGT}`, 'Supply chains');
    await page.getByRole('button', { name: 'More for Supply chains' }).first().click();
    await page.getByRole('menuitem', { name: /Move to class/ }).click();
    expect((await page.getByRole('menuitem', { name: 'Miscellaneous' }).count()) === 1, 'no Miscellaneous in the move menu');
    expect((await page.getByRole('menuitem', { name: 'Unfiled' }).count()) === 0, 'Unfiled is still in the move menu');
    await page.getByRole('menuitem', { name: 'Miscellaneous' }).click();
    await page.waitForFunction(() => document.querySelector('.c-toast'), null, { timeout: 5000 });
    expect((await toastText(page)) === 'Moved to Miscellaneous', `toast: ${await toastText(page)}`);
    await context.close();
  });

  await check('class page: deleting a class whose shared class could not be left goes to Library and says so', async () => {
    const { context, page, state } = await session(browser, { width: LEGACY, setup: state => {
      state.folders[0].class_id = 'c0000000-0000-4000-8000-000000000001';
      state.failRoute = (method, p) => (method === 'DELETE' && p.startsWith('/classes/') ? { status: 503, json: { detail: 'unavailable' } } : undefined);
    } });
    await openAt(page, `/folder/${MGT}`, 'Supply chains');
    await page.getByRole('button', { name: 'Class actions' }).click();
    await page.getByRole('menuitem', { name: /Delete class/ }).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await page.waitForURL(/\/library/, { timeout: 8000 });
    await page.locator(".c-toast").getByText(/was deleted, but you are still in its shared class: Classroom ran into a problem\./).waitFor({ timeout: 5000 });
    expect(!state.folders.some(folder => folder.id === MGT), 'the class folder is still on the server');
    await context.close();
  });

  await browser.close();
  const failed = results.filter(result => !result).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main().catch(error => { console.error(error); process.exit(1); });
