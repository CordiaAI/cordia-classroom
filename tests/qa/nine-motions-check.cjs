// The app's nine larger motions, in a real browser: each one plays, leaves nothing behind, can be interrupted, and with
// reduced motion shows the end at once (web/lib/physics, web/styles/controls-motion.css).
//   BASE=http://localhost:3201 CHROME=... ONLY=chat PHONE=1 DARK=1 node tests/qa/nine-motions-check.cjs (a production build)
const { chromium } = require('playwright');
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3201';
const only = new RegExp(process.env.ONLY || '.');
const PHONE = Boolean(process.env.PHONE);
const DARK = Boolean(process.env.DARK);
const GUIDE = 'a0000000-0000-4000-8000-000000000001';
const CORS = { 'access-control-allow-origin': '*' };
const ok = (value, what) => { if (!value) throw new Error(what); };
const wait = ms => new Promise(done => setTimeout(done, ms));

async function open(browser, path, { state = createState(true), reduced = false, routes, ready, time } = {}) {
  const context = await browser.newContext({ viewport: PHONE ? { width: 390, height: 844 } : { width: 1360, height: 860 }, hasTouch: PHONE, isMobile: PHONE, colorScheme: DARK ? 'dark' : 'light', reducedMotion: reduced ? 'reduce' : 'no-preference' });
  if (DARK) { state.meta = state.meta || {}; state.meta.cordia = { ...state.meta.cordia, look: { ...state.meta.cordia?.look, appearance: 'dark' } }; }
  await install(context, state);
  await routes?.(context);
  await context.addInitScript(([token, user]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r');
    localStorage.setItem('cordiaShell', JSON.stringify({ user, on: true }));
    // What moved: the most drawing layers and moving elements seen at once.
    window.seen = { layers: 0, moving: 0 };
    const look = () => {
      window.seen.layers = Math.max(window.seen.layers, document.querySelectorAll('.motion-overlay').length);
      window.seen.moving = Math.max(window.seen.moving, document.querySelectorAll('[data-moving], [data-rising], .cc-opening, .cal-leaving, .merge-stage.is-poured').length);
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  }, [TOKEN, USER]);
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.problems = [];
  page.on('pageerror', error => page.problems.push(error.message));
  page.state = state;
  if (time) await page.clock.setFixedTime(new Date(time));
  await page.goto(BASE + path);
  if (ready) await page.waitForSelector(ready);
  await wait(800);
  return page;
}
const seen = page => page.evaluate(() => { const was = window.seen; window.seen = { layers: 0, moving: 0 }; return was; });
const layers = page => page.locator('.motion-overlay').count();
// Nothing is left of a motion: no layer, no mark.
const calm = async (page, what, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(100)) if (await page.evaluate(() => !document.querySelector('.motion-overlay, [data-rising], [data-sending], .cc-opening, .cal-leaving'))) return;
  throw new Error(`${what}: something is left behind`);
};

const send = async (page, text) => { await page.fill('.composer-box', text); await page.keyboard.press('Enter'); };
const chat = async (browser, options) => {
  const state = createState(true); state.chatsApi = 'full';
  const page = await open(browser, '/home', { ...options, state, ready: '.composer-box' });
  await send(page, 'How does the heart pump blood?'); await page.waitForSelector('.composer.is-chat'); await wait(1800);
  await seen(page);
  return page;
};
const said = page => page.locator('.cordia-tutor-message.user').count();

