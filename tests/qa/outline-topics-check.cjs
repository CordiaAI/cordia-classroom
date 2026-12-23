// The guide's one continuous outline (G1) in a real browser against a local server and the mock API:
//   CHROME=/opt/pw-browsers/chromium BASE=http://localhost:3123 PHOTO=/path/photo.jpg SHOTS=/some/dir node tests/qa/outline-topics-check.cjs
// No second view; every topic shown in full and jumpable, the one being read lit; a missed question's link shows the
// question, and Show in outline lights its line; every question is under its topic with Got it and Explain, and saved progress never drops. Then one screenshot per cell of desktop/phone x light/dark x
// Clouds/own wallpaper of the guide and of /install-extension (light and dark; it has no wallpaper).
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { createState } = require('./mock-api.cjs');
const { openCell, VIEWPORTS } = require('./matrix-setup.cjs');

const base = process.env.BASE || 'http://localhost:3123';
const SHOTS = process.env.SHOTS || '/tmp/outline';
const GUIDE = 'a0000000-0000-4000-8000-000000000002';
fs.mkdirSync(SHOTS, { recursive: true });
const TOPICS = ['What cells need to stay alive', 'How the cell membrane decides which molecules may enter and which must be turned away', 'Cellular respiration', 'Photosynthesis', 'Electronmicroscopyandimmunofluorescencemicroscopy', 'How cells divide', 'Signals between cells', 'When cells go wrong'];
const NOTES = ['> Cells turn food into usable energy through a chain of linked reactions, each feeding the next.', ...TOPICS.flatMap(topic => [
  `## ${topic}`, `- **${topic.slice(0, 18).trim()}** is easier to recall when you can say why it happens, not only what it is called.`,
  '- Each step depends on the one before it, so a change early on shows up later.', '  - A worked example makes the order easier to keep straight.', '- Compare it with the topic above: what stays the same, and what changes?']),
'- The mitochondrion releases stored energy from glucose for the rest of the cell.'].join('\n');
const QUESTIONS = [
  ['What is a cell?', 'The smallest unit of life.'],
  ['Which part of the cell releases energy from glucose?', 'The mitochondrion releases stored energy from glucose.'],
  ['What do cells need to stay alive?', 'Energy, water and a way to remove waste.'],
  ['How does the cell membrane decide which molecules may enter?', 'By their size, their charge and the channels it holds.'],
  ['What happens in photosynthesis?', 'Light energy is stored as sugar.'],
  ['How do cells divide?', 'They copy their contents, then split in two.'],
  ['How do signals travel between cells?', 'Molecules bind to receptors on the next cell.'],
  ['Who first used the word cell?', 'Robert Hooke, in 1665.'],
];
const expect = (ok, message) => { if (!ok) { console.log('FAIL', message); process.exitCode = 1; } else console.log('ok  ', message); };

function makeState() {
  const state = createState(true);
  const guide = state.guides.find(item => item.id === GUIDE);
  Object.assign(guide, { notes: NOTES, read_progress: 0.25, study_guide: QUESTIONS.map(([q, a], i) => `Q${i + 1}: ${q}\nA${i + 1}: ${a}`).join('\n') });
  return state;
}

