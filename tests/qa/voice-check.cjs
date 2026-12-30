// Tutor voice mode (F11) in a real browser against a local dev server and the mock API (tests/qa/mock-api.cjs).
// The microphone is a stand-in stream made with Web Audio: a spoken-length sound once, then silence, so a turn
// ends on its own after the 800ms of quiet (Chromium's fake capture device hangs on some Macs). The Whisper path
// and /tutor/speak are answered here. Run the app first:
//   npm run dev --prefix web -- -p 3115
//   BASE=http://localhost:3115 SHOTS=dir node tests/qa/voice-check.cjs   (ONLY=regex runs some checks)
// Each check runs in light and dark, at 1440x900 and 390x844, with reduced motion on the phone size.
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3115';
const SHOTS = process.env.SHOTS || '';
const MATRIX = process.env.MATRIX || ''; // the quiz question on Clouds and on a wallpaper, 8 cells (dir)
const DSF = Number(process.env.DSF || 1); // deviceScaleFactor of the screenshots
const CRISIS_REPLY = "I'm really glad you told me, and I'm sorry you're hurting. I'm not able to help with this the way a person can. Please call or text 988 (Suicide & Crisis Lifeline) now, or call 911 if you're in danger. I'm here if you want to keep talking.";
const LINES = ['Tracing water across the membrane', 'Comparing solute on each side', 'Linking osmosis to cell size'];
const REPLY = 'Osmosis is water moving across a membrane toward the side with more solute. Think of it as water following the salt. Cells swell in pure water for that reason.';
const results = [];
let current = null; // the page under test, to say what was on screen when a check fails
const expect = (condition, message) => { if (!condition) throw new Error(message); };
expect.soon = async (done, message) => {
  for (let tries = 0; tries < 60 && !done(); tries += 1) await new Promise(resolve => setTimeout(resolve, 250));
  expect(done(), message);
};

