// Browser test: a new account's first screen. The username question and the day-one walkthrough never
// stack (the walkthrough's dim layer must not swallow clicks meant for a dialog); the walkthrough tip
// stays outside the New sheet; Create explains itself and keeps focus; sign-up errors are per field.
//
// Needs the web app on BASE (default http://localhost:3100, built with the default API URL http://localhost:8000).
// Run: node tests/e2e/first-run.e2e.cjs      (SCREENS=<dir> also saves screenshots; BEFORE=1 skips the fixed-only checks)
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3100';
const SCREENS = process.env.SCREENS || '';
const TAG = process.env.TAG || '';

const VIEW = process.env.VIEW === 'phone' ? { width: 390, height: 844 } : { width: 1440, height: 900 };
const SCHEME = process.env.SCHEME === 'dark' ? 'dark' : 'light';

async function open(browser, { viewport = VIEW, colorScheme = SCHEME, route = '/home', signedIn = true, profile = true, onboardingDelay = 700 } = {}) {
  const context = await browser.newContext({ viewport, colorScheme, deviceScaleFactor: 2 });
  const state = createState(false);
  state.onboarding = { step: 'style', completed: false };
  await install(context, state);
  await context.route(/\/api\/new-shell/, route => route.fulfill({ json: { newShell: true } }));
  const username = { claimed: null };
  await context.route(/localhost:8000\/(profiles|onboarding)/, async request => {
    const url = new URL(request.request().url());
    if (url.pathname === '/onboarding' && request.request().method() === 'GET' && onboardingDelay) await new Promise(resolve => setTimeout(resolve, onboardingDelay));
    if (url.pathname === '/profiles/me' && request.request().method() === 'GET' && profile) return request.fulfill({ json: { username: username.claimed, suggestions: username.claimed ? undefined : ['ana.lopez', 'ana_lopez', 'ana.lopez7'] } });
    if (url.pathname === '/profiles/check-username') return request.fulfill({ json: { username: url.searchParams.get('u'), available: true, reason: null } });
    if (url.pathname === '/profiles/me/username') { username.claimed = JSON.parse(request.request().postData()).username; return request.fulfill({ json: { username: username.claimed } }); }
    return request.fallback();
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(BASE + '/pricing');
  await page.evaluate(([token, id, signed]) => {
    localStorage.clear(); sessionStorage.clear();
    if (signed) {
      localStorage.setItem('authToken', token); localStorage.setItem('userId', id); localStorage.setItem('refreshToken', 'r');
      localStorage.setItem('cordiaShell', JSON.stringify({ user: id, on: true }));
    }
  }, [TOKEN, USER, signedIn]);
  await page.goto(BASE + route);
  return { context, page, errors, state };
}

async function shot(page, name) {
  if (SCREENS) await page.screenshot({ path: path.join(SCREENS, `${name}${TAG}.png`) });
}

const covered = (page, selector) => page.evaluate(sel => {
  const node = document.querySelector(sel);
  if (!node) return 'missing';
  const box = node.getBoundingClientRect();
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  return hit && (hit === node || node.contains(hit)) ? 'clear' : (hit?.className?.toString() || hit?.tagName || 'none');
}, selector);

(async () => {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  const results = [];
  const step = async (name, fn) => {
    try { await fn(); results.push(`ok   ${name}`); } catch (error) { results.push(`FAIL ${name}: ${error.message.split('\n')[0]}`); process.exitCode = 1; }
  };

  // B19: the walkthrough is pending and the username question is waiting.
  for (const action of ['Not now', 'Save']) {
    await step(`username dialog answers ${action} with the walkthrough pending`, async () => {
      const { page, errors } = await open(browser);
      await page.locator('.spot').waitFor({ timeout: 10000 });
      await page.waitForTimeout(1500);
      await shot(page, 'home-walkthrough');
      // One layer at a time: the walkthrough is showing, so the question is not.
      assert.equal(await page.getByRole('dialog', { name: 'Pick a username' }).count(), 0, 'the username dialog waits while the walkthrough runs');
      await page.getByRole('button', { name: 'Skip' }).click();
      const dialog = page.getByRole('dialog', { name: 'Pick a username' });
      await dialog.waitFor({ timeout: 8000 });
      assert.equal(await page.locator('.spot-dim').count(), 0, 'no dim layer above the dialog');
      await shot(page, 'username-dialog');
      await dialog.getByRole('button', { name: action, exact: true }).click({ timeout: 3000 });
      await dialog.waitFor({ state: 'detached', timeout: 3000 });
      assert.deepEqual(errors, []);
      await page.context().close();
    });
  }

  await step('a dialog that is open is never covered by the walkthrough', async () => {
    const { page } = await open(browser, { profile: false, onboardingDelay: 0 });
    await page.locator('.spot').waitFor({ timeout: 10000 });
    await page.evaluate(() => {
      const box = document.createElement('div');
      box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.id = 'probe';
      box.style.cssText = 'position:fixed;inset:30% 30%;z-index:10;background:#444;color:#fff';
      box.innerHTML = '<button id="probe-btn">Probe</button>';
      document.body.appendChild(box);
    });
    await page.locator('.spot').waitFor({ state: 'detached', timeout: 3000 });
    assert.equal(await covered(page, '#probe-btn'), 'clear');
    await page.context().close();
  });

  // B25: the tip stays outside the New sheet.
  await step('the walkthrough tip stays outside the New sheet', async () => {
    const { page } = await open(browser, { profile: false, onboardingDelay: 0 });
    await page.locator('.spot').waitFor({ timeout: 10000 });
    await page.locator('[data-spot="new"]:visible').first().click();
    await page.locator('[data-spot="new-options"]').waitFor();
    await page.locator('.spot-label').waitFor();
    await page.waitForTimeout(600);
    const boxes = await page.evaluate(() => {
      const rect = selector => { const node = document.querySelector(selector); const r = node.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
      return { label: rect('.spot-label'), sheet: rect('.new-sheet') };
    });
    await shot(page, 'new-sheet-tip');
    const apart = boxes.label.right <= boxes.sheet.left || boxes.label.left >= boxes.sheet.right || boxes.label.bottom <= boxes.sheet.top || boxes.label.top >= boxes.sheet.bottom;
    assert.ok(apart, `tip ${JSON.stringify(boxes.label)} overlaps sheet ${JSON.stringify(boxes.sheet)}`);
    await page.context().close();
  });

  // B12: Create explains itself and focus stays in the dialog.
  await step('Create with too little text says why and keeps focus in the sheet', async () => {
    const { page } = await open(browser, { profile: false, onboardingDelay: 0 });
    await page.locator('.spot-skip').click();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cordia:new', { detail: { mode: 'paste' } })));
    const sheet = page.locator('.new-sheet');
    await sheet.waitFor();
    await sheet.getByPlaceholder('Paste notes').fill('hi');
    await sheet.getByRole('button', { name: 'Create' }).click({ force: true });
    await page.waitForTimeout(400);
    await shot(page, 'paste-hint');
    await sheet.getByText(/sentence or two/).waitFor({ timeout: 2000 });
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA', 'focus stays in the text box');
    await sheet.getByPlaceholder('Paste notes').fill('hi there, this is long enough');
    assert.equal(await sheet.getByText(/sentence or two/).count(), 0, 'the hint clears once there is enough text');
    await page.context().close();
  });

  // B17: per-field sign-up errors that clear as each field is fixed.
  await step('sign-up errors are per field and clear when fixed', async () => {
    const { page } = await open(browser, { signedIn: false, route: '/signup', profile: false });
    const form = page.locator('#classroom-sign-in');
    await form.getByRole('button', { name: 'Create account' }).last().click();
    await page.waitForTimeout(400);
    await shot(page, 'signup-errors');
    await form.getByText('Enter your email.').waitFor({ timeout: 3000 });
    await form.getByText('Choose a password.').waitFor();
    await form.getByText(/month and year you were born/).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'auth-email', 'focus goes to the first field to fix');
    await form.getByLabel('Email').fill('ana@school.edu');
    assert.equal(await form.getByText('Enter your email.').count(), 0, 'email error clears when typing');
    assert.equal(await form.getByText('Choose a password.').count(), 1, 'the others stay');
    await form.getByLabel('Password', { exact: true }).fill('abc');
    assert.equal(await form.getByText('Choose a password.').count(), 0);
    await form.getByRole('button', { name: 'Create account' }).last().click();
    await form.getByText('Use 8 or more characters.').waitFor();
    await form.locator('#auth-age-month').selectOption('5');
    await form.locator('#auth-age-year').selectOption({ index: 20 });
    assert.equal(await form.getByText(/month and year you were born/).count(), 0, 'birthday error clears when chosen');
    await page.context().close();
  });

  await step('an under-13 birthday still blocks the account', async () => {
    const { page } = await open(browser, { signedIn: false, route: '/signup', profile: false });
    const form = page.locator('#classroom-sign-in');
    await form.getByLabel('Email').fill('kid@school.edu');
    await form.getByLabel('Password', { exact: true }).fill('Abcdef1!');
    await form.locator('#auth-age-month').selectOption('1');
    await form.locator('#auth-age-year').selectOption({ index: 5 });
    await form.getByRole('button', { name: 'Create account' }).last().click();
    await form.getByText('You need to be 13 or older to use Cordia.').waitFor({ timeout: 3000 });
    await page.context().close();
  });

  await browser.close();
  console.log(results.join('\n'));
})();
