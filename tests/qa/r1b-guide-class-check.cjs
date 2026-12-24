// R1b: the New sheet starts on the open class. Mock API only; nothing reaches production.
//   npm run dev --prefix web -- -p 3117
//   BASE=http://localhost:3117 CHROME=... SHOTS=/tmp/r1b node tests/qa/r1b-guide-class-check.cjs
const fs = require('fs');
const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('../e2e/mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3117';
const SHOTS = process.env.SHOTS || '';
const BIO = 'f0000000-0000-4000-8000-0000000000b1';
const CHEM = 'f0000000-0000-4000-8000-0000000000c2';
const results = [];
const expect = (c, m) => { if (!c) throw new Error(m); };
async function check(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (e) { results.push(false); console.log(`FAIL ${name}\n     ${String(e.message || e).slice(0, 500)}`); }
}

async function session(browser, width, height) {
  const context = await browser.newContext({ viewport: { width, height } });
  const state = createState(true);
  state.folders = [{ id: BIO, name: 'BIO 101: Intro Biology' }, { id: CHEM, name: 'CHEM 110: General Chemistry' }];
  state.guides = [];
  await install(context, state);
  const page = await context.newPage();
  page.on('pageerror', e => console.log('pageerror', String(e.message).slice(0, 200)));
  await page.goto(BASE + '/login');
  await page.evaluate(([t, u]) => { localStorage.setItem('authToken', t); localStorage.setItem('userId', u); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('cordiaWalkthroughDone', '1'); }, [TOKEN, USER]);
  return { page, state, context };
}
async function shot(page, name) { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); }

