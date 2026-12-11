// L1 (Jude 2026-12-10): a long paste in the composer, and what a failed send says. Real browser, local dev server, mock API:
//   npm run dev --prefix web -- -p 3141
//   BASE=http://localhost:3141 node tests/qa/long-paste-check.cjs   (SHOTS=dir saves screenshots)
// On /home, the chat-first shell, light and dark, 1440 and 390:
//   - a 2,400-character paste (the one that showed "Something went wrong") goes in the box and sends;
//   - a paste over 20,000 characters becomes a removable "Pasted text" chip read through POST /extract-file-text (as a .txt),
//     the box stays empty, and the message typed beside it sends with the pasted text as its material; a second one is
//     "Pasted text 2"; the chip can be removed;
//   - typing over 20,000 says so and sends nothing;
//   - a 422 (too long), 413, 429, 402, 500, 502, 504 and a dropped connection each show their own words, never the generic one.
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3141';
const SHOTS = process.env.SHOTS || '';
const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };
async function check(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 4).join(' | ').slice(0, 700)}`); }
}

// What /chat answers next: a failure to show, or '' for the mock's normal reply.
const API_FAILURES = {
  tooLong: { status: 422, json: { detail: [{ loc: ['body', 'question'], msg: 'That message is too long: the limit is 20,000 characters. Attach it as a file instead.', type: 'string_too_long' }] }, say: /too long.*20,000 characters.*Attach it as a file instead/s },
  otherField: { status: 422, json: { detail: [{ loc: ['body', 'mode'], msg: 'bad', type: 'value_error' }] }, say: /couldn't read that message/ },
  contextFull: { status: 413, json: { detail: 'context_window_full' }, say: /Start a new chat/ },
  bodyTooLarge: { status: 413, json: { detail: 'That upload is too large.' }, say: /Attach it as a file instead/ },
  rate: { status: 429, json: { error: 'Rate limit exceeded: 30 per 1 minute' }, say: /too quickly/ },
  cap: { status: 402, json: { detail: { code: 'limit_reached', feature: 'tutor', message: "You've used all 10 Tutor questions on the Free plan this month." } }, say: /used all 10 Tutor questions/ },
  server: { status: 500, json: { detail: 'Internal Server Error' }, say: /temporary problem/ },
  ai: { status: 502, json: { detail: "Cordia's AI service had a problem. Please try again." }, say: /AI service had a problem/ },
  slow: { status: 504, json: { detail: 'Cordia took too long to answer. Please try again.' }, say: /took too long/ },
  offline: { abort: true, say: /reach Cordia/ },
};

// 25,000 characters of study text, and 2,400 (the paste from the bug report).
const para = 'Mitochondria make most of the cell\'s ATP through oxidative phosphorylation across the inner membrane. ';
const make = n => (para.repeat(Math.ceil(n / para.length))).slice(0, n);
const LONG = make(25_000);
const SHORT = make(2_400);

// The text of the first file in a multipart body.
const fileText = body => { const part = String(body || '').split(/\r\n\r\n/)[1] || ''; return part.replace(/\r\n--[-\w]+--\s*$/, ''); };

async function session(browser, { width = 1440, height = 900, theme = 'light' } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme });
  const state = createState(true);
  state.statusLines = [];
  state.newShell = true;
  state.extracted = [];
  state.failNext = null;
  await install(context, state);
  // A file the Tutor reads (backend /extract-file-text): its own text back, like a .txt; every request is kept.
  await context.route(/\/extract-file-text$/, route => {
    const data = route.request().postDataBuffer()?.toString() || '';
    const name = (data.match(/filename="([^"]+)"/) || [])[1] || 'file';
    const text = fileText(data);
    state.extracted.push({ name, length: text.length, type: (data.match(/Content-Type: ([^\r\n]+)/) || [])[1] });
    route.fulfill({ json: { text } });
  });
  // Registered after install(), so it is asked first: a failure when one is set, else the mock's own /chat.
  await context.route(/localhost:8000\/chat$/, route => {
    if (!state.failNext) return route.fallback();
    const failure = API_FAILURES[state.failNext];
    state.chatAttempts = (state.chatAttempts || 0) + 1;
    return failure.abort ? route.abort('failed') : route.fulfill({ status: failure.status, json: failure.json });
  });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, look]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('theme', look);
  }, [TOKEN, USER, theme]);
  return { context, page, state, problems };
}

async function home(page) {
  await page.goto(BASE + '/home');
  await page.waitForSelector('.chat-home .composer-box');
  await page.waitForTimeout(900);
}

// A paste, as a browser makes it: a ClipboardEvent with text/plain on the focused box (caret at its end).
async function paste(page, text) {
  await page.locator('.composer-box').focus();
  return page.evaluate(value => {
    const box = document.querySelector('.composer-box');
    const data = new DataTransfer();
    data.setData('text/plain', value);
    const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
    box.dispatchEvent(event);
    return { prevented: event.defaultPrevented, value: box.value.length };
  }, text);
}

const chips = page => page.$$eval('.composer-files li', items => items.map(item => item.querySelector('.c-truncate')?.textContent));
const errorText = page => page.$eval('.composer-note.is-error', element => element.textContent).catch(() => '');
const shot = (page, name) => (SHOTS ? page.screenshot({ path: path.join(SHOTS, `${name}.png`) }) : null);

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--headless=new'] });
  for (const [theme, size, width, height] of [['light', 'desktop', 1440, 900], ['dark', 'phone', 390, 844]]) {
    const label = `${theme} ${size}`;

    await check(`${label}: a 2,400-character paste goes in the box and sends`, async () => {
      const { page, context, state, problems } = await session(browser, { width, height, theme });
      await home(page);
      const got = await paste(page, SHORT);
      expect(!got.prevented, 'the box takes it as usual');
      await page.evaluate(text => { const box = document.querySelector('.composer-box'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(box, text); box.dispatchEvent(new Event('input', { bubbles: true })); }, SHORT);
      expect((await chips(page)).length === 0, 'no chip');
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.querySelectorAll('.cordia-tutor-message.ai').length > 0, null, { timeout: 8000 });
      expect(state.chatBodies?.[0]?.question === SHORT, 'the whole 2,400 characters were sent');
      expect(!/something went wrong/i.test(await page.locator('body').innerText()), 'no generic message anywhere');
      await shot(page, `${label}-1-short-paste-sent`);
      expect(problems.length === 0, `page errors ${problems}`);
      await context.close();
    });

    await check(`${label}: a paste over 20,000 characters becomes a "Pasted text" chip and the typed message sends with it`, async () => {
      const { page, context, state, problems } = await session(browser, { width, height, theme });
      await home(page);
      const got = await paste(page, LONG);
      expect(got.prevented && got.value === 0, `the box must stay empty: ${JSON.stringify(got)}`);
      await page.waitForSelector('.composer-files li');
      expect(JSON.stringify(await chips(page)) === '["Pasted text"]', `chips ${JSON.stringify(await chips(page))}`);
      expect(state.extracted.length === 1 && state.extracted[0].name === 'Pasted text.txt' && /^text\/plain/.test(state.extracted[0].type) && state.extracted[0].length === LONG.length,
        `the upload: ${JSON.stringify(state.extracted)}`);
      await shot(page, `${label}-2-chip`);
      await page.fill('.composer-box', 'Quiz me on this');
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.querySelectorAll('.cordia-tutor-message.ai').length > 0, null, { timeout: 8000 });
      const sent = state.chatBodies[0];
      expect(sent.question === 'Quiz me on this', `question: ${sent.question.slice(0, 40)}`);
      expect(sent.content === LONG && sent.context_title === 'Pasted text', `material: ${sent.content.length} characters, title ${sent.context_title}`);
      expect(sent.question.length <= 20_000, 'the message itself is short');
      expect(!/something went wrong/i.test(await page.locator('body').innerText()), 'no generic message');
      await shot(page, `${label}-3-sent-with-chip`);
      expect(problems.length === 0, `page errors ${problems}`);
      await context.close();
    });

    await check(`${label}: typed words stay, a second paste is "Pasted text 2", and a chip can be removed`, async () => {
      const { page, context, problems } = await session(browser, { width, height, theme });
      await home(page);
      await page.fill('.composer-box', 'Here are two readings. ');
      await paste(page, LONG);
      await page.waitForSelector('.composer-files li');
      expect(await page.$eval('.composer-box', box => box.value) === 'Here are two readings. ', 'what was typed is still there');
      await page.locator('.composer-box').focus();
      await paste(page, LONG);
      await page.waitForFunction(() => document.querySelectorAll('.composer-files li').length === 2);
      expect(JSON.stringify(await chips(page)) === '["Pasted text","Pasted text 2"]', `chips ${JSON.stringify(await chips(page))}`);
      await page.click('[aria-label="Remove Pasted text"]');
      expect(JSON.stringify(await chips(page)) === '["Pasted text 2"]', `after removing: ${JSON.stringify(await chips(page))}`);
      await page.click('[aria-label="Remove Pasted text 2"]');
      expect((await chips(page)).length === 0, 'both gone');
      expect(problems.length === 0, `page errors ${problems}`);
      await context.close();
    });

    await check(`${label}: typing over 20,000 characters says so and sends nothing`, async () => {
      const { page, context, state } = await session(browser, { width, height, theme });
      await home(page);
      await page.evaluate(text => { const box = document.querySelector('.composer-box'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(box, text); box.dispatchEvent(new Event('input', { bubbles: true })); }, make(20_001));
      await page.waitForFunction(() => /too long/i.test(document.querySelector('.composer')?.textContent || ''));
      await page.keyboard.press('Enter');
      await page.waitForTimeout(500);
      const said = await page.locator('.composer').innerText();
      expect(/too long \(the limit is 20,000 characters\)\. Attach it as a file instead/.test(said), `the composer says: ${said.slice(-200)}`);
      expect(!state.chatBodies?.length, 'nothing was sent');
      expect(await page.$eval('.composer-box', box => box.value.length) === 20_001, 'the message is still in the box');
      await shot(page, `${label}-4-typed-too-long`);
      await context.close();
    });

    for (const [name, failure] of Object.entries(API_FAILURES)) {
      await check(`${label}: a failed send (${name}) says what happened`, async () => {
        const { page, context, state } = await session(browser, { width, height, theme });
        state.failNext = name;
        await home(page);
        await page.fill('.composer-box', 'Explain the Krebs cycle');
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => /\S/.test(document.querySelector('.composer-note.is-error')?.textContent || ''), null, { timeout: 8000 });
        const said = await errorText(page);
        expect(failure.say.test(said), `the composer says "${said}"`);
        expect(!/something went wrong/i.test(await page.locator('body').innerText()), 'the generic message is not on the page');
        expect(await page.$eval('.composer-box', box => box.value) === 'Explain the Krebs cycle', 'the question is back in the box');
        if (name === 'tooLong') await shot(page, `${label}-5-failed-too-long`);
        await context.close();
      });
    }
  }
  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
