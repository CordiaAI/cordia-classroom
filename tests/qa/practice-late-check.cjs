// Practice while Tidy or Check is still thinking: the student makes a new set, moves to another problem or draws on. What
// comes back belongs to the problem it was asked for, and nothing they made meanwhile is lost.
//   BASE=http://localhost:3125 node tests/qa/practice-late-check.cjs   (a production build; CHROME=path, ONLY=regex, WIDTH, HEIGHT)
const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3125';
const GUIDE = 'a0000000-0000-4000-8000-000000000001';
const only = new RegExp(process.env.ONLY || '.');
const set = name => Array.from({ length: 10 }, (_, i) => ({ prompt: `${name} question ${i + 1}`, answer: `${name} answer`, worked_solution: 'Steps.', answer_format: 'A sentence' }));
const CRISIS = /988/;
let failed = 0;
const expect = (ok, what) => { if (!ok) throw new Error(what); };

async function check(browser, name, run) {
  if (!only.test(name)) return;
  const context = await browser.newContext({ viewport: { width: Number(process.env.WIDTH) || 1280, height: Number(process.env.HEIGHT) || 900 } });
  await install(context, createState(true));
  await context.route('**/api/new-shell*', route => route.fulfill({ json: { newShell: true } }));
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
  const waiting = {}; // an answer held back until the case lets it go
  await context.route(/:8000\/practice(\/(grade|recognize|[^/]+\/state))?$/, async route => {
    const url = route.request().url(); const method = route.request().method();
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const held = url.match(/(grade|recognize)$/)?.[1];
    if (held) return route.fulfill({ headers, json: await new Promise(done => { waiting[held] = done; }) });
    if (url.endsWith('/practice')) return route.fulfill({ headers, json: { problems: set('New') } });
    return route.fulfill({ headers, json: method === 'GET' ? { practice: { problems: set('Old'), progress: {} } } : { saved: true } });
  });
  const page = await context.newPage();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(([token, user]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r');
    localStorage.setItem('cordiaShell', JSON.stringify({ user, on: true }));
  }, [TOKEN, USER]);
  try {
    await page.goto(`${BASE}/practice/${GUIDE}`);
    await page.getByRole('heading', { name: 'Old question 1' }).waitFor({ timeout: 30000 });
    await page.waitForTimeout(600);
    const box = page.locator('#practice-answer-input');
    const canvas = page.locator('.practice-board > canvas');
    const tap = target => page.locator(`[data-agent-target="practice.${target}"]`).click();
    const draw = async y => {
      const at = await canvas.boundingBox();
      await page.mouse.move(at.x + 40, at.y + y); await page.mouse.down(); await page.mouse.move(at.x + 200, at.y + y + 20, { steps: 8 }); await page.mouse.up();
    };
    // How much ink is in a band of the board round one line.
    const ink = y => canvas.evaluate((node, y) => { const k = node.height / node.clientHeight; return new Uint32Array(node.getContext('2d').getImageData(0, (y - 10) * k, node.width, 40 * k).data.buffer).filter(Boolean).length; }, y);
    const reply = async (kind, json) => { while (!waiting[kind]) await page.waitForTimeout(20); waiting[kind](json); delete waiting[kind]; await page.waitForTimeout(500); };
    const asked = async kind => { while (!waiting[kind]) await page.waitForTimeout(20); };
    const type = async text => { await tap('tool.type'); await box.fill(text); };
    const renew = async () => { await tap('generate'); await page.getByRole('heading', { name: 'New question 1' }).waitFor(); await page.waitForTimeout(300); };
    await run({ page, box, tap, draw, ink, reply, asked, type, renew });
    expect(!errors.length, errors.join(' | '));
    console.log(`ok   ${name}`);
  } catch (error) { failed += 1; console.log(`FAIL ${name}\n     ${error.message.split('\n')[0]}`); }
  await context.close();
}

