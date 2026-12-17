// FB2-1: the Back loop between Practice and its guide, clicked through in a real browser against the mock API.
// Run the app first:  npm run dev --prefix web -- -p 3125
//   BASE=http://localhost:3125 node tests/qa/back-loop-check.cjs   (SHOTS=dir saves a screenshot per step)
const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3125';
const CLASS = 'f0000000-0000-4000-8000-000000000001';
const GUIDE = 'a0000000-0000-4000-8000-000000000001';
const results = [];

async function session(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const state = createState(true);
  state.folders = [{ id: CLASS, name: 'MUS 101 Music' }];
  await install(context, state);
  await context.route('**/api/new-shell', route => route.fulfill({ json: { newShell: true } }));
  const page = await context.newPage();
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r');
    localStorage.setItem('cordiaShell', JSON.stringify({ user, on: true }));
  }, [TOKEN, USER]);
  return { context, page };
}

const where = page => new URL(page.url()).pathname;
// Client-side navigation, the way the app's links do it.
async function open(page, href) {
  await page.evaluate(url => window.next.router.push(url), href);
  await page.waitForURL(url => new URL(url).pathname === href.split('?')[0], { timeout: 60000 });
}
async function back(page, target, shots, label) {
  const button = page.locator(`[data-agent-target="${target}"]`).first();
  await button.waitFor({ state: 'visible', timeout: 60000 });
  if (shots) await page.screenshot({ path: path.join(shots, label + '.png') });
  const before = page.url();
  await button.click();
  await page.waitForFunction(url => window.location.href !== url, before, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(400);
  return where(page);
}

(async () => {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  const shots = process.env.SHOTS || '';
  const { context, page } = await session(browser);
  // The student's path: their class → the guide → Practice.
  await page.goto(BASE + '/folder/' + CLASS);
  await page.waitForLoadState('networkidle').catch(() => {});
  await open(page, '/guide/' + GUIDE);
  await open(page, '/practice/' + GUIDE);
  const trail = [where(page)];
  // Press the app's Back up to 6 times and record every page it lands on.
  for (let step = 0; step < 6; step += 1) {
    const here = where(page);
    const target = here.startsWith('/practice/') ? 'practice.back' : here.startsWith('/guide/') ? 'guide.back' : null;
    if (!target) break;
    trail.push(await back(page, target, shots, `step-${step + 1}`));
  }
  console.log('Back trail: ' + trail.join('  →  '));
  const bounced = trail.filter(p => p.startsWith('/practice/')).length > 1;
  const reached = trail[trail.length - 1] === '/folder/' + CLASS;
  console.log(bounced ? 'FAIL Back bounced between Practice and the guide' : 'ok   no bounce');
  console.log(reached ? 'ok   Back reached the class' : 'FAIL Back never reached the class');
  results.push(!bounced, reached);

  // A guide opened from its own Practice, then reloaded: Back still goes up to the class, not into Practice.
  await page.goto(BASE + '/folder/' + CLASS);
  await page.waitForLoadState('networkidle').catch(() => {});
  await open(page, '/practice/' + GUIDE);
  await open(page, '/guide/' + GUIDE);
  await page.reload();
  await page.waitForLoadState('networkidle').catch(() => {});
  const afterReload = await back(page, 'guide.back', shots, 'reload');
  console.log((afterReload === '/folder/' + CLASS ? 'ok   ' : 'FAIL ') + 'after a reload the guide goes up to the class (' + afterReload + ')');
  results.push(afterReload === '/folder/' + CLASS);
  await context.close();
  await browser.close();
  process.exit(results.every(Boolean) ? 0 : 1);
})().catch(error => { console.error(error); process.exit(1); });
