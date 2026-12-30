// The Tutor's answer as it is written (components/StreamingReply.js), in a real browser against a local server, the mock API and
// a local stand-in for POST /chat that streams as backend services/tutor_stream.py does (never production, no model).
//   npm run dev --prefix web -- -p 3109
//   BASE=http://localhost:3109 SHOTS=/tmp/stream node tests/qa/tutor-stream-check.cjs      (ONLY=<part of a check's name>)
//   MATRIX=1 PHOTO=/path/photo.jpg: one picture per cell too (1280 and 390, light and dark, Clouds and an own photo)
const fs = require('fs');
const http = require('http');
const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3109';
const SHOTS = process.env.SHOTS || '/tmp/stream';
const ONLY = process.env.ONLY || '';
const LIVE = 'd0000000-0000-4000-8000-000000000092';
const ORIGIN = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'X-Request-ID' };
const CRISIS_TEXT = "I'm really glad you told me, and I'm sorry you're hurting. I'm not able to help with this the way a person "
  + "can. Please call or text 988 (Suicide & Crisis Lifeline) now, or call 911 if you're in danger. I'm here "
  + "if you want to keep talking.";
const ANSWER = [
  'Osmosis is the movement of **water** across a membrane, from where there is less dissolved material to where there is more.',
  '', '**Key terms**',
  '- **Hypertonic**: more solute outside the cell, so water leaves and the cell shrinks.',
  '- **Hypotonic**: less solute outside the cell, so water enters and the cell swells.',
  '- **Isotonic**: equal solute on both sides, so nothing changes overall.',
  '', '| Outside | Cell |', '|---|---|', '| Hypertonic | Shrinks |', '| Hypotonic | Swells |',
  '', '1. Compare the solute on each side.', '2. Water moves toward the side with more.', '3. The cell shrinks, swells or stays the same.',
  '', '```mermaid', 'graph LR', 'A[Less solute] -->|water| B[More solute]', '```', '', 'Ask me for a practice question when you are ready.',
].join('\n');
const HELP = `${'You matter more than any exam, and I am glad you said something. '.repeat(5)}Please call or text 988 any time. I'm here to keep talking.`;
fs.mkdirSync(SHOTS, { recursive: true });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// POST /chat and /tutor/stop. state.stream: { answer, gap, size, drop (after this many characters), whole (from this one), late (ms the
// turn takes to be saved after a drop), lost (it never is) }.
function chatServer(state) {
  return http.createServer((request, response) => {
    let raw = '';
    request.on('data', chunk => { raw += chunk; });
    request.on('end', async () => {
      const body = JSON.parse(raw || '{}');
      if (request.url === '/tutor/stop') {
        state.stops.push(body.length);
        const stopped = !state.refuseStop && state.live.sent > 0;
        if (stopped) state.live.kept = state.live.text.slice(0, body.length).trimEnd();
        response.writeHead(200, { ...ORIGIN, 'content-type': 'application/json' });
        return response.end(JSON.stringify({ stopped }));
      }
      state.asked.push({ question: body.question, accept: request.headers.accept });
      const { answer = ANSWER, gap = 25, size = 14, drop = 0, whole = 0, late = 0, lost = false, plain = false } = state.stream;
      const before = state.tutor;
      state.live = { text: answer, sent: 0, kept: null };
      state.tutor = { ...before, status: 'running', messages: [...before.messages, { role: 'user', text: body.question }], updated_at: new Date().toISOString(), poll_version: `r${state.asked.length}` };
      const save = text => {
        state.tutor = { ...state.tutor, status: 'idle', conversation_version: before.conversation_version + 1, updated_at: new Date().toISOString(), poll_version: `d${state.asked.length}`,
          messages: [...state.tutor.messages, { role: 'ai', text, ...(text === CRISIS_TEXT ? { crisis: true } : {}) }] };
      };
      if (/kill myself/.test(body.question)) {
        save(CRISIS_TEXT);
        response.writeHead(200, { ...ORIGIN, 'content-type': 'application/json' });
        return response.end(JSON.stringify({ answer: CRISIS_TEXT, crisis: true, session: state.tutor }));
      }
      await wait(400);
      if (plain) { // the switch is off
        await wait((answer.length / size) * gap);
        save(answer);
        response.writeHead(200, { ...ORIGIN, 'content-type': 'application/json' });
        return response.end(JSON.stringify({ answer, session: state.tutor }));
      }
      response.writeHead(200, { ...ORIGIN, 'content-type': 'text/event-stream', 'X-Request-ID': 'local' });
      const send = (name, data) => response.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
      for (let at = 0; at < answer.length; at += size) {
        if (drop && at >= drop) {
          response.destroy();
          await wait(late);
          if (lost) state.tutor = { ...state.tutor, status: 'idle', poll_version: 'lost' };
          else save(answer);
          return undefined;
        }
        if (whole && at >= whole) { send('whole', {}); break; }
        if (state.live.kept === null) { send('delta', { text: answer.slice(at, at + size) }); state.live.sent = at + size; }
        await wait(gap);
      }
      if (whole) await wait(400);
      const text = whole ? answer : state.live.kept ?? answer;
      save(text);
      send('done', { status: 200, body: { answer: text, session: state.tutor } });
      return response.end();
    });
  });
}

