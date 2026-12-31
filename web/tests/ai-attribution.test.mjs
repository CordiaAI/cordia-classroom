// Where a new student came from (lib/attribution.mjs), the AI crawler log (proxy.js, lib/aiCrawlers.mjs)
// and IndexNow (scripts/indexnow.mjs). tests/test_acquisition.py covers the backend side.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { CHANNELS, FIRST_TOUCH_KEY, LANDINGS, acquisitionForSignup, clearTouches, landingFor, recordTouch, touchFrom } from '../lib/attribution.mjs';
import { AI_CRAWLERS, crawlerFrom, crawlerLogLine, isPagePath } from '../lib/aiCrawlers.mjs';
import { indexNowKey, payload, siteUrls, sitemapUrls } from '../scripts/indexnow.mjs';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 9, 12);
const memory = () => {
  const data = new Map();
  return { getItem: key => (data.has(key) ? data.get(key) : null), setItem: (key, value) => data.set(key, String(value)), removeItem: key => data.delete(key), data };
};

const SITE = 'https://classroom.cordiaai.io';
const labels = (path, referrer = '') => { const t = touchFrom({ href: SITE + path, referrer }); return t && [t.channel, t.source]; };

test('every channel is recognised from the referring site', () => {
  const cases = {
    'https://www.google.com/': ['organic_search', 'google'], 'https://www.google.co.uk/': ['organic_search', 'google'],
    'https://www.bing.com/': ['organic_search', 'bing'], 'https://duckduckgo.com/': ['organic_search', 'duckduckgo'],
    'https://us.search.yahoo.com/': ['organic_search', 'yahoo'],
    'android-app://com.google.android.googlequicksearchbox/': ['organic_search', 'google'],
    'https://chatgpt.com/': ['ai_assistant', 'chatgpt'], 'https://chat.openai.com/': ['ai_assistant', 'chatgpt'],
    'https://www.perplexity.ai/': ['ai_assistant', 'perplexity'], 'https://gemini.google.com/': ['ai_assistant', 'gemini'],
    'https://copilot.microsoft.com/': ['ai_assistant', 'copilot'], 'https://www.bing.com/chat': ['ai_assistant', 'copilot'],
    'https://claude.ai/': ['ai_assistant', 'claude'],
    'https://l.instagram.com/': ['social', 'instagram'], 'https://t.co/': ['social', 'x'], 'https://web.groupme.com/': ['social', 'groupme'],
    'https://www.linkedin.com/': ['social', 'linkedin'], 'https://old.reddit.com/': ['social', 'reddit'],
    'https://chromewebstore.google.com/': ['chrome_web_store', 'chrome_web_store'],
    'https://someschool.instructure.com/': ['school_system', 'canvas'], 'https://moodle.someschool.edu/': ['school_system', 'moodle'],
    'https://classroom.google.com/': ['school_system', 'google_classroom'],
    'https://cordiaai.io/': ['cordia_site', null],
    'https://mail.google.com/': ['other_referral', 'email'], 'https://blog.example/post?student=jane': ['other_referral', null],
    '': ['direct_or_unknown', null], 'not a url': ['direct_or_unknown', null], [`${SITE}/pricing`]: ['direct_or_unknown', null],
  };
  for (const [referrer, expected] of Object.entries(cases)) assert.deepEqual(labels('/', referrer), expected, referrer || '(none)');
});

test('look-alike sites are not taken for the real ones', () => {
  for (const host of ['notchatgpt.com', 'chatgpt.com.example', 'google.com.evil.example', 'netflix.com', 'mygoogle.com', 'notcanvas.example', 'xinstagram.com']) {
    assert.deepEqual(labels('/', `https://${host}/`), ['other_referral', null], host);
  }
});

test('known campaign tags count, anything else typed into a link does not', () => {
  assert.deepEqual(labels('/?utm_source=chatgpt.com'), ['ai_assistant', 'chatgpt']);
  assert.deepEqual(labels('/?utm_source=https://perplexity.ai/'), ['ai_assistant', 'perplexity']);
  assert.deepEqual(labels('/?utm_source=Instagram&utm_medium=social'), ['social', 'instagram']);
  assert.deepEqual(labels('/?utm_source=chrome-web-store'), ['chrome_web_store', 'chrome_web_store']);
  assert.deepEqual(labels('/?utm_source=google&utm_medium=cpc'), ['paid', 'google'], 'an ad is never organic');
  assert.deepEqual(labels('/?gclid=abc', 'https://www.google.com/'), ['paid', 'google']);
  assert.deepEqual(labels('/?utm_source=jane-doe', 'https://www.bing.com/'), ['organic_search', 'bing'], 'an unknown tag leaves the referrer to speak');
  for (const word of ['constructor', '__proto__', 'toString']) assert.deepEqual(labels(`/?utm_source=${word}`), ['direct_or_unknown', null], word);
});

