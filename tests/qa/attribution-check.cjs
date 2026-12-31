// Where a new student came from, in a real browser against `next start` and the mock API. Every person, guide and
// invite here is made up. For each way in, sign-up must send fixed labels only, a sign-in provider must never become
// the source, and no guide id, invite token, address or campaign text may be kept or sent anywhere.
//   BASE=http://localhost:3141 node tests/qa/attribution-check.cjs     OUT=file saves what sign-up sent
const path = require('path');
const fs = require('fs');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3141';
const GUIDE = 'a0000000-0000-4000-8000-00000000abcd';
const INVITE = 'madeupinvitetoken0123456789';
const NOISE = 'do-not-keep-me';
const KEYS = ['v', 'first_channel', 'first_source', 'first_landing', 'signup_channel', 'signup_source', 'signup_landing', 'first_seen'].sort().join();
const sent = {};
let failed = 0;
const expect = (condition, message) => { if (!condition) throw new Error(message); };

async function person(browser, { blocked = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const state = createState(false);
  await install(context, state);
  if (blocked) await context.addInitScript(() => { Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('blocked', 'SecurityError'); } }); });
  const ages = [];
  const outside = [];
  context.on('request', request => {
    const url = request.url();
    if (/^(data|blob):/.test(url) || /localhost:8000|supabase\.co|accounts\.google\.com/.test(url)) return;
    outside.push(`${request.method()} ${url} ${request.postData() || ''}`);
  });
  let ageSaved = false;
  await context.route(/localhost:8000\/auth\/age$/, route => { ages.push(JSON.parse(route.request().postData())); ageSaved = true; return route.fulfill({ json: { saved: true } }); });
  await context.route(/localhost:8000\/auth\/me$/, route => route.fulfill({ json: { user_id: USER, email: 'test.student@example.com', name: 'Test Student', age_needed: !ageSaved } }));
  await context.route(/localhost:8000\/guides\/[^/]+\/public$/, route => route.fulfill({ json: { guide: { id: GUIDE, title: 'Made-up guide', visibility: 'link', notes: '- One note', study_guide: 'Q1: What is this?\nA1: A made-up guide.', flashcards: [] } } }));
  await context.route(/localhost:8000\/join\//, route => route.fulfill({ json: { valid: true, classroom: { id: 'c0000000-0000-4000-8000-000000000001', name: 'Made-up class', kind: 'study_group', member_count: 3 } } }));
  await context.route(/supabase\.co\/auth\/v1\/signup/, route => route.fulfill({ json: { access_token: TOKEN, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, user: { id: USER, email: 'test.student@example.com', user_metadata: {} } } }));
  // Google sign-in: Supabase sends the browser to Google's page, which sends it back.
  await context.route(/supabase\.co\/auth\/v1\/authorize/, route => route.fulfill({ contentType: 'text/html', body: '<script>location.replace("https://accounts.google.com/made-up")</script>' }));
  await context.route(/accounts\.google\.com/, route => route.fulfill({ contentType: 'text/html', body: `<a id="allow" href="${BASE}/auth/callback#access_token=${TOKEN}&refresh_token=r">Allow</a> <a id="cancel" href="${BASE}/signup">Cancel</a>` }));
  const page = await context.newPage();
  const visit = (where, referer) => page.goto(BASE + where, { referer, waitUntil: 'load' });
  // The note as kept, once the page has written it.
  const note = async () => { await page.waitForTimeout(400); return page.evaluate(() => { try { return localStorage.getItem('cordiaFirstTouch'); } catch { return null; } }); };
  const age = async () => { await page.selectOption('#auth-age-month', '3'); await page.selectOption('#auth-age-year', '2004'); };
  const settled = async () => { for (let i = 0; i < 60 && !ages.length; i += 1) await page.waitForTimeout(250); expect(ages.length, 'sign-up sent no age'); };
  const email = async () => {
    await page.waitForSelector('#auth-age-month');
    await page.fill('#auth-email', 'test.student@example.com');
    await page.fill('#auth-password', 'Made-up-Pass1!');
    await age();
    await page.click('form button[type=submit]');
    await settled();
  };
  const google = async button => {
    await page.waitForSelector('#auth-age-month');
    await age();
    await page.getByRole('button', { name: /google/i }).click();
    await page.click(button);
  };
  return { context, page, visit, note, email, google, settled, ages, outside };
}

function labels(body, channel, source, landing, first = {}) {
  const a = body.acquisition;
  expect(a, 'no source was sent');
  expect(Object.keys(a).sort().join() === KEYS, `unexpected fields: ${Object.keys(a)}`);
  const want = { signup_channel: channel, signup_source: source, signup_landing: landing, first_channel: channel, first_source: source, first_landing: landing, ...first };
  for (const [key, value] of Object.entries(want)) expect(a[key] === value, `${key} is ${a[key]}, not ${value}`);
}

