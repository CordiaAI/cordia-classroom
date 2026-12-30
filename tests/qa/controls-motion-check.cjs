// The shared controls' motion, in a real browser: what each one does, that it can be interrupted, that the keyboard and a
// finger work, and that reduced motion turns it off (web/lib/physics, web/styles/controls-motion.css).
//   BASE=http://localhost:3201 CHROME=... ONLY=menu node tests/qa/controls-motion-check.cjs (a production build)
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
const middle = async locator => { const box = await locator.boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2, box]; };

const settled = (page, selector) => page.waitForFunction(s => !document.querySelector(s)?.closest('[data-moving]') && !document.querySelector(s)?.querySelector('[data-moving]'), selector);

const CASES = {
  'toggle: stretches, lands squashed, ends exactly in place, and turns round when pressed again': async browser => {
    const page = await editSidebar(browser);
    const row = '.es-row[data-key="calendar"]';
    const frames = watch(page, 700, s => { const thumb = document.querySelector(s + ' .c-toggle-track > span'); return parseFloat(getComputedStyle(thumb).width); }, row);
    await page.click(row + ' .c-toggle-track');
    const seen = await frames;
    ok(Math.max(...seen) > 22, 'it stretches: ' + Math.max(...seen));
    ok(Math.min(...seen) < 19, 'it squashes: ' + Math.min(...seen));
    await settled(page, row);
    ok(!(await page.isChecked(row + ' input')) && !(await page.$eval(row + ' .c-toggle-track > span', el => el.getAttribute('style'))), 'off, and the stylesheet has it again');
    await page.click(row + ' .c-toggle-track'); await page.click(row + ' .c-toggle-track');
    await settled(page, row);
    ok(!(await page.isChecked(row + ' input')), 'two quick presses end where they started');
    const [x, y] = await middle(page.locator(row + ' .c-toggle-track'));
    await page.mouse.move(x - 9, y); await page.mouse.down(); await page.mouse.move(x + 14, y, { steps: 6 }); await page.mouse.up();
    ok(await page.isChecked(row + ' input'), 'dragged across, it is on');
    await page.focus(row + ' input'); await page.keyboard.press('Space');
    ok(!(await page.isChecked(row + ' input')), 'Space switches it');
    return page;
  },
  'tabs: the glass stretches on the way, can be dragged and thrown, and a key shows it at once': async browser => {
    const page = await open(browser, '/library', { wait: '.lib-filters .c-seg-pill' });
    const read = () => { const p = document.querySelector('.lib-filters .c-seg-pill'); return [new DOMMatrix(getComputedStyle(p).transform).e, p.offsetWidth]; };
    const place = name => page.$eval(`[data-agent-target="library.filter.${name}"]`, el => [el.offsetLeft, el.offsetWidth]);
    const on = async (name, what) => { const [left, width] = await place(name); const [at, wide] = await page.evaluate(read); ok(Math.abs(at - left) < 1 && Math.abs(wide - width) < 2, `${what}: ${at},${wide} not ${left},${width}`); };
    const frames = watch(page, 900, read);
    await page.click('[data-agent-target="library.filter.starred"]');
    const seen = await frames;
    const [, width] = await place('starred');
    ok(new Set(seen.map(f => Math.round(f[0]))).size > 5, 'it travels');
    ok(Math.max(...seen.map(f => f[1])) > width * 1.3, 'it stretches');
    await settled(page, '.lib-filters'); await on('starred', 'it ends on the tab');
    const [x, y] = await middle(page.locator('[data-agent-target="library.filter.starred"]'));
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x - 150, y, { steps: 8 }); await page.waitForTimeout(150); await page.mouse.up();
    await settled(page, '.lib-filters');
    const chosen = await page.$eval('.lib-filters [aria-selected="true"], .lib-filters [aria-checked="true"], .lib-filters [aria-pressed="true"]', el => el.dataset.agentTarget);
    ok(chosen !== 'library.filter.starred', 'a drag chooses another tab'); await on(chosen.split('.').pop(), 'under it');
    await page.focus(`[data-agent-target="${chosen}"]`); await page.keyboard.press('Home'); await page.waitForTimeout(40);
    ok(!(await page.$('.lib-filters[data-moving]')), 'no travel from the keyboard');
    return page;
  },
  'menu: it is its button opening and closing, and the keyboard opens it at once': async browser => {
    const page = await open(browser, '/library', { wait: '[data-agent-target="library.sort"]' });
    const button = page.locator('[data-agent-target="library.sort"]');
    const box = await button.boundingBox();
    const frames = watch(page, 700, () => { const r = document.querySelector('.c-menu.is-floating')?.getBoundingClientRect(); return r && [r.left, r.top, r.width, r.height]; });
    await button.click();
    const seen = (await frames).filter(Boolean);
    ok(seen[0][2] < box.width * 2.2 && seen[0][3] < box.height * 2.2, 'it starts as the button: ' + seen[0]);
    ok(seen.at(-1)[2] > 140, 'it opens'); ok(new Set(seen.map(f => Math.round(f[3]))).size > 3, 'on the way it has every size between');
    const back = watch(page, 700, () => { const menu = document.querySelector('.c-menu.is-floating'); return menu && [Math.round(menu.getBoundingClientRect().height), menu.inert]; });
    await button.click();
    const shut = (await back).filter(f => f && f[1]);
    ok(new Set(shut.map(f => f[0])).size > 1, 'it runs back into its button, and takes no clicks on the way: ' + shut.map(f => f[0]));
    await page.waitForSelector('.c-menu.is-floating', { state: 'detached' });
    ok(await button.evaluate(el => el === document.activeElement), 'the button has the focus');
    await page.keyboard.press('Enter'); await page.waitForSelector('.c-menu.is-floating');
    ok(await page.$eval('.c-menu.is-floating', menu => !menu.style.width && menu.offsetWidth > 140), 'from the keyboard it is just there');
    return page;
  },
  'menu: More, the account menu and a row’s ⋯ too, and a second tap turns it round': async browser => {
    const page = await open(browser, '/library', { wait: '[data-agent-target="sidebar.more"]' });
    for (const [button, menu] of [['[data-agent-target="sidebar.more"]', '.c-shell-menu'], ['.c-side-account', '.acct-menu'], ['.lib-row [aria-haspopup="menu"]', '.c-menu.is-floating']]) {
      const at = page.locator(button).first();
      const box = await at.boundingBox();
      await at.click(); await page.waitForSelector(menu);
      await page.waitForTimeout(700);
      const full = await page.locator(menu).boundingBox();
      ok(full.height > box.height, menu + ' opens');
      await page.keyboard.press('Escape'); await page.waitForSelector(menu, { state: 'detached' });
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); await page.waitForTimeout(90);
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForSelector(menu, { state: 'detached' }).catch(() => {}); // a slow machine takes longer over the way back
      ok(!(await page.$(menu)) && !(await page.$('[role="alertdialog"]')) && new URL(page.url()).pathname === '/library', menu + ': a double tap opens and closes it, and chooses nothing');
    }
    return page;
  },
  'menu: opened again on its way back it turns round, and starts at its first level': async browser => {
    const page = await open(browser, '/library', { wait: '[data-agent-target="library.sort"]' });
    // Real presses: the button is a little smaller while it is held down.
    const [x, y] = await middle(page.locator('[data-agent-target="library.sort"]'));
    const press = async () => { await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.up(); };
    const high = () => page.$eval('.c-menu.is-floating', menu => menu.getBoundingClientRect().height);
    await press(); await page.waitForTimeout(900); const full = await high();
    const frames = watch(page, 1100, () => document.querySelector('.c-menu.is-floating')?.getBoundingClientRect().height || 0);
    await press(); await page.waitForTimeout(110); await press();
    const seen = await frames; const low = seen.indexOf(Math.min(...seen));
    const turned = { full, next: seen[low + 1], low: seen[low], end: seen.at(-1) };
    ok(turned.low > 0, 'it never left the page');
    ok(turned.next < turned.full * 0.9 && Math.abs(turned.end - turned.full) < 1, `it grows again from where it was: ${JSON.stringify(turned)}`);
    // Pressed in the very moment it is done closing, before it is off the page: it opens to its full size again.
    const late = await page.evaluate(async () => {
      const el = document.querySelector('[data-agent-target="library.sort"]'); const menu = document.querySelector('.c-menu.is-floating');
      const press = () => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      const wait = ms => new Promise(done => setTimeout(done, ms));
      let hit = false;
      new MutationObserver(() => { if (!hit && !el.style.opacity && menu.isConnected && menu.style.height) { hit = true; press(); } }).observe(el, { attributes: true, attributeFilter: ['style'] });
      press(); await wait(1500);
      return { hit, high: document.querySelector('.c-menu.is-floating')?.getBoundingClientRect().height || 0 };
    });
    ok(!late.high || Math.abs(late.high - full) < 1, `full size, or shut: ${JSON.stringify(late)}`);
    if (late.high) await page.keyboard.press('Escape');
    await page.waitForSelector('.c-menu.is-floating', { state: 'detached' });
    const row = page.locator(`[data-row="guide:${GUIDE}"] [aria-haspopup="menu"]`);
    await row.click(); await page.getByRole('menuitem', { name: /class/i }).first().click(); await page.waitForSelector('.c-menu-back');
    await page.waitForTimeout(300); await page.mouse.click(700, 20); await row.click(); await page.waitForTimeout(700);
    ok(await page.locator('.c-menu.is-floating').count() === 1 && !await page.locator('.c-menu-back').count(), 'the first level');
    return page;
  },
  'menu: a second tap that lands on the opening glass runs it back with its motion, and one where the button used to be is the row’s': async browser => {
    const page = await open(browser, '/library', { wait: '[data-agent-target="sidebar.more"]' });
    for (const [button, menu] of [['[data-agent-target="library.sort"]', '.c-menu.is-floating'], ['[data-agent-target="sidebar.more"]', '.c-shell-menu'], ['.c-side-account', '.acct-menu']]) {
      // Presses the button and, while it opens, the glass over it. moved: the page has moved on in between.
      const second = moved => page.evaluate(async ([b, m, away]) => {
        const frames = async n => { for (let i = 0; i < n; i += 1) await new Promise(requestAnimationFrame); };
        const el = document.querySelector(b); const box = el.getBoundingClientRect();
        const press = target => target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 }));
        press(el); await new Promise(done => setTimeout(done, 90));
        const glass = document.querySelector(m); let got = 0;
        glass.addEventListener('click', () => { got += 1; });
        if (away) el.style.translate = '0 -300px';
        press(glass); await frames(2);
        el.style.translate = '';
        return { got, there: glass.isConnected, closing: glass.inert };
      }, [button, menu, moved]);
      const back = await second(false);
      ok(!back.got && back.there && back.closing, `${menu}: on its way back, not just gone ${JSON.stringify(back)}`);
      await page.waitForSelector(menu, { state: 'detached' });
      const row = await second(true);
      ok(row.got === 1 && !row.closing, `${menu}: the glass gets the tap ${JSON.stringify(row)}`);
      await page.keyboard.press('Escape'); await page.waitForSelector(menu, { state: 'detached' });
    }
    // A 988 reply that comes up over the button keeps its own taps (its links call and text).
    const reply = await page.evaluate(async () => {
      const el = document.querySelector('[data-agent-target="library.sort"]'); const box = el.getBoundingClientRect(); const at = { bubbles: true, cancelable: true, detail: 1, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
      const card = document.body.appendChild(document.createElement('div')); card.className = 'crisis-card-host'; const link = card.appendChild(document.createElement('button'));
      let got = 0; link.addEventListener('click', () => { got += 1; });
      el.dispatchEvent(new MouseEvent('click', at)); await new Promise(done => setTimeout(done, 60)); link.dispatchEvent(new MouseEvent('click', at)); card.remove();
      return got;
    });
    ok(reply === 1, 'a 988 reply over the button keeps its taps');
    return page;
  },
  'star: the liquid rises and settles, and it is saved': async browser => {
    const page = await open(browser, '/guide/' + GUIDE, { wait: '[data-agent-target="guide.star"]' });
    const star = '[data-agent-target="guide.star"] .liquid';
    const frames = watch(page, 500, s => Boolean(document.querySelector(s + ' .liquid-live')), star);
    await page.click('[data-agent-target="guide.star"]');
    ok((await frames).some(Boolean), 'it is liquid while it moves');
    await page.waitForFunction(s => !document.querySelector(s + '[data-moving]'), star);
    ok(await page.$(star + '.is-filled') && await page.getAttribute('[data-agent-target="guide.star"]', 'aria-pressed') === 'true', 'full, and pressed');
    return page;
  },
  'flashcards: swings from the hand, springs back, a throw answers at once and the next card is ready': async browser => {
    const page = await open(browser, '/flashcards/study?guideId=' + GUIDE, { wait: '.fc-top' });
    const [x, y] = await middle(page.locator('[data-spot=flashcard]'));
    const count = () => page.textContent('.fc-progress .c-meta');
    const words = () => page.textContent('[data-spot=flashcard] .fc-front p');
    const first = await words();
    await page.mouse.move(x, y - 80); await page.mouse.down();
    for (let i = 1; i <= 8; i += 1) { await page.mouse.move(x + i * 8, y - 80); await page.waitForTimeout(12); }
    ok(await page.$eval('.fc-top[data-rank="0"]', el => /rotate\((?!0deg)/.test(el.style.transform)), 'it swings');
    await page.waitForTimeout(200); await page.mouse.up(); await page.waitForTimeout(1500);
    ok(await page.$eval('.fc-top[data-rank="0"]', el => !el.getAttribute('style')), 'back in place'); ok((await count()).startsWith('1 /') && !(await page.$('.is-flipped')), 'the same card, not turned');
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 170, y, { steps: 5 }); await page.mouse.up(); await page.waitForTimeout(40);
    ok((await count()).startsWith('2 /') && await words() !== first, 'thrown right, it counts at once');
    await page.keyboard.press('Space'); await page.keyboard.press('2'); await page.keyboard.press('Space'); await page.keyboard.press('1');
    ok((await count()).startsWith('3 /'), 'and the keys do not wait for a card to land');
    await page.waitForTimeout(1800); ok(await page.locator('.fc-top').count() === 3, 'the thrown cards are gone');
    return page;
  },
  'flashcards: the last card, sent back, is there again in its place, and can be thrown once more': async browser => {
    const page = await open(browser, '/flashcards/study?guideId=' + GUIDE, { wait: '.fc-top' });
    const left = async () => { const [now, all] = (await page.textContent('.fc-progress .c-meta')).match(/\d+/g).map(Number); return all - now; };
    while (await left()) { await page.keyboard.press('Space'); await page.keyboard.press('2'); await page.waitForTimeout(60); }
    await page.waitForTimeout(1200);
    const [x, y] = await middle(page.locator('[data-spot=flashcard]'));
    for (let i = 0; i < 2; i += 1) {
      await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x - 170, y, { steps: 5 }); await page.mouse.up();
      await page.waitForTimeout(1800);
      const [now] = await middle(page.locator('[data-spot=flashcard]'));
      ok(Math.abs(now - x) < 1 && await page.locator('.fc-top').count() === 1, 'back in the middle: ' + (now - x));
    }
    return page;
  },
  'menu: sizes the page set are still there once it has opened': async browser => {
    const page = await open(browser, '/tutor', { wait: '.tutor-select-trigger' });
    await page.click('.tutor-select-trigger'); await page.waitForSelector('.tutor-select-options'); await page.waitForTimeout(1300);
    const size = () => page.$eval('.tutor-select-options', el => ({ width: el.style.width, high: el.style.maxHeight, moved: el.style.transform }));
    const clicked = await size();
    await page.keyboard.press('Escape'); await page.waitForTimeout(900);
    await page.focus('.tutor-select-trigger'); await page.keyboard.press('Enter'); await page.waitForSelector('.tutor-select-options'); await page.waitForTimeout(200);
    const keyed = await size();
    ok(clicked.width.endsWith('px') && !clicked.moved && JSON.stringify(clicked) === JSON.stringify(keyed), 'the same as from the keyboard: ' + JSON.stringify([clicked, keyed]));
    return page;
  },
  'toggle: a phone that sends its click late does not switch it twice': async browser => {
    const page = await editSidebar(browser);
    await page.evaluate(async () => {
      const rail = document.querySelector('.es-row[data-key="calendar"] .c-toggle-track'); const box = rail.getBoundingClientRect();
      const send = (type, x) => rail.dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true, pointerId: 7, pointerType: 'touch', button: 0, buttons: 1, clientX: box.left + x, clientY: box.top + 8 }));
      send('pointerdown', 28); send('pointermove', 18); send('pointermove', 8); send('pointerup', 8);
      await new Promise(done => setTimeout(done, 120));
      rail.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    await page.waitForTimeout(500);
    ok(!(await page.isChecked('.es-row[data-key="calendar"] input')), 'it is off');
    return page;
  },
  'edit sidebar: the list gives past its end with the pane, and it all settles; a dropped row stays dropped': async browser => {
    const page = await editSidebar(browser);
    const order = () => page.$$eval('.es-row', rows => rows.map(row => row.dataset.key));
    const before = await order();
    const tall = (await page.locator('.es-panel').boundingBox()).height;
    const [x, y] = await middle(page.locator('.es-row .es-grip').nth(1));
    const end = await page.locator('.es-row').last().boundingBox();
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x, end.y + 160, { steps: 14 }); await page.waitForTimeout(400);
    const given = (await page.locator('.es-panel').boundingBox()).height - tall;
    ok(given > 14 && given < 60, 'the pane gives: ' + given);
    ok(await page.evaluate(() => document.querySelector('.es-foot').getBoundingClientRect().top >= document.querySelector('.es-row[data-held]').getBoundingClientRect().bottom - 6), 'the row stays clear of Reset');
    await page.mouse.up(); await page.waitForFunction(() => !document.querySelector('.es-list[data-moving]'));
    const after = await order();
    ok(after.at(-1) === before[1] && after.length === before.length, 'the row is last');
    ok(await page.$$eval('.es-panel, .es-foot, .es-row', nodes => nodes.every(el => !el.getAttribute('style'))), 'nothing is left on the page');
    await page.focus('.es-row:last-child .es-grip'); await page.keyboard.press('ArrowUp'); await page.waitForTimeout(100);
    ok((await order()).at(-2) === before[1], 'the arrow keys move it');
    return page;
  },
  'library: the row itself is carried; dropped on a class the guide moves, let go elsewhere it goes home': async browser => {
    const page = await open(browser, '/library', { wait: '.lib-row' });
    const row = page.locator('.lib-row', { hasText: 'Cell Biology Basics' });
    const [x, y] = await middle(row);
    const [tx, ty] = await middle(page.locator('.lib-group').first().locator('.lib-group-head'));
    await page.mouse.move(x, y); await page.mouse.down();
    for (let i = 1; i <= 10; i += 1) { await page.mouse.move(x - i * 16, y - i * 3); await page.waitForTimeout(16); }
    ok((await page.textContent('.c-carried')).includes('Cell Biology Basics') && await row.first().evaluate(el => getComputedStyle(el).opacity === '0'), 'there is one of it, in the hand');
    await page.mouse.move(5, 5, { steps: 4 }); await page.mouse.up(); await page.waitForSelector('.c-carried', { state: 'detached' });
    ok(await row.evaluate(el => getComputedStyle(el).opacity === '1') && !page.state.guides.find(g => g.title === 'Cell Biology Basics').folder_id, 'home again');
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x - 40, y - 10, { steps: 4 }); await page.mouse.move(tx, ty, { steps: 6 }); await page.mouse.move(tx + 2, ty); await page.mouse.up();
    await page.waitForSelector('.c-carried', { state: 'detached' }); await page.waitForTimeout(400);
    ok(page.state.guides.find(g => g.title === 'Cell Biology Basics').folder_id, 'the guide moved');
    ok(await page.locator('.lib-row', { hasText: 'Cell Biology Basics' }).evaluate(el => getComputedStyle(el).opacity === '1'), 'and shows');
    return page;
  },
  'glass slider: the track gives past its end and twangs back; the value stays; a key is instant': async browser => {
    const page = await open(browser, '/library', { wait: '.library' });
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:make-it-yours')));
    await page.waitForSelector('.is-glass .c-slider-thumb'); await page.waitForTimeout(500);
    const slider = page.locator('.c-slider.is-glass, .is-glass .c-slider').first();
    await slider.scrollIntoViewIfNeeded();
    const track = await slider.locator('.c-slider-track').boundingBox();
    const thumb = slider.locator('.c-slider-thumb');
    const lens = async () => { const box = await slider.locator('.c-slider-lens').boundingBox(); return box.x + box.width / 2 - track.x - track.width; };
    await page.mouse.move(track.x + track.width / 2, track.y + 3); await page.mouse.down();
    await page.mouse.move(track.x + track.width + 80, track.y + 3, { steps: 5 }); await page.waitForTimeout(400);
    const pulled = await lens(); ok(pulled > 5, 'it gives: ' + pulled);
    await page.mouse.up(); await page.waitForFunction(() => !document.querySelector('.c-slider[data-moving]'));
    ok(Math.abs(await lens()) < 0.6, 'it is back: ' + await lens()); ok(await thumb.getAttribute('aria-valuenow') === await thumb.getAttribute('aria-valuemax'), 'at the end');
    await thumb.focus(); 
    const after = watch(page, 400, () => Boolean(document.querySelector('.c-slider[data-moving]')));
    await page.keyboard.press('Home');
    ok((await after).filter(Boolean).length <= 2 && await thumb.getAttribute('aria-valuenow') === await thumb.getAttribute('aria-valuemin'), 'a key does not travel');
    return page;
  },
  ...Object.fromEntries([false, true].map(phone => [`plan: the skeleton hands over in place, with no empty frame (${phone ? 'phone' : 'desktop'})`, async browser => {
    const page = await open(browser, '/library', { phone });
    let release; const held = new Promise(done => { release = done; });
    await page.context().route(/\/billing\/status/, async route => { await held; await route.fallback(); });
    await page.goto(BASE + '/settings?section=plan'); await page.waitForSelector('.plan-skel'); await page.waitForTimeout(400);
    const frames = watch(page, 2200, () => {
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
    const find = page.locator('.search-unroll-button');
    await find.click();
    ok(await page.evaluate(() => document.activeElement.matches('.search-unroll input')), 'the field has the focus');
    ok(await page.$('.search-unroll[data-moving]'), 'it rolls');
    await page.keyboard.type('krebs'); await page.waitForTimeout(900);
    ok(await page.locator('.lecture-line').count() === 1 && await page.inputValue('.search-unroll input') === 'krebs', 'it finds, and no letter is lost on the way');
    await page.keyboard.press('Escape'); await page.waitForTimeout(100);
    ok(await page.locator('.lecture-line').count() === 3 && await find.evaluate(el => el === document.activeElement), 'Escape clears it and goes back to the button');
    await page.keyboard.press('Enter'); await page.waitForTimeout(40); ok(await page.$('.search-unroll.is-open:not([data-moving])'), 'instant from the keyboard');
    await page.click('#lecture-transcript'); await page.waitForTimeout(100);
    ok(!(await page.$('.search-unroll.is-open')), 'left empty, it rolls up');
    return page;
  },
  'reduced motion: everything ends in the same place, on the next frame': async browser => {
    const page = await open(browser, '/library', { reduced: true, wait: '[data-agent-target="library.sort"]' });
    await page.click('[data-agent-target="library.sort"]'); await page.waitForTimeout(50);
    ok(await page.$eval('.c-menu.is-floating', menu => !menu.style.width && menu.offsetWidth > 140), 'menus');
    await page.keyboard.press('Escape'); await page.waitForTimeout(50); ok(!(await page.$('.c-menu.is-floating')), 'gone at once');
    await page.locator('.lib-star').first().click(); await page.waitForTimeout(150);
    ok(!(await page.$('.liquid[data-moving]')), 'the star');
    await page.click('[data-agent-target="library.filter.starred"]'); await page.waitForTimeout(50);
    ok(!(await page.$('.lib-filters[data-moving]')), 'tabs');
    await page.evaluate(() => window.dispatchEvent(new Event('cordia:edit-sidebar'))); await page.waitForSelector('.es-row');
    await page.click('.es-row[data-key="calendar"] .c-toggle-track'); await page.waitForTimeout(50);
    ok(!(await page.$('.c-toggle-track[data-moving]')) && !(await page.isChecked('.es-row[data-key="calendar"] input')), 'toggles');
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