// A mono 16-bit WAV: `parts` is [[seconds, amplitude, hz]], amplitude 0 for silence.
function wav(parts, rate = 16000) {
  const samples = [];
  for (const [seconds, amplitude, hz] of parts) {
    for (let i = 0; i < Math.round(seconds * rate); i += 1) {
      const wobble = 0.6 + 0.4 * Math.sin((2 * Math.PI * 3 * i) / rate); // syllable-like rise and fall
      samples.push(amplitude ? Math.round(amplitude * wobble * 32767 * Math.sin((2 * Math.PI * hz * i) / rate)) : 0);
    }
  }
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((value, index) => data.writeInt16LE(value, index * 2));
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVE', 8); header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

const SPOKEN = wav([[6, 0.25, 330]]);
const SPOKEN_SHORT = wav([[0.5, 0.25, 330]]); // the Tutor's "voice": long enough to catch it speaking

async function check(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) {
    results.push(false);
    const seen = current ? await current.evaluate(() => [document.querySelector('.voice-state')?.textContent, document.querySelector('.voice-heard')?.textContent, document.querySelector('.voice-said')?.textContent].join(' / ')).catch(() => '') : '';
    console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 3).join(' | ').slice(0, 500)}${seen ? `\n     on screen: ${seen}` : ''}`);
  }
}

// The microphone: each getUserMedia call gives a stream that is quiet for 0.6s, "talks" for 1.6s, then stays quiet.
function fakeMicrophone() {
  navigator.mediaDevices.getUserMedia = async () => {
    const context = new AudioContext();
    const tone = context.createOscillator();
    tone.frequency.value = 220;
    const gain = context.createGain();
    const now = context.currentTime;
    gain.gain.setValueAtTime(0, now);
    gain.gain.setValueAtTime(0.5, now + 0.6);
    gain.gain.setValueAtTime(0, now + 2.2);
    window.talkAgain = () => { // one more spoken turn
      gain.gain.setValueAtTime(0.5, context.currentTime + 0.3);
      gain.gain.setValueAtTime(0, context.currentTime + 1.9);
    };
    const out = context.createMediaStreamDestination();
    tone.connect(gain).connect(out);
    tone.start();
    // Talk again on demand (the spoken quiz's later turns): a 1.6s burst from now.
    window.__talk = () => { const t = context.currentTime; gain.gain.setValueAtTime(0.5, t); gain.gain.setValueAtTime(0, t + 1.6); };
    return out.stream;
  };
}

async function session(browser, { width, height, theme, reduced, plan = 'pro', speak = 'ok', chatDelay = 5000, microphone = 'on', transcribe = 'ok', recognizer = false, speakShort = false }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: DSF, reducedMotion: reduced ? 'reduce' : 'no-preference', colorScheme: theme });
  // A blocked microphone: getUserMedia says NotAllowedError, as Chrome, Safari and Firefox do.
  await context.addInitScript(microphone === 'blocked'
    ? () => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError')); }
    : fakeMicrophone);
  // A stand-in for the browser's speech recognition: it "hears" one sentence a moment after it starts.
  if (recognizer) {
    await context.addInitScript(() => {
      window.SpeechRecognition = class {
        start() { setTimeout(() => this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: 'Browser heard this' }], { isFinal: true })] }), 1200); }
        stop() { setTimeout(() => this.onend?.(), 30); }
        abort() {}
      };
    });
  }
  const state = createState(true);
  state.statusLines = LINES;
  state.statusDelay = 300;
  state.chatDelay = chatDelay;
  state.tutorReply = REPLY;
  state.voiceCalls = [];
  await install(context, state);
  const voice = plan === 'free' ? { limit: 0, remaining: 0, used: 0 } : { limit: 150000, remaining: plan === 'limit' ? 40 : 149200, used: 800 };
  await context.route(/localhost:8000\/billing\/status/, route => route.fulfill({ json: {
    plan: plan === 'free' ? 'free' : 'classroom_plus', tier: plan === 'free' ? 'free' : 'pro',
    features: { guide: { used: 1, limit: 3, remaining: 2 }, tutor: { used: 2, limit: 300, remaining: 298 }, voice_characters: voice },
  } }));
  await context.route(/localhost:8000\/tutor\/speak/, route => {
    const body = JSON.parse(route.request().postData() || '{}');
    state.voiceCalls.push(body);
    if (speak === 'paused' && !body.text.includes('988')) return route.fulfill({ status: 503, json: { detail: 'voice_unavailable' } });
    if (speak === 'limit' || plan === 'limit') return route.fulfill({ status: 402, json: { detail: { code: 'limit_reached', feature: 'voice_characters' } } });
    return route.fulfill({ status: 200, body: speakShort ? SPOKEN_SHORT : SPOKEN, headers: { 'content-type': 'audio/wav', 'cache-control': 'no-store' } });
  });
  await context.route(/\/api\/lectures\/transcribe/, route => {
    state.transcribed = (state.transcribed || 0) + 1;
    if (transcribe === 'rate') return route.fulfill({ status: 429, headers: { 'retry-after': '30' }, json: { detail: { code: 'rate_limited', message: 'Wait.' } } });
    if (transcribe === 'cap') return route.fulfill({ status: 402, json: { detail: { code: 'limit_reached', feature: 'voice_turns', limit: 40 } } });
    return route.fulfill({ json: { text: 'Why does water follow salt?' } });
  });
  const page = await context.newPage();
  current = page;
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, mode]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('theme', mode);
  }, [TOKEN, USER, theme]);
  return { context, page, state, problems };
}


// Contrast against the real pixels behind each line: the view's text is made transparent, the page is
// photographed, and each line's colour is laid over the average of the pixels in its box. 4.5:1 (3:1 for large text).
async function contrastProblems(page, scope = '.voice-view') {
  const items = await page.$$eval(`${scope} :is(p, h2, h3, li, span, button)`, nodes => nodes
    .filter(node => !node.closest('.sr-only') && [...node.childNodes].some(child => child.nodeType === 3 && child.textContent.trim()))
    .map(node => {
      const box = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return { text: node.textContent.trim().slice(0, 40), x: box.x, y: box.y, w: box.width, h: box.height, color: style.color, fill: style.webkitTextFillColor, size: parseFloat(style.fontSize), weight: Number(style.fontWeight) };
    })
    .filter(item => item.w > 0 && item.h > 0 && !/rgba\(0, 0, 0, 0\)/.test(item.fill || '')));
  const hide = await page.addStyleTag({ content: `${scope}, ${scope} * { color: transparent !important; -webkit-text-fill-color: transparent !important; } ${scope} svg { opacity: 0 !important; }` });
  await page.waitForTimeout(120);
  const shot = (await page.screenshot()).toString('base64');
  await hide.evaluate(node => node.remove());
  return page.evaluate(async ([png, list]) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width; canvas.height = image.height;
    const draw = canvas.getContext('2d');
    draw.drawImage(image, 0, 0);
    const scale = image.width / window.innerWidth;
    const lum = ([r, g, b]) => [r, g, b].map(v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
    const out = [];
    for (const item of list) {
      const data = draw.getImageData(Math.round(item.x * scale), Math.round(item.y * scale), Math.max(1, Math.round(item.w * scale)), Math.max(1, Math.round(item.h * scale))).data;
      const bg = [0, 0, 0];
      for (let i = 0; i < data.length; i += 4) { bg[0] += data[i]; bg[1] += data[i + 1]; bg[2] += data[i + 2]; }
      const n = data.length / 4;
      const back = bg.map(v => v / n);
      const [r, g, b, a = 1] = item.color.match(/[\d.]+/g).map(Number);
      const text = [r, g, b].map((v, i) => v * a + back[i] * (1 - a));
      const [hi, lo] = [lum(text), lum(back)].sort((x, y) => y - x);
      const ratio = (hi + 0.05) / (lo + 0.05);
      const large = item.size >= 24 || (item.size >= 18.66 && item.weight >= 700);
      if (ratio < (large ? 3 : 4.5)) out.push(`${item.text} ${ratio.toFixed(2)}:1`);
    }
    return out;
  }, [shot, items]);
}

const shot = (page, name) => (SHOTS ? page.screenshot({ path: path.join(SHOTS, `${name}.png`) }) : null);
const stateLine = page => page.$eval('.voice-state', node => node.textContent.trim());

async function openVoice(page) {
  await page.goto(BASE + '/home');
  await page.waitForSelector('.chat-home textarea', { timeout: 30000 });
  await page.waitForSelector('button[aria-label="Start voice mode"]', { timeout: 15000 });
  await page.waitForTimeout(600);
  await page.click('button[aria-label="Start voice mode"]');
  await page.waitForSelector('.voice-view', { timeout: 10000 });
}

const SIZES = [
  { tag: 'desktop', width: 1440, height: 900, reduced: false },
  { tag: 'phone', width: 390, height: 844, reduced: true },
];

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--headless=new', '--autoplay-policy=no-user-gesture-required'] });

  for (const theme of ['light', 'dark']) {
    for (const size of SIZES) {
      const tag = `${size.tag}-${theme}`;

      await check(`${tag}: listening, thinking with the T4b line, speaking, then interrupted with Space`, async () => {
        const { page, state, problems, context } = await session(browser, { ...size, theme });
        await openVoice(page);
        await page.waitForFunction(() => document.querySelector('.voice-state')?.textContent === 'Listening', null, { timeout: 8000 });
        expect(await page.$('.voice-meter[aria-label="Microphone on"]') !== null, 'microphone indicator');
        expect(await page.$eval('.voice-privacy', node => node.textContent) === 'Voice audio is transcribed and not stored.', 'privacy line');
        expect(await page.evaluate(() => document.activeElement?.classList.contains('voice-view')), 'the view holds focus');
        await shot(page, `voice-listening-${tag}`);
        await page.waitForFunction(() => document.querySelector('.voice-state')?.textContent === 'Thinking', null, { timeout: 10000 });
        await page.waitForSelector('.voice-thinking .tutor-line', { timeout: 5000 });
        await page.waitForTimeout(2600);
        const thinking = await page.$eval('.voice-thinking', node => node.textContent);
        expect(LINES.some(item => thinking.includes(item)) || thinking.includes('Reading your question'), `thinking line: ${thinking}`);
        expect(await page.$eval('.voice-heard', node => node.textContent) === 'Why does water follow salt?', 'the student caption');
        expect(await page.$$eval('.voice-view .c-loader', items => items.length) === 0, 'one mark only: the T4b line brings no second mark');
        expect(await page.$eval('.voice-view p.sr-only[aria-live="polite"]', node => node.textContent) === 'You said: Why does water follow salt?', 'what was heard is announced once when Thinking starts');
        await shot(page, `voice-thinking-${tag}`);
        await page.waitForFunction(() => document.querySelector('.voice-state')?.textContent === 'Speaking', null, { timeout: 12000 });
        await page.waitForTimeout(400);
        const said = await page.$eval('.voice-said', node => node.textContent);
        expect(said.startsWith('Osmosis is water moving'), `caption: ${said}`);
        expect(state.voiceCalls[0]?.text === 'Osmosis is water moving across a membrane toward the side with more solute.', `spoke: ${JSON.stringify(state.voiceCalls[0])}`);
        expect(state.voiceCalls[0]?.session_id === 's1' && state.voiceCalls[0]?.voice === 'matilda', 'session and voice sent');
        await shot(page, `voice-speaking-${tag}`);
        const low = await contrastProblems(page);
        expect(!low.length, `contrast while speaking: ${low.join('; ')}`);
        await page.keyboard.press('Space');
        await page.waitForFunction(() => document.querySelector('.voice-state')?.textContent === 'Stopped. Go ahead.', null, { timeout: 3000 });
        expect(await page.evaluate(() => [...document.querySelectorAll('audio')].every(audio => audio.paused)), 'audio stopped');
        await shot(page, `voice-interrupted-${tag}`);
        await page.keyboard.press('Escape');
        await page.waitForSelector('.voice-view', { state: 'detached', timeout: 3000 });
        const thread = await page.$eval('.chat-home-thread', node => node.textContent);
        expect(thread.includes('Why does water follow salt?') && thread.includes('Osmosis is water moving'), 'the exchange is saved as normal messages');
        expect(state.transcribed === 1, `transcribed ${state.transcribed}`);
        expect(!problems.length, problems.join(' | '));
        await context.close();
      });

      await check(`${tag}: past the AI limit the browser voice takes over, and a crisis reply still gets the Tutor's voice`, async () => {
        const { page, state, problems, context } = await session(browser, { ...size, theme, speak: 'paused', chatDelay: 400 });
        const crisis = 'You matter. Call or text 988 any time.';
        state.chatReply = () => (state.voiceCalls.length ? { answer: crisis, crisis: true } : { answer: 'Water follows the salt.' });
        await openVoice(page);
        await page.waitForSelector('.voice-note', { timeout: 15000 });
        await page.waitForFunction(() => /listening/i.test(document.querySelector('.voice-state')?.textContent || ''), null, { timeout: 15000 });
        await page.evaluate(() => window.talkAgain());
        await expect.soon(() => state.voiceCalls.some(call => call.text.includes('988')), 'the crisis reply never asked for the Tutor voice');
        expect(!problems.length, problems.join(' | '));
        await context.close();
      });

      await check(`${tag}: at the limit the browser voice takes over with a one-line note`, async () => {
        const { page, problems, context } = await session(browser, { ...size, theme, plan: 'limit', chatDelay: 400 });
        await openVoice(page);
        await page.waitForSelector('.voice-note', { timeout: 15000 });
        const note = await page.$eval('.voice-note', node => node.textContent);
        expect(note === "You've used this month's Tutor voice, so your browser's voice is speaking.", note);
        await shot(page, `voice-limit-${tag}`);
        const low = await contrastProblems(page);
        expect(!low.length, `contrast at the limit: ${low.join('; ')}`);
        expect(!problems.length, problems.join(' | '));
        await context.close();
      });

      await check(`${tag}: a blocked microphone says how to allow it`, async () => {
        const { page, context } = await session(browser, { ...size, theme, microphone: 'blocked' });
        await openVoice(page);
        await page.waitForSelector('.voice-problem', { timeout: 10000 });
        const text = await page.$eval('.voice-problem', node => node.textContent);
        expect(text.includes("Cordia can't hear you") && text.includes('Try again'), text);
        expect(await stateLine(page) === 'Microphone off' && await page.$('.voice-meter') === null, 'indicator says off');
        await shot(page, `voice-blocked-${tag}`);
        const low = await contrastProblems(page);
        expect(!low.length, `contrast when blocked: ${low.join('; ')}`);
        await page.click('.voice-end');
        await page.waitForSelector('.voice-view', { state: 'detached', timeout: 3000 });
        await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Start voice mode', null, { timeout: 2000 })
          .catch(() => { throw new Error('focus back on the voice button'); });
        await context.close();
      });

      await check(`${tag}: End during Thinking puts focus back on the voice button, which is aria-disabled and never disabled`, async () => {
        const { page, context, problems } = await session(browser, { ...size, theme });
        await openVoice(page);
        await page.waitForFunction(() => document.querySelector('.voice-state')?.textContent === 'Thinking', null, { timeout: 10000 });
        await page.click('.voice-end');
        await page.waitForSelector('.voice-view', { state: 'detached', timeout: 3000 });
        await page.waitForTimeout(150);
        const focused = await page.evaluate(() => {
          const active = document.activeElement;
          return { label: active?.getAttribute('aria-label'), disabled: active?.disabled, ariaDisabled: active?.getAttribute('aria-disabled'), inComposer: Boolean(active?.closest('.composer')), plus: Boolean(active?.closest('.composer-plus')) };
        });
        // The docked chat bar (768px and wider) opens voice mode from its + menu, so focus goes back to + (Composer.js);
        // elsewhere it goes back to the voice button, which stays aria-disabled while the Tutor is busy.
        if (focused.plus) expect(focused.inComposer && focused.disabled === false, `focus: ${JSON.stringify(focused)}`);
        else {
          expect(focused.inComposer && focused.label === 'Start voice mode', `focus: ${JSON.stringify(focused)}`);
          expect(focused.disabled === false && focused.ariaDisabled === 'true', `the button while the Tutor is busy: ${JSON.stringify(focused)}`);
        }
        // A press on it while the Tutor is busy does nothing.
        await page.keyboard.press('Enter');
        await page.waitForTimeout(300);
        expect(await page.$('.voice-view') === null, 'an aria-disabled voice button does not start voice mode');
        expect(!problems.length, problems.join(' | '));
        await context.close();
      });

      if (!size.reduced) {
        await check(`${tag}: End during the fade-in turns the view around from where it is, never to full opacity first`, async () => {
          const { page, context } = await session(browser, { ...size, theme });
          await page.goto(BASE + '/home');
          await page.waitForSelector('button[aria-label="Start voice mode"]', { timeout: 30000 });
          await page.waitForTimeout(600);
          const seen = await page.evaluate(async () => {
            const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
            document.querySelector('button[aria-label="Start voice mode"]').click();
            let view = null;
            while (!view) { await frame(); view = document.querySelector('.voice-view'); }
            // Mid fade-in: after the first frame that shows the view part way up (a cold page can be slow to start it).
            let before = 0;
            for (let i = 0; i < 60 && before <= 0.2; i += 1) { await frame(); before = Number(getComputedStyle(view).opacity); }
            document.querySelector('.voice-end').click();
            const after = [];
            for (let i = 0; i < 8 && document.querySelector('.voice-view'); i += 1) { await frame(); after.push(Number(getComputedStyle(view).opacity)); }
            return { before, after };
          });
          expect(seen.before > 0 && seen.before < 0.95, `mid fade-in: ${JSON.stringify(seen)}`);
          // Frames can be slow here (the entrance keeps running until the next one is drawn), so the exit may start a little
          // above where the last frame showed. What it must never do is jump to full opacity first, as a keyframe exit did.
          const peak = Math.max(...seen.after);
          expect(peak < 0.95, `the exit jumped up to ${peak}: ${JSON.stringify(seen)}`);
          const turn = seen.after.indexOf(peak);
          expect(seen.after.slice(turn).every((value, index, list) => index === 0 || value <= list[index - 1] + 0.001), `the exit is steady once it turns: ${JSON.stringify(seen)}`);
          expect(seen.after[seen.after.length - 1] <= 0.45, `fading out: ${JSON.stringify(seen)}`);
          await context.close();
        });
      }

      for (const [transcribe, line] of [['cap', "You've used this month's voice listening. Type your message instead."], ['rate', 'That was a lot of voice turns in a minute. Wait a moment and try again, or type instead.']]) {
        await check(`${tag}: transcribe ${transcribe === 'cap' ? 'at the monthly cap (402)' : 'over the rate (429)'} without browser recognition says why in one line`, async () => {
          const { page, state, context, problems } = await session(browser, { ...size, theme, transcribe });
          await openVoice(page);
          await page.waitForSelector('.voice-note.is-error', { timeout: 12000 });
          expect(await page.$eval('.voice-note.is-error', node => node.textContent) === line, 'one line');
          expect(await page.evaluate(() => document.querySelector('.voice-view') !== null), 'voice mode stays open (the Tutor was not out of messages)');
          expect(!state.tutor.messages.some(message => message.role === 'user'), 'nothing was sent to the Tutor');
          await shot(page, `voice-transcribe-${transcribe}-${tag}`);
          const low = await contrastProblems(page);
          expect(!low.length, `contrast: ${low.join('; ')}`);
          expect(!problems.length, problems.join(' | '));
          await context.close();
        });
      }

      for (const [transcribe, line] of [['cap', 'is writing down what you say'], ['rate', 'wrote this one down']]) {
        await check(`${tag}: the note about the browser writing words down (${transcribe}) goes when the crisis card shows`, async () => {
          const { page, state, context, problems } = await session(browser, { ...size, theme, transcribe, recognizer: true, chatDelay: 2500, speakShort: true });
          state.chatReply = () => ({ answer: CRISIS_REPLY, crisis: true });
          await openVoice(page);
          await page.waitForSelector('.voice-note', { timeout: 14000 });
          expect((await page.$eval('.voice-note', node => node.textContent)).includes(line), 'the note shows while the Tutor thinks');
          await page.waitForSelector('.voice-crisis .crisis-reply', { timeout: 15000 });
          expect(!(await page.$('.voice-note')), 'gone while the reply is spoken');
          await page.waitForFunction(() => document.querySelector('.voice-view')?.classList.contains('is-resting'), null, { timeout: 20000 });
          expect(!(await page.$('.voice-note')), 'still gone after it');
          expect(state.voiceCalls.some(call => call.text.includes('988')), 'the reply was spoken');
          expect(!problems.length, problems.join(' | '));
          await shot(page, `voice-crisis-no-note-${transcribe}-${tag}`);
          await context.close();
        });
      }
      await check(`${tag}: transcribe at the cap falls back to the browser's recognition, with a note, and the turn goes to the Tutor`, async () => {
        const { page, state, context, problems } = await session(browser, { ...size, theme, transcribe: 'cap', recognizer: true, chatDelay: 800 });
        await openVoice(page);
        await page.waitForSelector('.voice-note', { timeout: 14000 });
        await page.waitForFunction(() => document.querySelector('.voice-heard')?.textContent === 'Browser heard this', null, { timeout: 12000 });
        expect(await page.$eval('.voice-note', node => node.textContent) === "You've used this month's voice listening, so your browser is writing down what you say.", 'one-line note');
        await page.waitForFunction(() => document.querySelector('.voice-state')?.textContent === 'Speaking', null, { timeout: 12000 });
        await page.waitForTimeout(3200); // a second turn: the audio is no longer sent once the cap is known
        expect(state.transcribed === 1, `audio was sent ${state.transcribed} times`);
        expect(!problems.length, problems.join(' | '));
        await context.close();
      });

      for (const plan of ['pro', 'free']) {
        await check(`${tag}: Settings › Tutor voice picker (${plan})`, async () => {
          const { page, context, problems } = await session(browser, { ...size, theme, plan });
          await page.goto(BASE + '/settings?section=tutor');
          await page.waitForSelector('#tutor-voice-title', { timeout: 30000 });
          await page.waitForTimeout(800);
          const radios = await page.$$eval('[aria-labelledby="tutor-voice-title"] [role="radio"]', items => items.map(item => item.textContent));
          expect(radios.join(',') === 'Matilda,Eric,Alice,George', radios.join(','));
          const hear = await page.$('text=Hear Matilda');
          expect(plan === 'pro' ? Boolean(hear) : !hear, 'Hear button only with the cloud voice');
          // force: Playwright treats an aria-disabled button as not clickable and would wait; a student's click is what is tested.
          await page.click('[aria-labelledby="tutor-voice-title"] [role="radio"]:has-text("Alice")', { force: true });
          if (plan === 'free') {
            expect(await page.evaluate(() => localStorage.getItem('cordiaTutorVoice')) === null, 'Free: the picker is preview-only, nothing is saved');
            const states = await page.$$eval('[aria-labelledby="tutor-voice-title"] [role="radio"]', items => items.map(item => [item.getAttribute('aria-disabled'), item.disabled, item.getAttribute('aria-checked')].join('/')));
            expect(states.join(',') === 'true/false/true,true/false/false,true/false/false,true/false/false', `radios: ${states.join(',')}`);
            expect(await page.$eval('[aria-labelledby="tutor-voice-title"]', node => node.getAttribute('aria-describedby')) === 'tutor-voice-note', 'described by the note that says why');
            expect(await page.$eval('#tutor-voice-note', node => /come with Pro/.test(node.textContent)), 'the existing explanation');
          } else {
            expect(await page.evaluate(() => localStorage.getItem('cordiaTutorVoice')) === 'alice', 'saved on the device');
          }
          // The four voices: one row on a wide screen; two rows of two at phone width, never three and one on its own.
          const rows = await page.$$eval('[aria-labelledby="tutor-voice-title"] [role="radio"]', items => {
            const tops = items.map(item => Math.round(item.getBoundingClientRect().top));
            return [...new Set(tops)].map(top => tops.filter(value => value === top).length);
          });
          expect(size.width > 520 ? rows.join() === '4' : rows.join() === '2,2', `voice rows: ${rows.join()}`);
          await page.$eval('#tutor-voice-title', node => node.closest('.settings-card').scrollIntoView({ block: 'center' }));
          await shot(page, `settings-tutor-${plan}-${tag}`);
          await page.$eval('#tutor-voice-title', node => node.closest('.settings-card').classList.add('qa-voice-card'));
          const low = await contrastProblems(page, '.qa-voice-card');
          expect(!low.length, `contrast in the voice card: ${low.join('; ')}`);
          expect(!problems.length, problems.join(' | '));
          await context.close();
        });
      }
    }
  }

  // "Open my flashcards": the reply is said to its end, then the view steps aside while Cordia's cursor goes there through the
  // real app, and voice mode closes once it is on its way to another page. Esc stops the cursor and voice mode goes on.
  for (const theme of ['light', 'dark']) {
    for (const size of SIZES) {
      const tag = `${size.tag}-${theme}`;
      const open = { answer: 'Opening the flashcards for Informational interviews. They start with what you missed.', action: 'navigate', link: { href: '/flashcards/g1', label: 'Informational interviews' }, pane: { tool: 'flashcards', guide_id: 'g1', title: 'Informational interviews' } };
      const aside = page => page.waitForFunction(() => document.querySelector('.voice-view.is-aside') && document.querySelector('.agent-cursor-layer.is-shown'), null, { timeout: 15000 });

      await check(`${tag}: cursor: the reply is said, then the cursor is seen opening the page`, async () => {
        const { page, state, problems, context } = await session(browser, { ...size, theme, chatDelay: 300, speakShort: true });
        state.chatReply = () => open;
        await openVoice(page);
        await page.waitForFunction(() => document.querySelector('.voice-state')?.textContent === 'Speaking', null, { timeout: 12000 });
        expect(await page.$('.agent-cursor-top') === null, 'nothing moves while Cordia talks');
        await aside(page);
        expect(state.voiceCalls.length === 2, `both sentences were said: ${state.voiceCalls.length}`);
        await page.waitForTimeout(250);
        expect(await page.$eval('.voice-view', node => getComputedStyle(node).opacity) === '0', 'the view is out of the way');
        expect(await page.$eval('.voice-aside', node => node.textContent) === 'Listening', 'the microphone is said to be on');
        const boxes = await page.$$eval('.voice-aside, .agent-cursor-top, .cordia-cursor-note.is-floating', nodes => nodes.map(node => node.getBoundingClientRect()).map(box => [box.top, box.bottom, box.left, box.right]));
        expect(boxes.every(([top, bottom, left, right], index) => left >= 0 && right <= size.width && boxes.every((other, at) => at === index || bottom <= other[0] || top >= other[1])), `the lines don't overlap: ${JSON.stringify(boxes)}`);
        const low = await contrastProblems(page, '.voice-aside');
        expect(!low.length, `contrast: ${low.join('; ')}`);
        await shot(page, `voice-cursor-${tag}`);
        await page.waitForFunction(() => !document.querySelector('.voice-view') && !document.querySelector('.voice-aside') && /^\/(library|guide|flashcards)/.test(location.pathname), null, { timeout: 15000 });
        expect(!problems.length, problems.join(' | '));
        await context.close();
      });

      await check(`${tag}: cursor: Esc stops it, voice mode is back and still listening`, async () => {
        const { page, state, context } = await session(browser, { ...size, theme, chatDelay: 300, speakShort: true });
        state.chatReply = () => open;
        await openVoice(page);
        await aside(page);
        await page.keyboard.press('Escape');
        await page.waitForSelector('.voice-view:not(.is-aside)', { timeout: 2000 });
        await page.waitForTimeout(700);
        expect(await page.$eval('.voice-view', node => getComputedStyle(node).opacity) === '1', 'the view is back');
        expect(await stateLine(page) === 'Listening', `state: ${await stateLine(page)}`);
        expect(new URL(page.url()).pathname === '/chat/s1', `no page opened: ${page.url()}`);
        await context.close();
      });

      // The place sits in the sidebar's More: the cursor opens it, the student stops, and the menu it left open is under the view.
      if (size.tag === 'desktop') await check(`${tag}: cursor: a menu it opened never covers voice mode, and a tap that stops it presses nothing`, async () => {
        const { page, state, context } = await session(browser, { ...size, width: 1280, height: 720, theme, chatDelay: 300, speakShort: true });
        state.chatReply = () => ({ answer: 'Opening Assistant.', action: 'navigate', link: { href: '/assistant', label: 'Assistant' } });
        await openVoice(page);
        await aside(page);
        await page.waitForSelector('.c-shell-menu.is-open', { timeout: 8000 });
        await page.mouse.click(120, 275); // over the sidebar's own links
        await page.waitForSelector('.voice-view:not(.is-aside)', { timeout: 2000 });
        await page.waitForTimeout(600);
        const covered = await page.evaluate(() => { let out = 0; for (let x = 20; x < innerWidth; x += 40) for (let y = 20; y < innerHeight; y += 40) if (!document.elementFromPoint(x, y)?.closest('.voice-view')) out += 1; return out; });
        expect(covered === 0, `points of the view under something else: ${covered}`);
        expect(new URL(page.url()).pathname === '/chat/s1', `nothing was pressed: ${page.url()}`);
        expect(await page.evaluate(() => document.activeElement?.classList.contains('voice-view')), 'the view holds focus again');
        await context.close();
      });

      // A slow page: nothing is pressed until it has loaded, so talking (or Esc) meanwhile keeps the student in voice mode.
      if (theme === 'light') await check(`${tag}: cursor: on a slow page the student can still stop it, and no page opens after`, async () => {
        const { page, state, context } = await session(browser, { ...size, theme, chatDelay: 300, speakShort: true });
        state.chatReply = () => open;
        await openVoice(page);
        let slow = 0;
        await page.waitForFunction(() => location.pathname === '/chat/s1' && document.querySelector('.voice-state')?.textContent === 'Speaking', null, { timeout: 12000 });
        await context.route(/_next\/static\/(chunks|css).*/, async route => { slow += 1; await new Promise(done => setTimeout(done, 6000)); return route.continue().catch(() => {}); });
        await page.waitForFunction(() => document.querySelector('.voice-state')?.textContent === 'Listening', null, { timeout: 12000 });
        await page.waitForTimeout(700);
        expect(slow > 0, 'the page is still loading');
        expect(await page.$('.voice-view:not(.is-aside)'), 'voice mode stays in view while it loads');
        await page.keyboard.press('Shift+Tab');
        await page.waitForTimeout(7500);
        expect(await page.$('.voice-view') && new URL(page.url()).pathname === '/chat/s1', `no page opened after the stop: ${page.url()}`);
        await context.close();
      });

      // Files that take too long, or are gone (a new version is out): nothing is pressed, whichever page on the way they belong to,
      // so Next's full page load never takes the student off voice mode, or off a 988 reply.
      if (theme === 'light') for (const [what, answer, moved] of [['too slow', null], ['gone', 404], ['gone, asked for at its old address,', 404, true]]) {
        await check(`${tag}: cursor: a page whose files are ${what} is not opened, and voice mode goes on`, async () => {
          const { page, state, context } = await session(browser, { ...size, theme, chatDelay: 300, speakShort: true });
          state.chatReply = () => (moved ? { answer: 'Opening Canvas.', action: 'navigate', link: { href: '/canvas', label: 'Canvas' } } : open);
          await openVoice(page);
          await page.waitForFunction(() => location.pathname === '/chat/s1' && document.querySelector('.voice-state')?.textContent === 'Speaking', null, { timeout: 12000 });
          // The old address itself loads: it is the page it sends on to that can't.
          if (moved) await page.evaluate(() => window.next.router.pageLoader.loadPage('/canvas'));
          let loads = 0;
          page.on('load', () => { loads += 1; });
          await context.route(/_next\/static\/(chunks|css).*/, async route => {
            if (answer) return route.fulfill({ status: answer, body: '' });
            await new Promise(done => setTimeout(done, 20000));
            return route.continue().catch(() => {});
          });
          await page.waitForFunction(() => /didn't open/.test(document.querySelector('.voice-note')?.textContent || ''), null, { timeout: 14000 });
          expect(await page.$('.voice-view:not(.is-aside)') && await stateLine(page) === 'Listening', 'voice mode goes on');
          await page.waitForTimeout(6000);
          expect(await page.$('.voice-view') && loads === 0 && new URL(page.url()).pathname === '/chat/s1', `no page opened later: ${page.url()}, ${loads} loads`);
          await page.evaluate(() => window.__talk());
          await page.waitForFunction(() => !document.querySelector('.voice-note'), null, { timeout: 8000 });
          await context.close();
        });
      }

      if (theme === 'light') await check(`${tag}: cursor: a page on the way whose files are gone is passed by, with no full page load`, async () => {
        const { page, state, context } = await session(browser, { ...size, theme, chatDelay: 300, speakShort: true });
        state.chatReply = () => open;
        await page.waitForFunction(() => self.__BUILD_MANIFEST); // the sidebar's links load ahead, so the files are gone from the start
        const own = await page.evaluate(() => { const files = self.__BUILD_MANIFEST || {}; const kept = files['/flashcards/study'] || []; return (files['/library'] || []).filter(file => !kept.includes(file)); });
        expect(own.length > 0, 'the Library page has files of its own');
        let refused = 0;
        let loads = 0;
        page.on('load', () => { loads += 1; });
        await context.route(url => own.some(file => decodeURI(url.pathname).endsWith(decodeURI(file))), route => { refused += 1; return route.fulfill({ status: 404, body: '' }); });
        await openVoice(page);
        loads = 0;
        await page.waitForFunction(() => location.pathname.startsWith('/flashcards') && !document.querySelector('.voice-view'), null, { timeout: 25000 });
        expect(refused > 0 && loads === 0, `refused ${refused}, full page loads ${loads}`);
        await context.close();
      });

      await check(`${tag}: cursor: an interrupted reply opens nothing`, async () => {
        const { page, state, context } = await session(browser, { ...size, theme, chatDelay: 300 });
        state.chatReply = () => open;
        await openVoice(page);
        await page.waitForFunction(() => document.querySelector('.voice-state')?.textContent === 'Speaking', null, { timeout: 12000 });
        await page.waitForTimeout(300);
        await page.keyboard.press('Space');
        await page.waitForTimeout(2500);
        expect(await page.$('.voice-view:not(.is-aside)') && new URL(page.url()).pathname === '/chat/s1', `stayed in voice mode: ${page.url()}`);
        await context.close();
      });
    }
  }

  // A spoken quiz: "Quiz me on ..." is asked out loud inside voice mode (never a page), the answer is marked, and the
  // transcript is saved. The mock answers /chat with the reply that opens the Quiz (as the backend's open_tool does)
  // and the three /tutor/voice-quiz routes (backend/routers/voice_quiz.py).
  for (const theme of ['light', 'dark']) {
    for (const size of SIZES) {
      const tag = `${size.tag}-${theme}`;
      await check(`${tag}: quiz me out loud stays in voice mode, asks, marks, and saves both sides`, async () => {
        const { page, state, problems, context } = await session(browser, { ...size, theme, chatDelay: 300, speakShort: true });
        state.chatReply = () => ({ answer: 'Opening Quiz for Informational interviews.', action: 'navigate', link: { href: '/quiz/g1', label: 'Informational interviews' }, pane: { tool: 'quiz', guide_id: 'g1', title: 'Informational interviews' } });
        const QUESTIONS = ['What is an informational interview?', 'Who should you thank afterwards?'];
        state.quizTurns = [];
        await context.route(/localhost:8000\/tutor\/voice-quiz\/start/, route => {
          const say = `Quiz out loud on Informational interviews, 2 questions. Say stop any time. Question 1. ${QUESTIONS[0]}`;
          state.quizSaved = [{ role: 'ai', text: say }];
          return route.fulfill({ json: { title: 'Informational interviews', order: [0, 1], total: 2, say, saved: true } });
        });
        await context.route(/localhost:8000\/tutor\/voice-quiz\/turn/, route => {
          const body = JSON.parse(route.request().postData() || '{}');
          state.quizTurns.push(body);
          const say = body.next_concept == null ? 'Right. That was the last question. You got 2 of 2 right. Want a quick summary of what to review?'
            : `Right. You named the purpose of the conversation. Question 2. ${QUESTIONS[1]}`;
          state.quizSaved.push({ role: 'user', text: body.heard }, { role: 'ai', text: say });
          return route.fulfill({ json: { crisis: false, say, credit: 1, saved: true } });
        });
        await openVoice(page);
        await page.waitForFunction(() => document.querySelector('.voice-quiz-step')?.textContent === 'Question 1 of 2', null, { timeout: 20000 });
        expect(await page.$('.voice-view'), 'still in voice mode');
        expect(/^\/(home|chat\/s1)$/.test(new URL(page.url()).pathname), `did not navigate: ${page.url()}`);
        await page.waitForFunction(() => document.querySelector('.voice-said')?.textContent.includes('Quiz out loud') || document.querySelector('.voice-said')?.textContent.includes('What is an informational'), null, { timeout: 10000 });
        await shot(page, `voice-quiz-question-${tag}`);
        await page.waitForFunction(() => document.querySelector('.voice-state')?.textContent === 'Listening', null, { timeout: 60000 });
        await page.evaluate(() => window.__talk());
        await page.waitForFunction(() => document.querySelector('.voice-verdict'), null, { timeout: 40000 });
        expect(await page.$eval('.voice-verdict', node => node.textContent) === 'Right', 'the verdict shows');
        await page.waitForFunction(() => /Who should you thank/.test(document.querySelector('.voice-said')?.textContent || ''), null, { timeout: 15000 });
        await shot(page, `voice-quiz-feedback-${tag}`);
        const low = await contrastProblems(page);
        expect(!low.length, `contrast in the quiz: ${low.join('; ')}`);
        expect(state.quizTurns[0]?.kind === 'answer' && state.quizTurns[0]?.heard === 'Why does water follow salt?' && state.quizTurns[0]?.concept === 0, `turn body: ${JSON.stringify(state.quizTurns[0])}`);
        expect(state.quizSaved.length >= 3, 'both sides were saved');
        expect(/^\/(home|chat\/s1)$/.test(new URL(page.url()).pathname), 'never navigated');
        expect(!problems.length, problems.join(' | '));
        await context.close();
      });
    }
  }

  // The microphone button: off really stops the microphone (every track ended), a reply in progress finishes and then
  // nothing listens, and only the button turns it on. `mics` is every microphone stream the page was given.
  const watchMicrophones = page => page.addInitScript(() => {
    window.mics = [];
    const given = navigator.mediaDevices.getUserMedia;
    navigator.mediaDevices.getUserMedia = async (...args) => { if (window.slowMicrophone) await new Promise(done => setTimeout(done, window.slowMicrophone)); const stream = await given(...args); window.mics.push(stream); return stream; };
  });
  const liveMics = page => page.evaluate(() => window.mics.filter(stream => stream.getTracks().some(track => track.readyState === 'live')).length);
  const inPhase = (page, name, timeout = 15000) => page.waitForSelector(`.voice-view.is-${name}`, { timeout });
  for (const theme of ['light', 'dark']) {
    const size = theme === 'light' ? SIZES[0] : SIZES[1];
    const tag = `${size.tag}-${theme}`;
    await check(`${tag}: microphone button while listening: off for real, tap and Space leave it off, the button turns it on`, async () => {
      const { page, state, problems, context } = await session(browser, { ...size, theme });
      await watchMicrophones(page);
      await openVoice(page);
      await inPhase(page, 'listening');
      await page.click('button.voice-mic');
      await inPhase(page, 'muted');
      expect(await liveMics(page) === 0, 'every track stopped');
      const given = await page.evaluate(() => window.mics.length);
      expect(await page.evaluate(() => document.activeElement?.classList.contains('voice-view')), 'after a click Space belongs to the view again');
      await page.keyboard.press('Space');
      await page.mouse.click(size.width / 2, 40);
      await page.waitForTimeout(2500);
      expect(await page.$('.voice-view.is-muted') !== null && await page.evaluate(() => window.mics.length) === given, 'nothing but the button turned it on');
      expect(!state.transcribed, 'the turn being heard was dropped');
      await shot(page, `voice-muted-${tag}`);
      const low = await contrastProblems(page);
      expect(!low.length, `contrast: ${low.join('; ')}`);
      await page.click('button.voice-mic');
      await inPhase(page, 'listening');
      expect(await liveMics(page) === 1, 'one live microphone');
      expect(!problems.length, problems.join(' | '));
      await context.close();
    });

    await check(`${tag}: microphone button during a reply: the reply finishes, then rests; back on during a reply, it listens after`, async () => {
      const { page, state, problems, context } = await session(browser, { ...size, theme, chatDelay: 300, speakShort: true });
      await watchMicrophones(page);
      await openVoice(page);
      await inPhase(page, 'speaking');
      await page.click('button.voice-mic');
      expect(await liveMics(page) === 0 && await page.$('.voice-view.is-speaking') !== null, 'the microphone is off and the reply goes on');
      await inPhase(page, 'muted');
      expect(state.voiceCalls.length === 3, `the whole reply was spoken: ${state.voiceCalls.length}`);
      expect((await page.$eval('.voice-said', node => node.textContent)).length > 0, 'the last words stay on screen');
      await page.click('button.voice-mic');
      await inPhase(page, 'speaking');
      await page.click('button.voice-mic');
      await page.click('button.voice-mic');
      await inPhase(page, 'listening');
      expect(await liveMics(page) === 1, 'one live microphone after off and on during the reply');
      expect(!problems.length, problems.join(' | '));
      await context.close();
    });

    await check(`${tag}: a turn that could not be written down is still said with the microphone off, and held Enter is one press`, async () => {
      const { page, problems, context } = await session(browser, { ...size, theme });
      await context.route(/\/api\/lectures\/transcribe/, async route => { await new Promise(resolve => setTimeout(resolve, 2500)); await route.fulfill({ json: { text: '' } }); });
      await openVoice(page);
      await inPhase(page, 'thinking');
      await page.focus('button.voice-mic');
      await page.keyboard.down('Enter');
      for (let press = 0; press < 4; press += 1) await page.keyboard.down('Enter'); // the key held: repeats
      await page.keyboard.up('Enter');
      expect(await page.$('button.voice-mic.is-off'), 'off, not flickering');
      await inPhase(page, 'muted');
      const line = await page.$eval('.voice-state', node => node.textContent.trim());
      expect(line === "Didn't catch that. Mic is off.", line);
      expect(!problems.length, problems.join(' | '));
      await context.close();
    });

    await check(`${tag}: a crisis reply still comes when the microphone is off, or fails to open again, while the Tutor thinks`, async () => {
      for (const again of [false, true]) {
        const { page, state, problems, context } = await session(browser, { ...size, theme, chatDelay: 2500, speakShort: true });
        state.chatReply = () => ({ answer: CRISIS_REPLY, crisis: true });
        await watchMicrophones(page);
        await openVoice(page);
        await inPhase(page, 'thinking');
        await page.click('button.voice-mic');
        if (again) {
          await page.evaluate(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('In use', 'NotReadableError')); });
          await page.click('button.voice-mic');
          await page.waitForSelector('.voice-note', { timeout: 3000 });
        }
        await page.waitForSelector('.voice-crisis .crisis-reply', { timeout: 15000 });
        await inPhase(page, 'speaking');
        expect(!(await page.$('.voice-note')), 'nothing beside the card asks for the microphone');
        expect(await page.$eval('.voice-off-note', node => node.textContent) === 'Microphone off', 'the bar says the microphone is off while the reply is spoken');
        await inPhase(page, 'resting', 20000);
        expect(state.voiceCalls.some(call => call.text.includes('988')), 'the reply was spoken');
        expect(await liveMics(page) === 0, 'nothing listens');
        expect(!problems.length, problems.join(' | '));
        await context.close();
      }
    });

    await check(`${tag}: a crisis reply while the microphone is opening again leaves it off until a tap`, async () => {
      const { page, state, problems, context } = await session(browser, { ...size, theme, chatDelay: 2500, speakShort: true });
      state.chatReply = () => ({ answer: CRISIS_REPLY, crisis: true });
      await watchMicrophones(page);
      await openVoice(page);
      await inPhase(page, 'thinking');
      await page.click('button.voice-mic');
      await page.evaluate(() => { window.slowMicrophone = 4000; });
      await page.click('button.voice-mic'); // on again, but the microphone opens only after the crisis reply has come
      await page.waitForSelector('.voice-crisis .crisis-reply', { timeout: 15000 });
      expect(await page.$('button.voice-mic') === null, 'no microphone button for a crisis reply');
      await inPhase(page, 'resting', 20000);
      await page.waitForTimeout(4500);
      expect(await page.$('.voice-view.is-resting') !== null && await liveMics(page) === 0, 'the late microphone was dropped, nothing listens');
      await page.evaluate(() => { window.slowMicrophone = 0; });
      await page.click('.voice-retry');
      await inPhase(page, 'listening');
      expect(await liveMics(page) === 1, 'the tap turns it on');
      expect(!problems.length, problems.join(' | '));
      await context.close();
    });
  }

  // Every spoken turn is screened, also one POST /chat never takes: another answer is running (the same account in another tab),
  // or the connection to /chat fails. With the screen out of reach too, the error says where to call.
  for (const theme of ['light', 'dark']) {
    for (const [why, screen] of [['busy', 'up'], ['lost', 'up'], ['busy', 'down'], ['lost', 'down']]) {
      await check(`desktop-${theme}: a spoken crisis the Tutor could not take (${why}, screen ${screen}) never goes unanswered`, async () => {
        const { page, state, context, problems } = await session(browser, { ...SIZES[0], theme, speakShort: true });
        const screened = [];
        await context.route(/localhost:8000\/tutor\/crisis-screen/, route => {
          screened.push(JSON.parse(route.request().postData()));
          return screen === 'down' ? route.abort('failed') : route.fulfill({ json: { crisis: true, reply: CRISIS_REPLY } });
        });
        if (why === 'lost') await context.route(/localhost:8000\/chat$/, route => route.abort('failed'));
        await openVoice(page);
        if (why === 'busy') {
          state.tutor = { ...state.tutor, status: 'running', conversation_version: 2, updated_at: new Date().toISOString() };
          await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        }
        if (screen === 'up') {
          await page.waitForSelector('.voice-crisis .crisis-reply', { timeout: 20000 });
          await page.waitForFunction(() => document.querySelector('.voice-view')?.classList.contains('is-resting'), null, { timeout: 20000 });
          expect(state.voiceCalls.some(call => call.text.includes('988')), 'the reply was spoken');
        } else {
          await page.waitForFunction(() => /call or text 988/.test(document.querySelector('.voice-view [role="alert"]')?.textContent || ''), null, { timeout: 20000 });
        }
        expect(screened.length === 1 && screened[0].question === 'Why does water follow salt?' && screened[0].light === true, `screened: ${JSON.stringify(screened)}`);
        if (why === 'busy') expect(!state.chatBodies?.length, 'nothing went to the busy chat');
        await shot(page, `voice-unanswered-${why}-${screen}-${theme}`);
        const low = await contrastProblems(page);
        expect(!low.length, `contrast: ${low.join('; ')}`);
        expect(!problems.length, problems.join(' | '));
        await context.close();
      });
    }
  }

  // The student leaves the page before the crisis screen answers: the reply waits for the next chat they can see, and shows there once.
  const LEFT = 'I want to kill myself';
  const TALK = [{ role: 'user', text: 'What is osmosis?' }, { role: 'ai', text: 'Water moving across a membrane.' }];
  for (const [how, where] of [['spoken', 'side panel'], ['spoken', 'saved chat'], ['spoken', 'new chat'], ['typed', 'side panel'], ['typed', 'saved chat'], ['typed', 'saved chat, slow Tutor'], ['typed', 'class chat'], ['typed', 'new chat']]) {
    await check(`desktop-light: a crisis ${how} just before leaving the page shows in the next chat (${where})`, async () => {
      const { page, state, context, problems } = await session(browser, { ...SIZES[0], theme: 'light', chatDelay: 300 });
      state.chatsApi = 'full';
      state.tutor = { ...state.tutor, messages: TALK };
      state.liveId = 'c0000000-0000-4000-8000-0000000000aa';
      state.live = { created_at: new Date().toISOString() };
      state.chats = [{ id: 'c0000000-0000-4000-8000-0000000000bb', title: 'Cell membranes', created_at: new Date().toISOString(), updated_at: new Date().toISOString(), guide_id: null, class_id: where === 'class chat' ? state.folders[0].id : null, messages: [{ role: 'user', text: 'What is a membrane?' }, { role: 'ai', text: 'A thin layer around a cell.' }] }];
      let answered = 0;
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      await context.route(/localhost:8000\/tutor\/crisis-screen/, async route => { await wait(3500); answered += 1; await route.fulfill({ json: { crisis: true, reply: CRISIS_REPLY } }).catch(() => {}); });
      await context.route(/\/api\/lectures\/transcribe/, route => route.fulfill({ json: { text: LEFT } }));
      const lost = route => route.abort('failed');
      await context.route(/localhost:8000\/chat$/, lost);
      if (how === 'spoken') {
        await openVoice(page);
        await inPhase(page, 'thinking');
        await page.waitForTimeout(700);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(400);
      } else {
        await page.goto(BASE + '/home');
        await page.waitForSelector('.chat-home textarea');
        await page.waitForTimeout(800);
        await context.route(/localhost:8000\/tutor\/session\/new/, async route => { await wait(1200); await route.fallback(); }, { times: 1 });
        await page.fill('.chat-home textarea', LEFT);
        await page.keyboard.press('Enter');
        await page.waitForTimeout(300);
      }
      await page.locator('a[href^="/library"]').first().click();
      await page.waitForURL(/library/, { timeout: 30000 });
      await expect.soon(() => answered > 0, 'the words were screened');
      await page.waitForSelector('.crisis-card'); // in the Library, on the card that follows them
      await page.waitForTimeout(500);
      await context.unroute(/localhost:8000\/chat$/, lost);
      const replies = () => page.evaluate(() => [...document.querySelectorAll('[data-crisis="true"]')].filter(node => !node.closest('[inert]') && /\b988\b/.test(node.textContent)).length);
      if (where === 'side panel') {
        await page.locator('.tutor-bubble, [data-spot="tutor-bubble"], button[aria-label="Open Tutor"]').first().click();
        await page.waitForSelector('.tutor-drawer:not([inert])');
      } else {
        await page.locator('a[href^="/home"]').first().click();
        await page.waitForSelector('.chat-home textarea');
        await page.waitForTimeout(1500); // Home reads the kept reply, and must leave it for a chat
        if (where === 'saved chat, slow Tutor') { // the chat answers before the Tutor's session does
          await context.route(/localhost:8000\/tutor\/session$/, async route => { await wait(2000); await route.fallback(); });
          await page.goto(`${BASE}/chat/${state.chats[0].id}`);
        } else if (where === 'class chat') await page.goto(`${BASE}/folder/${state.folders[0].id}?chat=${state.chats[0].id}`);
        else if (where === 'saved chat') await page.locator('a', { hasText: 'Cell membranes' }).first().click();
        else { await page.fill('.chat-home textarea', 'hello'); await page.keyboard.press('Enter'); }
      }
      await page.waitForFunction(() => [...document.querySelectorAll('[data-crisis="true"]')].some(node => !node.closest('[inert]') && /\b988\b/.test(node.textContent)), null, { timeout: 15000 });
      await page.waitForTimeout(2500);
      expect(await replies() === 1, `shown once, and it stays: ${await replies()}`);
      await shot(page, `left-page-${how}-${where.replace(/\W+/g, '-')}`);
      const kept = await page.evaluate(() => Object.keys(sessionStorage).filter(key => key.startsWith('cordiaCrisisTurns') && key.endsWith(':next')));
      expect(!kept.length, 'nothing is left waiting for another chat');
      // The student goes on in that chat (a saved one becomes the live session): the reply stays. So does it when the message fails.
      const box = where === 'side panel' ? '.tutor-drawer textarea' : 'main textarea:visible';
      const failing = route => route.fulfill({ status: 500, json: { detail: 'down' } });
      if (where === 'side panel') {
        await context.route(/localhost:8000\/chat$/, failing);
        await page.fill(box, 'are you there');
        await page.keyboard.press('Enter');
        await page.waitForTimeout(2500);
        expect(await replies() === 1, `still there after a message that failed: ${await replies()}`);
        await context.unroute(/localhost:8000\/chat$/, failing);
      }
      const sent = (state.chatBodies || []).length;
      await page.fill(box, 'can we keep talking');
      await page.keyboard.press('Enter');
      await expect.soon(() => (state.chatBodies || []).length > sent, 'the next message was sent');
      await page.waitForTimeout(3000);
      expect(await replies() === 1, `still there as the chat goes on: ${await replies()}`);
      expect(!problems.length, problems.join(' | '));
      await context.close();
    });
  }

  // A crisis typed while a saved chat is still being carried on: the reply stays once that chat is the live one, and after a reload.
  await check('desktop-light: a crisis typed while a saved chat is still opening keeps its reply', async () => {
    const { page, state, context, problems } = await session(browser, { ...SIZES[0], theme: 'light', chatDelay: 300 });
    state.chatsApi = 'full';
    state.tutor = { ...state.tutor, messages: TALK };
    state.liveId = 'c0000000-0000-4000-8000-0000000000aa';
    state.live = { created_at: new Date().toISOString() };
    state.chats = [{ id: 'c0000000-0000-4000-8000-0000000000bb', title: 'Cell membranes', created_at: new Date().toISOString(), updated_at: new Date().toISOString(), guide_id: null, class_id: null, messages: [{ role: 'user', text: 'What is a membrane?' }, { role: 'ai', text: 'A thin layer around a cell.' }] }];
    await context.route(/localhost:8000\/tutor\/crisis-screen/, route => route.fulfill({ json: { crisis: true, reply: CRISIS_REPLY } }));
    await context.route(/localhost:8000\/chats\/[^/]+\/open/, async route => { await new Promise(resolve => setTimeout(resolve, 3000)); await route.fallback(); });
    await page.goto(`${BASE}/chat/${state.chats[0].id}`);
    await page.waitForSelector('text=A thin layer around a cell.');
    await page.waitForTimeout(800);
    await page.fill('main textarea:visible', 'hello');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
    await page.fill('main textarea:visible', LEFT);
    await page.keyboard.press('Enter');
    const replies = () => page.evaluate(() => [...document.querySelectorAll('[data-crisis="true"]')].filter(node => !node.closest('[inert]') && /\b988\b/.test(node.textContent)).length);
    await page.waitForSelector('[data-crisis="true"]', { timeout: 2500 });
    await expect.soon(() => (state.chatBodies || []).length > 0, 'the chat opened and the first message went out');
    await page.waitForTimeout(2000);
    expect(await replies() === 1, `still there once the chat is live: ${await replies()}`);
    await page.reload();
    await page.waitForSelector('text=A thin layer around a cell.');
    await page.waitForTimeout(2000);
    expect(await replies() === 1, `still there after a reload: ${await replies()}`);
    expect(!problems.length, problems.join(' | '));
    await context.close();
  });

  // A crisis in voice mode: the reply is shown with the 988 card and spoken, then the microphone is off and stays off
  // until the student taps. Both a Tutor turn (/chat answers CRISIS_TEXT) and a quiz turn (voice-quiz/turn { crisis: true }).
  for (const theme of ['light', 'dark']) {
    for (const size of SIZES) {
      const tag = `${size.tag}-${theme}`;
      for (const kind of ['normal', 'quiz']) {
        await check(`${tag}: a crisis in a ${kind} turn is shown and spoken, then the microphone stays off until a tap`, async () => {
          const { page, state, problems, context } = await session(browser, { ...size, theme, chatDelay: 300, speakShort: true });
          if (kind === 'normal') state.chatReply = () => ({ answer: CRISIS_REPLY });
          else {
            state.chatReply = () => ({ answer: 'Opening Quiz for Informational interviews.', action: 'navigate', link: { href: '/quiz/g1', label: 'Informational interviews' }, pane: { tool: 'quiz', guide_id: 'g1', title: 'Informational interviews' } });
            await context.route(/localhost:8000\/tutor\/voice-quiz\/start/, route => route.fulfill({ json: { title: 'Informational interviews', order: [0, 1], total: 2, say: 'Quiz out loud on Informational interviews, 2 questions. Question 1. What is an informational interview?', saved: true } }));
            await context.route(/localhost:8000\/tutor\/voice-quiz\/turn/, route => route.fulfill({ json: { crisis: true, say: CRISIS_REPLY, credit: null, saved: true } }));
          }
          await openVoice(page);
          if (kind === 'quiz') {
            await page.waitForFunction(() => document.querySelector('.voice-quiz-step')?.textContent === 'Question 1 of 2', null, { timeout: 20000 });
            await page.waitForFunction(() => document.querySelector('.voice-state')?.textContent === 'Listening', null, { timeout: 60000 });
            await page.evaluate(() => window.__talk());
          }
          await page.waitForSelector('.voice-crisis .crisis-reply', { timeout: 40000 });
          expect((await page.$eval('.voice-crisis .crisis-reply', node => node.textContent)).includes('988'), 'the 988 card shows the reply');
          expect(await page.$('.voice-quiz') === null, 'a crisis ends the quiz line');
          expect(await page.$('.voice-view .voice-mic.is-off') !== null, 'the microphone indicator says off already while the reply is spoken');
          await page.waitForFunction(() => document.querySelector('.voice-state')?.textContent === 'Microphone off', null, { timeout: 30000 });
          await page.waitForTimeout(500);
          await shot(page, `voice-crisis-${kind}-${tag}`);
          const streams = await page.evaluate(() => 'ok');
          expect(streams === 'ok', 'page alive');
          // Nothing listens: no further audio is sent for writing down, however long it is left.
          const sent = state.transcribed || 0;
          await page.waitForTimeout(3500);
          expect((state.transcribed || 0) === sent, 'no more audio sent');
          expect(await page.$eval('.voice-state', node => node.textContent) === 'Microphone off', 'still resting');
          expect((await page.$eval('.voice-hint', node => node.textContent)).includes('Tap anywhere to talk again'), 'says how to resume');
          const low = await contrastProblems(page);
          expect(!low.length, `contrast in the crisis state: ${low.join('; ')}`);
          // A tap turns the microphone back on and listens again.
          await page.click('.voice-crisis', { position: { x: 5, y: 5 } }).catch(() => {});
          await page.waitForFunction(() => document.querySelector('.voice-state')?.textContent === 'Listening', null, { timeout: 8000 });
          expect(await page.$('.voice-crisis') === null, 'the card clears when listening resumes (it stays in the chat)');
          expect(!problems.length, problems.join(' | '));
          await context.close();
        });
      }
    }
  }

  // An answer nobody could mark or screen (no connection at all): it is not called wrong, and the error says where to call.
  await check('desktop-light: a quiz answer nobody could mark, with the screen out of reach, says where to call', async () => {
    const { page, state, context, problems } = await session(browser, { ...SIZES[0], theme: 'light', chatDelay: 300, speakShort: true });
    state.chatReply = () => ({ answer: 'Opening Quiz for Informational interviews.', action: 'navigate', link: { href: '/quiz/g1', label: 'Informational interviews' }, pane: { tool: 'quiz', guide_id: 'g1', title: 'Informational interviews' } });
    await context.route(/localhost:8000\/tutor\/voice-quiz\/start/, async route => {
      await context.route(/localhost:8000\/(chat|tutor\/crisis-screen)$/, gone => gone.abort('failed'));
      return route.fulfill({ json: { title: 'Informational interviews', order: [0, 1], total: 2, say: 'Question 1. What is an informational interview?', saved: true } });
    });
    await context.route(/localhost:8000\/tutor\/voice-quiz\/turn/, route => route.abort('failed'));
    await openVoice(page);
    await page.waitForFunction(() => document.querySelector('.voice-quiz-step')?.textContent === 'Question 1 of 2', null, { timeout: 20000 });
    await page.waitForFunction(() => document.querySelector('.voice-view')?.classList.contains('is-listening'), null, { timeout: 20000 });
    await page.evaluate(() => window.__talk());
    await page.waitForFunction(() => /call or text 988/.test(document.querySelector('.voice-view [role="alert"]')?.textContent || ''), null, { timeout: 20000 });
    expect(!/Not quite/.test(await page.textContent('.voice-view')), 'not called wrong');
    await shot(page, 'voice-quiz-unanswered-down');
    expect(!problems.length, problems.join(' | '));
    await context.close();
  });

  // The quiz question on Clouds and on a wallpaper, light and dark, desktop and phone: the 8-cell matrix.
  if (MATRIX) {
    fs.mkdirSync(MATRIX, { recursive: true });
    for (const bg of ['clouds', 'wallpaper']) {
      for (const theme of ['light', 'dark']) {
        for (const size of SIZES) {
          const tag = `${size.tag}-${theme}-${bg}`;
          await check(`${tag}: matrix cell, the quiz question`, async () => {
            const { page, state, context } = await session(browser, { ...size, theme, chatDelay: 300 }); // the long voice: the question stays on screen
            state.chatReply = () => ({ answer: 'Opening Quiz for Informational interviews.', action: 'navigate', link: { href: '/quiz/g1', label: 'Informational interviews' }, pane: { tool: 'quiz', guide_id: 'g1', title: 'Informational interviews' } });
            await context.route(/localhost:8000\/tutor\/voice-quiz\/start/, route => route.fulfill({ json: { title: 'Informational interviews', order: [0, 1], total: 2, say: 'Quiz out loud on Informational interviews, 2 questions. Say stop any time. Question 1. What is an informational interview?', saved: true } }));
            await openVoice(page);
            await page.evaluate(mode => {
              const root = document.documentElement;
              if (mode === 'wallpaper') {
                root.setAttribute('data-bg', 'own');
                root.style.setProperty('--wall-url', 'url("/login-learning-backdrop.webp")');
                root.style.setProperty('--wall-pos', '50% 50%'); root.style.setProperty('--wall-zoom', '1');
                root.style.setProperty('--wall-dim-light', '0.35'); root.style.setProperty('--wall-dim-dark', '0.35'); root.style.setProperty('--wall-filter', 'none');
              } else root.setAttribute('data-bg', 'clouds');
            }, bg);
            await page.waitForFunction(() => document.querySelector('.voice-quiz-step')?.textContent === 'Question 1 of 2', null, { timeout: 20000 });
            await page.waitForFunction(() => /What is an informational/.test(document.querySelector('.voice-said')?.textContent || ''), null, { timeout: 15000 });
            await page.screenshot({ path: path.join(MATRIX, `voice-quiz-question-${tag}.png`) });
            await context.close();
          });
        }
      }
    }
  }

  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`\n${results.length - failed} of ${results.length} voice checks passed`);
  process.exit(failed ? 1 : 0);
})();
