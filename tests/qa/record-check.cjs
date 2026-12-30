// Lecture recording in a real browser (fake microphone), against a local build. /api/lectures/*
// is mocked in the browser (the server route is covered by web/tests/lecture-text.test.mjs):
//   BASE=http://localhost:3100 node tests/qa/record-check.cjs
// Covers: consent, a 2-minute recording with pause/resume and a 30 s network drop, the live
// transcript, Stop finishing fast, Stop never hanging when transcription fails, a clear message
// when transcription isn't set up, Upload recording (small and a large file split into parts),
// a denied microphone, and a recording kept on the device: closed with parts missing, and after a crash;
// nothing kept once the account is deleted.
const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3100';
const CHROME = process.env.CHROME || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function check(name, fn) {
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); if (global.lastPage) await global.lastPage.screenshot({ path: path.join(process.env.SHOTS || '/tmp', 'record-fail.png') }).catch(() => {}); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n')[0].slice(0, 240)}`); }
}

// mode: 'ok' | 'unconfigured' (503) | 'failing' (500)
async function session(browser, { mode = 'ok' } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const state = createState(true);
  state.mode = mode;
  state.chunks = [];
  state.chunkSizes = [];
  await install(context, state);
  await context.route(/localhost:3100\/api\/lectures\/(usage|chunk|notes|title)/, async route => {
    const req = route.request();
    const url = new URL(req.url());
    const action = url.pathname.split('/').pop();
    if (action === 'usage') return route.fulfill({ json: { minutes_left: 84, minutes_limit: 120, metered: true, ready: mode !== 'unconfigured' } });
    if (action === 'chunk') {
      if (state.mode === 'unconfigured') return route.fulfill({ status: 503, json: { detail: "Transcription isn't set up yet.", code: 'not_configured' } });
      if (state.mode === 'failing') return route.fulfill({ status: 500, json: { detail: 'boom' } });
      const seq = Number(url.searchParams.get('seq'));
      state.chunks.push(seq);
      state.chunkSizes.push((req.postDataBuffer() || Buffer.alloc(0)).length);
      expect(req.headers()['x-prompt'] !== undefined, 'no prompt header');
      return route.fulfill({ json: { seq, start_ms: Number(url.searchParams.get('start_ms')), text: `Part ${seq + 1} covers cell energy and how ATP is made in the mitochondria.` } });
    }
    if (action === 'notes') return route.fulfill({ json: { notes: [{ kind: 'exam', text: 'ATP is made in mitochondria', at_ms: 0 }], class_id: state.folders[0]?.id || '' } });
    return route.fulfill({ json: { title: 'Cell Energy and ATP' } });
  });
  const page = await context.newPage();
  global.lastPage = page;
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user]) => { localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem(`cordiaRecordConsent:${user}`, '1'); }, [TOKEN, USER]);
  await page.goto(BASE + '/dashboard');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:new', { detail: { mode: 'record' } })));
  await page.locator('.rec-start').waitFor();
  return { context, page, state };
}

const timer = page => page.locator('.rec-timer').innerText();
const seconds = text => text.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);

