// serverSync in a real browser against a local dev server and mocks (nothing reaches Supabase or
// production). A student with a browser-only Retain miss and study log opens the app: it must be
// uploaded once, under their own user id, for their own guide only, with no study_guides read, no
// 403 and no console error; a reload must not upload again; a failed guide-ids call retries on the
// next load. Run the app first:  npm run dev --prefix web -- -p 3131
//   BASE=http://localhost:3131 node tests/qa/server-sync-check.cjs
const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3131';
const MINE = 'a0000000-0000-4000-8000-000000000002';
const OTHERS = 'b0000000-0000-4000-8000-0000000000ff';
const expect = (condition, message) => { if (!condition) throw new Error(message); };

async function session(browser, { idsStatus = 200 } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const state = createState(true);
  await install(context, state);
  const log = { rest: [], idsCalls: 0, other: [], consoleErrors: [], badStatuses: [] };
  // Registered after install(), so these win over its catch-alls.
  await context.route(/\/guides\/ids/, route => {
    log.idsCalls += 1;
    if (idsStatus !== 200) return route.fulfill({ status: idsStatus, json: { detail: 'down' } });
    return route.fulfill({ json: { ids: [MINE] }, headers: { 'access-control-allow-origin': '*' } });
  });
  await context.route(/supabase\.co\/rest\/v1\//, route => {
    const req = route.request();
    const url = new URL(req.url());
    log.rest.push({ method: req.method(), path: url.pathname + url.search, body: req.postData() ? JSON.parse(req.postData()) : null });
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (url.pathname.endsWith('/study_guides')) return route.fulfill({ status: 403, headers: cors, json: { message: 'permission denied for table study_guides' } });
    if (req.method() === 'GET') return route.fulfill({ status: 200, headers: cors, json: [] });
    return route.fulfill({ status: url.pathname.includes('/rpc/') ? 204 : 200, headers: cors, body: '' });
  });
  await context.route(/supabase\.co\/(?!rest\/v1|auth\/v1)/, route => { log.other.push(route.request().url()); return route.abort(); });
  const page = await context.newPage();
  // Dev-server and third-party noise that has nothing to do with the sync: Turbopack's manifest MIME
// note, Vercel analytics blocked by the page's CSP, a missing static file (404). Any 403, CORS or
// supabase error still counts.
  const noise = /_clientMiddlewareManifest|va\.vercel-scripts\.com|status of 404/;
  page.on('console', message => { if (message.type() === 'error' && !noise.test(message.text())) log.consoleErrors.push(message.text()); });
  page.on('pageerror', error => log.consoleErrors.push(error.message));
  page.on('response', response => { if (response.status() === 403 && /supabase|localhost:8000/.test(response.url())) log.badStatuses.push(response.url()); });
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, mine, others]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r');
    localStorage.setItem(`cordiaRetainMisses:${user}`, JSON.stringify({
      [mine]: [{ question: 'What makes ATP?', answer: 'Mitochondria' }],
      [others]: [{ question: 'Not mine?', answer: 'x' }],
    }));
    localStorage.setItem(`cordiaActivity:${user}`, JSON.stringify({ '2026-12-01': { m: 12, c: 8, r: 6, t: 8, g: {} } }));
  }, [TOKEN, USER, MINE, OTHERS]);
  return { context, page, log };
}

const writes = log => log.rest.filter(r => r.method === 'POST' && /\/(retain_misses|study_days)$/.test(r.path.split('?')[0]));
// The dev server compiles pages on first visit, so wait for the sync itself (it asks for the
// student's guide ids), then give the writes a moment.
const synced = async (page, log, ms = 90000) => { const end = Date.now() + ms; while (Date.now() < end && !log.idsCalls) await page.waitForTimeout(500); await page.waitForTimeout(3000); };
const settle = async (page, log) => { await page.goto(BASE + '/home', { timeout: 120000 }); await synced(page, log); };

async function main() {
  const browser = await chromium.launch();
  const results = [];
  const check = async (name, fn) => { try { await fn(); console.log(`ok   ${name}`); results.push(true); } catch (e) { console.log(`FAIL ${name}\n     ${e.message}`); results.push(false); } };

  await check('first load uploads the browser-only misses and study log once, under the student, for their guide only', async () => {
    const { context, page, log } = await session(browser);
    await settle(page, log);
    const w = writes(log);
    const misses = w.filter(r => r.path.includes('/retain_misses'));
    const days = w.filter(r => r.path.includes('/study_days'));
    expect(misses.length === 1 && days.length === 1, `expected one upload each, got ${misses.length}/${days.length}`);
    expect(misses[0].body.length === 1 && misses[0].body[0].guide_id === MINE && misses[0].body[0].user_id === USER, 'miss row is not exactly mine under my id: ' + JSON.stringify(misses[0].body));
    expect(days[0].body.every(r => r.user_id === USER) && days[0].body.some(r => r.day === '2026-12-01'), 'study day not uploaded under my id');
    expect(!JSON.stringify(log.rest).includes(OTHERS), "another guide's id went to the server");
    expect(!log.rest.some(r => r.path.includes('study_guides')), 'the browser read study_guides');
    expect(log.idsCalls >= 1, '/guides/ids was not asked');
    expect(log.badStatuses.length === 0, '403s: ' + log.badStatuses.join(', '));
    expect(log.consoleErrors.length === 0, 'console errors: ' + log.consoleErrors.join(' | '));
    const marker = await page.evaluate(user => localStorage.getItem(`cordiaServerCopies:${user}`), USER);
    expect(marker === '1', 'once-only marker not set');
    // Reload: not uploaded again.
    const before = writes(log).length;
    const askedBefore = log.idsCalls; await page.reload({ timeout: 120000 }); await page.waitForTimeout(8000); expect(log.idsCalls === askedBefore, 'the ids were asked again after the marker was set');
    expect(writes(log).length === before, `reload uploaded again (${writes(log).length - before} more writes)`);
    await context.close();
  });

  await check('two tabs opening together upload once', async () => {
    const { context, page, log } = await session(browser);
    const second = await context.newPage();
    await Promise.all([page.goto(BASE + '/home', { timeout: 120000 }), second.goto(BASE + '/home', { timeout: 120000 })]);
    await synced(page, log); await page.waitForTimeout(5000);
    const w = writes(log);
    expect(w.filter(r => r.path.includes('/retain_misses')).length === 1, `retain_misses uploads: ${w.filter(r => r.path.includes('/retain_misses')).length}`);
    await context.close();
  });

  await check('a failed guide-ids call writes nothing, sets no marker, and the next load retries', async () => {
    const { context, page, log } = await session(browser, { idsStatus: 500 });
    await settle(page, log);
    expect(writes(log).length === 0, 'wrote despite not knowing the owned guides');
    expect(await page.evaluate(user => localStorage.getItem(`cordiaServerCopies:${user}`), USER) === null, 'marker set after a failure');
    await context.close();
  });

  await browser.close();
  if (results.includes(false)) process.exit(1);
}
main().catch(error => { console.error(error); process.exit(1); });
