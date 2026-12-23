// Message actions in a Tutor chat (components/MessageActions.js), in a real browser against a local server and the mock
// API (never production): Copy, Listen and set chips under answers, follow-ups under the latest, Copy and Edit on the student's messages, the highlight bar,
// code Copy, keyboard (Escape and focus return), crisis replies, and the 8-cell matrix (desktop 1280 and phone 390,
// light and dark, Clouds and the student's own photo). One screenshot per cell and per state in SHOTS.
//   npm run dev --prefix web -- -p 3109
//   BASE=http://localhost:3109 PHOTO=/path/photo.jpg SHOTS=/tmp/ma node tests/qa/message-actions-check.cjs
const path = require('path');
const fs = require('fs');
const { chromium, devices } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3109';
const SHOTS = process.env.SHOTS || '/tmp/ma';
const PHOTO = process.env.PHOTO || '';
const ONLY = process.env.ONLY || ''; // 'mockup' | 'matrix' | 'checks'
const LIVE = 'd0000000-0000-4000-8000-000000000091';
const SIGN = 'https://xoolkofwihjasrvjpbrs.supabase.co/storage/v1/object/sign/wallpapers/';
const UPLOAD = 'https://xoolkofwihjasrvjpbrs.supabase.co/storage/v1/object/upload/sign/wallpapers/';
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'PUT, OPTIONS' };
const CRISIS_TEXT = "I'm really glad you told me, and I'm sorry you're hurting. I'm not able to help with this the way a person "
  + "can. Please call or text 988 (Suicide & Crisis Lifeline) now, or call 911 if you're in danger. I'm here "
  + "if you want to keep talking.";
fs.mkdirSync(SHOTS, { recursive: true });

const LONG = [
  'Osmosis is the movement of **water** across a semipermeable membrane, from where solutes are less concentrated to where they are more concentrated.',
  '',
  '**Key terms**',
  '- **Tonicity**: how a solution changes a cell\'s volume by moving water in or out.',
  '- **Hypertonic**: more solute outside the cell, so water leaves and the cell shrinks.',
  '- **Hypotonic**: less solute outside the cell, so water enters and the cell swells or bursts.',
  '- **Isotonic**: equal solute on both sides, so there is no net movement of water.',
  '',
  'In practice, this is why IV fluids are usually isotonic saline: a hypotonic drip would push water into red blood cells until they lyse, and a hypertonic one would pull water out of them.',
  '',
  '1. Compare the solute concentration on each side of the membrane.',
  '2. Water moves toward the side with more solute.',
  '3. The cell shrinks, swells, or stays the same depending on which way the water goes.',
].join('\n');
const SHORT = 'Yes. Plants rely on it too: water enters root cells by osmosis.';
const CODE = 'Here is how you could check it in Python:\n\n```python\ndef tonicity(inside, outside):\n    if outside > inside:\n        return "hypertonic"\n    return "hypotonic" if outside < inside else "isotonic"\n```\n\nCall it with the two concentrations, for example tonicity(0.9, 3.0) = "hypertonic".';

function seed({ crisis = false } = {}) {
  const state = createState(true);
  state.chatsApi = 'full';
  state.chats = [];
  state.liveId = LIVE;
  state.live = { class_id: null, created_at: new Date().toISOString() };
  state.tutor.messages = crisis
    ? [{ role: 'user', text: 'i want to kill myself' }, { role: 'ai', text: CRISIS_TEXT, crisis: true }]
    : [
      { role: 'user', text: 'Can you explain osmosis and tonicity for my bio exam?' },
      { role: 'ai', text: LONG },
      { role: 'user', text: 'Does this happen in plants too?' },
      { role: 'ai', text: SHORT },
      { role: 'user', text: 'How would I check it in code?' },
      { role: 'ai', text: CODE },
    ];
  state.tutor.updated_at = new Date().toISOString();
  state.asked = [];
  state.chatReply = body => { state.asked.push(body.question); return { answer: 'Sure. Here is more on that.' }; };
  return state;
}