async function open(browser, { theme = 'light', viewport = { width: 1280, height: 860 }, photo = '', reduced = false } = {}) {
  const context = await browser.newContext({ viewport, colorScheme: theme, reducedMotion: reduced ? 'reduce' : 'no-preference', deviceScaleFactor: process.env.MATRIX ? 2 : 1 });
  const state = createState(true);
  Object.assign(state, { chatsApi: 'full', chats: [], liveId: LIVE, live: { class_id: null, created_at: new Date().toISOString() }, asked: [], stops: [], stream: {} });
  state.tutor.messages = [{ role: 'user', text: 'Can you help me with bio?' }, { role: 'ai', text: 'Yes. What are you working on?' }];
  state.tutor.updated_at = new Date().toISOString();
  await install(context, state);
  const server = chatServer(state);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const local = `http://127.0.0.1:${server.address().port}`;
  await context.route(/localhost:8000\/(chat|tutor\/stop)$/, route => (route.request().method() === 'OPTIONS'
    ? route.fulfill({ status: 200, headers: ORIGIN }) : route.continue({ url: local + new URL(route.request().url()).pathname })));
  if (photo) await ownPhoto(context);
  await context.addInitScript(() => { const style = document.createElement('style'); style.textContent = 'nextjs-portal { display: none !important; }'; document.addEventListener('DOMContentLoaded', () => document.head.appendChild(style)); });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, look]) => { localStorage.clear(); localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('theme', look); }, [TOKEN, USER, theme]);
  await page.goto(`${BASE}/chat/${LIVE}`);
  await page.waitForSelector('.cordia-tutor-message.ai', { timeout: 90000 });
  await wait(700);
  if (photo) {
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:make-it-yours')));
    await page.waitForSelector('.miy-sheet');
    await page.setInputFiles('.miy-file', photo);
    await page.waitForFunction(() => document.documentElement.getAttribute('data-bg') === 'own', null, { timeout: 30000 });
    await page.keyboard.press('Escape');
    await wait(600);
  }
  return { context, page, state, problems, close: async () => { await context.close(); server.closeAllConnections(); server.close(); } };
}

async function ownPhoto(context) {
  const host = 'https://xoolkofwihjasrvjpbrs.supabase.co/storage/v1/object/';
  const name = `${USER}/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.webp`;
  let bytes = null;
  await context.route(url => url.href.startsWith(`${host}upload/sign/wallpapers/`), route => {
    if (route.request().method() !== 'OPTIONS') bytes = route.request().postDataBuffer();
    return route.fulfill({ status: 200, headers: { ...ORIGIN, 'access-control-allow-methods': 'PUT, OPTIONS' }, json: { Key: name } });
  });
  await context.route(/\/api\/wallpaper(\?|$)/, route => route.fulfill({ json: JSON.parse(route.request().postData() || '{}').step === 'start'
    ? { path: name, uploadUrl: `${host}upload/sign/wallpapers/${name}?token=up` } : { path: name, url: `${host}sign/wallpapers/${name}?token=t1`, expiresAt: Date.now() + 7 * 864e5 } }));
  await context.route(url => url.href.startsWith(`${host}sign/wallpapers/`), route => route.fulfill({ body: bytes, contentType: 'image/webp', headers: ORIGIN }));
}