test('a shared guide and an invite are named by kind, and nothing of the link is kept', () => {
  const storage = memory();
  const id = 'c0ffee00-1111-4222-8333-444455556666';
  recordTouch({ href: `${SITE}/sets/${id}?utm_campaign=jane%40x.edu&ref=jane-doe`, referrer: 'https://web.groupme.com/chats/77', storage, now: NOW });
  recordTouch({ href: `${SITE}/join/secret-token-123?email=jane%40x.edu#frag`, storage, now: NOW + DAY });
  const kept = storage.getItem(FIRST_TOUCH_KEY);
  const sent = acquisitionForSignup({ storage, now: NOW + DAY });
  assert.equal(sent.first_channel, 'shared_guide');
  assert.equal(sent.signup_channel, 'classroom_invite');
  for (const text of [kept, JSON.stringify(sent)]) assert.doesNotMatch(text, /c0ffee|secret|jane|groupme|77|http|frag|x\.edu/);
  for (const path of ['/guide/abc', '/sets', '/sets/a/b', '/u/jane', '/dashboard', '/reset-password', '/auth/callback']) assert.equal(landingFor(path), null, path);
});

test('the first known channel stays first, and the latest known one is kept beside it', () => {
  const storage = memory();
  const go = (path, referrer, day, navigation) => recordTouch({ href: SITE + path, referrer, storage, navigation, now: NOW + day * DAY });
  go('/', '', 0);
  assert.deepEqual([acquisitionForSignup({ storage, now: NOW }).first_channel, acquisitionForSignup({ storage, now: NOW }).signup_channel], ['direct_or_unknown', 'direct_or_unknown']);
  go('/pricing', 'https://www.google.com/', 1);
  go('/sets/abc', '', 2);
  go('/', '', 3);
  const sent = acquisitionForSignup({ storage, now: NOW + 3 * DAY });
  assert.deepEqual(sent, { v: 2, first_channel: 'organic_search', first_source: 'google', first_landing: '/pricing', signup_channel: 'shared_guide', signup_source: null, signup_landing: 'shared_guide', first_seen: '2026-11-10' });
  go('/pricing', 'https://www.google.com/', 4, 'reload');
  go('/pricing', 'https://www.google.com/', 4, 'back_forward');
  assert.equal(acquisitionForSignup({ storage, now: NOW + 4 * DAY }).signup_channel, 'shared_guide', 'reloading or going back is not a new visit');
});

test('signing in never becomes the source, and never changes one', () => {
  for (const host of ['accounts.google.com', 'accounts.google.co.uk', 'accounts.google.de', 'login.live.com', 'xyz.supabase.co', 'appleid.apple.com']) {
    const storage = memory();
    assert.equal(recordTouch({ href: `${SITE}/`, referrer: `https://${host}/`, storage, now: NOW }), null, host);
    assert.equal(storage.data.size, 0, 'no made-up "direct" either');
    recordTouch({ href: `${SITE}/`, referrer: 'https://www.bing.com/', storage, now: NOW });
    recordTouch({ href: `${SITE}/login`, referrer: `https://${host}/`, storage, now: NOW + 1000 });
    assert.equal(acquisitionForSignup({ storage, now: NOW + 2000 }).signup_source, 'bing');
  }
});

test('labels expire after 30 days', () => {
  const storage = memory();
  recordTouch({ href: `${SITE}/`, referrer: 'https://www.google.com/', storage, now: NOW });
  recordTouch({ href: `${SITE}/sets/abc`, storage, now: NOW + 20 * DAY });
  const later = acquisitionForSignup({ storage, now: NOW + 31 * DAY });
  assert.equal(later.first_channel, 'shared_guide', 'the expired first gives way to what is left');
  assert.equal(later.first_seen, '2026-11-29');
  assert.equal(acquisitionForSignup({ storage, now: NOW + 51 * DAY }), null);
});

