// Checks the live public site the way a crawler reads it, against the page list in this commit.
// scripts/seoCheck.mjs does the same to a build before release; this catches what breaks after it:
// a failed or rolled-back deploy, a hosting or domain setting, a page that stopped answering.
//   every public page: seoCheck's page rules, plus a unique title
//   the sitemap: exactly the indexable pages, and robots.txt still lets crawlers in and names it
//   signed-in app routes: still noindex; a made-up address: a real 404
//   links from public pages to other pages on this site: none broken
// Read-only: signed-out GET requests, no secrets and nothing stored. It runs daily
// (.github/workflows/live-site-check.yml), or by hand: node web/scripts/liveCheck.mjs
import { fileURLToPath } from 'node:url';
import { SITE_URL } from '../lib/brand.mjs';
import { INDEXABLE_PAGES, PUBLIC_PAGES, ROBOTS_NOINDEX } from '../lib/publicPages.mjs';
import { pageUrl } from '../lib/structuredData.mjs';
import { APP_SAMPLES, checkPage, checkSitemapUrl, decode, readPage } from './seoCheck.mjs';
import { sitemapUrls } from './indexnow.mjs';

const TRIES = 3;
const TIMEOUT_MS = 20_000;
export const MISSING_PATH = '/live-check-no-such-page';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// One address without following redirects. A network error, a 429 or a 5xx is tried again, so a
// single blip doesn't raise an alarm. Never throws: a site that doesn't answer has status 0.
export async function read(path, { fetcher = fetch, wait = sleep } = {}) {
  let last;
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    try {
      const response = await fetcher(SITE_URL + path, {
        redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'user-agent': 'CordiaSiteCheck/1.0' },
      });
      last = { status: response.status, html: await response.text(), robotsHeader: response.headers.get('x-robots-tag') };
      if (last.status !== 429 && last.status < 500) return last;
    } catch (error) {
      last = { status: 0, html: '', robotsHeader: null, error: error.message };
    }
    if (attempt < TRIES) await wait(attempt * 10_000);
  }
  return last;
}

// Pages on this site that a page links to, as paths without the query or #part.
export function siteLinks(html, path = '/') {
  const found = new Set();
  for (const [, href] of html.matchAll(/<a\b[^>]*?\shref="([^"]*)"/gi)) {
    let url;
    try { url = new URL(decode(href), SITE_URL + path); } catch { continue; }
    if (url.origin === SITE_URL) found.add(url.pathname);
  }
  return [...found];
}

// robots.txt groups that shut every page to all crawlers, or to Google or Bing.
export function robotsProblems(text) {
  const problems = [];
  let agents = [];
  let inRules = false;
  for (const line of text.split(/\r?\n/)) {
    const [, field, value] = /^\s*([A-Za-z-]+)\s*:\s*([^#]*)/.exec(line) || [];
    if (!field) continue;
    const name = field.toLowerCase();
    if (name === 'user-agent') {
      if (inRules) { agents = []; inRules = false; }
      agents.push(value.trim().toLowerCase());
    } else if (name === 'allow' || name === 'disallow') {
      inRules = true;
      const shut = name === 'disallow' && ['/', '/*'].includes(value.trim());
      if (shut) for (const agent of agents) if (['*', 'googlebot', 'bingbot'].includes(agent)) problems.push(`robots.txt shuts out ${agent}`);
    }
  }
  if (!text.includes(`Sitemap: ${SITE_URL}/sitemap.xml`)) problems.push('robots.txt does not name the sitemap');
  return problems;
}

// Every problem on the live site, as { path, problem }.
export async function checkLive(options = {}) {
  const problems = [];
  const add = (path, list) => { for (const problem of list) problems.push({ path, problem }); };
  const seenPages = new Map();
  const get = async path => {
    if (!seenPages.has(path)) seenPages.set(path, await read(path, options));
    return seenPages.get(path);
  };
  const unanswered = page => (page.status === 0 ? [`no answer: ${page.error}`] : null);

  const home = await get('/');
  // The whole site is down: one line says so, not one per page.
  if (home.status === 0 || home.status >= 500) return [{ path: '/', problem: unanswered(home)?.[0] || `the site answers ${home.status}` }];

  const titles = new Map();
  const links = new Map();
  for (const page of PUBLIC_PAGES) {
    const answer = await get(page.path);
    if (unanswered(answer)) { add(page.path, unanswered(answer)); continue; }
    // A missing or failing page is one problem: its error page would fail every other rule too.
    if (answer.status !== 200) { add(page.path, [`status ${answer.status}`]); continue; }
    const { problems: found, seen } = checkPage(page, answer.html, answer.status, answer.robotsHeader);
    for (const title of seen.titles) {
      if (titles.has(title)) found.push(`title also used by ${titles.get(title)}`);
      titles.set(title, page.path);
    }
    add(page.path, found);
    for (const link of siteLinks(answer.html, page.path)) if (!links.has(link)) links.set(link, page.path);
  }

  const sitemap = await get('/sitemap.xml');
  const listed = sitemapUrls(sitemap.html);
  const expected = INDEXABLE_PAGES.map(page => pageUrl(page.path));
  if (sitemap.status !== 200) add('/sitemap.xml', unanswered(sitemap) || [`status ${sitemap.status}`]);
  else {
    add('/sitemap.xml', expected.filter(url => !listed.includes(url)).map(url => `missing ${url}`));
    // A page not on the list has not been read above, so it is read here.
    for (const url of listed.filter(item => !expected.includes(item))) {
      const extra = url.startsWith(`${SITE_URL}/`) ? checkSitemapUrl(url, await get(new URL(url).pathname)) : ['on another site'];
      add('/sitemap.xml', [`lists ${url}, which is not a public page${extra.length ? ` (${extra.join('; ')})` : ''}`]);
    }
  }

  const robots = await get('/robots.txt');
  add('/robots.txt', robots.status === 200 ? robotsProblems(robots.html) : unanswered(robots) || [`status ${robots.status}`]);

  for (const path of APP_SAMPLES) {
    const answer = await get(path);
    if (unanswered(answer)) { add(path, unanswered(answer)); continue; }
    if (answer.robotsHeader !== ROBOTS_NOINDEX) add(path, [`X-Robots-Tag is ${answer.robotsHeader || 'missing'}: app pages must stay out of search`]);
    if (readPage(answer.html).robots !== ROBOTS_NOINDEX) add(path, ['no robots noindex tag: app pages must stay out of search']);
  }

  const missing = await get(MISSING_PATH);
  if (missing.status !== 404) add(MISSING_PATH, unanswered(missing) || [`a made-up address answers ${missing.status}, not 404`]);

  // Links to the public pages themselves were read above.
  for (const [link, from] of links) {
    if (PUBLIC_PAGES.some(page => page.path === link)) continue;
    const answer = await get(link);
    if (answer.status === 0 || answer.status >= 400) add(from, [`links to ${link}, which answers ${answer.status || 'nothing'}`]);
  }
  return problems;
}

async function main() {
  const problems = await checkLive();
  if (!problems.length) {
    console.log(`${SITE_URL}: ${PUBLIC_PAGES.length} public pages, the sitemap, robots.txt and links all passed.`);
    return;
  }
  for (const { path, problem } of problems) console.log(`${process.env.GITHUB_ACTIONS ? '::error::' : ''}${path}: ${problem}`);
  console.log(`\n${problems.length} problem(s) on the live site.`);
  process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch(error => { console.error(error); process.exit(1); });
