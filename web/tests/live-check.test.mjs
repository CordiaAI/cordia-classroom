// The daily check of the live site (scripts/liveCheck.mjs), run against a pretend site: a healthy one
// passes, and each kind of breakage is reported once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { SITE_URL } from '../lib/brand.mjs';
import { INDEXABLE_PAGES, PUBLIC_PAGES, ROBOTS_NOINDEX, pageTitle } from '../lib/publicPages.mjs';
import { MISSING_PATH, checkLive, read, robotsProblems, siteLinks } from '../scripts/liveCheck.mjs';
import { APP_SAMPLES } from '../scripts/seoCheck.mjs';
import { robotsTxt, sitemapXml } from '../scripts/crawlFiles.mjs';

const escape = text => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
const pageHtml = (page, { links = [] } = {}) => `<html><head><title>${escape(pageTitle(page))}</title>
<meta name="description" content="${escape(page.description)}"/>${page.index ? '' : '<meta name="robots" content="noindex"/>'}
<link rel="canonical" href="${SITE_URL}${page.path}"/><script type="application/ld+json">{"@graph":[]}</script></head>
<body><h1>Page</h1><a class="x" href="/pricing?from=a#plans">Pricing</a>${links.map(link => `<a href="${link}">x</a>`).join('')}</body></html>`;

// A healthy site; `changes` replaces what some paths answer.
function site(changes = {}) {
  const answers = {
    '/sitemap.xml': { body: sitemapXml() },
    '/robots.txt': { body: robotsTxt() },
    ...Object.fromEntries(PUBLIC_PAGES.map(page => [page.path, { body: pageHtml(page) }])),
    ...Object.fromEntries(APP_SAMPLES.map(path => [path, { body: `<meta name="robots" content="${ROBOTS_NOINDEX}"/>`, robots: ROBOTS_NOINDEX }])),
    ...changes,
  };
  const calls = [];
  const fetcher = async url => {
    const path = url.slice(SITE_URL.length);
    calls.push(path);
    const answer = answers[path] || { status: 404, body: 'Not found' };
    if (answer.down) throw new Error('connect refused');
    return new Response(answer.body || '', { status: answer.status || 200, headers: answer.robots ? { 'x-robots-tag': answer.robots } : {} });
  };
  return { calls, options: { fetcher, wait: async () => {} } };
}
const run = changes => checkLive(site(changes).options);
const pricing = PUBLIC_PAGES.find(page => page.path === '/pricing');

test('a healthy site has no problems, and each address is read once', async () => {
  const { calls, options } = site();
  assert.deepEqual(await checkLive(options), []);
  assert.equal(new Set(calls).size, calls.length);
  assert.ok(calls.includes(MISSING_PATH));
});

test('one missing page is one problem', async () => {
  assert.deepEqual(await run({ '/pricing': { status: 404, body: 'Not found' } }), [{ path: '/pricing', problem: 'status 404' }]);
});

test('a public page that went noindex, by tag or header, is reported', async () => {
  const tagged = pageHtml(pricing).replace('</head>', '<meta name="robots" content="noindex"/></head>');
  assert.deepEqual(await run({ '/pricing': { body: tagged } }), [{ path: '/pricing', problem: 'robots noindex' }]);
  assert.deepEqual(await run({ '/pricing': { body: pageHtml(pricing), robots: 'noindex' } }), [{ path: '/pricing', problem: 'X-Robots-Tag: noindex' }]);
});

test('a wrong canonical and a broken link are reported on the page that has them', async () => {
  const wrong = pageHtml(pricing, { links: ['/gone', 'https://example.com/elsewhere'] }).replace(`href="${SITE_URL}/pricing"`, 'href="https://old.example/pricing"');
  assert.deepEqual(await run({ '/pricing': { body: wrong } }), [
    { path: '/pricing', problem: `canonical https://old.example/pricing (want ${SITE_URL}/pricing)` },
    { path: '/pricing', problem: 'links to /gone, which answers 404' },
  ]);
});

test('an app page open to search, a soft 404 and a short sitemap are reported', async () => {
  const [path] = APP_SAMPLES;
  assert.equal((await run({ [path]: { body: '' } })).filter(item => item.path === path).length, 2);
  assert.deepEqual(await run({ [MISSING_PATH]: { body: 'Home' } }), [{ path: MISSING_PATH, problem: 'a made-up address answers 200, not 404' }]);
  const short = sitemapXml(INDEXABLE_PAGES.filter(page => page.path !== '/pricing'));
  assert.deepEqual(await run({ '/sitemap.xml': { body: short } }), [{ path: '/sitemap.xml', problem: `missing ${SITE_URL}/pricing` }]);
});

test('a site that is down is one problem, after three tries', async () => {
  const { calls, options } = site({ '/': { down: true } });
  assert.deepEqual(await checkLive(options), [{ path: '/', problem: 'no answer: connect refused' }]);
  assert.deepEqual(calls, ['/', '/', '/']);
  assert.deepEqual(await run({ '/': { status: 503 } }), [{ path: '/', problem: 'the site answers 503' }]);
});

test('a single blip is tried again and raises nothing', async () => {
  let count = 0;
  const fetcher = async () => { count++; return new Response('ok', { status: count === 1 ? 502 : 200 }); };
  assert.equal((await read('/', { fetcher, wait: async () => {} })).status, 200);
  assert.equal(count, 2);
});

test('robots.txt: the real one passes; shutting out everyone or Google does not', () => {
  assert.deepEqual(robotsProblems(robotsTxt()), []);
  const map = `\nSitemap: ${SITE_URL}/sitemap.xml\n`;
  assert.deepEqual(robotsProblems(`User-agent: *\nDisallow: /${map}`), ['robots.txt shuts out *']);
  assert.deepEqual(robotsProblems(`User-agent: Googlebot\nUser-agent: Other\nDisallow: / # all${map}`), ['robots.txt shuts out googlebot']);
  assert.deepEqual(robotsProblems(`User-agent: Other\nDisallow: /\nUser-agent: *\nDisallow: /api/${map}`), []);
  assert.deepEqual(robotsProblems('User-agent: *\nAllow: /'), ['robots.txt does not name the sitemap']);
});

test('site links leave out other sites, queries and #parts', () => {
  const html = '<a href="/a?x=1&amp;y=2#z">a</a><a class="b" href="https://example.com/b">b</a><a href="mailto:x@example.com">m</a><a href="#top">t</a>';
  assert.deepEqual(siteLinks(html, '/here'), ['/a', '/here']);
});

test('the daily run needs no secrets, installs nothing and can only read', async () => {
  const workflow = await readFile(new URL('../../.github/workflows/live-site-check.yml', import.meta.url), 'utf8');
  assert.match(workflow, /schedule:\n\s+- cron:/);
  assert.match(workflow, /permissions:\n {2}contents: read\n/);
  assert.doesNotMatch(workflow, /secrets\.|npm (ci|install)|: write/);
  assert.match(workflow, /run: node web\/scripts\/liveCheck\.mjs/);
});
