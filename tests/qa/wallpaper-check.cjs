// "Your own" background (W1) in a real browser against a local dev server and the mock API. Run the app first:
//   npm run dev --prefix web -- -p 3122
//   BASE=http://localhost:3122 PHOTO=/path/to/photo.jpg node tests/qa/wallpaper-check.cjs   (SHOTS=/some/dir saves screenshots)
// /api/wallpaper is answered here and keeps what the browser sent, and the signed link serves exactly those bytes, so
// what is drawn is what the browser shrank and encoded. Checks: add a photo, it becomes the background in light and
// dark, drag and Dim move the variables, first paint after a reload draws it, a dead link still shows clouds, Remove.
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3122';
const SHOTS = process.env.SHOTS || '';
const PHOTO = process.env.PHOTO;
const SIGN = 'https://xoolkofwihjasrvjpbrs.supabase.co/storage/v1/object/sign/wallpapers/';
// Does a CSS value draw the photo through a signed link? Read as a url(...) and compared by host and path.
const drawsLink = (css, path = '') => [...String(css || '').matchAll(/url\("?([^")]+)"?\)/g)].some(([, href]) => {
  try { const url = new URL(href); return url.origin + url.pathname === new URL(SIGN + path).origin + new URL(SIGN + path).pathname || (!path && url.origin === new URL(SIGN).origin && url.pathname.startsWith(new URL(SIGN).pathname)); } catch { return false; }
});
const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };
async function check(name, fn) {
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 3).join(' | ').slice(0, 400)}`); }
}
const shot = async (page, name, target) => {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await (target || page).screenshot({ path: path.join(SHOTS, `${name}.png`) });
};

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: Number(process.env.SCALE || 1) });
  await install(ctx, createState(true));
  // NO_WEBP=1 behaves like Safari, which can't write WebP from a canvas (it hands back a PNG): the JPEG path.
  if (process.env.NO_WEBP) await ctx.addInitScript(() => {
    const toBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) { return toBlob.call(this, callback, type === 'image/webp' ? 'image/png' : type, quality); };
  });
  const WANT = process.env.NO_WEBP ? 'image/jpeg' : 'image/webp';
  const server = { bytes: null, type: 'image/webp', posted: null, deleted: 0, linkDead: false };
  const name = `${USER}/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.webp`;
  await ctx.route(/\/api\/wallpaper(\?|$)/, async route => {
    const req = route.request();
    if (req.method() === 'POST') {
      const body = JSON.parse(req.postData() || '{}');
      server.posted = body.image || '';
      const match = /^data:(image\/[a-z]+);base64,(.+)$/.exec(server.posted);
      server.type = match[1];
      server.bytes = Buffer.from(match[2], 'base64');
      return route.fulfill({ json: { path: name, url: `${SIGN}${name}?token=t1`, expiresAt: Date.now() + 7 * 864e5 } });
    }
    if (req.method() === 'DELETE') { server.deleted += 1; server.bytes = null; return route.fulfill({ json: { deleted: 1 } }); }
    return route.fulfill({ json: { url: `${SIGN}${name}?token=t2`, expiresAt: Date.now() + 7 * 864e5 } });
  });
  await ctx.route(url => url.origin === new URL(SIGN).origin && url.pathname.startsWith(new URL(SIGN).pathname), route => (server.bytes && !server.linkDead
    ? route.fulfill({ body: server.bytes, contentType: server.type })
    : route.fulfill({ status: 400, body: '{"error":"InvalidJWT"}' })));

  const page = await ctx.newPage();
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user]) => { localStorage.clear(); localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); }, [TOKEN, USER]);
  await page.goto(BASE + '/home');
  await page.waitForTimeout(2500);
  const open = async () => {
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:make-it-yours')));
    await page.waitForSelector('.miy-sheet');
    await page.waitForTimeout(400);
    await page.locator('#miy-l-bg').scrollIntoViewIfNeeded();
  };
  const close = async () => { await page.keyboard.press('Escape'); await page.waitForTimeout(400); };
  const html = () => page.evaluate(() => {
    const d = document.documentElement;
    const s = d.style;
    return { bg: d.getAttribute('data-bg'), theme: d.getAttribute('data-theme'), url: s.getPropertyValue('--wall-url'), pos: s.getPropertyValue('--wall-pos'), light: s.getPropertyValue('--wall-dim-light'), dark: s.getPropertyValue('--wall-dim-dark'), backdrop: getComputedStyle(document.body, '::before').backgroundImage };
  });

  await check('the Your own tile comes first and asks for a photo', async () => {
    await open();
    const tiles = await page.locator('[aria-labelledby="miy-l-bg"][role="radiogroup"] [role="radio"]').allTextContents();
    expect(tiles[0] === 'Your own', `first tile: ${tiles[0]}`);
    expect(await page.getAttribute('.miy-own', 'aria-label') === 'Your own, add a photo', 'label');
    await shot(page, '1-empty-tile-light', page.locator('.miy-sheet'));
  });

  await check('a file that is not a photo says so, in words, and changes nothing', async () => {
    await page.setInputFiles('.miy-file', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
    await page.waitForTimeout(200);
    const said = await page.locator('.miy-own-note').textContent();
    expect(said === 'Choose a JPG, PNG, HEIC or WebP photo.', said);
    expect(!(await html()).bg, 'background unchanged');
    await shot(page, '1b-error-light', page.locator('.miy-sheet'));
  });

  await check('adding a photo shrinks it to WebP at most 2560 px and makes it the background', async () => {
    await page.setInputFiles('.miy-file', PHOTO);
    await page.waitForFunction(() => document.documentElement.getAttribute('data-bg') === 'own', null, { timeout: 15000 });
    expect(server.type === WANT, `sent ${server.type}`);
    const size = await page.evaluate(src => new Promise(done => { const i = new Image(); i.onload = () => done([i.naturalWidth, i.naturalHeight]); i.src = src; }), server.posted);
    expect(Math.max(...size) <= 2560, `size ${size}`);
    const now = await html();
    expect(drawsLink(now.url, name), `url ${now.url}`);
    expect(Number(now.light) === 0 && Number(now.dark) === 0, `Dim starts at 0, nothing over the photo: ${now.light} ${now.dark}`);
    const layers = await page.evaluate(() => ({ filter: getComputedStyle(document.body, '::before').filter, wash: getComputedStyle(document.body, '::after').backgroundImage }));
    expect(['none', 'blur(0px)'].includes(layers.filter), `photo drawn sharp: ${layers.filter}`);
    expect(!/rgba\(255, 255, 255, 0\.[1-9]/.test(layers.wash), `no wash at Dim 0: ${layers.wash.slice(0, 160)}`);
    expect(drawsLink(now.backdrop) && now.backdrop.includes('classroom-clouds'), `backdrop ${now.backdrop.slice(0, 160)}`);
    await page.waitForTimeout(500);
    await page.locator('.miy-own-panel').scrollIntoViewIfNeeded();
    await shot(page, '2-sheet-own-light', page.locator('.miy-sheet'));
  });

  await check('dragging the preview moves the photo and the arrow keys nudge it', async () => {
    const before = (await html()).pos;
    const box = await page.locator('.miy-own-frame').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    // The 3:2 photo is narrower than the 16:10 screen, so it fills the width and only moves up and down.
    await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 + 30, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    const after = (await html()).pos;
    const [x, y] = after.split(' ').map(parseFloat);
    expect(x === 50 && y < 50, `dragging down shows more of the top, and the width can't move: ${before} -> ${after}`);
    await page.locator('.miy-own-frame').focus();
    await page.keyboard.press('Home');
    await page.waitForTimeout(100);
    expect((await html()).pos === '50% 50%', 'Home centres');
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(100);
    expect((await html()).pos === '50% 55%', `ArrowDown: ${(await html()).pos}`);
  });

  await check('Dim only ever dims further', async () => {
    const before = Number((await html()).light);
    await page.locator('.miy-own-dim [role="slider"]').focus();
    for (let i = 0; i < 6; i += 1) await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(150);
    const after = Number((await html()).light);
    expect(after > before, `${before} -> ${after}`);
    // The label sits above the track: the thumb never touches the word "Dim", at 0 or anywhere else.
    await page.keyboard.press('Home');
    await page.waitForTimeout(150);
    expect(Number((await html()).light) === 0, 'Home goes back to no dim');
    const label = await page.locator('#miy-l-dim').boundingBox();
    const lens = await page.locator('.miy-own-dim .c-slider-lens').boundingBox();
    expect(lens.y >= label.y + label.height + 4, `thumb below the label: label ${JSON.stringify(label)} lens ${JSON.stringify(lens)}`);
    expect((await page.locator('.miy-own-dim-value').textContent()) === 'Off', 'reads Off at 0');
    await shot(page, '2b-dim-row-light', page.locator('.miy-own-panel'));
  });

  await check('switching to Clouds and back keeps the photo: no new link, the tile still shows it', async () => {
    await page.locator('[aria-labelledby="miy-l-bg"] [role="radio"]', { hasText: 'Clouds' }).click();
    await page.waitForTimeout(150);
    expect(!(await html()).url, 'Clouds draws no photo');
    expect(drawsLink(await page.locator('.miy-own .miy-art').evaluate(el => el.style.backgroundImage)), 'tile keeps the photo');
    await page.locator('.miy-own').click();
    await page.waitForTimeout(150);
    const now = await html();
    expect(now.bg === 'own' && new URL(now.url.slice(5, -2)).searchParams.get('token') === 't1', `back on the same link: ${now.url}`);
  });

  await check('a huge, detailed photo is made small enough for the upload limit', async () => {
    if (!process.env.PHOTO_BIG) return;
    await page.setInputFiles('.miy-file', process.env.PHOTO_BIG);
    await page.waitForFunction(() => !document.querySelector('.miy-own.is-busy'), null, { timeout: 30000 });
    await page.waitForTimeout(300);
    expect(!(await page.locator(".miy-own-note").textContent()), `no error: ${await page.locator(".miy-own-note").textContent()}`);
    expect(server.bytes && server.bytes.length > 1024 * 1024 && server.bytes.length <= 3 * 1024 * 1024, `sent ${server.bytes && server.bytes.length} bytes`);
    await page.setInputFiles('.miy-file', PHOTO);
    await page.waitForFunction(() => !document.querySelector('.miy-own.is-busy'), null, { timeout: 30000 });
    await page.waitForTimeout(300);
  });

  await check('a PNG just under 10 MB is sent as WebP under 3 MB; one over 10 MB is refused in words', async () => {
    if (!process.env.PNG_10MB) return;
    await page.setInputFiles('.miy-file', process.env.PNG_10MB);
    await page.waitForFunction(() => !document.querySelector('.miy-own.is-busy'), null, { timeout: 30000 });
    await page.waitForTimeout(300);
    expect(!(await page.locator('.miy-own-note').textContent()), `no error: ${await page.locator('.miy-own-note').textContent()}`);
    expect(server.type === WANT && server.bytes.length <= 3 * 1024 * 1024, `sent ${server.type} ${server.bytes.length} bytes`);
    await page.setInputFiles('.miy-file', process.env.PNG_TOO_BIG);
    await page.waitForTimeout(300);
    expect(await page.locator('.miy-own-note').textContent() === 'That photo is over 10 MB. Try a smaller one.', 'over 10 MB message');
    await page.setInputFiles('.miy-file', { name: 'IMG_0001.HEIC', mimeType: 'image/heic', buffer: Buffer.from('not decodable here') });
    await page.waitForTimeout(400);
    expect(await page.locator('.miy-own-note').textContent() === "This browser can't open HEIC photos. Try a JPG or PNG of it.", 'HEIC message where the browser cannot read it');
    await page.setInputFiles('.miy-file', PHOTO);
    await page.waitForFunction(() => !document.querySelector('.miy-own.is-busy'), null, { timeout: 30000 });
    await page.waitForTimeout(300);
  });

  await check('light: the photo sits behind the glass', async () => {
    await close();
    await page.waitForTimeout(400);
    await shot(page, '3-home-own-light');
  });

  await check('dark: the same photo, dimmed for dark', async () => {
    await open();
    await page.locator('[aria-labelledby="miy-l-appearance"] button', { hasText: 'Dark' }).click();
    await page.waitForTimeout(400);
    const now = await html();
    expect(now.theme === 'dark' && now.bg === 'own', JSON.stringify(now).slice(0, 200));
    await page.locator('.miy-own-panel').scrollIntoViewIfNeeded();
    await shot(page, '4-sheet-own-dark', page.locator('.miy-sheet'));
    await close();
    await shot(page, '5-home-own-dark');
  });

  await check('first paint after a reload draws the photo before any script', async () => {
    await page.route(/\/_next\/static\/.*\.js/, route => route.abort());
    await page.goto(BASE + '/home', { waitUntil: 'domcontentloaded' });
    const painted = await html();
    expect(painted.bg === 'own' && drawsLink(painted.url), JSON.stringify(painted).slice(0, 200));
    await page.unroute(/\/_next\/static\/.*\.js/);
  });

  await check('a link that no longer works shows the clouds underneath, never a flat colour', async () => {
    server.linkDead = true;
    await page.goto(BASE + '/home');
    await page.waitForTimeout(2500);
    const now = await html();
    expect(now.backdrop.includes('classroom-clouds'), now.backdrop.slice(0, 160));
    await shot(page, '6-dead-link-dark');
    server.linkDead = false;
  });

  await check('Remove puts Clouds back at once, Undo brings the photo back, and nothing is deleted until the window closes', async () => {
    await page.goto(BASE + '/home');
    await page.waitForTimeout(2000);
    await open();
    await page.locator('.miy-own-actions button', { hasText: 'Remove' }).click();
    await page.waitForFunction(() => !document.documentElement.getAttribute('data-bg'), null, { timeout: 2000 });
    await page.locator('.c-toast-host [data-toast="undo"][data-ready] button').click({ timeout: 4000 });
    await page.waitForFunction(() => document.documentElement.getAttribute('data-bg') === 'own', null, { timeout: 2000 });
    expect(server.deleted === 0, 'Undo deleted nothing');
    expect(drawsLink((await html()).url), 'photo back on the same link');
  });

  await check('Remove deletes it once Undo has gone and puts Clouds back', async () => {
    await page.locator('.miy-own-actions button', { hasText: 'Remove' }).click();
    await page.waitForFunction(() => !document.documentElement.getAttribute('data-bg'), null, { timeout: 2000 });
    expect(server.deleted === 0, 'not yet');
    await page.waitForTimeout(7500);
    expect(server.deleted === 1, 'DELETE sent after the Undo window');
    expect(await page.getAttribute('.miy-own', 'aria-label') === 'Your own, add a photo', 'tile empty again');
    expect(!(await html()).url, 'no link left on <html>');
    await shot(page, '7-removed-dark', page.locator('.miy-sheet'));
  });

  await check('phone: the panel stacks under the tiles', async () => {
    await page.setInputFiles('.miy-file', PHOTO);
    await page.waitForFunction(() => document.documentElement.getAttribute('data-bg') === 'own', null, { timeout: 15000 });
    await close();
    await page.setViewportSize({ width: 390, height: 844 });
    await open();
    await page.locator('.miy-own-panel').scrollIntoViewIfNeeded();
    const box = await page.locator('.miy-own-panel').boundingBox();
    expect(box && box.width <= 390, `panel ${JSON.stringify(box)}`);
    await shot(page, '8-phone-dark');
  });

  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
