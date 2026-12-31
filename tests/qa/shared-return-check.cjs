// Back to a shared guide or classroom invite after signing in (web/lib/returnTo.mjs), in a real browser against the mock
// API: every sign-in method, a cancelled try, access that changed, and nothing about the guide or invite in analytics.
// Made-up ids, tokens and accounts only. Build and run the app first:
//   NEXT_PUBLIC_CLASSROOMS=1 NEXT_PUBLIC_PER_VIEWER_PROGRESS=1 npm run build --prefix web && npx --prefix web next start web -p 3134
//   BASE=http://localhost:3134 node tests/qa/shared-return-check.cjs   (WIDTHS=1440,390; SHOTS=/some/dir saves screenshots)
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3134';
const SHOTS = process.env.SHOTS || '';
const WIDTHS = (process.env.WIDTHS || '1440,390').split(',').map(Number);
const GUIDE_ID = 'e0000000-0000-4000-8000-000000000001';
const INVITE_TOKEN = 'made-up_token-for-tests-0123456';
const GUIDE = `/sets/${GUIDE_ID}`;
const INVITE = `/join/${INVITE_TOKEN}`;
const expect = (condition, message) => { if (!condition) throw new Error(message); };
const results = [];
const OTHER = '99999999-2222-4333-8444-555555555555'; // the student at this computer before the one who signs in
const OTHER_TOKEN = [{ alg: 'HS256' }, { sub: OTHER, email: 'other.student@example.com', exp: Math.floor(Date.now() / 1000) + 86400 }].map(part => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.') + '.sig';

const guideRow = signedIn => ({
  id: GUIDE_ID, title: 'Cellular respiration: glycolysis to the electron transport chain', question_count: 38, studied_by: 41, visibility: 'link', is_owner: false, saved: false, my_copy_id: null,
  author: { username: 'maya.okafor', display_name: 'Maya Okafor', initials: 'MO' }, signedIn,
  outline: ['## Glycolysis', '- Splits glucose into two pyruvate in the cytosol', '- Nets 2 ATP and 2 NADH', '## Krebs cycle', '- Runs in the mitochondrial matrix'],
});
const room = extra => ({ valid: true, token: INVITE_TOKEN, classroom: { id: 'c0000000-0000-4000-8000-000000000001', name: 'BIO 201 study group', description: 'Weekly review before each exam.', kind: 'study_group', member_count: 14, join_policy: 'open', needs_consent: false, my_status: null, owner: { display_name: 'Maya Okafor' }, ...extra } });
const OFF = { valid: false, reason: 'This invite was turned off.' };
// The Vercel script's part that matters here: each address goes through beforeSend, and what is left is sent, with the
// referrer unless it is this site's own (read in the live script on 2026-12-30).
const VERCEL = `(() => { let before = e => e; const send = () => { const e = before({ type: 'pageview', url: location.href }); if (e) fetch('/_vercel/insights/view', { method: 'POST', body: JSON.stringify({ o: e.url, r: document.referrer.includes(location.host) ? '' : document.referrer }) }); };
  (window.vaq || []).forEach(p => { if (p[0] === 'beforeSend') before = p[1]; }); window.va = (...p) => { if (p[0] === 'beforeSend') before = p[1]; };
  const push = history.pushState; history.pushState = function (...a) { push.apply(this, a); send(); }; send(); })();`;

let browser;
async function open(width) {
  const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, deviceScaleFactor: 2, ...(width === 390 ? { isMobile: true, hasTouch: true } : {}) });
  const state = createState(true);
  await install(context, state);
  // guide / invite: what the server answers now; google: 'ok' | 'cancel'; confirm: sign-up needs an email; expired: every token is refused.
  Object.assign(state, { guide: true, invite: signedIn => room(), google: 'ok', confirm: false, expired: false, joins: 0, ages: [], under13: false, username: 'test.student', sent: [], outside: [], inviteCalls: 0 });
  await context.route(/localhost:8000\//, async route => {
    const request = route.request();
    const at = new URL(request.url()).pathname;
    const signedIn = Boolean(request.headers().authorization);
    if (state.expired && (signedIn || at === '/auth/refresh')) return route.fulfill({ status: 401, json: { detail: 'expired' } });
    if (at === `/guides/${GUIDE_ID}/public`) return state.guide ? route.fulfill({ json: { guide: guideRow(signedIn) } }) : route.fulfill({ status: 404, json: { detail: 'Guide not found' } });
    if (at === INVITE) return route.fulfill({ json: state.invite(signedIn) });
    if (at === '/classrooms/join') { state.joins += 1; return route.fulfill({ json: { status: 'active', classroom_id: 'c0000000-0000-4000-8000-000000000001' } }); }
    if (at === '/auth/age') { state.ages.push(JSON.parse(request.postData())); return state.under13 ? route.fulfill({ status: 403, json: { detail: 'under_13' } }) : route.fulfill({ json: { saved: true } }); }
    if (at === '/auth/me') return route.fulfill({ json: { user_id: USER, email: 'test.student@example.com', name: 'Test Student', age_needed: Boolean(state.ageNeeded) } });
    if (at === '/profiles/me') return route.fulfill({ json: { user_id: USER, username: state.username, display_name: 'Test Student', profile_visibility: 'classmates', suggestions: ['test.student'], can_change: true } });
    return route.fallback();
  });
  const session = { access_token: TOKEN, refresh_token: 'r2', token_type: 'bearer', expires_in: 3600, user: { id: USER, email: 'test.student@example.com', user_metadata: {} } };
  await context.route(/supabase\.co\/auth\/v1\/(authorize|signup|token|recover)/, route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/authorize')) {
      const hash = state.google === 'ok' ? `access_token=${TOKEN}&refresh_token=r2` : 'error=access_denied&error_description=User+cancelled';
      return route.fulfill({ contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(url.searchParams.get('redirect_to') + '#' + hash)})</script>` });
    }
    if (url.pathname.endsWith('/signup')) return route.fulfill({ json: state.confirm ? { id: USER, email: 'test.student@example.com', identities: [{}] } : session });
    if (url.pathname.endsWith('/token')) return JSON.parse(route.request().postData()).password === 'Right-pass1' ? route.fulfill({ json: session }) : route.fulfill({ status: 400, json: { error: 'invalid_grant', error_description: 'Invalid login credentials' } });
    return route.fulfill({ json: {} });
  });
  await context.route(/\/_vercel\//, route => (route.request().url().endsWith('insights/script.js') ? route.fulfill({ contentType: 'text/javascript', body: VERCEL }) : route.fulfill({ status: 200, body: '' })));
  // Everything that leaves for analytics, error reports or another site: address, Referer and body. Loading the script
  // files is left out: like any file of a page they come from this site and carry no event.
  context.on('request', request => {
    const url = request.url();
    if (/\/_vercel\/[\w-]+\/script\.js/.test(url)) return;
    if (/\/_vercel\/|\/api\/client-error/.test(url) || !/^(http:\/\/localhost|data:|blob:|about:)/.test(url)) state.outside.push([request.method(), url, request.headers().referer || '', request.postData() || ''].join(' '));
  });
  const page = await context.newPage();
  const errors = [];
  context.on('weberror', error => errors.push(error.error().message));
  return { context, page, state, errors, width };
}

const landed = (page, to) => page.waitForURL(url => url.pathname === to, { timeout: 15000 });
const inApp = page => page.waitForURL(url => ['/home', '/dashboard'].includes(url.pathname), { timeout: 15000 });
const kept = page => page.evaluate(() => [sessionStorage.getItem('cordiaSharedReturn'), localStorage.getItem('cordiaSharedReturn')]);
const visit = async (page, to, text) => { await page.goto(BASE + to); await page.getByText(text).first().waitFor(); };
const visitGuide = page => visit(page, GUIDE, 'Sign up free to study this');
const visitInvite = page => visit(page, INVITE, 'We’ll bring you back here.');
const age = async page => { await page.locator('#auth-age-month').selectOption('5'); await page.locator('#auth-age-year').selectOption('2004'); };
const google = page => page.getByRole('button', { name: 'Continue with Google' }).click();
async function email(page, password = 'Right-pass1') {
  await page.locator('#auth-email').fill('test.student@example.com');
  await page.locator('#auth-password').fill(password);
  await page.locator('.auth-submit').click();
}
const toSignup = async page => { await page.locator('main, .public').getByRole('link', { name: /^Sign up free/ }).click(); await page.waitForURL('**/signup'); };
const toLogin = async page => { await page.locator('.sets-actions, .jc-actions, .jbad-actions').getByRole('link', { name: 'Sign in' }).click(); await page.waitForURL('**/login'); };
const studyable = page => page.getByRole('link', { name: 'Learn', exact: true }).waitFor();
const shot = async (s, name) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); await s.page.waitForTimeout(700); await s.page.screenshot({ path: path.join(SHOTS, `${name}-${s.width}.png`) }); };

const CASES = {
  'new student, guide, email sign-up': async s => {
    await visitGuide(s.page); await shot(s, 'guide-signed-out');
    await toSignup(s.page); expect(!new URL(s.page.url()).search, 'nothing in the address');
    await age(s.page); await email(s.page); await landed(s.page, GUIDE); await studyable(s.page); await shot(s, 'guide-after-signup');
    expect(s.state.ages.length === 1, 'the age answer was sent once');
    expect((await kept(s.page)).every(value => value === null), 'cleared after use');
    await s.page.goBack(); await s.page.waitForTimeout(800);
    expect(!['/login', '/signup'].includes(new URL(s.page.url()).pathname), 'Back does not reopen the sign-in page');
  },
  'existing student, guide, email sign-in after a wrong password': async s => {
    await visitGuide(s.page); await toLogin(s.page);
    await email(s.page, 'wrong'); await s.page.getByText('Wrong email or password.').waitFor();
    await email(s.page); await landed(s.page, GUIDE); await studyable(s.page);
  },
  'the Sign in link at the top of the page works too': async s => {
    await visitGuide(s.page); await s.page.locator('.public-signin').click(); await s.page.waitForURL('**/login');
    await email(s.page); await landed(s.page, GUIDE);
  },
  'new student, guide, Google; the age question still comes': async s => {
    s.state.ageNeeded = true;
    await visitGuide(s.page); await toLogin(s.page); await google(s.page); await landed(s.page, GUIDE);
    await s.page.getByText('One quick question').waitFor(); await shot(s, 'guide-age-question');
  },
  'Google cancelled, then retried': async s => {
    s.state.google = 'cancel';
    await visitGuide(s.page); await toSignup(s.page); await age(s.page); await google(s.page);
    await s.page.getByText('Sign-in stopped').waitFor();
    s.state.google = 'ok';
    await s.page.getByRole('button', { name: 'Sign in' }).click(); await s.page.waitForURL('**/login');
    await google(s.page); await landed(s.page, GUIDE);
  },
  'phone code, wrong once': async s => {
    await visitGuide(s.page); await toLogin(s.page);
    await s.page.getByRole('button', { name: 'Continue with phone' }).click();
    await s.page.locator('#auth-phone').fill('5555550123'); await s.page.locator('.auth-submit').click();
    await s.page.locator('#auth-code').fill('000000'); await s.page.locator('.auth-submit').click(); await s.page.getByText("That code didn't work").waitFor();
    await s.page.locator('#auth-code').fill('123456'); await s.page.locator('.auth-submit').click(); await landed(s.page, GUIDE);
  },
  'email confirmed in a new tab': async s => {
    s.state.confirm = true;
    await visitInvite(s.page); await toSignup(s.page); await age(s.page); await email(s.page); await s.page.getByText('Check your email to confirm.').waitFor();
    const tab = await s.context.newPage();
    await tab.goto(`${BASE}/auth/callback#access_token=${TOKEN}&refresh_token=r2`); await landed(tab, INVITE);
    await tab.getByRole('button', { name: 'Join' }).waitFor();
    expect((await kept(tab)).every(value => value === null), 'cleared after use');
  },
  'password reset, then sign in from the email’s tab': async s => {
    await visitGuide(s.page); await toLogin(s.page); await s.page.getByRole('button', { name: 'Forgot password?' }).click();
    await s.page.locator('#auth-email').fill('test.student@example.com'); await s.page.locator('.auth-submit').click(); await s.page.getByText('Reset link sent.').waitFor();
    await s.page.close();
    const tab = await s.context.newPage(); await tab.goto(BASE + '/login'); await email(tab); await landed(tab, GUIDE);
  },
  'invite: back to it, and joining is still a tap': async s => {
    await visitInvite(s.page); await shot(s, 'invite-signed-out');
    await toSignup(s.page); await age(s.page); await email(s.page); await landed(s.page, INVITE);
    const join = s.page.getByRole('button', { name: 'Join' }); await join.waitFor(); await shot(s, 'invite-after-signup');
    expect(s.state.joins === 0, 'nothing joined on its own');
    await join.click(); await s.page.waitForURL('**/classrooms/**'); expect(s.state.joins === 1, 'joined once');
  },
  'instructor class: the progress question is still required': async s => {
    s.state.invite = () => room({ kind: 'instructor_class', needs_consent: true });
    await visitInvite(s.page); await toLogin(s.page); await google(s.page); await landed(s.page, INVITE);
    await s.page.getByText('Your instructor can see your progress').waitFor();
    expect(await s.page.getByRole('button', { name: 'Join' }).isDisabled(), 'Join waits for the answer'); expect(s.state.joins === 0, 'not joined');
  },
  'guide made private during sign-up': async s => {
    await visitGuide(s.page); await toLogin(s.page); s.state.guide = false; await email(s.page); await landed(s.page, GUIDE);
    await s.page.getByText("This guide isn’t available").waitFor(); await s.page.getByRole('link', { name: 'Go to Library' }).waitFor();
    expect(!(await s.page.locator('body').innerText()).includes('Cellular respiration'), 'nothing of the guide shows'); await shot(s, 'guide-unavailable-after');
  },
  'invite turned off during sign-up': async s => {
    await visitInvite(s.page); await toLogin(s.page); s.state.invite = () => OFF; await email(s.page); await landed(s.page, INVITE);
    await s.page.getByText('This invite was turned off.').waitFor(); await s.page.getByRole('link', { name: 'Enter a code' }).waitFor();
  },
  'guide a signed-out visitor can’t see: Sign in comes back': async s => {
    s.state.guide = false; await visit(s.page, GUIDE, "This guide isn’t available"); await shot(s, 'guide-unavailable-signed-out');
    expect((await kept(s.page))[0] === null, 'kept only once Sign in is pressed');
    await toLogin(s.page); s.state.guide = true; await email(s.page); await landed(s.page, GUIDE); await studyable(s.page);
  },
  'invite for one person: Sign in comes back': async s => {
    s.state.invite = signedIn => (signedIn ? room() : { valid: false, reason: 'Sign in to see this invite.' });
    await visit(s.page, INVITE, 'It was sent to one person.'); await shot(s, 'invite-one-person-signed-out');
    await toLogin(s.page); await email(s.page); await landed(s.page, INVITE); await s.page.getByRole('button', { name: 'Join' }).waitFor();
  },
  'invite turned off, signed out: sign-in goes home': async s => {
    s.state.invite = () => OFF; await visit(s.page, INVITE, 'This invite was turned off.'); await shot(s, 'invite-off-signed-out');
    await toLogin(s.page); await email(s.page); await inApp(s.page);
  },
  'expired sign-in on a guide': async s => {
    await s.page.goto(BASE + '/login'); await s.page.evaluate(([token, user]) => { localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); }, [TOKEN, USER]);
    s.state.expired = true; await s.page.goto(BASE + GUIDE); await landed(s.page, '/'); await s.page.locator('#auth-email').waitFor();
    s.state.expired = false; await email(s.page); await landed(s.page, GUIDE); await studyable(s.page);
  },
  'expired sign-in, then a different student: home': async s => {
    await s.page.goto(BASE + '/login'); await s.page.evaluate(([token, user]) => { localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); }, [OTHER_TOKEN, OTHER]);
    s.state.expired = true; await s.page.goto(BASE + GUIDE); await landed(s.page, '/'); await s.page.locator('#auth-email').waitFor();
    s.state.expired = false; await email(s.page); await inApp(s.page);
  },
  'expired sign-in, then another student resets a password there: home': async s => {
    await s.page.goto(BASE + '/login'); await s.page.evaluate(([token, user]) => { localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); }, [OTHER_TOKEN, OTHER]);
    s.state.expired = true; await s.page.goto(BASE + GUIDE); await landed(s.page, '/'); await s.page.locator('#auth-email').waitFor(); s.state.expired = false;
    await s.page.goto(BASE + '/login'); await s.page.getByRole('button', { name: 'Forgot password?' }).click();
    await s.page.locator('#auth-email').fill('test.student@example.com'); await s.page.locator('.auth-submit').click(); await s.page.getByText('Reset link sent.').waitFor();
    const tab = await s.context.newPage(); await tab.goto(BASE + '/login'); await email(tab); await inApp(tab); await tab.close();
    await s.page.evaluate(() => localStorage.clear()); await s.page.goto(BASE + '/login'); await email(s.page); await inApp(s.page);
  },
  'expired sign-in, Back, then a different student: home': async s => {
    await s.page.goto(BASE + '/login'); await s.page.evaluate(([token, user]) => { localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); }, [OTHER_TOKEN, OTHER]);
    s.state.expired = true; await s.page.goto(BASE + GUIDE); await landed(s.page, '/'); await s.page.locator('#auth-email').waitFor(); s.state.expired = false;
    await visitGuide(s.page); await toLogin(s.page); await email(s.page); await inApp(s.page);
  },
  'email sent to one student, another signs in: home': async s => {
    s.state.confirm = true; await visitInvite(s.page); await toSignup(s.page); await age(s.page);
    await s.page.locator('#auth-email').fill('other.student@example.com'); await s.page.locator('#auth-password').fill('Right-pass1'); await s.page.locator('.auth-submit').click(); await s.page.getByText('Check your email to confirm.').waitFor();
    const tab = await s.context.newPage(); await tab.goto(BASE + '/login'); await email(tab); await inApp(tab);
  },
  'malformed and outside addresses go home': async s => {
    for (const next of [GUIDE, INVITE, 'https://evil.example', '//evil.example', '/settings']) {
      await s.page.goto(`${BASE}/login?next=${encodeURIComponent(next)}`); await s.page.locator('#auth-email').waitFor();
      expect((await kept(s.page)).every(value => value === null), `${next} was not kept`);
    }
    await s.page.evaluate(until => sessionStorage.setItem('cordiaSharedReturn', JSON.stringify({ path: 'https://evil.example/sets/x', until })), Date.now() + 60000);
    await email(s.page); await inApp(s.page);
  },
  'sign-out in another tab: the next student goes home': async s => {
    await visitGuide(s.page); await toLogin(s.page);
    await s.page.evaluate(() => { window.localStorage.setItem('authToken', 'x'); });
    const other = await s.context.newPage(); await other.goto(BASE + '/privacy'); await other.evaluate(() => localStorage.removeItem('authToken')); await other.close();
    await landed(s.page, '/'); await email(s.page); await inApp(s.page);
  },
  'under 13: no account and nothing kept': async s => {
    await visitGuide(s.page); await toSignup(s.page);
    await s.page.locator('#auth-age-month').selectOption('1'); await s.page.locator('#auth-age-year').selectOption(String(new Date().getFullYear() - 10)); await email(s.page);
    await s.page.getByText('You need to be 13 or older').waitFor(); expect((await kept(s.page)).every(value => value === null), 'nothing kept');
  },
  'under 13 by the server: signed out, not returned': async s => {
    s.state.under13 = true; await visitGuide(s.page); await toSignup(s.page); await age(s.page); await email(s.page);
    await s.page.getByText('You need to be 13 or older').waitFor(); expect((await kept(s.page)).every(value => value === null), 'nothing kept');
    expect(!(await s.page.evaluate(() => localStorage.getItem('authToken'))), 'signed out');
  },
  'username: not over the guide, asked on the next page': async s => {
    s.state.username = null; await visitGuide(s.page); await toLogin(s.page); await email(s.page); await landed(s.page, GUIDE); await studyable(s.page);
    await s.page.waitForTimeout(1200); expect(await s.page.getByText('Pick a username').count() === 0, 'not on the guide');
    await s.page.getByRole('button', { name: 'Back' }).click(); await s.page.getByText('Pick a username').waitFor(); await shot(s, 'username-next-page');
  },
};

