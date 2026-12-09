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

  await browser.close();
  if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, 'privacy.json'), JSON.stringify(report, null, 2)); }
  const passed = results.filter(Boolean).length;
  console.log(`\n${passed}/${results.length} privacy checks passed`);
  process.exit(passed === results.length ? 0 : 1);
}
main().catch(error => { console.error(error); process.exit(1); });
