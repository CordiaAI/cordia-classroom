// TU4a round 5 (Jude's privacy fix) in a real browser against `next start` and the mock API. Never calls a model.
// Student A signs in, opens a class chat from a guide, sets the class scope, types a draft, lets Cordia's cursor walk
// and signs out; student B signs in on the same tab: every storage area holds nothing of A's (no ids, names or text),
// and the Tutor, the home composer and the chat list show nothing of A's. Then A signs in again on that tab: A's things
// are gone too, except what the server restores. Also: a token that expires mid-session, and sign-out in a second tab.
// Layouts: the desktop shell (1440), today's navigation (1440, shell off) and the phone (390).
//   BASE=http://localhost:3141 node tests/qa/privacy-check.cjs     SHOTS=dir saves privacy.json and screenshots
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3141';
const SHOTS = process.env.SHOTS || '';
const C = 'f0000000-0000-4000-8000-000000000001';
const G = 'a0000000-0000-4000-8000-000000000001';
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const USER_B = '99999999-8888-4777-8666-555555555555';
const TOKEN_B = `${b64({ alg: 'HS256' })}.${b64({ sub: USER_B, email: 'bee.other@example.com', exp: Math.floor(Date.now() / 1000) + 86400, user_metadata: { name: 'Bee Other' } })}.sig`;
const DRAFT = 'Mitochondria draft of A, not sent';
// Anything of A's: ids, names, text.
const TRACES_OF_A = [USER, 'test.student@example.com', 'Test Student', 'Pledge Test', 'Biology 101', 'Cell Biology', G, C, 'quiz me on pledge', 'Mitochondria', 'Opening Quiz'];
const results = [];
const report = {};
const expect = (condition, message) => { if (!condition) throw new Error(message); };
async function check(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 6).join(' | ').slice(0, 900)}`); }
}

function reply(body) {
  const q = String(body.question || '').toLowerCase();
  if (q.includes('quiz')) return { answer: 'Opening Quiz for Pledge Test.', action: 'navigate', link: { href: `/quiz/${G}`, label: 'Pledge Test' }, pane: { tool: 'quiz', guide_id: G, title: 'Pledge Test', class_id: C } };
  return { answer: 'Here is an answer.' };
}
// The lectures API on whichever port BASE is (round 7, review 6 L-4: it was written for 3141 and failed on any other).
const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const lecturesRoute = new RegExp(`${escapeRe(new URL(BASE).host)}/api/lectures/(usage|chunk|notes|title|save)`);
const tokenOf = request => (request.headers().authorization || '').replace(/^Bearer\s+/i, '');
const subOf = token => { try { return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub; } catch { return ''; } };

// One browser profile with two accounts on the mock server. The mock serves whichever account signed in last (the
// server side of A and B are swapped at sign-in), so B's screens can only show A's things if the browser kept them.
async function setup(browser, { width, height, shell, touch }) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch });
  const state = createState(true);
  state.newShell = shell;
  state.chatReply = reply;
  state.meta = { cordia: { v: 1, at: Date.now(), used: ['agent-cursor'], done: [], tips: [], prefs: {}, wt: null } };
  await install(context, state);
  const servers = { [USER]: null, [USER_B]: null };
  const emptyB = () => ({ ...createState(true), folders: [], guides: [], notes: [], chats: [], meta: { cordia: { v: 1, at: Date.now(), used: ['agent-cursor'], done: [], tips: [], prefs: {}, wt: null } } });
  const DATA = ['folders', 'guides', 'notes', 'tutor', 'chats', 'meta', 'onboarding', 'liveId'];
  let current = USER;
  const switchTo = user => {
    if (user === current) return;
    servers[current] = Object.fromEntries(DATA.map(key => [key, state[key]]));
    Object.assign(state, servers[user] || (user === USER_B ? Object.fromEntries(DATA.map(key => [key, emptyB()[key]])) : {}));
    current = user;
  };
  // Sign-in with email and password: the account typed is the one signed in.
  await context.route(/supabase\.co\/auth\/v1\/token/, async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    if (!body.email) return route.fulfill({ status: 400, json: { error: 'invalid_grant' } });
    const b = /bee/.test(body.email);
    switchTo(b ? USER_B : USER);
    return route.fulfill({ json: { access_token: b ? TOKEN_B : TOKEN, refresh_token: b ? 'rb' : 'ra', token_type: 'bearer', expires_in: 3600, user: { id: b ? USER_B : USER, email: body.email, user_metadata: { name: b ? 'Bee Other' : 'Test Student' } } } });
  });
  await context.route(/supabase\.co\/auth\/v1\/user/, async route => {
    const sub = subOf(tokenOf(route.request()));
    if (sub && sub !== current) return route.fulfill({ status: 401, json: { msg: 'not this account' } });
    return route.fallback();
  });
  await context.route(/localhost:8000\/auth\/me$/, route => {
    const sub = subOf(tokenOf(route.request()));
    return route.fulfill({ json: sub === USER_B ? { user_id: USER_B, email: 'bee.other@example.com', name: 'Bee Other' } : { user_id: USER, email: 'test.student@example.com', name: 'Test Student' } });
  });
  return { context, state, switchTo };
}

// Every storage area this origin has: localStorage, sessionStorage, IndexedDB (names and every record), Cache Storage.
async function dump(page) {
  return page.evaluate(async () => {
    const area = store => Object.fromEntries(Array.from({ length: store.length }, (_, i) => store.key(i)).map(key => [key, store.getItem(key)]));
    const idb = {};
    try {
      for (const { name } of (await indexedDB.databases())) {
        idb[name] = await new Promise(resolve => {
          const open = indexedDB.open(name);
          open.onsuccess = () => {
            const db = open.result;
            const out = {};
            const names = [...db.objectStoreNames];
            if (!names.length) { db.close(); resolve(out); return; }
            const tx = db.transaction(names, 'readonly');
            names.forEach(storeName => { const req = tx.objectStore(storeName).getAll(); req.onsuccess = () => { out[storeName] = req.result; }; });
            tx.oncomplete = () => { db.close(); resolve(out); };
            tx.onerror = () => { db.close(); resolve(out); };
          };
          open.onerror = () => resolve('unreadable');
        });
      }
    } catch { /* no indexedDB.databases */ }
    const cache = {};
    try { for (const name of await caches.keys()) cache[name] = (await (await caches.open(name)).keys()).map(r => r.url); } catch { /* none */ }
    return { local: area(localStorage), session: area(sessionStorage), idb, cache };
  });
}
const tracesIn = (text, traces = TRACES_OF_A) => traces.filter(trace => String(text).toLowerCase().includes(trace.toLowerCase()));
const go = (page, url) => page.evaluate(url => window.next.router.push(url), url);
const waitPath = (page, test, timeout = 20000) => page.waitForFunction(source => new RegExp(source).test(location.pathname), test.source, { timeout });

async function signIn(page, email) {
  if (!/^\/(login)?$/.test(await page.evaluate(() => location.pathname)) || !(await page.locator('#auth-email').count())) {
    await page.evaluate(() => window.next?.router ? window.next.router.push('/login') : location.assign('/login'));
  }
  await page.locator('#auth-email').waitFor({ state: 'visible', timeout: 20000 });
  await page.fill('#auth-email', email);
  await page.fill('#auth-password', 'any-password-1A!');
  await page.locator('form .auth-submit').first().click();
  await page.waitForFunction(() => Boolean(localStorage.getItem('authToken')) && !/^\/(login)?$/.test(location.pathname), null, { timeout: 20000 });
  await page.waitForTimeout(1500);
}
async function signOut(page) {
  await go(page, '/settings');
  const button = page.getByRole('button', { name: 'Sign out' }).last();
  await button.waitFor({ state: 'visible', timeout: 20000 });
  await button.click();
  await page.waitForFunction(() => !localStorage.getItem('authToken'), null, { timeout: 10000 });
  await page.waitForTimeout(800);
}

// What B sees: the home composer and the chat list, then the Tutor.
async function screensOfB(page, layout) {
  await go(page, '/home');
  await waitPath(page, /^\/home$/);
  await page.waitForTimeout(2500);
  const home = await page.evaluate(() => ({ text: document.body.innerText, composer: [...document.querySelectorAll('textarea')].map(t => t.value) }));
  await page.evaluate(() => window.dispatchEvent(new Event('cordia:tutor-toggle')));
  await page.waitForTimeout(1500);
  const tutor = await page.evaluate(() => ({ text: document.querySelector('#cordia-tutor-drawer')?.innerText || '', box: document.querySelector('#cordia-tutor-drawer textarea')?.value || '' }));
  if (layout.touch) {
    await page.goto(BASE + '/tutor'); // the phone's full Tutor (where a kept chat would reopen)
    await page.waitForTimeout(2500);
  } else {
    await page.goto(BASE + '/home');
    await page.waitForTimeout(2500);
  }
  const reopened = await page.evaluate(() => ({ text: document.body.innerText, boxes: [...document.querySelectorAll('textarea')].map(t => t.value) }));
  return { home, tutor, reopened };
}

async function abaRun(browser, layout) {
  const { context, state, switchTo } = await setup(browser, layout);
  const page = await context.newPage();
  const errors = [];
  page.on('console', message => { if (/\[browserStore\]/.test(message.text())) errors.push(message.text()); });
  const out = { layout: layout.name };
  try {
    await page.goto(BASE + '/login');
    await page.evaluate(() => sessionStorage.setItem('cordiaCursorTest', '1'));
    // ---- A ----
    await signIn(page, 'test.student@example.com');
    await go(page, `/guide/${G}`); // the guide (its class is the chat's scope)
    await waitPath(page, new RegExp(`^/guide/${G}$`));
    await page.waitForTimeout(1500);
    await go(page, `/home?class=${C}`); // a class chat, scoped to the class
    await waitPath(page, /^\/home$/);
    await page.waitForTimeout(2500);
    const composer = page.locator('textarea.composer-box').first();
    if (await composer.count()) {
      await composer.fill('quiz me on pledge test');
      await composer.press('Enter');
    } else {
      await page.evaluate(() => window.dispatchEvent(new Event('cordia:tutor-toggle')));
      const box = page.locator('#cordia-tutor-drawer textarea');
      await box.waitFor({ state: 'visible', timeout: 10000 });
      await box.fill('quiz me on pledge test');
      await box.press('Enter');
    }
    await page.waitForFunction(() => window.cordiaCursor?.state().running, null, { timeout: 20000 }).catch(() => {});
    // A starts the next message while the cursor walks (on a phone this is what the closed Tutor keeps).
    const box = page.locator(layout.touch ? '#cordia-tutor-drawer textarea' : 'textarea.composer-box').first();
    if (await box.isVisible().catch(() => false)) await box.fill(DRAFT).catch(() => {});
    await page.waitForFunction(() => window.cordiaCursor && !window.cordiaCursor.state().running, null, { timeout: 30000 });
    await waitPath(page, new RegExp(`^/quiz/${G}$`));
    await page.waitForTimeout(1500);
    const beforeOut = await dump(page);
    out.aBefore = { keys: [...Object.keys(beforeOut.local), ...Object.keys(beforeOut.session).map(k => 'session:' + k)], tracesStored: tracesIn(JSON.stringify(beforeOut)) };
    expect(out.aBefore.tracesStored.length > 0, 'A left nothing in the browser to test against');
    await signOut(page);
    const afterOut = await dump(page);
    out.afterSignOut = { local: Object.keys(afterOut.local), session: Object.keys(afterOut.session), traces: tracesIn(JSON.stringify(afterOut)) };
    // ---- B, same tab ----
    await signIn(page, 'bee.other@example.com');
    const storedB = await dump(page);
    const seen = await screensOfB(page, layout);
    const storedB2 = await dump(page);
    out.b = {
      storedKeys: { local: Object.keys(storedB2.local), session: Object.keys(storedB2.session), idb: Object.keys(storedB2.idb), cache: Object.keys(storedB2.cache) },
      tracesStoredAtSignIn: tracesIn(JSON.stringify(storedB)),
      tracesStored: tracesIn(JSON.stringify(storedB2)),
      tracesOnHome: tracesIn(seen.home.text + seen.home.composer.join(' ')),
      tracesInTutor: tracesIn(seen.tutor.text + seen.tutor.box),
      tracesReopened: tracesIn(seen.reopened.text + seen.reopened.boxes.join(' ')),
      composer: seen.home.composer, tutorBox: seen.tutor.box,
    };
    if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `privacy-B-${layout.name}.png`) }); }
    expect(!out.b.tracesStoredAtSignIn.length && !out.b.tracesStored.length, `B's browser holds A's: ${out.b.tracesStoredAtSignIn.concat(out.b.tracesStored).join(', ')}`);
    expect(!out.b.tracesOnHome.length, `B's home shows A's: ${out.b.tracesOnHome.join(', ')}`);
    expect(!out.b.tracesInTutor.length, `B's Tutor shows A's: ${out.b.tracesInTutor.join(', ')}`);
    expect(!out.b.tracesReopened.length, `B's reopened Tutor shows A's: ${out.b.tracesReopened.join(', ')}`);
    expect(!seen.home.composer.some(v => v.includes('Mitochondria')) && !seen.tutor.box, 'a draft of A\'s in B\'s box');
    // ---- A again, same tab: cleared, not hidden ----
    await signOut(page);
    await signIn(page, 'test.student@example.com');
    const again = await dump(page);
    const keysAgain = [...Object.keys(again.local), ...Object.keys(again.session).map(k => 'session:' + k)];
    out.aAgain = { keys: keysAgain };
    for (const gone of ['cordiaTutorKept', `cordiaLastGuide:${USER}`, 'cordiaTutorKeep', 'cordiaTutorDraft']) {
      expect(!keysAgain.some(key => key === gone || key === 'session:' + gone), `${gone} came back`);
    }
    expect(!JSON.stringify(again).includes('Mitochondria'), 'A\'s unsent draft is still in the browser');
    // What the server restores (the account's progress, its pages as they load) is allowed back.
    await go(page, layout.touch ? '/tutor' : '/home');
    await page.waitForTimeout(2500);
    const boxes = await page.evaluate(() => [...document.querySelectorAll('textarea')].map(t => t.value));
    out.aAgain.boxes = boxes;
    expect(!boxes.some(v => v.includes('Mitochondria')), 'A\'s draft came back in a box');
    expect(!errors.length, errors.join(' | '));
    return out;
  } finally { report[layout.name] = out; await context.close(); }
}


// The keyboard on a recordings sheet (round 7, M-1): focus is on the sheet's first button at open; Tab through `labels`
// (the sheet's buttons in order) never leaves the sheet and wraps; Shift+Tab goes back. Leaves focus on the first button.
async function keyTour(page, labels) {
  const where = () => page.evaluate(() => { const a = document.activeElement; return { inside: Boolean(a?.closest('[data-recordings-prompt]')), text: (a?.innerText || '').trim(), tag: a?.tagName || '' }; });
  const steps = [];
  const record = async expected => { const now = await where(); steps.push(now); return now.inside && expected.test(now.text); };
  let ok = await record(labels[0]); // at open
  for (let i = 1; i < labels.length; i += 1) { await page.keyboard.press('Tab'); ok = (await record(labels[i])) && ok; }
  await page.keyboard.press('Tab'); ok = (await record(labels[0])) && ok; // wraps to the first
  await page.keyboard.press('Shift+Tab'); ok = (await record(labels[labels.length - 1])) && ok; // and back to the last
  for (let i = labels.length - 2; i >= 0; i -= 1) { await page.keyboard.press('Shift+Tab'); ok = (await record(labels[i])) && ok; }
  return { ok, steps };
}
// Seeds unsent chunks (older than a live recording's 30 s window) straight into IndexedDB, as a page would have saved them.
const seedChunks = (page, items) => page.evaluate(list => new Promise(resolve => {
  const open = indexedDB.open('cordia-lectures', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('chunks', { keyPath: 'key' });
  open.onsuccess = () => { const db = open.result; const tx = db.transaction('chunks', 'readwrite'); list.forEach(item => tx.objectStore('chunks').put({ ...item, blob: new Blob([new Uint8Array(500)]), type: 'audio/webm', startMs: item.seq * 18000, durationMs: 18000, savedAt: Date.now() - 600000 })); tx.oncomplete = () => { db.close(); resolve(); }; };
}), items);
const chunkList = page => page.evaluate(() => new Promise(resolve => {
  const open = indexedDB.open('cordia-lectures', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('chunks', { keyPath: 'key' });
  open.onsuccess = () => { const db = open.result; const req = db.transaction('chunks', 'readonly').objectStore('chunks').getAll(); req.onsuccess = () => { db.close(); resolve(req.result.filter(item => item.recordingId).map(item => ({ key: item.key, owner: item.owner }))); }; };
  open.onerror = () => resolve([]);
}));
const seqs = (recordingId, count, owner) => Array.from({ length: count }, (_, seq) => ({ key: `${recordingId}:${seq}`, recordingId, seq, owner }));
// The lectures API as a mock: chunks answer after `delay` ms (or 503 while `state.down`); every call is listed.
async function lectureMock(context, { delay = 0 } = {}) {
  const state = { calls: [], down: false };
  await context.route(lecturesRoute, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const action = url.pathname.split('/').pop();
    const who = subOf(tokenOf(request)) === USER ? 'A' : subOf(tokenOf(request)) === USER_B ? 'B' : '?';
    if (action !== 'usage') state.calls.push({ action, who, seq: url.searchParams.get('seq'), recording: url.searchParams.get('recording_id'), body: action === 'save' ? request.postData() : '' });
    if (action === 'usage') return route.fulfill({ json: { minutes_left: 84, minutes_limit: 120, metered: true, ready: true } });
    if (action === 'chunk') {
      if (state.down) return route.fulfill({ status: 503, json: { detail: "Transcription isn't set up yet.", code: 'not_configured' } });
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      const seq = Number(url.searchParams.get('seq'));
      return route.fulfill({ json: { seq, start_ms: 0, text: `Part ${seq + 1}: the Krebs cycle turns acetyl groups into carbon dioxide and energy carriers for the cell.` } });
    }
    if (action === 'save') return route.fulfill({ json: { lecture: { id: 'lec-1', title: 'Lecture' } } });
    if (action === 'notes') return route.fulfill({ json: { notes: [] } });
    return route.fulfill({ json: { title: 'Lecture' } });
  });
  return state;
}
const sheetText = page => page.evaluate(() => document.querySelector('[data-recordings-prompt]')?.innerText || '');

async function main() {
  const browser = await chromium.launch();
  const layouts = [
    { name: 'desktop-shell-1440', width: 1440, height: 900, shell: true, touch: false },
    { name: 'desktop-legacy-1440', width: 1440, height: 900, shell: false, touch: false },
    { name: 'phone-390', width: 390, height: 844, shell: true, touch: true },
  ];
  for (const layout of layouts) await check(`A signs out, B signs in on the same tab and sees nothing of A's; A again finds it cleared (${layout.name})`, () => abaRun(browser, layout));

  for (const layout of [layouts[0], layouts[2]]) {
    await check(`token expiry mid-session: the failed refresh signs out and clears A's student data (${layout.name})`, async () => {
      const { context, state } = await setup(browser, layout);
      const page = await context.newPage();
      try {
        await page.goto(BASE + '/login');
        await signIn(page, 'test.student@example.com');
        await go(page, `/guide/${G}`);
        await page.waitForTimeout(2000);
        const before = await dump(page);
        expect(tracesIn(JSON.stringify(before)).length > 0, 'nothing of A\'s stored before expiry');
        // Every API call now answers 401 and the refresh fails (the mock's token grant rejects a refresh).
        state.failRoute = () => ({ status: 401, json: { detail: 'Token expired' } });
        await go(page, '/library');
        await page.waitForFunction(() => !localStorage.getItem('authToken'), null, { timeout: 20000 });
        await page.waitForTimeout(1500);
        const after = await dump(page);
        report[`expiry-${layout.name}`] = { path: await page.evaluate(() => location.pathname), traces: tracesIn(JSON.stringify(after)), local: Object.keys(after.local), session: Object.keys(after.session) };
        expect(!tracesIn(JSON.stringify(after)).length, `left after expiry: ${tracesIn(JSON.stringify(after)).join(', ')}`);
      } finally { await context.close(); }
    });
  }

  await check('sign-out in a second tab: this tab\'s session data and memory go too, and it leaves for the start page', async () => {
    const { context } = await setup(browser, layouts[0]);
    const one = await context.newPage();
    try {
      await one.goto(BASE + '/login');
      await signIn(one, 'test.student@example.com');
      const two = await context.newPage();
      await two.goto(BASE + `/guide/${G}`);
      await two.waitForTimeout(3000);
      // Tab two has its own session data (the page cache, a kept chat).
      await two.evaluate(([user]) => sessionStorage.setItem('cordiaTutorKept', JSON.stringify({ user, at: Date.now(), draft: 'Mitochondria in tab two' })), [USER]);
      const before = await dump(two);
      expect(tracesIn(JSON.stringify(before.session)).length > 0, 'tab two holds nothing of A\'s in its session');
      await signOut(one);
      await two.waitForFunction(() => !/^\/guide\//.test(location.pathname), null, { timeout: 15000 });
      await two.waitForTimeout(1500);
      const after = await dump(two);
      report.secondTab = { path: await two.evaluate(() => location.pathname), session: Object.keys(after.session), local: Object.keys(after.local), traces: tracesIn(JSON.stringify(after)) };
      expect(!tracesIn(JSON.stringify(after)).length, `tab two kept: ${tracesIn(JSON.stringify(after)).join(', ')}`);
    } finally { await context.close(); }
  });

  // ---- Round 6 ----
  // M-1: A's unsent learning events. A click sign-out sends them first with A's token (2 s at most); when the server
  // does not take them they are dropped at sign-out. Either way nothing of A's is ever sent with B's token.
  for (const serverUp of [true, false]) {
    await check(`round 6 M-1: A's unsent learning events ${serverUp ? 'go out with A\'s token at the click sign-out' : 'are dropped when the server is down at sign-out'}; none is ever sent with B's token`, async () => {
      const { context } = await setup(browser, layouts[0]);
      const posts = [];
      let up = serverUp;
      await context.route(/localhost:8000\/learning-events/, async route => {
        const request = route.request();
        const sub = subOf(tokenOf(request));
        posts.push({ who: sub === USER ? 'A' : sub === USER_B ? 'B' : '?', up, signedIn: null, body: request.postData() || '' });
        if (!up) return route.abort();
        return route.fulfill({ json: { logged: true } });
      });
      const page = await context.newPage();
      try {
        await page.goto(BASE + '/login');
        await signIn(page, 'test.student@example.com');
        await go(page, `/learn/${G}`);
        await waitPath(page, /^\/learn\//);
        await page.waitForTimeout(2500);
        await page.locator('[data-agent-target="learn.start"]').click();
        await page.waitForTimeout(1200);
        const option = page.locator('.quiz-option').first();
        if (await option.count()) await option.click();
        await page.waitForTimeout(400);
        const queuedA = await page.evaluate(user => localStorage.getItem(`cordiaLearningQueue:${user}`) || '', USER);
        expect(queuedA.includes(G), `A queued nothing to test with: ${queuedA.slice(0, 120)}`);
        const beforeSignOut = posts.length;
        await signOut(page);
        const atSignOut = posts.slice(beforeSignOut);
        up = true; // B's server is up: anything of A's still around would go now
        await signIn(page, 'bee.other@example.com');
        await go(page, '/home');
        await page.waitForTimeout(9000);
        const keysB = await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('cordiaLearningQueue')));
        const asB = posts.filter(post => post.who === 'B');
        report[`learningEvents-${serverUp ? 'up' : 'down'}`] = { queuedA: queuedA.length, atSignOut: atSignOut.map(post => post.who), all: posts.map(post => `${post.who}${post.up ? '' : '(down)'}`), keysB };
        expect(atSignOut.length > 0 && atSignOut.every(post => post.who === 'A'), `the sign-out sent with A's token: ${atSignOut.map(post => post.who)}`);
        expect(!asB.some(post => post.body.includes(G)), `A's events were sent with B's token: ${asB.length}`);
        expect(!keysB.some(key => key.includes(USER)), `A's queue is still stored: ${keysB}`);
      } finally { await context.close(); }
    });
  }

  // M-2 and L-4: what Search shows, and every other in-memory store (What's new flags, visuals left, the last miss, a
  // carried notice): empty for B, even while B's own lists are still loading.
  await check('round 6 M-2/L-4: B\'s Search, What\'s new flags, visuals left, last miss and carried notice hold nothing of A\'s', async () => {
    const { context } = await setup(browser, layouts[0]);
    await context.route(/\/api\/visual$/, route => route.fulfill({ json: { left: 3, limit: 5 } }));
    const page = await context.newPage();
    try {
      await page.goto(BASE + '/login');
      await signIn(page, 'test.student@example.com');
      await page.evaluate(() => sessionStorage.setItem('cordiaCursorTest', '1'));
      await page.goto(BASE + '/library'); // a load with the test flag on (pages/_app.js installs the memory probe)
      await page.waitForTimeout(2000);
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
      await page.waitForTimeout(2000);
      const searchA = await page.evaluate(() => document.querySelector('[role="dialog"]')?.innerText || '');
      await page.keyboard.press('Escape');
      await page.evaluate(guideId => window.cordiaMemoryFill({ guideId, question: 'Pledge Test question' }), G);
      const memoryA = await page.evaluate(() => window.cordiaMemory());
      expect(tracesIn(searchA).length > 0, `A's Search showed nothing of A's to test with: ${searchA.slice(0, 100)}`);
      for (const [store, value] of Object.entries(memoryA)) expect(value, `A's ${store} was not filled: ${JSON.stringify(value)}`);
      await signOut(page);
      const afterSignOut = await page.evaluate(() => window.cordiaMemory());
      await signIn(page, 'bee.other@example.com');
      // B's own lists load slowly: a kept copy of A's would be all Search could show.
      await context.route(/localhost:8000\/(guides|notes)/, async route => { await new Promise(resolve => setTimeout(resolve, 6000)); return route.fallback(); });
      await go(page, '/home');
      await page.waitForTimeout(1500);
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
      await page.waitForTimeout(800);
      const searchB = await page.evaluate(() => document.querySelector('[role="dialog"]')?.innerText || '');
      const memoryB = await page.evaluate(() => window.cordiaMemory());
      report.memory = { searchA: searchA.slice(0, 200), memoryA, afterSignOut, searchB: searchB.slice(0, 200), memoryB };
      expect(!tracesIn(searchB).length, `B's Search shows A's: ${tracesIn(searchB).join(', ')}`);
      expect(!afterSignOut.search && !afterSignOut.whatsNewUser && !afterSignOut.napkinUsage && !afterSignOut.lastMiss && !afterSignOut.notice, `left after sign-out: ${JSON.stringify(afterSignOut)}`);
      expect(!tracesIn(JSON.stringify(memoryB)).length && !memoryB.lastMiss && !memoryB.notice, `B's memory holds A's: ${JSON.stringify(memoryB).slice(0, 300)}`);
    } finally { await context.close(); }
  });

  await browser.close();

  // M-4 with Jude's rule: A records; the upload fails; A signs out choosing Keep; B signs in: B is not asked and
  // nothing is uploaded; A signs back in: A is asked ("You have 1 recording that hasn't uploaded." Upload now / Later),
  // Upload now sends it with A's token and saves the lecture. A real recording (Chromium's fake microphone).
  const recorder = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  await check('round 6 M-4: A\'s unsent recording: kept at sign-out (Keep), never shown to or uploaded by B, offered to A at the next sign-in and uploaded with A\'s token', async () => {
    const { context } = await setup(recorder, layouts[0]);
    const calls = [];
    let chunkUp = false;
    await context.route(lecturesRoute, async route => {
      const request = route.request();
      const action = new URL(request.url()).pathname.split('/').pop();
      const sub = subOf(tokenOf(request));
      const who = sub === USER ? 'A' : sub === USER_B ? 'B' : '?';
      if (action !== 'usage') calls.push({ action, who, up: chunkUp });
      if (action === 'usage') return route.fulfill({ json: { minutes_left: 84, minutes_limit: 120, metered: true, ready: true } });
      if (action === 'chunk') {
        if (!chunkUp) return route.fulfill({ status: 503, json: { detail: "Transcription isn't set up yet.", code: 'not_configured' } });
        const seq = Number(new URL(request.url()).searchParams.get('seq'));
        return route.fulfill({ json: { seq, start_ms: 0, text: `Part ${seq + 1}: the Krebs cycle turns acetyl groups into carbon dioxide and energy carriers for the cell.` } });
      }
      if (action === 'save') return route.fulfill({ json: { lecture: { id: 'lec-1', title: 'Lecture' } } });
      if (action === 'notes') return route.fulfill({ json: { notes: [] } });
      return route.fulfill({ json: { title: 'Lecture' } });
    });
    const page = await context.newPage();
    const chunksIn = () => page.evaluate(() => new Promise(resolve => {
      const open = indexedDB.open('cordia-lectures', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('chunks', { keyPath: 'key' });
      open.onsuccess = () => { const db = open.result; const req = db.transaction('chunks', 'readonly').objectStore('chunks').getAll(); req.onsuccess = () => { db.close(); resolve(req.result.map(item => ({ key: item.key, owner: item.owner, size: item.blob?.size || 0 }))); }; };
      open.onerror = () => resolve([]);
    }));
    const prompt = () => page.evaluate(() => { const sheet = document.querySelector('[data-recordings-prompt]'); return sheet ? { mode: sheet.getAttribute('data-recordings-prompt'), text: sheet.innerText } : null; });
    const out = {};
    try {
      await page.goto(BASE + '/login');
      await signIn(page, 'test.student@example.com');
      await page.evaluate(user => localStorage.setItem(`cordiaRecordConsent:${user}`, '1'), USER);
      // ---- A records ~22 s (one chunk at least); transcription is down, so the chunk stays saved here ----
      await go(page, '/dashboard');
      await page.waitForTimeout(1500);
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:new', { detail: { mode: 'record' } })));
      await page.locator('.rec-start').waitFor({ timeout: 15000 });
      await page.click('.rec-start');
      await page.locator('.rec-timer').waitFor({ timeout: 15000 });
      await page.waitForTimeout(22000);
      await page.click('.rec-stage button:has-text("Stop")');
      await page.locator('.rec-finishing').first().waitFor({ timeout: 30000 });
      await page.waitForTimeout(2000);
      out.chunksA = await chunksIn();
      expect(out.chunksA.length > 0 && out.chunksA.every(chunk => chunk.owner === USER), `A's chunks with A as owner: ${JSON.stringify(out.chunksA)}`);
      // ---- A leaves the recording (a new page load) and signs out in Settings: asked; chooses Keep ----
      await page.goto(BASE + '/settings');
      const button = page.getByRole('button', { name: 'Sign out' }).last();
      await button.waitFor({ state: 'visible', timeout: 20000 });
      await button.click();
      await page.locator('[data-recordings-prompt="signout"]').waitFor({ timeout: 10000 });
      out.askedAtSignOut = await prompt();
      expect(/You have 1 recording that hasn't uploaded\./.test(out.askedAtSignOut.text) || /You have \d+ recordings that haven't uploaded\./.test(out.askedAtSignOut.text), `the sign-out question: ${out.askedAtSignOut.text}`);
      expect(/Keep (it|them) for next time I sign in/.test(out.askedAtSignOut.text) && /Upload now/.test(out.askedAtSignOut.text), `its buttons: ${out.askedAtSignOut.text}`);
      // Round 7, M-1: the keyboard. Focus is inside the sheet on Keep; Tab and Shift+Tab stay in it (Keep, Upload now);
      // Enter on Keep answers it (Enter works).
      out.signOutKeys = await keyTour(page, [/Keep (it|them) for next time I sign in/, /^Upload now$/]);
      expect(out.signOutKeys.ok, `the sign-out sheet's keyboard: ${JSON.stringify(out.signOutKeys)}`);
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => !localStorage.getItem('authToken'), null, { timeout: 15000 });
      await page.waitForTimeout(800);
      out.chunksAfterSignOut = await chunksIn();
      expect(out.chunksAfterSignOut.length === out.chunksA.length, 'kept: never deleted at sign-out');
      // ---- B signs in on the same tab: not asked, nothing uploaded, A's chunk untouched ----
      chunkUp = true;
      const callsBefore = calls.length;
      await signIn(page, 'bee.other@example.com');
      await go(page, '/dashboard');
      await page.waitForTimeout(12000); // and A's chunks are now older than a live recording's (30 s)
      out.promptForB = await prompt();
      out.callsWhileB = calls.slice(callsBefore);
      out.chunksWhileB = await chunksIn();
      expect(!out.promptForB, `B was asked about A's recording: ${JSON.stringify(out.promptForB)}`);
      expect(!out.callsWhileB.some(call => call.action === 'chunk' || call.action === 'save'), `uploads while B is signed in: ${JSON.stringify(out.callsWhileB)}`);
      expect(out.chunksWhileB.length === out.chunksA.length && out.chunksWhileB.every(chunk => chunk.owner === USER), 'A\'s chunks stay A\'s');
      // ---- A signs back in: asked (Upload now / Later); Upload now sends with A's token and saves the lecture ----
      await signOut(page);
      await signIn(page, 'test.student@example.com');
      // Asked at once, or (a recording from the last 30 s) once it has gone quiet.
      await page.locator('[data-recordings-prompt="signin"]').waitFor({ timeout: 45000 });
      out.askedAtSignIn = await prompt();
      expect(/that hasn't uploaded|that haven't uploaded/.test(out.askedAtSignIn.text) && /Later/.test(out.askedAtSignIn.text) && /Upload now/.test(out.askedAtSignIn.text), `the sign-in question: ${out.askedAtSignIn.text}`);
      // Round 7, M-1: at sign-in focus is on Later (inside the sheet, not the composer behind it); Tab reaches Later and
      // Upload now and wraps; Enter on Upload now uploads.
      out.signInKeys = await keyTour(page, [/^Later$/, /^Upload now$/]);
      expect(out.signInKeys.ok, `the sign-in sheet's keyboard: ${JSON.stringify(out.signInKeys)}`);
      const callsBeforeUpload = calls.length;
      await page.keyboard.press('Tab'); // Later -> Upload now
      expect(await page.evaluate(() => document.activeElement?.innerText.trim()) === 'Upload now', 'Tab reaches Upload now');
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => /Uploaded/.test(document.querySelector('[data-recordings-prompt]')?.innerText || ''), null, { timeout: 60000 });
      out.done = await prompt();
      out.uploadCalls = calls.slice(callsBeforeUpload);
      out.chunksAfterUpload = await chunksIn();
      expect(out.uploadCalls.some(call => call.action === 'chunk') && out.uploadCalls.every(call => call.who === 'A'), `uploaded with A's token only: ${JSON.stringify(out.uploadCalls)}`);
      expect(out.uploadCalls.some(call => call.action === 'save'), 'the lecture was saved');
      expect(!out.chunksAfterUpload.length, `left after the upload: ${JSON.stringify(out.chunksAfterUpload)}`);
      expect(!calls.some(call => call.who === 'B' && (call.action === 'chunk' || call.action === 'save')), 'nothing ever with B\'s token');
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'privacy-recording-uploaded.png') });
    } finally { report.recording = out; await context.close(); }
  });

  // ---- Round 7 ----
  // M-1 (review 6): the sign-in sheet takes focus and keeps it (the home composer mounts just after sign-in and used to
  // keep it); Tab never leaves the sheet; Esc is Later; and when the sheet is opened from a known place, Esc puts focus back.
  await check('round 7 M-1: the sign-in recordings sheet takes focus and keeps it, Tab stays in it, Esc is Later and focus returns', async () => {
    const { context } = await setup(recorder, layouts[0]);
    await lectureMock(context);
    const page = await context.newPage();
    try {
      await page.goto(BASE + '/login');
      await seedChunks(page, seqs('rec-key-aaaaaaaa', 1, USER));
      await signIn(page, 'test.student@example.com');
      await page.locator('[data-recordings-prompt="signin"]').waitFor({ timeout: 15000 });
      await page.waitForTimeout(2500); // the home page has finished mounting (its composer asks for focus too)
      const keys = await keyTour(page, [/^Later$/, /^Upload now$/]);
      expect(keys.ok, `the sign-in sheet's keyboard: ${JSON.stringify(keys.steps)}`);
      await page.keyboard.press('Escape');
      await page.locator('[data-recordings-prompt]').waitFor({ state: 'detached', timeout: 5000 });
      expect((await chunkList(page)).length === 1, 'Later keeps the recording');
      // Opened from a known place (the way a click sign-out opens it): Esc puts focus back there.
      await page.locator('textarea').first().focus();
      const name = () => page.evaluate(() => { const a = document.activeElement; return `${a?.tagName}.${a?.className}#${a?.id}`; });
      const before = await name();
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:ask-unsent-recordings', { detail: { count: 1, answer: () => {}, upload: async () => ({}) } })));
      await page.locator('[data-recordings-prompt="signout"]').waitFor({ timeout: 5000 });
      const signout = await keyTour(page, [/Keep it for next time I sign in/, /^Upload now$/]);
      expect(signout.ok, `the sign-out sheet's keyboard: ${JSON.stringify(signout.steps)}`);
      await page.keyboard.press('Escape');
      await page.locator('[data-recordings-prompt]').waitFor({ state: 'detached', timeout: 5000 });
      const after = await name();
      report.recordingKeys = { signIn: keys.steps, signOut: signout.steps, focusedBefore: before, afterEsc: after };
      expect(before.startsWith('TEXTAREA') && after === before, `Esc = Keep and focus goes back to ${before}: it is on ${after}`);
    } finally { await context.close(); }
  });

  // L-1: two tabs, both asked, both press Upload now at the same moment: each chunk is sent once and one lecture is
  // saved per recording. Both with Web Locks and without them (the marker in IndexedDB).
  for (const mode of ['web-locks', 'markers']) {
    await check(`round 7 L-1: two tabs both press Upload now: every chunk sent once, one lecture per recording (${mode})`, async () => {
      const { context } = await setup(recorder, layouts[0]);
      if (mode === 'markers') await context.addInitScript(() => Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true }));
      const mock = await lectureMock(context, { delay: 900 });
      const one = await context.newPage();
      try {
        await one.goto(BASE + '/login');
        await seedChunks(one, [...seqs('rec-two-aaaaaaaa', 3, USER), ...seqs('rec-two-bbbbbbbb', 2, USER)]);
        await signIn(one, 'test.student@example.com');
        const two = await context.newPage();
        await two.goto(BASE + '/dashboard');
        await one.locator('[data-recordings-prompt="signin"]').waitFor({ timeout: 15000 });
        await two.locator('[data-recordings-prompt="signin"]').waitFor({ timeout: 15000 });
        expect(await one.evaluate(() => navigator.locks === undefined) === (mode === 'markers'), `mode ${mode}: navigator.locks as expected`);
        await Promise.all([one.getByRole('button', { name: 'Upload now' }).click(), two.getByRole('button', { name: 'Upload now' }).click()]);
        const settled = page => page.waitForFunction(() => /Uploaded|Another tab|Nothing was left|stays saved/.test(document.querySelector('[data-recordings-prompt]')?.innerText || ''), null, { timeout: 60000 });
        await Promise.all([settled(one), settled(two)]);
        const texts = [await sheetText(one), await sheetText(two)];
        const sent = mock.calls.filter(call => call.action === 'chunk').map(call => `${call.recording}:${call.seq}`);
        const saves = mock.calls.filter(call => call.action === 'save');
        report[`twoTabs-${mode}`] = { texts, chunks: sent, saves: saves.length };
        expect(sent.length === 5 && new Set(sent).size === 5, `each of the 5 chunks sent exactly once: ${JSON.stringify(sent)}`);
        expect(saves.length === 2, `one lecture per recording: ${saves.length} saves`);
        expect(saves.every(call => /rec-two-(aaaaaaaa|bbbbbbbb)/.test(call.body || '')) && new Set(saves.map(call => (call.body.match(/rec-two-[ab]+/) || [''])[0])).size === 2, `saved under their ids: ${saves.map(call => call.body.slice(-120))}`);
        expect(mock.calls.every(call => call.who === 'A'), 'only A\'s token');
        expect(!(await chunkList(one)).length, 'nothing left saved');
      } finally { await context.close(); }
    });
  }

  // L-2: a recording being recorded in another tab (paused for longer than the 30 s window) is not offered here;
  // once that tab is gone it is.
  await check('round 7 L-2: a recording paused in another tab is not offered while it is still live there, and is once that tab is gone', async () => {
    const { context } = await setup(recorder, layouts[0]);
    const mock = await lectureMock(context);
    mock.down = true; // the chunk stays saved here
    const live = await context.newPage();
    try {
      await live.goto(BASE + '/login');
      await signIn(live, 'test.student@example.com');
      await live.evaluate(user => localStorage.setItem(`cordiaRecordConsent:${user}`, '1'), USER);
      await go(live, '/dashboard');
      await live.waitForTimeout(1500);
      await live.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:new', { detail: { mode: 'record' } })));
      await live.locator('.rec-start').waitFor({ timeout: 15000 });
      await live.click('.rec-start');
      await live.locator('.rec-timer').waitFor({ timeout: 15000 });
      await live.waitForTimeout(21000);
      await live.getByRole('button', { name: 'Pause' }).click();
      await live.waitForTimeout(2000);
      const saved = await chunkList(live);
      expect(saved.length > 0 && saved.every(chunk => chunk.owner === USER), `the paused recording's chunks are saved: ${JSON.stringify(saved)}`);
      await live.waitForTimeout(34000); // past the 30 s window a quiet recording used to be offered after
      const other = await context.newPage();
      await other.goto(BASE + '/dashboard');
      await other.waitForTimeout(4000);
      const asked = await sheetText(other);
      report.liveElsewhere = { whilePaused: asked, chunks: saved.length };
      expect(!asked, `offered while live in the other tab: ${asked}`);
      // Hold the first tab no more: closed (a Web Lock goes with its tab).
      await live.close();
      await other.reload();
      await other.locator('[data-recordings-prompt="signin"]').waitFor({ timeout: 20000 });
      report.liveElsewhere.afterClose = await sheetText(other);
      expect(/1 recording that hasn't uploaded/.test(report.liveElsewhere.afterClose), `offered once that tab is gone: ${report.liveElsewhere.afterClose}`);
    } finally { await context.close(); }
  });

  // Delete account (Jude): the confirm names this account's unsent recordings; deleting the account deletes them (and not B's).
  await check('round 7: the Delete account confirm names the unsent recordings (1, then N) and deleting the account deletes them', async () => {
    const { context } = await setup(recorder, layouts[0]);
    await lectureMock(context);
    await context.route(/localhost:8000\/auth\/account$/, route => route.fulfill({ json: { deleted: true } }));
    const page = await context.newPage();
    const open = async () => {
      await page.getByRole('button', { name: 'Delete account' }).first().click();
      await page.locator('[role="dialog"] #delete-title, #delete-title').waitFor({ timeout: 10000 });
      await page.waitForTimeout(800);
      return page.evaluate(() => document.querySelector('.delete-sheet')?.innerText || '');
    };
    try {
      await page.goto(BASE + '/login');
      await seedChunks(page, seqs('rec-bee-bbbbbbbb', 2, USER_B)); // someone else's: never counted, never deleted
      await signIn(page, 'test.student@example.com');
      await page.goto(BASE + '/settings');
      await page.getByRole('button', { name: 'Delete account' }).first().waitFor({ timeout: 20000 });
      const none = await open();
      expect(!/unsent recording/.test(none), `no recordings, no line: ${none}`);
      await page.getByRole('button', { name: 'Cancel' }).click();
      await seedChunks(page, seqs('rec-del-aaaaaaaa', 2, USER));
      const one = await open();
      expect(/Your 1 unsent recording on this device will also be deleted/.test(one), `one: ${one}`);
      await page.getByRole('button', { name: 'Cancel' }).click();
      await seedChunks(page, seqs('rec-del-cccccccc', 1, USER));
      const many = await open();
      expect(/Your 2 unsent recordings on this device will also be deleted/.test(many), `two: ${many}`);
      report.deleteAccount = { none, one: one.match(/Your .*deleted\./)?.[0], many: many.match(/Your .*deleted\./)?.[0] };
      await page.fill('.delete-sheet input', 'DELETE');
      await page.locator('.delete-confirm').click();
      await page.waitForFunction(() => !localStorage.getItem('authToken'), null, { timeout: 15000 });
      await page.waitForTimeout(800);
      const left = await chunkList(page);
      report.deleteAccount.left = left;
      expect(left.length === 2 && left.every(chunk => chunk.owner === USER_B), `A's recordings deleted, B's kept: ${JSON.stringify(left)}`);
    } finally { await context.close(); }
  });

  // L-6: Upload now at a click sign-out fails: a short note, then the sign-out goes on and the recording stays.
  await check('round 7 L-6: a failed Upload now at sign-out says so before it signs out, and keeps the recording', async () => {
    const { context } = await setup(recorder, layouts[0]);
    const mock = await lectureMock(context);
    mock.down = true;
    const page = await context.newPage();
    try {
      await page.goto(BASE + '/login');
      await seedChunks(page, seqs('rec-fail-aaaaaaaa', 1, USER));
      await signIn(page, 'test.student@example.com');
      await page.locator('[data-recordings-prompt="signin"]').waitFor({ timeout: 15000 });
      await page.keyboard.press('Escape');
      await page.goto(BASE + '/settings');
      const button = page.getByRole('button', { name: 'Sign out' }).last();
      await button.waitFor({ state: 'visible', timeout: 20000 });
      await button.click();
      await page.locator('[data-recordings-prompt="signout"]').waitFor({ timeout: 10000 });
      await page.getByRole('button', { name: 'Upload now' }).click();
      await page.waitForFunction(() => /kept for next time you sign in/.test(document.querySelector('[data-recordings-prompt]')?.innerText || ''), null, { timeout: 30000 });
      const note = await sheetText(page);
      expect(await page.evaluate(() => Boolean(localStorage.getItem('authToken'))), 'still signed in while the note shows');
      report.failedUpload = { note };
      expect(/Couldn't upload\. It's kept for next time you sign in\./.test(note), `the note: ${note}`);
      await page.waitForFunction(() => !localStorage.getItem('authToken'), null, { timeout: 15000 });
      expect((await chunkList(page)).length === 1, 'the recording is kept');
    } finally { await context.close(); }
  });
  await recorder.close();
  if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, 'privacy.json'), JSON.stringify(report, null, 2)); }
  const passed = results.filter(Boolean).length;
  console.log(`\n${passed}/${results.length} privacy checks passed`);
  process.exit(passed === results.length ? 0 : 1);
}
main().catch(error => { console.error(error); process.exit(1); });
