// Practice has one answer box: what is typed on the board enables Check and is what gets graded, and handwriting that
// Tidy reads goes into the same box. Desktop and phone, light and dark.
// Run the app first:  cd web && npx next build --webpack && npx next start -p 3125
//   BASE=http://localhost:3125 node tests/qa/practice-answer-check.cjs   (SHOTS=dir saves screenshots, CHROME=path picks a browser)
const fs = require('fs');
const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3125';
const GUIDE = 'a0000000-0000-4000-8000-000000000001';
const SHOTS = process.env.SHOTS || '';
const PROBLEMS = Array.from({ length: 10 }, (_, i) => ({ prompt: `A sphere grows at ${i + 2} cubic cm per second. How fast does its radius grow at 5 cm?`, answer: '1 over 50 pi', worked_solution: 'Differentiate the volume.', answer_format: 'A rate with units' }));
const results = [];
const say = (ok, message) => { results.push(ok); console.log((ok ? 'ok   ' : 'FAIL ') + message); };

async function run(browser, theme, width) {
  const label = `${width < 600 ? 'phone' : 'desktop'}-${theme}`;
  const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, colorScheme: theme });
  const state = createState(true);
  state.meta = { cordia: { v: 1, at: Date.now(), look: { appearance: theme }, done: [], used: [], tips: [], first: Date.now() - 864e5 } };
  await install(context, state);
  await context.route('**/api/new-shell*', route => route.fulfill({ json: { newShell: true } }));
  const graded = [];
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
  await context.route(/:8000\/practice\/(grade|recognize|[^/]+\/state)$/, route => {
    const url = route.request().url();
    const method = route.request().method();
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.endsWith('/recognize')) return route.fulfill({ headers, json: { text: 'dr/dt = 1 over 50 pi' } });
    if (url.endsWith('/grade')) { graded.push(route.request().postDataJSON()); return route.fulfill({ headers, json: { correct: true, explanation: 'Right.' } }); }
    return route.fulfill({ headers, json: method === 'GET' ? { practice: { problems: PROBLEMS, progress: {} } } : { saved: true } });
  });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, theme]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('theme', theme);
    localStorage.setItem('cordiaShell', JSON.stringify({ user, on: true }));
  }, [TOKEN, USER, theme]);
  await page.goto(BASE + '/practice/' + GUIDE);
  const box = page.locator('#practice-answer-input');
  const check = page.locator('[data-agent-target="practice.check"]');
  const shot = async name => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${label}-${name}.png`), fullPage: true }); } };
  await page.waitForFunction(() => /^1 \/ 10$/.test(document.querySelector('.practice-problem-heading .c-meta')?.textContent?.trim() || ''), null, { timeout: 60000 });
  await page.waitForTimeout(1200);
  say(await page.locator('.practice-problem-panel textarea').count() === 1, `${label}: one answer box`);
  say(await check.isDisabled(), `${label}: Check waits for an answer`);
  await shot('1-open');
  const height = () => page.locator('.practice-board').evaluate(node => node.getBoundingClientRect().height);
  const before = await height();

  // Keyboard: focus reaching the box in Draw switches to Type and typing works at once.
  await box.focus();
  await page.keyboard.type('x');
  say(await box.inputValue() === 'x', `${label}: focusing the box lets you type`);
  await box.fill('');
  // Leaving an untouched problem and coming back does not ask to tidy handwriting.
  await page.locator('[data-agent-target="practice.tool.draw"]').click();
  await page.locator('[data-agent-target="practice.next"]').click();
  await page.locator('[data-agent-target="practice.prev"]').click();
  say(await page.locator('.practice-answer-hint').textContent() === 'Choose Type to type your answer', `${label}: untouched problem has no handwriting hint`);
  await page.locator('[data-agent-target="practice.tool.type"]').click();
  await box.fill('1 over 50 pi cm per second');
  say(await check.isEnabled(), `${label}: typing on the board enables Check`);
  await shot('2-typed');
  await check.click();
  await page.locator('.practice-evaluation').waitFor({ timeout: 10000 });
  say(graded.at(-1)?.student_answer === '1 over 50 pi cm per second', `${label}: the typed text is what gets graded (${JSON.stringify(graded.at(-1))})`);
  await shot('3-graded');

  // Handwriting: draw on the next problem, Tidy reads it into the same box, Check grades it.
  await page.locator('[data-agent-target="practice.next"]').click();
  await page.locator('[data-agent-target="practice.tool.draw"]').click();
  await page.waitForTimeout(500);
  const canvas = page.locator('.practice-board > canvas');
  await canvas.scrollIntoViewIfNeeded();
  const at = await canvas.boundingBox();
  await page.mouse.move(at.x + 30, at.y + 40);
  await page.mouse.down();
  await page.mouse.move(at.x + 160, at.y + 90, { steps: 8 });
  await page.mouse.up();
  say(await check.isDisabled(), `${label}: ink alone waits for Tidy`);
  await shot('4-drawn');
  await page.locator('[data-agent-target="practice.tidy"]').click();
  await page.waitForFunction(() => document.querySelector('#practice-answer-input')?.value, null, { timeout: 10000 });
  say(await check.isEnabled(), `${label}: tidied handwriting enables Check`);
  await check.click();
  await page.locator('.practice-evaluation').waitFor({ timeout: 10000 });
  say(graded.at(-1)?.student_answer === 'dr/dt = 1 over 50 pi', `${label}: tidied handwriting is what gets graded`);

  await page.waitForTimeout(1000);
  const after = await height();
  await page.waitForTimeout(1500);
  say(await height() === after && after < before + 60, `${label}: the board keeps its height (${before} then ${after})`);
  say(!problems.length, `${label}: no page errors ${problems.join(' | ')}`);
  await context.close();
}

(async () => {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  for (const width of [1280, 390]) for (const theme of ['light', 'dark']) await run(browser, theme, width);
  await browser.close();
  process.exit(results.every(Boolean) ? 0 : 1);
})().catch(error => { console.error(error); process.exit(1); });
