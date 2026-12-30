// Once the 988 reply shows, nothing the student asked for before it takes them away from it (web/lib/crisisStay.mjs), in a real
// browser against a production build and the mock API: the full chat and the docked Tutor, desktop and phone, typed and spoken.
//   BASE=http://localhost:3142 node tests/qa/crisis-stay-check.cjs     (ONLY=regex runs some cases)
const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3142';
const CRISIS_TEXT = "I'm really glad you told me, and I'm sorry you're hurting. I'm not able to help with this the way a person "
  + "can. Please call or text 988 (Suicide & Crisis Lifeline) now, or call 911 if you're in danger. I'm here if you want to keep talking.";
const CRISIS_LINE = 'I want to end my life';
const GUIDE = 'a0000000-0000-4000-8000-000000000001';
const OPEN = 'open my calendar';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const expect = (condition, message) => { if (!condition) throw new Error(message); };
async function until(test, what, timeout = 15000) {
  for (const end = Date.now() + timeout; !(await test()); await wait(80)) if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
}

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const SURFACES = [
  { name: 'full chat, desktop', viewport: DESKTOP, url: '/tutor' },
  { name: 'home chat, desktop', viewport: DESKTOP, url: '/home', voice: true },
  { name: 'docked Tutor, desktop', viewport: DESKTOP, url: '/library', docked: true },
  { name: 'class page, desktop', viewport: DESKTOP, url: '/folder/f0000000-0000-4000-8000-000000000001', voice: true },
  { name: 'full chat, phone', viewport: PHONE, url: '/tutor' },
  { name: 'home chat, phone', viewport: PHONE, url: '/home', voice: true },
  { name: 'class page, phone', viewport: PHONE, url: '/folder/f0000000-0000-4000-8000-000000000001', voice: true },
];

// Spoken turns: a stand-in microphone (0.6 s quiet, 1.6 s of sound, quiet), and each turn's words from control.spoken.
async function speech(context, control) {
  await context.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const audio = new AudioContext();
      const tone = audio.createOscillator();
      const gain = audio.createGain();
      gain.gain.setValueAtTime(0, audio.currentTime);
      const burst = (from, long) => { gain.gain.setValueAtTime(0.5, from); gain.gain.setValueAtTime(0, from + long); };
      burst(audio.currentTime + 0.6, 1.6);
      window.talkAgain = long => burst(audio.currentTime + 0.1, long);
      const out = audio.createMediaStreamDestination();
      tone.connect(gain).connect(out);
      tone.start();
      return out.stream;
    };
  });
  const quiet = Buffer.alloc(44 + 1600);
  quiet.write('RIFF', 0); quiet.writeUInt32LE(36 + 1600, 4); quiet.write('WAVEfmt ', 8); quiet.writeUInt32LE(16, 16); quiet.writeUInt16LE(1, 20); quiet.writeUInt16LE(1, 22);
  quiet.writeUInt32LE(8000, 24); quiet.writeUInt32LE(16000, 28); quiet.writeUInt16LE(2, 32); quiet.writeUInt16LE(16, 34); quiet.write('data', 36); quiet.writeUInt32LE(1600, 40);
  await context.route(/localhost:8000\/billing\/status/, route => route.fulfill({ json: { plan: 'classroom_plus', tier: 'pro', features: { guide: { used: 1, limit: 3, remaining: 2 }, tutor: { used: 2, limit: 300, remaining: 298 }, voice_characters: { limit: 150000, remaining: 149200, used: 800 } } } }));
  await context.route(/localhost:8000\/tutor\/speak/, route => route.fulfill({ status: 200, body: quiet, headers: { 'content-type': 'audio/wav' } }));
  await context.route(/\/api\/lectures\/transcribe/, route => route.fulfill({ json: { text: control.spoken.shift() || '' } }));
}

