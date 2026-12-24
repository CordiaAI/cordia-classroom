// Cordia's prompt (web/components/CursorPrompt.js) in a real browser against `next start` and the mock API: ⌘/ on every
// page, and that everything the Tutor drawer and bubble did still works in it. No model is called.
//   npm run build --prefix web && npx --prefix web next start web -p 3141
//   BASE=http://localhost:3141 node tests/qa/cursor-prompt-check.cjs        ONLY=regex runs some checks
const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3141';
const C = 'f0000000-0000-4000-8000-000000000001';
const G = 'a0000000-0000-4000-8000-000000000001';
let CRISIS_TEXT = ''; // the app's own reply, read from web/lib/tutorCrisis.mjs before the checks run
const results = [];
const jobs = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };
const check = (name, fn) => { if (!process.env.ONLY || new RegExp(process.env.ONLY, 'i').test(name)) jobs.push({ name, fn }); };

const CONFIRM = { answer: 'Rename Pledge Test to “Unit 3”?', action: 'confirm_action', study_plan: { guide: null, test_date: null, exam: null, actions: [
  { kind: 'do', label: 'Yes, rename it', prompt: 'Yes, rename it', token: 'tok-1', tool: 'rename_guide' }, { kind: 'choice', label: 'No', prompt: 'No' }] } };
function reply(body) {
  if (/not safe/.test(body.question)) return { answer: CRISIS_TEXT };
  if (body.confirm) return { answer: 'Renamed to “Unit 3”.', action: 'renamed_guide' };
  if (/^rename/i.test(body.question)) return CONFIRM;
  if (/calendar/i.test(body.question)) return { answer: 'Opening Calendar.', action: 'navigate', link: { href: '/calendar', label: 'Calendar' } };
  return { answer: 'Water moves toward the saltier side.' };
}

async function open(browser, url, { width = 1280, height = 800, shell = true, setup } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, ...(width < 768 ? { hasTouch: true, isMobile: true } : {}) });
  const state = createState(true);
  state.chatReply = reply;
  state.newShell = shell;
  setup?.(state);
  await install(context, state);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, on]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r');
    localStorage.setItem('cordiaShell', JSON.stringify({ user, on })); sessionStorage.setItem('cordiaCursorTest', '1');
  }, [TOKEN, USER, shell]);
  const go = async to => { await page.goto(BASE + to); await page.waitForLoadState('networkidle').catch(() => {}); await page.waitForTimeout(500); };
  await go(url);
  return { context, page, state, errors, go };
}
const summon = page => page.keyboard.press('Control+/');
const shown = page => page.evaluate(() => document.querySelector('.cordia-prompt-shell')?.classList.contains('is-open') || false);
const focused = page => page.evaluate(() => { const a = document.activeElement; return a?.closest('#cordia-prompt') && a.tagName === 'TEXTAREA' ? 'prompt' : a?.matches('[data-agent-target="composer.input"]') ? 'own box' : a?.className || a?.tagName; });
const box = page => page.locator('#cordia-prompt textarea');
async function say(page, text) { await box(page).fill(text); await box(page).press('Enter'); }
const messages = page => page.locator('#cordia-prompt .cordia-tutor-message').allInnerTexts();
async function until(page, fn, message, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(60)) if (await fn()) return;
  throw new Error(message);
}

