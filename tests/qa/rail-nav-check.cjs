// Rail clicks in a Tutor chat go to the tool's own full page (never a pane beside or over the chat), a Tutor
// tool card is a link to the tool's page, and a flashcard flip shows one side at a time (front, midpoint, back).
// Run the app on the port first (next start: the mock answers /api/new-shell):
//   BASE=http://localhost:3201 LABEL=after OUT=/tmp/shots node tests/qa/rail-nav-check.cjs
// LABEL=before runs the same steps against a build of origin/main and only takes screenshots (no checks fail the run).
const fs = require('fs');
const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3201';
const OUT = process.env.OUT || path.join(__dirname, 'out');
const LABEL = process.env.LABEL || 'after';
const GUIDE = 'a0000000-0000-4000-8000-000000000002';
fs.mkdirSync(OUT, { recursive: true });
let failed = 0;
const strict = LABEL === 'after';
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); }
  catch (error) { if (strict) failed += 1; console.log(`${strict ? 'FAIL' : 'note'} ${name}\n     ${String(error.message || error).split('\n')[0].slice(0, 240)}`); }
}
const expect = (condition, message) => { if (!condition) throw new Error(message); };

async function open(browser, scheme, viewport) {
  const context = await browser.newContext({ viewport, colorScheme: scheme, deviceScaleFactor: 2 });
  const state = createState(true);
  state.chatReply = () => ({ answer: 'Here are your cards for Cell Biology Basics.', link: { href: `/flashcards/study?guideId=${GUIDE}`, label: 'Cell Biology Basics' } });
  await install(context, state);
  const page = await context.newPage();
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, theme]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r');
    localStorage.setItem('theme', theme);
    localStorage.setItem('cordiaShell', JSON.stringify({ user: 'u1', on: true }));
  }, [TOKEN, USER, scheme]);
  return { context, page };
}

async function chatWithReply(page) {
  await page.goto(BASE + '/home');
  const box = page.locator('.composer-box textarea, textarea').first();
  await box.waitFor({ timeout: 20000 });
  await box.fill('Show me my flashcards');
  await box.press('Enter');
  await page.locator('.cordia-tutor-message.ai').first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(500);
}

async function run() {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  for (const scheme of ['light', 'dark']) {
    for (const [device, viewport] of [['desktop', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
      const { context, page } = await open(browser, scheme, viewport);
      const tag = `${LABEL}-chat-rail-${device}-${scheme}`;
      await chatWithReply(page);
      await page.screenshot({ path: path.join(OUT, `${tag}-0-chat.png`) });
      if (device === 'desktop') {
        await check(`${scheme}: the rail Flashcards button is a link to a full page`, async () => {
          const rail = page.locator('.c-rail a[aria-label="Flashcards"]');
          expect(await rail.count() === 1, 'rail link missing');
          expect(await rail.getAttribute('href') === '/library?for=flashcards', 'href ' + await rail.getAttribute('href'));
        });
        await page.locator('.c-rail [aria-label="Flashcards"]').click();
        await page.waitForTimeout(1200);
        await page.screenshot({ path: path.join(OUT, `${tag}-1-after-click.png`) });
        await check(`${scheme}: the click navigates to /library?for=flashcards, with no pane and no squeezed chat`, async () => {
          expect(page.url().includes('/library?for=flashcards'), 'url ' + page.url());
          expect(await page.locator('.tool-pane, .tool-pane-slot, .chat-split').count() === 0, 'a pane element is mounted');
          expect(await page.locator('.c-rail [aria-label="Flashcards"][aria-current="page"]').count() === 1, 'rail not lit on the picker');
        });
        await check(`${scheme}: keyboard: Tab to a rail link and Enter navigates`, async () => {
          await page.goBack(); await page.waitForTimeout(800);
          await page.locator('.c-rail a[aria-label="Quiz"]').focus();
          await page.keyboard.press('Enter');
          await page.waitForURL(/\/library\?for=quiz/, { timeout: 8000 });
        });
        // A Tutor tool card is a link to the page.
        await page.goto(BASE + '/home'); await chatWithReply(page);
        await check(`${scheme}: a tool card in a reply navigates to the tool page`, async () => {
          const card = page.locator('a.tool-card').first();
          expect(await card.count() === 1, 'no tool card link');
          await card.click();
          await page.waitForURL(/\/flashcards\/study\?guideId=/, { timeout: 8000 });
        });
      } else {
        await check(`${scheme} phone: no pane anywhere in the chat`, async () => {
          expect(await page.locator('.tool-pane, .tool-pane-slot, .chat-split').count() === 0, 'a pane element is mounted');
        });
        await page.goto(BASE + '/library?for=flashcards'); await page.waitForTimeout(1200);
        await page.screenshot({ path: path.join(OUT, `${tag}-1-flashcards-page.png`) });
      }
      await context.close();
    }

    // The flip: front, edge-on midpoint, back. Only one face is ever visible.
    const { context, page } = await open(browser, scheme, { width: 1440, height: 900 });
    await page.goto(BASE + `/flashcards/study?guideId=${GUIDE}`);
    await page.locator('.fc-card').waitFor({ timeout: 20000 });
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUT, `${LABEL}-flashcard-front-${scheme}.png`) });
    const frames = page.evaluate(() => new Promise(resolve => {
      const seen = []; const start = performance.now();
      const faces = () => [...document.querySelectorAll('.fc-face')];
      (function tick() {
        seen.push(faces().map(face => getComputedStyle(face).visibility === 'visible'));
        if (performance.now() - start < 900) requestAnimationFrame(tick); else resolve(seen);
      })();
    }));
    await page.locator('.fc-card').click();
    const seen = await frames;
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(OUT, `${LABEL}-flashcard-back-${scheme}.png`) });
    await check(`${scheme}: during the whole flip at most one card face is visible`, async () => {
      const worst = Math.max(...seen.map(frame => frame.filter(Boolean).length));
      expect(worst <= 1, `${worst} faces visible in one frame`);
    });
    await check(`${scheme}: after the flip the point at the card's centre belongs to the back face, and the front is hidden`, async () => {
      const hit = await page.evaluate(() => {
        const card = document.querySelector('.fc-card'); const r = card.getBoundingClientRect();
        const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return { inBack: Boolean(el?.closest('.fc-back')), inFront: Boolean(el?.closest('.fc-front')), frontVisibility: getComputedStyle(document.querySelector('.fc-front')).visibility, backVisibility: getComputedStyle(document.querySelector('.fc-back')).visibility };
      });
      expect(hit.inBack && !hit.inFront && hit.frontVisibility === 'hidden' && hit.backVisibility === 'visible', JSON.stringify(hit));
    });
    await context.close();
  }
  await browser.close();
  if (failed) { console.log(`${failed} check(s) failed`); process.exit(1); }
}
run().catch(error => { console.error(error); process.exit(1); });
