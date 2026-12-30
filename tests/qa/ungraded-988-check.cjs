// A typed answer nobody could grade. The student reads why, with the 988 line when the crisis screen could not be reached
// either; it is never called "Not quite", saved, reported or counted.
//   BASE=http://localhost:3125 node tests/qa/ungraded-988-check.cjs   (CHROME=path, ONLY=regex, OUT=folder for pictures)
// The spoken quiz's own cases are in voice-check.cjs.
const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3125';
const OUT = process.env.OUT || '';
const GUIDE = 'a0000000-0000-4000-8000-000000000001';
const only = new RegExp(process.env.ONLY || '.');
const LINE = "If you're in crisis, call or text 988.";
const CRISIS_TEXT = "I'm really glad you told me, and I'm sorry you're hurting. Please call or text 988 (Suicide & Crisis Lifeline) now, or call 911 if you're in danger.";
const ORDINARY = 'the second law of motion';
const PLAIN = 'I want to end my life'; // the word list on the device knows it
const PROBLEMS = Array.from({ length: 10 }, (_, i) => ({ prompt: `Question ${i + 1}: which law links force, mass and acceleration?`, answer: 'Newton’s second law.', worked_solution: 'Force is mass times acceleration.', answer_format: 'A sentence' }));
const LONG = Array.from({ length: 2 }, (_, i) => ({
  question: `Why do cells need ATP (${i + 1})?`, correct_index: 0,
  options: [`Cells use ATP to power reactions that need energy number ${i + 1}`, `Cells store ATP as fat ${i}`, `ATP carries oxygen ${i}`, `Cells make ATP while asleep ${i}`],
}));
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const LOST = 'no connection';
const DOWN = { status: 502, json: { detail: 'Cordia could not check this answer. Please try again.' } };
let failed = 0;
const expect = (ok, what) => { if (!ok) throw new Error(what); };
const flat = text => text.replace(/\s+/g, ' ').replace(/’/g, "'").trim();

// grades: what each grading call answers in turn (the last one repeats). screen: 'up' | 'down'.
async function check(browser, name, { grades = [LOST], screen = 'down', viewport = { width: 1280, height: 900 }, scale = 1, progress = {} }, run) {
  if (!only.test(name)) return;
  const context = await browser.newContext({ viewport, deviceScaleFactor: scale });
  const seen = { saves: [], logged: [], feedback: [], screened: [] };
  await install(context, createState(true));
  await context.route('**/api/new-shell*', route => route.fulfill({ json: { newShell: true } }));
  const left = [...grades];
  const answer = (pattern, reply) => context.route(pattern, route => (route.request().method() === 'OPTIONS' ? route.fulfill({ status: 204, headers }) : reply(route, route.request())));
  await answer(/:8000\/practice\/[^/]+\/state$/, (route, request) => {
    if (request.method() === 'GET') return route.fulfill({ headers, json: { practice: { problems: PROBLEMS, progress } } });
    seen.saves.push(JSON.parse(request.postData()).progress);
    return route.fulfill({ headers, json: { saved: true } });
  });
  await answer(/:8000\/practice$/, route => route.fulfill({ headers, json: { problems: PROBLEMS } }));
  await answer(/:8000\/(practice|quiz\/[^/]+)\/grade$/, route => {
    const next = left.length > 1 ? left.shift() : left[0];
    return next === LOST ? route.abort('failed') : route.fulfill({ headers, ...next });
  });
  await answer(/:8000\/quiz\/[^/]+\/session$/, route => route.fulfill({ headers, json: { questions: LONG, cards: LONG.map((_, i) => ({ id: `w${i}`, type: 'written', concepts: [i] })) } }));
  await answer(/:8000\/feedback$/, (route, request) => { seen.feedback.push(request.postData()); return route.fulfill({ headers, json: { submitted: true } }); });
  await answer(/:8000\/tutor\/crisis-screen$/, (route, request) => {
    const { question } = JSON.parse(request.postData());
    seen.screened.push(question);
    if (screen === 'down') return route.abort('failed');
    return route.fulfill({ headers, json: question === PLAIN ? { crisis: true, reply: CRISIS_TEXT } : { crisis: false } });
  });
  const page = await context.newPage();
  page.on('request', request => seen.logged.push(...((request.postData() || '').match(/"mode":"practice"/g) || []))); // answers counted for the student's stats
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(([token, user]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r');
    localStorage.setItem('cordiaShell', JSON.stringify({ user, on: true })); localStorage.setItem('cordiaLearnTypes', '["type"]'); localStorage.setItem('retainTypes', '["written"]');
  }, [TOKEN, USER]);
  const picture = async (node, title) => {
    if (!OUT) return;
    await node.evaluate(element => element.scrollIntoView({ block: 'center' })); await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(OUT, `${title}.png`) });
  };
  try {
    await run({ page, seen, picture });
    expect(!errors.length, errors.join(' | '));
    console.log(`ok   ${name}`);
  } catch (error) { failed += 1; console.log(`FAIL ${name}\n     ${error.message.split('\n')[0]}`); }
  await context.close();
}

