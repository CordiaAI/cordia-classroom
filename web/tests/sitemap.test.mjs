// The sitemap's dates and URLs. lastmod must say when a page's content changed: production once
// dated every page with the day of the latest deploy, which tells a crawler nothing.
// scripts/seoCheck.mjs fetches every sitemap URL from the built site.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SITE_URL } from '../lib/brand.mjs';
import { INDEXABLE_PAGES, isAppRoute, publicPage } from '../lib/publicPages.mjs';
import { PUBLISHED_GUIDES, guidePath } from '../lib/guides/index.mjs';
import { USE_CASES } from '../lib/useCases/index.mjs';
import { sitemapXml } from '../scripts/crawlFiles.mjs';
import { checkSitemapUrl } from '../scripts/seoCheck.mjs';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');
const entries = xml => [...xml.matchAll(/<url><loc>([^<]+)<\/loc>(?:<lastmod>([^<]+)<\/lastmod>)?<\/url>/g)].map(([, loc, lastmod]) => ({ loc, lastmod }));
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const longDate = iso => { const [year, month, day] = iso.split('-').map(Number); return `${MONTHS[month - 1]} ${day}, ${year}`; };

test('a later build of the same content writes the same sitemap', t => {
  const now = sitemapXml();
  mock.timers.enable({ apis: ['Date'], now: new Date('2031-05-06T12:00:00Z') });
  t.after(() => mock.timers.reset());
  assert.equal(sitemapXml(), now);
});

test('a build outside git, like a host with no history, writes the same sitemap', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sitemap-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const script = new URL('../scripts/crawlFiles.mjs', import.meta.url).href;
  execFileSync(process.execPath, ['--input-type=module', '-e', `import { writeCrawlFiles } from ${JSON.stringify(script)}; writeCrawlFiles(${JSON.stringify(dir)});`], { cwd: dir, env: { ...process.env, PATH: '', GIT_DIR: join(dir, 'none') } });
  assert.equal(await readFile(join(dir, 'sitemap.xml'), 'utf8'), sitemapXml());
});

test('changing one page\'s date changes only that entry', () => {
  const before = entries(sitemapXml());
  const after = entries(sitemapXml(INDEXABLE_PAGES.map(page => (page.path === '/canvas-study-tool' ? { ...page, modified: '2031-01-02' } : page))));
  const changed = after.filter((entry, index) => entry.lastmod !== before[index].lastmod);
  assert.deepEqual(changed, [{ loc: `${SITE_URL}/canvas-study-tool`, lastmod: '2031-01-02' }]);
});

test('lastmod is the recorded content date, and a page without one has no lastmod', () => {
  const listed = entries(sitemapXml());
  assert.equal(listed.length, INDEXABLE_PAGES.length);
  for (const [index, page] of INDEXABLE_PAGES.entries()) {
    assert.equal(listed[index].lastmod, page.modified, page.path);
    if (page.modified) {
      assert.match(page.modified, /^\d{4}-\d{2}-\d{2}$/, page.path);
      assert.equal(new Date(`${page.modified}T00:00:00Z`).toISOString().slice(0, 10), page.modified, `${page.path}: not a real date`);
    }
  }
  assert.deepEqual(INDEXABLE_PAGES.filter(page => !page.modified).map(page => page.path), ['/', '/pricing', '/mission', '/connect/claude', '/instructors', '/copyright']);
});

test('pages that show an updated date use the same date in the sitemap', async () => {
  for (const [path, file, words] of [['/privacy', 'privacy', 'Last Updated: '], ['/terms', 'terms', 'Last Updated: '], ['/honor-code', 'honor-code', 'Updated ']]) {
    const source = await read(`../pages/${file}.js`);
    assert.ok(source.includes(words + longDate(publicPage(path).modified)), `${path}: change \`modified\` in lib/publicPages.mjs with the date on the page`);
  }
});

test('every sitemap URL is a unique HTTPS address on the site, meant for indexing', () => {
  const listed = entries(sitemapXml()).map(entry => entry.loc);
  assert.equal(new Set(listed).size, listed.length);
  assert.match(SITE_URL, /^https:\/\//);
  for (const loc of listed) {
    assert.ok(loc.startsWith(`${SITE_URL}/`), loc);
    const { pathname, search, hash } = new URL(loc);
    assert.equal(search + hash, '', loc);
    assert.equal(publicPage(pathname)?.index, true, loc);
    assert.equal(isAppRoute(pathname), false, `${loc} would get the app noindex header`);
    assert.doesNotMatch(pathname, /^\/api\//, `${loc} is disallowed in robots.txt`);
  }
});

test('the SEO check rejects a sitemap URL that redirects, is noindex or names another canonical', () => {
  const url = `${SITE_URL}/pricing`;
  const html = `<head><link rel="canonical" href="${url}"/></head>`;
  assert.deepEqual(checkSitemapUrl(url, { status: 200, html }), []);
  assert.deepEqual(checkSitemapUrl(url, { status: 308, html }), ['status 308']);
  assert.deepEqual(checkSitemapUrl(url, { status: 200, html, robotsHeader: 'noindex, nofollow' }), ['noindex']);
  assert.deepEqual(checkSitemapUrl(url, { status: 200, html: `${html}<meta name="robots" content="noindex"/>` }), ['noindex']);
  assert.deepEqual(checkSitemapUrl(`${SITE_URL}/mission`, { status: 200, html }), [`canonical ${url}`]);
  assert.ok(checkSitemapUrl('http://example.com/pricing', { status: 200, html }).includes(`not on ${SITE_URL}`));
});

test('each guide is linked from at least two product pages, and those links resolve', () => {
  const links = USE_CASES.flatMap(page => page.sections.flatMap(section => [].concat(section.link || []).map(link => ({ from: page.slug, ...link }))));
  for (const guide of PUBLISHED_GUIDES) {
    const from = new Set(links.filter(link => link.href === guidePath(guide)).map(link => link.from));
    assert.ok(from.size >= 2, `${guide.slug} is linked from ${from.size} product pages`);
  }
  for (const link of links.filter(item => item.href.startsWith('/'))) assert.ok(publicPage(link.href)?.index, `${link.from} links to ${link.href}`);
});
