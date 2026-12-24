// Browser check for the Today page (mock API): the study list, the planner in place of the course work, the class
// updates, a new student's page, and where Your week and the Canvas page went.
//   BASE=http://localhost:3108 CHROME=/path/to/chrome node tests/qa/today-check.cjs
const { chromium } = require('playwright');
const { createState } = require('./mock-api.cjs');
const { openCell } = require('./matrix-setup.cjs');

const BASE = process.env.BASE || 'http://localhost:3108';
const results = [];
const expect = (value, message) => { if (!value) throw new Error(message); };
async function check(name, fn) {
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 3).join(' | ')}`); }
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  const problems = [];
  async function account(state, device = 'desktop') {
    const { context, page } = await openCell(browser, { base: BASE, device, scheme: 'light', bg: 'clouds', state });
    const morning = new Date(); morning.setHours(10, 0, 0, 0); // study time planned for today is still ahead
    await page.clock.setFixedTime(morning);
    page.on('pageerror', error => problems.push(error.message));
    const calls = [];
    page.on('request', request => calls.push(`${request.method()} ${new URL(request.url()).pathname}`));
    return { context, page, calls };
  }
  const full = createState(true);
  full.coursework = true;
  const { context, page, calls } = await account(full);
  const at = () => { const url = new URL(page.url()); return url.pathname + url.search; };
  const go = async (url, ready = '.tt') => { await page.goto(BASE + url); await page.waitForSelector(ready); await page.waitForTimeout(800); };
  const PLAN = '[data-agent-target="today.plan"]';

  await go('/dashboard');
  await check('one study list: study time, due cards, the guide to go on with; Study now opens the cards', async () => {
    const rows = await page.$$eval('.tt-name', items => items.map(item => item.textContent));
    expect(rows.length === 3 && /flashcards? due/.test(rows[1]), 'rows ' + rows.join(' | '));
    expect((await page.textContent('#tt-title')).startsWith('3 things to study'), await page.textContent('#tt-title'));
    expect((await page.getAttribute('[data-agent-target="today.study"]', 'href')) === '/session', 'Study now');
  });

  await check('class updates: four, then all, with the announcement no alert shows', async () => {
    const section = page.locator('section[aria-labelledby="updates-title"]');
    const before = await section.locator('.c-list-row').count();
    expect(before === 4, before + ' rows');
    await section.getByRole('button', { name: /^Show all/ }).click();
    expect(await section.locator('.c-list-row').count() > 4, 'Show all shows no more');
    expect(await section.getByText('Welcome to week 9').count() === 1, 'the announcement');
    expect(await section.getByText('Lab report moved').count() === 1, 'an announcement that has an alert shows twice');
  });

  await check('a dismissed announcement stays gone', async () => {
    const section = page.locator('section[aria-labelledby="updates-title"]');
    calls.length = 0;
    await section.locator('.today-alert', { hasText: 'Lab report moved' }).getByRole('button', { name: 'Dismiss' }).click();
    await page.waitForTimeout(300);
    expect(await section.getByText('Lab report moved').count() === 0, 'it came back as a plain row');
    expect(calls.some(call => /^DELETE \/alerts\/announcement(:|%3A)5$/.test(call)), 'calls ' + calls.join());
  });

  await check('Plan my week takes the course work’s place, plans, and closes again', async () => {
    expect(await page.getByRole('heading', { name: 'Course work' }).count() === 1, 'no course work');
    await page.click(PLAN);
    await page.waitForSelector('.wp-row');
    expect(at() === '/dashboard?plan=week', at());
    expect(await page.getByRole('heading', { name: 'Course work' }).count() === 0, 'course work still showing');
    expect(await page.evaluate(() => document.activeElement?.id) === 'wp-title', 'focus is not on the planner');
    calls.length = 0;
    await page.click('[data-agent-target="week.plan"]');
    await page.waitForSelector('.cn-notice');
    await page.waitForTimeout(500);
    expect(calls.includes('POST /week/accept') && calls.includes('GET /week'), 'calls ' + calls.join());
    await page.click(PLAN);
    await page.waitForSelector('.wp-row', { state: 'detached' });
    expect(at() === '/dashboard', at());
    await page.click(PLAN);
    await page.waitForSelector('.wp-row');
    await page.goBack();
    await page.waitForSelector('.wp-row', { state: 'detached' });
    expect(at() === '/dashboard', 'Back left Today: ' + at());
    // Opened from another page: closing it stays on Today. Opened here, it takes its own step back, also after a reload.
    await go('/calendar', '.app-shell');
    await go('/dashboard?plan=week', '.wp-row');
    await page.click(PLAN);
    await page.waitForSelector('.wp-row', { state: 'detached' });
    expect(at() === '/dashboard', 'closing left Today: ' + at());
    await page.click(PLAN);
    await page.waitForSelector('.wp-row');
    await page.reload();
    await page.waitForSelector('.wp-row');
    await page.waitForTimeout(500);
    await page.click(PLAN);
    await page.waitForSelector('.wp-row', { state: 'detached' });
    await page.goBack();
    await page.waitForURL(/\/calendar/);
    await go('/dashboard');
  });

  await check('old addresses: Your week, the Canvas page and its calendar', async () => {
    await go('/week', '.wp-row');
    expect(at() === '/dashboard?plan=week', at());
    await page.goto(BASE + '/canvas');
    await page.waitForURL(/\/settings\?/);
    expect(/section=connectors/.test(at()), at());
    await page.goto(BASE + '/canvas?tab=calendar');
    await page.waitForURL(/\/calendar/);
  });
  await context.close();

  await check('a new student: no empty study list or updates, and nothing scrolls sideways, also on a phone', async () => {
    for (const device of ['desktop', 'phone']) {
      const fresh = await account(createState(false), device);
      for (const [path, body] of [['announcements', { announcements: [] }], ['calendar/blocks', { blocks: [] }], ['week', { due: [], grades: [], last_week: null, next_week_minutes: 0 }]]) {
        await fresh.context.route(new RegExp(`localhost:8000/${path}(\\?|$)`), route => route.fulfill({ json: body, headers: { 'access-control-allow-origin': '*' } }));
      }
      await fresh.page.goto(BASE + '/dashboard');
      await fresh.page.waitForSelector(PLAN);
      await fresh.page.waitForTimeout(1000);
      const empty = await fresh.page.locator('.tt, section[aria-labelledby="updates-title"]').allInnerTexts();
      expect(!empty.length, `${device} shows ${JSON.stringify(empty).slice(0, 200)}`);
      expect(await fresh.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), device + ' scrolls sideways');
      if (process.env.SHOTS) await fresh.page.screenshot({ path: `${process.env.SHOTS}/today-new-${device}.png` });
      await fresh.context.close();
    }
  });

  const CORS = { 'access-control-allow-origin': '*' };
  const api = path => new RegExp(`localhost:8000/${path}(\\?|$)`);
  await check('deadlines that fail to load say so, and Retry brings them back', async () => {
    const down = await account(createState(true));
    let broken = true;
    await down.context.route(api('calendar/connection'), route => (broken ? route.fulfill({ status: 500, json: { detail: 'down' }, headers: CORS }) : route.fallback()));
    await down.page.goto(BASE + '/dashboard');
    const failed = down.page.getByText('Your deadlines didn’t load.');
    await failed.waitFor();
    expect(await down.page.getByText('Nothing due').count() === 0, 'says nothing is due');
    broken = false;
    await down.page.locator('.today-failed button').click();
    await failed.waitFor({ state: 'detached' });
    await down.context.close();
  });

  await check('a slow server: what answers after 8 s but before the slowest request still shows', async () => {
    const slow = await account(createState(true));
    const after = (path, ms) => slow.context.route(api(path), async route => { await new Promise(resolve => setTimeout(resolve, ms)); await route.fallback(); });
    await after('week', 9000); await after('calendar/connection', 9000); await after('smart_notes', 11000);
    await slow.page.goto(BASE + '/dashboard?plan=week');
    await slow.page.waitForSelector('.wp-title', { timeout: 20000 });
    await slow.page.waitForSelector('.wp-row', { timeout: 3000 });
    expect(await slow.page.getByText('Loading deadlines').count() === 0, 'deadlines still loading');
    await slow.context.close();
  });

  await check('/canvas with Canvas down says so', async () => {
    const down = await account(createState(true));
    await down.context.route(api('canvas/status'), route => route.fulfill({ status: 500, json: { detail: 'down' }, headers: CORS }));
    await down.page.goto(BASE + '/canvas');
    await down.page.getByText("Canvas didn't load.").waitFor();
    await down.context.close();
  });

  await check('Disconnect Canvas in Settings reaches the server', async () => {
    const state = createState(true);
    state.canvas = { connected: true, status: 'connected', domain: 'school.instructure.com', last4: '1234', courses: [] };
    const linked = await account(state);
    await linked.context.route(api('canvas'), route => {
      if (route.request().method() !== 'DELETE') return route.fallback();
      state.canvas = { connected: false, courses: [] };
      return route.fulfill({ json: state.canvas, headers: CORS });
    });
    await linked.page.goto(BASE + '/canvas');
    await linked.page.getByRole('button', { name: 'Disconnect' }).click();
    await linked.page.getByRole('button', { name: 'Disconnect' }).last().click();
    await linked.page.getByText('Canvas disconnected').waitFor({ timeout: 5000 });
    expect(linked.calls.includes('DELETE /canvas'), 'no DELETE /canvas');
    await linked.context.close();
  });

  await check('no page errors', async () => expect(!problems.length, problems.join(' | ')));
  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
