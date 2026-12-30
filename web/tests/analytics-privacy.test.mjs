// Vercel Web Analytics and Speed Insights never get an address that names something private. Every id, name and
// token below is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createAnalyticsFilter, safeAnalyticsUrl } from '../lib/analyticsPrivacy.mjs';
import { PUBLIC_PAGES } from '../lib/publicPages.mjs';

const ORIGIN = 'https://classroom.example.test';
const ID = 'a0000000-0000-4000-8000-000000000207';
const TOKEN = 'synthetic-Token_9f8e7d6c5b4a';
const at = path => safeAnalyticsUrl(ORIGIN + path, ORIGIN);
const web = new URL('..', import.meta.url).pathname;

const filterAt = (path, { referrer = '', signedIn = false } = {}) => {
  const page = { href: ORIGIN + path, origin: ORIGIN, referrer, signedIn };
  const filter = createAnalyticsFilter(() => page);
  filter.notePage();
  return { filter, go: next => { page.href = ORIGIN + next; filter.notePage(); } };
};
const view = path => ({ type: 'pageview', url: ORIGIN + path });
const vital = (path, route) => ({ type: 'vital', url: ORIGIN + path, route });

test('every public page is still measured, by both tools', () => {
  const measured = PUBLIC_PAGES.map(page => page.path).filter(path => path !== '/reset-password');
  assert.ok(measured.length > 15);
  for (const path of measured) {
    assert.equal(at(path), ORIGIN + path);
    assert.deepEqual(filterAt(path).filter.webAnalytics(view(path)), { type: 'pageview', url: ORIGIN + path });
    assert.equal(filterAt(path).filter.speedInsights(vital(path, path))?.url, ORIGIN + path);
  }
  const guide = measured.find(path => path.startsWith('/guides/'));
  assert.equal(filterAt(guide).filter.speedInsights(vital(guide, '/guides/[slug]')).route, '/guides/[slug]');
});

test('every other page file in the app is dropped by both tools, including pages added later', () => {
  const files = readdirSync(join(web, 'pages'), { recursive: true }).map(String)
    .filter(file => file.endsWith('.js') && !file.startsWith('api') && !/(^|\/)_/.test(file));
  const routes = files.map(file => `/${file.replace(/\.js$/, '').replace(/(^|\/)index$/, '')}`);
  const listed = new Set(PUBLIC_PAGES.map(page => page.path));
  const privateRoutes = routes.filter(route => !listed.has(route));
  for (const route of ['/guide/[id]', '/folder/[id]', '/sets/[id]', '/u/[username]', '/join/[token]', '/chat/[id]', '/auth/callback', '/oauth/consent', '/dashboard']) {
    assert.ok(privateRoutes.includes(route), route);
  }
  for (const route of [...privateRoutes, '/reset-password']) {
    for (const value of [ID, 'synthetic.student', TOKEN, 'a%2Fb', encodeURIComponent('José synthetic')]) {
      const path = route.replace(/\[[^\]]+\]/g, value);
      assert.equal(at(path), null, path);
      assert.equal(filterAt(path).filter.webAnalytics(view(path)), null, path);
      assert.equal(filterAt(path).filter.speedInsights(vital(path, route)), null, path);
    }
  }
});

test('an address nobody has classified is dropped', () => {
  for (const path of ['/groups/' + ID, '/s/' + TOKEN, '/pricing/' + ID, '/guides/not-published-yet', '/mission/@synthetic', '/new-page', '/login/' + TOKEN]) assert.equal(at(path), null, path);
});

test('encoded, malformed and unexpected addresses are dropped', () => {
  for (const path of ['/%67uide/' + ID, '/guide%2F' + ID, '/%70ricing', '/pricing%3Fnext=x', '/PRICING', '/pricing/', '//pricing', '/pricing;id=' + ID]) assert.equal(at(path), null, path);
  for (const href of ['', 'not a url', '/pricing', null, undefined, {}, 'javascript:alert(1)', `blob:${ORIGIN}/${ID}`, 'http://[', `https://other.example.test/pricing`, 'https://synthetic:secret@classroom.example.test/pricing']) {
    assert.equal(safeAnalyticsUrl(href, ORIGIN), null, String(href));
  }
  assert.equal(at('/guide/../pricing'), `${ORIGIN}/pricing`, 'resolved the way the browser resolves it');
});

test('query strings: listed campaign values stay, known tags go, anything else drops the event', () => {
  assert.equal(at('/?utm_source=chatgpt.com&utm_medium=referral&utm_campaign=back-to-school-2026'), `${ORIGIN}/?utm_source=chatgpt.com&utm_medium=referral`);
  assert.equal(at('/?utm_source=Google&utm_medium=CPC'), `${ORIGIN}/?utm_source=google&utm_medium=cpc`);
  assert.equal(at('/signup?from=ai-quiz-generator'), `${ORIGIN}/signup?from=ai-quiz-generator`);
  assert.equal(at('/pricing?gclid=Synthetic123&ref=rep_12&utm_term=typed+words&utm_source=google#plans'), `${ORIGIN}/pricing?utm_source=google`);
  for (const value of ['jane-doe', 'google-jane', 'constructor', '__proto__', ID, TOKEN, 'student%40example.test', '5551234567', 'https%3A%2F%2Fx.test%2Fguide', 'a'.repeat(61), '%E0%A4%A']) {
    for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'ref']) assert.equal(at(`/?${key}=${value}`), `${ORIGIN}/`, `${key}=${value}`);
    assert.equal(at(`/signup?from=${value}`), `${ORIGIN}/signup`, `from=${value}`);
  }
  for (const query of [`next=%2Fsets%2F${ID}`, `link=${encodeURIComponent(`${ORIGIN}/sets/${ID}`)}`, `code=${TOKEN}`, `token=${TOKEN}`, `token_hash=${TOKEN}&type=recovery`, `access_token=${TOKEN}`, 'email=student%40example.test', `authorization_id=${ID}`, 'error=access_denied', `NEXT=${ID}`, `utm_source=google&invite=${TOKEN}`, ID, `=${ID}`]) {
    for (const path of ['/', '/login', '/signup', '/copyright']) assert.equal(at(`${path}?${query}`), null, `${path}?${query}`);
  }
  assert.equal(at(`/#access_token=${TOKEN}&type=recovery`), `${ORIGIN}/`, 'a fragment is never sent');
});