test('a note from before the labels is turned into labels, and its raw text is dropped', () => {
  const old = extra => ({ at: NOW, landing_path: '/ai-quiz-generator', referrer_host: null, utm_source: null, utm_medium: null, utm_campaign: null, ref: null, from: null, ai_engine: null, ...extra });
  const upgrade = note => {
    const storage = memory();
    storage.setItem(FIRST_TOUCH_KEY, JSON.stringify(note));
    recordTouch({ href: `${SITE}/`, storage, now: NOW + DAY });
    return { sent: acquisitionForSignup({ storage, now: NOW + DAY }), kept: storage.getItem(FIRST_TOUCH_KEY) || '' };
  };
  const search = upgrade(old({ referrer_host: 'www.google.com', utm_campaign: 'Jane Doe jane@x.edu', ref: 'jane-doe' }));
  assert.deepEqual([search.sent.first_channel, search.sent.first_source, search.sent.first_landing, search.sent.first_seen], ['organic_search', 'google', '/ai-quiz-generator', '2026-11-09']);
  assert.doesNotMatch(search.kept, /jane|utm|referrer|google\.com/i);
  assert.equal(upgrade(old({ ai_engine: 'bing_chat', referrer_host: 'www.bing.com' })).sent.first_source, 'copilot');
  assert.equal(upgrade(old({ utm_source: 'chatgpt.com' })).sent.first_source, 'chatgpt');
  const signIn = upgrade(old({ referrer_host: 'accounts.google.com' }));
  assert.equal(signIn.sent.first_channel, 'direct_or_unknown', 'the sign-in address is gone; this visit was direct');
  assert.equal(upgrade(old({ referrer_host: 'a b' })).sent.first_channel, 'direct_or_unknown');
});

test('a damaged or tampered note, or blocked storage, never throws and never passes text on', () => {
  for (const raw of ['{', 'null', '5', '"x"', '[]', '{"v":2}', '{"v":2,"first":"x"}', `{"v":2,"first":{"at":${NOW},"channel":"jane@x.edu"}}`, `{"v":2,"first":{"at":${NOW},"channel":"constructor"}}`]) {
    const storage = memory();
    storage.setItem(FIRST_TOUCH_KEY, raw);
    assert.equal(acquisitionForSignup({ storage, now: NOW }), null, raw);
    assert.equal(recordTouch({ href: `${SITE}/`, referrer: 'https://claude.ai/', storage, now: NOW }).first.source, 'claude', raw);
  }
  const storage = memory();
  storage.setItem(FIRST_TOUCH_KEY, JSON.stringify({ v: 2, first: { at: NOW, channel: 'social', source: 'jane', landing: '/guide/123' } }));
  assert.deepEqual([acquisitionForSignup({ storage, now: NOW }).first_source, acquisitionForSignup({ storage, now: NOW }).first_landing], [null, null]);
  const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); }, removeItem: () => { throw new Error('blocked'); } };
  assert.equal(recordTouch({ href: `${SITE}/`, storage: blocked, now: NOW }), null);
  assert.equal(acquisitionForSignup({ storage: blocked, now: NOW }), null);
  assert.doesNotThrow(() => clearTouches(blocked));
});

