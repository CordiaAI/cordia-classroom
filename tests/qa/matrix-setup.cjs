// One cell of a screenshot matrix: device (desktop 1440x900 / phone 390x844) x scheme (light / dark) x backdrop
// (the default Clouds, or "Your own" wallpaper set through the Make it yours sheet with a local photo).
// The mock API answers the wallpaper upload and signed-url routes (same fixtures as wallpaper-matrix.cjs).
//   const { openCell } = require('./matrix-setup.cjs'); const { context, page } = await openCell(browser, { base, device, scheme, bg, photo });
const path = require('path');
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const SIGN = 'https://xoolkofwihjasrvjpbrs.supabase.co/storage/v1/object/sign/wallpapers/';
const UPLOAD = 'https://xoolkofwihjasrvjpbrs.supabase.co/storage/v1/object/upload/sign/wallpapers/';
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'PUT, OPTIONS' };
const VIEWPORTS = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };

async function openCell(browser, { base, device, scheme, bg, photo, state }) {
  const context = await browser.newContext({ viewport: VIEWPORTS[device], colorScheme: scheme, deviceScaleFactor: 2, hasTouch: device === 'phone', isMobile: device === 'phone' });
  await install(context, state || createState(true));
  const name = `${USER}/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.webp`;
  let bytes = null;
  await context.route(url => url.href.startsWith(UPLOAD), async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 200, headers: CORS });
    bytes = route.request().postDataBuffer();
    return route.fulfill({ status: 200, headers: CORS, json: { Key: name } });
  });
  await context.route(/\/api\/wallpaper(\?|$)/, async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    if (body.step === 'start') return route.fulfill({ json: { path: name, uploadUrl: `${UPLOAD}${name}?token=up` } });
    return route.fulfill({ json: { path: name, url: `${SIGN}${name}?token=t1`, expiresAt: Date.now() + 7 * 864e5 } });
  });
  await context.route(url => url.href.startsWith(SIGN), route => route.fulfill({ body: bytes, contentType: 'image/webp', headers: CORS }));
  const page = await context.newPage();
  await page.goto(base + '/login');
  await page.evaluate(([token, user]) => { localStorage.clear(); localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('cordiaShell', JSON.stringify({ user: 'u1', on: true })); }, [TOKEN, USER]);
  await page.goto(base + '/home');
  await page.waitForTimeout(2000);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:make-it-yours')));
  await page.waitForSelector('.miy-sheet'); await page.waitForTimeout(400);
  if (bg === 'wallpaper') {
    await page.setInputFiles('.miy-file', photo);
    await page.waitForFunction(() => document.documentElement.getAttribute('data-bg') === 'own', null, { timeout: 30000 });
  }
  await page.locator('[aria-labelledby="miy-l-appearance"] button', { hasText: scheme === 'dark' ? 'Dark' : 'Light' }).click();
  await page.locator('[aria-labelledby="miy-l-bg"] [role="radio"]', { hasText: bg === 'wallpaper' ? 'Your own' : 'Clouds' }).click();
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);
  return { context, page };
}
module.exports = { openCell, VIEWPORTS };
