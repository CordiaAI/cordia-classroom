// EXT-LOOK: the side panel shows the account's Make it yours look. Real unpacked extension; Supabase and the
// wallpaper link are answered by routes, so nothing leaves the machine.
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { chromium } = require('playwright');

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '33333333-3333-4333-8333-333333333333';
const PHOTO = `${USER}/22222222-2222-4222-8222-222222222222.webp`;
// A sign-in token shaped like Supabase's (the panel reads only its `sub`; the routes below stand in for Supabase).
const tokenFor = sub => ['e30', Buffer.from(JSON.stringify({ sub })).toString('base64url'), 'sig'].join('.');

test('the side panel follows the website copy, then the account, keeps it offline and forgets it at sign-out', async () => {
  const extensionPath = path.join(__dirname, '..', 'extension');
  const context = await chromium.launchPersistentContext('', {
    ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : { channel: 'chromium' }),
    headless: true,
    viewport: { width: 400, height: 820 },
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
  });
  let account = null; // what Supabase answers (null: 401, as for an expired sign-in)
  let linkCalls = 0;
  await context.route('https://xoolkofwihjasrvjpbrs.supabase.co/auth/v1/user', route => (account
    ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(account) })
    : route.fulfill({ status: 401, body: '{}' })));
  await context.route('https://classroom.cordiaai.io/api/wallpaper?*', route => {
    linkCalls += 1;
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ url: 'https://photos.test/fresh.webp', expiresAt: Date.now() + 7 * 864e5 }) });
  });
  // The panel checks the sign-in with Classroom's API on open; it accepts this test's token.
  await context.route('https://autostudy-ai.fly.dev/**', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ email: 'student@example.edu' }) }));
  const photo = process.env.WALL_FILE ? require('node:fs').readFileSync(process.env.WALL_FILE) : Buffer.alloc(0);
  await context.route('https://photos.test/**', route => route.fulfill({ status: 200, contentType: 'image/webp', body: photo }));
  try {
    let [worker] = context.serviceWorkers();
    if (!worker) worker = await context.waitForEvent('serviceworker');
    const id = new URL(worker.url()).host;
    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${id}/popup.html`);
    const attrs = () => panel.evaluate(() => {
      const d = document.documentElement;
      return { theme: d.dataset.theme, accent: d.dataset.accent || null, bg: d.dataset.bg || null, wall: d.style.getPropertyValue('--wall-url') || null };
    });
    const set = value => panel.evaluate(v => chrome.storage.local.set(v), value);
    const settle = () => panel.waitForTimeout(400);
    // SHOT_DIR=<folder> keeps a screenshot of each step (for review; CI leaves it unset).
    const shot = name => (process.env.SHOT_DIR ? panel.screenshot({ path: path.join(process.env.SHOT_DIR, `${name}.png`) }) : null);

    // Signed out: the default look.
    assert.deepEqual(await attrs(), { theme: 'light', accent: null, bg: null, wall: null });
    await shot('1-signed-out');

    // 1. The website's copy arrives through the bridge: drawn at once, even while the account can't be read.
    await set({ authToken: tokenFor(USER), look: { user: USER, s: { accent: 'ocean', bg: 'dusk', appearance: 'dark' }, w: null, t: Date.now() } });
    await settle();
    assert.deepEqual(await attrs(), { theme: 'dark', accent: 'ocean', bg: 'dusk', wall: null });
    await shot('2-website-copy-ocean-dusk-dark');

    // First paint on the next open draws it straight from the panel's copy.
    await panel.reload();
    assert.equal(await panel.evaluate(() => document.documentElement.dataset.accent), 'ocean');

    // 2. The account changed after that copy (another device): the account wins.
    account = { id: USER, created_at: '2026-01-01T00:00:00Z', user_metadata: { cordia: { at: Date.now() + 1000, look: { accent: 'rose', bg: 'own', appearance: 'light', wallpaper: { path: PHOTO, x: 20, y: 50, dim: 30, z: 1.5 } } } } };
    await set({ look: { user: USER, s: { accent: 'ocean', bg: 'dusk', appearance: 'dark' }, w: null, t: Date.now() - 5000 } });
    await settle();
    const own = await attrs();
    assert.equal(own.accent, 'rose');
    assert.equal(own.bg, 'own');
    assert.equal(own.theme, 'light');
    assert.equal(own.wall, 'url("https://photos.test/fresh.webp")', 'the photo link is fetched for the panel');
    assert.equal(await panel.evaluate(() => document.documentElement.style.getPropertyValue('--wall-zoom')), '1.5');
    assert.equal(linkCalls, 1);
    await shot('3-account-rose-own-photo-light');

    // A newer change on the website (not saved to the account yet) wins over the account.
    await set({ look: { user: USER, s: { accent: 'teal', bg: 'meadow', appearance: 'dark' }, w: null, t: Date.now() + 5000 } });
    await settle();
    assert.deepEqual(await attrs(), { theme: 'dark', accent: 'teal', bg: 'meadow', wall: null });
    await shot('4-newer-website-change-teal-meadow-dark');

    // 3. Offline: what is kept stays.
    account = null;
    await panel.reload();
    await settle();
    assert.equal((await attrs()).accent, 'teal');

    // 4. Another account signs in while this one's look is still mirrored: never shown to it.
    await set({ authToken: tokenFor(OTHER) });
    await settle();
    assert.deepEqual(await attrs(), { theme: 'light', accent: null, bg: null, wall: null });
    await set({ authToken: tokenFor(USER) });
    await settle();
    assert.equal((await attrs()).accent, 'teal');

    // 5. Sign-out forgets it.
    await panel.evaluate(() => chrome.storage.local.remove(['authToken', 'look']));
    await settle();
    assert.deepEqual(await attrs(), { theme: 'light', accent: null, bg: null, wall: null });
    assert.equal(await panel.evaluate(() => localStorage.getItem('cordiaPanelLook')), null);
    await shot('5-signed-out-again');
  } finally {
    await context.close();
  }
});
