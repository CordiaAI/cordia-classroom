// PRACTICE-REVEAL: Practice's Source panel keeps every question readable and blurs each answer on its own; a click shows
// or hides just that answer. Checked on Jude's look (black custom accent, Clear glass), light and dark.
// Run the app first:  npm run dev --prefix web -- -p 3125
//   BASE=http://localhost:3125 node tests/qa/practice-reveal-check.cjs   (SHOTS=dir saves screenshots, CHROME=path picks a browser)
const fs = require('fs');
const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3125';
const GUIDE = 'a0000000-0000-4000-8000-000000000001';
const SHOTS = process.env.SHOTS || '';
const results = [];
const say = (ok, message) => { results.push(ok); console.log((ok ? 'ok   ' : 'FAIL ') + message); };
const QA = [
  ['What is a perfect authentic cadence?', 'A V to I close with both chords in root position and the tonic in the top voice.'],
  ['What makes a triad major?', 'A major third with a perfect fifth above the root.'],
  ['What is a suspension?', 'A note held over from the previous chord that resolves down by step.'],
  ['What does a fermata tell the performer?', 'Hold the note or rest longer than its written value.'],
];

async function run(browser, theme) {
  const context = await browser.newContext({ viewport: { width: Number(process.env.WIDTH) || 1440, height: 900 }, colorScheme: theme, deviceScaleFactor: SHOTS ? 2 : 1 });
  const state = createState(true);
  state.guides[0].title = 'MUS 101 Harmony';
  state.guides[0].study_guide = QA.map(([q, a], i) => `Q${i + 1}: ${q}\nA${i + 1}: ${a}`).join('\n');
  state.meta = { cordia: { v: 1, at: Date.now(), look: { appearance: theme, accent: 'custom', customAccent: '#000000', glass: 'clear' }, done: [], used: [], tips: [], first: Date.now() - 864e5 } };
  await install(context, state);
  await context.route('**/api/new-shell', route => route.fulfill({ json: { newShell: true } }));
  const page = await context.newPage();
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, theme]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('theme', theme);
    localStorage.setItem('cordiaShell', JSON.stringify({ user, on: true }));
  }, [TOKEN, USER, theme]);
  await page.goto(BASE + '/practice/' + GUIDE);
  const panel = page.locator('.practice-source-panel');
  await panel.waitFor({ state: 'visible', timeout: 60000 });
  await page.waitForTimeout(1500);
  const shot = async name => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await panel.screenshot({ path: path.join(SHOTS, `${theme}-${name}.png`) }); } };
  await shot('1-closed');

  const answers = page.locator('.practice-source-answer');
  if (!(await answers.count())) { say(false, `${theme}: no per-answer buttons (the old whole-panel Reveal)`); await context.close(); return; }
  const blurred = () => answers.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).filter.includes('blur')));
  const questions = await page.locator('.practice-source-question').evaluateAll(nodes => nodes.map(node => ({ text: node.textContent, blur: getComputedStyle(node).filter.includes('blur') })));
  say(questions.length === QA.length && questions.every(item => !item.blur), `${theme}: all ${QA.length} questions readable`);
  say((await blurred()).every(Boolean), `${theme}: every answer starts hidden`);

  await answers.nth(1).click();
  await page.waitForTimeout(400);
  say(JSON.stringify(await blurred()) === JSON.stringify([true, false, true, true]), `${theme}: a click shows just that answer`);
  await shot('2-one-shown');

  await answers.nth(3).click();
  await page.waitForTimeout(400);
  say(JSON.stringify(await blurred()) === JSON.stringify([true, false, true, false]), `${theme}: another click shows just its answer`);
  await answers.nth(1).click();
  await page.waitForTimeout(400);
  say(JSON.stringify(await blurred()) === JSON.stringify([true, true, true, false]), `${theme}: clicking a shown answer hides it again`);

  await answers.nth(0).focus();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  say(!(await blurred())[0], `${theme}: Enter on a focused answer shows it`);

  await page.locator('[data-agent-target="practice.reveal"]').click();
  await page.waitForTimeout(400);
  say((await blurred()).every(Boolean), `${theme}: Hide answers hides them all`);
  await context.close();
}

(async () => {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  for (const theme of ['light', 'dark']) await run(browser, theme);
  await browser.close();
  process.exit(results.every(Boolean) ? 0 : 1);
})().catch(error => { console.error(error); process.exit(1); });
