// CLASS-SCOPE: on a class page the Tutor stays in that class. Its picker offers no other class and no All classes;
// Home keeps the full picker. Run the app first:  npm run dev --prefix web -- -p 3125
//   BASE=http://localhost:3125 node tests/qa/class-scope-check.cjs   (SHOTS=dir saves screenshots, CHROME=path picks a browser)
const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3125';
const MUSIC = 'f0000000-0000-4000-8000-000000000001';
const BIO = 'f0000000-0000-4000-8000-000000000002';
const results = [];
const say = (ok, message) => { results.push(ok); console.log((ok ? 'ok   ' : 'FAIL ') + message); };

async function items(page, scope) {
  const picker = page.locator(scope + ' .c-class-picker').first();
  await picker.waitFor({ state: 'visible', timeout: 60000 });
  const isMenu = await picker.evaluate(element => element.tagName === 'BUTTON');
  if (!isMenu) return { label: (await picker.innerText()).trim(), menu: null };
  await picker.click();
  await page.waitForSelector('[role=menuitem]', { timeout: 5000 });
  const menu = await page.$$eval('[role=menuitem]', nodes => nodes.map(node => node.textContent.replace(/\s+/g, ' ').trim()));
  return { label: (await picker.innerText()).trim(), menu };
}

(async () => {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  const shots = process.env.SHOTS || '';
  const context = await browser.newContext({ viewport: { width: Number(process.env.WIDTH) || 1440, height: 900 }, deviceScaleFactor: shots ? 2 : 1 });
  const state = createState(true);
  state.folders = [{ id: MUSIC, name: 'MUS 101 Music Theory' }, { id: BIO, name: 'BIO 110 Biology' }];
  await install(context, state);
  await context.route('**/api/new-shell', route => route.fulfill({ json: { newShell: true } }));
  const page = await context.newPage();
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('theme', 'light');
    localStorage.setItem('cordiaShell', JSON.stringify({ user, on: true }));
  }, [TOKEN, USER]);

  await page.goto(BASE + '/folder/' + MUSIC);
  await page.waitForSelector('.cls-composer', { timeout: 60000 });
  await page.waitForTimeout(1500);
  const onClass = await items(page, '.cls-composer');
  if (shots) await page.screenshot({ path: path.join(shots, 'class-page.png'), clip: await page.locator('.cls-composer').boundingBox().then(box => ({ x: box.x - 24, y: box.y - 24 - (onClass.menu ? 220 : 0), width: box.width + 48, height: box.height + 48 + (onClass.menu ? 260 : 0) })) });
  console.log('Class page picker: ' + onClass.label + (onClass.menu ? '  menu: ' + onClass.menu.join(' | ') : '  (a label, no menu)'));
  const leaks = (onClass.menu || []).filter(item => /All classes|BIO 110/.test(item));
  say(leaks.length === 0, 'class page offers no other class and no All classes' + (leaks.length ? ' (offered: ' + leaks.join(', ') + ')' : ''));
  say(/MUS 101/.test(onClass.label), 'class page shows its own class');
  await page.keyboard.press('Escape');

  await page.goto(BASE + '/home');
  await page.waitForSelector('.composer .c-class-picker', { timeout: 60000 });
  await page.waitForTimeout(1200);
  const onHome = await items(page, '.composer');
  console.log('Home picker menu: ' + (onHome.menu || []).join(' | '));
  say(Boolean(onHome.menu) && onHome.menu.some(item => /All classes/.test(item)) && onHome.menu.some(item => /BIO 110/.test(item)), 'Home keeps the full picker');

  await browser.close();
  process.exit(results.every(Boolean) ? 0 : 1);
})().catch(error => { console.error(error); process.exit(1); });
