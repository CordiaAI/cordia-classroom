// The dialog stack in a real browser against the mock API (F4 escape round): Make it yours, Send feedback and the
// keyboard shortcuts sheet with the upgrade window opened over them by a plan limit (402). Only the topmost dialog
// takes Escape, Tab and outside clicks; closing it puts focus back in the dialog beneath; closing that one puts it
// back on its opener. Run the app first (a build, or dev):
//   npm run build --prefix web && npx --prefix web next start web -p 3134
//   BASE=http://localhost:3134 node tests/qa/dialog-stack-check.cjs   (WIDTHS=1440,390; SHOTS=/some/dir saves screenshots)
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3134';
const SHOTS = process.env.SHOTS || '';
const WIDTHS = (process.env.WIDTHS || '1440,390').split(',').map(Number);
const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };

async function check(name, fn) {
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 3).join(' | ').slice(0, 400)}`); }
}

// A control that is on screen in both shells and at both widths: the account row, or the avatar on a phone.
const OPENER = '.c-side-account:visible, .c-avatar:visible';
const LIMIT = { code: 'limit_reached', feature: 'ai_quiz', resets_at: '2026-12-01T00:00:00+00:00', upgrade_tier: 'pro', message: 'No AI quizzes left.' };
// Which dialog focus is in, and on what.
const focus = page => page.evaluate(() => {
  const a = document.activeElement;
  const box = a?.closest('[role=dialog],[role=alertdialog]');
  const where = !box ? (a === document.body ? 'BODY' : 'page') : box.classList.contains('upgrade-dialog') ? 'upgrade' : box.classList.contains('miy-sheet') ? 'miy' : box.classList.contains('feedback-modal') ? 'feedback' : box.classList.contains('keys-sheet') ? 'keys' : 'other';
  return { where, id: a?.id || '', mark: a?.getAttribute('data-check') || '', text: (a?.getAttribute('aria-label') || a?.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40) };
});
const visible = page => page.evaluate(() => [...document.querySelectorAll('[role=dialog][aria-modal=true],[role=alertdialog][aria-modal=true]')]
  .filter(d => d.getClientRects().length && getComputedStyle(d).visibility !== 'hidden')
  .map(d => (d.classList.contains('upgrade-dialog') ? 'upgrade' : d.classList.contains('miy-sheet') ? 'miy' : d.classList.contains('feedback-modal') ? 'feedback' : d.classList.contains('keys-sheet') ? 'keys' : d.className.slice(0, 24))));
const fireLimit = page => page.evaluate(detail => window.dispatchEvent(new CustomEvent('cordia:limit', { detail })), LIMIT);
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); } };

// Each sheet: how to open it from a marked opener, which dialog class it has, and a control inside it to sit on.
const SHEETS = {
  miy: {
    label: 'Make it yours',
    async open(page) {
      await page.goto(BASE + '/settings');
      const opener = page.locator('[data-agent-target="settings.make-it-yours"]');
      await opener.waitFor({ timeout: 120000 });
      await opener.evaluate(node => node.setAttribute('data-check', 'opener'));
      await opener.focus();
      await page.keyboard.press('Enter');
      await page.locator('.miy-sheet').waitFor();
      await page.waitForTimeout(400); // the opening slide
      const inner = page.locator('.miy-sheet .miy-close');
      await inner.evaluate(node => node.setAttribute('data-check', 'inner'));
      await inner.focus();
    },
  },
  feedback: {
    label: 'Send feedback',
    async open(page) {
      await gotoLibrary(page);
      const opener = page.locator(OPENER).first();
      await opener.evaluate(node => node.setAttribute('data-check', 'opener'));
      await opener.focus();
      await page.keyboard.press('Alt+KeyF');
      await page.locator('.feedback-modal').waitFor();
      const inner = page.locator('.feedback-modal textarea');
      await inner.evaluate(node => node.setAttribute('data-check', 'inner'));
      await inner.focus();
      await page.keyboard.type('The flashcards skip a card after Undo.');
    },
  },
  keys: {
    label: 'Keyboard shortcuts',
    async open(page) {
      await gotoLibrary(page);
      const opener = page.locator(OPENER).first();
      await opener.evaluate(node => node.setAttribute('data-check', 'opener'));
      await opener.focus();
      await page.keyboard.press('Shift+Slash');
      await page.locator('.keys-sheet').waitFor();
      const inner = page.locator('.keys-sheet button[aria-label="Close"]');
      await inner.evaluate(node => node.setAttribute('data-check', 'inner'));
      await inner.focus();
    },
  },
};

async function gotoLibrary(page) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try { await page.goto(BASE + '/library', { timeout: 120000 }); break; } catch (error) { if (attempt === 2) throw error; await page.waitForTimeout(500); }
  }
  await page.locator(OPENER).first().waitFor({ timeout: 120000 });
  await page.waitForTimeout(300);
}

let browser;
async function session(width, setup) {
  const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 } });
  const state = createState(true);
  await install(context, state);
  if (setup) await setup(context);
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(BASE + '/login', { timeout: 120000 });
  await page.evaluate(([token, user]) => { localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('theme', 'light'); }, [TOKEN, USER]);
  return { context, page, problems };
}

(async () => {
  browser = await chromium.launch();
  for (const width of WIDTHS) {
    for (const [key, sheet] of Object.entries(SHEETS)) {
      const { context, page, problems } = await session(width);
      const tag = `${sheet.label} @${width}`;
      try {
        await check(`${tag}: opens from its opener with focus inside`, async () => {
          await sheet.open(page);
          const at = await focus(page);
          expect(at.where === key && at.mark === 'inner', `focus ${JSON.stringify(at)}`);
        });
        await check(`${tag}: Cmd+K, Alt+F and ? open nothing over it`, async () => {
          for (const press of ['ControlOrMeta+k', 'Alt+KeyF', 'Shift+Slash']) {
            await page.locator(`[data-check="inner"]`).focus();
            await page.keyboard.press(press);
            await page.waitForTimeout(250);
            const open = await visible(page);
            expect(open.length === 1 && open[0] === key, `${press}: open ${open.join(',')}`);
          }
          if (key === 'feedback') {
            // "?" typed into the draft is just a character: take it back out.
            const value = await page.locator('.feedback-modal textarea').inputValue();
            if (value.endsWith('?')) await page.keyboard.press('Backspace');
          }
        });
        await check(`${tag}: a 402 opens the upgrade window on top, with focus in it`, async () => {
          await page.locator('[data-check="inner"]').focus();
          await fireLimit(page);
          await page.locator('.upgrade-dialog').waitFor();
          await page.waitForTimeout(250);
          const open = await visible(page);
          expect(open.includes('upgrade') && open.includes(key), `open ${open.join(',')}`);
          const at = await focus(page);
          expect(at.where === 'upgrade', `focus ${JSON.stringify(at)}`);
          await shot(page, `${key}-${width}-upgrade-over`);
        });
        await check(`${tag}: Tab and Shift+Tab stay in the upgrade window`, async () => {
          for (const press of ['Tab', 'Shift+Tab']) {
            for (let i = 0; i < 12; i += 1) {
              await page.keyboard.press(press);
              const at = await focus(page);
              expect(at.where === 'upgrade', `${press} #${i + 1}: ${JSON.stringify(at)}`);
            }
          }
        });
        await check(`${tag}: Escape once closes only the upgrade window; focus is back in the sheet`, async () => {
          await page.keyboard.press('Escape');
          await page.waitForTimeout(400);
          const open = await visible(page);
          expect(open.length === 1 && open[0] === key, `open after one Escape: ${open.join(',') || 'none'}`);
          const at = await focus(page);
          expect(at.where === key && at.mark === 'inner', `focus ${JSON.stringify(at)}`);
          if (key === 'feedback') {
            const value = await page.locator('.feedback-modal textarea').inputValue();
            expect(value === 'The flashcards skip a card after Undo.', `draft "${value}"`);
          }
          await shot(page, `${key}-${width}-after-one-escape`);
        });
        await check(`${tag}: a click outside the upgrade window closes only it`, async () => {
          await fireLimit(page);
          await page.locator('.upgrade-dialog').waitFor();
          await page.mouse.click(6, 6);
          await page.waitForTimeout(400);
          const open = await visible(page);
          expect(open.length === 1 && open[0] === key, `open after outside click: ${open.join(',') || 'none'}`);
          const at = await focus(page);
          expect(at.where === key, `focus ${JSON.stringify(at)}`);
        });
        await check(`${tag}: Escape again closes the sheet; focus returns to its opener`, async () => {
          await page.locator('[data-check="inner"]').focus();
          await page.keyboard.press('Escape');
          await page.waitForTimeout(500);
          const open = await visible(page);
          expect(open.length === 0, `still open: ${open.join(',')}`);
          const at = await focus(page);
          expect(at.mark === 'opener', `focus ${JSON.stringify(at)}`);
        });
        await check(`${tag}: no page errors`, async () => expect(!problems.length, problems.join(' | ')));
      } finally {
        await context.close();
      }
    }

    // The username and age forms (Layout) answer late, while a sheet is open: they wait, and show as soon as it closes.
    for (const late of ['claim', 'age']) {
      for (const [key, sheet] of Object.entries(SHEETS)) {
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        const { context, page, problems } = await session(width, async context => {
          if (late === 'claim') await context.route(/localhost:8000\/profiles\/me$/, async route => { await gate; route.fulfill({ json: { username: null, display_name: 'Test Student', suggestions: ['test.student', 'tstudent'] } }); });
          else await context.route(/localhost:8000\/auth\/me$/, async route => { await gate; route.fulfill({ json: { user_id: USER, email: 'test.student@example.com', name: 'Test Student', age_needed: true } }); });
        });
        await page.evaluate(() => { try { sessionStorage.clear(); } catch { /* none */ } });
        const form = late === 'claim' ? 'form.claim' : 'form.ag';
        const tag = `${late === 'claim' ? 'Username form' : 'Age form'} late over ${sheet.label} @${width}`;
        try {
          await check(`${tag}: waits while the sheet is open, then shows with focus in it; Tab stays in it`, async () => {
            await sheet.open(page);
            release();
            await page.waitForTimeout(1500);
            expect(await page.locator(form).count() === 0, 'the form showed over the sheet');
            const at = await focus(page);
            expect(at.where === key, `focus left the sheet: ${JSON.stringify(at)}`);
            await page.locator('[data-check="inner"]').focus();
            await page.keyboard.press('Escape');
            await page.locator(form).waitFor({ timeout: 5000 });
            await page.waitForTimeout(400);
            const open = await visible(page);
            expect(open.length === 1, `open: ${open.join(',')}`);
            const inForm = () => page.evaluate(sel => Boolean(document.activeElement?.closest(sel)), form);
            expect(await inForm(), `focus not in the form: ${JSON.stringify(await focus(page))}`);
            for (const press of ['Tab', 'Shift+Tab']) {
              for (let i = 0; i < 8; i += 1) {
                await page.keyboard.press(press);
                expect(await inForm(), `${press} #${i + 1} left the form: ${JSON.stringify(await focus(page))}`);
              }
            }
          });
          await check(`${tag}: no page errors`, async () => expect(!problems.length, problems.join(' | ')));
        } finally {
          await context.close();
        }
      }
    }

    // Send feedback hitting a real 402 on Send: the button goes away under focus while the request runs, so the
    // upgrade window hands focus back to the sheet itself; the draft is kept.
    const { context, page, problems } = await session(width, async context => {
      await context.route(/localhost:8000\/feedback$/, route => (route.request().method() === 'POST'
        ? route.fulfill({ status: 402, json: { detail: LIMIT } })
        : route.fallback()));
    });
    const tag = `Send feedback, real 402 on Send @${width}`;
    try {
      await check(`${tag}: one Escape closes the upgrade window; focus in the sheet; draft kept`, async () => {
        await SHEETS.feedback.open(page);
        await page.locator('.feedback-submit').focus();
        await page.keyboard.press('Enter');
        await page.locator('.upgrade-dialog').waitFor();
        await page.waitForTimeout(300);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(400);
        const open = await visible(page);
        expect(open.length === 1 && open[0] === 'feedback', `open ${open.join(',') || 'none'}`);
        const at = await focus(page);
        expect(at.where === 'feedback', `focus ${JSON.stringify(at)}`);
        const value = await page.locator('.feedback-modal textarea').inputValue();
        expect(value === 'The flashcards skip a card after Undo.', `draft "${value}"`);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(400);
        expect((await visible(page)).length === 0, 'sheet still open');
        const back = await focus(page);
        expect(back.mark === 'opener', `focus ${JSON.stringify(back)}`);
      });
      await check(`${tag}: no page errors`, async () => expect(!problems.length, problems.join(' | ')));
    } finally {
      await context.close();
    }
  }
  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`\n${results.length - failed} of ${results.length} checks pass`);
  process.exit(failed ? 1 : 0);
})();