const CASES = {
  'search, then email sign-up': async p => {
    await p.visit(`/?utm_campaign=${NOISE}&ref=${NOISE}&gclid=`, 'https://www.google.com/');
    await p.note();
    await p.visit('/signup');
    await p.email();
    labels(p.ages[0], 'organic_search', 'google', '/');
    expect(await p.note() === null, 'the note stayed after the account was made');
  },
  'assistant, then Google sign-in': async p => {
    await p.visit('/', 'https://chatgpt.com/');
    await p.note();
    await p.visit('/signup');
    await p.google('#allow');
    await p.settled();
    labels(p.ages[0], 'ai_assistant', 'chatgpt', '/');
  },
  'Google sign-in cancelled, then email': async p => {
    await p.visit('/', 'https://www.bing.com/');
    await p.note();
    await p.visit('/signup');
    await p.google('#cancel');
    await p.page.waitForURL(/\/signup/);
    await p.visit('/signup', 'https://accounts.google.com/');  // the browser drops the referrer from https to local http
    expect(/accounts\.google\.com/.test(await p.page.evaluate(() => document.referrer)), 'the return had no Google referrer, so this proves nothing');
    await p.email();
    labels(p.ages[0], 'organic_search', 'bing', '/');
  },
  'only a Google sign-in return, no earlier visit': async p => {
    await p.visit('/signup', 'https://accounts.google.com/');
    expect(await p.note() === null, 'a sign-in page was noted as a source');
    await p.email();
    expect(!p.ages[0].acquisition, 'a source was invented');
  },
  'shared guide, then email sign-up': async p => {
    await p.visit(`/sets/${GUIDE}?utm_source=${NOISE}`, 'https://www.instagram.com/');
    expect(!(await p.note()).includes(GUIDE), 'the guide id was kept');
    await p.visit('/signup');
    await p.email();
    labels(p.ages[0], 'shared_guide', null, 'shared_guide');
  },
  'shared guide, then Google sign-in': async p => {
    await p.visit(`/sets/${GUIDE}`);
    await p.note();
    await p.visit('/signup');
    await p.google('#allow');
    await p.settled();
    labels(p.ages[0], 'shared_guide', null, 'shared_guide');
  },
  'class invite, then email sign-up': async p => {
    await p.visit(`/join/${INVITE}`);
    expect(!(await p.note()).includes(INVITE), 'the invite token was kept');
    await p.visit('/signup');
    await p.email();
    labels(p.ages[0], 'classroom_invite', null, 'classroom_invite');
  },
  'search first, shared guide later': async p => {
    await p.visit('/', 'https://www.google.com/');
    await p.note();
    await p.visit(`/sets/${GUIDE}`);
    await p.note();
    await p.visit('/signup');
    await p.email();
    labels(p.ages[0], 'shared_guide', null, 'shared_guide', { first_channel: 'organic_search', first_source: 'google', first_landing: '/' });
  },
  'typed the address': async p => {
    await p.visit('/');
    await p.note();
    await p.visit('/signup');
    await p.email();
    labels(p.ages[0], 'direct_or_unknown', null, '/');
  },
  'unlisted site and campaign text': async p => {
    await p.visit(`/?utm_source=${NOISE}&utm_medium=${NOISE}`, `https://${NOISE}.example/`);
    await p.note();
    await p.visit('/signup');
    await p.email();
    labels(p.ages[0], 'other_referral', null, '/');
  },
  'note from before the labels': async p => {
    await p.visit('/robots.txt');
    await p.page.evaluate(noise => localStorage.setItem('cordiaFirstTouch', JSON.stringify({ at: Date.now() - 86400000, landing_path: '/', referrer_host: 'www.perplexity.ai', utm_campaign: noise, ref: noise })), NOISE);
    await p.visit('/signup');
    expect(!(await p.note()).includes(NOISE), 'old campaign text was kept');
    await p.email();
    labels(p.ages[0], 'ai_assistant', 'perplexity', '/');
  },
  'storage blocked': async p => {
    await p.visit('/', 'https://www.google.com/');
    await p.visit('/signup');
    await p.page.waitForSelector('#auth-age-month');
  },
};

(async () => {
  const browser = await chromium.launch(fs.existsSync('/opt/pw-browsers/chromium') ? { executablePath: '/opt/pw-browsers/chromium' } : {});
  const run = async ([name, fn]) => {
    const p = await person(browser, { blocked: name === 'storage blocked' });
    try {
      await fn(p);
      const own = JSON.stringify(p.ages);
      for (const secret of [GUIDE, INVITE, NOISE]) expect(!own.includes(secret), `sign-up sent ${secret}`);
      const leak = p.outside.find(line => /first_channel|signup_channel|cordiaFirstTouch|shared_guide|classroom_invite/.test(line));
      expect(!leak, `the source went somewhere else: ${leak}`);
      sent[name] = p.ages[0]?.acquisition || null;
      console.log(`ok   ${name}`);
    } catch (error) { failed += 1; console.log(`FAIL ${name}\n     ${String(error.message || error).slice(0, 600)}`); }
    await p.context.close();
  };
  const cases = Object.entries(CASES);
  while (cases.length) await Promise.all(cases.splice(0, 4).map(run));
  await browser.close();
  if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify(sent, null, 2));
  console.log(failed ? `${failed} failed` : 'All passed');
  process.exitCode = failed ? 1 : 0;
})();