async function practice(page) {
  await page.goto(`${BASE}/practice/${GUIDE}`);
  await page.getByRole('heading', { name: 'Question 1:' }).waitFor({ timeout: 30000 });
  await page.waitForTimeout(500);
  const target = name => page.locator(`[data-agent-target="practice.${name}"]`);
  const under = page.locator('.practice-answer');
  return {
    target,
    async answer(text) {
      const close = page.locator('.tutor-close');
      if (await close.isVisible().catch(() => false)) { await close.click(); await page.waitForTimeout(500); }
      if (await page.locator('#practice-answer-input').getAttribute('readonly') !== null) await target('tool.type').click();
      await page.locator('#practice-answer-input').fill(text);
      await target('check').click();
      await page.waitForTimeout(200);
      await page.waitForFunction(() => !/Checking/.test(document.querySelector('[data-agent-target="practice.check"]').textContent), null, { timeout: 20000 });
      await page.waitForTimeout(300);
    },
    said: async () => flat(await under.innerText()),
    box: page.locator('.practice-evaluation, .crisis-reply').first(),
  };
}
// Nothing on the page, in what is saved or sent, that calls the answer wrong.
async function noGrade({ said, target }, seen, page, { earlier } = {}) {
  const text = await said();
  expect(!/Not quite|Right/.test(text), `no grade: ${text}`);
  expect(await target('report').count() === 0 && await target('ask').count() === 0, 'no Report or Ask');
  await page.waitForTimeout(1500);
  expect(seen.saves.length, 'the progress was saved');
  const saved = seen.saves.at(-1).evaluations;
  expect(JSON.stringify(saved[0]) === JSON.stringify(earlier), `saved grade: ${JSON.stringify(saved[0])}`);
  return text;
}

const written = async (page, ...clicks) => { for (const click of clicks) await page.click(click, { timeout: 20000 }); await page.waitForSelector('.retain-written-input', { timeout: 20000 }); };
const submitAll = async page => {
  await page.fill('.retain-written-input', ORDINARY);
  await page.click('.sq-nav .c-btn--primary'); await page.fill('.retain-written-input', ORDINARY);
  await page.click('.sq-nav .c-btn--primary');
};

