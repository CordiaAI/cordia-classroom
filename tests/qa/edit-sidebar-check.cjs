// Edit sidebar (web/components/EditSidebar.js, web/lib/navItems.mjs): switches, order, Reset, More, and what still works
// when an item is hidden. BASE=http://localhost:3201 CHROME=... node tests/qa/edit-sidebar-check.cjs (a production build)
const { chromium } = require('playwright');
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3201';
const only = new RegExp(process.env.ONLY || '.');
let passed = 0, failed = 0;
const same = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: ${JSON.stringify(a)} is not ${JSON.stringify(b)}`); };
const ok = (value, what) => { if (!value) throw new Error(what); };

const TODAY = ['make', 'search', 'dashboard', 'library', 'calendar', 'progress'];
const TOOLS = ['write', 'record', 'nclex', 'study', 'assistant'];
const PHONE = [...TODAY.slice(2), ...TOOLS];
const openMenu = async page => { await page.tap('[data-agent-target="phone.menu"]'); await page.waitForSelector('.phone-menu'); await page.waitForTimeout(400); };
const targets = selector => page => page.$$eval(selector, list => list.map(el => el.dataset.agentTarget.replace('menu.', '')));
const [tiles, under] = [targets('.phone-menu-places [data-agent-target]'), targets('.phone-menu-more [data-agent-target]')];
const items = page => page.$$eval('.c-side [data-nav-item]', list => list.filter(el => el.getClientRects().length).map(el => el.dataset.navItem));
const more = page => page.$$eval('.c-shell-menu [role="menuitem"]', list => list.map(el => el.dataset.agentTarget.replace('sidebar.', '')));
const openMore = async page => { await page.click('[data-agent-target="sidebar.more"]'); await page.waitForSelector('.c-shell-menu.is-open'); };
const openPanel = async page => { await openMore(page); await page.click('[data-agent-target="sidebar.edit"]'); await page.waitForSelector('.es-panel'); await page.waitForTimeout(350); };
const flip = (page, key) => page.click(`.es-row[data-key="${key}"] .c-toggle-track`);
const rows = page => page.$$eval('.es-row', list => list.map(el => el.dataset.key));

async function open(browser, { path = '/dashboard', nav, width = 1440, height = 900, folded = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 768 });
  const state = createState(true);
  if (nav) state.meta = { ...state.meta, cordia: { v: 1, at: 1, first: 1, nav } };
  await install(context, state);
  await context.addInitScript(([token, user, side]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r');
    localStorage.setItem('cordiaShell', JSON.stringify({ user, on: true }));
    sessionStorage.setItem('cordiaCursorTest', '1');
    if (side) localStorage.setItem('cordiaSide', 'collapsed');
  }, [TOKEN, USER, folded]);
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', error => page.errors.push(error.message));
  await page.goto(BASE + path);
  if (width >= 768) await page.waitForSelector('[data-agent-target="sidebar.more"]');
  await page.waitForTimeout(1200);
  return { context, page, state };
}

const CASES = {
  'nothing changed: today\'s sidebar, today\'s More, then Edit sidebar': async browser => {
    const { page, context } = await open(browser);
    same(await items(page), TODAY, 'sidebar');
    await openMore(page);
    same(await more(page), [...TOOLS, 'edit'], 'More');
    ok(await page.$('.c-shell-menu hr'), 'a line stands before Edit sidebar');
    return { page, context };
  },
  'a switch moves an item to More and back, at once; it is saved and still so after a reload': async browser => {
    const { page, context, state } = await open(browser);
    await openPanel(page);
    await flip(page, 'calendar'); await flip(page, 'assistant');
    same(await items(page), ['make', 'search', 'dashboard', 'library', 'progress', 'assistant'], 'sidebar');
    await page.waitForTimeout(1900);
    same(state.meta.cordia.nav, { show: { calendar: false, assistant: true } }, 'saved to the account');
    await page.reload(); await page.waitForSelector('[data-agent-target="sidebar.more"]'); await page.waitForTimeout(800);
    same(await items(page), ['make', 'search', 'dashboard', 'library', 'progress', 'assistant'], 'after a reload');
    await openMore(page);
    same(await more(page), ['calendar', 'write', 'record', 'nclex', 'study', 'edit'], 'More');
    await page.click('[data-agent-target="sidebar.calendar"]');
    await page.waitForURL('**/calendar');
    return { page, context };
  },
  'Reset brings today\'s layout back': async browser => {
    const { page, context, state } = await open(browser, { nav: { show: { search: false }, order: ['progress', 'make'] } });
    same((await items(page))[0], 'progress', 'the saved order');
    await openPanel(page);
    await page.click('.es-foot button');
    same(await items(page), TODAY, 'sidebar');
    ok(await page.$eval('.es-foot button', el => el.disabled), 'Reset has nothing left to do');
    await page.waitForTimeout(1900);
    same(state.meta.cordia.nav, null, 'saved');
    return { page, context };
  },
  'the arrow keys move an item, and its handle keeps the focus': async browser => {
    const { page, context } = await open(browser);
    await openPanel(page);
    await page.focus('.es-row[data-key="dashboard"] .es-grip');
    for (const key of ['ArrowDown', 'ArrowDown']) await page.keyboard.press(key);
    same((await rows(page)).slice(0, 5), ['make', 'search', 'library', 'calendar', 'dashboard'], 'panel');
    same(await page.evaluate(() => document.activeElement.closest('.es-row')?.dataset.key), 'dashboard', 'focus');
    same((await items(page)).slice(2, 5), ['library', 'calendar', 'dashboard'], 'sidebar');
    same(await page.textContent('.es-panel [role="status"]'), 'Today, 5 of 11', 'read out');
    await page.keyboard.press('Escape');
    ok(!(await page.$('.es-scrim:not([inert])')), 'Escape closes it');
    same(await page.evaluate(() => document.activeElement.dataset.agentTarget), 'sidebar.more', 'focus goes back to More');
    return { page, context };
  },
  'dragging a handle moves an item, and every row comes to rest': async browser => {
    const { page, context } = await open(browser);
    await openPanel(page);
    const from = await (await page.$('.es-row[data-key="progress"] .es-grip')).boundingBox();
    await page.mouse.move(from.x + 20, from.y + 22); await page.mouse.down();
    await page.mouse.move(from.x + 20, from.y - 60, { steps: 4 }); await page.mouse.move(from.x + 20, from.y + 22 - 44 * 3, { steps: 4 });
    await page.mouse.up(); await page.waitForFunction(() => !document.querySelector('.es-list[data-moving]'));
    same((await rows(page)).slice(1, 5), ['search', 'progress', 'dashboard', 'library'], 'panel');
    same((await items(page)).slice(1, 5), ['search', 'progress', 'dashboard', 'library'], 'sidebar');
    ok((await page.$$eval('.es-row', list => list.every(el => getComputedStyle(el).transform === 'none'))), 'every row is at rest');
    return { page, context };
  },
  'a hidden page that is open: More is lit and names it, open and folded': async browser => {
    const { page, context } = await open(browser, { path: '/calendar', nav: { show: { calendar: false } } });
    const lit = () => page.$$eval('.c-side [aria-current="page"]', list => list.filter(el => el.getClientRects().length).map(el => el.getAttribute('aria-label')));
    same(await lit(), ['More, Calendar is open'], 'lit');
    ok((await page.textContent('[data-agent-target="sidebar.more"]')).includes('Calendar'), 'named');
    await openMore(page);
    same(await page.$eval('.c-shell-menu [aria-current="page"]', el => el.dataset.agentTarget), 'sidebar.calendar', 'marked in the menu');
    await page.keyboard.press('Escape');
    await page.click('[data-agent-target="sidebar.toggle"]'); await page.waitForTimeout(300);
    same(await lit(), ['More, Calendar is open'], 'lit when folded');
    same(await items(page), TODAY.filter(key => key !== 'calendar'), 'the folded sidebar follows the choice');
    return { page, context };
  },
  'everything hidden: the menu still does it all, and Ctrl K still searches': async browser => {
    const { page, context } = await open(browser, { nav: { show: Object.fromEntries(TODAY.map(key => [key, false])) } });
    same(await items(page), [], 'sidebar');
    await openMore(page);
    same(await more(page), [...TODAY, ...TOOLS, 'edit'], 'More');
    const box = await (await page.$('.c-shell-menu')).boundingBox();
    ok(box.y >= 0 && box.y + box.height <= 900, 'the menu fits the window');
    await page.click('.c-shell-menu [data-agent-target="sidebar.search"]');
    await page.waitForSelector('.c-search-palette'); await page.keyboard.press('Escape'); await page.waitForTimeout(400);
    await page.keyboard.press('Control+k'); await page.waitForSelector('.c-search-palette');
    await page.keyboard.type('edit sidebar'); await page.waitForTimeout(900);
    await page.click('.c-search-palette >> text=Edit sidebar'); await page.waitForSelector('.es-panel');
    await page.keyboard.press('Escape'); await page.waitForTimeout(400);
    await openMore(page); await page.click('.c-shell-menu [data-agent-target="sidebar.make"]');
    await page.waitForSelector('[data-spot="new-options"]');
    return { page, context };
  },
  'a short window: the row being moved by keyboard stays in view, and Reset keeps the focus in the panel': async browser => {
    const session = await open(browser, { height: 560 });
    const { page } = session;
    await openPanel(page);
    await page.focus('.es-row[data-key="make"] .es-grip');
    for (const key of ['End', 'Home']) {
      await page.keyboard.press(key);
      await page.waitForTimeout(100);
      ok(await page.evaluate(() => { const row = document.activeElement.closest('.es-row').getBoundingClientRect(); const list = document.querySelector('.es-list').getBoundingClientRect(); return row.top >= list.top - 1 && row.bottom <= list.bottom + 1; }), `${key}: the row is out of view`);
    }
    await flip(page, 'make');
    await page.click('.es-foot button');
    ok(await page.evaluate(() => Boolean(document.activeElement.closest('.es-panel'))), 'the focus left the panel');
    return session;
  },
  "a page that was already open doesn't undo a choice made in another": async browser => {
    const session = await open(browser);
    const { context, page, state } = session;
    const other = await context.newPage();
    await other.goto(BASE + '/library');
    await other.waitForSelector('[data-agent-target="sidebar.more"]');
    await other.waitForTimeout(1200);
    await openPanel(page);
    await flip(page, 'calendar');
    await page.waitForTimeout(2200);
    ok(!(await items(other)).includes('calendar'), 'the other tab still shows Calendar');
    await other.click('[data-nav-item="progress"]');
    await other.waitForTimeout(2500);
    same(state.meta.cordia.nav, { show: { calendar: false } }, 'the account');
    return session;
  },
  "Cordia's cursor opens More and presses a hidden item there, open and folded": async browser => {
    let last;
    for (const folded of [false, true]) {
      if (last) await last.context.close();
      last = await open(browser, { path: '/progress', folded, nav: { show: { calendar: false } } });
      const { page } = last;
      await page.evaluate(() => {
        window.__clicks = [];
        document.addEventListener('click', event => window.__clicks.push(event.target.closest('[data-agent-target]')?.dataset.agentTarget), true);
      });
      await page.evaluate(() => window.cordiaCursor.walk({ kind: 'page', page: 'calendar', href: '/calendar' }, '/calendar'));
      await page.waitForURL('**/calendar', { timeout: 20000 });
      same(await page.evaluate(() => window.__clicks), ['sidebar.more', 'sidebar.calendar'], folded ? 'folded' : 'open');
    }
    return last;
  },
  'a phone: the panel fits 390px, its switches are 44px rows, and it saves the same choice': async browser => {
    const { page, context, state } = await open(browser, { width: 390, height: 844 });
    await page.evaluate(() => window.dispatchEvent(new Event('cordia:edit-sidebar')));
    await page.waitForSelector('.es-panel'); await page.waitForTimeout(400);
    const box = await (await page.$('.es-panel')).boundingBox();
    ok(box.x === 0 && box.width === 390 && Math.abs(box.y + box.height - 844) < 1, 'it is a sheet from the bottom');
    ok((await page.$$eval('.es-row .c-toggle', list => list.every(el => el.getBoundingClientRect().height >= 44))), '44px');
    same(await rows(page), PHONE, 'Make guide and Search are in the top bar, so they are not listed');
    await page.tap('.es-row[data-key="library"] .c-toggle');
    await page.waitForTimeout(1900);
    same(state.meta.cordia.nav, { show: { library: false } }, 'saved');
    return { page, context };
  },
  'a phone\'s menu: today\'s tiles, More with the rest, and Edit sidebar changes them': async browser => {
    const { page, context } = await open(browser, { width: 390, height: 844 });
    await openMenu(page);
    same(await tiles(page), ['dashboard', 'library', 'calendar', 'progress', 'more'], 'tiles');
    await page.tap('[data-agent-target="menu.more"]');
    same(await under(page), [...TOOLS, 'edit'], 'More');
    ok(await page.$$eval('.phone-menu-places > li > *, .phone-menu-more .c-side-item', list => list.every(el => el.getBoundingClientRect().height >= 44)), '44px');
    await page.tap('[data-agent-target="menu.edit"]');
    await page.waitForSelector('.es-panel'); await page.waitForTimeout(500);
    ok(!(await page.$('.phone-menu')), 'the menu has gone');
    await page.tap('.es-row[data-key="calendar"] .c-toggle'); await page.tap('.es-row[data-key="record"] .c-toggle');
    await page.focus('[aria-label="Move Progress"]'); await page.keyboard.press('Home');
    await page.tap('.es-panel [aria-label="Close"]'); await page.waitForTimeout(400);
    await openMenu(page);
    same(await tiles(page), ['progress', 'dashboard', 'library', 'record', 'more'], 'tiles after');
    await page.tap('[data-agent-target="menu.more"]');
    same(await under(page), ['calendar', 'write', 'nclex', 'study', 'assistant', 'edit'], 'More after');
    await page.tap('[data-agent-target="menu.calendar"]'); await page.waitForURL('**/calendar'); await page.waitForTimeout(500);
    await openMenu(page);
    same(await page.$eval('[data-agent-target="menu.more"]', el => [el.getAttribute('aria-label'), el.getAttribute('aria-current')]), ['More, Calendar is open', 'page'], 'More is lit');
    await page.tap('[data-agent-target="menu.record"]'); await page.waitForSelector('[role="dialog"] >> text=Record');
    return { page, context };
  },
  'a phone with everything switched off: every item is still under More': async browser => {
    const { page, context } = await open(browser, { width: 390, height: 844, nav: { show: Object.fromEntries(TODAY.map(key => [key, false])) } });
    await openMenu(page);
    same(await tiles(page), ['more'], 'tiles');
    await page.tap('[data-agent-target="menu.more"]');
    same(await under(page), [...PHONE, 'edit'], 'More');
    return { page, context };
  },
  'a phone: the cursor opens More in the menu for a hidden page, and presses a tile for one that was added': async browser => {
    const { page, context } = await open(browser, { width: 390, height: 844, nav: { show: { calendar: false, assistant: true } } });
    await page.evaluate(() => { window.__clicks = []; document.addEventListener('click', event => { const t = event.target.closest?.('[data-agent-target]'); if (t) window.__clicks.push(t.dataset.agentTarget); }, true); });
    for (const [name, clicks] of [['calendar', ['phone.menu', 'menu.more', 'menu.calendar']], ['assistant', ['phone.menu', 'menu.assistant']]]) {
      await page.evaluate(key => { window.__clicks = []; window.cordiaCursor.walk({ kind: 'page', page: key, href: '/' + key }, '/' + key); }, name);
      await page.waitForURL('**/' + name, { timeout: 20000 });
      same(await page.evaluate(() => window.__clicks), clicks, name);
      await page.waitForTimeout(1500);
    }
    return { page, context };
  },
  'a phone: Search finds Edit sidebar': async browser => {
    const { page, context } = await open(browser, { width: 390, height: 844 });
    await page.tap('.c-topbar [data-search-button]');
    await page.keyboard.type('edit sidebar');
    await page.tap('[role="option"]:has-text("Edit sidebar"), .cmdk-row:has-text("Edit sidebar")');
    await page.waitForSelector('.es-panel');
    return { page, context };
  },
};

(async () => {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  for (const [name, run] of Object.entries(CASES)) {
    if (!only.test(name)) continue;
    try {
      const { page, context } = await run(browser);
      if (page.errors.length) throw new Error('page errors: ' + page.errors.join(' | '));
      await context.close(); passed += 1; console.log('ok   ' + name);
    } catch (error) { failed += 1; console.log('FAIL ' + name + '\n     ' + error.message.split('\n')[0]); }
  }
  await browser.close();
  console.log(`\n${passed}/${passed + failed} checks passed`);
  process.exit(failed ? 1 : 0);
})();
