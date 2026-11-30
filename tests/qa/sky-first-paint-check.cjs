// The time-of-day sky at first paint, in a real browser against a local dev server and the mock API, with the clock
// fixed at 22:00 and a light device. Run the app first:
//   npm run dev --prefix web -- -p 3122
//   BASE=http://localhost:3122 node tests/qa/sky-first-paint-check.cjs   (SHOTS=/some/dir saves screenshots)
// First paint is read with the page's scripts blocked, so it is only what pages/_document.js's boot script wrote on
// <html>; the settled page (scripts on) is read after. Checks: /print/quiz/<id>, /does-not-exist and /explore, signed
// out and signed in, and the Make it yours sky hint (Match device, light device and dark device).
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3122';
const SHOTS = process.env.SHOTS || '';
const NIGHT = new Date(2026, 10, 18, 22, 0, 0);
const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };

async function check(name, fn) {
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 3).join(' | ').slice(0, 400)}`); }
}

async function context(browser, { signedIn, size = { width: 1440, height: 900 }, colorScheme = 'light', look }) {
  const ctx = await browser.newContext({ viewport: size, colorScheme });
  await ctx.clock.setFixedTime(NIGHT);
  await install(ctx, createState(true));
  const page = await ctx.newPage();
  await page.goto(BASE + '/login');
  await page.evaluate(([signed, token, user, saved]) => {
    localStorage.clear();
    if (signed) { localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); }
    if (signed && saved) localStorage.setItem('cordiaLook:' + user, JSON.stringify(saved));
  }, [signedIn, TOKEN, USER, look]);
  return { ctx, page };
}

// A Match device look as the boot cache stores it (lib/themeSettings.mjs bootCache): appearance 'ap', sky allowed 'k'.
const MATCH_DEVICE = { ap: 'system', k: 1, s: { appearance: 'system', bg: 'clouds', look: 'none', glass: 'auto', skyTime: true } };
const attrs = page => page.evaluate(() => ({ sky: document.documentElement.getAttribute('data-sky'), theme: document.documentElement.getAttribute('data-theme') }));

async function firstPaint(browser, url, signedIn) {
  const { ctx, page } = await context(browser, { signedIn, look: MATCH_DEVICE });
  await fetch(BASE + url).catch(() => null); // the dev server compiles a page on its first request
  await page.route(/\/_next\/static\/.*\.js/, route => route.abort()); // nothing but the boot script runs
  for (let attempt = 0; attempt < 3; attempt += 1) { // the dev server sometimes aborts a navigation while it compiles
    try { await page.goto(BASE + url, { waitUntil: 'domcontentloaded' }); break; } catch (error) { if (attempt === 2) throw error; await page.waitForTimeout(800); }
  }
  const painted = await attrs(page);
  await ctx.close();
  return painted;
}

async function settled(browser, url, signedIn) {
  const { ctx, page } = await context(browser, { signedIn, look: MATCH_DEVICE });
  await page.goto(BASE + url);
  await page.waitForTimeout(2500);
  const result = { ...(await attrs(page)), at: new URL(page.url()).pathname };
  if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${signedIn ? 'in' : 'out'}${url.replace(/\W+/g, '-')}.png`) }); }
  await ctx.close();
  return result;
}

