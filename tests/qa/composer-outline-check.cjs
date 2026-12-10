// The composer has no outline (feedback V4, criterion 6). Real browser, local dev server, mock API:
//   npm run dev --prefix web -- -p 3122
//   BASE=http://localhost:3122 node tests/qa/composer-outline-check.cjs   (SHOTS=dir saves the box at rest and focused)
// On the home, a chat page and the class page (and the Tutor drawer from the bubble), light and dark, 1440 and 390:
// focus the composer's text box by click and by keyboard, hover it, type; the box around it keeps the same
// outline (none), border and box-shadow as at rest, and a screenshot of it focused equals one at rest (caret
// hidden, nothing typed). Tab onto Attach still shows that button's own focus ring.
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3122';
const SHOTS = process.env.SHOTS || '';
const CLASS = 'f0000000-0000-4000-8000-000000000001';
const LIVE = 'd0000000-0000-4000-8000-000000000090';
const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };
async function check(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 4).join(' | ').slice(0, 700)}`); }
}

async function session(browser, { width, theme, chat = true }) {
  const height = width < 768 ? 844 : 900;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme });
  const state = createState(true);
  const guide = state.guides[0];
  if (chat) {
  state.chatsApi = 'full';
  state.chats = [];
  state.tutor.messages = [{ role: 'user', text: 'What is osmosis?' }, { role: 'ai', text: 'Water moving across a membrane.' }];
  state.tutor.updated_at = new Date().toISOString();
  state.tutor.active_guide_id = guide.id;
  state.liveId = LIVE;
  state.live = { class_id: guide.folder_id, created_at: new Date().toISOString() };
  }
  await install(context, state);
  const page = await context.newPage();
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, look]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r');
    localStorage.setItem('theme', look);
  }, [TOKEN, USER, theme]);
  return { context, page };
}

// The box around the composer and its text field, per surface.
const PLACES = [
  { name: 'home', url: '/home', box: '.composer', field: '.composer .composer-box', attach: '.composer [aria-label="Attach files"]' },
  { name: 'chat', url: '/chat/' + LIVE, box: '.composer', field: '.composer .composer-box', attach: '.composer [aria-label="Attach files"]' },
  { name: 'class', url: `/folder/${CLASS}`, box: '.composer', field: '.composer .composer-box', attach: '.composer [aria-label="Attach files"]' },
  { name: 'drawer', url: '/calendar', open: '.c-tutor-bubble', box: '.cordia-tutor-input', field: '.cordia-tutor-input textarea', attach: '.cordia-tutor-input .cordia-tutor-clip', wide: true },
];

const edge = (page, sel) => page.evaluate(s => {
  const cs = getComputedStyle(document.querySelector(s));
  return { outline: `${cs.outlineStyle} ${cs.outlineWidth}`, border: `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor} ${cs.borderBottomColor}`, shadow: cs.boxShadow };
}, sel);

async function boxShot(page, sel, file) {
  const r = await page.evaluate(s => { const b = document.querySelector(s).getBoundingClientRect(); return { x: b.left - 12, y: b.top - 12, width: b.width + 24, height: b.height + 24 }; }, sel);
  await page.screenshot({ path: file, clip: r, caret: 'hide', animations: 'disabled' });
}

async function samePixels(page, a, b) {
  const [da, db] = [a, b].map(file => 'data:image/png;base64,' + fs.readFileSync(file).toString('base64'));
  return page.evaluate(async ([x, y]) => {
    const load = src => new Promise(resolve => { const img = new Image(); img.onload = () => resolve(img); img.src = src; });
    const [ia, ib] = await Promise.all([load(x), load(y)]);
    if (ia.width !== ib.width || ia.height !== ib.height) return -1;
    const read = img => { const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.drawImage(img, 0, 0); return g.getImageData(0, 0, c.width, c.height).data; };
    const pa = read(ia); const pb = read(ib);
    let diff = 0;
    for (let i = 0; i < pa.length; i += 4) if (Math.abs(pa[i] - pb[i]) + Math.abs(pa[i + 1] - pb[i + 1]) + Math.abs(pa[i + 2] - pb[i + 2]) > 6) diff++;
    return diff;
  }, [da, db]);
}

(async () => {
  const browser = await chromium.launch();
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'composer-outline-'));
  for (const spot of PLACES) for (const theme of ['light', 'dark']) for (const width of [1440, 390]) {
    if (spot.wide && width < 768) continue;
    // Phones show the chat with the Tutor's own message box (/chat opens /tutor), and the class page has no
    // composer there: its Tutor opens from the bubble, with the same box.
    const TUTOR = { box: '.cordia-tutor-input', field: '.cordia-tutor-input textarea', attach: '.cordia-tutor-input .cordia-tutor-clip' };
    const place = width < 768 && spot.name === 'chat' ? { ...spot, ...TUTOR }
      : width < 768 && spot.name === 'class' ? { ...spot, ...TUTOR, open: '.c-tutor-bubble' } : spot;
    await check(`${place.name} ${theme} ${width}: no outline around the composer`, async () => {
      const { context, page } = await session(browser, { width, theme, chat: place.name === 'chat' });
      await page.goto(BASE + place.url, { waitUntil: 'domcontentloaded' });
      if (place.open) {
        await page.waitForSelector(place.open, { timeout: 60000 });
        // Click the bubble until the drawer takes it (a click before hydration does nothing).
        for (let i = 0; i < 6; i++) {
          await page.waitForTimeout(2000);
          if (await page.locator(`${place.field} >> visible=true`).count()) break;
          const bubble = page.locator(`${place.open} >> visible=true`);
          if (await bubble.count()) await bubble.first().click();
        }
      }
      await page.waitForSelector(`${place.field} >> visible=true`, { timeout: 60000 });
      await page.evaluate(() => { const st = document.createElement('style'); st.textContent = 'nextjs-portal { display: none !important; }'; document.head.appendChild(st); }).catch(() => {}); // the dev server's badge
      await page.waitForTimeout(1500);
      await page.mouse.move(2, 2);
      await page.evaluate(() => { document.activeElement?.blur(); document.querySelectorAll('.c-chat-toast, .c-toast').forEach(el => el.remove()); });
      await page.waitForTimeout(400);
      const rest = await edge(page, place.box);
      const tag = `${place.name}-${theme}-${width}`;
      const restShot = path.join(tmp, `${tag}-rest.png`);
      await boxShot(page, place.box, restShot);
      if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); fs.copyFileSync(restShot, path.join(SHOTS, `composer-${tag}-rest.png`)); }

      // By click (and hovered, since the pointer is on it).
      await page.click(place.field);
      await page.waitForTimeout(400);
      const clicked = await edge(page, place.box);
      const clickShot = path.join(tmp, `${tag}-click.png`);
      await boxShot(page, place.box, clickShot);
      if (SHOTS) fs.copyFileSync(clickShot, path.join(SHOTS, `composer-${tag}-focused.png`));
      expect(JSON.stringify(clicked) === JSON.stringify(rest), `clicked: ${JSON.stringify(clicked)} vs rest ${JSON.stringify(rest)}`);
      await page.mouse.move(2, 2);
      await page.waitForTimeout(300);

      // By keyboard (:focus-visible).
      await page.evaluate(() => document.activeElement?.blur());
      await page.keyboard.press('Shift');
      await page.focus(place.field);
      await page.waitForTimeout(400);
      const keyed = await edge(page, place.box);
      const visible = await page.evaluate(s => document.querySelector(s).matches(':focus-visible'), place.field);
      expect(visible, 'the field did not take keyboard focus');
      expect(JSON.stringify(keyed) === JSON.stringify(rest), `keyboard: ${JSON.stringify(keyed)} vs rest ${JSON.stringify(rest)}`);
      const keyShot = path.join(tmp, `${tag}-key.png`);
      await boxShot(page, place.box, keyShot);
      for (const [label, file] of [['click', clickShot], ['keyboard', keyShot]]) {
        const diff = await samePixels(page, restShot, file);
        expect(diff === 0, `${label}: ${diff} pixels differ from rest`);
      }
      expect(rest.outline.startsWith('none') || rest.outline.endsWith(' 0px'), `outline at rest ${rest.outline}`);

      // Typing.
      await page.keyboard.type('Osmosis');
      await page.waitForTimeout(300);
      const typed = await edge(page, place.box);
      expect(JSON.stringify(typed) === JSON.stringify(rest), `typing: ${JSON.stringify(typed)}`);

      // Attach keeps its own focus ring.
      await page.keyboard.press('Shift');
      await page.focus(place.attach);
      await page.waitForTimeout(300);
      const ring = await page.evaluate(s => { const el = document.querySelector(s); const cs = getComputedStyle(el); return { v: el.matches(':focus-visible'), o: `${cs.outlineStyle} ${cs.outlineWidth}` }; }, place.attach);
      expect(ring.v && ring.o === 'solid 2px', `attach ring ${JSON.stringify(ring)}`);
      const afterAttach = await edge(page, place.box);
      expect(JSON.stringify(afterAttach) === JSON.stringify(rest), `attach focused: box ${JSON.stringify(afterAttach)}`);
      await context.close();
    });
  }
  await browser.close();
  const passed = results.filter(Boolean).length;
  console.log(`\n${passed}/${results.length} checks passed`);
  process.exit(passed === results.length ? 0 : 1);
})();