(async () => {
  const flags = ['--headless=new', '--use-fake-device-for-media-stream'];
  const browser = await chromium.launch({ executablePath: CHROME, args: [...flags, '--use-fake-ui-for-media-stream'] });

  await check('Consent sheet on first use', async () => {
    const { context, page } = await session(browser);
    await page.evaluate(user => localStorage.removeItem(`cordiaRecordConsent:${user}`), USER);
    await page.click('.rec-start');
    await page.locator('text=I have permission to record this lecture').waitFor();
    expect(await page.locator('.rec button.c-btn--primary').isDisabled(), 'Continue enabled before consent');
    await page.check('.rec-check input');
    await page.click('.rec button.c-btn--primary');
    await page.locator('.rec-timer').waitFor({ timeout: 10000 });
    await context.close();
  });

  await check('No saved consent (or only another account\'s): Record shows the screen and never asks for the microphone', async () => {
    const { context, page } = await session(browser);
    await page.evaluate(user => {
      localStorage.removeItem(`cordiaRecordConsent:${user}`);
      localStorage.setItem('cordiaRecordConsent:someone-else', '1');
      window.__mic = 0;
      const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = options => { window.__mic += 1; return open(options); };
    }, USER);
    await page.click('.rec-start');
    await page.locator('text=I have permission to record this lecture').waitFor();
    await wait(500);
    expect(await page.evaluate(() => window.__mic) === 0, 'the microphone was requested before consent');
    expect(!(await page.locator('.rec-check input').isChecked()), 'the box was already ticked');
    await page.check('.rec-check input');
    await page.click('.rec button.c-btn--primary');
    await page.locator('.rec-timer').waitFor({ timeout: 10000 });
    expect(await page.evaluate(() => window.__mic) === 1, 'the microphone was not requested once after consent');
    await context.close();
  });

  await check('Only Stop ends a recording: Escape, a click outside, other pages, a public page and a refused reload keep it', async () => {
    const { context, page } = await session(browser);
    await page.click('.rec-start');
    await page.locator('.rec-timer').waitFor({ timeout: 10000 });
    const still = async (what, minimized = true) => {
      await wait(400);
      expect(await page.locator('.rec-timer').count() === 1, `${what} ended the recording`);
      expect(await page.locator('.rec-pill').count() === (minimized ? 1 : 0), `${what}: pill ${minimized ? 'missing' : 'shown'}`);
    };
    await page.keyboard.press('Escape');
    await still('Escape');
    await page.locator('.rec-pill').click();
    await still('The pill', false);
    await page.mouse.click(5, 500);
    await still('A click outside');
    for (const url of ['/calendar', '/privacy']) {
      await page.evaluate(to => { window.next.router.push(to); }, url);
      await page.waitForURL('**' + url);
      await still(url);
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `pill${url.replace('/', '-')}.png`) });
    }
    let asked = 0;
    page.on('dialog', dialog => { asked += 1; dialog.dismiss(); });
    await page.reload({ timeout: 1500 }).catch(() => {});
    expect(asked === 1, 'a reload was not questioned');
    await still('A refused reload');
    const before = seconds(await page.locator('.rec-pill-time').innerText());
    await wait(2500);
    expect(seconds(await page.locator('.rec-pill-time').innerText()) > before, 'the clock stopped');
    await context.close();
  });

  await check('An expired sign-in keeps recording, as does signing in again; another account ends it; Sign out ends it', async () => {
    const { context, page } = await session(browser);
    page.on('dialog', dialog => dialog.dismiss()); // the student stays on the page
    const record = async () => { await page.click('.rec-start'); await page.locator('.rec-timer').waitFor({ timeout: 10000 }); };
    const other = await context.newPage();
    await other.goto(BASE + '/privacy');
    const signIn = user => other.evaluate(([token, id]) => {
      if (id) { localStorage.setItem('authToken', token); localStorage.setItem('userId', id); } else { localStorage.removeItem('userId'); localStorage.removeItem('authToken'); }
    }, [TOKEN, user]);
    await record();
    await signIn('');
    await wait(800);
    expect(await page.locator('.rec-timer').count() === 1, 'an expired sign-in ended the recording');
    await page.keyboard.press('Escape');
    await page.evaluate(() => { window.next.router.push('/library'); }); // signed out, the app sends them to the front page
    await page.waitForURL(BASE + '/');
    await wait(400);
    expect(await page.locator('.rec-pill').count() === 1, 'moving to another page after the sign-in expired ended the recording');
    await signIn(USER);
    await wait(800);
    expect(await page.locator('.rec-timer').count() === 1, 'signing in again ended the recording');
    await signIn('someone-else');
    await page.locator('.rec-timer').waitFor({ state: 'detached', timeout: 5000 });
    await context.close();

    const own = await session(browser);
    own.page.on('dialog', dialog => dialog.dismiss());
    await own.page.click('.rec-start');
    await own.page.locator('.rec-timer').waitFor({ timeout: 10000 });
    await own.page.keyboard.press('Escape');
    await own.page.evaluate(() => { window.next.router.push('/settings?section=account'); });
    await own.page.locator('[data-agent-wait="wait.signout"]').first().click();
    const keep = own.page.getByRole('button', { name: /^Keep/ }); // asked about a part not uploaded yet, if there is one
    await Promise.race([keep.click({ timeout: 4000 }).catch(() => {}), own.page.waitForURL(BASE + '/', { timeout: 8000 })]);
    await own.page.waitForURL(BASE + '/', { timeout: 8000 });
    expect(!(await own.page.locator('.rec-timer').count()), 'Sign out left the recorder on');
    await own.context.close();
  });

  await check('Sign out with Upload now, mid-recording: the whole recording is saved as one lecture first', async () => {
    const { context, page, state } = await session(browser);
    const saves = [];
    await context.route(/localhost:3100\/api\/lectures\/save/, route => { saves.push(route.request().postDataJSON()); return route.fulfill({ json: { lecture: { id: 'lecture-1', title: 'T' } } }); });
    page.on('dialog', dialog => dialog.dismiss());
    await page.click('.rec-start');
    await page.locator('.rec-timer').waitFor({ timeout: 10000 });
    await page.locator('.rec-transcript p:has-text("mitochondria")').first().waitFor({ timeout: 30000 });
    await wait(3000);
    await page.keyboard.press('Escape');
    await page.evaluate(() => { window.next.router.push('/settings?section=account'); });
    await page.locator('[data-agent-wait="wait.signout"]').first().click();
    await page.click('[data-recordings-prompt="signout"] button:has-text("Upload now")', { timeout: 10000 });
    await page.waitForURL(BASE + '/', { timeout: 20000 });
    expect(saves.length === 1, `saved ${saves.length} lectures`);
    const last = Math.max(...state.chunks);
    expect(new Set(state.chunks).size === last + 1 && saves[0].segments.map(item => item.text).join(' ').includes(`Part ${last + 1} `), 'the last part is missing');
    expect(!(await page.locator('.rec-timer').count()), 'the recorder is still on');
    const left = await page.evaluate(() => new Promise(resolve => { const open = indexedDB.open('cordia-lectures'); open.onsuccess = () => { const all = open.result.transaction('chunks').objectStore('chunks').getAllKeys(); all.onsuccess = () => resolve(all.result); }; }));
    expect(left.length === 0, `left on the device: ${left}`);
    await context.close();
  });

  await check('The sheet closed while the browser asks for the microphone: Allow records nothing and the microphone is released', async () => {
    const { context, page } = await session(browser);
    await page.evaluate(() => {
      window.__tracks = [];
      const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async options => {
        await new Promise(resolve => { window.__allow = resolve; });
        const stream = await open(options);
        window.__tracks.push(...stream.getTracks());
        return stream;
      };
    });
    await page.click('.rec-start');
    await page.waitForFunction(() => window.__allow);
    await page.click('.new-sheet button[aria-label="Close"]');
    await page.evaluate(() => window.__allow());
    await page.waitForFunction(() => window.__tracks.length === 1);
    await page.waitForFunction(() => window.__tracks.every(track => track.readyState === 'ended'), null, { timeout: 3000 });
    expect(!(await page.locator('.rec-timer').count()), 'it recorded anyway');
    await context.close();
  });

  await check('Record: live transcript within ~12 s; 2 min with pause/resume and a 30 s drop; Stop saves it fast (as a note when lectures are not set up)', async () => {
    const { context, page, state } = await session(browser);
    expect((await page.locator('.rec-note.rec-center').innerText()) === '1 hr 24 min left', 'minutes left not shown');
    await page.click('.rec-start');
    await page.locator('.rec-timer').waitFor({ timeout: 10000 });
    const started = Date.now();
    await page.locator('.rec-transcript p:has-text("Part 1")').waitFor({ timeout: 15000 });
    console.log(`     first transcript after ${((Date.now() - started) / 1000).toFixed(1)} s`);
    await page.keyboard.press('Escape');
    await page.locator('.rec-pill').click({ timeout: 5000 }); // Escape minimizes a recording to its pill, never ends it
    expect(await page.locator('.rec-timer').isVisible(), 'the recorder did not open again from its pill');
    await wait(12000);
    await page.click('.rec-stage button:has-text("Pause")');
    await page.locator('.rec-stage button:has-text("Resume")').waitFor();
    await wait(500);
    const pausedAt = seconds(await timer(page));
    await wait(6000);
    expect(seconds(await timer(page)) === pausedAt, 'clock moved while paused');
    await page.click('.rec-stage button:has-text("Resume")');
    await context.setOffline(true);
    await wait(2000);
    expect(/Offline/.test(await page.locator('.rec-stage').innerText()), 'offline state not shown');
    const before = state.chunks.length;
    await wait(28000);
    expect(state.chunks.length === before, 'uploaded while offline');
    await context.setOffline(false);
    while (seconds(await timer(page)) < 120) await wait(1000);
    const elapsed = seconds(await timer(page));
    const stopAt = Date.now();
    await page.click('.rec-stage button:has-text("Stop")');
    await page.waitForURL(/\/smartnotes\?id=/, { timeout: 30000 });
    const stopSeconds = (Date.now() - stopAt) / 1000;
    console.log(`     ${elapsed} s recorded, ${state.chunks.length} chunks, note ${stopSeconds.toFixed(1)} s after Stop`);
    const sorted = [...state.chunks].sort((a, b) => a - b);
    expect(sorted.every((seq, index) => seq === index), `chunks missing: ${sorted.join(',')}`);
    expect(sorted.length >= Math.ceil((elapsed - 8) / 18) + 1, `only ${sorted.length} chunks for ${elapsed} s`);
    expect(stopSeconds < 15, `Stop took ${stopSeconds} s`);
    // Lectures aren't set up on a local build, so the recording is kept as a note.
    const saved = state.notes[0];
    expect(saved.title === 'Cell Energy and ATP' && /ATP is made in the mitochondria/.test(saved.content), `saved ${saved.title} / ${String(saved.content).slice(0, 80)}`);
    await context.close();
  });

  await check('Transcription not set up: the browser\'s speech recognition takes over; Stop never hangs', async () => {
    const { context, page } = await session(browser, { mode: 'unconfigured' });
    await page.locator('text=Transcribed by your browser').waitFor({ timeout: 10000 });
    expect(await page.locator('button:has-text("Upload recording")').isDisabled(), 'upload needs server transcription');
    await page.click('.rec-start');
    await page.locator('.rec-timer').waitFor({ timeout: 10000 });
    expect(!(await page.locator('.rec-stage .rec-error').count()), 'error shown while recording');
    await page.waitForTimeout(3000);
    const stopAt = Date.now();
    await page.click('.rec-stage button:has-text("Stop")');
    // Headless Chromium hears nothing, so it ends with a clear message, quickly.
    await page.locator('.rec-error:has-text("Nothing was transcribed")').waitFor({ timeout: 10000 });
    expect(Date.now() - stopAt < 8000, 'Stop waited too long');
    await context.close();
  });

  await check('Transcription failing: Stop never hangs; offers Try again after the time limit', async () => {
    const { context, page } = await session(browser, { mode: 'failing' });
    await page.click('.rec-start');
    await page.locator('.rec-timer').waitFor({ timeout: 10000 });
    await wait(10000);
    const stopAt = Date.now();
    await page.click('.rec-stage button:has-text("Stop")');
    await page.locator('button:has-text("Try again")').waitFor({ timeout: 40000 });
    console.log(`     gave up waiting after ${((Date.now() - stopAt) / 1000).toFixed(1)} s`);
    await context.close();
  });

  await check('Close, keep the audio on this device: it is listed under Record, also after a reload, and Upload now saves it', async () => {
    const { context, page, state } = await session(browser, { mode: 'failing' });
    const saves = [];
    await context.route(/localhost:3100\/api\/lectures\/save/, route => { saves.push(route.request().postDataJSON()); return route.fulfill({ json: { lecture: { id: 'lecture-1', title: 'T' } } }); });
    await page.setInputFiles('.rec input[type=file]', { name: 'lecture.mp3', mimeType: 'audio/mpeg', buffer: Buffer.alloc(200000, 1) });
    await page.evaluate(() => { window.dispatchEvent(new Event('offline')); });
    await page.click('button:has-text("Close, keep the audio on this device")', { timeout: 70000 });
    await page.locator('.rec-saved li').waitFor();
    expect(await page.locator('.rec-saved li').count() === 1, 'not listed once');
    const reopen = async () => {
      await page.goto(BASE + '/dashboard');
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:new', { detail: { mode: 'record' } })));
      await page.locator('.rec-saved li').waitFor();
    };
    await reopen();
    await page.locator('[data-recordings-prompt="signin"]').waitFor({ timeout: 35000 }); // offered once, by itself
    await page.click('[data-recordings-prompt] button:has-text("Later")');
    await page.click('.rec-saved button:has-text("Delete")');
    await page.click('.del-sheet button:has-text("Cancel")');
    state.mode = 'ok';
    await page.click('.rec-saved button:has-text("Upload now")');
    await page.locator('.rec-saved button:has-text("Open lecture")').waitFor({ timeout: 20000 });
    expect(saves.length === 1 && /mitochondria/.test(saves[0].transcript), 'the lecture was not saved once with its words');
    expect(await page.locator('.rec-saved li').count() === 0, 'still listed after saving');
    await context.close();
  });

  await check('A crash mid-recording: the words and notes are offered again, to the same account only', async () => {
    const { context, page } = await session(browser);
    await page.click('.rec-start');
    await page.locator('.rec-timer').waitFor({ timeout: 10000 });
    await page.fill('.rec-mine textarea', 'Ask about ATP');
    await page.locator('.rec-transcript p:has-text("mitochondria")').first().waitFor({ timeout: 30000 });
    await wait(1000);
    const next = await context.newPage();
    global.lastPage = next;
    await page.close({ runBeforeUnload: false });
    const saves = [];
    await context.route(/localhost:3100\/api\/lectures\/save/, route => { saves.push(route.request().postDataJSON()); return route.fulfill({ json: { lecture: { id: 'lecture-1', title: 'T' } } }); });
    await next.goto(BASE + '/dashboard');
    await next.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:new', { detail: { mode: 'record' } })));
    await next.locator('.rec-saved li').waitFor();
    await next.click('.rec-saved button:has-text("Upload now")');
    await next.locator('.rec-saved button:has-text("Open lecture")').waitFor({ timeout: 20000 });
    expect(saves[0]?.my_notes === 'Ask about ATP' && /mitochondria/.test(saves[0].transcript), 'words or notes missing');
    await context.close();
  });

  await check('Delete account while recording: nothing of the recording stays on the device', async () => {
    const { context, page } = await session(browser);
    await context.route(/\/auth\/account$/, route => (route.request().method() === 'DELETE' ? route.fulfill({ json: { deleted: true } }) : route.fallback()));
    await page.click('.rec-start');
    await page.locator('.rec-transcript p:has-text("mitochondria")').first().waitFor({ timeout: 30000 });
    await page.click('button:has-text("Minimize")');
    await page.evaluate(() => { window.next.router.push('/settings?section=account'); });
    await page.locator('button:has-text("Delete account")').first().click();
    await page.fill('.delete-sheet input', 'DELETE');
    await page.click('.delete-confirm');
    await page.waitForURL(/deleted=1/, { timeout: 15000 });
    await wait(4000); // the recorder's last part and words arrive late
    const left = await page.evaluate(() => new Promise((resolve, reject) => {
      const open = indexedDB.open('cordia-lectures', 1);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => { const read = open.result.transaction('chunks').objectStore('chunks').getAllKeys(); read.onsuccess = () => resolve(read.result); };
    }));
    expect(left.join() === `gone:${USER}`, `left on the device: ${left.join(', ') || 'nothing, not even the mark'}`);
    await context.close();
  });

  await check('Upload recording: a small file is saved', async () => {
    const { context, page, state } = await session(browser);
    await page.setInputFiles('.rec input[type=file]', { name: 'lecture.mp3', mimeType: 'audio/mpeg', buffer: Buffer.alloc(200000, 1) });
    await page.waitForURL(/\/smartnotes\?id=/, { timeout: 20000 });
    expect(state.chunks.length === 1, `sent ${state.chunks.length} parts`);
    await context.close();
  });

  await check('Upload recording: a long mp3 is split into parts sent in parallel', async () => {
    const { context, page, state } = await session(browser);
    await page.setInputFiles('.rec input[type=file]', { name: 'long-lecture.mp3', mimeType: 'audio/mpeg', buffer: Buffer.alloc(12_000_000, 7) });
    await page.waitForURL(/\/smartnotes\?id=/, { timeout: 60000 });
    expect(state.chunks.length === 4, `sent ${state.chunks.length} parts`);
    expect(state.chunkSizes.every(size => size <= 4_300_000), `part too big: ${Math.max(...state.chunkSizes)}`);
    await context.close();
  });

  await check('Upload tab: an audio file points to Record', async () => {
    const { context, page } = await session(browser);
    await page.click('button[aria-label="Back"]');
    await page.click('.new-option:has-text("Upload")');
    await page.setInputFiles('.new-panel input[type=file]', { name: 'talk.m4a', mimeType: 'audio/mp4', buffer: Buffer.alloc(64) });
    expect(/use Record, then Upload recording/.test(await page.locator('.new-error').innerText()), 'no audio hint');
    await context.close();
  });
  await browser.close();

  const denied = await chromium.launch({ executablePath: CHROME, args: [...flags, '--deny-permission-prompts'] });
  await check('Record: denied microphone shows the help screen', async () => {
    const { context, page } = await session(denied);
    await page.click('.rec-start');
    await page.locator('text=Turn the microphone on').waitFor({ timeout: 10000 });
    expect(await page.locator('svg.mic-help').isVisible(), 'no screenshot');
    await context.close();
  });
  await denied.close();

  const failed = results.filter(ok => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
