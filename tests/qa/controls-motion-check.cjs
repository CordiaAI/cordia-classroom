// The shared controls' motion, in a real browser: what each one does, that it can be interrupted, that the keyboard and a
// finger work, and that reduced motion turns it off (web/styles/controls-motion.css, web/lib/motionMath.mjs).
//   BASE=http://localhost:3201 CHROME=... ONLY=hold node tests/qa/controls-motion-check.cjs (a production build)
const { chromium } = require('playwright');
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3201';
const only = new RegExp(process.env.ONLY || '.');
const ok = (value, what) => { if (!value) throw new Error(what); };
const GUIDE = 'a0000000-0000-4000-8000-000000000001';
const LECTURE = {
  id: 'l1', title: 'Cell energy', lecture_date: '2026-12-10', duration_ms: 1800000, source: 'recorded', folder_id: null, transcript: 'x', analysis: { analyzed: true, summary: ['Cells make ATP.'] },
  segments: ['Mitochondria make ATP.', 'Glycolysis happens in the cytosol.', 'The Krebs cycle makes carriers.'].map((text, i) => ({ start_ms: i * 60000, text })),
};

async function open(browser, path, { reduced = false, phone = false, wait } = {}) {
  const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 }, hasTouch: phone, isMobile: phone, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  const state = createState(true);
  await install(context, state);
  await context.route(/\/api\/lectures\/get/, route => route.fulfill({ json: { lecture: LECTURE, todos: [] } }));
  await context.addInitScript(([token, user]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r');
    localStorage.setItem('cordiaShell', JSON.stringify({ user, on: true }));
  }, [TOKEN, USER]);
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.problems = [];
  page.on('pageerror', error => page.problems.push(error.message));
  page.state = state;
  await page.goto(BASE + path);
  if (wait) await page.waitForSelector(wait);
  await page.waitForTimeout(700);
  return page;
}
const editSidebar = async (browser, options) => {
  const page = await open(browser, '/library', { ...options, wait: '.library' });
  await page.evaluate(() => window.dispatchEvent(new Event('cordia:edit-sidebar')));
  await page.waitForSelector('.es-row'); await page.waitForTimeout(400);
  return page;
};
// Reads something every frame for ms.
const watch = (page, ms, read, arg) => page.evaluate(([time, source, value]) => new Promise(done => {
  const get = eval(`(${source})`); const seen = []; const start = performance.now();
  requestAnimationFrame(function tick(now) { seen.push(get(value)); if (now - start < time) requestAnimationFrame(tick); else done(seen); });
}), [ms, read.toString(), arg]);
const deleteDialog = async (browser, options) => {
  const page = await open(browser, '/guide/' + GUIDE, { ...options, wait: '[data-agent-target="guide.actions"]' });
  await page.click('[data-agent-target="guide.actions"]');
  await page.click('.c-menu [role="menuitem"].is-danger');
  await page.waitForSelector('.confirm-danger'); await page.waitForTimeout(300);
  page.deletes = () => page.state.guides.every(guide => guide.id !== GUIDE);
  return page;
};
const middle = async locator => { const box = await locator.boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2, box]; };

