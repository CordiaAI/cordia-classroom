// The home headline by class picker (FEEDBACK-BATCH-1 H1) in a real browser against the app and the
// mock API: All classes is main's headline (its exam, else the greeting), a class's exam and deadline
// only when linked to it by id, the 150ms cross-fade (instant with reduced motion), the column's place,
// fit at 1440, 1024 and 390 and at Larger text, the greeting following the clock with the page open (a
// fake clock), contrast in light, dark and Paper & Clay, and the requests made against a build of main.
// Run the app on the port first (next start: the mock answers /api/new-shell):
//   npm run build --prefix web && npm run start --prefix web -- -p 3104
//   BASE=http://localhost:3104 [MAIN_BASE=http://localhost:3105] node tests/qa/home-headline-check.cjs
//   (OUT=dir keeps screenshots; ONLY=regex runs some checks; MAIN_BASE, a build of origin/main, for the request counts)
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3117';
const OUT = process.env.OUT ? path.resolve(process.env.OUT) : '';
const BIO = 'f0000000-0000-4000-8000-000000000001';
const BUS = 'f0000000-0000-4000-8000-000000000002';
const LIT = 'f0000000-0000-4000-8000-000000000003';
const CHM = 'f0000000-0000-4000-8000-000000000004';
const CLASSES = [['BIO 101', 'exam'], ['BUS 210', 'deadline'], ['ENG 220', 'eng'], ['CHM 110', 'class']];
const fingerprint = text => String(text).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 48);
const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };

