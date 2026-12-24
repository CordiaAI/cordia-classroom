// The guide's Source view (the text of each page or slide) in a real browser against a local server and the mock API:
//   CHROME=/opt/pw-browsers/chromium BASE=http://localhost:3123 PHOTO=/path/photo.jpg SHOTS=/some/dir node tests/qa/source-view-check.cjs
// Then one screenshot per cell of desktop/phone x light/dark x Clouds/own wallpaper. ONLY=desktop-light-clouds runs one.
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { createState } = require('./mock-api.cjs');
const { openCell } = require('./matrix-setup.cjs');

const base = process.env.BASE || 'http://localhost:3123';
const SHOTS = process.env.SHOTS || '/tmp/source';
const GUIDE = 'a0000000-0000-4000-8000-000000000002';
fs.mkdirSync(SHOTS, { recursive: true });
const TOPICS = ['What cells need', 'The cell membrane', 'Cellular respiration'];
const NOTES = TOPICS.flatMap(topic => [`## ${topic}`, `- **${topic}** is easier to recall when you can say why it happens.`, '- Each step depends on the one before it, so a change early on shows up later.', '- Compare it with the topic above.']).join('\n');
const PAGES = Array.from({ length: 40 }, (_, i) => ({ n: i + 1, text: `${TOPICS[i % 3]}\nEvery living cell takes in energy and raw materials, and\nturns them into the parts it needs. This is page ${i + 1} of the\nreading.\n• glucose\n• water` }));
const expect = (ok, message) => { if (!ok) { console.log('FAIL', message); process.exitCode = 1; } else console.log('ok  ', message); };

function makeState(kept = true) {
  const state = createState(true);
  Object.assign(state.guides.find(item => item.id === GUIDE), { notes: NOTES, has_source: kept, study_guide: 'Q1: What is a cell?\nA1: The smallest unit of life.' });
  state.sources = { [GUIDE]: { kind: 'page', file_name: 'Lecture 3.pdf', pages: PAGES } };
  return state;
}

async function cell(browser, device, scheme, bg) {
  const name = `${device}-${scheme}-${bg}`;
  const { context, page } = await openCell(browser, { base, device, scheme, bg, photo: process.env.PHOTO, state: makeState() });
  await page.goto(`${base}/guide/${GUIDE}`);
  await page.waitForSelector('.oe-page li');
  await page.addStyleTag({ content: '.c-tip { display: none !important; }' });
  const toggle = page.locator('.guide-source-btn');
  expect(await toggle.count() === 1 && await page.locator('.source-pane').count() === 0, `${name}: Source is offered, closed`);
  await page.waitForTimeout(500); // the page's entrance: Playwright scrolls to retry a click on something moving
  await toggle.click();
  await page.waitForSelector('.source-page'); await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(SHOTS, `source-${name}.png`) });
  const seen = await page.evaluate(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    const pane = box('.source-pane'); const outline = box('.guide-notes');
    return { pages: document.querySelectorAll('.source-page').length, first: document.querySelector('.source-page').innerText, beside: outline.width > 0 && outline.right < pane.left && Math.abs(outline.top - pane.top) < 2 && pane.height <= innerHeight - 32,
      alone: outline.width === 0, wide: document.documentElement.scrollWidth <= innerWidth, focus: document.activeElement.textContent, past: [...document.querySelectorAll('.source-page p')].slice(0, 3).some(p => p.getBoundingClientRect().right > pane.right) };
  });
  expect(seen.pages === 40 && /^Page 1/i.test(seen.first) && seen.first.includes('materials, and turns them'), `${name}: every page, in order, lines joined`);
  expect(device === 'desktop' ? seen.beside : seen.alone, `${name}: ${device === 'desktop' ? 'beside the outline, no taller than the screen' : "in the outline's place"}`);
  expect(seen.wide && !seen.past && seen.focus === 'Lecture 3.pdf', `${name}: nothing cut off, and focus moves to it`);
  if (name === 'desktop-light-clouds') await highlight(page);
  await page.getByRole('button', { name: 'Close source' }).click(); await page.waitForTimeout(200);
  expect(await page.locator('.source-pane').count() === 0 && await page.locator('.oe-page').isVisible() && await page.evaluate(() => document.activeElement.classList.contains('guide-source-btn')), `${name}: closing goes back to the outline and the button`);
  await context.close();
}

async function highlight(page) {
  await page.locator('.source-page p').first().selectText();
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keyup', { key: 'a' }))); await page.waitForTimeout(400);
  expect(/Ask/.test(await page.locator('.hl-menu').innerText().catch(() => '')) && await page.locator('.hl-menu').count() === 1, 'highlighting the source offers Ask and Make card');
  await page.keyboard.press('Escape');
}