async function cell(browser, device, scheme, bg) {
  const { context, page } = await openCell(browser, { base, device, scheme, bg, photo: process.env.PHOTO, state: makeState() });
  const name = `${device}-${scheme}-${bg}`;
  await page.goto(`${base}/guide/${GUIDE}`);
  await page.waitForSelector('.oe-page li');
  await page.addStyleTag({ content: '.c-tip { display: none !important; }' });
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(SHOTS, `guide-${name}.png`) });
  await page.locator('.guide-questions button.group').nth(1).click();
  await page.evaluate(() => document.getElementById('guide-questions').scrollIntoView({ block: 'start' })); await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SHOTS, `questions-${name}.png`) });
  if (bg === 'clouds') {
    const fit = await page.evaluate(() => [...document.querySelectorAll('.topic-row, .group, .guide-question-text, .guide-question-answer, .oe-page li, .oe-page h2, .guide-title-btn')].filter(el => el.getClientRects().length && el.scrollWidth > el.clientWidth + 1).map(el => el.textContent.slice(0, 40)));
    const past = await page.evaluate(() => { const card = document.querySelector('.guide-notes').getBoundingClientRect().right; return [...document.querySelectorAll('.oe-page :is(h2, li, p)')].filter(el => { const range = document.createRange(); range.selectNodeContents(el); return [...range.getClientRects()].some(rect => rect.right > card); }).map(el => el.textContent.slice(0, 40)); });
    if (device === 'desktop') expect(await page.evaluate(() => [...document.querySelectorAll('.topic-row')].every(row => row.offsetHeight >= 40 && row.offsetWidth > 180)), `${name}: topic rows are full-size targets`);
    expect(!past.length, `${name}: every line stays inside the card ${past.slice(0, 3).join(' | ')}`);
    expect(!fit.length, `${name}: no text is cut off ${fit.join(' | ')}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: no sideways scroll`);
  }
  if (name === 'desktop-light-clouds') { await page.locator('.guide-questions button.group').nth(1).click(); await page.evaluate(() => document.querySelector('.guide-title-btn').scrollIntoView({ block: 'center' })); await page.waitForTimeout(300); await behavior(page); }
  if (bg === 'clouds') {
    await page.goto(`${base}/install-extension`);
    await page.waitForSelector('.uc-get a');
    await page.locator('.uc-shot img').scrollIntoViewIfNeeded(); await page.waitForTimeout(400);
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ path: path.join(SHOTS, `install-${device}-${scheme}.png`), fullPage: true, clip: { x: 0, y: 0, width: VIEWPORTS[device].width, height: device === 'phone' ? 1500 : 1500 } });
  }
  await context.close();
}

async function behavior(page) {
  expect(await page.getByRole('tab', { name: /Questions|By page/ }).count() === 0, 'no Questions / By page view');
  const rows = await page.locator('.topic-row').allInnerTexts();
  expect(rows.length === TOPICS.length + 1 && rows.at(-1).includes('Questions') && TOPICS.every((topic, i) => rows[i].includes(topic)), 'every topic is listed in full');
  const beside = await page.evaluate(() => { const list = document.querySelector('.outline-topics').getBoundingClientRect(); const outline = document.querySelector('.guide-notes').getBoundingClientRect(); return list.right < outline.left && Math.abs(list.top - outline.top) < 2; });
  expect(beside, 'the list sits beside the outline');
  await page.locator('.topic-row').nth(5).click(); await page.waitForTimeout(1200);
  const at = await page.evaluate(() => ({ top: document.querySelectorAll('.oe-page h2')[5].getBoundingClientRect().top, lit: [...document.querySelectorAll('.topic-row')].findIndex(el => el.getAttribute('aria-current')), list: document.querySelector('.outline-topics').getBoundingClientRect().top, focus: document.activeElement.textContent }));
  expect(at.top >= 0 && at.top < 300 && at.lit === 5 && at.focus === TOPICS[5], `a topic jumps there and lights ${JSON.stringify(at)}`);
  expect(at.list >= 0, 'the list stays on screen while the outline scrolls');
  await page.screenshot({ path: path.join(SHOTS, 'jumped.png') });
  const lit = () => page.evaluate(() => [...document.querySelectorAll('.topic-row')].findIndex(el => el.getAttribute('aria-current')));
  await page.locator('.topic-row').nth(6).click(); await page.waitForTimeout(900);
  expect(await lit() === 6, 'a topic too near the end to reach the top still lights');
  await page.mouse.move(800, 500); await page.mouse.wheel(0, -200); await page.waitForTimeout(300); await page.mouse.wheel(0, 900); await page.waitForTimeout(500);
  expect(await lit() >= 7, 'the end of the outline lights the last topic, then Questions');
  await page.mouse.wheel(0, -5000); await page.waitForTimeout(700);
  expect(await lit() === 0, 'the top lights the first');
  await page.locator('.topic-row').nth(5).click(); await page.waitForTimeout(900);
  const sent = [];
  page.on('request', request => { if (/read-progress/.test(request.url())) sent.push(JSON.parse(request.postData() || '{}').read_progress); });
  const count = () => page.locator('.guide-questions-count').innerText();
  await page.locator('.topic-row', { hasText: 'Questions' }).click(); await page.waitForTimeout(900);
  expect(await page.evaluate(() => { const top = document.getElementById('guide-questions').getBoundingClientRect(); return top.top < innerHeight && top.top >= 0; }) && await lit() === 8, 'Questions in the list goes to the questions and lights');
  expect(await count() === '2 of 8 got it', `saved progress is shown (${await count()})`);
  const openAll = async () => { const shut = page.locator('.guide-questions button.group[aria-expanded="false"]'); while (await shut.count()) await shut.first().click(); };
  await openAll();
  const listed = await page.locator('.guide-questions .guide-question-text').allInnerTexts();
  expect(listed.length === QUESTIONS.length && QUESTIONS.every(([q]) => listed.includes(q)), `every question is there once (${listed.length})`);
  expect(await page.locator('.guide-questions .guide-got').count() === 8 && await page.locator('.guide-questions button:has-text("Explain")').count() === 8, 'each with Got it and Explain');
  const groups = await page.locator('.guide-questions .group-name').allInnerTexts();
  expect(groups.includes('How cells divide') && groups.at(-1) === 'More questions', `grouped by topic ${JSON.stringify(groups)}`);
  const got = page.locator('.guide-questions .guide-got');
  await got.nth(0).click(); await got.nth(1).click();
  expect(!sent.length && await count() === '2 of 8 got it', 'marks below the saved progress never lower it');
  await got.nth(2).click(); await got.nth(2).click(); await page.waitForTimeout(400);
  expect(sent.length === 1 && sent[0] === 0.375 && await count() === '3 of 8 got it', `a mark past it raises it once ${JSON.stringify(sent)}`);
  await page.locator('#guide-questions').scrollIntoViewIfNeeded(); await page.evaluate(() => document.getElementById('guide-questions').scrollIntoView({ block: 'start' })); await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS, 'questions.png') });
  await page.reload(); await page.waitForSelector('.guide-questions .group'); await openAll();
  expect(await page.locator('.guide-questions .guide-got[aria-pressed="true"]').count() === 3, 'the marks are still there after a reload');
  // A link to a question: the question is on screen (not scrolled past), and Show in outline goes to its line.
  const onScreen = selector => page.evaluate(sel => { const box = document.querySelector(sel)?.getBoundingClientRect(); return Boolean(box && box.top >= 0 && box.bottom <= innerHeight); }, selector);
  await page.goto(`${base}/guide/${GUIDE}?find=${encodeURIComponent('Which part of the cell releases energy from glucose?')}`);
  await page.waitForSelector('.guide-question.c-card'); await page.waitForTimeout(1500);
  const question = await page.locator('.guide-question.c-card').innerText();
  expect(/Which part of the cell/.test(question) && /Got it/.test(question) && /Explain/.test(question) && await onScreen('.guide-question.c-card'), 'a missed question is on screen with Got it and Explain');
  await page.screenshot({ path: path.join(SHOTS, 'question.png') });
  await page.getByRole('button', { name: 'Show in outline' }).click(); await page.waitForTimeout(900);
  expect(/mitochondrion/.test(await page.locator('.oe-found').textContent().catch(() => '')) && await onScreen('.oe-found'), 'Show in outline lights its line');
  await page.screenshot({ path: path.join(SHOTS, 'found.png') });
}

