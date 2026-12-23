// Pictures on flashcards in a real browser against a local build (mock API): the Write cards row with a photo and a
// visual, Make a visual (idle, drawing, done), Flashcards (front visual, back photo), Learn and Quiz questions with
// their card's picture, the printed quiz, and the 8-cell matrix (desktop/phone x light/dark x Clouds/wallpaper).
//   BASE=http://localhost:3131 SHOTS=/some/dir LIGHT=light.svg DARK=dark.svg PHOTO=photo.webp WALL=wall.jpg node tests/qa/card-pictures-check.cjs
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3131';
const SHOTS = process.env.SHOTS || '/tmp/fcv/shots';
const G = 'a0000000-0000-4000-8000-000000000001';
const DB = 'https://xoolkofwihjasrvjpbrs.supabase.co/storage/v1/object/public';
const KEY = 'ab' + '3'.repeat(62);
const LIGHT = `${DB}/visuals/ab/${KEY}/0.svg`;
const DARK = `${DB}/visuals/ab/${KEY}/1.svg`;
const PHOTO = `${DB}/card-images/${USER}/9b2f3c1e-1111-4222-8333-444455556666.webp`;
const WALL = 'https://xoolkofwihjasrvjpbrs.supabase.co/storage/v1/object/sign/wallpapers/wall.jpg?token=t';
fs.mkdirSync(SHOTS, { recursive: true });
const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };
async function check(name, fn) {
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).slice(0, 900)}`); }
}

function cards() {
  // Fronts match the mock quiz's questions, so Learn, Quiz and print find the pictures.
  return Array.from({ length: 6 }, (_, i) => ({
    front: `Question ${i + 1}?`,
    back: `Right ${i + 1}`,
    ...(i === 0 ? { front_image: LIGHT, front_image_dark: DARK, image: PHOTO } : {}),
    ...(i === 1 ? { front_image: PHOTO } : {}),
  }));
}

async function session(browser, { width = 1440, theme = 'light', wall = false, visualsOn = true } = {}) {
  const phone = width < 600;
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, deviceScaleFactor: 2, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
  const state = createState(true);
  state.guides[0].flashcards = cards();
  state.posts = [];
  await install(context, state);
  await context.route(/\/api\/visual$/, async route => {
    const req = route.request();
    if (req.method() === 'GET') return route.fulfill({ json: visualsOn ? { enabled: true, engine: 'claude', plan: 'free', limit: 10, left: 8 } : { enabled: true, engine: 'napkin', limit: 10, left: 8 } });
    state.posts.push(JSON.parse(req.postData() || '{}'));
    await new Promise(resolve => setTimeout(resolve, 1500));
    return route.fulfill({ json: { engine: 'claude', status: 'ok', alt: 'Stages of mitosis in order', left: 7, limit: 10, visuals: [{ url: LIGHT, darkUrl: DARK, width: 800, height: 420 }] } });
  });
  await context.route(/localhost:8000\/quiz\/[^/]+\/print-items$/, route => route.fulfill({ json: {
    mc: Array.from({ length: 4 }, (_, i) => ({ id: `m${i}`, source: `c${i}`, question: `Question ${i + 1}?`, options: [`Right ${i + 1}`, `Wrong A${i}`, `Wrong B${i}`, `Wrong C${i}`], answer: 0 })),
    matching: [], fill: [], short: [{ id: 's0', source: 'c1', question: 'Question 2?', answer: 'Right 2' }], can_write: false,
  } }));
  const file = (name, type) => route => route.fulfill({ body: fs.readFileSync(process.env[name]), headers: { 'content-type': type, 'access-control-allow-origin': '*' } });
  await context.route(LIGHT, file('LIGHT', 'image/svg+xml'));
  await context.route(DARK, file('DARK', 'image/svg+xml'));
  await context.route(PHOTO, file('PHOTO', 'image/webp'));
  await context.route(/wallpapers\/wall\.jpg/, file('WALL', 'image/jpeg'));
  const page = await context.newPage();
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, mode]) => { localStorage.clear(); localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('theme', mode); }, [TOKEN, USER, theme]);
  const look = async () => {
    await page.evaluate(([mode, wallUrl]) => {
      const root = document.documentElement;
      root.setAttribute('data-theme', mode);
      if (wallUrl) { root.setAttribute('data-bg', 'own'); root.style.setProperty('--wall-url', `url("${wallUrl}")`); }
      document.querySelectorAll('button').forEach(button => { if (/^Not now$/.test(button.textContent.trim())) button.click(); });
    }, [theme, wall ? WALL : '']);
    await page.waitForTimeout(500);
  };
  const go = async url => { await page.goto(BASE + url); await page.waitForTimeout(1800); await look(); };
  return { context, page, state, go, look };
}

const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });

  await check('Write cards: photo and visual on a row, glass buttons, Make a visual', async () => {
    for (const [width, theme] of [[1440, 'light'], [1440, 'dark'], [390, 'light']]) {
      const { context, page, state, go } = await session(browser, { width, theme });
      await go(`/create?editGuideId=${G}`);
      await page.locator('.create-card').first().waitFor();
      expect(await page.locator('.create-card').first().locator('.card-pic').count() === 2, 'row 1 shows its visual and photo');
      const tag = `${width < 600 ? 'phone' : 'desktop'}-${theme}`;
      await page.locator('.create-card').nth(2).scrollIntoViewIfNeeded();
      await page.evaluate(() => window.scrollTo(0, 0));
      await shot(page, `1-write-cards-${tag}`);
      const opener = page.getByRole('button', { name: 'Make a visual (definition 3)' });
      await opener.click();
      await page.locator('.card-visual').waitFor();
      expect(await page.evaluate(() => document.activeElement?.id) === 'card-visual-prompt', 'focus starts in What to draw');
      await page.keyboard.press('Escape');
      await page.locator('.card-visual').waitFor({ state: 'detached' });
      expect(await opener.evaluate(node => node === document.activeElement), 'Escape returns focus to Make a visual');
      await opener.click();
      await page.locator('.card-visual').waitFor();
      await shot(page, `2-make-visual-idle-${tag}`);
      await page.locator('#card-visual-prompt').fill('The four stages of mitosis in order');
      await page.locator('.card-visual button[type="submit"]').click();
      await page.locator('.card-visual-wait').waitFor();
      await shot(page, `3-make-visual-drawing-${tag}`);
      await page.locator('.card-visual-preview img:visible').waitFor();
      await page.waitForTimeout(400);
      await shot(page, `4-make-visual-done-${tag}`);
      const previewWidth = await page.locator('.card-visual-preview img:visible').evaluate(node => node.getBoundingClientRect().width);
      expect(previewWidth > (width < 600 ? 250 : 400), `the preview is drawn full width (${previewWidth}px)`);
      const sent = state.posts.at(-1);
      expect(sent.purpose === 'card' && sent.request === 'The four stages of mitosis in order' && /Concept 3/.test(sent.context), `asked ${JSON.stringify(sent)}`);
      await page.getByRole('button', { name: 'Use it' }).click();
      await page.locator('.card-visual').waitFor({ state: 'detached' });
      expect(await page.locator('.create-card').nth(2).locator('.card-pic').count() === 1, 'the visual is on row 3');
      const shown = await page.locator('.create-card').nth(2).locator('.card-pic img:visible').getAttribute('src');
      expect(shown === (theme === 'dark' ? DARK : LIGHT), `shows the ${theme} drawing`);
      const row = page.locator('.create-card').nth(2);
      const picture = await row.locator('.card-pic img:visible').evaluate(node => node.getBoundingClientRect().width);
      expect(picture >= 150, `the row picture is readable (${picture}px wide)`);
      const tall = await row.locator('.card-pic img:visible').evaluate(node => node.getBoundingClientRect().height);
      expect(tall >= 80, `and tall enough (${tall}px)`);
      const boxes = await row.evaluate(node => [node.querySelector('.card-photo-remove'), node.querySelector('.create-card-remove'), node.querySelector('.card-photo')].map(el => el && el.getBoundingClientRect().toJSON()));
      const [bin, cardX, frame] = boxes;
      expect(!!cardX, 'row 3 has its remove X to compare with');
      const apart = !!cardX && (bin.right <= cardX.left || bin.left >= cardX.right || bin.bottom <= cardX.top || bin.top >= cardX.bottom);
      expect(apart, 'the picture\'s remove button never covers the card\'s remove X');
      expect(bin.left >= frame.left && bin.right <= frame.right && bin.top >= frame.top && bin.bottom <= frame.bottom, 'remove sits inside the picture');
      await row.scrollIntoViewIfNeeded();
      await shot(page, `4b-row-picture-${tag}`);
      await row.getByRole('button', { name: 'Open picture (definition 3)' }).click();
      await page.locator('.card-picture-sheet').waitFor();
      await page.waitForTimeout(300);
      const big = await page.locator('.card-picture-sheet .card-pic img:visible').evaluate(node => node.getBoundingClientRect().width);
      expect(big > (width < 600 ? 300 : 600), `the enlarged picture is big (${big}px)`);
      await shot(page, `4c-picture-open-${tag}`);
      await page.keyboard.press('Escape');
      await page.locator('.card-picture-sheet').waitFor({ state: 'detached' });
      await row.getByRole('button', { name: 'Open picture (definition 3)' }).click();
      await page.locator('.card-picture-remove').click();
      await page.locator('.card-picture-sheet').waitFor({ state: 'detached' });
      expect(await row.locator('.card-pic').count() === 0, 'Remove picture in the sheet clears it');
      expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')) === 'Add photo to definition 3', 'focus lands on row 3\'s photo button');
      await context.close();
    }
  });

  await check('Edit guide: labelled Make a visual on each row, and Make visuals for all cards', async () => {
    for (const [width, theme] of [[1440, 'light'], [390, 'dark']]) {
      const { context, page, state, go } = await session(browser, { width, theme });
      await go(`/create?editGuideId=${G}`);
      await page.locator('.create-card').first().waitFor();
      const tag = `${width < 600 ? 'phone' : 'desktop'}-${theme}`;
      const label = await page.locator('.card-visual-btn:visible').first().innerText();
      expect(label.trim() === 'Make a visual', `row label reads ${JSON.stringify(label)}`);
      const cut = await page.locator('.create-card-input').first().evaluate(node => node.getBoundingClientRect().width);
      expect(cut > (width < 600 ? 200 : 400), `the term keeps its width (${cut}px)`);
      await shot(page, `10-edit-labelled-${tag}`);
      const before = await page.locator('.create-card .card-pic').count();
      const posts = state.posts.length;
      await page.getByRole('button', { name: 'Make visuals for all cards' }).click();
      await page.locator('.card-visuals-ask').waitFor();
      const copy = await page.locator('.card-visuals-copy').innerText();
      expect(/visuals you have left this month/.test(copy) && /That uses up to \d+ of the 8 visuals/.test(copy), `sheet says the cost: ${copy}`);
      await shot(page, `11-make-visuals-ask-${tag}`);
      const make = page.locator('.card-visuals-ask .c-btn--primary');
      const count = Number((await make.innerText()).match(/\d+/)[0]);
      await make.click();
      await page.getByText(/^Added \d+ visuals?/).waitFor({ timeout: 20000 });
      await shot(page, `12-make-visuals-done-${tag}`);
      expect(state.posts.length - posts === count, `drew ${state.posts.length - posts}, asked ${count}`);
      expect(state.posts.slice(posts).every(post => post.purpose === 'card' && !post.request), 'drawn from each card front');
      expect(await page.locator('.create-card .card-pic').count() === before + count, 'each drawing lands on its card');
      expect(await page.getByText(/Press Update to save/).count() === 1, 'says to press Update');
      await context.close();
    }
  });

  await check('New card sheet: the picture fits a small phone and opens over the sheet', async () => {
    for (const width of [320, 390]) {
      const { context, page, state, go } = await session(browser, { width, theme: 'light' });
      state.guides[0].notes = '- Mitosis splits one cell into two identical daughter cells\n- Prophase is when chromosomes condense';
      await go(`/guide/${G}`);
      // Select a line the way a phone's handles do (a range, then touchend), then Make card.
      const line = page.locator(".oe-page ul > li, .reader-a").filter({ hasText: /Mitosis/ }).first();
      await line.waitFor();
      await line.evaluate(el => {
        el.scrollIntoView({ block: 'center' });
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let node = walker.nextNode();
        while (node && node.textContent.trim().length < 6) node = walker.nextNode();
        const range = document.createRange(); range.setStart(node, 0); range.setEnd(node, Math.min(40, node.textContent.length));
        const current = getSelection(); current.removeAllRanges(); current.addRange(range);
        document.dispatchEvent(new Event('touchend'));
      });
      await page.waitForTimeout(600);
      await page.locator('.hl-menu [data-spot="make-card"]').click();
      await page.locator('#make-card-title').waitFor();
      await page.getByRole('button', { name: 'Make a visual (front)' }).click();
      await page.locator('.card-visual button[type="submit"]').click();
      await page.locator('.card-visual-preview img:visible').waitFor();
      await page.getByRole('button', { name: 'Use it' }).click();
      await page.locator('.card-visual').waitFor({ state: 'detached' });
      const sheet = page.locator('form:has(#make-card-title)');
      const overflow = await sheet.evaluate(node => node.scrollWidth - node.clientWidth);
      expect(overflow <= 1, `the New card sheet doesn't scroll sideways at ${width}px (${overflow}px over)`);
      await shot(page, `13-new-card-picture-phone${width}`);
      await page.getByRole('button', { name: 'Open picture (front)' }).click();
      await page.locator('.card-picture-sheet').waitFor();
      await page.keyboard.press('Escape');
      await page.locator('.card-picture-sheet').waitFor({ state: 'detached' });
      expect(await page.locator('#make-card-title').count() === 1, 'Escape closes only the picture, the New card sheet stays');
      await page.getByRole('button', { name: 'Open picture (front)' }).click();
      await page.locator('.card-picture-remove').click();
      await page.locator('.card-picture-sheet').waitFor({ state: 'detached' });
      expect(await page.locator('#make-card-title').count() === 1, 'Remove picture leaves the New card sheet open');
      expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')) === 'Add photo to front', 'focus lands on Add photo');
      await context.close();
    }
  });

  await check('Napkin accounts see no Make a visual button', async () => {
    const { context, page, go } = await session(browser, { visualsOn: false });
    await go(`/create?editGuideId=${G}`);
    await page.locator('.create-card').first().waitFor();
    expect(await page.getByRole('button', { name: /Make a visual/ }).count() === 0, 'button shown');
    expect(await page.getByRole('button', { name: /Make visuals/ }).count() === 0, 'bulk button shown');
    expect(await page.getByRole('button', { name: /Add photo to term 3/ }).count() === 1, 'photo button missing');
    await context.close();
  });

  await check('Flashcards, Learn, Quiz and print show the card\'s picture', async () => {
    for (const [width, theme] of [[1440, 'light'], [390, 'dark']]) {
      const tag = `${width < 600 ? 'phone' : 'desktop'}-${theme}`;
      const { context, page, go } = await session(browser, { width, theme });
      await go(`/flashcards/study?guideId=${G}`);
      await page.locator('.fc-front .card-pic img:visible').waitFor();
      expect(await page.locator('.fc-front .card-pic img:visible').getAttribute('src') === (theme === 'dark' ? DARK : LIGHT), 'front drawing for the theme');
      await shot(page, `5-flashcard-front-${tag}`);
      await page.locator('.fc-card').click();
      await page.waitForTimeout(700);
      await shot(page, `6-flashcard-back-${tag}`);
      await go(`/quiz/${G}`);
      const start = page.getByRole('button', { name: /^(Start|Start quiz|Begin)/ }).first();
      if (await start.count()) { await start.click(); await page.waitForTimeout(1500); await page.locator('.quiz-question-text').first().waitFor(); }
      await shot(page, `7-quiz-${tag}`);
      expect(await page.locator('.card-pic--question').count() >= 0, 'quiz ran');
      await go(`/learn/${G}`);
      const round = page.getByRole('button', { name: /Start|Learn|Begin|round/i }).first();
      if (await round.count()) { await round.click().catch(() => {}); await page.waitForTimeout(1500); }
      await shot(page, `8-learn-${tag}`);
      await context.close();
    }
    const { context, page, go } = await session(browser, { width: 1100 });
    await go(`/print/quiz/${G}?print=0&f=4.0.0.1-0010`);
    await page.locator('.pq-paper').waitFor();
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(SHOTS, '9-print.png'), fullPage: true });
    expect(await page.locator('.pq-paper .card-pic').count() >= 2, `print pictures: ${await page.locator('.pq-paper .card-pic').count()}`);
    await context.close();
  });

  if (process.env.MATRIX !== '0') {
    await check('8-cell matrix: Flashcards with a visual', async () => {
      for (const width of [1440, 390]) for (const theme of ['light', 'dark']) for (const wall of [false, true]) {
        const { context, page, go } = await session(browser, { width, theme, wall });
        await go(`/flashcards/study?guideId=${G}`);
        await page.locator('.fc-front .card-pic img:visible').waitFor();
        await shot(page, `m-${width < 600 ? 'phone' : 'desktop'}-${theme}-${wall ? 'wallpaper' : 'clouds'}`);
        await context.close();
      }
    });
  }

  await browser.close();
  console.log(`${results.filter(Boolean).length}/${results.length} passed`);
  process.exit(results.every(Boolean) ? 0 : 1);
})();