// No kept pages: no button. A failed load says so and can be tried again. An upload sends its page marks with the text.
async function edges(browser) {
  let { context, page } = await openCell(browser, { base, device: 'desktop', scheme: 'light', bg: 'clouds', state: makeState(false) });
  await page.goto(`${base}/guide/${GUIDE}`); await page.waitForSelector('.oe-page li');
  expect(await page.locator('.guide-source-btn').count() === 0, 'a guide without kept pages has no Source button');
  await context.close();

  ({ context, page } = await openCell(browser, { base, device: 'desktop', scheme: 'light', bg: 'clouds', state: makeState() }));
  let fail = true;
  await page.route(/\/guides\/[^/]+\/source$/, route => (fail ? route.fulfill({ status: 500, json: { detail: 'no' } }) : route.fallback()));
  await page.goto(`${base}/guide/${GUIDE}`); await page.waitForSelector('.oe-page li');
  await page.locator('.guide-source-btn').click();
  await page.getByText("Couldn't load the source.").waitFor();
  fail = false; await page.locator('.source-pane').getByRole('button', { name: 'Try again' }).click();
  await page.waitForSelector('.source-page');
  expect(true, 'a failed load can be tried again');

  let sent = null;
  await page.route('**/extract-file-text', route => route.fulfill({ json: { text: 'First page\n\nSecond page', pages: { kind: 'page', marks: [[1, 0, 10], [2, 12, 23]] } } }));
  await page.route('**/study-set-jobs', route => { if (route.request().method() === 'POST') sent = route.request().postDataJSON(); return route.fallback(); });
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:new', { detail: { mode: 'upload', files: [new File(['x'], 'week 1.pdf', { type: 'application/pdf' })], create: true } })));
  await page.waitForTimeout(2500);
  expect(JSON.stringify(sent?.source_pages) === JSON.stringify([{ name: 'week 1.pdf', kind: 'page', marks: [[1, 0, 10], [2, 12, 23]] }]) && sent.content.slice(12, 23) === 'Second page', `an upload sends where its pages are ${JSON.stringify(sent?.source_pages)}`);
  await context.close();
}

// With a visual beside the outline: under its line, not over the text, while the source is open, and back after.
// Then two files with one long name, at Clear glass.
async function visualAndFiles(browser) {
  const state = makeState();
  const long = `${'A very long lecture name '.repeat(6)}.pptx`;
  state.sources[GUIDE] = { kind: 'page', file_name: 'Lecture 3.pdf', pages: [...PAGES.slice(0, 1).map(page => ({ ...page, file: 'Lecture 3.pdf', kind: 'page' })), { n: 1, text: 'Intro', file: long, kind: 'slide' }] };
  const { context, page } = await openCell(browser, { base, device: 'desktop', scheme: 'light', bg: 'clouds', state });
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="240" viewBox="0 0 400 240"><rect width="400" height="240" fill="#dfe8dc"/></svg>';
  await page.route('**/api/guide-visuals?*', route => route.fulfill({ json: { stored: true, visuals: [{ id: 'v1', anchor: 'Each step depends on the one before it, so a change early on shows up later.', url: 'data:image/svg+xml,' + encodeURIComponent(svg), alt: 'Steps', theme: 'light' }] } }));
  await page.goto(`${base}/guide/${GUIDE}`); await page.waitForSelector('.oe-side-item');
  await page.evaluate(() => { document.documentElement.dataset.glass = 'clear'; });
  await page.waitForTimeout(600);
  const placed = () => page.evaluate(() => {
    const item = document.querySelector('.oe-side-item').getBoundingClientRect(); const main = document.querySelector('.oe-page').getBoundingClientRect();
    const over = [...document.querySelectorAll('.oe-page li, .oe-page h2')].filter(line => { const box = line.getBoundingClientRect(); return box.bottom > item.top + 1 && box.top < item.bottom - 1 && box.right > item.left; });
    return { under: item.left < main.right, over: over.length, height: Math.round(item.height) };
  });
  const before = await placed();
  await page.locator('.guide-source-btn').click(); await page.waitForSelector('.source-page'); await page.waitForTimeout(500);
  const open = await placed();
  await page.screenshot({ path: path.join(SHOTS, 'source-visual.png') });
  expect(open.under && !open.over && open.height > 40, `a visual sits under its line while the source is open ${JSON.stringify(open)}`);
  const clear = await page.evaluate(() => { const tip = document.querySelector('.c-tip')?.getBoundingClientRect(); const button = document.querySelector('.guide-source-btn').getBoundingClientRect(); return !tip || tip.top >= button.bottom || tip.right <= button.left; });
  expect(clear, 'the one-time tip never covers the Source button');
  const names = await page.evaluate(() => ({ title: document.querySelector('.source-pane h2').textContent, files: document.querySelectorAll('.source-name').length, slide: /Slide 1/.test(document.querySelector('.source-pane').innerText), fits: document.querySelector('.source-body').scrollWidth <= document.querySelector('.source-body').clientWidth }));
  expect(names.title === 'Source' && names.files === 2 && names.slide && names.fits, `two files are labelled, and a long name fits ${JSON.stringify(names)}`);
  await page.locator('.guide-source-btn').click(); await page.waitForTimeout(500);
  const after = await placed();
  expect(JSON.stringify(after) === JSON.stringify(before), `closing puts the visual back beside it ${JSON.stringify([before, after])}`);
  await context.close();
}

(async () => {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  const cells = ['desktop', 'phone'].flatMap(d => ['light', 'dark'].flatMap(s => ['clouds', 'wallpaper'].map(b => [d, s, b]))).filter(c => !process.env.ONLY || c.join('-') === process.env.ONLY);
  for (let i = 0; i < cells.length; i += 2) await Promise.all(cells.slice(i, i + 2).map(c => cell(browser, ...c).catch(error => expect(false, `${c.join('-')}: ${error.message}`))));
  if (!process.env.ONLY || process.env.ONLY === 'edges') await edges(browser).catch(error => expect(false, `edges: ${error.message}`));
  if (!process.env.ONLY || process.env.ONLY === 'visual') await visualAndFiles(browser).catch(error => expect(false, `visual: ${error.message}`));
  await browser.close();
})();