async function main() {
  const browser = await chromium.launch();
  const id = '11111111-aaaa-4bbb-8ccc-222222222222';

  for (const url of [`/print/quiz/${id}`]) {
    for (const signedIn of [false, true]) {
      await check(`first paint ${url}, signed ${signedIn ? 'in' : 'out'}: paper white, no sky`, async () => {
        const painted = await firstPaint(browser, url, signedIn);
        expect(painted.sky === null && painted.theme === 'light', JSON.stringify(painted));
      });
    }
  }
  for (const url of ['/does-not-exist', '/explore']) {
    await check(`first paint ${url}, signed out: light, no sky`, async () => {
      const painted = await firstPaint(browser, url, false);
      expect(painted.sky === null && painted.theme === 'light', JSON.stringify(painted));
    });
    await check(`first paint ${url}, signed in: the night sky, dark (Match device)`, async () => {
      const painted = await firstPaint(browser, url, true);
      expect(painted.sky === 'night' && painted.theme === 'dark', JSON.stringify(painted));
    });
  }
  for (const url of ['/does-not-exist', `/print/quiz/${id}`]) {
    await check(`settled ${url}, signed out: still no sky`, async () => {
      const result = await settled(browser, url, false);
      expect(result.sky === null && result.theme === 'light', JSON.stringify(result));
    });
  }
  await check('settled /does-not-exist, signed in: the night sky stays', async () => {
    const result = await settled(browser, '/does-not-exist', true);
    expect(result.sky === 'night' && result.theme === 'dark', JSON.stringify(result));
  });

  // The sheet's sky hint: the Match device line ("Turns dark after 8 PM...") shows only while the theme drawn right now is
  // light. A Match device page that opened at night is dark already (light or dark device), so it has the clock line
  // only; a Light page where Match device is picked in the sheet (it waits for the next page load) has both.
  const openSheet = async page => {
    await page.waitForSelector('.c-sky', { state: 'attached' });
    await page.waitForTimeout(1500);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:make-it-yours')));
    await page.waitForSelector('.miy-sky', { timeout: 20000 });
  };
  const skyText = async page => (await page.locator('.miy-sky .c-toggle-desc').innerText()).replace(/\s+/g, ' ').trim();
  for (const colorScheme of ['light', 'dark']) {
    await check(`sheet hint, ${colorScheme} device, page opened at night on Match device (dark): the clock line only`, async () => {
      const { ctx, page } = await context(browser, { signedIn: true, colorScheme, look: MATCH_DEVICE });
      await page.goto(BASE + '/library');
      await openSheet(page);
      expect((await attrs(page)).theme === 'dark', 'the page should be dark');
      const text = await skyText(page);
      expect(/Changes with this device's clock\./.test(text), text);
      expect(!/Turns dark after 8 PM/.test(text), text);
      if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `sheet-hint-${colorScheme}-dark.png`) }); }
      await ctx.close();
    });
  }
  await check('sheet hint, light device, a Light page where Match device is picked: both lines, and the page stays light', async () => {
    const LIGHT_LOOK = { ap: 'light', k: 1, s: { appearance: 'light', bg: 'clouds', look: 'none', glass: 'auto', skyTime: true } };
    const { ctx, page } = await context(browser, { signedIn: true, look: LIGHT_LOOK });
    await page.goto(BASE + '/library');
    await openSheet(page);
    expect(!/Turns dark after 8 PM/.test(await skyText(page)), 'Light: no Match device line');
    await page.getByRole('radio', { name: 'Match device' }).click();
    await page.waitForTimeout(600);
    const text = await skyText(page);
    expect(/Changes with this device's clock\./.test(text) && /Turns dark after 8 PM the next time you open Cordia\./.test(text), text);
    expect(!/next page you open/.test(text), text);
    expect((await attrs(page)).theme === 'light', 'picking Match device at night must not turn the app dark: ' + JSON.stringify(await attrs(page)));
    if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, 'sheet-hint-light-pick.png') }); }
    await ctx.close();
  });
  await check('sheet hint at 390px: two balanced lines, no sideways scroll', async () => {
    const { ctx, page } = await context(browser, { signedIn: true, size: { width: 390, height: 844 }, look: { ap: 'light', k: 1, s: { appearance: 'light', bg: 'clouds', look: 'none', glass: 'auto', skyTime: true } } });
    await page.goto(BASE + '/library');
    await openSheet(page);
    await page.getByRole('radio', { name: 'Match device' }).click();
    await page.waitForTimeout(600);
    expect(/Turns dark after 8 PM/.test(await skyText(page)), 'both lines at 390px');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'sideways scroll');
    if (SHOTS) { await page.locator('.miy-sky').scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(SHOTS, 'sheet-hint-390.png') }); }
    await ctx.close();
  });

  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main().catch(error => { console.error(error); process.exit(1); });
