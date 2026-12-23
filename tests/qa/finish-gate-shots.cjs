// Finish-gate screenshots for the glass buttons (#354), Lamplit charcoal dark mode and the account menu (#358), Clear
// glass's big tiles (#359) and the Your own photo's Dim row (#363): light and dark, desktop and phone, on Jude's look
// (black custom accent, Clear glass) and the Cordia default. Run the app first:
//   npm run build --prefix web && (cd web && npx next start -p 3130)
//   BASE=http://localhost:3130 SHOTS=/tmp/shots PHOTO=/path/to/photo.jpg node tests/qa/finish-gate-shots.cjs
// It also prints what each check reads off the page (borders on the account rows, the photo's wash at Dim 0).
const fs = require('fs');
const path = require('path');
const { chromium, devices } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3130';
const SHOTS = process.env.SHOTS || '/tmp/finish-gate-shots';
const PHOTO = process.env.PHOTO || '';
const SIGN = 'https://xoolkofwihjasrvjpbrs.supabase.co/storage/v1/object/sign/wallpapers/';
const WALL = `${USER}/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.webp`;
const LOOKS = {
  jude: { accent: 'custom', customAccent: '#000000', glass: 'clear' },
  cordia: {},
};
const report = [];

async function open(browser, { theme, phone, look, own, dim = 0 }) {
  const options = phone ? { ...devices['iPhone 14'] } : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 };
  const context = await browser.newContext({ ...options, colorScheme: theme });
  const state = createState(true);
  const saved = { appearance: theme, ...LOOKS[look] };
  if (own) Object.assign(saved, { bg: 'own', wallpaper: { path: WALL, x: 50, y: 50, dim } });
  state.meta = { cordia: { v: 1, at: Date.now(), look: saved, done: [], used: [], tips: [], first: Date.now() - 864e5 } };
  await install(context, state);
  await context.route('**/api/new-shell', route => route.fulfill({ json: { newShell: true } }));
  if (own && PHOTO) {
    const bytes = fs.readFileSync(PHOTO);
    await context.route(/\/api\/wallpaper(\?|$)/, route => route.fulfill({ json: { url: `${SIGN}${WALL}?token=t`, expiresAt: Date.now() + 7 * 864e5 } }));
    await context.route(url => url.href.startsWith(SIGN), route => route.fulfill({ body: bytes, contentType: 'image/jpeg' }));
  }
  const page = await context.newPage();
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, mode]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('theme', mode);
    localStorage.setItem('cordiaShell', JSON.stringify({ user, on: true }));
  }, [TOKEN, USER, theme]);
  await page.goto(BASE + '/home');
  await page.waitForTimeout(2500);
  return { context, page };
}

const save = (target, name) => { fs.mkdirSync(SHOTS, { recursive: true }); return target.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };

async function home(browser, theme, phone, look) {
  const tag = `${look}-${theme}-${phone ? 'phone' : 'desktop'}`;
  const { context, page } = await open(browser, { theme, phone, look });
  await save(page, `home-${tag}`);
  // The account menu (#358): from the top-bar avatar, or the sidebar's account row where there is no avatar.
  const avatar = page.locator('.c-avatar:visible, .c-side-account:visible').first();
  if (await avatar.count()) {
    await avatar.click();
    await page.waitForTimeout(700);
    await save(page, `menu-${tag}`);
    const rows = await page.locator('.acct-menu [role="menuitem"]').evaluateAll(nodes => nodes.map(node => {
      const css = getComputedStyle(node);
      return { label: node.textContent.trim(), border: css.borderTopWidth + ' ' + css.borderTopColor, bg: css.backgroundImage.slice(0, 60) };
    }));
    report.push({ tag, menu: rows.slice(0, 2) });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
  }
  // Make it yours (#363, #354's controls): the top of the sheet.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:make-it-yours')));
  await page.waitForSelector('.miy-sheet');
  await page.waitForTimeout(600);
  await save(page, `miy-${tag}`);
  // Clear glass's big panes and tiles (#359): the Library and a class page, where the rim band used to waver.
  await page.keyboard.press('Escape');
  for (const [name, route] of [['library', '/library'], ['class', '/folder/f0000000-0000-4000-8000-000000000001']]) {
    await page.goto(BASE + route);
    await page.waitForTimeout(2500);
    await save(page, `${name}-${tag}`);
  }
  await context.close();
}

async function ownPhoto(browser, theme, phone, dim = 0) {
  const tag = `jude-${theme}-${phone ? 'phone' : 'desktop'}${dim ? `-dim${dim}` : ''}`;
  const { context, page } = await open(browser, { theme, phone, look: 'jude', own: true, dim });
  await save(page, `own-home-${tag}`);
  const layers = await page.evaluate(() => ({ bg: document.documentElement.getAttribute('data-bg'), filter: getComputedStyle(document.body, '::before').filter, wash: getComputedStyle(document.body, '::after').backgroundImage.slice(0, 120) }));
  report.push({ tag: 'own-' + tag, layers });
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:make-it-yours')));
  await page.waitForSelector('.miy-sheet');
  await page.waitForTimeout(600);
  const panel = page.locator('.miy-own-panel');
  if (await panel.count()) {
    await panel.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await save(page, `own-sheet-${tag}`);
  }
  await context.close();
}

(async () => {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  for (const theme of ['light', 'dark']) {
    for (const phone of [false, true]) {
      await home(browser, theme, phone, 'jude');
      if (PHOTO) await ownPhoto(browser, theme, phone);
      if (PHOTO) await ownPhoto(browser, theme, phone, 60);
    }
    await home(browser, theme, false, 'cordia');
  }
  await browser.close();
  console.log(JSON.stringify(report, null, 1));
})().catch(error => { console.error(error); process.exit(1); });
