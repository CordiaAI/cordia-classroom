// Sharing a guide by link in one step, and the "Share with your class" suggestion on a new guide.
// Mock API only; nothing reaches production.
//   npm run dev --prefix web -- -p 3118
//   BASE=http://localhost:3118 CHROME=... SHOTS=/tmp/share node tests/qa/guide-share-check.cjs
const fs = require('fs');
const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('../e2e/mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3118';
const SHOTS = process.env.SHOTS || '';
const NEW = 'a0000000-0000-4000-8000-000000000001';
const NEXT = 'a0000000-0000-4000-8000-000000000002';
const link = id => `${BASE}/sets/${id}`;
const results = [];
const expect = (c, m) => { if (!c) throw new Error(m); };
const sizes = [[1280, 800], [390, 844]];

// The server's rules that matter here: Link asks for the Honor Code once; a held guide comes back held.
async function session(browser, { size = sizes[0], honor = false, held = false, fail = false, course = null, dark = false } = {}) {
  const context = await browser.newContext({ viewport: { width: size[0], height: size[1] }, permissions: ['clipboard-read', 'clipboard-write'], colorScheme: dark ? 'dark' : 'light' });
  const state = createState(true);
  state.guides.forEach(guide => { guide.created_at = new Date(Date.now() - 3600000).toISOString(); guide.visibility = 'private'; });
  await install(context, state);
  const sent = [];
  await context.route(/localhost:8000\/guides\/[^/]+\/visibility$/, route => {
    const body = JSON.parse(route.request().postData() || '{}');
    sent.push(body);
    if (fail) return route.fulfill({ status: 403, json: { detail: 'Sharing is off for this class.' } });
    if (body.visibility === 'link' && !honor && !body.accept_honor_code) return route.fulfill({ status: 409, json: { detail: 'honor_code_required' } });
    if (body.accept_honor_code) honor = true;
    const guide = state.guides.find(item => route.request().url().includes(item.id));
    Object.assign(guide, body.visibility ? { visibility: body.visibility } : {}, body.attribution ? { attribution: body.attribution } : {});
    return route.fulfill({ json: { visibility: guide.visibility, attribution: guide.attribution || 'named', review_status: held ? 'held' : 'ok', hold_reason: null, class: null } });
  });
  await context.route(/localhost:8000\/sharing\/guides\/[^/]+$/, route => route.fulfill({ json: { visibility: 'private', linked: false, update_available: false, class: course } }));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e.message).slice(0, 200)));
  await page.goto(BASE + '/login');
  await page.evaluate(([t, u, d]) => { localStorage.setItem('authToken', t); localStorage.setItem('userId', u); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('cordiaWalkthroughDone', '1'); if (d) localStorage.setItem('theme', 'dark'); }, [TOKEN, USER, dark]);
  const open = async id => { await page.goto(`${BASE}/guide/${id}`); await page.locator('.vis').waitFor({ timeout: 90000 }); await page.waitForTimeout(1500); };
  const clip = () => page.evaluate(() => navigator.clipboard.readText());
  await page.evaluate(() => navigator.clipboard.writeText('before'));
  return { page, context, sent, errors, open, clip, offer: page.locator('.share-offer') };
}
async function shot(page, name) { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); } }
async function chooseLink(page) {
  await page.getByRole('button', { name: /Who can see this/ }).click();
  await page.getByRole('menuitem', { name: /^Link/ }).click();
}
const toast = (page, text) => page.locator('.c-toast-host').getByText(text).first().waitFor({ timeout: 5000 });

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  async function check(name, options, fn) {
    if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
    const s = await session(browser, options);
    try { await fn(s); expect(!s.errors.length, 'page errors: ' + s.errors.join(' | ')); results.push(true); console.log(`ok   ${name}`); }
    catch (e) { results.push(false); console.log(`FAIL ${name}\n     ${String(e.message || e).slice(0, 400)}`); }
    await s.context.close();
  }

  for (const size of sizes) {
    await check(`${size[0]}: menu, first share: Link, Honor Code, and the link is copied`, { size }, async ({ page, open, clip, sent }) => {
      await open(NEW);
      await page.getByRole('button', { name: /Who can see this/ }).click(); await page.waitForTimeout(500);
      await shot(page, `menu-${size[0]}`); await page.keyboard.press('Escape');
      await chooseLink(page);
      await page.getByRole('dialog', { name: 'Share by link?' }).waitFor();
      expect(await clip() === 'before', 'copied before the Honor Code');
      await page.getByRole('button', { name: 'Agree and share' }).click();
      await toast(page, /Link copied/);
      expect(await clip() === link(NEW), 'clipboard: ' + await clip());
      expect(sent.length === 2 && sent[1].accept_honor_code === true, JSON.stringify(sent));
      await shot(page, `menu-copied-${size[0]}`);
    });
    await check(`${size[0]}: suggestion shows on a new guide and shares nothing by itself`, { size }, async ({ page, open, offer, sent, clip }) => {
      await open(NEW); await offer.waitFor();
      expect(sent.length === 0 && await clip() === 'before', 'something was shared or copied');
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      expect(wide <= 0, `sideways scroll ${wide}px`);
      await shot(page, `suggestion-${size[0]}`);
      await offer.getByRole('button', { name: 'Share by link' }).click();
      await page.getByRole('dialog', { name: 'Share by link?' }).waitFor();
      await shot(page, `suggestion-honor-${size[0]}`);
      await page.getByRole('button', { name: 'Agree and share' }).click();
      await toast(page, /Link copied/);
      expect(await clip() === link(NEW), 'clipboard: ' + await clip());
      expect(await offer.count() === 0, 'still offered');
    });
  }
  await check('dark: suggestion', { dark: true }, async ({ page, open, offer }) => { await open(NEW); await offer.waitFor(); await shot(page, 'suggestion-dark'); });
  await check('menu, Honor Code already accepted: one press shares and copies', { honor: true }, async ({ page, open, clip, sent }) => {
    await open(NEW); await chooseLink(page); await toast(page, /Link copied/);
    expect(sent.length === 1 && await clip() === link(NEW), JSON.stringify(sent));
  });
  await check('Make private in the Honor Code sheet copies and shares nothing, and ends the offer', {}, async ({ page, open, offer, clip, sent }) => {
    await open(NEW); await offer.getByRole('button', { name: 'Share by link' }).click();
    await page.getByRole('button', { name: 'Make private' }).click(); await toast(page, /Kept private/);
    expect(await clip() === 'before' && sent.every(body => !body.accept_honor_code), 'shared');
    expect(await offer.count() === 0, 'still offered');
  });
  await check('held for review: no link copied', { honor: true, held: true }, async ({ page, open, clip }) => {
    await open(NEW); await chooseLink(page); await toast(page, /Held for review/);
    expect(await clip() === 'before', 'copied a held guide');
  });
  await check('refused by the server: no link copied', { fail: true }, async ({ page, open, clip }) => {
    await open(NEW); await chooseLink(page); await toast(page, /Sharing is off/);
    expect(await clip() === 'before', 'copied');
  });
  await check('class with sharing off: never offered', { course: { id: 'c', code: 'BIO101', sharing_blocked: true } }, async ({ open, offer }) => {
    await open(NEW); expect(await offer.count() === 0, 'offered');
  });
  await check('one guide a week; the same guide keeps it on reload', {}, async ({ open, offer }) => {
    await open(NEW); await offer.waitFor(); await open(NEW); await offer.waitFor();
    await open(NEXT); expect(await offer.count() === 0, 'offered on a second guide');
  });
  await check('closed: never offered again, also after signing in afresh', {}, async ({ page, open, offer }) => {
    await open(NEW); await offer.getByRole('button', { name: /suggest sharing again/ }).click();
    expect(await offer.count() === 0, 'still there');
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => Boolean(document.activeElement.closest('.vis'))), 'focus was lost');
    await page.waitForTimeout(2500); // the account copy saves
    await page.evaluate(() => Object.keys(localStorage).filter(key => /^cordia(Progress|ShareOffered)/.test(key)).forEach(key => localStorage.removeItem(key)));
    await open(NEW); expect(await offer.count() === 0, 'offered again');
  });
  await browser.close();
  console.log(`${results.filter(Boolean).length}/${results.length} passed`);
  process.exit(results.every(Boolean) ? 0 : 1);
})();