const lectures = options => async browser => {
  const make = (id, title, day) => ({ id, title, lecture_date: `2026-12-${day}`, created_at: `2026-12-${day}`, duration_ms: 1800000, folder_id: 'f0000000-0000-4000-8000-000000000001', source: 'recorded' });
  const list = [make('l1', 'Kidneys, part 1', '09'), make('l2', 'Kidneys, part 2', '10'), make('l3', 'Heart sounds', '04')];
  const page = await open(browser, '/lecture/l1', { ...options, ready: '.lecture-title', routes: async context => {
    await options?.none?.(context);
    await context.route(/\/api\/lectures\/get/, route => route.fulfill({ json: { lecture: { ...list[0], transcript: 'x', analysis: { analyzed: true, summary: ['Kidneys filter blood.'] }, segments: [{ start_ms: 0, text: 'Kidneys filter blood.' }] }, todos: [] } }));
    await context.route(/\/api\/lectures\/list/, route => route.fulfill({ json: { lectures: list } }));
    await context.route(/\/api\/lectures\/merge/, async route => { await wait(500); return options?.fail ? route.fulfill({ status: 500, json: { detail: "These lectures weren't merged. Try again." } }) : route.fulfill({ json: { lecture: { ...list[0], id: 'l9', title: 'Kidneys' }, merged: 2 } }); });
  } });
  await page.getByLabel('Lecture actions').first().click(); await page.getByText(/Merge with/).first().click();
  await page.locator('.merge-row').first().click(); await wait(400); await seen(page);
  await page.getByRole('button', { name: /Merge \d parts/ }).click();
  return page;
};

const calendar = async (browser, view, options) => {
  const at = (day, hour) => new Date(2026, 11, day, hour).toISOString();
  const items = [['c1', 'Lab report [BIO-101]', 17], ['c2', 'Problem set 4 [CIS-250]', 18]].map(([id, title, day]) => ({ id, title, due_at: at(day, 20), type: 'assignment' }));
  let made = 0;
  const block = (key, day, hour) => ({ id: `b${++made}`, item_key: key, title: items.find(item => item.id === key).title, starts_at: at(day, hour), ends_at: at(day, hour + 1), status: 'planned' });
  let blocks = [block('c1', 15, 10)];
  const page = await open(browser, '/calendar', { ...options, time: '2026-12-14T09:10:00', ready: '.cal-view', routes: async context => {
    await context.addInitScript(value => localStorage.setItem('cordiaCalendarView', value), view);
    await context.route(/\/calendar\/connection$/, route => route.fulfill({ json: { connected: true, items }, headers: CORS }));
    await context.route(/\/calendar\/blocks$/, route => {
      if (route.request().method() !== 'POST') return route.fulfill({ json: { blocks }, headers: CORS });
      const sent = route.request().postDataJSON(); const next = block(sent.item_key, Number(sent.day.slice(-2)), 16); blocks = [...blocks, next];
      return route.fulfill({ json: { block: next }, headers: CORS });
    });
  } });
  await wait(600); await seen(page);
  return page;
};
const tab = (page, name) => page.evaluate(id => document.getElementById(`cal-tab-${id}`).click(), name);

const library = async (browser, options) => {
  const state = createState(true);
  state.folders = ['BIO 101: Biology', 'MUS 101: Music', 'CIS 250: Computing', 'ENG 102: English'].map((name, i) => ({ id: `f0000000-0000-4000-8000-00000000000${i + 1}`, name }));
  const page = await open(browser, '/library', { ...options, state, ready: '.library' });
  await page.evaluate(() => document.querySelector('[aria-label="Cards view"], [aria-label="Cards"]')?.click());
  await page.waitForSelector('.cc-link'); await wait(500); await seen(page);
  return page;
};

const ball = (radius, color, label) => ({ shape: 'sphere', position: [0, 0, 0], size: [radius], rotation: [0, 40, 0], color, opacity: 1, label, cutaway: 90 });
const PLANET = { kind: 'scene3d', title: 'Inside a planet', alt: 'A planet cut open', scene: { objects: [ball(5, 'brown', 'Crust'), ball(4.9, 'red', 'Mantle'), ball(2.7, 'orange', 'Outer core'), ball(1, 'yellow', 'Inner core')], links: [], tags: [] } };
const model = async (browser, options) => {
  const state = createState(true); state.chatsApi = 'full'; state.liveId = 'c0000000-0000-4000-8000-0000000000aa';
  state.tutor = { ...state.tutor, messages: [{ role: 'user', text: 'Show me the layers' }, { role: 'assistant', text: 'Here it is.', visual: { text: 'The layers of a planet' } }] };
  const page = await open(browser, `/chat/${state.liveId}`, { ...options, state, routes: context => context.route(/\/api\/visual$/, route => route.fulfill({ json: { status: 'ok', visuals: [{ spec: options?.spec || PLANET }] } })) });
  await page.waitForSelector('.nv-frame canvas', { timeout: 20000 });
  return page;
};