(async () => {
  browser = await chromium.launch(process.env.CHROMIUM ? /* another Chromium than Playwright's own */ { executablePath: process.env.CHROMIUM } : {});
  const jobs = WIDTHS.flatMap(width => Object.entries(CASES).filter(([name]) => !process.env.ONLY || name.includes(process.env.ONLY)).map(([name, run]) => ({ width, name, run })));
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const s = await open(job.width);
      try {
        await job.run(s);
        const told = s.state.outside.filter(line => line.includes(GUIDE_ID) || line.includes(INVITE_TOKEN));
        expect(!told.length, `sent out: ${told[0]}`);
        expect(!s.errors.length, `page error: ${s.errors[0]}`);
        results.push([true, s.state.outside.filter(line => line.includes('/_vercel/insights/view')).length]); console.log(`ok   ${job.width} ${job.name}`);
      } catch (error) { results.push([false, 0]); console.log(`FAIL ${job.width} ${job.name}\n     at ${s.page.isClosed() ? 'closed' : s.page.url()} ${String(error.message || error).split('\n').slice(0, 3).join(' | ').slice(0, 400)}`); }
      await s.context.close();
    }
  }));
  await browser.close();
  const passed = results.filter(([ok]) => ok).length;
  console.log(`${passed} of ${results.length} passed; ${results.reduce((sum, [, views]) => sum + views, 0)} page views reached analytics, none with a guide or invite`);
  if (passed !== results.length) process.exitCode = 1;
})();