const CASES = {
  'Tidy, then a new set: the old handwriting stays out of it': async ({ box, tap, draw, ink, reply, asked, renew }) => {
    await tap('tool.draw'); await draw(60); await tap('tidy'); await asked('recognize');
    await renew(); await tap('tool.draw'); await draw(160);
    await reply('recognize', { text: 'old handwriting' });
    expect(await box.inputValue() === '', `the new problem holds "${await box.inputValue()}"`);
    expect(await ink(160) > 100, 'what was drawn on the new set is still there');
  },
  'Tidy, then another problem: its board stays, and the text goes where it was written': async ({ page, box, tap, draw, ink, reply, asked }) => {
    await tap('tool.draw'); await draw(60); await tap('tidy'); await asked('recognize');
    await tap('next'); await page.waitForTimeout(200); await draw(160);
    await reply('recognize', { text: 'first problem' });
    expect(await ink(160) > 100, 'the drawing on the second problem is gone');
    expect(!(await page.locator('[data-agent-target="practice.undo"]').isDisabled()), 'and Undo with it');
    expect(await page.locator('[data-agent-target="practice.tool.draw"]').getAttribute('aria-pressed') === 'true', 'the tool changed under them');
    await tap('prev'); await page.waitForTimeout(300);
    expect(await box.inputValue() === 'first problem' && await ink(60) === 0, `the first problem: "${await box.inputValue()}", ink ${await ink(60)}`);
    await tap('next'); await page.waitForTimeout(300);
    expect(await ink(160) > 100, 'and the second one again');
  },
  'Tidy, then more drawing on the same problem: the new lines stay': async ({ page, box, tap, draw, ink, reply, asked }) => {
    await tap('tool.draw'); await draw(60); await tap('tidy'); await asked('recognize');
    await draw(160);
    await reply('recognize', { text: 'first lines' });
    expect(await box.inputValue() === 'first lines', 'the text is in the box');
    expect(await ink(60) === 0 && await ink(160) > 100, `read lines go, new ones stay: ${await ink(60)}, ${await ink(160)}`);
    await tap('next'); await tap('prev'); await page.waitForTimeout(300);
    expect(await ink(160) > 100, 'also after leaving the problem and coming back');
  },
  'Tidy, then Undo and a new line: the new line stays': async ({ tap, draw, ink, reply, asked }) => {
    await tap('tool.draw'); await draw(60); await tap('tidy'); await asked('recognize');
    await tap('undo'); await draw(160);
    await reply('recognize', { text: 'first lines' });
    expect(await ink(60) === 0 && await ink(160) > 100, `ink ${await ink(60)}, ${await ink(160)}`);
  },
  'Tidy comes back in the middle of a line: the whole line stays': async ({ page, tap, draw, ink, reply, asked }) => {
    await tap('tool.draw'); await draw(60); await tap('tidy'); await asked('recognize');
    await draw(160); const whole = await ink(160); await tap('undo');
    const at = await page.locator('.practice-board > canvas').boundingBox();
    await page.mouse.move(at.x + 40, at.y + 160); await page.mouse.down(); await page.mouse.move(at.x + 160, at.y + 175, { steps: 6 });
    await reply('recognize', { text: 'first lines' });
    await page.mouse.move(at.x + 200, at.y + 180, { steps: 2 }); await page.mouse.up();
    expect(await ink(160) > whole * 0.9, `ink ${await ink(160)} of ${whole}`);
  },
  'Tidy, then more drawing, away and back: nothing drawn is lost': async ({ page, box, tap, draw, ink, reply, asked }) => {
    await tap('tool.draw'); await draw(60); await tap('tidy'); await asked('recognize');
    await draw(160); await tap('next'); await tap('prev'); await page.waitForTimeout(300); await draw(260);
    await reply('recognize', { text: 'first lines' });
    expect(await box.inputValue() === 'first lines' && await ink(160) > 100 && await ink(260) > 100, `ink ${await ink(160)}, ${await ink(260)}`);
  },
  'Tidy, away and back: the text takes the place of the drawing': async ({ page, box, tap, draw, ink, reply, asked }) => {
    await tap('tool.draw'); await draw(60); await tap('tidy'); await asked('recognize');
    await tap('next'); await tap('prev'); await page.waitForTimeout(300);
    await reply('recognize', { text: 'first lines' });
    expect(await box.inputValue() === 'first lines' && await ink(60) === 0, `ink ${await ink(60)}`);
  },
  'Tidy with nothing in between: the text takes the place of the drawing': async ({ page, box, tap, draw, ink, reply }) => {
    await tap('tool.draw'); await draw(60); await tap('tidy');
    await reply('recognize', { text: 'plain' });
    expect(await box.inputValue() === 'plain' && await ink(60) === 0, 'text in, drawing out');
    expect(await page.locator('[data-agent-target="practice.tool.type"]').getAttribute('aria-pressed') === 'true', 'ready to type');
  },
  'Check, then a new set: no grade and no answer on it': async ({ page, tap, type, reply, asked, renew }) => {
    await type('my old answer'); await tap('check'); await asked('grade');
    await renew();
    await reply('grade', { correct: false, explanation: 'Old explanation.' });
    const text = await page.locator('main').innerText();
    expect(!text.includes('Old explanation'), 'the old grade is on the new problem');
    expect(!text.includes('New answer'), 'the new problem gave its answer away');
  },
  'Check, then another problem: the grade waits on its own problem': async ({ page, tap, type, reply, asked }) => {
    await type('my answer'); await tap('check'); await asked('grade');
    await tap('next'); await reply('grade', { correct: true, explanation: 'First is right.' });
    expect(!(await page.locator('main').innerText()).includes('First is right'), 'it is on the wrong problem');
    await tap('prev'); await page.getByText('First is right.').waitFor({ timeout: 3000 });
  },
  'Check, then another problem, and nobody could grade or screen it: the 988 line shows there, beside its own grade, and on the problem it is for': async ({ page, tap, type, reply, asked }) => {
    await page.context().route(/:8000\/tutor\/crisis-screen$/, route => route.abort('failed'));
    const main = () => page.locator('main').innerText();
    await tap('next'); await type('second'); await tap('check'); await reply('grade', { correct: true, explanation: 'Second is right.' });
    await tap('prev'); await type('an answer'); await tap('check'); await asked('grade');
    await tap('next'); await reply('grade', { detail: 'down' });
    expect(CRISIS.test(await main()), 'no 988 line on the problem in view');
    expect((await main()).includes('Second is right'), 'and its own grade is gone');
    const bar = await page.locator('.guide-dock').first().boundingBox().catch(() => null);
    const line = await page.locator('.practice-evaluation.ungraded').boundingBox();
    expect(line.y >= 0 && line.y + line.height <= (bar ? bar.y : page.viewportSize().height) + 1, `the line is at ${line.y}, the bar at ${bar?.y}`);
    await tap('prev'); await page.waitForTimeout(300);
    expect(CRISIS.test(await main()), 'nor on the problem it is for');
    await tap('next'); await tap('next'); await page.waitForTimeout(300);
    expect(!CRISIS.test(await main()), 'it followed them to a third problem');
  },
  'Check, then another problem, and nobody could grade it, but it was screened: nothing there': async ({ page, tap, type, reply, asked }) => {
    await page.context().route(/:8000\/tutor\/crisis-screen$/, route => route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { crisis: false } }));
    await type('an answer'); await tap('check'); await asked('grade');
    await tap('next'); await reply('grade', { detail: 'down' });
    expect(!(await page.locator('main').innerText()).includes('down') && !await page.locator('.practice-evaluation').count(), 'a message on the wrong problem');
    await tap('prev'); await page.locator('.practice-evaluation.ungraded').waitFor({ timeout: 3000 });
  },
  'Check, then another problem: a 988 reply shows there': async ({ page, tap, type, reply, asked }) => {
    await type('an answer'); await tap('check'); await asked('grade');
    await tap('next'); await reply('grade', { crisis: true, reply: "I'm really glad you told me. Please call or text 988." });
    expect(CRISIS.test(await page.locator('body').innerText()), 'the reply is not on the page');
  },
  'Check, then a new set: a 988 reply still shows': async ({ page, tap, type, reply, asked, renew }) => {
    await type('an answer'); await tap('check'); await asked('grade');
    await renew();
    await reply('grade', { crisis: true, reply: "I'm really glad you told me. Please call or text 988." });
    expect(CRISIS.test(await page.locator('body').innerText()), 'the reply is not on the page');
  },
  'Check, then a new set, and nobody could grade or screen it: the 988 line still shows, and no grade': async ({ page, tap, type, reply, asked, renew }) => {
    await page.context().route(/:8000\/tutor\/crisis-screen$/, route => route.abort('failed'));
    await tap('next'); await tap('next'); // the new set opens on problem 1
    await type('an answer'); await tap('check'); await asked('grade');
    await renew();
    await reply('grade', { detail: 'down' });
    const text = await page.locator('main').innerText();
    expect(CRISIS.test(text) && !text.includes('Not quite'), text.slice(-200));
  },
  'Check, then a new set, and nobody could grade it, but it was screened: nothing on the new problem': async ({ page, tap, type, reply, asked, renew }) => {
    await page.context().route(/:8000\/tutor\/crisis-screen$/, route => route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { crisis: false } }));
    await type('an answer'); await tap('check'); await asked('grade');
    await renew();
    await reply('grade', { detail: 'down' });
    const text = await page.locator('main').innerText();
    expect(!CRISIS.test(text) && !text.includes('Not quite') && !text.includes('down'), text.slice(-200));
  },
};

(async () => {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  await Promise.all(Object.entries(CASES).map(([name, run]) => check(browser, name, run)));
  await browser.close();
  console.log(`${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(error => { console.error(error); process.exit(1); });