const card = async (browser, options) => {
  const state = createState(true);
  state.guides[0].notes = '## Cell respiration\n- Glucose is broken down in three stages.\n- The **electron transport chain** sits in the inner membrane.\n';
  const page = await open(browser, `/guide/${GUIDE}`, { ...options, state, ready: 'article' });
  await page.evaluate(() => {
    const line = [...document.querySelectorAll('article li, article p')].find(item => item.textContent.includes('sits in the'));
    const range = document.createRange(); range.selectNodeContents(line);
    getSelection().removeAllRanges(); getSelection().addRange(range); document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  });
  await page.locator('.hl-item', { hasText: 'Make card' }).waitFor(); await wait(300); await seen(page);
  await page.locator('.hl-item', { hasText: 'Make card' }).click();
  return page;
};

const map = async (browser, options) => {
  const state = createState(true);
  const day = days => { const date = new Date(); date.setDate(date.getDate() + days); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; };
  const after = [1, 2, 4, 7, 15];
  state.guides = Array.from({ length: 5 }, (_, g) => ({ ...state.guides[0], id: `g${g}`, title: `Guide ${g}`, flashcards: Array.from({ length: 16 }, (__, i) => ({ front: `q${i}`, back: 'a' })), flashcard_progress: { known: [], unknown: [], schedule: Object.fromEntries(after.map((days, box) => [box * 2, { box, due: day(box % 2 ? days - 1 : days) }])) } }));
  const page = await open(browser, '/progress', { ...options, state, ready: '.kmap canvas' });
  await page.evaluate(() => document.querySelector('.kmap').scrollIntoView({ block: 'center' }));
  return page;
};

const making = async (browser, options) => {
  const job = { status: 'running' };
  const page = await open(browser, '/library', { ...options, ready: '.library', routes: context => context.route(/\/study-set-jobs(\/|$|\?)/, route => route.fulfill({ headers: CORS, json: /jobs\/[^?]/.test(route.request().url()) ? { job: { status: job.status, study_set_id: GUIDE } } : { jobs: [{ id: 'j1', title: 'The Krebs cycle', status: 'running', client_name: 'Claude' }] } })) });
  await page.waitForSelector('.guide-job'); page.job = job;
  return page;
};