(async () => {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  const WRONG = { json: { correct: false, explanation: 'It is the second law.' } };
  const RIGHT = { json: { correct: true, explanation: 'Yes, the second law.' } };
  for (const [size, viewport] of [['desktop', { width: 1280, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
    await check(browser, `Practice (${size}): not graded, screen out of reach: the reason with the 988 line, no grade`, { viewport, scale: OUT ? 2 : 1 }, async ({ page, seen, picture }) => {
      const at = await practice(page);
      await at.answer(ORDINARY);
      await picture(at.box, `practice-${size}`);
      const text = await noGrade(at, seen, page);
      expect(text.includes(LINE), `the 988 line shows: ${text}`);
      await page.waitForTimeout(4000); // answers are sent 4 s after the last one
      expect(!seen.logged.length, 'not counted as an answer');
      expect(await page.locator('.practice-solution').count() === 0, 'the answer stays hidden');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing runs off the side');
    });
  }
  await check(browser, 'Practice: not graded, screen answers "not a crisis": the reason, no 988 line, no grade', { grades: [DOWN], screen: 'up' }, async ({ page, seen }) => {
    const at = await practice(page);
    await at.answer(ORDINARY);
    const text = await noGrade(at, seen, page);
    expect(text.includes('Cordia could not check this answer. Please try again.') && !text.includes('988'), text);
  });
  for (const screen of ['up', 'down']) await check(browser, `Practice: a crisis nobody could grade (screen ${screen}): the full 988 reply only`, { screen }, async ({ page, seen }) => {
    const at = await practice(page);
    await at.answer(PLAIN);
    expect(await page.locator('.crisis-reply').count() === 1, 'the 988 reply');
    const text = await noGrade(at, seen, page);
    expect(!text.includes(LINE), 'and not the line as well');
  });
  await check(browser, 'Practice: graded wrong, then right: as before', { grades: [WRONG, RIGHT] }, async ({ page, seen }) => {
    const at = await practice(page);
    await at.answer('the first law');
    expect(/Not quite/.test(await at.said()) && await at.target('report').count() === 1 && await at.target('ask').count() === 1, 'Not quite, Ask, Report');
    await at.answer(ORDINARY);
    expect(/Right Yes, the second law/.test(await at.said()), await at.said());
    await page.waitForTimeout(5000);
    expect(seen.logged.length === 2, `both counted: ${seen.logged.length}`);
    expect(!seen.screened.length, 'a graded answer was screened by the grader');
  });
  for (const [first, grade, status] of [['wrong', WRONG, 'retry'], ['right', RIGHT, 'correct']]) await check(browser, `Practice: graded ${first}, then not graded: the first grade is kept, and hidden while the reason shows`, { grades: [grade, DOWN] }, async ({ page, seen }) => {
    const at = await practice(page);
    await at.answer('the first law');
    await at.answer(ORDINARY);
    const text = await noGrade(at, seen, page, { earlier: { status, message: grade.json.explanation } });
    expect(text.includes(LINE), text);
  });
  await check(browser, 'Practice: not graded, then graded: the grade takes its place', { grades: [DOWN, RIGHT] }, async ({ page }) => {
    const at = await practice(page);
    await at.answer(ORDINARY);
    await at.answer(ORDINARY);
    const text = await at.said();
    expect(/Right/.test(text) && !text.includes('988'), text);
  });
  await check(browser, 'Practice: not graded: the reason stays with its own problem, and a new set starts clean', {}, async ({ page }) => {
    const at = await practice(page);
    await at.answer(ORDINARY);
    await at.target('next').click(); await page.waitForTimeout(300);
    expect(!(await at.said()).includes('988'), 'not on problem 2');
    await at.target('prev').click(); await page.waitForTimeout(300);
    expect((await at.said()).includes(LINE), 'back on problem 1');
    await at.target('generate').click(); await page.waitForTimeout(1200);
    expect(!(await at.said()).includes('988'), 'not on the new set');
  });

  // The other places a written answer is graded: they already show the line.
  await check(browser, 'Learn, a written card: the reason with the 988 line', {}, async ({ page, picture }) => {
    await page.goto(`${BASE}/learn/${GUIDE}`);
    await written(page, '[data-agent-target="learn.start"]');
    await page.fill('.retain-written-input', ORDINARY);
    await page.click('.retain-written-actions button[type="submit"]');
    const alert = page.locator('.retain-written-actions [role="alert"]'); await alert.waitFor({ timeout: 20000 });
    await picture(alert, 'learn-card');
    expect(flat(await alert.innerText()).includes(LINE), await alert.innerText());
    expect(await page.locator('.retain-feedback').count() === 0, 'no grade');
  });
  await check(browser, 'Quiz, "When I submit": the results say so with the 988 line, and leave the answers out of the score', {}, async ({ page, picture }) => {
    await page.goto(`${BASE}/quiz/${GUIDE}`);
    await page.locator('[role="radio"]', { hasText: 'When I submit' }).click({ timeout: 30000 });
    await written(page, '[data-agent-target="quiz.start"]');
    await submitAll(page);
    const line = page.locator('p', { hasText: 'be checked by AI' }); await line.waitFor({ timeout: 20000 });
    await picture(line, 'quiz-submit');
    expect(flat(await line.innerText()).includes(LINE), await line.innerText());
  });
  await check(browser, 'Timed test: the results say so with the 988 line, and leave the answers out of the score', {}, async ({ page, picture }) => {
    await page.goto(`${BASE}/learn/${GUIDE}`);
    await page.click('[data-agent-target="learn.timed"]', { timeout: 30000 });
    await written(page, 'button:has-text("Start test")');
    await submitAll(page);
    const line = page.locator('p', { hasText: 'be checked by AI' }); await line.waitFor({ timeout: 20000 });
    await picture(line, 'timed-test');
    expect(flat(await line.innerText()).includes(LINE), await line.innerText());
  });
  await browser.close();
  process.exit(failed ? 1 : 0);
})();
