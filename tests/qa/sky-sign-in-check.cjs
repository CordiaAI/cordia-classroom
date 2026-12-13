// Sign-in at night on a light device, in a real browser against a local dev server and the mock API, with the clock
// fixed at 22:00. The light/dark theme must never change while the app is open (it follows the night only on a full
// page load): /login -> /home draws no sky and no dark for a new Match device account, and a reload then draws both.
//   npm run dev --prefix web -- -p 3122
//   BASE=http://localhost:3122 node tests/qa/sky-sign-in-check.cjs   (SHOTS=/some/dir saves screenshots)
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
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 3).join(' | ').slice(0, 600)}`); }
}

// Every change of <html data-theme>, <html data-sky> or the path in this page's life (sampled every 40 ms too).
const TRACE = () => {
  window.__trace = [];
  let last = '';
  const note = () => {
    const row = [Math.round(performance.now()), location.pathname, document.documentElement.getAttribute('data-theme'), document.documentElement.getAttribute('data-sky')];
    if (row.slice(1).join('|') !== last) { last = row.slice(1).join('|'); window.__trace.push(row); }
  };
  const start = () => { note(); new MutationObserver(note).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-sky'] }); setInterval(note, 40); };
  if (document.documentElement) start(); else document.addEventListener('DOMContentLoaded', start);
};

// An account made `created` (ISO), signing in by phone code; `meta` is what the account has saved.
async function newContext(browser, { created, meta = {}, size = { width: 1440, height: 900 } }) {
  const ctx = await browser.newContext({ viewport: size, colorScheme: 'light' });
  await ctx.clock.setFixedTime(NIGHT);
  const state = createState(true);
  state.newShell = true;
  state.meta = meta;
  await install(ctx, state);
  await ctx.route(/supabase\.co\/auth\/v1\/(user|verify)/, async route => {
    const req = route.request();
    if (req.method() === 'PUT') return route.fallback();
    const user = { id: USER, phone: '15551234567', created_at: created, user_metadata: state.meta };
    return route.fulfill({ json: req.url().includes('/verify') ? { access_token: TOKEN, refresh_token: 'r2', token_type: 'bearer', expires_in: 3600, user } : user });
  });
  await ctx.addInitScript(TRACE);
  return ctx;
}

async function signIn(page) {
  await page.goto(BASE + '/login');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.getByRole('button', { name: /Continue with phone/ }).click();
  await page.fill('#auth-phone', '(555) 123-4567');
  await page.getByRole('button', { name: 'Text me a code' }).click();
  await page.fill('#auth-code', '123456');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL(/\/(home|dashboard)/, { timeout: 30000 }); // phones land on the Dashboard
}
const trace = page => page.evaluate(() => window.__trace);
const attrs = page => page.evaluate(() => ({ sky: document.documentElement.getAttribute('data-sky'), theme: document.documentElement.getAttribute('data-theme') }));
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name) }); } };

async function main() {
  const browser = await chromium.launch();

  await check('new Match device account, light device, 22:00: /login -> /home never changes theme or draws a sky; a reload does', async () => {
    const ctx = await newContext(browser, { created: '2026-11-25T12:00:00.000Z' });
    const page = await ctx.newPage();
    await signIn(page);
    await page.waitForTimeout(4000); // the account loads, the look syncs, a second and more pass
    const events = await trace(page);
    console.log('     trace (ms, path, theme, sky):', JSON.stringify(events));
    const afterLogin = events.filter(([, at]) => at !== '/login');
    expect(afterLogin.length > 0 && afterLogin.every(([, , theme, sky]) => theme === 'light' && sky === null), 'a change after sign-in: ' + JSON.stringify(afterLogin));
    expect(afterLogin.length === 1 && afterLogin[0][1] === '/home', 'more than one state after /home showed: ' + JSON.stringify(afterLogin));
    expect((await attrs(page)).theme === 'light' && (await attrs(page)).sky === null, JSON.stringify(await attrs(page)));
    await shot(page, 'signin-home-light.png');
    await page.waitForTimeout(1500);
    await page.reload();
    await page.waitForTimeout(2500);
    const reloaded = await trace(page);
    expect(reloaded[0][2] === 'dark' && reloaded[0][3] === 'night', 'first paint after reload: ' + JSON.stringify(reloaded[0]));
    expect(reloaded.every(([, , theme, sky]) => theme === 'dark' && sky === 'night'), 'after reload: ' + JSON.stringify(reloaded));
    await shot(page, 'reload-home-night-dark.png');
    await ctx.close();
  });

  for (const [label, created, meta, theme] of [
    ['existing account (Light by default)', '2020-05-05T10:00:00.000Z', {}, 'light'],
    ['account saved as Light', '2026-11-25T12:00:00.000Z', { cordia: { look: { appearance: 'light' }, theme: 'light' } }, 'light'],
    ['account saved as Dark', '2026-11-25T12:00:00.000Z', { cordia: { look: { appearance: 'dark' }, theme: 'dark' } }, 'dark'],
  ]) {
    await check(`${label}: no change after /home shows, and a reload draws the night with the same theme`, async () => {
      const ctx = await newContext(browser, { created, meta });
      const page = await ctx.newPage();
      await signIn(page);
      await page.waitForTimeout(500);
      const settled = (await trace(page)).length;
      await page.waitForTimeout(3500);
      const events = await trace(page);
      expect(events.length === settled, 'changed after /home showed: ' + JSON.stringify(events));
      const now = await attrs(page);
      expect(now.theme === theme && now.sky === null, JSON.stringify(now));
      await page.reload();
      await page.waitForTimeout(2000);
      const after = await attrs(page);
      expect(after.theme === theme && after.sky === 'night', JSON.stringify(after));
      await ctx.close();
    });
  }

  await check('390px: the same new account sign-in stays light, then a reload is dark at night', async () => {
    const ctx = await newContext(browser, { created: '2026-11-25T12:00:00.000Z', size: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await signIn(page);
    await page.waitForTimeout(4000);
    expect(JSON.stringify(await attrs(page)) === JSON.stringify({ sky: null, theme: 'light' }), JSON.stringify(await attrs(page)));
    await shot(page, 'signin-home-light-390.png');
    await page.reload();
    await page.waitForTimeout(2500);
    expect(JSON.stringify(await attrs(page)) === JSON.stringify({ sky: 'night', theme: 'dark' }), JSON.stringify(await attrs(page)));
    await shot(page, 'reload-home-night-dark-390.png');
    await ctx.close();
  });

  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main().catch(error => { console.error(error); process.exit(1); });