test('the browser and the backend agree on every label', async () => {
  const backend = await readFile(new URL('../../backend/services/acquisition.py', import.meta.url), 'utf8');
  const block = backend.match(/^CHANNELS = \{\n([\s\S]*?)^\}/m)[1].replace('UNKNOWN:', '"direct_or_unknown":');
  const channels = Object.fromEntries([...block.matchAll(/"(\w+)": \(([^)]*)\)/g)].map(([, name, sources]) => [name, [...sources.matchAll(/"(\w+)"/g)].map(match => match[1])]));
  assert.deepEqual(channels, CHANNELS);
  const pages = [...backend.match(/^LANDINGS = \(\n([\s\S]*?)^\)/m)[1].matchAll(/"([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual([...pages].sort(), LANDINGS.filter(name => name.startsWith('/')).sort(), 'a new public page goes in backend/services/acquisition.py LANDINGS too');
  const app = await readFile(new URL('../pages/_app.js', import.meta.url), 'utf8');
  assert.match(app, /if \(getToken\(\) \|\| !landingFor\(window\.location\.pathname\)\) return;/, 'signed-out visitors only');
  const ask = await readFile(new URL('../components/AboutYou.js', import.meta.url), 'utf8');
  const questions = await readFile(new URL('../../backend/services/onboarding_questions.py', import.meta.url), 'utf8');
  const offered = [...ask.match(/const HEARD_FROM = \[([\s\S]*?)\];/)[1].matchAll(/value: '(\w+)'/g)].map(match => match[1]);
  const accepted = [...questions.match(/"heard_from": \(1, "choice", \(([\s\S]*?)\)\)/)[1].replace(/#.*/g, '').matchAll(/"(\w+)"/g)].map(match => match[1]);
  assert.deepEqual([...offered].sort(), [...accepted].sort());
});

test('crawler user agents are recognised by name, any case', () => {
  assert.equal(crawlerFrom('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)'), 'GPTBot');
  assert.equal(crawlerFrom('Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)'), 'Bingbot');
  assert.equal(crawlerFrom('Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)'), 'ClaudeBot');
  assert.equal(crawlerFrom('Mozilla/5.0 ... Claude-User/1.0'), 'Claude-User');
  assert.equal(crawlerFrom('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/126.0 Safari/537.36'), null);
  assert.equal(crawlerFrom('NotGPTBotLike'), null);
  assert.equal(crawlerLogLine({ bot: 'GPTBot', path: '/pricing', status: 200 }), '{"type":"ai_crawler","bot":"GPTBot","path":"/pricing","status":200}');
  assert.ok(isPagePath('/pricing') && !isPagePath('/icon128.png') && !isPagePath('/_next/static/x') && !isPagePath('/api/visual'));
});

// proxy.js imports next/server, which plain Node can't resolve outside Next: read its matcher instead.
async function proxyMatcher() {
  const source = await readFile(new URL('../proxy.js', import.meta.url), 'utf8');
  return {
    source: source.match(/source: '([^']+)'/)[1].replace(/\\\\/g, '\\'),
    userAgent: source.match(/key: 'user-agent', value: '([^']+)'/)[1],
  };
}

test('the proxy only runs for these crawlers, on pages, never for visitors', async () => {
  const rule = await proxyMatcher();
  const ua = new RegExp(`^${rule.userAgent}$`);
  for (const name of AI_CRAWLERS) assert.ok(ua.test(`Mozilla/5.0 (compatible; ${name}/1.0)`) || ua.test(`Mozilla/5.0 (compatible; ${name.toLowerCase()}/1.0)`), `${name} is missing from the matcher`);
  assert.ok(ua.test('Mozilla/5.0 (compatible; bingbot/2.0)'));
  assert.ok(!ua.test('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36'));
  assert.ok(!ua.test('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'));
  const source = new RegExp(`^${rule.source.replace('/(', '/(?:')}$`);
  assert.ok(source.test('/pricing') && source.test('/guides/how-to-study-for-finals'));
  assert.ok(!source.test('/_next/static/chunks/a.js') && !source.test('/icon128.png') && !source.test('/api/visual'));
});

test('IndexNow: the key file is served at the root, and only this site\'s URLs are sent', async () => {
  const key = indexNowKey();
  assert.match(key, /^[a-f0-9]{32}$/);
  assert.equal(await readFile(new URL(`../public/${key}.txt`, import.meta.url), 'utf8'), key);
  assert.deepEqual(sitemapUrls('<urlset><url><loc>https://classroom.cordiaai.io/</loc></url><url><loc> https://classroom.cordiaai.io/pricing </loc></url></urlset>'), ['https://classroom.cordiaai.io/', 'https://classroom.cordiaai.io/pricing']);
  assert.deepEqual(siteUrls(['/pricing', 'https://classroom.cordiaai.io/pricing']), ['https://classroom.cordiaai.io/pricing']);
  assert.throws(() => siteUrls(['https://example.com/x']), /isn't on classroom\.cordiaai\.io/);
  assert.deepEqual(payload(['https://classroom.cordiaai.io/pricing'], key), { host: 'classroom.cordiaai.io', key, keyLocation: `https://classroom.cordiaai.io/${key}.txt`, urlList: ['https://classroom.cordiaai.io/pricing'] });
  const workflows = new URL('../../.github/workflows/', import.meta.url);
  for (const file of await readdir(workflows)) assert.doesNotMatch(await readFile(new URL(file, workflows), 'utf8'), /indexnow/i, `${file} must not run IndexNow`);
});

test('the privacy policy says what the note holds', async () => {
  const policy = await readFile(new URL('../pages/privacy.js', import.meta.url), 'utf8');
  for (const said of [/ignored once it is 30 days old/, /it notes only that it was one, never which one/, /If you never create an account, we never receive it/,
    /We do not send it to analytics or advertising companies/, /delete it when you delete your account/]) assert.match(policy, said);
});
