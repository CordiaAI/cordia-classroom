// Dashboard and Calendar across the 8-cell matrix (desktop/phone x light/dark x Clouds/own wallpaper).
//   BASE=http://localhost:3202 PHOTO=/path.jpg OUT=/dir CHROME=/usr/bin/google-chrome node tests/qa/dates-matrix.cjs
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { openCell } = require('./matrix-setup.cjs');
const { createState } = require('./mock-api.cjs');
const BASE = process.env.BASE || 'http://localhost:3202';
const OUT = process.env.OUT || path.join(__dirname, 'out');
fs.mkdirSync(OUT, { recursive: true });
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  for (const scene of (process.env.SCENES || 'dashboard,calendar').split(',')) for (const device of ['desktop', 'phone']) for (const scheme of ['light', 'dark']) for (const bg of ['clouds', 'wallpaper']) {
    const state = createState(true); state.coursework = true;
    const { context, page } = await openCell(browser, { base: BASE, device, scheme, bg, photo: process.env.PHOTO, state });
    await page.goto(BASE + '/' + scene); await page.waitForTimeout(3000);
    if (scene === 'dashboard') { const tab = page.getByRole('tab', { name: /Upcoming/ }); if (await tab.count()) await tab.first().click(); await page.waitForTimeout(500); }
    await page.screenshot({ path: path.join(OUT, `${scene}-${device}-${scheme}-${bg}.png`) });
    await context.close();
  }
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