const CASES = {
  'toggle: stretches, lands squashed, ends exactly in place, and turns round when pressed again': async browser => {
    const page = await editSidebar(browser);
    const row = '.es-row[data-key="calendar"]';
    const read = s => { const m = new DOMMatrix(getComputedStyle(document.querySelector(s + ' .c-toggle-track > span')).transform); return [m.e, m.a]; };
    const frames = watch(page, 600, read, row);
    await page.click(row + ' .c-toggle-track');
    const seen = await frames;
    ok(Math.max(...seen.map(f => f[1])) > 1.12, 'it stretches: ' + Math.max(...seen.map(f => f[1])));
    ok(Math.min(...seen.map(f => f[1])) < 0.95, 'it squashes');
    ok(seen.at(-1)[0] === 0 && seen.at(-1)[1] === 1, 'it ends off, round: ' + seen.at(-1));
    await page.click(row + ' .c-toggle-track'); await page.click(row + ' .c-toggle-track');
    await page.waitForTimeout(500);
    ok(!(await page.isChecked(row + ' input')), 'two quick presses end where they started');
    await page.focus(row + ' input'); await page.keyboard.press('Space');
    ok(await page.isChecked(row + ' input'), 'Space switches it');
    return page;
  },
  'toggle: reduced motion jumps': async browser => {
    const page = await editSidebar(browser, { reduced: true });
    await page.click('.es-row[data-key="calendar"] .c-toggle-track');
    ok(!(await page.evaluate(() => document.getAnimations().some(a => a.effect.target?.closest?.('.c-toggle')))), 'nothing runs');
    return page;
  },
  'tabs: the pill glides with a stretch, and a key shows it at once': async browser => {
    const page = await open(browser, '/library', { wait: '.lib-filters .c-seg-pill' });
    const read = () => { const m = new DOMMatrix(getComputedStyle(document.querySelector('.lib-filters .c-seg-pill')).transform); return [m.e, m.a]; };
    const frames = watch(page, 900, read);
    await page.click('[data-agent-target="library.filter.starred"]');
    const seen = await frames;
    const end = await page.$eval('[data-agent-target="library.filter.starred"]', el => el.offsetLeft);
    ok(new Set(seen.map(f => Math.round(f[0]))).size > 5, 'it travels');
    ok(Math.max(...seen.map(f => f[1])) > 1.05, 'it stretches');
    ok(Math.abs(seen.at(-1)[0] - end) < 1 && seen.at(-1)[1] === 1, 'it ends on the tab');
    await page.keyboard.press('ArrowLeft'); await page.waitForTimeout(60);
    ok(!(await page.evaluate(() => document.querySelector('.lib-filters .c-seg-pill').getAnimations().length)), 'no glide from the keyboard');
    return page;
  },
  'menu: grows from its button, goes back into it, and the keyboard opens it at once': async browser => {
    const page = await open(browser, '/library', { wait: '[data-agent-target="library.sort"]' });
    const button = page.locator('[data-agent-target="library.sort"]');
    await button.click();
    const from = await page.$eval('.c-menu.is-floating', menu => { const s = getComputedStyle(menu); const [x, y] = s.transformOrigin.split(' ').map(parseFloat); return [menu.offsetLeft + x, menu.offsetTop + y, s.animationName]; });
    const [x, y] = await middle(button);
    ok(Math.abs(from[0] - x) < 2 && Math.abs(from[1] - y) < 2, `it grows from the button: ${from} not ${x},${y}`);
    ok(from[2] === 'menu-grow', from[2]);
    await page.waitForTimeout(300);
    await page.keyboard.press('Escape');
    ok(await page.$eval('.c-menu.is-floating', menu => menu.inert), 'closing, it takes no clicks');
    await page.waitForTimeout(250);
    ok(!(await page.$('.c-menu.is-floating')), 'then it is gone');
    await page.keyboard.press('Enter'); await page.waitForSelector('.c-menu.is-floating');
    ok(await page.$eval('.c-menu.is-floating', menu => getComputedStyle(menu).animationName === 'none'), 'from the keyboard it is just there');
    return page;
  },
  'menu: More and the account menu grow from their buttons too': async browser => {
    const page = await open(browser, '/library', { wait: '[data-agent-target="sidebar.more"]' });
    for (const [button, menu] of [['[data-agent-target="sidebar.more"]', '.c-shell-menu'], ['.c-side-account', '.acct-menu']]) {
      await page.click(button);
      const [x, y] = await middle(page.locator(button));
      const from = await page.$eval(menu, el => { const s = getComputedStyle(el); const [a, b] = s.transformOrigin.split(' ').map(parseFloat); return [el.offsetLeft + a, el.offsetTop + b, s.animationName]; });
      ok(Math.abs(from[0] - x) < 2 && Math.abs(from[1] - y) < 2 && from[2] === 'menu-grow', `${menu}: ${from} not ${x},${y}`);
      await page.waitForTimeout(300); await page.keyboard.press('Escape'); await page.waitForTimeout(300);
      ok(!(await page.$(menu)), menu + ' closes');
    }
    return page;
  },
  'hold: letting go early does nothing; holding deletes, once': async browser => {
    const page = await deleteDialog(browser);
    const [x, y] = await middle(page.locator('.confirm-danger'));
    await page.mouse.move(x, y); await page.mouse.down(); await page.waitForTimeout(350);
    ok(await page.$eval('.hold-btn-fill', el => new DOMMatrix(getComputedStyle(el).transform).a > 0.2), 'it fills');
    await page.mouse.up(); await page.waitForTimeout(300);
    ok(await page.$('.confirm-danger') && !page.deletes(), 'an early release deletes nothing');
    ok((await page.textContent('.hold-btn-words')).startsWith('Press again to delete'), 'it asks for a second press');
    await page.mouse.down(); await page.waitForTimeout(850); await page.mouse.up(); await page.waitForTimeout(700);
    ok(page.deletes(), 'a full hold deletes');
    return page;
  },
  'hold: sliding off cancels, a double click deletes nothing, a later second press does': async browser => {
    const page = await deleteDialog(browser);
    const [x, y, box] = await middle(page.locator('.confirm-danger'));
    await page.mouse.move(x, y); await page.mouse.down(); await page.waitForTimeout(200);
    await page.mouse.move(x, box.y - 30); await page.waitForTimeout(800); await page.mouse.up();
    ok(!page.deletes() && await page.$('.confirm-danger'), 'sliding off cancels');
    await page.mouse.dblclick(x, y); await page.waitForTimeout(100); await page.mouse.click(x, y); await page.waitForTimeout(300);
    ok(!page.deletes(), 'three quick clicks delete nothing');
    await page.waitForTimeout(500); await page.mouse.click(x, y); await page.waitForTimeout(700);
    ok(page.deletes(), 'the second press, once asked for, deletes');
    return page;
  },
  'hold: Enter deletes; Cancel has the focus first': async browser => {
    const page = await deleteDialog(browser);
    ok(await page.evaluate(() => document.activeElement.textContent === 'Cancel'), 'Cancel is focused');
    await page.keyboard.press('Tab'); await page.keyboard.press('Enter'); await page.waitForTimeout(700);
    ok(page.deletes(), 'Enter deletes');
    return page;
  },
  'hold: a finger, and reduced motion is one plain press': async browser => {
    const phone = await deleteDialog(browser, { phone: true });
    await phone.tap('.confirm-danger'); await phone.waitForTimeout(100);
    ok(!phone.deletes(), 'a tap deletes nothing');
    await phone.waitForTimeout(700); await phone.tap('.confirm-danger'); await phone.waitForTimeout(700);
    ok(phone.deletes(), 'a second tap does');
    await phone.context().close();
    const page = await deleteDialog(browser, { reduced: true });
    ok((await page.innerText('.confirm-danger')).trim() === 'Delete', 'it says Delete');
    await page.click('.confirm-danger'); await page.waitForTimeout(700);
    ok(page.deletes(), 'one press deletes');
    return page;
  },
  'star: the level rises and drains, and it is saved': async browser => {
    const page = await open(browser, '/guide/' + GUIDE, { wait: '[data-agent-target="guide.star"]' });
    const level = () => { const m = new DOMMatrix(getComputedStyle(document.querySelector('[data-agent-target="guide.star"] .liquid-level')).transform); return m.f; };
    ok(await page.evaluate(level) === 26, 'empty');
    const frames = watch(page, 800, level);
    await page.click('[data-agent-target="guide.star"]');
    const seen = await frames;
    ok(seen.some(f => f > 2 && f < 20), 'it rises'); ok(seen.at(-1) === -5, 'full');
    ok(await page.getAttribute('[data-agent-target="guide.star"]', 'aria-pressed') === 'true', 'pressed');
    return page;
  },
  'flashcards: a quick drag swings the card, a short one springs back, up and down is elastic': async browser => {
    const page = await open(browser, '/flashcards/study?guideId=' + GUIDE, { wait: '.fc-top' });
    const [x, y] = await middle(page.locator('.fc-card'));
    await page.mouse.move(x, y); await page.mouse.down();
    for (let i = 1; i <= 8; i += 1) await page.mouse.move(x + i * 11, y + i * 60);
    const held = await page.$eval('.fc-top', el => ({ f: new DOMMatrix(getComputedStyle(el).transform).f, tilt: parseFloat(el.style.getPropertyValue('--tilt')) }));
    ok(held.f > 10 && held.f < 48, 'elastic: ' + held.f); ok(Math.abs(held.tilt) > 0.1, 'it swings: ' + held.tilt);
    await page.mouse.up(); await page.waitForTimeout(800);
    ok(await page.$eval('.fc-top', el => getComputedStyle(el).transform === 'none'), 'back in place');
    ok((await page.textContent('.fc-progress .c-meta')).startsWith('1 /'), 'the same card');
    return page;
  },
  'edit sidebar: a dragged row leans, the list gives past its end, and it all settles': async browser => {
    const page = await editSidebar(browser);
    const first = await page.$eval('.es-row', el => el.dataset.key);
    const [x, y] = await middle(page.locator('.es-row .es-grip').first());
    await page.mouse.move(x, y); await page.mouse.down();
    for (let i = 1; i <= 6; i += 1) { await page.mouse.move(x, y + i * 18); await page.waitForTimeout(12); }
    ok(Math.abs(await page.$eval('.es-row.is-held', el => parseFloat(el.style.getPropertyValue('--tilt')))) > 0.2, 'it leans');
    await page.mouse.move(x, y - 90); await page.waitForTimeout(60);
    const pull = await page.$eval('.es-list', el => new DOMMatrix(getComputedStyle(el).transform).f);
    ok(pull < -4 && pull > -14, 'the list gives: ' + pull);
    await page.mouse.up(); await page.waitForTimeout(1400);
    ok(await page.$eval('.es-list', el => getComputedStyle(el).transform === 'none'), 'the list is back');
    ok(await page.$eval('.es-row', el => el.dataset.key) === first, 'the order is unchanged');
    ok(await page.$$eval('.es-row', rows => rows.every(row => !parseFloat(getComputedStyle(row).rotate || 0))), 'level again');
    return page;
  },
  'library: the card follows the drag and leans; dropped on a class, the guide moves': async browser => {
    const page = await open(browser, '/library', { wait: '.lib-row' });
    const row = page.locator('.lib-row', { hasText: 'Cell Biology Basics' });
    const [x, y] = await middle(row);
    const [tx, ty] = await middle(page.locator('.lib-group').first().locator('.lib-group-head'));
    await page.mouse.move(x, y); await page.mouse.down();
    for (let i = 1; i <= 10; i += 1) { await page.mouse.move(x - i * 16, y + (ty - y) * i / 10); await page.waitForTimeout(16); }
    const read = () => page.$eval('.c-drag-card', el => ({ at: new DOMMatrix(getComputedStyle(el).transform).e, text: el.textContent, lean: parseFloat(el.firstChild.style.rotate) }));
    const { lean } = await read(); await page.mouse.move(x - 160, ty); await page.waitForTimeout(400);
    const card = { ...await read(), lean };
    ok(Math.abs(card.at - (x - 160)) < 2 && card.text === 'Cell Biology Basics', JSON.stringify(card)); ok(Math.abs(card.lean) > 0.3, 'it leans: ' + card.lean);
    await page.mouse.move(tx, ty); await page.mouse.move(tx + 2, ty); await page.mouse.up(); await page.waitForTimeout(800);
    ok(!(await page.$('.c-drag-card')), 'the card is gone');
    ok(page.state.guides.find(g => g.title === 'Cell Biology Basics').folder_id, 'the guide moved');
    return page;
  },
  'glass slider: the lens gives past the end and springs back; the value stays': async browser => {
    const page = await open(browser, '/library', { wait: '.library' });
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:make-it-yours')));
    await page.waitForSelector('.c-slider-thumb'); await page.waitForTimeout(500);
    await page.locator('.c-slider-track').first().scrollIntoViewIfNeeded();
    const track = await page.locator('.c-slider-track').first().boundingBox();
    await page.mouse.move(track.x + track.width / 2, track.y + 3); await page.mouse.down();
    await page.mouse.move(track.x + track.width + 80, track.y + 3, { steps: 5 }); await page.waitForTimeout(400);
    const lens = () => page.locator('.c-slider-lens').first().evaluate(el => new DOMMatrix(getComputedStyle(el).transform).e);
    const pulled = await lens(); ok(pulled > 5 && pulled < 13, 'it gives: ' + pulled);
    const value = await page.locator('.c-slider-thumb').first().getAttribute('aria-valuenow');
    await page.mouse.up(); await page.waitForTimeout(600);
    ok(Math.abs(await lens()) < 0.1, 'it is back'); ok(value === await page.locator('.c-slider-thumb').first().getAttribute('aria-valuemax') || value === '100', 'at the end: ' + value);
    return page;
  },
  ...Object.fromEntries([false, true].map(phone => [`plan: the skeleton hands over in place, with no empty frame (${phone ? 'phone' : 'desktop'})`, async browser => {
    const page = await open(browser, '/library', { phone });
    let release; const held = new Promise(done => { release = done; });
    await page.context().route(/\/billing\/status/, async route => { await held; await route.fallback(); });
    await page.goto(BASE + '/settings?section=plan'); await page.waitForSelector('.plan-skel'); await page.waitForTimeout(400);
    const frames = watch(page, 900, () => {
      const box = s => document.querySelector(s)?.getBoundingClientRect();
      const now = box('.billing-current-plan'); const tops = s => [...document.querySelectorAll(s)].map(el => Math.round(el.getBoundingClientRect().top));
      return { skel: Boolean(document.querySelector('.plan-skel')), real: Boolean(now), cards: tops('.billing-plans > *'), were: tops('.plan-skel-plans > *'), rows: tops('.plan-features li'), rowsWere: tops('.plan-skel-item') };
    });
    release();
    const seen = await frames;
    ok(seen.every(f => f.skel || f.real), 'never empty'); ok(seen.some(f => f.skel && f.real), 'both at once'); ok(!seen.at(-1).skel, 'the skeleton leaves');
    const both = seen.find(f => f.skel && f.real);
    const near = (a, b) => a.length === b.length && a.every((top, i) => Math.abs(top - b[i]) <= 2);
    ok(near(both.cards, both.were), `the cards don't move: ${both.were} then ${both.cards}`);
    ok(near(both.rows, both.rowsWere), `nor their lines: ${both.rowsWere} then ${both.rows}`);
    return page;
  }])),
  'save: the button closes to a ring, opens on Saved, then is Save again': async browser => {
    const page = await open(browser, '/library');
    await page.context().route(/\/explanation-preference/, async route => { if (route.request().method() === 'PUT') { await new Promise(done => setTimeout(done, 900)); await route.fulfill({ json: { text: 'Short' }, headers: { 'access-control-allow-origin': '*' } }); } else await route.fallback(); });
    await page.goto(BASE + '/settings?section=tutor'); await page.waitForSelector('#explain-preference:enabled');
    await page.fill('#explain-preference', 'Short');
    const button = page.locator('[data-agent-target="settings.explain-style.save"]');
    const wide = (await button.boundingBox()).width;
    await button.click(); await button.dispatchEvent('click');
    await page.waitForTimeout(650);
    ok(await button.getAttribute('data-face') === 'busy' && await button.getAttribute('aria-busy') === 'true', 'the ring');
    ok((await button.boundingBox()).width === wide, 'its box never changes');
    ok(await button.evaluate(el => el === document.activeElement), 'it keeps the focus');
    await page.waitForSelector('[data-face="done"]'); ok((await button.innerText()).includes('Saved'), 'Saved');
    await page.waitForTimeout(1700); ok(await button.getAttribute('data-face') === 'idle' && await button.isDisabled(), 'Save, with nothing left to save');
    return page;
  },
  'transcript search: unrolls with the focus, finds, and rolls up; the keyboard opens it at once': async browser => {
    const page = await open(browser, '/lecture/l1', { wait: '#lecture-transcript' });
    await page.click('section[aria-labelledby="lecture-transcript"] button');
    const find = page.locator('.search-unroll-button'); await find.click();
    ok(await page.evaluate(() => document.activeElement.matches('.search-unroll input')), 'the field has the focus');
    await page.keyboard.type('krebs'); await page.waitForTimeout(350);
    ok(await page.locator('.lecture-line').count() === 1, 'it finds');
    await page.keyboard.press('Escape'); await page.waitForTimeout(350);
    ok(await page.locator('.lecture-line').count() === 3 && await find.evaluate(el => el === document.activeElement), 'Escape clears it and goes back to the button');
    await page.keyboard.press('Enter'); ok(await page.$('.search-unroll.is-open.is-keyed'), 'instant from the keyboard');
    await page.click('#lecture-transcript'); await page.waitForTimeout(100);
    ok(!(await page.$('.search-unroll.is-open')), 'left empty, it rolls up');
    return page;
  },
  'reduced motion: nothing in this file moves': async browser => {
    const page = await open(browser, '/library', { reduced: true, wait: '[data-agent-target="library.sort"]' });
    await page.click('[data-agent-target="library.sort"]');
    ok(await page.$eval('.c-menu.is-floating', menu => getComputedStyle(menu).animationName === 'none'), 'menus');
    await page.keyboard.press('Escape'); ok(!(await page.$('.c-menu.is-floating')), 'gone at once');
    await page.locator('.lib-star').first().click();
    ok(!(await page.evaluate(() => document.getAnimations().some(a => a.playState === 'running' && a.effect.target?.closest?.('.lib-star svg')))), 'the star');
    return page;
  },
};

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  let passed = 0; let failed = 0;
  const names = Object.keys(CASES).filter(name => only.test(name));
  await Promise.all(Array.from({ length: 3 }, async () => {
    for (let name = names.shift(); name; name = names.shift()) {
      let page;
      try { page = await CASES[name](browser); ok(!page.problems.length, 'page error: ' + page.problems[0]); passed += 1; console.log('ok   ' + name); }
      catch (error) { failed += 1; console.log(`FAIL ${name}\n     ${error.message.split('\n')[0]}`); }
      await page?.context().close().catch(() => {});
    }
  }));
  await browser.close();
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