test('Web Analytics: moving between public and private pages sends the public ones only', () => {
  const { filter } = filterAt('/');
  const sent = ['/', '/login', `/guide/${ID}`, `/guide/${ID}?tab=cards#${TOKEN}`, '/dashboard', `/sets/${ID}`, `/join/${TOKEN}`, '/pricing'].map(path => filter.webAnalytics(view(path))?.url).filter(Boolean);
  assert.deepEqual(sent, [`${ORIGIN}/`, `${ORIGIN}/login`, `${ORIGIN}/pricing`]);
});

test('Web Analytics: a first page view is dropped when the referrer names more than a site', () => {
  const first = referrer => filterAt('/', { referrer }).filter.webAnalytics(view('/'));
  for (const referrer of ['', 'https://www.google.com/', 'https://chatgpt.com', 'android-app://com.google.android.gm/', `${ORIGIN}/pricing`]) assert.ok(first(referrer), referrer);
  for (const referrer of ['https://lms.example.test/courses/123', `https://other.example.test/?q=${ID}`, `${ORIGIN}/guide/${ID}`, `${ORIGIN}/login?next=%2Fguide%2F${ID}`, 'nonsense']) assert.equal(first(referrer), null, referrer);
  // Only the first page view of a tab carries the referrer.
  const { filter } = filterAt('/', { referrer: 'https://lms.example.test/courses/123' });
  assert.equal(filter.webAnalytics(view('/')), null);
  assert.ok(filter.webAnalytics(view('/pricing')));
});

test('Web Analytics: custom events and their properties are never sent', () => {
  for (const type of ['event', 'identify', undefined]) assert.equal(filterAt('/').filter.webAnalytics({ type, url: `${ORIGIN}/`, payload: { name: 'opened', data: { guide: ID } } }), null);
  assert.deepEqual(filterAt('/').filter.webAnalytics({ ...view('/'), payload: { guide: ID } }), view('/'), 'an unexpected field is not passed on');
});

test('Speed Insights: nothing after a private page, and no route that does not match the page', () => {
  const { filter, go } = filterAt('/login');
  assert.ok(filter.speedInsights(vital('/login', '/login')));
  go(`/guide/${ID}`);
  assert.equal(filter.speedInsights(vital('/login', '/login')), null, 'a held measurement can name an element of the private page');
  go('/pricing');
  assert.equal(filter.speedInsights(vital('/pricing', '/pricing')), null);
  assert.equal(filterAt('/').filter.speedInsights(vital('/', '/u/synthetic.student')), null);
  assert.ok(filterAt('/').filter.speedInsights(vital('/')));
  // The SDK names a static page's parts after matching query values.
  assert.ok(filterAt('/connect/claude').filter.speedInsights(vital('/connect/claude?utm_source=claude', '/connect/[utm_source]')));
  assert.equal(filterAt('/connect/claude').filter.speedInsights(vital('/connect/claude', '/u/[username]')), null);
});

test('Speed Insights: nothing from any public page while a student is signed in, where the sidebar can name classes', () => {
  for (const path of ['/pricing', '/', '/privacy']) {
    const { filter } = filterAt(path, { signedIn: true });
    assert.equal(filter.speedInsights(vital(path, path)), null);
    assert.ok(filter.webAnalytics(view(path)), 'the page view itself is still counted');
  }
});

test('a dropped event is null, never undefined, whatever comes in', () => {
  const broken = createAnalyticsFilter(() => { throw new Error('no page'); });
  for (const event of [undefined, null, {}, 'x', view('/'), vital('/')]) {
    assert.equal(broken.webAnalytics(event), null);
    assert.equal(broken.speedInsights(event), null);
  }
});

test('both tools start in one place, with the filter', () => {
  const source = readFileSync(join(web, 'components/SiteAnalytics.js'), 'utf8');
  assert.match(source, /<Analytics beforeSend=\{filter\.webAnalytics\} \/>/);
  assert.match(source, /<SpeedInsights beforeSend=\{filter\.speedInsights\} \/>/);
  assert.match(source, /useEffect\(\(\) => \{ filter\.notePage\(\); \}, \[asPath\]\)/, 'every route change is noted');
  assert.match(source, /signedIn: Boolean\(getToken\(\)\)/);
  assert.match(source, /NEXT_PUBLIC_VERCEL_ANALYTICS === 'off';[\s\S]*if \(OFF\) return null;\s+return <><Analytics /, 'the off switch');
  assert.equal(readFileSync(join(web, 'pages/_app.js'), 'utf8').match(/<SiteAnalytics \/>/g).length, 2);
  const starts = ['components', 'lib', 'pages'].flatMap(dir => readdirSync(join(web, dir), { recursive: true }).map(file => join(web, dir, String(file))))
    .filter(file => /\.m?js$/.test(file) && /@vercel\/(analytics|speed-insights)/.test(readFileSync(file, 'utf8'))).map(file => relative(web, file));
  assert.deepEqual(starts, ['components/SiteAnalytics.js']);
});