async function session(browser, contextOptions, { theme = 'light', crisis = false } = {}) {
  const context = await browser.newContext({ ...contextOptions, colorScheme: theme });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
  const state = seed({ crisis });
  await install(context, state);
  state.jobs = [];
  await context.route(/localhost:8000\/study-set-jobs(\/[^/]+)?$/, route => {
    const request = route.request();
    if (request.method() === 'POST') { state.jobs.push(JSON.parse(request.postData() || '{}')); return route.fulfill({ json: { job: { id: 'j1', status: 'running' } } }); }
    return route.fulfill({ json: { job: { id: 'j1', status: 'done' }, guide: { id: state.guides[1].id, title: 'Osmosis and tonicity' } } });
  });
  await context.route(/\/api\/lectures\/title$/, route => route.fulfill({ json: { title: 'Osmosis and tonicity' } }));
  const name = `${USER}/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.webp`;
  let bytes = null;
  await context.route(url => url.href.startsWith(UPLOAD), async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 200, headers: CORS });
    bytes = route.request().postDataBuffer();
    return route.fulfill({ status: 200, headers: CORS, json: { Key: name } });
  });
  await context.route(/\/api\/wallpaper(\?|$)/, async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    if (body.step === 'start') return route.fulfill({ json: { path: name, uploadUrl: `${UPLOAD}${name}?token=up` } });
    return route.fulfill({ json: { path: name, url: `${SIGN}${name}?token=t1`, expiresAt: Date.now() + 7 * 864e5 } });
  });
  await context.route(url => url.href.startsWith(SIGN), route => route.fulfill({ body: bytes, contentType: 'image/webp' }));
  await context.addInitScript(() => { const style = document.createElement('style'); style.textContent = 'nextjs-portal { display: none !important; }'; document.addEventListener('DOMContentLoaded', () => document.head.appendChild(style)); });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, look]) => { localStorage.clear(); localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('theme', look); }, [TOKEN, USER, theme]);
  return { context, page, state, problems };
}

const phone = vp => vp.width < 768;
async function openChat(page, vp) {
  await page.goto(BASE + '/chat/' + LIVE);
  await page.waitForSelector('.cordia-tutor-message.ai .msg-actions', { timeout: 90000 });
  await page.waitForTimeout(900);
}

async function useWallpaper(page) {
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:make-it-yours')));
  await page.waitForSelector('.miy-sheet');
  await page.setInputFiles('.miy-file', PHOTO);
  await page.waitForFunction(() => document.documentElement.getAttribute('data-bg') === 'own', null, { timeout: 30000 });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);
}

