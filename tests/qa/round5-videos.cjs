// TU4a round 5: the two recordings for Jude (mock API, no model call).
//   1. walk-after-build.webm: the chat home; the Tutor's reply after a build (a new guide with Learn, the reply that
//      used to open the pane) walks the real navigation: sidebar class, Guides tab, the guide's row, Learn. Then Back
//      returns to the chat.
//   2. open-learn-from-chat-home.webm: "Open Learn for Pledge Test" asked on the chat home, same real path.
//   BASE=http://localhost:3141 OUT=dir node tests/qa/round5-videos.cjs
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3141';
const OUT = process.env.OUT || '.';
const C = 'f0000000-0000-4000-8000-000000000001';
const G = 'a0000000-0000-4000-8000-000000000001';
const learn = answer => ({ answer, action: 'navigate', link: { href: `/learn/${G}`, label: 'Learn for Pledge Test' }, pane: { tool: 'learn', guide_id: G, title: 'Pledge Test', class_id: C }, guide: { id: G, title: 'Pledge Test', folder_id: C } });

async function record(browser, name, question, answer, { back = false } = {}) {
  const dir = path.join(OUT, 'video-tmp');
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, recordVideo: { dir, size: { width: 1440, height: 900 } } });
  const state = createState(true);
  state.newShell = true;
  state.chatReply = () => learn(answer);
  state.meta = { cordia: { v: 1, at: Date.now(), used: ['agent-cursor'], done: [], tips: [], prefs: {}, wt: null } };
  await install(context, state);
  const page = await context.newPage();
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user]) => { localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('cordiaShell', JSON.stringify({ user, on: true })); sessionStorage.setItem('cordiaCursorTest', '1'); }, [TOKEN, USER]);
  await page.goto(BASE + '/home');
  await page.waitForFunction(() => Boolean(window.cordiaCursor), null, { timeout: 60000 });
  await page.waitForTimeout(1500);
  const box = page.locator('textarea.composer-box').first();
  await box.click();
  await box.type(question, { delay: 35 });
  await box.press('Enter');
  await page.waitForFunction(() => window.cordiaCursor.state().running, null, { timeout: 20000 });
  await page.waitForFunction(() => !window.cordiaCursor.state().running, null, { timeout: 30000 });
  await page.waitForTimeout(1800);
  const landed = await page.evaluate(() => location.pathname);
  let returned = '';
  if (back) {
    await page.goBack();
    await page.waitForTimeout(2200);
    returned = await page.evaluate(() => location.pathname);
  }
  const video = page.video();
  await context.close();
  fs.copyFileSync(await video.path(), path.join(OUT, name));
  console.log(name, { landed, returned });
}

(async () => {
  const browser = await chromium.launch();
  fs.mkdirSync(OUT, { recursive: true });
  await record(browser, 'walk-after-build.webm', 'open learn on the guide you just built', 'I built your study guide, Pledge Test. Opening Learn.', { back: true });
  await record(browser, 'open-learn-from-chat-home.webm', 'Open Learn for Pledge Test', 'Opening Learn for Pledge Test.');
  await browser.close();
  fs.rmSync(path.join(OUT, 'video-tmp'), { recursive: true, force: true });
})().catch(error => { console.error(error); process.exit(1); });
