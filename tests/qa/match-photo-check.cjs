// "Match my photo" (W2) in a real browser against a local server and the mock API. Run the app first:
//   npm run build --prefix web && npm run start --prefix web -- -p 3124
//   BASE=http://localhost:3124 PHOTO=/path/blue.jpg PHOTO2=/path/orange.jpg node tests/qa/match-photo-check.cjs   (SHOTS=/dir saves pictures)
// Checks: the button is only there with an own photo; it applies an accent from it at once, offers up to three, keeps
// the photo as it is and sends nothing but the look; Undo; a photo saved earlier is read from its link; a choice made
// meanwhile in another tab or on another device stays; a photo that can't be read says so and changes nothing.
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3124';
const SHOTS = process.env.SHOTS || '';
const SIGN = 'https://xoolkofwihjasrvjpbrs.supabase.co/storage/v1/object/sign/wallpapers/';
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const wall = n => `${USER}/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee${n}.webp`;
const expect = (condition, message) => { if (!condition) throw new Error(message); };
const results = [];
async function check(name, fn) {
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 3).join(' | ').slice(0, 400)}`); }
}

(async () => {
  const browser = await chromium.launch(process.env.CI ? {} : { executablePath: fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await install(ctx, createState(true));
  // The account: one copy, as Supabase keeps it.
  const look = { accent: 'olive', customAccent: null, bg: 'own', font: 'cordia', size: 'default', appearance: 'light', glass: 'auto', look: 'none', wallpaper: { path: wall(1), x: 50, y: 50, dim: 0, z: 1, lf: 0.02, hf: 0.9 } };
  const account = { cordia: { v: 1, at: 1000, first: 1, look } };
  const sent = [];
  let dead = false;
  await ctx.route(/\/auth\/v1\/user/, async route => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 200, headers: CORS });
    if (req.method() === 'PUT') { Object.assign(account, JSON.parse(req.postData()).data); }
    return route.fulfill({ headers: CORS, json: { id: USER, created_at: '2026-10-01T00:00:00Z', user_metadata: account } });
  });
  await ctx.route(/\/api\/wallpaper(\?|$)/, route => {
    const p = new URL(route.request().url()).searchParams.get('path');
    return route.fulfill({ json: { url: `${SIGN}${p}?token=t`, expiresAt: Date.now() + 7 * 864e5 } });
  });
  await ctx.route(url => url.href.startsWith(SIGN), route => (dead
    ? route.fulfill({ status: 400, headers: CORS, body: '{}' })
    : route.fulfill({ headers: CORS, contentType: 'image/jpeg', body: fs.readFileSync(route.request().url().includes(wall(2)) ? process.env.PHOTO2 : process.env.PHOTO) })));

  const open = async () => {
    const page = await ctx.newPage();
    await page.goto(BASE + '/login');
    await page.evaluate(([token, user]) => { localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); }, [TOKEN, USER]);
    await page.goto(BASE + '/home');
    await page.waitForFunction(() => document.documentElement.getAttribute('data-bg') === 'own', null, { timeout: 15000 });
    await page.waitForTimeout(800);
    return page;
  };
  const sheet = async page => {
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:make-it-yours')));
    await page.waitForSelector('.miy-sheet');
    await page.waitForTimeout(350);
  };
  const saved = page => page.evaluate(user => JSON.parse(localStorage.getItem(`cordiaLook:${user}`)).s, USER);
  const root = page => page.evaluate(() => ({ accent: document.documentElement.getAttribute('data-accent'), fill: document.documentElement.style.getPropertyValue('--ca-l-fill'), dim: document.documentElement.style.getPropertyValue('--wall-dim-light'), filter: document.documentElement.style.getPropertyValue('--wall-filter') }));
  const matchButton = page => page.getByRole('button', { name: 'Match my photo' });
  const dots = page => page.locator('.miy-match-dots [role="radio"]');
  const matched = page => page.waitForSelector('.miy-match-dots [aria-checked="true"]', { timeout: 8000 });

  const page = await open();
  page.on('request', req => { if (!['GET', 'OPTIONS', 'HEAD'].includes(req.method())) sent.push(`${req.method()} ${new URL(req.url()).pathname}`); });

  await check('the button is there only while the photo is the background', async () => {
    await sheet(page);
    expect(await matchButton(page).count() === 1, 'button with the photo');
    await page.locator('[aria-labelledby="miy-l-bg"] [role="radio"]', { hasText: 'Clouds' }).click();
    expect(await matchButton(page).count() === 0, 'no button on Clouds');
    await page.locator('.miy-own').click();
    expect(await matchButton(page).count() === 1, 'button again');
    await page.waitForTimeout(2500);
  });

  await check('a photo saved earlier: one press applies its best colour, offers three, leaves the photo alone, uploads nothing', async () => {
    sent.length = 0;
    await matchButton(page).click();
    await matched(page);
    const now = await saved(page);
    const drawn = await root(page);
    expect(now.accent === 'custom' && /^#[0-9A-F]{6}$/.test(now.customAccent), JSON.stringify(now));
    expect(drawn.accent === 'custom' && drawn.fill, `drawn ${JSON.stringify(drawn)}`);
    expect(await dots(page).count() === 3 && await dots(page).first().getAttribute('aria-checked') === 'true', 'three choices, the first on');
    expect(drawn.dim === '0' && drawn.filter === 'none' && JSON.stringify(now.wallpaper) === JSON.stringify(look.wallpaper), 'photo untouched');
    await page.waitForTimeout(2500);
    expect(sent.filter(line => /storage|wallpaper/.test(line)).length === 0, `sent ${sent}`);
    expect(account.cordia.look.customAccent === now.customAccent, 'the account has it');
    if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.locator('.miy-match').scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(SHOTS, 'match-sheet.png') }); }
  });

  await check('the other choices apply with the pointer and the arrow keys, and Undo goes back to the accent before any of them', async () => {
    await dots(page).nth(1).click();
    const second = (await saved(page)).customAccent;
    expect(await dots(page).nth(1).getAttribute('aria-checked') === 'true', 'second on');
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(80);
    expect((await saved(page)).customAccent !== second && await dots(page).nth(2).getAttribute('aria-checked') === 'true', 'arrow moves on');
    await matchButton(page).click();
    await page.waitForFunction(() => document.querySelector('.miy-match-dots [role="radio"]').getAttribute('aria-checked') === 'true');
    await page.locator('.miy-match').getByRole('button', { name: 'Undo' }).click();
    const now = await saved(page);
    expect(now.accent === 'olive' && now.customAccent === null, JSON.stringify(now));
    expect(!(await root(page)).accent, 'olive drawn');
    expect(await page.locator('.miy-match').getByRole('button', { name: 'Undo' }).count() === 0, 'Undo gone');
    expect(await matchButton(page).evaluate(el => el === document.activeElement), 'focus on the button');
  });

  await check('another tab changes the font and dark mode: this tab shows it, and matching keeps both', async () => {
    const other = await open();
    await sheet(other);
    await other.locator('[aria-labelledby="miy-l-font"] [role="radio"]', { hasText: 'Bookish' }).click();
    await other.locator('[aria-labelledby="miy-l-appearance"] button', { hasText: 'Dark' }).click();
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'dark' && document.documentElement.getAttribute('data-font') === 'bookish', null, { timeout: 3000 });
    expect(await page.locator('[aria-labelledby="miy-l-font"] [aria-checked="true"]').textContent().then(t => t.includes('Bookish')), 'the open sheet follows');
    await matchButton(page).click();
    await matched(page);
    const now = await saved(page);
    expect(now.font === 'bookish' && now.appearance === 'dark' && now.accent === 'custom', JSON.stringify(now));
    await page.waitForTimeout(2500);
    expect(account.cordia.look.font === 'bookish' && account.cordia.look.accent === 'custom' && account.cordia.look.appearance === 'dark', `account ${JSON.stringify(account.cordia.look)}`);
    await other.close();
  });

  await check('another device changed the text size and the account answers later: matching keeps it', async () => {
    const then = Date.now();
    account.cordia = { ...account.cordia, at: then, look: { ...account.cordia.look, size: 'large' }, set: { ...account.cordia.set, look: then } };
    await dots(page).nth(1).click();
    const picked = (await saved(page)).customAccent;
    await page.waitForFunction(() => document.documentElement.getAttribute('data-size') === 'large', null, { timeout: 5000 });
    await page.waitForTimeout(500);
    expect(account.cordia.look.size === 'large' && account.cordia.look.customAccent === picked, JSON.stringify(account.cordia.look));
    expect((await saved(page)).customAccent === picked, 'and the pick here');
  });

  await check('a photo that cannot be read says so and changes nothing; the next press works', async () => {
    account.cordia = { ...account.cordia, at: Date.now() + 1000, look: { ...account.cordia.look, accent: 'plum', customAccent: null, wallpaper: { ...look.wallpaper, path: wall(2) } }, set: { ...account.cordia.set, look: Date.now() + 1000 } };
    const fresh = await open();
    await fresh.waitForFunction(() => document.documentElement.getAttribute('data-accent') === 'plum');
    await sheet(fresh);
    dead = true;
    await matchButton(fresh).click();
    await fresh.waitForSelector('.miy-match-note');
    expect(await fresh.locator('.miy-match-note').textContent() === "Your photo couldn't be read. Try again.", 'words');
    expect((await saved(fresh)).accent === 'plum', 'accent kept');
    dead = false;
    await matchButton(fresh).click();
    await matched(fresh);
    expect((await saved(fresh)).accent === 'custom' && await fresh.locator('.miy-match-note').count() === 0, 'then it works');
    // On a phone nothing runs off the row, and every target is easy to hit.
    await fresh.setViewportSize({ width: 390, height: 844 });
    await fresh.waitForTimeout(300);
    await fresh.locator('.miy-match').scrollIntoViewIfNeeded();
    const boxes = await fresh.locator('.miy-match button').evaluateAll(all => all.map(el => el.getBoundingClientRect()).map(b => [Math.round(b.left), Math.round(b.right), Math.round(b.height)]));
    expect(boxes.every(([left, right, height]) => left >= 0 && right <= 390 && height >= 40), JSON.stringify(boxes));
    if (SHOTS) await fresh.locator('.miy-match').screenshot({ path: path.join(SHOTS, 'match-phone.png') });
    await fresh.close();
  });

  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
