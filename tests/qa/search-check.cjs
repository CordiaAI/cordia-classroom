// The search palette in a real browser against a local dev server and the mock API (F2, fix round 2).
// The rule under test: the list on screen and Enter only ever act on rows of the CURRENT query (or Recent while
// the field is empty). Run the app first:
//   npm run dev --prefix web -- -p 3120
//   BASE=http://localhost:3120 node tests/qa/search-check.cjs   (SHOTS=/some/dir saves screenshots; ONLY=regex runs some checks)
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER, sampleDiscover } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3120';
const SHOTS = process.env.SHOTS || '';
const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function check(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 3).join(' | ').slice(0, 400)}`); }
}

// ctl.search(q) answers what the older /search does for q: { delay, fail }. The shared search (a Supabase
// function) is not reachable from here, so the palette always asks the older one.
async function open({ size = { width: 1440, height: 900 }, theme = 'light', discover = true } = {}) {
  const context = await browser.newContext({ viewport: size, colorScheme: theme });
  const state = createState(true);
  if (discover) state.discover = sampleDiscover();
  await install(context, state);
  const ctl = { search: () => ({}) };
  await context.route(/supabase\.co\/rest\/v1\/rpc\/search_my_materials/, route => route.abort());
  await context.route(/localhost:8000\/search/, async route => {
    const q = new URL(route.request().url()).searchParams.get('q') || '';
    const how = ctl.search(q) || {};
    if (how.delay) await sleep(how.delay);
    if (how.fail) return route.fulfill({ status: 500, json: { detail: 'Internal Server Error' } });
    return route.fulfill({ json: { results: state.guides.filter(g => g.title.toLowerCase().includes(q.toLowerCase())).map(g => ({ id: g.id, title: g.title })) } });
  });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, mode]) => { localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('theme', mode); }, [TOKEN, USER, theme]);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try { await page.goto(BASE + '/library'); break; } catch (error) { if (attempt === 2) throw error; await page.waitForTimeout(500); }
  }
  await page.waitForSelector('.c-side-search', { timeout: 60000 });
  return { context, page, ctl, state, problems };
}

const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); } };
const openSearch = async page => { await page.keyboard.press('Control+k'); await page.waitForSelector('.c-search-palette #c-search-input'); };
const rows = page => page.locator('.c-search-hit').allInnerTexts();
const status = page => page.locator('.c-search-none').first().innerText().catch(() => '');
const activeOption = page => page.evaluate(() => document.getElementById('c-search-input')?.getAttribute('aria-activedescendant') || '');
const pathOf = page => new URL(page.url()).pathname + new URL(page.url()).search;
async function type(page, text) { await page.fill('#c-search-input', text); }

let browser;
async function main() {
  browser = await chromium.launch();

  await check('a failed search after a good one lists none of the last query\'s rows, and Enter opens nothing', async () => {
    const { context, page, ctl } = await open({ discover: false });
    await openSearch(page);
    ctl.search = q => (q === 'cell' ? {} : { fail: true });
    await type(page, 'cell');
    await page.waitForFunction(() => document.querySelector('.c-search-hit')?.textContent.includes('Cell Biology Basics'));
    expect((await activeOption(page)) === 'c-search-option-0', 'the top row is active');
    await type(page, 'zebra');
    await page.waitForSelector('.search-retry');
    expect(/Search isn't reachable\./.test(await status(page)), 'says Search isn\'t reachable.');
    const left = await rows(page);
    expect(left.length === 0, `no rows of the last query, saw ${JSON.stringify(left)}`);
    expect((await page.locator('.is-active, .is-keys').count()) === 0, 'no ring left');
    await page.focus('#c-search-input');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
    expect(pathOf(page) === '/library', `Enter opened ${pathOf(page)}`);
    expect(await page.locator('.c-search-palette').count() === 1, 'the palette stays');
    await shot(page, 'search-failed-after-good');
    await context.close();
  });

  await check('a failed search keeps only its own public sets (and Enter may open those)', async () => {
    const { context, page, ctl } = await open();
    await openSearch(page);
    ctl.search = q => (q === 'cell' ? {} : { fail: true });
    await type(page, 'cell');
    await page.waitForFunction(() => document.querySelector('.c-search-hit')?.textContent.includes('Cell Biology Basics'));
    await type(page, 'cellular');
    await page.waitForSelector('.search-retry');
    const left = await rows(page);
    expect(left.length > 0 && left.every(text => !/Cell Biology Basics|Pledge/.test(text)), `rows: ${JSON.stringify(left)}`);
    expect(await page.locator('.c-search-group', { hasText: 'Public sets' }).count() === 1, 'only the Public sets group');
    expect(await page.locator('.c-search-group').count() === 1, 'no other group');
    await shot(page, 'search-failed-public-only');
    await context.close();
  });

  await check('a failed first query shows only the status and Retry (not Recent), and Enter does nothing', async () => {
    const { context, page, ctl } = await open({ discover: false });
    await openSearch(page);
    expect((await rows(page)).some(text => /Pledge Test/.test(text)), 'Recent lists before typing');
    ctl.search = () => ({ fail: true });
    await type(page, 'zebra');
    await page.waitForSelector('.search-retry');
    expect((await rows(page)).length === 0, `Recent must not show, saw ${JSON.stringify(await rows(page))}`);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
    expect(pathOf(page) === '/library', `Enter opened ${pathOf(page)}`);
    await context.close();
  });

  await check('Enter during a pending search waits and opens that query\'s top row, never the previous query\'s', async () => {
    const { context, page, ctl } = await open({ discover: false });
    await openSearch(page);
    ctl.search = q => (q === 'pledge' ? { delay: 1200 } : {});
    await type(page, 'cell');
    await page.waitForFunction(() => document.querySelector('.c-search-hit')?.textContent.includes('Cell Biology Basics'));
    await type(page, 'pledge');
    await page.waitForTimeout(500);
    expect(await page.locator('.search-list.is-held').count() === 1, 'the old list is held as a picture');
    expect((await page.locator('.c-search-hit.is-active').count()) === 0, 'no row of the held list is active');
    expect((await activeOption(page)) === '', 'nothing is the active descendant');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    expect(pathOf(page) === '/library', `Enter opened ${pathOf(page)} before the answer`);
    await page.waitForURL(/\/guide\/a0000000-0000-4000-8000-000000000001/, { timeout: 8000 });
    await context.close();
  });

  await check('Enter during a pending search that then fails opens nothing', async () => {
    const { context, page, ctl } = await open({ discover: false });
    await openSearch(page);
    ctl.search = () => ({ delay: 800, fail: true });
    await type(page, 'pledge');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.search-retry');
    await page.waitForTimeout(500);
    expect(pathOf(page) === '/library', `Enter opened ${pathOf(page)}`);
    await context.close();
  });

  await check('the active row goes back to the top when the query changes', async () => {
    const { context, page } = await open();
    await openSearch(page);
    await type(page, 'cell');
    await page.waitForFunction(() => !document.querySelector('.search-list.is-held') && document.querySelectorAll('.c-search-hit').length >= 3 && /Cell Biology/.test(document.querySelector('.c-search-hit')?.textContent || ''));
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    expect((await activeOption(page)) === 'c-search-option-2', `arrows moved to ${await activeOption(page)}`);
    await page.keyboard.press('Backspace');
    expect((await activeOption(page)) !== 'c-search-option-2', 'old index survived the new query');
    await page.waitForFunction(() => document.querySelector('.search-list:not(.is-held)'));
    await page.waitForTimeout(300);
    expect((await activeOption(page)) === 'c-search-option-0', `active is ${await activeOption(page)}`);
    expect(await page.locator('.c-search-hit.is-active').count() === 1, 'one active row');
    await context.close();
  });

  await check('a hovered row takes the inner glass, never the ring; the arrow keys draw the ring', async () => {
    const { context, page } = await open();
    await openSearch(page);
    await type(page, 'cell');
    await page.waitForFunction(() => !document.querySelector('.search-list.is-held') && document.querySelectorAll('.c-search-hit').length >= 3 && /Cell Biology/.test(document.querySelector('.c-search-hit')?.textContent || ''));
    const third = page.locator('.c-search-hit').nth(2);
    await third.hover();
    await page.waitForTimeout(100);
    const hovered = await third.evaluate(node => ({ cls: node.className, shadow: getComputedStyle(node).boxShadow, bg: getComputedStyle(node).backgroundImage + getComputedStyle(node).backgroundColor }));
    expect(/is-pointer/.test(hovered.cls) && !/is-keys/.test(hovered.cls), `hover classes ${hovered.cls}`);
    const ring = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--focus-ring').trim());
    expect(ring && !hovered.shadow.includes('0px 0px 0px 2px') && !/inset 0px 0px 0px 2px/.test(hovered.shadow), `hover draws a 2px ring: ${hovered.shadow}`);
    expect(!/rgba\(0, 0, 0, 0\)$/.test(hovered.bg) || /gradient/.test(hovered.bg), `hover has no fill: ${hovered.bg}`);
    await shot(page, 'search-hover-row');
    await page.focus('#c-search-input');
    await page.keyboard.press('ArrowDown');
    const keyed = await page.locator('.c-search-hit.is-active').first().evaluate(node => ({ cls: node.className, shadow: getComputedStyle(node).boxShadow }));
    expect(/is-keys/.test(keyed.cls) && /2px/.test(keyed.shadow), `keys draw the ring: ${keyed.cls} ${keyed.shadow}`);
    await shot(page, 'search-keys-row');
    await context.close();
  });

  await check('Retry pressed from the keyboard keeps the pill ring', async () => {
    const { context, page, ctl } = await open({ discover: false });
    await openSearch(page);
    ctl.search = () => ({ fail: true });
    await type(page, 'zebra');
    await page.waitForSelector('.search-retry');
    await page.focus('.search-retry');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(80);
    expect((await page.locator('.search-pill.is-ringed').count()) === 1, 'the pill has the ring after Retry from the keyboard');
    expect(await page.evaluate(() => document.activeElement?.id) === 'c-search-input', 'focus is in the field');
    // From the mouse the ring stays off.
    await page.waitForSelector('.search-retry');
    await page.locator('.search-retry').click();
    await page.waitForTimeout(80);
    expect((await page.locator('.search-pill.is-ringed').count()) === 0, 'no ring after a click');
    await context.close();
  });

  await check('Search opened over Make it yours closes it; Tab stays in the palette and Escape closes only Search', async () => {
    const { context, page } = await open({ discover: false });
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:make-it-yours', { detail: {} })));
    await page.waitForSelector('.miy-scrim');
    await page.waitForTimeout(400);
    await page.keyboard.press('Control+k');
    await page.waitForSelector('.c-search-palette');
    expect(await page.locator('.miy-scrim').count() === 0, 'the sheet is gone');
    for (let i = 0; i < 4; i += 1) {
      await page.keyboard.press(i % 2 ? 'Shift+Tab' : 'Tab');
      expect(await page.evaluate(() => Boolean(document.activeElement?.closest('.c-search-palette'))), `Tab ${i} left the palette`);
    }
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    expect(await page.locator('.c-search-palette').count() === 0, 'Escape closed Search');
    expect(await page.locator('[role="dialog"]').count() === 0, 'no other dialog is left');
    await context.close();
  });

  await check('Search opened over the feedback dialog closes it, and the feedback shortcut closes Search', async () => {
    const { context, page } = await open({ discover: false });
    await page.keyboard.press('Alt+KeyF');
    await page.waitForSelector('[role="dialog"]');
    await page.keyboard.press('Control+k');
    await page.waitForSelector('.c-search-palette');
    expect(await page.locator('[role="dialog"]').count() === 1, `${await page.locator('[role="dialog"]').count()} dialogs open`);
    for (let i = 0; i < 4; i += 1) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => Boolean(document.activeElement?.closest('.c-search-palette'))), `Tab ${i} left the palette`);
    }
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    expect(await page.locator('[role="dialog"]').count() === 0, 'Escape closed the only dialog');
    await page.keyboard.press('Control+k');
    await page.waitForSelector('.c-search-palette');
    await page.keyboard.press('Alt+KeyF');
    await page.waitForTimeout(300);
    expect(await page.locator('.c-search-palette').count() === 0 && await page.locator('[role="dialog"]').count() === 1, 'feedback replaced Search');
    await context.close();
  });

  await check('Public sets never list a guide in the library', async () => {
    const { context, page } = await open();
    await openSearch(page);
    // "Pledge Test" is the student's own; make Discover return it as a public set too.
    await page.route(/localhost:8000\/discover\/guides/, route => route.fulfill({ json: { guides: [{ id: 'a0000000-0000-4000-8000-000000000003', title: 'Nursing Pharmacology (published)', studied_by: 3, author: null }, { id: 'zz', title: 'Pharmacology from someone else', studied_by: 1, author: null }], total: 2, facets: {} } }));
    await type(page, 'pharm');
    await page.waitForSelector('.c-search-group:has-text("Public sets")');
    const list = await rows(page);
    expect(!list.some(text => /published/.test(text)), `own guide under Public sets: ${JSON.stringify(list)}`);
    expect(list.some(text => /someone else/.test(text)), 'another person\'s set stays');
    await context.close();
  });

  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main().catch(error => { console.error(error); process.exit(1); });
