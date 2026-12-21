// Profile photo: Settings › Account and the account avatars (top bar, sidebar) with a Google photo, the student's
// own photo, after Remove (Undo showing, Google photo back), with only initials, and with Google refusing the photo.
// Then the 8-cell matrix (desktop/phone x light/dark x Clouds/own wallpaper) with the own photo. Mock API, local server:
//   BASE=http://localhost:3123 PHOTO=/tmp/av/own.jpg GOOGLE=/tmp/av/google.png WALL=/tmp/av/wall.jpg SHOTS=/tmp/av/shots node tests/qa/avatar-check.cjs
const path = require('path');
const fs = require('fs');
const { chromium, devices } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3123';
const SHOTS = process.env.SHOTS || '/tmp/av/shots';
const STORAGE = 'https://xoolkofwihjasrvjpbrs.supabase.co/storage/v1/object/';
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'PUT, OPTIONS' };
const GOOGLE_URL = 'https://lh3.googleusercontent.com/a/ACg8ocTestPhoto=s96-c';
fs.mkdirSync(SHOTS, { recursive: true });

const b64 = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');
const token = meta => `${b64({ alg: 'HS256' })}.${b64({ sub: USER, email: 'test.student@example.com', exp: Math.floor(Date.now() / 1000) + 86400, user_metadata: { name: 'Test Student', ...meta } })}.sig`;

async function session(contextOptions, { google = true, googleStatus = 200 } = {}) {
  const browser = await chromium.launch();
  const ctx = await browser.newContext(contextOptions);
  await install(ctx, createState(true));
  const stored = {};
  const problems = [];
  for (const bucket of ['avatars', 'wallpapers']) {
    const name = `${USER}/aaaaaaaa-bbbb-4ccc-8ddd-${bucket === 'avatars' ? '00000000000a' : '00000000000b'}.webp`;
    await ctx.route(url => url.href.startsWith(`${STORAGE}upload/sign/${bucket}/`), async route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 200, headers: CORS });
      stored[bucket] = route.request().postDataBuffer();
      return route.fulfill({ status: 200, headers: CORS, json: { Key: name } });
    });
    await ctx.route(new RegExp(`/api/${bucket === 'avatars' ? 'avatar' : 'wallpaper'}(\\?|$)`), async route => {
      const req = route.request();
      if (req.method() === 'DELETE') { delete stored[bucket]; return route.fulfill({ json: { deleted: 1 } }); }
      const body = JSON.parse(req.postData() || '{}');
      if (body.step === 'start') return route.fulfill({ json: { path: name, uploadUrl: `${STORAGE}upload/sign/${bucket}/${name}?token=up` } });
      return route.fulfill({ json: { path: name, url: `${STORAGE}sign/${bucket}/${name}?token=t1`, expiresAt: Date.now() + 7 * 864e5 } });
    });
    await ctx.route(url => url.href.startsWith(`${STORAGE}sign/${bucket}/`), route => route.fulfill({ body: stored[bucket], contentType: 'image/webp' }));
  }
  await ctx.route(url => url.hostname === 'lh3.googleusercontent.com', route => {
    if (!route.request().url().endsWith('=s192-c')) problems.push(`google size: ${route.request().url()}`);
    if (route.request().headers().referer) problems.push('google got a referrer');
    return googleStatus === 200 ? route.fulfill({ body: fs.readFileSync(process.env.GOOGLE), contentType: 'image/png' }) : route.fulfill({ status: googleStatus, body: '' });
  });
  const page = await ctx.newPage();
  page.on('console', msg => { if (/Content Security Policy|securitypolicy/i.test(msg.text())) problems.push(msg.text()); });
  await page.goto(BASE + '/login');
  await page.evaluate(([t, user]) => { localStorage.clear(); localStorage.setItem('authToken', t); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); }, [token(google ? { avatar_url: GOOGLE_URL, picture: GOOGLE_URL } : {}), USER]);
  return { browser, page, stored, problems };
}

const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
const settle = page => page.waitForTimeout(900);
async function photos(page) {
  return page.$$eval('.c-avatar-photo', images => images.map(img => ({ src: img.currentSrc.split('?')[0].slice(-40), ok: img.complete && img.naturalWidth > 0 })));
}

