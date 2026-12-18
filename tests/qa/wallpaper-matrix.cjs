// Live-check matrix for "Your own" (W1): /home at desktop and phone, light and dark, on Clouds and on the student's
// photo, one screenshot per cell (plus the photo at Dim 40 and at 200% zoom). Mock API, local server:
//   BASE=http://localhost:3123 PHOTO=/path/photo.jpg SHOTS=/some/dir node tests/qa/wallpaper-matrix.cjs
const path = require('path');
const fs = require('fs');
const { chromium, devices } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3123';
const SHOTS = process.env.SHOTS || '/tmp/wp/matrix';
const SIGN = 'https://xoolkofwihjasrvjpbrs.supabase.co/storage/v1/object/sign/wallpapers/';
const UPLOAD = 'https://xoolkofwihjasrvjpbrs.supabase.co/storage/v1/object/upload/sign/wallpapers/';
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'PUT, OPTIONS' };
fs.mkdirSync(SHOTS, { recursive: true });

async function run(label, contextOptions) {
  const browser = await chromium.launch();
  const ctx = await browser.newContext(contextOptions);
  await install(ctx, createState(true));
  const name = `${USER}/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.webp`;
  let bytes = null;
  await ctx.route(url => url.href.startsWith(UPLOAD), async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 200, headers: CORS });
    bytes = route.request().postDataBuffer();
    return route.fulfill({ status: 200, headers: CORS, json: { Key: name } });
  });
  await ctx.route(/\/api\/wallpaper(\?|$)/, async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    if (body.step === 'start') return route.fulfill({ json: { path: name, uploadUrl: `${UPLOAD}${name}?token=up` } });
    return route.fulfill({ json: { path: name, url: `${SIGN}${name}?token=t1`, expiresAt: Date.now() + 7 * 864e5 } });
  });
  await ctx.route(url => url.href.startsWith(SIGN), route => route.fulfill({ body: bytes, contentType: 'image/webp' }));
  const page = await ctx.newPage();
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user]) => { localStorage.clear(); localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); }, [TOKEN, USER]);
  await page.goto(BASE + '/home');
  await page.waitForTimeout(2500);
  const open = async () => { await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:make-it-yours'))); await page.waitForSelector('.miy-sheet'); await page.waitForTimeout(400); };
  const close = async () => { await page.keyboard.press('Escape'); await page.waitForTimeout(600); };
  await open();
  await page.setInputFiles('.miy-file', process.env.PHOTO);
  await page.waitForFunction(() => document.documentElement.getAttribute('data-bg') === 'own', null, { timeout: 30000 });
  for (const theme of ['Light', 'Dark']) {
    for (const bg of ['Clouds', 'Your own']) {
      if (!(await page.locator('.miy-sheet').count())) await open();
      await page.locator('[aria-labelledby="miy-l-appearance"] button', { hasText: theme }).click();
      await page.locator('[aria-labelledby="miy-l-bg"] [role="radio"]', { hasText: bg }).click();
      await page.waitForTimeout(300);
      await close();
      await page.waitForTimeout(500);
      await page.screenshot({ path: path.join(SHOTS, `${label}-${theme.toLowerCase()}-${bg === 'Clouds' ? 'clouds' : 'wallpaper'}.png`) });
    }
  }
  // The photo at Dim 40 (wash and a little blur) and at 200% zoom, in dark, with the sheet open.
  await open();
  await page.locator('.miy-own-panel').scrollIntoViewIfNeeded();
  await page.locator('.miy-own-dimrow [role="slider"]').focus();
  for (let i = 0; i < 8; i += 1) await page.keyboard.press('ArrowRight');
  await page.locator('.miy-own-zoom [role="slider"]').focus();
  for (let i = 0; i < 10; i += 1) await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS, `${label}-dark-wallpaper-dim40-zoom200-sheet.png`) });
  await close();
  await page.screenshot({ path: path.join(SHOTS, `${label}-dark-wallpaper-dim40-zoom200.png`) });
  await browser.close();
  console.log(`done ${label}`);
}

(async () => {
  await run('desktop', { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await run('phone', { ...devices['iPhone 13'] });
})();