// A guide with no outline yet: its questions show while the outline is written, and still show once it arrives.
async function firstOpen(browser) {
  const state = makeState();
  state.guides.find(item => item.id === GUIDE).notes = '';
  const { context, page } = await openCell(browser, { base, device: 'desktop', scheme: 'light', bg: 'clouds', state });
  let write;
  const written = new Promise(resolve => { write = resolve; });
  await page.route('**/api/guide-notes', async route => { await written; await route.fulfill({ json: { notes: NOTES } }); });
  await page.goto(`${base}/guide/${GUIDE}`);
  await page.waitForSelector('.guide-questions .group');
  const shown = () => page.locator('.guide-questions .guide-question').count();
  expect(await page.locator('.oe-page').count() === 0 && await shown() === QUESTIONS.length, 'questions show while the outline is being written');
  write();
  await page.waitForSelector('.oe-page h2'); await page.waitForTimeout(300);
  expect(await page.locator('.guide-questions .group').count() > 1 && await shown() === QUESTIONS.length, 'and stay open, by topic, when it arrives');
  await context.close();
}

(async () => {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  const cells = ['desktop', 'phone'].flatMap(d => ['light', 'dark'].flatMap(s => ['clouds', 'wallpaper'].map(b => [d, s, b]))).filter(c => !process.env.ONLY || c.join('-') === process.env.ONLY);
  for (let i = 0; i < cells.length; i += 2) await Promise.all(cells.slice(i, i + 2).map(c => cell(browser, ...c).catch(error => expect(false, `${c.join('-')}: ${error.message}`))));
  if (!process.env.ONLY || process.env.ONLY === 'first') await firstOpen(browser).catch(error => expect(false, `first open: ${error.message}`));
  await browser.close();
})();