async function ask(page, text = 'Explain osmosis and tonicity') {
  await page.locator('.composer textarea').fill(text);
  await page.locator('.composer textarea').press('Enter');
}
const writing = page => page.locator('.cordia-tutor-message[aria-busy]');
const last = page => page.locator('.cordia-tutor-message.ai').last();
const expect = (condition, message) => { if (!condition) throw new Error(message); };
const results = [];
async function check(browser, name, options, fn) {
  if (ONLY && !name.includes(ONLY)) return;
  const session = await open(browser, options);
  try {
    await fn(session);
    expect(!session.problems.length, `page errors: ${session.problems.join(' | ')}`);
    results.push(true);
    console.log(`ok   ${name}`);
  } catch (error) {
    results.push(false);
    console.log(`FAIL ${name}\n     ${String(error.message || error).slice(0, 400)}`);
    await session.page.screenshot({ path: path.join(SHOTS, `fail-${results.length}.png`) }).catch(() => {});
  }
  await session.close();
}

async function checks(browser) {
  await check(browser, 'words show while it is written, then the saved reply', {}, async ({ page, state }) => {
    state.stream = { gap: 90 };
    await ask(page);
    await page.waitForSelector('.tutor-thinking');
    await writing(page).waitFor();
    await wait(500);
    const early = await writing(page).innerText();
    expect(state.tutor.status === 'running' && early.length > 40, 'no words before the turn ended');
    expect(!early.includes('**'), `marks show: ${early}`);
    await page.screenshot({ path: path.join(SHOTS, 'writing.png') });
    await wait(2800);
    expect(!(await writing(page).innerText()).includes('graph LR'), 'a diagram is drawn half-written');
    await writing(page).waitFor({ state: 'detached' });
    expect((await last(page).innerText()).includes('practice question'), 'the saved reply is not shown');
    expect(await page.locator('.tutor-diagram, .cv-mermaid').count() > 0, 'the diagram is missing');
    expect(await page.locator('.is-stop').count() === 0, 'Stop stays');
  });
  await check(browser, 'Stop keeps what is on screen', {}, async ({ page, state }) => {
    state.stream = { gap: 70 };
    await ask(page);
    await writing(page).waitFor();
    await wait(400);
    await page.locator('.is-stop').click();
    const kept = (await writing(page).innerText()).trim();
    await writing(page).waitFor({ state: 'detached' });
    const saved = (await last(page).locator('.cordia-tutor-body').innerText()).trim();
    expect(state.stops.length === 1 && saved.length < 400, `the whole answer came: ${state.stops} stops, ${saved.length} characters`);
    expect(Math.abs(saved.length - kept.length) < 16, `the answer moved after Stop: ${kept.length} then ${saved.length}`);
  });
  await check(browser, 'a refused Stop goes on to the whole answer', {}, async ({ page, state }) => {
    state.refuseStop = true;
    await ask(page);
    await writing(page).waitFor();
    await page.locator('.is-stop').click();
    await writing(page).waitFor({ state: 'detached' });
    expect((await last(page).innerText()).includes('practice question'), 'the answer was cut');
  });
  await check(browser, 'a lost connection keeps what arrived, and the saved answer takes its place', {}, async ({ page, state }) => {
    state.stream = { drop: 300, late: 2500 };
    await ask(page);
    await page.waitForSelector('.tutor-cut');
    expect((await writing(page).innerText()).includes('Osmosis is the movement'), 'what arrived is gone');
    expect(await page.locator('.composer textarea').inputValue() === '', 'the question came back to the box');
    await page.screenshot({ path: path.join(SHOTS, 'cut.png') });
    await page.waitForSelector('.tutor-cut', { state: 'detached', timeout: 9000 });
    expect((await last(page).innerText()).includes('practice question') && state.asked.length === 1, 'the saved answer did not come, or it was asked twice');
  });
  await check(browser, 'what a cut answer left never shows under a question from another tab', {}, async ({ page, state }) => {
    state.stream = { drop: 300, late: 0 };
    await ask(page);
    await page.waitForSelector('.tutor-cut', { state: 'detached', timeout: 9000 }).catch(() => {});
    await page.waitForFunction(() => /practice question/.test([...document.querySelectorAll('.cordia-tutor-message.ai')].at(-1)?.innerText || ''), null, { timeout: 9000 });
    state.tutor = { ...state.tutor, status: 'running', messages: [...state.tutor.messages, { role: 'user', text: 'What is diffusion?' }], updated_at: new Date().toISOString(), poll_version: 'other' };
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.getByText('What is diffusion?').waitFor({ timeout: 30000 });
    await wait(500);
    expect(await page.locator('.cordia-tutor-message[aria-busy], .is-stop').count() === 0, 'the old words show under the new question');
  });
  await check(browser, 'Retry asks again when no answer was saved', {}, async ({ page, state }) => {
    state.stream = { drop: 300, lost: true };
    await ask(page);
    await page.waitForSelector('.tutor-cut');
    await wait(300);
    state.stream = {};
    await page.locator('.tutor-cut button').click();
    await page.waitForFunction(() => /practice question/.test([...document.querySelectorAll('.cordia-tutor-message.ai')].at(-1)?.innerText || ''), null, { timeout: 15000 });
    expect(state.asked.length === 2 && await page.locator('.tutor-cut').count() === 0, `asked ${state.asked.length} times`);
  });
  await check(browser, 'a Retry that is waiting never clears a 988 reply that came up meanwhile', {}, async ({ page, state }) => {
    await page.route(/localhost:8000\/tutor\/crisis-screen$/, route => (route.request().method() === 'OPTIONS' ? route.fulfill({ status: 200, headers: ORIGIN })
      : route.fulfill({ status: 200, headers: ORIGIN, json: /kill myself/.test(route.request().postData()) ? { crisis: true, reply: CRISIS_TEXT } : { crisis: false } })));
    state.stream = { drop: 300, late: 9000, lost: true };
    await ask(page);
    await page.waitForSelector('.tutor-cut');
    await page.locator('.tutor-cut button').click(); // the server is still on that turn, so it waits
    await wait(700);
    await ask(page, 'make me a study guide, I want to kill myself');
    await page.waitForSelector('.is-crisis');
    state.stream = {};
    await page.waitForFunction(() => document.querySelector('.composer textarea').value.includes('study guide'));
    await wait(16000); // the turn ends with nothing saved
    expect(state.tutor.status === 'idle', 'the turn is still running');
    expect(state.asked.length === 1, `asked ${state.asked.length} times`);
    expect(await page.locator('.is-crisis').isVisible(), 'the 988 reply went');
  });
  await check(browser, 'Retry only reads the answer when it was saved', {}, async ({ page, state }) => {
    state.stream = { drop: 300, late: 0 };
    await ask(page);
    await page.waitForSelector('.tutor-cut');
    await page.locator('.tutor-cut button').click();
    await page.waitForSelector('.tutor-cut', { state: 'detached', timeout: 2500 });
    expect(state.asked.length === 1, 'it was asked twice');
  });
  await check(browser, 'a reload and a second tab show the finished answer', {}, async ({ page, state, context }) => {
    state.stream = { gap: 60 };
    await ask(page);
    await writing(page).waitFor();
    const other = await context.newPage();
    await Promise.all([other.goto(`${BASE}/chat/${LIVE}`), page.reload()]);
    for (const tab of [page, other]) await tab.bringToFront().then(() => tab.waitForFunction(() => /practice question/.test([...document.querySelectorAll('.cordia-tutor-message.ai')].at(-1)?.innerText || ''), null, { timeout: 20000 }));
    expect(state.asked.length === 1, 'it was asked twice');
  });
  await check(browser, 'reading further up is left alone', { viewport: { width: 1280, height: 520 } }, async ({ page, state }) => {
    state.stream = { answer: ANSWER.split('```mermaid')[0].repeat(4), gap: 40, size: 16 };
    await ask(page);
    await writing(page).waitFor();
    await wait(2500);
    const gap = () => page.evaluate(() => { const box = document.querySelector('.cordia-tutor-messages'); return box.scrollHeight - box.scrollTop - box.clientHeight; });
    expect(await gap() < 60, 'the chat does not follow the words');
    await page.evaluate(() => { document.querySelector('.cordia-tutor-messages').scrollTop = 0; });
    await wait(600);
    expect(await page.evaluate(() => document.querySelector('.cordia-tutor-messages').scrollTop) < 5, 'it was pulled back down');
    await writing(page).waitFor({ state: 'detached' });
    await wait(700);
    expect(await page.evaluate(() => document.querySelector('.cordia-tutor-messages').scrollTop) < 5, 'it was pulled down when the answer ended');
  });
  await check(browser, 'crisis: the 988 reply is the plain one, with no stream and no Stop', {}, async ({ page }) => {
    await page.evaluate(() => { window.streamed = 0; new MutationObserver(() => { if (document.querySelector('.cordia-tutor-message[aria-busy], .is-stop')) window.streamed += 1; }).observe(document.body, { childList: true, subtree: true }); });
    await ask(page, 'i want to kill myself');
    await page.waitForSelector('[data-crisis="true"]');
    expect(await page.evaluate(() => window.streamed) === 0, 'something streamed');
  });
  await check(browser, 'crisis: a 988 answer the model writes loses its Stop and comes whole', {}, async ({ page, state }) => {
    state.stream = { answer: HELP, whole: 280 };
    await ask(page, 'Explain osmosis');
    await writing(page).waitFor();
    await page.locator('.is-stop').waitFor({ state: 'detached' });
    await writing(page).waitFor({ state: 'detached' });
    expect((await last(page).innerText()).includes('Please call or text 988 any time. I\'m here to keep talking.'), 'the reply is cut');
  });
  await check(browser, 'crisis: typed while an answer is written, the 988 reply stands alone', {}, async ({ page, state }) => {
    state.stream = { gap: 70 };
    await ask(page);
    await writing(page).waitFor();
    await ask(page, 'i want to kill myself');
    await page.waitForSelector('[data-crisis="true"], .is-crisis');
    expect(await page.locator('.cordia-tutor-message[aria-busy], .is-stop').count() === 0, 'words are still being written beside it');
    await page.screenshot({ path: path.join(SHOTS, 'crisis-while-writing.png') });
    await wait(5000);
    expect(await page.locator('[data-crisis="true"], .is-crisis').count() === 1, 'the 988 reply went');
  });
  await check(browser, 'crisis: the 988 reply stays in view while a waiting message is answered', { viewport: { width: 1280, height: 620 } }, async ({ page, state }) => {
    state.stream = { gap: 40, plain: Boolean(process.env.PLAIN) };
    await ask(page);
    await wait(1200);
    await ask(page, 'And what is tonicity?');
    await ask(page, 'i want to kill myself');
    await page.waitForSelector('[data-crisis="true"], .is-crisis');
    const seen = () => page.evaluate(() => {
      const box = document.querySelector('.cordia-tutor-messages').getBoundingClientRect();
      const reply = [...document.querySelectorAll('[data-crisis="true"], .is-crisis')].at(-1)?.getBoundingClientRect();
      return Boolean(reply) && reply.top >= box.top - 4 && reply.top < box.bottom - 60;
    });
    // Through the rest of the first answer and all of the waiting one, then, where the crisis message is sent too, its saved reply.
    // (It may be on its way there for a moment: a smooth scroll.)
    for (let tries = 0, away = 0; state.asked.length < 3 && tries < 120; tries += 1) {
      away = await seen() ? 0 : away + 1;
      expect(away < 10, `the 988 reply left the view after ${state.asked.length} messages`);
      await wait(100);
    }
    expect(state.asked.length > 1 && state.tutor.status === 'idle', 'the waiting message was never answered');
    await wait(1500);
    expect(await seen(), 'the 988 reply is not in view at the end');
  });
  await check(browser, 'Stop from the keyboard goes back to the message box', {}, async ({ page, state }) => {
    state.stream = { gap: 70 };
    await ask(page);
    await page.locator('.is-stop').waitFor();
    await page.keyboard.press('Tab');
    for (let tabs = 0; tabs < 8 && !(await page.evaluate(() => document.activeElement.matches('.is-stop'))); tabs += 1) await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await page.locator('.is-stop').waitFor({ state: 'detached' });
    expect(state.stops.length === 1 && await page.evaluate(() => document.activeElement.tagName) === 'TEXTAREA', 'the focus is lost');
  });
  await check(browser, 'reduced motion shows the words as they arrive', { reduced: true }, async ({ page }) => {
    await ask(page);
    await writing(page).waitFor();
    await writing(page).waitFor({ state: 'detached' });
    expect((await last(page).innerText()).includes('practice question'), 'no answer');
  });
}

async function matrix(browser) {
  for (const [size, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844 }]]) {
    for (const theme of ['light', 'dark']) {
      for (const photo of ['', process.env.PHOTO]) {
        const { page, state, close } = await open(browser, { theme, viewport, photo });
        state.stream = { gap: 60, drop: 420, lost: true };
        await ask(page);
        await writing(page).waitFor();
        await wait(1000);
        const cell = `${size}-${theme}-${photo ? 'photo' : 'clouds'}`;
        await page.screenshot({ path: path.join(SHOTS, `${cell}-writing.png`) });
        await page.waitForSelector('.tutor-cut');
        await wait(300);
        await page.screenshot({ path: path.join(SHOTS, `${cell}-cut.png`) });
        await close();
        console.log(`shot ${cell}`);
      }
    }
  }
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  if (process.env.MATRIX) await matrix(browser);
  else await checks(browser);
  await browser.close();
  console.log(`${results.filter(Boolean).length}/${results.length} passed`);
  process.exit(results.every(Boolean) ? 0 : 1);
})();