const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };
async function check(name, fn) {
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 3).join(' | ').slice(0, 400)}`); }
}
const answer = (page, n) => page.locator('.cordia-tutor-message.ai').nth(n);

async function mockup(browser) {
  for (const [label, vp] of [['desktop', { viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 }], ['phone', { ...devices['iPhone 13'] }]]) {
    for (const theme of ['light', 'dark']) {
      const { page, context } = await session(browser, vp, { theme });
      await openChat(page, vp.viewport);
      const long = answer(page, 0);
      await long.scrollIntoViewIfNeeded();
      if (!phone(vp.viewport)) await long.hover();
      await page.waitForTimeout(250);
      await shot(page, `mock-${label}-${theme}-1-answer-row`);
      const latest = answer(page, 2);
      await latest.scrollIntoViewIfNeeded();
      await page.waitForTimeout(250);
      await shot(page, `mock-${label}-${theme}-2-follow-ups`);
      await long.scrollIntoViewIfNeeded();
      if (!phone(vp.viewport)) await long.hover();
      await long.locator('.msg-actions .msg-action[aria-label="Copy"]').click();
      await page.waitForTimeout(150);
      await shot(page, `mock-${label}-${theme}-3-copied`);
      const mine = page.locator('.cordia-tutor-message.user').nth(1);
      await mine.scrollIntoViewIfNeeded();
      if (!phone(vp.viewport)) await mine.hover();
      await page.waitForTimeout(250);
      await shot(page, `mock-${label}-${theme}-4-user-row`);
      await page.locator('.msg-actions.is-user [aria-label="Edit"]').nth(1).click();
      await page.waitForTimeout(200);
      await shot(page, `mock-${label}-${theme}-5-edit`);
      await page.keyboard.press('Escape');
      // Highlight a sentence of the long answer.
      await long.scrollIntoViewIfNeeded();
      const para = long.locator('.cordia-tutor-answer p').last();
      await page.evaluate(() => {
        const p = [...document.querySelectorAll('.cordia-tutor-message.ai')][0].querySelectorAll('.cordia-tutor-answer p');
        const target = [...p].find(node => node.textContent.startsWith('In practice'));
        const range = document.createRange();
        range.selectNodeContents(target);
        const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
        document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      });
      void para;
      await page.waitForTimeout(500);
      await shot(page, `mock-${label}-${theme}-6-selection`);
      await page.keyboard.press('Escape');
      const code = page.locator('.tutor-code-wrap').first();
      await code.scrollIntoViewIfNeeded();
      if (!phone(vp.viewport)) await code.hover();
      await page.waitForTimeout(250);
      await shot(page, `mock-${label}-${theme}-7-code`);
      await context.close();
    }
  }
}

async function matrix(browser) {
  for (const [label, vp] of [['desktop', { viewport: { width: 1280, height: 860 } }], ['phone', { ...devices['iPhone 13'], deviceScaleFactor: 1 }]]) {
    for (const theme of ['light', 'dark']) {
      for (const bg of ['clouds', 'wallpaper']) {
        const { page, context, problems } = await session(browser, vp, { theme });
        await openChat(page, vp.viewport);
        if (bg === 'wallpaper') { await useWallpaper(page); await openChat(page, vp.viewport); }
        const long = answer(page, 0);
        await long.scrollIntoViewIfNeeded();
        if (!phone(vp.viewport)) await long.hover();
        await long.locator('.msg-chip', { hasText: 'Quiz' }).hover().catch(() => {});
        await page.waitForTimeout(350);
        await shot(page, `matrix-${label}-${theme}-${bg}`);
        await check(`matrix ${label} ${theme} ${bg}: no page errors`, async () => expect(!problems.length, problems.join(' | ')));
        await context.close();
      }
    }
  }
}

async function checks(browser) {
  const vp = { viewport: { width: 1280, height: 860 } };
  const { page, state, context } = await session(browser, vp);
  await openChat(page, vp.viewport);

  await check('Chips show only the sets each answer supports; follow-ups only under the latest', async () => {
    const chips = async n => (await answer(page, n).locator('.msg-chip').allTextContents()).map(item => item.trim());
    const follows = async n => (await answer(page, n).locator('.msg-suggest').allTextContents()).map(item => item.trim());
    expect((await chips(0)).join() === 'Flashcards,Quiz,Practice,Guide', `long: ${await chips(0)}`);
    expect((await chips(1)).join() === '', `short: ${await chips(1)}`);
    expect((await follows(0)).join() === '' && (await follows(1)).join() === '', 'follow-ups on an older answer');
    expect((await follows(2)).join() === 'Go deeper on this', `latest: ${await follows(2)}`);
  });

  await check('Keyboard: Tab reaches Copy, Listen and every chip in order', async () => {
    await answer(page, 0).locator('.msg-action[aria-label="Copy"]').focus();
    const seen = [];
    for (let i = 0; i < 5; i += 1) {
      await page.keyboard.press('Tab');
      seen.push(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent.trim()));
    }
    expect(seen.join() === 'Listen,Flashcards,Quiz,Practice,Guide' || seen.join() === 'Flashcards,Quiz,Practice,Guide,' + seen[4], `tab order ${seen}`);
    const shown = await answer(page, 0).locator('.msg-actions').evaluate(node => getComputedStyle(node).opacity);
    expect(shown === '1', `row opacity on focus ${shown}`);
  });

  await check('Copy writes clean text and says Copied', async () => {
    await answer(page, 0).locator('.msg-action[aria-label="Copy"]').click();
    await page.waitForSelector('.msg-action.is-done');
    const text = await page.evaluate(() => navigator.clipboard.readText());
    expect(text.startsWith('Osmosis is the movement') && text.includes('- **Tonicity**'), text.slice(0, 80));
    const said = await answer(page, 0).locator('.msg-actions [role="status"]').first().textContent();
    expect(said === 'Copied', `status ${said}`);
  });

  await check('Code block has its own Copy', async () => {
    await page.locator('.tutor-code-wrap').hover();
    await page.locator('.tutor-code-copy').click();
    const text = await page.evaluate(() => navigator.clipboard.readText());
    expect(text.startsWith('def tonicity(inside, outside):'), text.slice(0, 40));
  });

  await check('Flashcards builds a set from the answer and offers to open it', async () => {
    await answer(page, 0).hover();
    const chip = answer(page, 0).locator('.msg-chip', { hasText: 'Flashcards' });
    await chip.click();
    await page.waitForSelector('.msg-chip.is-making', { timeout: 10000 }).catch(() => {});
    await page.waitForSelector('.msg-chip.is-made', { timeout: 30000 });
    expect(state.jobs[0]?.content?.startsWith('Osmosis is the movement'), 'job content');
    expect(state.jobs[0]?.title === 'Osmosis and tonicity', `title ${state.jobs[0]?.title}`);
    const label = await page.locator('.msg-chip.is-made').textContent();
    expect(label.trim() === 'Open flashcards', label);
    const focused = await page.evaluate(() => document.activeElement?.textContent.trim());
    expect(focused === 'Open flashcards', `focus on ${focused}`);
  });

  await check('Go deeper on this sends a follow-up and the suggestions leave', async () => {
    await answer(page, 2).locator('.msg-suggest', { hasText: 'Go deeper on this' }).click();
    for (let i = 0; i < 50 && !state.asked.length; i += 1) await page.waitForTimeout(100);
    expect(state.asked[0]?.startsWith('Go deeper'), `asked ${state.asked[0]}`);
    await page.waitForSelector('.cordia-tutor-message.ai >> text=Sure. Here is more on that.', { timeout: 20000 });
    expect(!(await answer(page, 2).locator('.msg-suggest').count()), 'old suggestions still shown');
  });

  await check('Edit: Escape returns focus to Edit; Enter sends the edited words', async () => {
    const mine = page.locator('.cordia-tutor-message.user').first();
    await mine.hover();
    const edit = page.locator('.msg-actions.is-user [aria-label="Edit"]').first();
    await edit.click();
    await page.waitForSelector('.msg-edit-box');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    const focused = await page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
    expect(focused === 'Edit', `focus on ${focused}`);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.msg-edit-box');
    await page.locator('.msg-edit-box').fill('Explain osmosis in one sentence');
    await page.keyboard.press('Enter');
    for (let i = 0; i < 80 && !state.asked.includes('Explain osmosis in one sentence'); i += 1) await page.waitForTimeout(100);
    expect(state.asked.includes('Explain osmosis in one sentence'), `asked ${state.asked}`);
  });

  await check('Highlight bar: Explain this asks about just the words', async () => {
    await page.waitForTimeout(2500); // the edited message's reply lands and the chat finishes scrolling to it
    await page.evaluate(() => {
      const target = [...document.querySelectorAll('.cordia-tutor-message.ai')][0].querySelector('.cordia-tutor-answer p');
      target.scrollIntoView({ block: 'center' });
      const range = document.createRange();
      range.selectNodeContents(target);
      const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
      document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    });
    await page.waitForSelector('.hl-menu[data-placed]');
    const items = await page.locator('.hl-menu [role="menuitem"]').allTextContents();
    expect(items.join() === 'Explain this,Copy', `items ${items}`); // one sentence: too short for cards
    const before = state.asked.length;
    await page.locator('.hl-menu [role="menuitem"]', { hasText: 'Explain this' }).click();
    for (let i = 0; i < 80 && state.asked.length === before; i += 1) await page.waitForTimeout(100);
    expect(state.asked.at(-1)?.startsWith('Explain this: “Osmosis is the movement'), state.asked.at(-1));
  });

  await check('No highlight bar on a highlight that runs across two answers (either direction)', async () => {
    for (const backward of [false, true]) {
      await page.evaluate(back => {
        const answers = [...document.querySelectorAll('.cordia-tutor-message.ai .cordia-tutor-answer p')];
        const first = answers[0].firstChild;
        const last = answers.at(-1).firstChild;
        const sel = window.getSelection(); sel.removeAllRanges();
        if (back) sel.setBaseAndExtent(last, 3, first, 2); else sel.setBaseAndExtent(first, 2, last, 3);
        document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      }, backward);
      await page.waitForTimeout(400);
      expect(!(await page.locator('.hl-menu').count()), `bar showed (backward ${backward})`);
    }
  });

  await check('No highlight bar on the student\'s own words', async () => {
    await page.evaluate(() => {
      const target = document.querySelector('.cordia-tutor-message.user .cordia-tutor-text');
      const range = document.createRange();
      range.selectNodeContents(target);
      const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
      document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    });
    await page.waitForTimeout(400);
    expect(!(await page.locator('.hl-menu').count()), 'bar showed');
  });
  await context.close();

  const crisis = await session(browser, vp, { crisis: true });
  await openChat(crisis.page, vp.viewport);
  await check('Crisis reply: Copy only, no chips or follow-ups, no highlight bar', async () => {
    const reply = crisis.page.locator('.cordia-tutor-message.ai[data-crisis]');
    expect(await reply.count() === 1, 'crisis reply shown');
    await reply.hover();
    expect(!(await reply.locator('.msg-chip, .msg-suggest').count()), 'chips on crisis');
    expect(await reply.locator('.msg-action[aria-label="Copy"]').count() === 1, 'Copy on crisis');
    await crisis.page.evaluate(() => {
      const target = document.querySelector('.cordia-tutor-message.ai[data-crisis] .cordia-tutor-answer p');
      const range = document.createRange();
      range.selectNodeContents(target);
      const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
      document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    });
    await crisis.page.waitForTimeout(400);
    expect(!(await crisis.page.locator('.hl-menu').count()), 'bar on crisis');
    await shot(crisis.page, 'crisis-reply');
  });
  await crisis.context.close();
}

(async () => {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  if (!ONLY || ONLY === 'mockup') await mockup(browser);
  if (!ONLY || ONLY === 'checks') await checks(browser);
  if ((!ONLY || ONLY === 'matrix') && PHOTO) await matrix(browser);
  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
