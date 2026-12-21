// The result of the chat -> tool click, in 8 cells: desktop 1440x900 / phone 390x844 x light / dark x Clouds / wallpaper.
// Desktop clicks the rail's Flashcards button (lands on the Library picker); the phone has no rail, so it taps the
// reply's tool card (lands on the flashcards page).
//   BASE=http://localhost:3201 PHOTO=/path/photo.jpg OUT=/some/dir CHROME=/usr/bin/google-chrome node tests/qa/rail-nav-matrix.cjs
const fs = require('fs');
const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { openCell } = require('./matrix-setup.cjs');
const { createState } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3201';
const OUT = process.env.OUT || path.join(__dirname, 'out');
const PHOTO = process.env.PHOTO;
const GUIDE = 'a0000000-0000-4000-8000-000000000002';
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  let failed = 0;
  for (const device of ['desktop', 'phone']) for (const scheme of ['light', 'dark']) for (const bg of ['clouds', 'wallpaper']) {
    const state = createState(true);
    state.chatReply = () => ({ answer: 'Here are your cards for Cell Biology Basics.', link: { href: `/flashcards/study?guideId=${GUIDE}`, label: 'Cell Biology Basics' } });
    const { context, page } = await openCell(browser, { base: BASE, device, scheme, bg, photo: PHOTO, state });
    const tag = `${device}-${scheme}-${bg}`;
    await page.goto(BASE + '/home');
    const box = page.locator('.composer-box textarea, textarea').first();
    await box.waitFor({ timeout: 20000 });
    await box.fill('Show me my flashcards');
    await box.press('Enter');
    await page.locator('.cordia-tutor-message.ai').first().waitFor({ timeout: 20000 });
    await page.waitForTimeout(500);
    const own = await page.evaluate(() => document.documentElement.getAttribute('data-bg'));
    if ((bg === 'wallpaper') !== (own === 'own')) { failed += 1; console.log(`FAIL ${tag}: data-bg is ${own}`); }
    if (device === 'desktop') { await page.locator('.c-rail a[aria-label="Flashcards"]').click(); await page.waitForURL(/\/library\?for=flashcards/, { timeout: 8000 }); }
    else { await page.locator('a.tool-card').first().click(); await page.waitForURL(/\/flashcards\/study/, { timeout: 8000 }); }
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(OUT, `${tag}.png`) });
    console.log(`ok   ${tag} -> ${page.url().replace(BASE, '')} (data-bg=${own})`);
    await context.close();
  }
  await browser.close();
  if (failed) process.exit(1);
})().catch(error => { console.error(error); process.exit(1); });