async function check(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 4).join(' | ').slice(0, 600)}`); }
}

const day = offset => { const date = new Date(); date.setDate(date.getDate() + offset); return date; };
const key = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const at = (days, hour = 23, minute = 59) => { const date = day(days); date.setHours(hour, minute, 0, 0); return date.toISOString(); };

function seed() {
  const state = createState(true);
  // next start's /api/new-shell asks the real API: the mock answers it.
  state.newShell = true;
  state.folders = [
    { id: BIO, name: 'BIO 101: Introduction to Biology', class_id: 'cls-bio' }, { id: BUS, name: 'BUS 210: Business Ethics', class_id: 'cls-bus' },
    { id: LIT, name: 'ENG 220: American Literature' }, { id: CHM, name: 'CHM 110: General Chemistry' },
  ];
  const base = state.guides[0];
  const make = (id, title, folder, extra = {}) => ({ ...base, id: 'a0000000-0000-4000-8000-0000000001' + id, title, folder_id: folder, flashcard_progress: { known: [] }, ...extra });
  // Learn's saved levels are for the guide's own questions, which the mock makes from the base guide (a level
  // for a question since edited out does not count).
  // ENG 220's guide was missed recently in Learn: there is no weak-idea headline any more, so it shows its plain line.
  const title = 'The Great Gatsby: Themes and Symbols';
  const levels = Object.fromEntries([1, 2, 3, 4, 5, 6].map((number, index) => [index, { l: index < 3 ? 1 : index === 3 ? 2 : 3, at: key(day(index < 2 ? -1 : -3)), q: fingerprint(`What is concept ${number} in ${base.title}?`) }]));
  state.guides = [
    make('01', 'Exam 3: review', BIO),
    make('02', 'Packback prep', BUS),
    make('03', title, LIT, { flashcard_progress: { learn: { levels } } }),
    make('04', 'Stoichiometry basics', CHM),
  ];
  return state;
}

// A class's items are its own only by id: the Canvas course id on their link (a course on the connected
// school that Canvas lists, imported into the class). The Canvas courses here are BUS (1, "BUS-210-004")
// and BIO (2). canvas: false is a status with no courses, 'fail' a 503: then no Canvas-linked item is any
// class's.
const CANVAS = { connected: true, status: 'connected', domain: 'school.instructure.com', courses: [
  { id: 1, name: 'Business Ethics', code: 'BUS-210-004', term: 'Fall', imported: true, class_id: 'cls-bus' },
  { id: 2, name: 'Introduction to Biology', code: 'BIO-101-002', term: 'Fall', imported: true, class_id: 'cls-bio' },
] };

async function open(browser, { width = 1440, height = 900, theme = 'light', reduced = false, look = '', size = '', name = 'Jane Smith', clock = '', canvas = true, exam = true, extra = [], feed = null, folders = [], base = BASE } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, reducedMotion: reduced ? 'reduce' : 'no-preference', ...(clock ? { timezoneId: 'UTC' } : {}) });
  const state = seed();
  state.folders.push(...folders);
  await install(context, state);
  await context.route(/localhost:8000\/calendar\/coursework/, route => route.fulfill({ json: { connected: true, counts: { upcoming: 2, missing: 0, completed: 0 }, missing: [], completed: [], upcoming: [
    ...(exam ? [{ id: 'canvas-1', title: 'Exam 3', course: 'BIO-101-002', due_at: at(2, 10, 0), type: 'exam', done: false, url: 'https://school.instructure.com/courses/2/assignments/1' }] : []),
    { id: 'canvas-2', title: 'A05 Packback Discussion: Seven Ethical Frameworks and the Case for Stakeholder Theory', course: 'BUS-210-004', due_at: at(2), type: 'assignment', done: false, points: 50, url: 'https://school.instructure.com/courses/1/assignments/2' },
    ...extra,
  ] } }));
  await context.route(/localhost:8000\/canvas\/status/, route => { state.calls.push('GET /canvas/status'); return canvas === 'fail' ? route.fulfill({ status: 503, json: { detail: 'unavailable' } }) : route.fulfill({ json: canvas ? CANVAS : { connected: false, status: 'none' } }); });
  await context.route(/localhost:8000\/calendar\/connection/, route => { state.calls.push('GET /calendar/connection'); return route.fulfill({ json: feed ? { connected: true, items: feed } : { connected: false } }); });
  await context.route(/localhost:8000\/auth\/me/, route => route.fulfill({ json: { user_id: USER, email: 'test.student@example.com', name } }));
  const page = await context.newPage();
  if (clock) await page.clock.install({ time: new Date(clock) });
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(base + '/login');
  await page.evaluate(([token, user, mode, userName]) => { localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('theme', mode); localStorage.setItem('userName', userName); }, [TOKEN, USER, theme, name]);
  const callsBefore = state.calls.length;
  await page.goto(base + '/home');
  await page.waitForSelector('.chat-home-headline', { timeout: 60000 });
  await page.waitForTimeout(900);
  if (look || size) await page.evaluate(([lookName, sizeName]) => { const root = document.documentElement; if (lookName) { root.setAttribute('data-look', lookName); root.setAttribute('data-glass', 'solid'); } if (sizeName) root.setAttribute('data-size', sizeName); }, [look, size]);
  await page.waitForTimeout(200);
  return { context, page, state, problems, callsBefore };
}

const hero = page => page.evaluate(() => {
  const headlines = [...document.querySelectorAll('.chat-home-headline')].filter(node => !node.closest('[aria-hidden="true"]'));
  const line = document.querySelector('.chat-home-copy:not(.is-leaving) .chat-home-line');
  return { title: headlines[0]?.textContent || '', line: line?.textContent || '', copies: document.querySelectorAll('.chat-home-headline').length };
});
const geometry = page => page.evaluate(() => {
  const box = selector => { const node = document.querySelector(selector); if (!node) return null; const rect = node.getBoundingClientRect(); return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, height: rect.height }; };
  const headline = [...document.querySelectorAll('.chat-home-copy:not(.is-leaving) .chat-home-headline')][0];
  const range = document.createRange();
  range.selectNodeContents(headline);
  const text = range.getBoundingClientRect();
  return {
    composer: box('.chat-home-composer'), hero: box('.chat-home-hero'), pills: box('.chat-home-pills'), headline: { top: text.top, bottom: text.bottom, left: text.left, right: text.right, lines: Math.round(text.height / parseFloat(getComputedStyle(headline).lineHeight)) },
    overflowX: document.documentElement.scrollWidth - innerWidth, width: innerWidth,
    heroOverflow: Math.max(...[...document.querySelectorAll('.chat-home-hero, .chat-home-hero *')].map(node => node.scrollWidth - node.clientWidth)),
  };
});
async function pick(page, code) {
  await page.locator('.chat-home-composer .c-class-picker').click();
  await page.waitForTimeout(500); // the menu grows out of its button: its last rows can't be clicked before that
  await page.getByRole('menuitem', { name: new RegExp(code) }).click();
}
const shot = async (page, name) => { if (OUT) { fs.mkdirSync(OUT, { recursive: true }); await page.screenshot({ path: path.join(OUT, name + '.png') }); } };

// Contrast of the hero's text against the pixels behind it (the page with all text made transparent).
async function contrast(page) {
  const items = await page.evaluate(() => [...document.querySelectorAll('.chat-home-copy:not(.is-leaving) :is(h1, p)')].map(node => {
    const range = document.createRange(); range.selectNodeContents(node); const rect = range.getBoundingClientRect(); const style = getComputedStyle(node);
    return { label: node.textContent.slice(0, 30), color: style.color, size: parseFloat(style.fontSize), bold: Number(style.fontWeight) >= 700, rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height } };
  }));
  const hide = await page.addStyleTag({ content: '*, *::before, *::after { color: transparent !important; -webkit-text-fill-color: transparent !important; text-shadow: none !important; caret-color: transparent !important; }' });
  await page.waitForTimeout(80);
  const png = (await page.screenshot({ type: 'png' })).toString('base64');
  await hide.evaluate(node => node.remove());
  return page.evaluate(async ({ png, items }) => {
    const img = new Image(); img.src = 'data:image/png;base64,' + png; await img.decode();
    const canvas = document.createElement('canvas'); canvas.width = img.width; canvas.height = img.height;
    const ctx = canvas.getContext('2d'); ctx.drawImage(img, 0, 0);
    const scale = img.width / innerWidth;
    const lum = ([r, g, b]) => { const f = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
    return items.map(item => {
      const x = Math.max(0, Math.floor(item.rect.x * scale)); const y = Math.max(0, Math.floor(item.rect.y * scale));
      const w = Math.max(1, Math.min(canvas.width - x, Math.floor(item.rect.w * scale))); const h = Math.max(1, Math.min(canvas.height - y, Math.floor(item.rect.h * scale)));
      const data = ctx.getImageData(x, y, w, h).data;
      const parts = item.color.match(/[\d.]+/g).map(Number); const alpha = parts.length > 3 ? parts[3] : 1;
      // The worst pixel, not the middle one: the backdrop has soft light and dark patches.
      let worst = Infinity;
      for (let i = 0; i < data.length; i += 16) {
        const bg = [data[i], data[i + 1], data[i + 2]];
        worst = Math.min(worst, ratio([0, 1, 2].map(k => parts[k] * alpha + bg[k] * (1 - alpha)), bg));
      }
      return { label: item.label, ratio: worst, need: item.size >= 24 || (item.size >= 18.66 && item.bold) ? 3 : 4.5 };
    });
  }, { png, items });
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--headless=new'] });

  await check('All classes with an exam this week: main\'s exam headline and pace', async () => {
    const { page, problems, context } = await open(browser);
    const words = await hero(page);
    expect(/^(Today|Tomorrow|Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday) is your Introduction to Biology exam\.$/.test(words.title) && /ideas? left to master\. \d+ today keeps you on pace\.$/.test(words.line), JSON.stringify(words));
    expect(problems.length === 0, problems.join(' | '));
    await context.close();
  });

  await check('All classes with no exam this week: a greeting with the first name, nothing under it', async () => {
    const { page, problems, context } = await open(browser, { exam: false });
    const { title, line } = await hero(page);
    expect(/^(Good (morning|afternoon|evening), Jane|Up late, Jane\?|What's on your mind, Jane\?|Ready when you are, Jane)$/.test(title), `greeting: ${title}`);
    expect(line === '', `line: ${line}`);
    await page.reload(); await page.waitForSelector('.chat-home-headline'); await page.waitForTimeout(600);
    expect((await hero(page)).title === title, 'the same greeting after a reload');
    expect(problems.length === 0, problems.join(' | '));
    await shot(page, 'all-1440-light');
    await context.close();
  });

  const expected = {
    exam: ({ title, line }) => /^(Today|Tomorrow|Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday) is your Introduction to Biology exam\.$/.test(title) && /ideas? left to master\. \d+ today keeps you on pace\.$/.test(line),
    deadline: ({ title, line }) => /^Packback Discussion for BUS\u00a0210 is due (Friday|Saturday|Sunday|Monday|Tuesday|Wednesday|Thursday)\.$/.test(title) && /^Due \w+ at 11:59 PM$/.test(line),
    eng: ({ title, line }) => /^(What's next in American Literature\?|Picking up American Literature\?|Where were we in American Literature\?|Let's work on American Literature)$/.test(title) && line === '',
    class: ({ title, line }) => /^(What's next in General Chemistry\?|Picking up General Chemistry\?|Where were we in General Chemistry\?|Let's work on General Chemistry)$/.test(title) && line === '',
  };
  for (const [width, label] of [[1440, '1440'], [1024, '1024'], [390, '390']]) {
    await check(`${label}: each branch reads right, fits, and the column keeps its place`, async () => {
      const { page, problems, context } = await open(browser, { width, height: width < 600 ? 844 : 900 });
      const places = [];
      for (const [code, branch] of CLASSES) {
        await pick(page, code);
        await page.waitForTimeout(350);
        const words = await hero(page);
        expect(expected[branch](words), `${branch}: ${JSON.stringify(words)}`);
        expect(words.copies === 1, `copies ${words.copies}`);
        const g = await geometry(page);
        expect(g.heroOverflow <= 0, `${branch}: the headline overflows its column by ${g.heroOverflow}`);
        expect(g.headline.right <= g.width - 8 && g.headline.left >= 0, `${branch}: headline outside the screen`);
        expect(g.headline.bottom <= g.composer.top, `${branch}: headline runs into the composer`);
        places.push([branch, Math.round(g.composer.top), g.headline.lines, Math.round(g.hero.height)]);
        await shot(page, `${branch}-${label}-light`);
      }
      await pick(page, 'All classes');
      await page.waitForTimeout(350);
      places.push(['all', Math.round((await geometry(page)).composer.top)]);
      console.log(`     composer top / headline lines / hero height by branch at ${label}: ${JSON.stringify(places)}`);
      const tops = new Set(places.map(item => item[1]));
      expect(tops.size === 1, `the composer moves between branches: ${[...tops].join(', ')}`);
      expect(problems.length === 0, problems.join(' | '));
      await context.close();
    });
  }

  await check('Larger text: 1440 and 390 fit and keep the composer in place', async () => {
    for (const width of [1440, 390]) {
      const { page, context } = await open(browser, { width, height: width < 600 ? 844 : 900, size: 'larger' });
      const tops = new Set();
      for (const [code, branch] of [['All classes', 'all'], ...CLASSES]) {
        await pick(page, code);
        await page.waitForTimeout(350);
        const g = await geometry(page);
        expect(g.heroOverflow <= 0 && g.headline.right <= g.width - 8, `${width} ${branch}: does not fit`);
        expect(g.headline.bottom <= g.composer.top, `${width} ${branch}: runs into the composer`);
        tops.add(Math.round(g.composer.top));
        await shot(page, `${branch}-${width}-larger`);
      }
      expect(tops.size === 1, `${width}: the composer moves at Larger: ${[...tops].join(', ')}`);
      await context.close();
    }
  });

  await check('a class change cross-fades over 150ms: both copies for a moment, the old one hidden from assistive tech', async () => {
    const { page, context } = await open(browser);
    await page.locator('.chat-home-composer .c-class-picker').click();
    await page.evaluate(() => { window.__during = null; new MutationObserver(() => { const all = [...document.querySelectorAll('.chat-home-headline')]; if (all.length === 2 && !window.__during) window.__during = all.map(node => [node.textContent, Boolean(node.closest('[aria-hidden="true"]')), node.closest('.chat-home-copy').className]); }).observe(document.body, { childList: true, subtree: true }); });
    await page.getByRole('menuitem', { name: /BUS 210/ }).click();
    await page.waitForTimeout(60);
    const during = await page.evaluate(() => window.__during);
    expect(during && during.length === 2, 'two copies during the fade: ' + JSON.stringify(during));
    expect(during.filter(item => item[1]).length === 1 && during.some(item => item[2].includes('is-leaving')) && during.some(item => item[2].includes('is-entering')), JSON.stringify(during));
    const animation = await page.evaluate(() => [...document.querySelectorAll('.chat-home-copy')].map(node => getComputedStyle(node).animationDuration));
    expect(animation.every(value => value === '0.15s'), 'durations ' + animation);
    await page.waitForTimeout(300);
    expect((await hero(page)).copies === 1, 'one copy after the fade');
    await context.close();
  });

  await check('frame by frame: the two copies cross over linearly in 150ms, adding up to full strength, and the column does not move', async () => {
    const { page, context } = await open(browser);
    await page.locator('.chat-home-composer .c-class-picker').click();
    await page.evaluate(() => {
      window.__frames = [];
      const top = () => document.querySelector('.chat-home-composer').getBoundingClientRect().top;
      const start = performance.now();
      // Frames are taken from before the click until the fade is over and one copy has stood for a while
      // (the menu opening and the click take as long as the machine is busy, so no fixed window).
      let settled = 0;
      const tick = now => {
        const copies = [...document.querySelectorAll('.chat-home-copy')].map(node => Number(getComputedStyle(node).opacity));
        window.__frames.push({ t: Math.round(now - start), copies, top: top() });
        const faded = window.__frames.some(frame => frame.copies.length === 2);
        settled = faded && copies.length === 1 ? settled + 1 : 0;
        if (now - start < 6000 && settled < 12) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await page.getByRole('menuitem', { name: /BUS 210/ }).click();
    await page.waitForFunction(() => window.__frames.length > 5 && window.__frames.some(frame => frame.copies.length === 2) && window.__frames.slice(-12).every(frame => frame.copies.length === 1), null, { timeout: 8000 });
    await page.waitForTimeout(100);
    const frames = await page.evaluate(() => window.__frames);
    const both = frames.filter(frame => frame.copies.length === 2);
    expect(both.length >= 4, 'frames with both copies: ' + both.length);
    const sums = both.map(frame => frame.copies[0] + frame.copies[1]);
    expect(sums.every(sum => sum > 0.85 && sum < 1.15), 'opacities do not add up to one: ' + both.map(f => f.copies.map(c => c.toFixed(2)).join('+')).join(' '));
    // The old copy stays until its animation has run to the end: the last frame with two copies is
    // all but finished (the new copy at 0.95 or more, the old at 0.05 or less), not cut at the halfway.
    const lastBoth = both[both.length - 1].copies.slice().sort((a, b) => a - b);
    expect(lastBoth[0] <= 0.05 && lastBoth[1] >= 0.95, 'the last frame with two copies is ' + lastBoth.map(c => c.toFixed(2)).join('/') + ' (frames at ms: ' + both.map(f => f.t).join(' ') + '; gaps over 40ms mean the machine was too busy to draw the fade)');
    const span = both[both.length - 1].t - both[0].t;
    expect(span >= 100 && span <= 220, 'the fade lasted ' + span + 'ms');
    expect(new Set(frames.map(frame => Math.round(frame.top))).size === 1, 'the composer moved: ' + [...new Set(frames.map(frame => Math.round(frame.top)))].join(', '));
    expect(frames[frames.length - 1].copies.length === 1 && frames[frames.length - 1].copies[0] === 1, 'settles on one copy at full strength');
    console.log(`     ${both.length} frames in ${span}ms: ${both.map(f => f.copies.map(c => c.toFixed(2)).join('/')).join(' ')}`);
    await context.close();
  });

  await check('a class chosen with the keyboard changes the words on the next frame, with no fade', async () => {
    const { page, context } = await open(browser);
    await page.locator('.chat-home-top .c-class-picker').focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('[role=menuitem]');
    const items = await page.$$eval('[role=menuitem]', nodes => nodes.map(node => node.textContent.trim()));
    const index = items.findIndex(label => label.startsWith('ENG 220'));
    for (let step = 0; step < Math.max(1, index - (await page.evaluate(() => [...document.querySelectorAll('[role=menuitem]')].findIndex(node => node === document.activeElement)))); step += 1) await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(40);
    const words = await hero(page);
    expect(words.copies === 1, 'copies ' + words.copies + ' ' + JSON.stringify(words) + ' items ' + items);
    expect(expected.eng(words) || expected.exam(words) || expected.deadline(words) || expected.class(words), JSON.stringify(words));
    await context.close();
  });

  await check('reduced motion: the words change at once, with no second copy and no animation', async () => {
    const { page, context } = await open(browser, { reduced: true });
    await page.locator('.chat-home-composer .c-class-picker').click();
    await page.getByRole('menuitem', { name: /ENG 220/ }).click();
    await page.waitForTimeout(40);
    const words = await hero(page);
    expect(words.copies === 1 && expected.eng(words), JSON.stringify(words));
    const animation = await page.evaluate(() => getComputedStyle(document.querySelector('.chat-home-copy')).animationName);
    expect(animation === 'none', 'animation ' + animation);
    await context.close();
  });

  await check('a placeholder profile name ("Test Student", a username) gives a greeting with no name', async () => {
    for (const name of ['Test Student', 'jane.doe']) {
      const { page, context } = await open(browser, { name, exam: false });
      const { title } = await hero(page);
      expect(/^(Good (morning|afternoon|evening)|Up late\?|What's on your mind\?|Ready when you are)$/.test(title), `${name}: ${title}`);
      await context.close();
    }
  });

  // The headline follows the clock with the page open: a fake clock (UTC), the page loaded, then time moves.
  // The greeting needs a day on which the time-of-day line is the day's line and the next day's is not.
  await check('with the page open, the greeting changes at 11 PM and again at midnight, at once, with no fade', async () => {
    const { headlineSeed } = await import(path.join(__dirname, '../../web/lib/homeHeadline.mjs'));
    const days = Array.from({ length: 30 }, (_, index) => new Date(Date.UTC(2026, 10, 1 + index)).toISOString().slice(0, 10));
    const today = days.find((value, index) => headlineSeed(USER, '', value) % 4 < 2 && headlineSeed(USER, '', days[index + 1]) % 4 >= 2);
    expect(today, 'a day with a time-of-day line followed by a neutral one');
    const next = new Date(Date.parse(today + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
    const { page, context } = await open(browser, { clock: `${today}T22:58:00Z`, exam: false });
    const copies = () => page.evaluate(() => document.querySelectorAll('.chat-home-headline').length);
    expect(/^Good evening, Jane$/.test((await hero(page)).title), '22:58 ' + (await hero(page)).title);
    await page.clock.fastForward(4 * 60000);
    await page.waitForTimeout(40);
    expect((await hero(page)).title === 'Up late, Jane?', '23:02 ' + (await hero(page)).title);
    expect((await copies()) === 1, 'no second copy while it changes: ' + (await copies()));
    await page.clock.fastForward(60 * 60000);
    await page.waitForTimeout(40);
    const after = (await hero(page)).title;
    expect(/^(What's on your mind, Jane\?|Ready when you are, Jane)$/.test(after), `00:02 ${next}: ${after}`);
    expect((await copies()) === 1, 'no second copy at midnight: ' + (await copies()));
    await page.reload(); await page.waitForSelector('.chat-home-headline'); await page.waitForTimeout(700);
    expect((await hero(page)).title === after, 'a reload agrees: ' + (await hero(page)).title);
    await context.close();
  });

  await check('with the page open, 5:00, noon and 5 PM change the greeting; coming back to the tab checks the clock too', async () => {
    const { headlineSeed } = await import(path.join(__dirname, '../../web/lib/homeHeadline.mjs'));
    const day = Array.from({ length: 30 }, (_, index) => new Date(Date.UTC(2026, 10, 1 + index)).toISOString().slice(0, 10)).find(value => headlineSeed(USER, '', value) % 4 === 0 || headlineSeed(USER, '', value) % 4 === 1);
    const { page, context } = await open(browser, { clock: `${day}T11:58:00Z`, exam: false });
    expect((await hero(page)).title === 'Good morning, Jane', '11:58 ' + (await hero(page)).title);
    await page.clock.fastForward(4 * 60000); await page.waitForTimeout(40);
    expect((await hero(page)).title === 'Good afternoon, Jane', '12:02 ' + (await hero(page)).title);
    await page.clock.fastForward(5 * 3600000); await page.waitForTimeout(40);
    expect((await hero(page)).title === 'Good evening, Jane', '17:02 ' + (await hero(page)).title);
    // A tab that slept past 11 PM (its timer never ran) is brought up to date when it is shown again.
    await page.clock.setSystemTime(new Date(`${day}T23:30:00Z`)); await page.waitForTimeout(40);
    expect((await hero(page)).title === 'Good evening, Jane', 'the timer has not run yet: ' + (await hero(page)).title);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForTimeout(40);
    expect((await hero(page)).title === 'Up late, Jane?', 'after the tab is shown: ' + (await hero(page)).title);
    await context.close();
  });

  // Jude's rule: a class's headline uses only items linked to it by id. Anything else is left out, and the class
  // shows its plain line.
  const PLAIN = /^(What's next in Business Ethics\?|Picking up Business Ethics\?|Where were we in Business Ethics\?|Let's work on Business Ethics)$/;
  const BIO_PLAIN = /^(What's next in Introduction to Biology\?|Picking up Introduction to Biology\?|Where were we in Introduction to Biology\?|Let's work on Introduction to Biology)$/;
  await check('by Canvas course id the deadline is under its class; with no Canvas course list, the plain class line', async () => {
    const withId = await open(browser);
    await pick(withId.page, 'BUS 210'); await withId.page.waitForTimeout(350);
    expect(expected.deadline(await hero(withId.page)), 'by id: ' + JSON.stringify(await hero(withId.page)));
    await pick(withId.page, 'BIO 101'); await withId.page.waitForTimeout(350);
    expect(expected.exam(await hero(withId.page)), 'the other class keeps its own: ' + JSON.stringify(await hero(withId.page)));
    await withId.context.close();
    const without = await open(browser, { canvas: false });
    await pick(without.page, 'BUS 210'); await without.page.waitForTimeout(350);
    const words = await hero(without.page);
    expect(PLAIN.test(words.title) && words.line === '', 'no course list, no id link: ' + JSON.stringify(words));
    await without.context.close();
  });

  await check('a course code, a name or a section code in the item\'s text links nothing: the plain class line', async () => {
    const extra = [
      { id: 'canvas-3', title: 'Case brief', course: 'bus-210', due_at: at(1), type: 'assignment', done: false },
      { id: 'canvas-4', title: 'Reflection', course: 'Business Ethics', due_at: at(0, 23, 58), type: 'assignment', done: false },
      { id: 'canvas-6', title: 'Problem set', course: 'CHM-110-001', due_at: at(1), type: 'assignment', done: false },
    ];
    const { page, context } = await open(browser, { canvas: false, extra });
    await pick(page, 'BUS 210'); await page.waitForTimeout(350);
    expect(PLAIN.test((await hero(page)).title), 'an exact code is not an id: ' + JSON.stringify(await hero(page)));
    await pick(page, 'CHM 110'); await page.waitForTimeout(350);
    expect(expected.class(await hero(page)), JSON.stringify(await hero(page)));
    await context.close();
  });

  await check('an item linked to another class\'s Canvas course is never this class\'s, whatever its code', async () => {
    const extra = [{ id: 'canvas-7', title: 'Lab report', course: 'BUS-210-004', due_at: at(0, 23, 58), type: 'assignment', done: false, url: 'https://school.instructure.com/courses/2/assignments/7' }];
    const { page, context } = await open(browser, { extra });
    await pick(page, 'BUS 210'); await page.waitForTimeout(350);
    expect(expected.deadline(await hero(page)), 'the BIO course\'s item stays out of BUS 210: ' + JSON.stringify(await hero(page)));
    await context.close();
  });

  await check('/canvas/status failing leaves every Canvas-linked item out of every class\'s headline; a plain class line shows', async () => {
    const extra = [{ id: 'canvas-8', title: 'Case brief', course: 'BUS 210', due_at: at(1), type: 'assignment', done: false, url: 'https://school.instructure.com/courses/1/assignments/8' }];
    const { page, context } = await open(browser, { canvas: 'fail', extra });
    await pick(page, 'BUS 210'); await page.waitForTimeout(350);
    const words = await hero(page);
    expect(PLAIN.test(words.title) && words.line === '', 'status unknown, a /courses/ link, a matching code: still the plain class line: ' + JSON.stringify(words));
    for (const code of ['BIO 101', 'ENG 220', 'CHM 110']) {
      await pick(page, code); await page.waitForTimeout(350);
      expect(!/Packback|Case brief|Discussion|exam/.test(JSON.stringify(await hero(page))), `nothing in ${code}: ` + JSON.stringify(await hero(page)));
    }
    await context.close();
  });

  // The reviewer's three failing cases (cards/rook-h1r4/browser-cases.txt): each must show the plain class line.
  await check('case: BIO 101 with "Exam 3: review", CHM 110\'s "Exam 3" tomorrow: BIO never shows CHM\'s exam or pace', async () => {
    const chm = { id: 'canvas-9', title: 'Exam 3', course: 'CHM 110', due_at: at(1, 10, 0), type: 'exam', done: false, url: 'https://school.instructure.com/courses/3/assignments/9' };
    // With BIO's own "Exam 3" (in two days, linked to BIO's course): BIO shows its own day, never "Tomorrow".
    const own = await open(browser, { extra: [chm] });
    await pick(own.page, 'BIO 101'); await own.page.waitForTimeout(350);
    const mine = await hero(own.page);
    expect(expected.exam(mine) && !/^Tomorrow/.test(mine.title), 'BIO\'s own exam: ' + JSON.stringify(mine));
    await own.context.close();
    // Without it: the plain class line.
    const none = await open(browser, { exam: false, extra: [chm] });
    await pick(none.page, 'BIO 101'); await none.page.waitForTimeout(350);
    const words = await hero(none.page);
    expect(BIO_PLAIN.test(words.title) && words.line === '', 'CHM\'s exam is not BIO\'s: ' + JSON.stringify(words));
    await pick(none.page, 'CHM 110'); await none.page.waitForTimeout(350);
    expect(expected.class(await hero(none.page)), 'CHM has no review set of its own: ' + JSON.stringify(await hero(none.page)));
    await none.context.close();
  });

  for (const canvas of [true, 'fail']) {
    await check(`case: a calendar event "Study session [CHM-110-01]" in room "ENG 220" (status ${canvas === true ? 'working' : 'failing'}): ENG 220 shows the plain class line`, async () => {
      const feed = [{ id: 'ev-1', title: 'Study session [CHM-110-01]', course: 'ENG 220', type: 'event', url: 'https://school.instructure.com/calendar?event_id=5&include_contexts=course_9', due_at: at(1, 18, 0), all_day: false }];
      const { page, context } = await open(browser, { canvas, feed });
      await pick(page, 'ENG 220'); await page.waitForTimeout(350);
      expect(expected.eng(await hero(page)), JSON.stringify(await hero(page)));
      await context.close();
    });
  }

  await check('case: an assignment on another school\'s Canvas, or in a course Canvas does not list, with the class\'s code: the plain class line', async () => {
    for (const url of ['https://cc.instructure.com/courses/77/assignments/1', 'https://cc.instructure.com/courses/1/assignments/1', 'https://school.instructure.com/courses/555/assignments/1']) {
      const feed = [{ id: 'cc-1', title: 'Essay 2 [ENG 220]', course: null, type: 'assignment', url, due_at: at(1), all_day: false }];
      const { page, context } = await open(browser, { feed });
      await pick(page, 'ENG 220'); await page.waitForTimeout(350);
      expect(expected.eng(await hero(page)), url + ' ' + JSON.stringify(await hero(page)));
      await context.close();
    }
  });

  // The home load asks for exactly what main's asks for (MAIN_BASE: a build of origin/main, same mock).
  const homeCalls = calls => calls.filter(call => !/\/auth\/refresh/.test(call)).map(call => call.replace(/\?.*$/, ''));
  const tally = calls => calls.reduce((map, call) => ({ ...map, [call]: (map[call] || 0) + 1 }), {});
  await check('request counts: the home load makes main\'s calls, and picking a class makes none', async () => {
    const mine = await open(browser);
    const load = homeCalls(mine.state.calls.slice(mine.callsBefore));
    const before = mine.state.calls.length;
    for (const [code] of CLASSES) { await pick(mine.page, code); await mine.page.waitForTimeout(250); }
    await pick(mine.page, 'All classes'); await mine.page.waitForTimeout(400);
    const picks = mine.state.calls.slice(before).filter(call => !/\/auth\/me|\/auth\/refresh/.test(call));
    await mine.context.close();
    console.log(`     this branch: ${load.length} calls ${JSON.stringify(tally(load))}; after 5 picks: ${JSON.stringify(picks)}`);
    expect(picks.length === 0, 'requests after picking: ' + picks.join(', '));
    expect(load.filter(call => /^GET \/guides\/[^/]+$/.test(call) && !/duplicates/.test(call)).length <= 2, 'one guide read (twice at most, as main): ' + load.join(', '));
    if (!process.env.MAIN_BASE) { console.log('     (MAIN_BASE not set: main\'s list not compared)'); return; }
    const main = await open(browser, { base: process.env.MAIN_BASE });
    const mainLoad = homeCalls(main.state.calls.slice(main.callsBefore));
    await main.context.close();
    console.log(`     main:        ${mainLoad.length} calls ${JSON.stringify(tally(mainLoad))}`);
    const distinct = list => [...new Set(list)].sort();
    expect(JSON.stringify(distinct(load)) === JSON.stringify(distinct(mainLoad)), `different calls: only here ${JSON.stringify(distinct(load).filter(call => !mainLoad.includes(call)))}, only on main ${JSON.stringify(distinct(mainLoad).filter(call => !load.includes(call)))}`);
    const homeOwn = /^GET \/(?:guides(?:\/(?!duplicates)[^/]+)?|calendar\/coursework|calendar\/connection|canvas\/status|folders)$/;
    const own = list => JSON.stringify(tally(list.filter(call => homeOwn.test(call))));
    expect(own(load) === own(mainLoad), `the home's own calls differ: here ${own(load)}, main ${own(mainLoad)}`);
  });

  // Home, a client-side move to the Library, past the status cache's minute (a fake clock), back to the home:
  // the home reads the status the app holds and asks for none of its own, as main.
  const revisit = async base => {
    const { page, state, context } = await open(browser, { base, clock: new Date().toISOString() });
    const count = () => state.calls.filter(call => /canvas\/status/.test(call)).length;
    const first = count();
    await page.evaluate(() => window.next.router.push('/library')); await page.waitForTimeout(2000);
    await page.clock.fastForward(65000); await page.waitForTimeout(300);
    const before = count();
    await page.evaluate(() => window.next.router.push('/home'));
    await page.waitForSelector('.chat-home-headline'); await page.waitForTimeout(2500);
    const back = count() - before;
    const words = await hero(page);
    await context.close();
    return { first, back, words };
  };
  await check('revisit: back on the home after the status cache expires, no /canvas/status call (main: none)', async () => {
    const mine = await revisit(BASE);
    console.log(`     this branch: first load ${mine.first}, on return ${mine.back}; headline ${JSON.stringify(mine.words)}`);
    expect(mine.back === 0, 'the home asked for the status again: ' + mine.back);
    if (process.env.MAIN_BASE) {
      const main = await revisit(process.env.MAIN_BASE);
      console.log(`     main:        first load ${main.first}, on return ${main.back}`);
      expect(main.first === mine.first && main.back === mine.back, `main ${main.first}/${main.back}, here ${mine.first}/${mine.back}`);
    }
  });

  await check('a class change asks the server for nothing', async () => {
    const { page, state, context } = await open(browser);
    const before = state.calls.length;
    for (const [code] of CLASSES) { await pick(page, code); await page.waitForTimeout(250); }
    await pick(page, 'All classes');
    await page.waitForTimeout(400);
    const made = state.calls.slice(before).filter(call => !/\/auth\/me|\/auth\/refresh|\/folders/.test(call));
    expect(made.length === 0, 'requests after picking: ' + made.join(', '));
    await context.close();
  });

  await check('the composer\'s own picker changes the headline too, and a class link opens with its headline', async () => {
    const { page, context } = await open(browser);
    await page.locator('.composer .c-class-picker').first().click();
    await page.getByRole('menuitem', { name: /CHM 110/ }).click();
    await page.waitForTimeout(350);
    expect(expected.class(await hero(page)), JSON.stringify(await hero(page)));
    await page.goto(`${BASE}/home?class=${BUS}`);
    await page.waitForSelector('.chat-home-headline');
    await page.waitForTimeout(900);
    expect(expected.deadline(await hero(page)), JSON.stringify(await hero(page)));
    await context.close();
  });

  for (const [theme, look, name] of [['light', '', 'light'], ['dark', '', 'dark'], ['light', 'paper-clay', 'paper-clay'], ['dark', 'paper-clay', 'paper-clay dark']]) {
    for (const width of [1440, 390]) {
      await check(`contrast, ${name}, ${width}: every headline and line is at least 4.5:1 on what is behind it`, async () => {
        const { page, context } = await open(browser, { width, height: width < 600 ? 844 : 900, theme, look });
        const bad = [];
        let lowest = Infinity;
        for (const [code] of [['All classes'], ...CLASSES]) {
          await pick(page, code);
          await page.waitForTimeout(350);
          (await contrast(page)).forEach(item => { lowest = Math.min(lowest, item.ratio); if (item.ratio < item.need) bad.push(`${code}: ${item.ratio.toFixed(2)}:1 "${item.label}"`); });
          if (code === 'BIO 101' || code === 'All classes') await shot(page, `${code.replace(/ /g, '-')}-${width}-${name.replace(/ /g, '-')}`);
        }
        console.log(`     lowest ${lowest.toFixed(2)}:1 over the greeting and each branch`);
        expect(bad.length === 0, bad.join(' | '));
        await context.close();
      });
    }
  }

  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`\n${results.length - failed} of ${results.length} passed.`);
  process.exit(failed ? 1 : 0);
})();