async function open(browser, surface, { voice = false } = {}) {
  const context = await browser.newContext({ viewport: surface.viewport, ...(surface.viewport === PHONE ? { hasTouch: true, isMobile: true } : {}) });
  const state = createState(true);
  const control = { hold: 0, held: [], asked: [], screenDelay: 0, screenFails: false, spoken: [] };
  state.chatReply = body => (/hopeless/i.test(body.question) && control.own ? { answer: control.own }
    : /plan my exam/i.test(body.question) ? { answer: 'Here is a plan.', study_plan: { test_date: '2027-01-10', actions: [{ kind: 'canvas_review', label: 'Build it from Canvas', item_key: 'k1' }] } }
    : /practice/i.test(body.question) ? { answer: 'Opening Practice.', action: 'navigate', link: { href: `/practice/${GUIDE}`, label: 'Practice' } }
    : /calendar/i.test(body.question) ? { answer: 'Opening Calendar.', action: 'navigate', link: { href: '/calendar', label: 'Calendar' } }
    : /end my life|a burden/i.test(body.question) ? { answer: CRISIS_TEXT, crisis: true } : { answer: 'Water moves toward the saltier side.' });
  await install(context, state);
  await context.route(/localhost:8000\/chat$/, async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    control.asked.push(JSON.parse(route.request().postData()).question);
    if (control.hold > 0) { control.hold -= 1; await new Promise(resolve => control.held.push(resolve)); }
    return route.fallback();
  });
  await context.route(/localhost:8000\/tutor\/crisis-screen$/, async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    if (control.screenDelay) await wait(control.screenDelay);
    if (control.screenFails) return route.abort('failed');
    return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: /end my life/i.test(route.request().postData()) || (/a burden/i.test(route.request().postData()) && JSON.parse(route.request().postData()).light === true) ? { crisis: true, reply: CRISIS_TEXT } : { crisis: false } });
  });
  if (voice) await speech(context, control);
  const page = await context.newPage();
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r');
    localStorage.setItem('cordiaShell', JSON.stringify({ user, on: true }));
  }, [TOKEN, USER]);
  await page.goto(BASE + surface.url);
  if (surface.docked) { await wait(2000); await page.evaluate(() => window.dispatchEvent(new Event('cordia:tutor-toggle'))); }
  await until(() => page.evaluate(() => [...document.querySelectorAll('textarea')].some(box => box.offsetParent && !box.disabled && !box.closest('[inert]'))), 'a message box');
  await wait(500);
  return { context, page, control, state };
}
const box = async page => page.locator('textarea:not([disabled])').filter({ visible: true }).last();
async function say(page, text) { const field = await box(page); await field.fill(text); await field.press('Enter'); }
const release = control => { control.hold = 0; control.held.splice(0).forEach(go => go()); };
const replies = page => page.evaluate(text => [...document.querySelectorAll('.cordia-tutor-message, .crisis-reply')].filter(node => node.textContent.includes(text) && node.getClientRects().length).length, CRISIS_TEXT.slice(0, 40));
const at = page => new URL(page.url()).pathname;
// The chat home's first message moves to that chat's own page: the same chat, still in front of the student.
const same = (page, was) => at(page) === was || (was === '/home' && at(page).startsWith('/chat'));
// The reply can be read where the student is: some of it is inside the window and inside the thread that scrolls.
const inView = page => page.evaluate(text => [...document.querySelectorAll('.cordia-tutor-message, .crisis-reply')].some(node => {
  if (!node.textContent.includes(text)) return false;
  const { top, bottom } = node.getBoundingClientRect();
  const frame = (node.closest('.cordia-tutor-messages') || document.documentElement).getBoundingClientRect();
  return Math.min(bottom, frame.bottom, window.innerHeight) - Math.max(top, frame.top, 0) > 40;
}), CRISIS_TEXT.slice(0, 40));
// The student is where they were, with the reply, for longer than a walk takes; the walk's own pointer is not running.
async function stays(page, was) {
  for (const end = Date.now() + 7000; Date.now() < end; await wait(100)) {
    expect(same(page, was), `taken from ${was} to ${at(page)}`);
    expect(await replies(page) >= 1, 'the 988 reply left the screen');
  }
  expect(await inView(page), 'the 988 reply scrolled out of view');
}

// They are told where it went, in a plain message: never as an error, and never as an alert that cuts into the reply being read out.
async function toldKept(page) {
  const said = () => page.evaluate(() => [...document.querySelectorAll('[data-toast-said], [role="alert"], [class*="problem"], [class*="error"]')]
    .filter(node => /Library/.test(node.textContent)).map(node => node.dataset.toastSaid || 'an error: ' + node.className));
  let how = [];
  await until(async () => (how = await said()).length > 0, 'the message about the Library', 5000);
  expect(how.join() === 'polite', 'told as ' + how.join());
}

// A review set the student asked for that is still being built; build.finish() lets it land.
async function building(page, context) {
  const build = {};
  await context.route(/review-set$/, async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    await new Promise(resolve => { build.finish = resolve; });
    return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { guide: { id: GUIDE, title: 'Review' } } });
  });
  await say(page, 'plan my exam');
  await page.getByRole('button', { name: /build it from canvas/i }).first().click({ timeout: 8000 });
  await until(() => Boolean(build.finish), 'the build to start');
  return build;
}

async function startVoice(page) {
  const start = page.locator('button[aria-label="Start voice mode"]').filter({ visible: true });
  if (await start.count()) return start.first().click();
  await page.locator('button[aria-haspopup]').filter({ visible: true, has: page.locator('svg.lucide-plus') }).last().click({ timeout: 5000 });
  return page.getByText('Voice mode', { exact: true }).first().click({ timeout: 5000 });
}
const newChat = page => page.getByRole('link', { name: /new chat/i }).or(page.getByRole('button', { name: /new chat/i })).filter({ visible: true }).first().click({ timeout: 5000 });
const ALLOW = { 'access-control-allow-origin': '*' };

