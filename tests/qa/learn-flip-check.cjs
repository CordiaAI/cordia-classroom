// Learn's flip card (.learn-flip): at every animation frame of a flip, and back, at most one face is visible, in light and dark.
//   BASE=http://localhost:3201 OUT=/tmp/shots CHROME=/usr/bin/google-chrome node tests/qa/learn-flip-check.cjs
const fs = require('fs');
const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3201';
const OUT = process.env.OUT || path.join(__dirname, 'out');
const GUIDE = 'a0000000-0000-4000-8000-000000000002';
fs.mkdirSync(OUT, { recursive: true });
let failed = 0;
const check = (name, ok, detail) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + detail}`); if (!ok) failed += 1; };

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  for (const scheme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme, deviceScaleFactor: 2 });
    await install(context, createState(true));
    const page = await context.newPage();
    await page.goto(BASE + '/login');
    await page.evaluate(([token, user, theme]) => {
      localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r');
      localStorage.setItem('theme', theme); localStorage.setItem('cordiaShell', JSON.stringify({ user: 'u1', on: true }));
    }, [TOKEN, USER, scheme]);
    await page.goto(BASE + `/learn/${GUIDE}`);
    // Ways are toggles: keep only "Flashcards" (self) on, so every card is a flip card.
    await page.locator('[data-agent-target="learn.way:self"]').waitFor({ timeout: 20000 });
    const self = page.locator('[data-agent-target="learn.way:self"]');
    if ((await self.getAttribute('aria-pressed')) !== 'true') await self.click();
    const others = page.locator('[data-agent-target^="learn.way:"][aria-pressed="true"]:not([data-agent-target="learn.way:self"])');
    for (let n = 0; n < 6 && await others.count(); n += 1) await others.first().click();
    if (!(await page.locator('.learn-flip').count())) await page.locator('[data-agent-target="learn.start"]').click({ timeout: 8000 }).catch(() => {});
    await page.locator('.learn-flip').waitFor({ timeout: 15000 }).catch(async error => { await page.screenshot({ path: path.join(OUT, 'learn-flip-debug.png') }); throw error; });
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUT, `learn-flip-front-${scheme}.png`) });
    for (const [label, expectBack] of [['front to back', true], ['back to front', false]]) {
      const frames = page.evaluate(() => new Promise(resolve => {
        const seen = []; const start = performance.now();
        (function tick() {
          seen.push([...document.querySelectorAll('.learn-flip-face')].map(face => getComputedStyle(face).visibility === 'visible'));
          if (performance.now() - start < 800) requestAnimationFrame(tick); else resolve(seen);
        })();
      }));
      await page.locator('.learn-flip').click();
      const seen = await frames;
      const worst = Math.max(...seen.map(frame => frame.filter(Boolean).length));
      check(`${scheme}: ${label}: at most one face visible in all ${seen.length} frames`, worst <= 1, `worst ${worst}`);
      const last = seen[seen.length - 1];
      check(`${scheme}: ${label}: ends on the ${expectBack ? 'answer' : 'question'}`, last[expectBack ? 1 : 0] && !last[expectBack ? 0 : 1], JSON.stringify(last));
      await page.screenshot({ path: path.join(OUT, `learn-flip-${expectBack ? 'back' : 'front-again'}-${scheme}.png`) });
    }
    await context.close();
  }
  await browser.close();
  if (failed) { console.log(`${failed} check(s) failed`); process.exit(1); }
})().catch(error => { console.error(error); process.exit(1); });