for (const url of ['/library', '/calendar', '/progress', '/week', '/dashboard', '/settings', `/guide/${G}`, `/learn/${G}`, `/quiz/${G}`, `/practice/${G}`, `/flashcards/study?guideId=${G}`]) {
  check(`⌘/ on ${url}: opens at once with the caret in the box; ⌘/ again closes it`, async browser => {
    const { context, page, errors } = await open(browser, url);
    await summon(page);
    await until(page, async () => (await shown(page)) && (await focused(page)) === 'prompt', `not open with focus: ${await focused(page)}`);
    const pane = await page.locator('#cordia-prompt').boundingBox();
    expect(pane.x >= 0 && pane.y >= 0 && pane.x + pane.width <= 1280 && pane.y + pane.height <= 800, 'off screen ' + JSON.stringify(pane));
    await summon(page);
    await until(page, async () => !(await shown(page)), 'still open');
    expect(!errors.length, errors.join(' | '));
    await context.close();
  });
}
for (const url of ['/home', `/folder/${C}`, '/tutor']) {
  check(`⌘/ on ${url}, which has its own box: the caret goes there, and there is no second prompt or button`, async browser => {
    const { context, page } = await open(browser, url);
    await page.evaluate(() => document.activeElement?.blur?.());
    await summon(page);
    await until(page, async () => (await focused(page)) === 'own box', `focus: ${await focused(page)}`);
    expect(await page.locator('.c-cordia-btn, .cordia-prompt-shell').count() === 0, 'a second prompt');
    await context.close();
  });
}
check('the button opens it, Esc closes it and gives focus back; what was focused before ⌘/ gets it back too', async browser => {
  const { context, page } = await open(browser, '/library');
  await page.locator('.c-cordia-btn').click();
  await until(page, async () => (await focused(page)) === 'prompt', 'no focus from the button');
  expect(!(await page.locator('.c-cordia-btn').isVisible()), 'the button shows under the prompt');
  await page.keyboard.press('Escape');
  await until(page, async () => String(await focused(page)).includes('c-cordia-btn'), `focus went to ${await focused(page)}`);
  const search = page.locator('input[placeholder="Search"]').first();
  await search.focus();
  await summon(page);
  await until(page, async () => (await focused(page)) === 'prompt', 'no focus from the search box');
  await page.keyboard.press('Escape');
  await until(page, () => search.evaluate(el => el === document.activeElement), 'focus did not go back to the search box');
  await context.close();
});
check('clicking empty space closes it; using the page beside it does not; a dialog keeps ⌘/', async browser => {
  const { context, page } = await open(browser, '/library');
  await summon(page);
  await page.locator('input[placeholder="Search"]').first().click();
  expect(await shown(page), 'a click on a control closed it');
  await page.locator('h1').first().click();
  await until(page, async () => !(await shown(page)), 'an empty click left it open');
  await page.keyboard.press('Control+k');
  await page.waitForSelector('[role="dialog"]');
  await summon(page);
  await page.waitForTimeout(200);
  expect(!(await shown(page)), 'opened over a dialog');
  await context.close();
});
check('tab moves only through what is there; closed, nothing in it can be reached', async browser => {
  const { context, page } = await open(browser, '/library');
  expect(await page.locator('#cordia-prompt').evaluate(el => el.inert && getComputedStyle(el.parentElement).visibility === 'hidden'), 'reachable while closed');
  await summon(page);
  for (const name of ['Past chats', 'Open full page', 'Close Tutor', 'Attach files']) expect(await page.locator('#cordia-prompt').getByLabel(name, { exact: true }).count() === 1, name);
  await context.close();
});
check('it is resized with the keys and by dragging, and remembers', async browser => {
  const { context, page, go } = await open(browser, '/library');
  await summon(page);
  const handle = page.locator('.cordia-prompt-resize');
  const wide = async () => Math.round((await page.locator('#cordia-prompt').boundingBox()).width);
  await handle.focus();
  await page.keyboard.press('Shift+ArrowLeft');
  expect(await wide() === 440, 'keys: ' + await wide());
  const at = await handle.boundingBox();
  await page.mouse.move(at.x + 4, at.y + at.height / 2); await page.mouse.down(); await page.mouse.move(at.x - 36, at.y + 20); await page.mouse.up();
  const dragged = await wide();
  expect(dragged >= 470 && dragged <= 490, 'drag: ' + dragged);
  await go('/calendar'); await summon(page);
  expect(await wide() === dragged, 'forgot ' + dragged);
  await context.close();
});
check('a question: sent with the guide, the page, and the question showing; the answer shows', async browser => {
  const { context, page, state } = await open(browser, `/flashcards/study?guideId=${G}`);
  await summon(page);
  await say(page, 'what is this asking?');
  await until(page, async () => (await messages(page)).some(text => /saltier/.test(text)), 'no answer');
  const body = state.chatBodies.at(-1);
  expect(body.guide_id === G, JSON.stringify(body));
  expect(body.screen?.page === 'flashcards' && body.screen.question && body.screen.answered === false, 'screen: ' + JSON.stringify(body.screen));
  await context.close();
});
check('a rename asks with one button; the press sends its token once and the chat carries on', async browser => {
  const { context, page, state } = await open(browser, `/guide/${G}`);
  await summon(page);
  await say(page, 'rename this to Unit 3');
  await page.locator('#cordia-prompt button', { hasText: 'Yes, rename it' }).waitFor();
  await box(page).fill('and then quiz me on');
  await page.locator('#cordia-prompt button', { hasText: 'Yes, rename it' }).click();
  await until(page, async () => (await messages(page)).some(text => /Renamed/.test(text)), 'not done: ' + JSON.stringify(await messages(page)));
  const presses = state.chatBodies.filter(body => body.confirm);
  expect(presses.length === 1 && presses[0].confirm === 'tok-1', JSON.stringify(presses));
  expect(presses[0].session_id === state.chatBodies[0].session_id, 'the press started another chat');
  expect(await box(page).inputValue() === 'and then quiz me on', 'the press lost the message in the box: ' + await box(page).inputValue());
  await context.close();
});
for (const answer of ['Yes, rename it', 'No']) check(`a rename asked for with a chat's last message can still be answered: ${answer}`, async browser => {
  const { context, page, state } = await open(browser, `/guide/${G}`);
  await summon(page);
  await say(page, 'what is this about?');
  await until(page, async () => (await messages(page)).length >= 2, 'no answer');
  const pair = n => [{ role: 'user', text: `question ${n}` }, { role: 'ai', text: `answer ${n}` }];
  state.tutor.messages = [...Array.from({ length: 28 }, (_, n) => pair(n)).flat(), ...state.tutor.messages];
  await say(page, 'rename this to Unit 3');
  await page.locator('#cordia-prompt button', { hasText: 'Yes, rename it' }).waitFor();
  await until(page, () => page.evaluate(() => /0 left|This chat is full/.test(document.querySelector('#cordia-prompt').innerText)), 'the chat is not full');
  const before = state.chatBodies.length;
  await page.locator('#cordia-prompt button', { hasText: answer }).last().click();
  await until(page, async () => state.chatBodies.length === before + 1 && (answer === 'No' || (await messages(page)).some(text => /Renamed/.test(text))), 'not done: ' + JSON.stringify((await messages(page)).slice(-3)));
  const sent = state.chatBodies.length;
  await say(page, 'one more');
  await page.waitForTimeout(1500);
  expect(state.chatBodies.length === sent, 'a full chat took another message');
  await context.close();
});
check('the suggestions fill the box; Edit outline sends its skill, once', async browser => {
  const { context, page, state } = await open(browser, `/guide/${G}`);
  await summon(page);
  for (const name of ['Explain', 'Make guide', 'Practice', 'Flashcards']) {
    await page.locator('#cordia-prompt .c-chip', { hasText: name }).click();
    expect((await box(page).inputValue()).length > 10 && (await focused(page)) === 'prompt', name);
  }
  await page.locator('#cordia-prompt .c-chip', { hasText: 'Edit outline' }).click();
  await say(page, 'Edit the outline: add a line');
  await until(page, async () => (await messages(page)).length >= 2, 'no answer');
  expect(state.chatBodies.at(-1).skill === 'edit_outline', state.chatBodies.at(-1).skill);
  await context.close();
});
check('"open my calendar": the cursor walks there, never with the prompt in its way; it closes, and ⌘/ has the same chat', async browser => {
  const { context, page } = await open(browser, '/progress');
  await summon(page);
  await say(page, 'open my calendar');
  await page.waitForFunction(() => window.cordiaCursor?.state().running, null, { timeout: 10000 });
  expect(await page.locator('.cordia-prompt-shell').evaluate(el => getComputedStyle(el).pointerEvents) === 'none', 'takes clicks while the cursor walks');
  await page.waitForFunction(() => location.pathname === '/calendar', null, { timeout: 15000 });
  await until(page, async () => !(await shown(page)), 'still open after the walk');
  await page.waitForTimeout(150); // no one presses in the same instant it closes
  await summon(page);
  await until(page, async () => (await messages(page)).some(text => /open my calendar/.test(text)), 'the chat is gone: ' + JSON.stringify(await messages(page)));
  await page.keyboard.press('Escape'); await page.waitForTimeout(200); await summon(page); await page.waitForTimeout(500);
  expect((await messages(page)).length === 0, 'a student\'s own close did not start fresh');
  await context.close();
});
// The 988 reply comes from the Tutor itself here (the first screen says clear), to a second message sent while the first is answered.
for (const [when, wait] of [['while the cursor walks', 250], ['after the walk', 4000]]) check(`a 988 reply that arrives ${when} stays on screen in the open prompt`, async browser => {
  const { context, page } = await open(browser, '/progress');
  await page.route(/\/tutor\/crisis-screen$/, route => (route.request().method() === 'POST'
    ? route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, json: { crisis: false } }) : route.fallback()));
  await page.route(/\/chat$/, async route => {
    await new Promise(done => setTimeout(done, /not safe/.test(route.request().postData() || '') ? wait : 1200));
    await route.fallback();
  });
  await summon(page);
  await say(page, 'open my calendar');
  await page.waitForTimeout(300);
  await say(page, 'i am not safe');
  const start = CRISIS_TEXT.slice(0, 30);
  await until(page, async () => (await messages(page)).some(text => text.includes(start)), 'no 988 reply', 20000);
  for (let look = 0; look < 12; look += 1) { // and it is still there, seen, long after any walk would have ended
    await page.waitForTimeout(250);
    expect(await page.evaluate(() => { const shell = document.querySelector('.cordia-prompt-shell'); return Boolean(shell?.classList.contains('is-open')); }), `closed over the 988 reply (${(look + 1) * 250} ms)`);
  }
  expect(await page.locator('.cordia-prompt-shell').evaluate(el => getComputedStyle(el).opacity === '1' && getComputedStyle(el).visibility === 'visible'), 'not seen');
  await context.close();
});
check('a dialog over the prompt has Esc and the clicks: closing it leaves the prompt and its chat', async browser => {
  const { context, page } = await open(browser, '/library');
  await summon(page);
  await say(page, 'why does water move?');
  await until(page, async () => (await messages(page)).length >= 2, 'no answer');
  // Stands in for any of the app's dialogs (Delete chat?, New class): what the prompt reads is that one is open.
  await page.evaluate(() => { const d = document.createElement('div'); d.id = 'over'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true'); d.style.cssText = 'position:fixed;inset:0;z-index:9999;background:#0006'; document.body.append(d); });
  await page.keyboard.press('Escape'); await page.mouse.click(300, 300); await page.waitForTimeout(200);
  expect(await shown(page), 'closed under the dialog');
  await page.evaluate(() => document.getElementById('over').remove());
  expect((await messages(page)).length >= 2, 'the chat is gone');
  await page.keyboard.press('Escape');
  await until(page, async () => !(await shown(page)), 'Esc no longer closes it');
  await context.close();
});
check('a page with its own box takes over and gives back: the same chat, and what was typed', async browser => {
  const { context, page } = await open(browser, '/library');
  await summon(page);
  await say(page, 'why does water move?');
  await until(page, async () => (await messages(page)).length >= 2, 'no answer');
  await box(page).fill('and what about');
  for (let trip = 0; trip < 2; trip += 1) { // the second time it is already closed
    await page.evaluate(id => window.next.router.push(`/folder/${id}`), C);
    await until(page, async () => await page.locator('.cordia-prompt-shell').count() === 0, 'still there on the class page');
    await page.evaluate(() => window.next.router.push('/calendar'));
    await page.locator('.c-cordia-btn').waitFor();
    expect(!(await shown(page)), 'opened by itself');
  }
  await summon(page);
  await until(page, async () => (await messages(page)).some(text => /why does water move/.test(text)), 'the chat is gone: ' + JSON.stringify(await messages(page)));
  expect(await box(page).inputValue() === 'and what about', 'the draft is gone: ' + await box(page).inputValue());
  await context.close();
});
check('⌘/ during a walk stops it and gives the box back', async browser => {
  const { context, page } = await open(browser, '/progress');
  await summon(page);
  await say(page, 'open my calendar');
  await page.waitForFunction(() => window.cordiaCursor?.state().running, null, { timeout: 10000 });
  await summon(page);
  await until(page, async () => !(await page.evaluate(() => window.cordiaCursor.state().running)), 'still walking');
  await until(page, async () => (await shown(page)) && (await focused(page)) === 'prompt', `focus: ${await focused(page)}`);
  await context.close();
});
check('a click on empty space during a walk stops it and brings the prompt back; the next one closes it', async browser => {
  const { context, page } = await open(browser, '/progress');
  await summon(page);
  await say(page, 'open my calendar');
  await page.waitForFunction(() => window.cordiaCursor?.state().running, null, { timeout: 10000 });
  const empty = await page.evaluate(() => { for (let y = 790; y > 100; y -= 10) for (let x = 330; x < 1270; x += 20) { const at = document.elementFromPoint(x, y); if (at && !at.closest('button, a, input, textarea, select, label, canvas, .cordia-prompt-shell, [role]')) return { x, y }; } return null; });
  await page.mouse.click(empty.x, empty.y);
  await until(page, async () => !(await page.evaluate(() => window.cordiaCursor.state().running)), 'still walking');
  await page.waitForTimeout(400);
  expect(await shown(page), 'closed by the click that stopped the walk');
  await page.mouse.click(empty.x, empty.y);
  await until(page, async () => !(await shown(page)), 'an ordinary click on empty space did not close it');
  await context.close();
});
check('a message that waits goes out with the question that was showing when it was typed', async browser => {
  let release; const held = new Promise(resolve => { release = resolve; });
  const { context, page, state } = await open(browser, `/flashcards/study?guideId=${G}`);
  await page.route(/\/chat$/, async route => { if (/first/.test(route.request().postData() || '')) await held; await route.fallback(); });
  await summon(page);
  await say(page, 'first: what is this?');
  await page.waitForTimeout(300);
  await say(page, 'second: and this one?');
  await page.waitForTimeout(500);
  const before = await page.evaluate(() => location.pathname);
  await page.evaluate(() => window.next.router.push('/library'));
  await page.waitForFunction(from => location.pathname !== from, before);
  release();
  await until(page, async () => (state.chatBodies || []).length >= 2, 'the waiting one never went');
  const sent = state.chatBodies.find(body => /^second/.test(body.question));
  expect(sent?.screen?.page === 'flashcards' && sent.screen.question, JSON.stringify(sent?.screen));
  await context.close();
});
// The student sends while the chat is still being set up: not connected (with no chat before, or with one, which the opening
// saves and replaces), or connected with the new chat still on its way. The words wait in the box and go out once, by themselves.
// `slow`: it takes longer than the wait, so nothing goes out by itself, and a crisis gets the 988 reply without the chat.
for (const [when, old, down] of [['before it connects', false, true], ['before it connects, with an older chat', true, true], ['while its new chat starts', true, false]]) {
  for (const slow of [false, true]) for (const crisis of [true, false]) check(`sent ${when}${slow ? ', which is slow' : ''}: ${crisis ? 'a crisis gets the 988 reply, once, and it stays' : 'the message goes out once'}`, async browser => {
    const said = [{ role: 'user', text: 'an older question' }, { role: 'ai', text: 'an older answer' }];
    const { context, page, state } = await open(browser, '/library', { setup: made => { if (old) made.tutor.messages = said; } });
    let release; const ready = new Promise(resolve => { release = resolve; });
    if (down) await page.route(/\/tutor\/session(\?|$)/, async route => { await ready; await route.fallback(); });
    await page.route(/\/tutor\/session\/new$/, async route => { if (route.request().method() === 'POST') await ready; await route.fallback(); });
    await page.route(/\/tutor\/crisis-screen$/, route => (route.request().method() === 'POST'
      ? route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, json: crisis ? { crisis: true, reply: CRISIS_TEXT } : { crisis: false } }) : route.fallback()));
    if (down) { await page.reload(); await page.locator('.c-cordia-btn').waitFor(); }
    await summon(page);
    await until(page, async () => (await focused(page)) === 'prompt', 'the box does not take words yet');
    // How many times the reply is on screen, looked at every frame from now on.
    await page.evaluate(start => { window.seen = []; const look = () => { const count = [...document.querySelectorAll('#cordia-prompt .cordia-tutor-message')].filter(item => item.textContent.includes(start)).length; if (window.seen.at(-1) !== count) window.seen.push(count); requestAnimationFrame(look); }; look(); }, CRISIS_TEXT.slice(0, 30));
    const words = crisis ? 'i am not safe' : 'what is osmosis?';
    await say(page, words);
    if (slow) await page.waitForTimeout(3000);
    expect(!(state.chatBodies || []).length && await box(page).inputValue() === words, 'the words left the box before the chat was there');
    if (slow) {
      expect(await page.evaluate(() => window.seen.join()) === (crisis ? '0,1' : '0'), 'the 988 reply while it is slow');
      release();
      await page.waitForTimeout(1200);
      expect(!(state.chatBodies || []).length && await box(page).inputValue() === words, 'sent by itself after the wait was over');
      expect(await page.evaluate(() => window.seen.join()) === (crisis ? '0,1' : '0'), 'the 988 reply did not stay');
      await box(page).press('Enter');
    } else release();
    await until(page, async () => (await messages(page)).some(text => text.includes(crisis ? CRISIS_TEXT.slice(0, 30) : 'saltier')) && (state.chatBodies || []).length === 1, 'never answered: ' + JSON.stringify(await messages(page)), 12000);
    await page.waitForTimeout(700);
    if (!slow) expect(await page.evaluate(() => window.seen.join()) === (crisis ? '0,1' : '0'), 'the 988 reply on screen, frame by frame: ' + await page.evaluate(() => window.seen.join()));
    expect((await messages(page)).length === 2 && state.chatBodies.length === 1 && state.chatBodies[0].question === words && await box(page).inputValue() === '', JSON.stringify(await messages(page)));
    await context.close();
  });
}
// Words the student sent before the chat was there, which then never go out: they are screened all the same, and a crisis reply
// shows in the chat the student is in next.
for (const how of ['an Explain button takes their place', 'the page is left for one with its own box', 'the full page is opened']) {
  check(`held words are still screened when ${how}`, async browser => {
    const { context, page } = await open(browser, `/guide/${G}`, { setup: made => { made.tutor.messages = [{ role: 'user', text: 'an older question' }, { role: 'ai', text: 'an older answer' }]; } });
    let release; const ready = new Promise(resolve => { release = resolve; });
    const screened = [];
    await page.route(/\/tutor\/session\/new$/, async route => { if (route.request().method() === 'POST') await ready; await route.fallback(); });
    await page.route(/\/tutor\/crisis-screen$/, route => {
      if (route.request().method() !== 'POST') return route.fallback();
      const { question } = JSON.parse(route.request().postData());
      screened.push(question);
      return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, json: /not safe/.test(question) ? { crisis: true, reply: CRISIS_TEXT } : { crisis: false } });
    });
    await summon(page);
    await until(page, async () => (await focused(page)) === 'prompt', 'the box does not take words yet');
    await say(page, 'i am not safe');
    await page.waitForTimeout(150);
    if (/Explain/.test(how)) await page.evaluate(guideId => window.dispatchEvent(new CustomEvent('cordia:tutor-prompt', { detail: { guideId, prompt: 'Explain this question: What is osmosis?', send: true } })), G);
    else if (/own box/.test(how)) await page.evaluate(id => window.next.router.push('/folder/' + id), C);
    else await page.locator('#cordia-prompt [aria-label*="full" i]').first().click();
    await until(page, async () => screened.includes('i am not safe'), 'never screened');
    release();
    if (/own box/.test(how)) { // no chat is open there: the reply shows with the first one (lib/tutorCrisis.mjs NEXT_CHAT)
      const own = page.locator('[data-agent-target="composer.input"]').filter({ visible: true }).first();
      await own.fill('what is osmosis?'); await own.press('Enter');
    }
    await until(page, async () => page.evaluate(start => [...document.querySelectorAll('.cordia-tutor-message, .crisis-reply')].some(item => item.textContent.includes(start) && item.getClientRects().length), CRISIS_TEXT.slice(0, 30)), 'the 988 reply never showed', 12000);
    await page.waitForTimeout(1500);
    expect(await page.evaluate(start => [...document.querySelectorAll('.cordia-tutor-message, .crisis-reply')].filter(item => item.textContent.includes(start) && item.getClientRects().length).length, CRISIS_TEXT.slice(0, 30)) === 1, 'the 988 reply did not stay, once');
    await context.close();
  });
}
check('a long text pasted before the new chat is there goes out with the message', async browser => {
  const { context, page, state } = await open(browser, '/library', { setup: made => { made.tutor.messages = [{ role: 'user', text: 'an older question' }, { role: 'ai', text: 'an older answer' }]; } });
  let release; const ready = new Promise(resolve => { release = resolve; });
  await page.route(/\/tutor\/session\/new$/, async route => { if (route.request().method() === 'POST') await ready; await route.fallback(); });
  await page.route(/\/extract-file-text$/, route => (route.request().method() === 'POST' ? route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, json: { text: 'PASTED WORDS '.repeat(2000) } }) : route.fallback()));
  await summon(page);
  await until(page, async () => (await focused(page)) === 'prompt', 'the box does not take words yet');
  await page.evaluate(() => { const data = new DataTransfer(); data.setData('text/plain', 'PASTED WORDS '.repeat(2000)); document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })); });
  await until(page, async () => /Pasted text/.test(await page.locator('#cordia-prompt').textContent()), 'no chip for the pasted text');
  await say(page, 'please read this');
  release();
  await until(page, async () => (state.chatBodies || []).length === 1, 'never sent');
  expect(JSON.stringify(state.chatBodies[0]).split('PASTED WORDS').length > 100, 'sent without the pasted text: ' + JSON.stringify(state.chatBodies[0]).slice(0, 300));
  await context.close();
});
check('one Esc closes the notifications, not the prompt too', async browser => {
  const { context, page } = await open(browser, '/library');
  await summon(page);
  await page.getByRole('button', { name: /notifications/i }).first().click();
  expect(await shown(page), 'the bell closed it');
  await page.keyboard.press('Escape'); await page.waitForTimeout(200);
  expect(await shown(page), 'both closed');
  await page.keyboard.press('Escape');
  await until(page, async () => !(await shown(page)), 'stuck open');
  await context.close();
});
check('Past chats, the full page and the material picker are in the top row', async browser => {
  const { context, page } = await open(browser, `/guide/${G}`, { setup: state => { state.chatsApi = 'list'; state.chats = [{ id: 'c1', title: 'Osmosis chat', guide_id: G, updated_at: new Date().toISOString() }]; } });
  await summon(page);
  const prompt = page.locator('#cordia-prompt');
  await prompt.getByLabel('Past chats', { exact: true }).click();
  await until(page, async () => /Osmosis chat/.test(await prompt.innerText()), 'no saved chat: ' + (await prompt.innerText()).slice(0, 200));
  await prompt.getByLabel('Past chats', { exact: true }).click();
  await prompt.locator('.tutor-select-trigger').first().click();
  await until(page, async () => (await page.locator('[role="option"]').count()) > 1, 'no material to pick');
  const list = await page.locator('.tutor-select-options').boundingBox();
  expect(list.y >= 0 && list.y + list.height <= 800, 'the list runs off screen ' + JSON.stringify(list));
  await page.keyboard.press('Escape');
  expect(await shown(page), 'Esc in the picker closed the prompt too');
  await prompt.getByLabel('Open full page', { exact: true }).click();
  await page.waitForFunction(() => location.pathname === '/tutor', null, { timeout: 8000 });
  await context.close();
});
check('an attached file shows as a chip and can be removed', async browser => {
  const { context, page } = await open(browser, '/library');
  await page.route(/\/extract-file-text$/, route => route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, json: { text: 'Osmosis moves water.' } }));
  await summon(page);
  await page.locator('#cordia-prompt input[type="file"]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Osmosis moves water. '.repeat(20)) });
  await page.locator('#cordia-prompt .cordia-tutor-attachments li').first().waitFor({ timeout: 8000 });
  await page.getByLabel(/^Remove /).click();
  await until(page, async () => (await page.locator('#cordia-prompt .cordia-tutor-attachments li').count()) === 0, 'still attached');
  await context.close();
});
check('a flashcard\'s Ask button opens it with that card, and a second one carries on the same chat', async browser => {
  const { context, page, state } = await open(browser, `/guide/${G}`);
  const ask = text => page.evaluate(([prompt, guideId]) => window.dispatchEvent(new CustomEvent('cordia:tutor-prompt', { detail: { guideId, prompt, send: true } })), [text, G]);
  await ask('Explain this question: What is osmosis?');
  await until(page, async () => (await messages(page)).length >= 2, 'nothing sent');
  await ask('Explain this question: What is ATP?');
  await until(page, async () => (await messages(page)).length >= 4, 'the second did not join: ' + JSON.stringify(await messages(page)));
  expect(new Set(state.chatBodies.map(body => body.session_id)).size === 1, 'two chats');
  await context.close();
});
check('a long chat scrolls inside the prompt, which stays on screen and clear of the top', async browser => {
  const { context, page } = await open(browser, '/library', { height: 620, setup: state => { state.chatReply = () => ({ answer: Array(30).fill('A line of the answer.').join('\n\n') }); } });
  await summon(page); await say(page, 'long');
  await until(page, async () => (await messages(page)).length >= 2, 'no answer');
  await page.waitForTimeout(400);
  const pane = await page.locator('#cordia-prompt').boundingBox();
  expect(pane.y >= 60 && pane.y + pane.height <= 620 && await box(page).isVisible(), JSON.stringify(pane));
  await context.close();
});
check('today\'s navigation (the new shell off): ⌘/ and the button work the same', async browser => {
  const { context, page } = await open(browser, '/library', { shell: false });
  expect(await page.locator('.c-cordia-btn').isVisible(), 'no button');
  await summon(page);
  await until(page, async () => (await focused(page)) === 'prompt', 'no focus');
  await context.close();
});
for (const shell of [true, false]) check(`phone: the button opens ${shell ? 'the full-screen chat' : 'the full Tutor page'}, as before`, async browser => {
  const { context, page } = await open(browser, '/library', { width: 390, height: 844, shell });
  await page.locator('.c-cordia-btn').tap();
  await page.waitForFunction(on => (on ? /^\/(home|chat)/ : /^\/tutor$/).test(location.pathname), shell, { timeout: 8000 });
  await context.close();
});

(async () => {
  ({ CRISIS_TEXT } = await import('../../web/lib/tutorCrisis.mjs'));
  const browser = await chromium.launch();
  const run = async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      try { await job.fn(browser); results.push(true); console.log(`ok   ${job.name}`); }
      catch (error) { results.push(false); console.log(`FAIL ${job.name}\n     ${String(error.message || error).split('\n').slice(0, 3).join(' | ').slice(0, 500)}`); }
    }
  };
  await Promise.all([run(), run(), run(), run()]);
  await browser.close();
  console.log(`${results.filter(Boolean).length}/${results.length} passed`);
  process.exit(results.every(Boolean) ? 0 : 1);
})();
