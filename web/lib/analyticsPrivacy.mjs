// What Vercel Web Analytics and Speed Insights may be told. Both tools read the address bar, and most
// addresses in the app name something private (a guide, a folder, a person, an invite). So nothing is
// sent unless it is known to be safe: an event leaves the browser only from a page listed in
// lib/publicPages.mjs, with its address rebuilt from checked parts. Everything else is dropped, which
// covers a route added later without anyone touching this file.
//
// This changes outgoing telemetry only, never the address bar, routing or sharing. components/SiteAnalytics.js
// passes the two functions at the bottom to the tools' `beforeSend`. They must return null to drop an
// event: the Web Analytics script sends the original when it gets undefined.
import { PUBLIC_PAGES } from './publicPages.mjs';

// Public, but reached from a link that carries a one-time credential.
const NEVER_MEASURED = ['/reset-password'];
const SAFE_PATHS = new Set(PUBLIC_PAGES.map(page => page.path).filter(path => !NEVER_MEASURED.includes(path)));

// Campaign tags that are kept when their value reads like a label.
const CAMPAIGN_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'];
// Known tags that are removed, and the page view still counts: ad click ids, search terms, ?ref= codes
// (one can stand for a person; lib/attribution.mjs keeps them first-party) and the sign-up step.
const REMOVED_KEYS = new Set(['gclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid', 'ttclid', 'srsltid', 'utm_term', 'utm_id', 'ref', 'age']);

// "chatgpt.com", "back-to-school-2026": words and short numbers. An id, a token or an email is not a label.
const isLabel = value => value.length <= 60
  && value.split(/[-_. ]/).every(word => /^(?:[a-z]{1,20}\d{0,4}|\d{1,4})$/i.test(word))
  && value.replace(/\D/g, '').length <= 8;

// The address that may be sent for this one, or null when the event has to be dropped. An unknown query
// parameter drops it instead of being removed (/login?next=<a shared guide>, /copyright?link=<a guide>):
// the browser repeats the page's own address in the request's Referer header, which no script can clean.
// The known tags below are taken out of the payload but stay in that header, as in any request for the page.
export function safeAnalyticsUrl(href, origin) {
  let url;
  try { url = new URL(href); } catch { return null; }
  if (!/^https?:$/.test(url.protocol) || url.origin !== origin || url.username || url.password) return null;
  if (!SAFE_PATHS.has(url.pathname)) return null;
  const kept = new URLSearchParams();
  for (const key of new Set(url.searchParams.keys())) {
    const value = url.searchParams.get(key);
    if (CAMPAIGN_KEYS.includes(key)) {
      if (isLabel(value)) kept.set(key, value);
    } else if (key === 'from') {
      // Cordia's own "which page sent them to sign-up" tag: the slug of a public page.
      if (value && SAFE_PATHS.has(`/${value}`)) kept.set(key, value);
    } else if (!REMOVED_KEYS.has(key)) return null;
  }
  const query = kept.toString();
  return `${url.origin}${url.pathname}${query ? `?${query}` : ''}`;
}

// Web Analytics adds document.referrer to a tab's first page view, and beforeSend can't edit it. Browsers
// normally send another site's origin only; one with a path or a query could name anything.
function safeReferrer(referrer, origin) {
  if (!referrer) return true;
  let url;
  try { url = new URL(referrer); } catch { return false; }
  if (url.origin === origin) return safeAnalyticsUrl(referrer, origin) !== null;
  return ['', '/'].includes(url.pathname) && !url.search && !url.hash && !url.username && !url.password;
}

// `page()` gives { href, origin, referrer } as they are right now. One filter per page load.
export function createAnalyticsFilter(page) {
  let firstView = true;
  let beenPrivate = false;

  // Called on every route change. `inApp`: the page is drawn inside the signed-in shell, whose sidebar
  // lists the student's classes whatever the address is (/pricing).
  const notePage = (inApp = false) => {
    const { href, origin } = page();
    if (inApp || safeAnalyticsUrl(href, origin) === null) beenPrivate = true;
  };

  // Page views only. The app sends no custom events; a future one is dropped until its properties are
  // reviewed and it is allowed here.
  const webAnalytics = event => {
    try {
      if (event?.type !== 'pageview') return null;
      const carriesReferrer = firstView;
      firstView = false;
      const { origin, referrer } = page();
      const url = safeAnalyticsUrl(event.url, origin);
      if (url === null || (carriesReferrer && !safeReferrer(referrer, origin))) return null;
      return { type: 'pageview', url };
    } catch { return null; }
  };

  // Speed Insights holds measurements and sends them later, sometimes from the next page, with two things
  // beforeSend can't edit: the route, and a selector for the element measured (`#rec-saved-<id>`). So the
  // route has to match the page, and a tab that has shown a private page or the signed-in shell sends no more.
  const speedInsights = event => {
    try {
      notePage();
      if (beenPrivate || event?.type !== 'vital') return null;
      const url = safeAnalyticsUrl(event.url, page().origin);
      if (url === null) return null;
      // "/guides/[slug]" matches /guides/<slug>: every part is the page's own or a [name].
      const parts = new URL(url).pathname.split('/');
      const route = event.route ? event.route.split('/') : parts;
      if (route.length !== parts.length || !route.every((part, i) => part === parts[i] || /^\[\w+\]$/.test(part))) return null;
      return { type: 'vital', url, route: event.route };
    } catch { return null; }
  };

  return { notePage, webAnalytics, speedInsights };
}