async function states() {
  const desktop = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 };
  // 1. Google photo, then the student's own, then Remove (Undo showing, Google back).
  const { browser, page, stored, problems } = await session(desktop);
  await page.goto(BASE + '/settings');
  await page.waitForSelector('.me-card');
  await settle(page);
  console.log('google', JSON.stringify(await photos(page)));
  await shot(page, 'states-1-google');
  await page.setInputFiles('.me-card input[type=file]', process.env.PHOTO);
  await page.waitForFunction(() => [...document.querySelectorAll('.c-avatar-photo')].some(img => img.src.includes('/sign/avatars/')), null, { timeout: 20000 });
  await settle(page);
  console.log('own', JSON.stringify(await photos(page)), 'bytes', stored.avatars?.length, 'webp', stored.avatars?.subarray(8, 12).toString());
  await shot(page, 'states-2-own');
  await page.goto(BASE + '/home');
  await settle(page);
  await shot(page, 'states-3-own-home');
  await page.goto(BASE + '/settings');
  await page.waitForSelector('.me-card');
  await settle(page);
  await page.getByRole('button', { name: 'Remove photo' }).click();
  await page.waitForTimeout(500);
  console.log('removed', JSON.stringify(await photos(page)));
  await shot(page, 'states-4-removed-undo');
  await page.locator('.c-toast-host [data-toast="undo"] button').first().click();
  await settle(page);
  console.log('undone', JSON.stringify(await photos(page)), 'stored still', Boolean(stored.avatars));
  await page.getByRole('button', { name: 'Remove photo' }).click();
  await page.waitForTimeout(7500);
  console.log('final', JSON.stringify(await photos(page)), 'stored after window', Boolean(stored.avatars));
  console.log('problems', JSON.stringify(problems));
  await browser.close();
  // 2. No Google photo: initials. 3. Google refuses the photo: initials, no broken image.
  for (const [label, options] of [['states-5-initials', { google: false }], ['states-6-google-refused', { googleStatus: 403 }]]) {
    const run = await session(desktop, options);
    await run.page.goto(BASE + '/settings');
    await run.page.waitForSelector('.me-card');
    await settle(run.page);
    console.log(label, JSON.stringify(await photos(run.page)), 'initials', await run.page.locator('.me-avatar').innerText());
    await shot(run.page, label);
    await run.browser.close();
  }
}

async function matrix(label, contextOptions) {
  const { browser, page, problems } = await session(contextOptions);
  await page.goto(BASE + '/settings');
  await page.waitForSelector('.me-card');
  await page.setInputFiles('.me-card input[type=file]', process.env.PHOTO);
  await page.waitForFunction(() => [...document.querySelectorAll('.c-avatar-photo')].some(img => img.src.includes('/sign/avatars/')), null, { timeout: 20000 });
  const open = async () => { await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:make-it-yours'))); await page.waitForSelector('.miy-sheet'); await page.waitForTimeout(400); };
  const close = async () => { await page.keyboard.press('Escape'); await page.waitForTimeout(600); };
  await open();
  await page.setInputFiles('.miy-file', process.env.WALL);
  await page.waitForFunction(() => document.documentElement.getAttribute('data-bg') === 'own', null, { timeout: 30000 });
  for (const theme of ['Light', 'Dark']) {
    for (const bg of ['Clouds', 'Your own']) {
      if (!(await page.locator('.miy-sheet').count())) await open();
      await page.locator('[aria-labelledby="miy-l-appearance"] button', { hasText: theme }).click();
      await page.locator('[aria-labelledby="miy-l-bg"] [role="radio"]', { hasText: bg }).click();
      await page.waitForTimeout(300);
      await close();
      await page.waitForTimeout(500);
      await page.evaluate(() => window.scrollTo(0, 0));
      await shot(page, `${label}-${theme.toLowerCase()}-${bg === 'Clouds' ? 'clouds' : 'wallpaper'}`);
    }
  }
  console.log(label, 'problems', JSON.stringify(problems));
  await browser.close();
}

(async () => {
  if (process.env.ONLY !== 'matrix') await states();
  if (process.env.ONLY !== 'states') {
    await matrix('desktop', { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    await matrix('phone', { ...devices['iPhone 13'] });
  }
})();
