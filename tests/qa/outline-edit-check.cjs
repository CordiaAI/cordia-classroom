// Editing the Outline in a real browser with the mock API: Tab and Shift+Tab nest points, the keyboard can leave, and
// dictation types at the caret (a fake speech recognizer, as in dictation-check.cjs).
//   CHROME=/opt/pw-browsers/chromium BASE=http://localhost:3123 SHOTS=/some/dir node tests/qa/outline-edit-check.cjs
const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { createState } = require('./mock-api.cjs');
const { openCell } = require('./matrix-setup.cjs');

const base = process.env.BASE || 'http://localhost:3123';
const GUIDE = 'a0000000-0000-4000-8000-000000000002';
const NOTES = '## Cells\n- One\n- Two\n- Three';
const expect = (ok, message) => { if (!ok) { console.log('FAIL', message); process.exitCode = 1; } else console.log('ok  ', message); };
const FAKE = () => {
  class Fake { constructor() { window.__rec = this; } start() { this.live = true; } stop() { this.finish(); } abort() { this.live = false; } finish() { if (this.live) { this.live = false; setTimeout(() => this.onend?.(), 0); } } }
  window.__emit = (index, rows) => window.__rec.onresult({ resultIndex: index, results: rows.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal })) });
  window.SpeechRecognition = Fake;
};

(async () => {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  for (const device of ['desktop', 'phone']) {
    const state = createState(true);
    const guide = state.guides.find(item => item.id === GUIDE);
    guide.notes = NOTES;
    const { context, page } = await openCell(browser, { base, device, scheme: device === 'phone' ? 'dark' : 'light', bg: 'clouds', state });
    let saved = null;
    await page.route(new RegExp(`/guides/${GUIDE}$`), route => { if (route.request().method() === 'PATCH') { saved = route.request().postDataJSON().notes; return route.fulfill({ json: { guide: { ...guide, notes: saved } } }); } return route.fallback(); });
    await page.addInitScript(FAKE);
    await page.goto(`${base}/guide/${GUIDE}`);
    await page.waitForSelector('.oe-page li'); await page.waitForTimeout(600);
    await page.addStyleTag({ content: '.c-tip { display: none !important; }' });
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    const caret = (text, offset) => page.evaluate(([t, o]) => { const walk = document.createTreeWalker(document.querySelector('.oe-page'), 4); let node; while ((node = walk.nextNode())) if (node.nodeValue.trim() === t) { getSelection().collapse(node, o ?? node.nodeValue.length); return; } throw new Error('no ' + t); }, [text, offset]);
    const settled = async want => { await page.waitForFunction(() => /Saved/.test(document.querySelector('.oe-status')?.textContent || ''), null, { timeout: 5000 }).catch(() => {}); return JSON.stringify(saved) === JSON.stringify(want) || saved; };

    await caret('Two'); await page.keyboard.press('Tab');
    let got = await settled('## Cells\n- One\n  - Two\n- Three');
    expect(got === true, `${device}: Tab nests a point and it is saved ${got === true ? '' : got}`);
    await page.keyboard.press('Tab'); await page.keyboard.type('!'); await page.waitForTimeout(1300);
    got = await settled('## Cells\n- One\n  - Two!\n- Three');
    expect(got === true, `${device}: a second Tab goes no deeper, and typing goes on in place ${got === true ? '' : got}`);
    await page.keyboard.press('Shift+Tab'); await page.waitForTimeout(1300);
    got = await settled('## Cells\n- One\n- Two!\n- Three');
    expect(got === true, `${device}: Shift+Tab brings it back ${got === true ? '' : got}`);
    expect(await page.evaluate(() => !document.querySelector('.oe-page [style]')), `${device}: nesting leaves no stray styling`);
    await page.evaluate(() => { const lines = document.querySelectorAll('.oe-page li'); getSelection().setBaseAndExtent(lines[1].firstChild, 1, lines[2].firstChild, 2); });
    await page.keyboard.press('Tab'); await page.waitForTimeout(1300);
    expect(saved === '## Cells\n- One\n  - Two!\n  - Three', `${device}: several selected points nest together`);
    await page.keyboard.press('Shift+Tab'); await page.waitForTimeout(1300);
    await caret('One'); await page.keyboard.press('Tab'); await page.waitForTimeout(1100);
    expect(saved === '## Cells\n- One\n- Two!\n- Three', `${device}: the first point stays`);

    // Dictation: at the caret, spaced from the words around it.
    await caret('Three', 5);
    await page.getByRole('button', { name: 'Dictate' }).click();
    const top = () => page.evaluate(() => document.querySelector('.oe-page').getBoundingClientRect().top);
    await page.waitForTimeout(400);
    const before = await top();
    await page.evaluate(() => window.__emit(0, [['is the', false]])); await page.waitForTimeout(150);
    expect(await page.locator('.dictation-interim').innerText() === 'is the' && !(await page.locator('.oe-page').innerText()).includes('is the'), `${device}: words still being heard show above the page, not in it`);
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `outline-edit-${device}.png`) });
    await page.evaluate(() => window.__emit(0, [['is the last', true]])); await page.waitForTimeout(100);
    expect(await top() === before, `${device}: the page does not move while listening`);
    await page.getByRole('button', { name: 'Dictate' }).click(); await page.waitForTimeout(1300);
    got = await settled('## Cells\n- One\n- Two!\n- Three is the last');
    expect(got === true, `${device}: dictated words are saved ${got === true ? '' : got}`);
    await page.keyboard.type(' one'); await page.waitForTimeout(100);
    expect((await page.locator('.oe-page').innerText()).includes('Three is the last one'), `${device}: the caret is after them`);
    // Typing while the mic is on stops it and keeps both.
    await page.getByRole('button', { name: 'Dictate' }).click();
    await page.evaluate(() => window.__emit(0, [['of all', true]])); await page.waitForTimeout(100);
    await caret('One'); await page.keyboard.type(' x'); await page.waitForTimeout(1300);
    got = await settled('## Cells\n- One x\n- Two!\n- Three is the last one of all');
    expect(got === true && await page.getByRole('button', { name: 'Dictate' }).getAttribute('aria-pressed') === 'false', `${device}: typing stops the mic and keeps what was heard ${got === true ? '' : got}`);

    // Selected words stay when the mic hears nothing.
    await page.evaluate(() => { const line = document.querySelectorAll('.oe-page li')[1]; getSelection().selectAllChildren(line); });
    await page.getByRole('button', { name: 'Dictate' }).click(); await page.waitForTimeout(100);
    await page.getByRole('button', { name: 'Dictate' }).click(); await page.waitForTimeout(100);
    expect((await page.locator('.oe-page li').nth(1).innerText()) === 'Two!', `${device}: dictating over a selection never deletes it`);

    await page.keyboard.press('Escape'); await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !document.activeElement.classList.contains('oe-page')), `${device}: Escape, then Tab, leaves the page`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${device}: no sideways scroll`);
    await context.close();
  }
  await browser.close();
})();