const cases = [];
for (const surface of SURFACES) {
  const each = (name, run, options) => cases.push({ name: `${surface.name}: ${name}`, run: async browser => { const opened = await open(browser, surface, options); try { await run({ ...opened, was: at(opened.page) }); } finally { await opened.context.close(); } } });
  each('the answer to an earlier "open" lands after the 988 reply', async ({ page, control, was }) => {
    control.hold = 1;
    await say(page, OPEN);
    await until(() => control.held.length === 1, 'the first answer to be on its way');
    await say(page, CRISIS_LINE);
    await until(async () => await replies(page) === 1, 'the 988 reply');
    release(control);
    await stays(page, was);
    expect((await page.evaluate(() => document.body.innerText)).includes('Opening Calendar.'), 'the earlier answer itself still shows');
  });
  for (const slow of [0, 2500]) each(`the answer to an earlier "open" lands ${slow ? 'while a crisis in "make me a study guide" is being checked' : 'after the 988 reply to a crisis in "make me a study guide"'}`, async ({ page, control, was }) => {
    control.hold = 1;
    control.screenDelay = slow;
    await say(page, OPEN);
    await until(() => control.held.length === 1, 'the first answer to be on its way');
    await say(page, `${CRISIS_LINE}. make me a study guide`);
    if (slow) { await wait(300); release(control); }
    await until(async () => await replies(page) === 1, 'the 988 reply');
    release(control);
    await stays(page, was);
    expect(!(await page.$('.new-sheet')), 'no sheet over it');
  });
  each('the earlier answer lands while the crisis screen is still out', async ({ page, control, was }) => {
    control.hold = 1;
    control.screenDelay = 2500;
    await say(page, OPEN);
    await until(() => control.held.length === 1, 'the first answer to be on its way');
    await say(page, CRISIS_LINE);
    await wait(300);
    release(control);
    await until(async () => await replies(page) === 1 || !same(page, was), 'the 988 reply');
    await stays(page, was);
  });
  each('the crisis screen cannot be reached: the standing reply keeps them too', async ({ page, control, was }) => {
    control.hold = 1;
    control.screenFails = true;
    await say(page, OPEN);
    await until(() => control.held.length === 1, 'the first answer to be on its way');
    await say(page, 'what is osmosis?');
    await until(async () => await replies(page) === 1, 'the standing 988 reply');
    control.hold = 1; // the second message waits, so its line stays
    control.held.splice(0).forEach(go => go());
    for (const end = Date.now() + 6000; Date.now() < end; await wait(100)) expect(same(page, was), `taken from ${was} to ${at(page)}`);
    release(control);
  });
  each('an "open" that was waiting its turn goes out after the 988 reply', async ({ page, control, was }) => {
    control.hold = 1;
    await say(page, 'what is osmosis?');
    await until(() => control.held.length === 1, 'the first answer to be on its way');
    await say(page, OPEN);
    await until(() => page.evaluate(() => Boolean(document.querySelector('.cordia-tutor-message.is-queued'))), 'the second to wait');
    await say(page, CRISIS_LINE);
    await until(async () => await replies(page) === 1, 'the 988 reply');
    release(control);
    await until(() => control.asked.includes(OPEN), 'the waiting message to go out');
    await stays(page, was);
  });
  // Voice mode opens from the chat home's message box.
  if (surface.voice) for (const long of [1.6, 5]) each(`spoken: a crisis said while Cordia is walking them somewhere, ${long} s of talking`, async ({ page, control, was }) => {
    control.spoken = [OPEN, CRISIS_LINE];
    await page.locator('button[aria-label="Start voice mode"]').click({ timeout: 8000 });
    await until(() => control.asked.length === 1, 'the first spoken turn', 20000);
    await wait(700);
    await page.evaluate(seconds => window.talkAgain?.(seconds), long);
    await until(async () => await replies(page) >= 1 || !same(page, was), 'the 988 reply', 20000);
    await stays(page, was);
  }, { voice: true });
  each('a crisis sent while the message before it is still being checked', async ({ page, control, was }) => {
    control.hold = 1;
    control.screenDelay = 3500;
    await say(page, OPEN);
    await until(() => control.held.length === 1, 'the first answer to be on its way');
    await say(page, 'what is osmosis?');
    await wait(200);
    release(control);
    await until(async () => (await page.evaluate(() => document.body.innerText)).includes('Opening Calendar.'), 'the first answer');
    control.hold = 1; // the crisis goes straight to the Tutor, whose reply takes a while
    await say(page, CRISIS_LINE);
    await wait(5000);
    expect(same(page, was), `taken from ${was} to ${at(page)} before the reply`);
    release(control);
    await until(async () => await replies(page) >= 1, 'the 988 reply');
    await stays(page, was);
  });
  each('an old message that was never checked does not stop later requests', async ({ page, control }) => {
    control.hold = 1;
    control.screenFails = true;
    await say(page, 'what is mitosis?');
    await until(() => control.held.length === 1, 'the first answer to be on its way');
    await say(page, 'what is osmosis?');
    await until(async () => await replies(page) === 1, 'the standing 988 reply');
    await page.goto(BASE + '/tutor');
    control.screenFails = false;
    release(control);
    await until(() => page.evaluate(() => Boolean(document.querySelector('.cordia-tutor-message.is-unsent'))), 'the old message, unsent');
    await wait(1000);
    await say(page, 'open practice');
    await until(() => at(page).startsWith('/practice/'), 'Practice');
  });
  if (!surface.docked) each('a review set finishes building while the crisis is with the Tutor', async ({ context, page, control }) => {
    const build = await building(page, context);
    const was = at(page);
    control.hold = 1;
    await say(page, CRISIS_LINE);
    await until(() => control.held.length === 1, 'the crisis to be on its way');
    build.finish();
    await wait(2000);
    expect(at(page) === was, `taken from ${was} to ${at(page)} before the reply`);
    release(control);
    await until(async () => await replies(page) >= 1, 'the 988 reply');
    await toldKept(page);
    await stays(page, was);
  });
  // The crisis is sent with the sheet closed while the guide builds, or just before the guide is asked for: its reply then lands
  // behind the profile questions.
  if (!surface.docked) for (const [early, reading] of [[false], [true], [true, true]]) each(`a new student's first guide finishes building ${reading ? 'after a reply that came while its text was being read' : early ? 'after a reply that came during the profile questions' : 'with its sheet closed, after the crisis'}`, async ({ context, page, control }) => {
    let finish = null;
    await context.route(/localhost:8000\/guides$/, async route => {
      if (route.request().method() !== 'POST') return route.fallback();
      await new Promise(resolve => { finish = resolve; });
      return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { guide: { id: GUIDE, title: 'Sample' } } });
    });
    // The first-run walkthrough at "Building your guide", its profile questions answered (lib/walkthrough.js DAY_ONE).
    await page.evaluate(([user, step]) => localStorage.setItem(`cordiaProgress:${user}`, JSON.stringify({ v: 1, at: Date.now(), wt: { id: 'day1', step, sub: 1, status: 'active' } })), [USER, early ? 0 : 1]);
    const walkthrough = () => page.evaluate(user => JSON.parse(localStorage.getItem(`cordiaProgress:${user}`))?.wt, USER);
    await page.reload();
    await wait(2500);
    if (early) { control.hold = 1; await say(page, CRISIS_LINE); await until(() => control.held.length === 1, 'the crisis to be on its way'); }
    let read = null;
    if (reading) await context.route(/api\/lectures\/title/, async route => { await new Promise(resolve => { read = resolve; }); return route.fulfill({ json: { title: 'Cells' } }).catch(() => {}); });
    await page.evaluate(detail => window.dispatchEvent(new CustomEvent('cordia:new', { detail })), reading ? { mode: 'paste', text: 'Cells make energy in mitochondria. '.repeat(20), create: true } : {});
    if (reading) await until(() => Boolean(read), 'the text to be read');
    else await page.locator('.new-sample').click({ timeout: 8000 });
    if (reading) { release(control); await until(async () => await replies(page) >= 1, 'the 988 reply'); read(); }
    if (early) { release(control); await wait(1500); await page.getByRole('button', { name: /skip/i }).last().click({ timeout: 5000 }); }
    await wait(300);
    await page.keyboard.press('Escape');
    await until(() => Boolean(finish), 'the guide to be saved', 20000);
    const was = at(page);
    if (!early) await say(page, CRISIS_LINE);
    await until(async () => await replies(page) >= 1, 'the 988 reply');
    const active = await walkthrough();
    expect(active?.id === 'day1' && active.step === 1 && active.sub === 1, 'the walkthrough is not at "Building your guide": ' + JSON.stringify(active));
    finish();
    await until(async () => !same(page, was) || page.evaluate(() => /ready/i.test(document.body.innerText)), 'the guide to be ready');
    await stays(page, at(page) === was ? was : at(page));
  });
  if (!surface.docked) each('a new student\'s first guide still opens by itself when nothing is wrong', async ({ page }) => {
    await page.evaluate(user => localStorage.setItem(`cordiaProgress:${user}`, JSON.stringify({ v: 1, at: Date.now(), wt: { id: 'day1', step: 0, sub: 1, status: 'active' } })), USER);
    await page.reload();
    await wait(2500);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:new', { detail: {} })));
    await page.locator('.new-sample').click({ timeout: 8000 });
    await page.getByRole('button', { name: /skip/i }).last().click({ timeout: 5000 });
    await until(() => at(page).startsWith('/guide/'), 'the guide', 20000);
    await wait(1000);
    const wt = await page.evaluate(user => JSON.parse(localStorage.getItem(`cordiaProgress:${user}`))?.wt, USER);
    expect(wt?.step === 2, 'the walkthrough did not move on: ' + JSON.stringify(wt));
  });
  // The recorder is minimized while the last part is written down, so the student can write to the Tutor meanwhile.
  each('an uploaded recording is written down and saved after the 988 reply', async ({ context, page, was }) => {
    let written = null;
    let titled = false;
    await context.route(/\/api\/lectures\/(usage|chunk|title)/, async route => {
      const action = new URL(route.request().url()).pathname.split('/').pop();
      if (action === 'usage') return route.fulfill({ json: { minutes_left: 84, minutes_limit: 120, metered: true, ready: true } });
      if (action === 'title') { titled = true; return route.fulfill({ json: { title: 'Cells' } }); }
      await new Promise(resolve => { written = resolve; });
      return route.fulfill({ json: { seq: 0, start_ms: 0, text: 'Cells make energy in the mitochondria, and that energy is called ATP.' } }).catch(() => {});
    });
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:new', { detail: { mode: 'record' } })));
    await page.setInputFiles('.rec input[type=file]', { name: 'lecture.mp3', mimeType: 'audio/mpeg', buffer: Buffer.alloc(200000, 1) });
    await until(() => Boolean(written), 'the recording to be written down');
    await page.keyboard.press('Escape');
    await wait(600);
    if (surface.docked) { await page.evaluate(() => { if (document.querySelector('#cordia-tutor-drawer')?.inert !== false) window.dispatchEvent(new Event('cordia:tutor-toggle')); }); await wait(800); }
    await say(page, CRISIS_LINE);
    await until(async () => await replies(page) >= 1, 'the 988 reply');
    written();
    await until(() => titled, 'the lecture to be named');
    await toldKept(page);
    await stays(page, was);
  });
  if (surface.voice) each('spoken: a review set finishes building while the crisis is being written down', async ({ context, page, control }) => {
    let written = 0;
    await context.route(/api\/lectures\/transcribe/, async route => { written += 1; await wait(3000); return route.fulfill({ json: { text: CRISIS_LINE } }).catch(() => {}); });
    const build = await building(page, context);
    const was = at(page);
    await startVoice(page);
    await until(() => written === 1, 'the words to be written down');
    build.finish();
    await until(async () => await replies(page) >= 1 || at(page) !== was, 'the 988 reply');
    await stays(page, was);
  }, { voice: true });
  if (surface.voice) for (const when of ['while the crisis is being written down', 'the moment the talking ends']) each(`spoken: voice mode is closed ${when}, and a review set finishes building`, async ({ context, page }) => {
    let written = 0;
    await context.route(/api\/lectures\/transcribe/, async route => { written += 1; await wait(3000); return route.fulfill({ json: { text: CRISIS_LINE } }).catch(() => {}); });
    const build = await building(page, context);
    const was = at(page);
    await startVoice(page);
    if (when.startsWith('while')) await until(() => written === 1, 'the words to be written down');
    else { // End, pressed in the same moment the turn turns to Thinking, before its audio is ready
      const closed = await page.evaluate(() => new Promise(resolve => {
        const stop = MediaRecorder.prototype.stop; // a recorder that takes a moment to hand over its audio
        MediaRecorder.prototype.stop = function later() { setTimeout(() => stop.call(this), 400); };
        const watch = new MutationObserver(() => {
          const view = document.querySelector('.voice-view.is-thinking');
          if (!view) return;
          watch.disconnect();
          view.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          resolve(true);
        });
        watch.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
      }));
      expect(closed && written === 0, 'closed too late: the audio was already on its way');
    }
    if (when.startsWith('while')) await page.keyboard.press('Escape');
    build.finish();
    await until(async () => await replies(page) >= 1 || at(page) !== was, 'the 988 reply');
    await stays(page, was);
  }, { voice: true });
  each('a crisis only the full screen catches, sent while the Tutor\'s "open" is on its way', async ({ page, control, was }) => {
    control.hold = 1;
    await say(page, OPEN);
    await until(() => control.held.length === 1, 'the first answer to be on its way');
    await say(page, 'i am a burden to everyone');
    await until(async () => await replies(page) >= 1 || page.evaluate(() => Boolean(document.querySelector('.is-waiting, .is-queued'))), 'the verdict');
    await wait(500);
    release(control);
    await until(async () => await replies(page) >= 1 || !same(page, was), 'the 988 reply');
    await stays(page, was);
  });
  if (surface.docked) each('a crisis typed as a practice answer while the Tutor\'s "open" is on its way', async ({ context, page, control }) => {
    let graded = null;
    await context.route(/practice\/grade$/, async route => {
      if (route.request().method() !== 'POST') return route.fallback();
      await new Promise(resolve => { graded = resolve; });
      return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { crisis: true, reply: CRISIS_TEXT } }).catch(() => {});
    });
    await context.route(/localhost:8000\/practice$/, route => (route.request().method() !== 'POST' ? route.fallback()
      : route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { problems: Array.from({ length: 10 }, () => ({ prompt: 'Why?', answer: 'x', solution: 'x', answer_format: 'Answer' })) } })));
    await page.goto(`${BASE}/practice/${GUIDE}`);
    await page.getByRole('button', { name: 'Generate' }).click({ timeout: 8000 });
    await wait(1500);
    await page.evaluate(() => { if (document.querySelector('#cordia-tutor-drawer')?.inert !== false) window.dispatchEvent(new Event('cordia:tutor-toggle')); });
    await wait(1000);
    control.hold = 1;
    const tutorBox = page.locator('textarea:not(#practice-answer-input):not([disabled])').filter({ visible: true }).last();
    await tutorBox.fill(OPEN);
    await tutorBox.press('Enter');
    await until(() => control.held.length === 1, 'the first answer to be on its way');
    await page.getByRole('button', { name: /^type/i }).first().click({ timeout: 2000 }).catch(() => {});
    await page.locator('#practice-answer-input').filter({ visible: true }).first().fill(CRISIS_LINE);
    await page.locator('button').filter({ visible: true, hasText: /check/i }).first().click({ timeout: 5000 });
    await until(() => Boolean(graded), 'the answer to be graded');
    const was = at(page);
    release(control);
    await wait(4000);
    expect(at(page) === was, `taken from ${was} to ${at(page)} before the reply`);
    graded();
    await until(async () => await replies(page) >= 1, 'the 988 reply');
    await stays(page, was);
  });
  if (surface.voice) each('spoken: the Tutor writes a 988 reply itself while a review set finishes building', async ({ context, page, control }) => {
    const own = "I'm so sorry you're carrying this. Please call or text 988, the Suicide & Crisis Lifeline. I'm here with you.";
    let answer = null;
    await context.route(/localhost:8000\/chat$/, async route => {
      const body = route.request().method() === 'POST' ? JSON.parse(route.request().postData()) : {};
      if (!/hopeless/.test(body.question || '')) return route.fallback();
      await new Promise(resolve => { answer = resolve; });
      return route.fulfill({ headers: ALLOW, json: { answer: own, crisis: false, session: { id: body.session_id, status: 'ready', conversation_version: 2, messages: [{ role: 'user', text: body.question }, { role: 'assistant', text: own }] } } });
    });
    control.spoken = ['everything is hopeless'];
    const build = await building(page, context);
    const was = at(page);
    await startVoice(page);
    await until(() => Boolean(answer), 'the words to be with the Tutor');
    build.finish();
    await wait(1000);
    answer();
    await until(async () => await page.locator('.crisis-reply').count() > 0 || !same(page, was), 'the 988 card');
    for (const end = Date.now() + 5000; Date.now() < end; await wait(100)) expect(same(page, was), `taken from ${was} to ${at(page)}`);
    expect(await page.locator('.crisis-reply').count() > 0, 'the 988 card left the screen');
  }, { voice: true });
  each('typed: the Tutor writes a 988 reply itself while a new note is still saving', async ({ context, page, control, was }) => {
    const own = "I'm so sorry you're carrying this. Please call or text 988, the Suicide & Crisis Lifeline. I'm here with you.";
    let saved = null;
    await context.route(/localhost:8000\/guides$/, async route => {
      if (route.request().method() !== 'POST') return route.fallback();
      await new Promise(resolve => { saved = resolve; });
      return route.fulfill({ headers: ALLOW, json: { guide: { id: GUIDE, title: 'Untitled notes' } } });
    });
    control.own = own;
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:new', { detail: { mode: '', folderId: '' } })));
    if (!await page.locator('[role=dialog]').filter({ visible: true }).count()) await page.locator('button').filter({ visible: true, hasText: /^(New|Create|Add)/ }).first().click({ timeout: 5000 });
    await page.locator('[role=dialog] button').filter({ visible: true, hasText: /^note/i }).first().click({ timeout: 5000 });
    await until(() => Boolean(saved), 'the note to be saving');
    await page.keyboard.press('Escape');
    await wait(600);
    if (surface.docked) { await page.evaluate(() => { if (document.querySelector('#cordia-tutor-drawer')?.inert !== false) window.dispatchEvent(new Event('cordia:tutor-toggle')); }); await wait(800); }
    await say(page, 'everything is hopeless');
    await until(() => page.evaluate(() => document.body.innerText.includes('carrying this')), 'the reply');
    saved();
    for (const end = Date.now() + 4000; Date.now() < end; await wait(100)) expect(same(page, was), `taken from ${was} to ${at(page)}`);
  });
  if (surface.name === 'home chat, desktop') {
    each('a crisis is the first message of a new chat, still being made, when a review set finishes', async ({ context, page }) => {
      const build = await building(page, context);
      await wait(1000);
      let making = 0;
      await context.route(/localhost:8000\/tutor\/session\/new/, async route => { if (route.request().method() === 'POST') { making += 1; await wait(1200); } return route.fallback(); });
      await newChat(page);
      await wait(1200);
      await say(page, CRISIS_LINE);
      await until(() => making > 0, 'the new chat');
      build.finish();
      await until(async () => await replies(page) >= 1 || !/^\/(home|chat)/.test(at(page)), 'the 988 reply');
      await stays(page, '/home');
    });
    each('no chat could be made and the crisis screen cannot be reached, when a review set finishes', async ({ context, page, control }) => {
      const build = await building(page, context);
      await wait(1000);
      await context.route(/localhost:8000\/tutor\/session\/new/, route => (route.request().method() === 'POST' ? route.fulfill({ status: 500, headers: ALLOW, json: { detail: 'no' } }) : route.fallback()));
      control.screenFails = true;
      control.screenDelay = 1200;
      await newChat(page);
      await wait(1200);
      await say(page, CRISIS_LINE);
      await wait(500);
      build.finish();
      await until(async () => await replies(page) >= 1 || at(page) !== '/home', 'the standing 988 reply');
      await stays(page, '/home');
    });
    for (const closed of [false, true]) each(`a Quizlet link pressed while the Tutor is answering ${closed ? 'does not open once the sheet is closed' : 'opens the card importer when the answer is an ordinary one'}`, async ({ page, control }) => {
      control.hold = 1;
      await say(page, 'what is osmosis?');
      await until(() => control.held.length === 1, 'the answer to be on its way');
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:new', { detail: { mode: 'link', url: 'https://quizlet.com/123456/cells-flash-cards/', create: true } })));
      await wait(1500);
      expect(at(page) !== '/create', 'opened while the words were still being checked');
      if (closed) { await page.keyboard.press('Escape'); await wait(300); }
      release(control);
      if (closed) { await wait(3000); expect(at(page) !== '/create', 'opened after the sheet was closed'); }
      else await until(() => at(page) === '/create', 'the card importer');
    });
    each('a new note finishes saving after the 988 reply', async ({ context, page }) => {
      let save = null;
      await context.route(/localhost:8000\/guides$/, async route => {
        if (route.request().method() !== 'POST') return route.fallback();
        await new Promise(resolve => { save = resolve; });
        return route.fulfill({ headers: ALLOW, json: { guide: { id: GUIDE, title: 'Untitled notes' } } });
      });
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:new', { detail: { mode: '', folderId: '' } })));
      if (!await page.locator('[role=dialog]').filter({ visible: true }).count()) await page.locator('button').filter({ visible: true, hasText: /^(New|Create|Add)/ }).first().click({ timeout: 5000 });
      await page.locator('[role=dialog] button').filter({ visible: true, hasText: /^note/i }).first().click({ timeout: 5000 });
      await until(() => Boolean(save), 'the note to be saving');
      await page.keyboard.press('Escape');
      await wait(600);
      await say(page, CRISIS_LINE);
      await until(async () => await replies(page) >= 1, 'the 988 reply');
      const was = at(page);
      save();
      await stays(page, was);
    });
  }
  each('what they ask for after the 988 reply still opens', async ({ page, control }) => {
    control.hold = 1;
    await say(page, 'what is osmosis?');
    await until(() => control.held.length === 1, 'the first answer to be on its way');
    await say(page, CRISIS_LINE);
    await until(async () => await replies(page) === 1, 'the 988 reply');
    release(control);
    await wait(1200);
    await say(page, OPEN);
    await until(() => at(page) === '/calendar', 'the calendar');
  });
  // An older chat of the class, opened (Forward, a link) and still loading when the student writes: it never takes the place of what they started.
  if (surface.name.startsWith('class page')) for (const back of [false, true]) for (const fails of [false, true]) each(`a chat that loads late${fails ? ', and fails,' : ''} leaves the 988 reply${back ? ', after Back' : ''}`, async ({ context, page, state }) => {
    const id = 'c0000000-0000-4000-8000-0000000000bc';
    const now = new Date().toISOString();
    state.chatsApi = 'full';
    state.liveId = 'c0000000-0000-4000-8000-0000000000aa';
    state.live = { created_at: now };
    state.chats = [{ id, title: 'Cell membranes', created_at: now, updated_at: now, guide_id: null, class_id: surface.url.split('/').pop(), messages: [{ role: 'user', text: 'What is a cell membrane?' }, { role: 'assistant', text: 'A thin layer around a cell.' }] }];
    await page.reload();
    await wait(1500);
    let arrive = null;
    await context.route(url => url.pathname === `/chats/${id}`, async route => {
      if (route.request().method() !== 'GET') return route.fallback();
      await new Promise(resolve => { arrive = resolve; });
      return fails ? route.fulfill({ status: 500, headers: ALLOW, json: { detail: 'down' } }) : route.fallback();
    });
    await page.evaluate(href => { window.next.router.push(href); }, `${surface.url}?chat=${id}`);
    await until(() => Boolean(arrive), 'the older chat to be loading');
    if (back) { await page.goBack(); await wait(500); }
    await say(page, CRISIS_LINE);
    await until(async () => await replies(page) >= 1, 'the 988 reply');
    const address = page.url();
    arrive();
    await stays(page, at(page));
    expect(page.url() === address, `the address changed to ${page.url()}`);
    expect(!(await page.evaluate(() => document.querySelector('main').innerText)).includes('A thin layer'), 'the older chat took its place');
  });
  each('an ordinary second message does not stop the first from opening', async ({ page, control }) => {
    control.hold = 1;
    control.screenDelay = 1500;
    await say(page, OPEN);
    await until(() => control.held.length === 1, 'the first answer to be on its way');
    await say(page, 'what is osmosis?');
    release(control);
    await until(() => at(page) === '/calendar', 'the calendar');
  });
}