// Open the sheet the way the width allows: the sidebar's Make guide when there is a sidebar, else the tab bar's New.
async function openSheet(page) {
  const make = page.locator('.c-side button[aria-label="Make guide"]');
  if (await make.count() && await make.first().isVisible()) { await make.first().dispatchEvent('click'); return 'sidebar'; }
  await page.locator('.c-tab-new, .c-new-btn').filter({ visible: true }).first().click();
  return 'new button';
}
const classSelect = page => page.locator('.new-class select');
// The Class select shows once a source is picked (Paste here).
async function pasteMode(page) {
  await page.getByRole('button', { name: /^Paste/ }).dispatchEvent('click');
  await classSelect(page).waitFor({ timeout: 30000 });
  await page.waitForTimeout(500); // folders load, then the ownership check settles
}
const selected = page => classSelect(page).evaluate(el => el.options[el.selectedIndex].textContent);
const closeSheet = async page => { await page.keyboard.press('Escape'); await page.waitForTimeout(400); };
async function captureJobs(context) {
  const sent = [];
  await context.route(/localhost:8000\/study-set-jobs$/, route => {
    if (route.request().method() !== 'POST') return route.fallback();
    sent.push(JSON.parse(route.request().postData() || '{}'));
    return route.fulfill({ status: 404, json: { detail: 'Not Found' } });
  });
  return sent;
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--headless=new'] });
  for (const [width, height] of [[1440, 900], [768, 1024]]) {
    await check(`${width}: class page -> Make guide -> Class is that class -> the guide lists on the class page`, async () => {
      const { page, state, context } = await session(browser, width, height);
      await page.goto(`${BASE}/folder/${BIO}`);
      await page.waitForSelector('.cls-v2, .cls-page', { timeout: 90000 });
      const how = await openSheet(page);
      await pasteMode(page);
      const shown = await selected(page);
      expect(shown === 'BIO 101: Intro Biology', `Class shows "${shown}" via ${how}`);
      await shot(page, `class-sheet-${width}`);
      await closeSheet(page);
      await openSheet(page);
      await page.getByRole('button', { name: /Try a sample/ }).dispatchEvent('click');
      await page.waitForFunction(() => window.__never, null, { timeout: 11000 }).catch(() => {});
      const saved = state.guides[0];
      expect(saved && saved.folder_id === BIO, 'saved folder_id ' + (saved && saved.folder_id));
      await page.goto(`${BASE}/folder/${BIO}`);
      await page.waitForSelector('.cls-v2, .cls-page', { timeout: 60000 });
      await page.waitForTimeout(1500);
      const body = await page.evaluate(() => document.body.innerText);
      expect(!/No guides in this class yet/.test(body), 'class page still says no guides');
      expect(body.includes(saved.title), 'guide title not listed: ' + saved.title);
      await shot(page, `class-after-${width}`);
      await context.close();
    });
    await check(`${width}: /home with no class -> None; changing the select is respected`, async () => {
      const { page, context } = await session(browser, width, height);
      await page.goto(`${BASE}/home`);
      await page.waitForSelector('textarea, [contenteditable="true"]', { timeout: 90000 });
      await openSheet(page);
      await pasteMode(page);
      const shown = await selected(page);
      expect(shown === 'None', `home shows "${shown}"`);
      await shot(page, `home-sheet-${width}`);
      await classSelect(page).selectOption(CHEM);
      expect((await selected(page)) === 'CHEM 110: General Chemistry', 'select change not kept');
      await context.close();
    });
    await check(`${width}: on a class page, a changed Class is what is sent to the server`, async () => {
      const { page, context } = await session(browser, width, height);
      const sent = await captureJobs(context);
      await page.goto(`${BASE}/folder/${BIO}`);
      await page.waitForSelector('.cls-v2, .cls-page', { timeout: 90000 });
      await openSheet(page);
      await pasteMode(page);
      expect((await selected(page)) === 'BIO 101: Intro Biology', 'default');
      await page.locator('.new-panel textarea').fill('Mitochondria make most of the cell energy through respiration. '.repeat(3));
      await page.getByRole('button', { name: /^Create/ }).dispatchEvent('click');
      await page.waitForTimeout(4000);
      expect(sent.length >= 1 && sent[0].folder_id === BIO, 'default sent ' + JSON.stringify(sent.map(j => j.folder_id)));
      await closeSheet(page);
      await openSheet(page);
      await pasteMode(page);
      await classSelect(page).selectOption(CHEM);
      await page.locator('.new-panel textarea').fill('Covalent bonds share electron pairs between atoms in molecules. '.repeat(3));
      await page.getByRole('button', { name: /^Create/ }).dispatchEvent('click');
      await page.waitForTimeout(4000);
      expect(sent.length >= 2 && sent[1].folder_id === CHEM, 'changed sent ' + JSON.stringify(sent.map(j => j.folder_id)));
      await context.close();
    });
    await check(`${width}: link mode, Enter while /folders is slow sends nothing, then works after load`, async () => {
      const { page, context } = await session(browser, width, height);
      const sent = await captureJobs(context);
      await context.route(/\/r1b-notes\.html$/, route => route.fulfill({ status: 200, contentType: 'text/html', body: '<html><title>Notes</title><body><main>' + 'Cells divide by mitosis in several stages. '.repeat(10) + '</main></body></html>' }));
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      await context.route(/localhost:8000\/folders(\?.*)?$/, async route => { if (route.request().method() !== 'GET') return route.fallback(); await gate; return route.fallback(); });
      await page.goto(`${BASE}/folder/${BIO}`);
      await page.waitForSelector('.cls-v2, .cls-page', { timeout: 90000 }).catch(() => {});
      await openSheet(page);
      await page.getByRole('button', { name: 'Link', exact: true }).dispatchEvent('click');
      const input = page.locator('.new-panel input[type="url"]');
      await input.fill(`${BASE}/r1b-notes.html`);
      await input.press('Enter');
      await page.waitForTimeout(1500);
      expect(sent.length === 0, 'sent while loading: ' + JSON.stringify(sent.map(j => j.folder_id)));
      expect((await classSelect(page).evaluate(el => el.disabled)), 'select not disabled while loading');
      release();
      await classSelect(page).waitFor({ timeout: 30000 });
      await page.waitForFunction(() => !document.querySelector('.new-class select')?.disabled, null, { timeout: 30000 });
      await input.press('Enter');
      await page.waitForTimeout(4000);
      expect(sent.length >= 1 && sent[0].folder_id === BIO, 'after load sent ' + JSON.stringify(sent.map(j => j.folder_id)) + ' ui: ' + (await page.evaluate(() => (document.querySelector('.new-error')?.textContent || document.querySelector('.new-sheet')?.innerText || '').slice(0, 200))));
      await context.close();
    });
  }
  await browser.close();
  const failed = results.filter(r => !r).length;
  console.log(`${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
