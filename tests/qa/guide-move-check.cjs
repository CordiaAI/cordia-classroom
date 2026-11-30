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

const toastText = page => page.evaluate(() => [...document.querySelectorAll('.c-toast')].map(element => element.textContent.replace(/\s+/g, ' ').trim()).join(' | '));
const moves = state => state.calls.filter(call => /^PATCH \/guides\/[^/]+\/move$/.test(call));

// Open a row's ⋯ menu, then Move to class, then pick the class by its name.
async function moveFromMenu(page, title, className) {
  await page.getByRole('button', { name: `More for ${title}` }).first().click();
  await page.getByRole('menuitem', { name: /Move to class/ }).click();
  await page.getByRole('menuitem', { name: new RegExp(className) }).click();
}

// Delete a row from its ⋯ menu. The lists are read again behind a failure message, which can close a menu that
// was just opened, so open it again if Delete does not show.
async function deleteFromMenu(page, title) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await page.getByRole('button', { name: `More for ${title}` }).first().click();
    try { await page.getByRole('menuitem', { name: 'Delete' }).waitFor({ timeout: 1500 }); break; } catch { await page.keyboard.press('Escape'); }
  }
  await page.getByRole('menuitem', { name: 'Delete' }).click({ timeout: 3000 });
}

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--headless=new'] });

  await check('class page: moving a guide sends the PATCH, says Moved to, and the row is in its new class', async () => {
    const { context, page, state, problems } = await session(browser);
    await page.goto(BASE + `/folder/${MGT}`);
    await page.waitForSelector('text=Supply chains', { timeout: 60000 });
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
    const { context, page, state } = await session(browser, { setup: state => { state.failRoute = (method, p) => (/\/move$/.test(p) ? { status: 503, json: { detail: 'upstream connect error' } } : undefined); } });
    await page.goto(BASE + `/folder/${MGT}`);
    await page.locator('.folder-row-title', { hasText: 'Supply chains' }).waitFor({ timeout: 60000 });
    await moveFromMenu(page, 'Supply chains', 'FILM 201 Cinema');
    await page.waitForFunction(() => document.querySelector('.c-toast'), null, { timeout: 5000 });
    const text = await toastText(page);
    expect(text === "That guide wasn't moved: Classroom ran into a problem. Try again.", `toast: ${text}`);
    expect(!/upstream/.test(text), 'the 5xx detail leaked into the copy');
    expect(state.guides[0].folder_id === MGT, 'the guide moved anyway');
    expect((await page.locator('.folder-row-title', { hasText: 'Supply chains' }).count()) === 1, 'the row left the page though nothing moved');
    await context.close();
  });

  await check('class page: a shared guide that is moved says Now private, with Undo', async () => {
    const { context, page, state } = await session(browser, { setup: state => { state.sharedWith = { [SUPPLY]: 'MGT 300' }; } });
    await page.goto(BASE + `/folder/${MGT}`);
    await page.waitForSelector('text=Supply chains', { timeout: 60000 });
    await moveFromMenu(page, 'Supply chains', 'FILM 201 Cinema');
    await page.waitForFunction(() => document.querySelector('.c-toast'), null, { timeout: 5000 });
    const text = await toastText(page);
    expect(text === 'Moved to FILM 201 Cinema. Now private.Undo', `toast: ${text}`);
    expect((await page.locator('.c-toast button', { hasText: 'Undo' }).count()) === 1, 'no Undo button on the toast');
    expect(!state.sharedWith[SUPPLY], 'the mock still shows it shared');
    await context.close();
  });

  // Move a shared guide, then Undo from the toast: it is back in its old class and shared with it again.
  const undoRestores = async (name, open, moveIt, backIn) => check(`${name}: move a shared guide, see Now private with Undo, Undo restores class and sharing`, async () => {
    const { context, page, state, problems } = await session(browser, { setup: state => { state.sharedWith = { [SUPPLY]: 'MGT 300' }; } });
    await open(page);
    await moveIt(page);
    await page.waitForFunction(() => document.querySelector('[data-toast="undo-move"], .c-toast button'), null, { timeout: 5000 });
    expect(/Now private\./.test(await toastText(page)), `toast: ${await toastText(page)}`);
    expect(state.guides[0].folder_id === FILM && !state.sharedWith[SUPPLY], 'the move did not make it private');
    await page.locator('.c-toast button', { hasText: 'Undo' }).click();
    await page.waitForFunction(() => /Moved back\./.test(document.body.innerText), null, { timeout: 5000 });
    expect(/Moved back\. Shared with MGT 300 again\./.test(await toastText(page)), `toast: ${await toastText(page)}`);
    expect(state.guides[0].folder_id === MGT, `guide is in ${state.guides[0].folder_id}`);
    expect(state.sharedWith[SUPPLY] === 'MGT 300', 'the sharing was not restored');
    expect(state.calls.filter(call => /^PATCH \/guides\/[^/]+\/move$/.test(call)).length === 2, 'expected the move and its Undo');
    await backIn(page);
    expect((await page.locator('.c-toast button', { hasText: 'Undo' }).count()) === 0, 'Undo is still on screen after it was used');
    expect(!problems.length, `page errors: ${problems.join(' | ')}`);
    await context.close();
  });
  await undoRestores('class page',
    async page => { await page.goto(BASE + `/folder/${MGT}`); await page.waitForSelector('text=Supply chains', { timeout: 60000 }); },
    page => moveFromMenu(page, 'Supply chains', 'FILM 201 Cinema'),
    async page => { await page.locator('.folder-row-title', { hasText: 'Supply chains' }).waitFor({ timeout: 5000 }); });
  await undoRestores('Library',
    async page => { await page.goto(BASE + '/library'); await page.waitForSelector('text=Supply chains', { timeout: 60000 }); await page.waitForTimeout(1200); },
    page => moveFromMenu(page, 'Supply chains', 'FILM 201'),
    async page => { await page.waitForTimeout(300); });
  await undoRestores('guide page',
    async page => { await page.goto(BASE + `/guide/${SUPPLY}`); await page.getByRole('button', { name: 'Guide actions' }).waitFor({ timeout: 60000 }); await page.waitForTimeout(800); },
    async page => {
      await page.getByRole('button', { name: 'Guide actions' }).click();
      await page.getByRole('menuitem', { name: /Move to class/ }).click();
      await page.getByRole('menuitem', { name: /FILM 201/ }).click();
    },
    async page => { await page.waitForTimeout(300); });

  await check('Undo after leaving the class: moved back, and it says sharing could not be restored', async () => {
    const { context, page, state } = await session(browser, { setup: state => { state.sharedWith = { [SUPPLY]: 'MGT 300' }; state.leftClasses = ['MGT 300']; } });
    await page.goto(BASE + `/folder/${MGT}`);
    await page.waitForSelector('text=Supply chains', { timeout: 60000 });
    await moveFromMenu(page, 'Supply chains', 'FILM 201 Cinema');
    await page.locator('.c-toast button', { hasText: 'Undo' }).click();
    await page.getByText("Moved back. Sharing couldn't be restored because you're no longer in MGT 300.").waitFor({ timeout: 5000 });
    expect(state.guides[0].folder_id === MGT && !state.sharedWith[SUPPLY], 'it should be back in the class and still private');
    await context.close();
  });

  await check('Undo of a move: visible for 5 seconds, and a later message stacks above it', async () => {
    const { context, page, state } = await session(browser, { setup: state => { state.sharedWith = { [SUPPLY]: 'MGT 300' }; } });
    await page.goto(BASE + '/library');
    await page.waitForSelector('text=Supply chains', { timeout: 60000 });
    await page.waitForTimeout(1200);
    await moveFromMenu(page, 'Supply chains', 'FILM 201');
    const started = Date.now();
    await page.locator('.c-toast button', { hasText: 'Undo' }).waitFor({ timeout: 3000 });
    // A second move (a plain one) lands a moment later: its message sits above Undo and never replaces it.
    await page.waitForTimeout(600);
    await moveFromMenu(page, state.guides[1].title, 'FILM 201');
    await page.waitForFunction(() => document.querySelectorAll('.c-toast').length === 2, null, { timeout: 4000 });
    const order = await page.evaluate(() => [...document.querySelectorAll('.c-toast')].map(element => element.getAttribute('data-toast') || 'page'));
    expect(order.join() === 'note,undo-move', `stack order: ${order.join()}`);
    for (let waited = Date.now() - started; waited < 5000; waited = Date.now() - started) {
      expect((await page.locator('.c-toast button', { hasText: 'Undo' }).count()) === 1, `Undo gone after ${waited}ms`);
      await page.waitForTimeout(200);
    }
    await context.close();
  });

  await check('Library: one move sends only the PATCH (no list is read again)', async () => {
    const { context, page, state, problems } = await session(browser);
    await page.goto(BASE + '/library');
    await page.waitForSelector('text=Supply chains', { timeout: 60000 });
    await page.waitForTimeout(1500);
    const before = state.calls.length;
    await moveFromMenu(page, 'Supply chains', 'FILM 201');
    await page.waitForFunction(() => document.querySelector('.c-toast'), null, { timeout: 5000 });
    await page.waitForTimeout(1500);
    const sent = state.calls.slice(before);
    expect(sent.length === 1 && /^PATCH \/guides\/[^/]+\/move$/.test(sent[0]), `requests after the move: ${JSON.stringify(sent)}`);
    expect(/Moved to FILM 201/.test(await toastText(page)), `toast: ${await toastText(page)}`);
    expect(!problems.length, `page errors: ${problems.join(' | ')}`);
    await context.close();
  });

  await check('Library: a delete right after a move shows Undo at once, and Undo puts the row back', async () => {
    const { context, page, state } = await session(browser);
    await page.goto(BASE + '/library');
    await page.waitForSelector('text=Supply chains', { timeout: 60000 });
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
    await page.goto(BASE + '/library');
    await page.waitForSelector('text=Cell Biology Basics', { timeout: 60000 });
    await page.getByRole('button', { name: 'More for Cell Biology Basics' }).first().click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await page.getByRole('button', { name: 'Undo' }).waitFor({ timeout: 2000 });
    await page.getByText("That guide wasn't deleted: Classroom ran into a problem. Try again.").waitFor({ timeout: 9000 });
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
    await page.goto(BASE + '/library');
    await page.waitForSelector('text=Cell Biology Basics', { timeout: 60000 });
    await page.waitForTimeout(1000);
    await deleteFromMenu(page, 'Cell Biology Basics');
    await page.getByText("That guide wasn't deleted: Classroom ran into a problem. Try again.").waitFor({ timeout: 10000 });
    await page.waitForTimeout(800);
    await deleteFromMenu(page, 'Cell Biology Basics');
    const startedAt = Date.now();
    await page.getByRole('button', { name: 'Undo' }).waitFor({ timeout: 500 });
    const order = await page.evaluate(() => [...document.querySelectorAll('.c-toast-stack > .c-toast')].map(element => ({ kind: element.dataset.toast, top: element.getBoundingClientRect().top })));
    expect(order.length === 2 && order[0].kind === 'problem' && order[1].kind === 'undo' && order[0].top < order[1].top, `stack: ${JSON.stringify(order)}`);
    // Sample every 200ms for 5 seconds: Undo is on screen every time.
    let samples = 0;
    while (Date.now() - startedAt < 5200) {
      expect(await undoVisible(page), `Undo was not visible ${Date.now() - startedAt}ms after the delete (toasts: ${await toastText(page)})`);
      samples += 1;
      await page.waitForTimeout(200);
    }
    expect(samples >= 20, `only ${samples} samples`);
    await context.close();
  });

  await check('Undo rule (2): a plain message (a move) stacks above Undo and never replaces it', async () => {
    const { context, page } = await session(browser);
    await page.goto(BASE + '/library');
    await page.waitForSelector('text=Supply chains', { timeout: 60000 });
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
      await page.goto(BASE + '/library');
      await page.waitForSelector('text=Cell Biology Basics', { timeout: 60000 });
      await page.waitForTimeout(1000);
      await deleteFromMenu(page, 'Cell Biology Basics');
      await page.getByText("That guide wasn't deleted: Classroom ran into a problem. Try again.").waitFor({ timeout: 10000 });
      await page.waitForTimeout(800); // the lists are read again behind the message
      await deleteFromMenu(page, 'Cell Biology Basics');
      await page.getByRole('button', { name: 'Undo' }).waitFor({ timeout: 700 });
      await page.waitForTimeout(400);
      const info = await page.evaluate(() => {
        const rect = element => { const box = element.getBoundingClientRect(); return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width }; };
        const toasts = [...document.querySelectorAll('.c-toast-stack > .c-toast')].map(rect);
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

  await check('class page: the move menu and the toast call the no-class place Miscellaneous', async () => {
    const { context, page } = await session(browser);
    await page.goto(BASE + `/folder/${MGT}`);
    await page.waitForSelector('text=Supply chains', { timeout: 60000 });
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
    const { context, page, state } = await session(browser, { setup: state => {
      state.folders[0].class_id = 'c0000000-0000-4000-8000-000000000001';
      state.failRoute = (method, p) => (method === 'DELETE' && p.startsWith('/classes/') ? { status: 503, json: { detail: 'unavailable' } } : undefined);
    } });
    await page.goto(BASE + `/folder/${MGT}`);
    await page.waitForSelector('text=Supply chains', { timeout: 60000 });
    await page.getByRole('button', { name: 'Class actions' }).click();
    await page.getByRole('menuitem', { name: /Delete class/ }).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await page.waitForURL(/\/library/, { timeout: 8000 });
    await page.getByText(/was deleted, but you are still in its shared class: Classroom ran into a problem\./).waitFor({ timeout: 5000 });
    expect(!state.folders.some(folder => folder.id === MGT), 'the class folder is still on the server');
    await context.close();
  });

  await browser.close();
  const failed = results.filter(result => !result).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main().catch(error => { console.error(error); process.exit(1); });