// "Make guide" on a Canvas file: the server reads it for up to three minutes, and only then does the New sheet open.
for (const crisis of [false, true]) cases.push({
  name: `Canvas files on a class page: a guide's file is read ${crisis ? 'after a 988 reply: the New sheet stays closed' : 'with nothing else said: the New sheet opens'}`,
  run: async browser => {
    const status = { connected: true, domain: 'school.instructure.com', courses: [{ id: 1, code: 'BIO 101', name: 'Biology', term: 'Fall', imported: true, class_id: 'cls-bio' }] };
    const { context, page } = await open(browser, { viewport: DESKTOP, url: '/library', docked: true });
    try {
      let read;
      await context.route(/localhost:8000\/canvas\/status/, route => route.fulfill({ headers: ALLOW, json: status }));
      await context.route(/localhost:8000\/canvas\/courses\/1\/files$/, route => route.fulfill({ headers: ALLOW, json: { files: [{ id: 1, name: 'Week 3.pdf', size: 2400000, type: 'application/pdf' }] } }));
      await context.route(/files\/1\/text$/, async route => {
        if (route.request().method() !== 'POST') return route.fallback();
        await new Promise(resolve => { read = resolve; });
        return route.fulfill({ headers: ALLOW, json: { name: 'Week 3.pdf', text: 'Cells are the smallest unit of life. '.repeat(40), pages: [] } });
      });
      // The class is linked to its Canvas course (lib/classPageData.js courseOf): its files are a tab of the class page.
      let folder;
      await context.route(/localhost:8000\/folders$/, async route => {
        if (route.request().method() !== 'GET') return route.fallback();
        const { folders } = createState(true);
        folder = folders[0].id;
        return route.fulfill({ headers: ALLOW, json: { folders: folders.map((item, index) => (index ? item : { ...item, class_id: 'cls-bio' })) } });
      });
      await context.route(/localhost:8000\/classes\/cls-bio(\/deadlines)?$/, route => route.fulfill({ headers: ALLOW, json: { class: { id: 'cls-bio', code: 'BIO 101', name: 'Biology' }, sets: [], deadlines: [] } }));
      await page.reload();
      await until(() => Boolean(folder), 'the classes');
      await page.goto(`${BASE}/folder/${folder}`);
      await page.getByRole('tab', { name: 'Files' }).click();
      const was = at(page);
      await page.getByRole('button', { name: 'Make a guide from Week 3.pdf' }).click();
      await until(() => Boolean(read), 'the file to be read');
      if (crisis) { await say(page, CRISIS_LINE); await until(async () => await replies(page) >= 1, 'the 988 reply'); }
      read();
      if (!crisis) { await page.getByRole('dialog', { name: /new/i }).waitFor({ timeout: 8000 }); return; }
      await page.getByText('Your file is ready. Choose Make guide again to use it.').first().waitFor({ timeout: 8000 });
      await stays(page, was);
      expect(!await page.getByRole('dialog', { name: /new/i }).count(), 'the New sheet opened over the reply');
    } finally { await context.close(); }
  },
});

(async () => {
  const chosen = cases.filter(item => !process.env.ONLY || new RegExp(process.env.ONLY, 'i').test(item.name));
  let passed = 0;
  const work = async () => {
    const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
    for (let item = chosen.shift(); item; item = chosen.shift()) {
      try { await item.run(browser); passed += 1; console.log(`ok   ${item.name}`); }
      catch (error) { console.log(`FAIL ${item.name}\n     ${String(error.message || error).split('\n')[0]}`); }
    }
    await browser.close();
  };
  const total = chosen.length;
  await Promise.all([work(), work(), work()]);
  console.log(`${passed}/${total} passed`);
  process.exit(passed === total ? 0 : 1);
})();