const CASES = {
  'chat: a message rises, and the next one can be typed and sent meanwhile': async browser => {
    const page = await chat(browser);
    await send(page, 'Why is the left ventricle thicker?'); await wait(60);
    ok(await said(page) === 2 && await page.inputValue('.composer-box') === '', 'the message is in the chat, and the box is empty, at once');
    await page.keyboard.type('And the right?'); ok(await page.inputValue('.composer-box') === 'And the right?', 'typing works during it');
    await wait(300); ok((await seen(page)).layers === 2, 'it moves');
    await page.keyboard.press('Enter'); await calm(page, 'chat'); ok(await said(page) === 3, 'both are there');
    await seen(page); await send(page, 'I feel hopeless'); await wait(400); const heavy = await seen(page); ok(!heavy.layers && !heavy.moving, 'a heavy message has no motion');
    return page;
  },
  'chat: reduced motion': async browser => {
    const page = await chat(browser, { reduced: true });
    await send(page, 'Why is the left ventricle thicker?'); await wait(200);
    ok(await said(page) === 2 && (await seen(page)).layers === 0, 'just there');
    return page;
  },
  'lectures: they flow into one, then the merged one opens': async browser => {
    const page = await lectures()(browser);
    await page.waitForSelector('.merge-stage.is-poured'); await page.waitForURL('**/lecture/l9'); await calm(page, 'merge');
    return page;
  },
  'lectures: a merge that fails puts them back': async browser => {
    const page = await lectures({ fail: true })(browser);
    await page.getByText("weren't merged").waitFor(); await calm(page, 'failed merge');
    ok(await page.locator('.merge-row').count() > 0 && await page.locator('.merge-row').first().evaluate(row => Number(getComputedStyle(row).opacity) > 0.9), 'the rows are back');
    return page;
  },
  'lectures: reduced motion': async browser => {
    const page = await lectures({ reduced: true })(browser);
    await page.waitForURL('**/lecture/l9'); ok((await seen(page)).moving === 0, 'no drops'); return page;
  },
  'lectures: left while they merge, nothing takes the student back': async browser => {
    const page = await lectures()(browser);
    await page.waitForSelector('.merge-stage.is-poured'); await page.evaluate(() => window.next.router.push('/library')); await page.waitForSelector('.library');
    await wait(900); await page.keyboard.press('Shift'); await page.mouse.click(5, 5); await wait(700);
    ok(new URL(page.url()).pathname === '/library', 'still in the Library'); return page;
  },
  'calendar: the month opens into its week and back, also when switched mid-way': async browser => {
    const page = await calendar(browser, 'month');
    await page.locator('.mo-cell[data-day="2026-12-17"]').click(); await tab(page, 'week'); await wait(300);
    ok((await seen(page)).moving > 0, 'it moves');
    await tab(page, 'month'); await wait(120); await tab(page, 'week'); await wait(120); await tab(page, 'month'); await calm(page, 'month');
    await wait(1500); ok(await page.locator('.mo-cell').count() > 27 && !(await page.locator('#cal-view [style*="transform"]').count()), 'the month is there, plain');
    return page;
  },
  'calendar: Today forgets the day picked in another month': async browser => {
    const page = await calendar(browser, 'month');
    await page.getByLabel('Next month').click(); await page.locator('.mo-cell[data-day="2027-01-12"]').click();
    await page.locator('.cal-today').click(); await page.locator('.mo-cell[data-day="2026-12-24"]').click(); await page.locator('.cal-today').click(); await wait(200);
    ok(await page.locator('.mo-cell.is-picked').getAttribute('data-day') === '2026-12-14', `today is picked, not ${await page.locator('.mo-cell.is-picked').getAttribute('data-day')}`);
    await tab(page, 'week'); await wait(1500); ok(await page.locator('.wk-day').first().innerText().then(text => /1[34]/.test(text)), 'this week');
    for (let i = 0; i < 5; i += 1) await page.getByLabel('Next week').click();
    await tab(page, 'month'); await wait(1500); ok((await page.locator('.mo-cell.is-picked').getAttribute('data-day')).startsWith('2027-01'), 'a day of the month that shows'); return page;
  },
  'without a canvas everything still works, only without motion': async browser => {
    const none = context => context.addInitScript(() => { const { getContext } = HTMLCanvasElement.prototype; HTMLCanvasElement.prototype.getContext = function (kind, ...rest) { return kind === '2d' ? null : getContext.call(this, kind, ...rest); }; });
    const page = await chat(browser, { routes: none });
    await send(page, 'Why is the left ventricle thicker?'); await calm(page, 'chat'); ok(await said(page) === 2, 'the message is there');
    const made = await card(browser, { routes: none });
    await made.waitForSelector('#make-card-front'); await calm(made, 'card'); ok(!made.problems.length, 'the card opens'); await made.context().close();
    const merged = await lectures({ none })(browser);
    await merged.waitForURL('**/lecture/l9'); ok(!merged.problems.length, 'the merge goes through'); await merged.context().close();
    return page;
  },
  'calendar: reduced motion': async browser => {
    const page = await calendar(browser, 'month', { reduced: true });
    await tab(page, 'week'); await wait(120); ok(!(await page.locator('.cal-leaving').count()) && !(await page.locator('.mo-cell').count()), 'the week at once'); return page;
  },
  'week: another week makes nothing fly': async browser => {
    const page = await calendar(browser, 'board');
    await page.getByLabel('Next week').click(); await wait(150);
    ok(!(await layers(page)) && !(await page.locator('.bd-col[style*="transform"]').count()), 'nothing moves'); return page;
  },
  'library: a class card opens into its page, and back': async browser => {
    const page = await library(browser);
    await page.locator('.cc-link').nth(1).click(); await page.waitForURL(url => !url.pathname.endsWith('/library')); ok((await seen(page)).moving > 0, 'it moves');
    await calm(page, 'open'); await page.goBack(); await page.waitForSelector('.cc-link'); await calm(page, 'back');
    ok(await page.locator('.lib-cards').evaluate(list => getComputedStyle(list).visibility === 'visible'), 'the cards are back');
    await page.locator('.cc-link').nth(1).click(); await wait(250); await page.goBack(); await page.waitForSelector('.cc-link'); await calm(page, 'left early');
    return page;
  },
  'library: reduced motion': async browser => {
    const page = await library(browser, { reduced: true });
    await page.locator('.cc-link').nth(1).click(); await page.waitForURL(url => !url.pathname.endsWith('/library')); ok(!(await page.locator('.cc-opening').count()), 'at once'); return page;
  },
  'guide: words peel off into the flashcard, and typing works at once': async browser => {
    const page = await card(browser);
    await page.waitForSelector('#make-card-front'); await wait(1600); ok((await seen(page)).layers > 0, 'it moves'); await calm(page, 'peel');
    ok((await page.inputValue('#make-card-front')).includes('sits in the') || (await page.inputValue('#make-card-back')).includes('sits in the'), 'the words are on the card');
    return page;
  },
  'guide: reduced motion': async browser => { const page = await card(browser, { reduced: true }); await page.waitForSelector('#make-card-front'); ok((await seen(page)).layers === 0, 'no layer'); return page; },
  'model: it comes together, opens to a part, and closes with the keyboard': async browser => {
    const page = await model(browser);
    const picture = async where => (await page.locator(where).screenshot()).toString('base64');
    await page.locator('.nv-frame canvas').scrollIntoViewIfNeeded(); const first = await picture('.nv-frame canvas'); await wait(3500);
    ok(await picture('.nv-frame canvas') !== first, 'it comes together');
    await page.locator('.cv-3d-label', { hasText: 'Outer core' }).first().click({ force: true }); await page.waitForSelector('.mx-name');
    ok(await page.innerText('.mx-name') === 'Outer core', 'the part'); await wait(1500);
    await page.keyboard.press('Escape'); await page.waitForSelector('.mx-stage', { state: 'detached' });
    return page;
  },
  'model: reduced motion': async browser => {
    const page = await model(browser, { reduced: true, spec: { ...PLANET, scene: { ...PLANET.scene, spin: false } } });
    await page.locator('.nv-frame canvas').scrollIntoViewIfNeeded(); await wait(700);
    ok(await page.locator('.cv-3d-label', { hasText: 'Outer core' }).first().isVisible(), 'whole, with its labels, at once');
    await page.locator('.cv-3d-label', { hasText: 'Outer core' }).first().click({ force: true }); await page.waitForSelector('.mx-name'); await wait(900);
    const picture = async () => (await page.locator('.mx-stage canvas').first().screenshot()).toString('base64');
    const core = await picture(); await wait(500); ok(await picture() === core, 'open, and nothing moves');
    await page.locator('.mx-stage .cv-3d-label', { hasText: 'Crust' }).first().click({ force: true }); await wait(300);
    const crust = await picture(); ok(crust !== core, 'another part: it closes again'); await wait(500); ok(await picture() === crust, 'at once');
    return page;
  },
  'map: today’s cards join once': async browser => {
    const page = await map(browser); await wait(5000);
    const once = await page.evaluate(() => Object.keys(localStorage).filter(key => /MapShown/.test(key)).length); ok(once === 1, 'remembered as shown');
    return page;
  },
  'making a guide: its pages stack, and it says when it is ready': async browser => {
    const page = await making(browser); await wait(2500); ok(await page.locator('canvas.guide-pages').first().evaluate(canvas => canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some(Boolean)), 'the pages');
    page.job.status = 'done'; await page.waitForSelector('.guide-job-done', { timeout: 20000 }); return page;
  },
};

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  let passed = 0; let failed = 0;
  const names = Object.keys(CASES).filter(name => only.test(name) && !(PHONE && name.startsWith('calendar'))); // a phone has the agenda only
  await Promise.all(Array.from({ length: 3 }, async () => {
    for (let name = names.shift(); name; name = names.shift()) {
      let page;
      try { page = await CASES[name](browser); ok(!page.problems.length, `page error: ${page.problems[0]}`); passed += 1; console.log(`ok   ${name}`); }
      catch (error) { failed += 1; console.log(`FAIL ${name}\n     ${error.message.split('\n')[0]}`); }
      await page?.context().close().catch(() => {});
    }
  }));
  await browser.close();
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
