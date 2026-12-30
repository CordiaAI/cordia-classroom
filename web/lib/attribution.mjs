// Where a new student came from, as fixed labels only. The first landing on a public page, a shared guide or a
// classroom invite is turned into labels in the browser, kept there (localStorage, first-party only) for 30 days and
// sent once with sign-up (lib/ageCheck.js -> POST /auth/age). Nothing else about the visit is kept: never the address,
// a guide's id, an invite's token, the referring site's name, a campaign tag's text or a ?ref= code.
// backend/services/acquisition.py accepts exactly these labels (web/tests/ai-attribution.test.mjs keeps both sides
// in step).
//
// Two touches are kept, each { channel, source, landing }:
//   first   the first landing. A direct one gives way to the first landing with a known channel.
//   latest  the latest landing with a known channel, so a shared guide counts for someone who first came from a search.
import { PUBLIC_PAGES } from './publicPages.mjs';

export const FIRST_TOUCH_KEY = 'cordiaFirstTouch';
export const FIRST_TOUCH_DAYS = 30;
export const VERSION = 2;
export const UNKNOWN = 'direct_or_unknown';
const DAY_MS = 24 * 60 * 60 * 1000;

// Each channel and the source names it can carry. A source outside its list is saved as none.
export const CHANNELS = {
  shared_guide: [],
  classroom_invite: [],
  paid: ['google', 'bing', 'instagram', 'facebook', 'tiktok', 'reddit', 'linkedin', 'x', 'youtube'],
  chrome_web_store: ['chrome_web_store'],
  ai_assistant: ['chatgpt', 'perplexity', 'gemini', 'copilot', 'claude', 'grok', 'meta_ai'],
  organic_search: ['google', 'bing', 'duckduckgo', 'yahoo', 'ecosia', 'brave', 'startpage', 'baidu', 'yandex'],
  social: ['instagram', 'facebook', 'tiktok', 'reddit', 'linkedin', 'x', 'youtube', 'discord', 'groupme', 'snapchat', 'threads', 'whatsapp', 'pinterest'],
  school_system: ['canvas', 'blackboard', 'moodle', 'brightspace', 'google_classroom'],
  cordia_site: [],
  other_referral: ['email', 'newsletter', 'flyer', 'producthunt'],
  [UNKNOWN]: [],
};

// Hosts (a subdomain counts too) -> [channel, source]. Checked in order: the Google and Bing products that aren't
// search come before search itself.
const HOSTS = [
  ['chromewebstore.google.com', 'chrome_web_store', 'chrome_web_store'],
  ['chrome.google.com', 'chrome_web_store', 'chrome_web_store'],
  ['classroom.google.com', 'school_system', 'google_classroom'],
  ['gemini.google.com', 'ai_assistant', 'gemini'],
  ['chatgpt.com', 'ai_assistant', 'chatgpt'],
  ['chat.openai.com', 'ai_assistant', 'chatgpt'],
  ['perplexity.ai', 'ai_assistant', 'perplexity'],
  ['copilot.microsoft.com', 'ai_assistant', 'copilot'],
  ['claude.ai', 'ai_assistant', 'claude'],
  ['grok.com', 'ai_assistant', 'grok'],
  ['meta.ai', 'ai_assistant', 'meta_ai'],
  ['bing.com', 'organic_search', 'bing'],
  ['duckduckgo.com', 'organic_search', 'duckduckgo'],
  ['search.yahoo.com', 'organic_search', 'yahoo'],
  ['ecosia.org', 'organic_search', 'ecosia'],
  ['search.brave.com', 'organic_search', 'brave'],
  ['startpage.com', 'organic_search', 'startpage'],
  ['baidu.com', 'organic_search', 'baidu'],
  ['yandex.com', 'organic_search', 'yandex'],
  ['yandex.ru', 'organic_search', 'yandex'],
  ['instagram.com', 'social', 'instagram'],
  ['facebook.com', 'social', 'facebook'],
  ['tiktok.com', 'social', 'tiktok'],
  ['reddit.com', 'social', 'reddit'],
  ['linkedin.com', 'social', 'linkedin'],
  ['lnkd.in', 'social', 'linkedin'],
  ['x.com', 'social', 'x'],
  ['twitter.com', 'social', 'x'],
  ['t.co', 'social', 'x'],
  ['youtube.com', 'social', 'youtube'],
  ['discord.com', 'social', 'discord'],
  ['groupme.com', 'social', 'groupme'],
  ['snapchat.com', 'social', 'snapchat'],
  ['threads.net', 'social', 'threads'],
  ['threads.com', 'social', 'threads'],
  ['whatsapp.com', 'social', 'whatsapp'],
  ['pinterest.com', 'social', 'pinterest'],
  ['instructure.com', 'school_system', 'canvas'],
  ['blackboard.com', 'school_system', 'blackboard'],
  ['moodlecloud.com', 'school_system', 'moodle'],
  ['brightspace.com', 'school_system', 'brightspace'],
  ['mail.google.com', 'other_referral', 'email'],
  ['outlook.live.com', 'other_referral', 'email'],
  ['outlook.office.com', 'other_referral', 'email'],
  ['mail.yahoo.com', 'other_referral', 'email'],
  ['producthunt.com', 'other_referral', 'producthunt'],
  ['cordiaai.io', 'cordia_site', null],
  ['cordiacode.com', 'cordia_site', null],
  ['autostudyai.online', 'cordia_site', null],
];
// Google search in any country, and nothing else of Google's (mail, docs...).
const GOOGLE_SEARCH = /^(www\.)?google\.([a-z]{2,3}|com?\.[a-z]{2})$/;
// A school's own address for its learning system: canvas.school.edu, moodle.school.edu.
const SCHOOL_HOST = /^(canvas|blackboard|moodle|brightspace)\.[a-z0-9.-]+$/;
const ANDROID_APPS = {
  'com.google.android.gm': ['other_referral', 'email'],
  'com.google.android.googlequicksearchbox': ['organic_search', 'google'],
  'com.google.android.youtube': ['social', 'youtube'],
  'com.instagram.android': ['social', 'instagram'],
  'com.reddit.frontpage': ['social', 'reddit'],
  'com.linkedin.android': ['social', 'linkedin'],
};
// Signing in is a step on the way, never where someone came from.
const SIGN_IN_HOSTS = ['accounts.google.com', 'accounts.youtube.com', 'appleid.apple.com', 'login.microsoftonline.com', 'login.live.com', 'supabase.co'];
const GOOGLE_SIGN_IN = /^accounts\.google\.([a-z]{2,3}|com?\.[a-z]{2})$/;  // accounts.google.co.uk and the rest

// utm_source values that count, by name. A host in HOSTS counts as well (utm_source=chatgpt.com).
const TAGS = {
  google: ['organic_search', 'google'], bing: ['organic_search', 'bing'], duckduckgo: ['organic_search', 'duckduckgo'], yahoo: ['organic_search', 'yahoo'],
  chatgpt: ['ai_assistant', 'chatgpt'], openai: ['ai_assistant', 'chatgpt'], perplexity: ['ai_assistant', 'perplexity'], gemini: ['ai_assistant', 'gemini'],
  copilot: ['ai_assistant', 'copilot'], claude: ['ai_assistant', 'claude'],
  instagram: ['social', 'instagram'], tiktok: ['social', 'tiktok'], youtube: ['social', 'youtube'], reddit: ['social', 'reddit'], facebook: ['social', 'facebook'],
  linkedin: ['social', 'linkedin'], x: ['social', 'x'], twitter: ['social', 'x'], discord: ['social', 'discord'], groupme: ['social', 'groupme'],
  'chrome-web-store': ['chrome_web_store', 'chrome_web_store'], producthunt: ['other_referral', 'producthunt'],
  newsletter: ['other_referral', 'newsletter'], email: ['other_referral', 'email'], flyer: ['other_referral', 'flyer'],
};
const PAID_MEDIUMS = new Set(['cpc', 'ppc', 'paid', 'paid_social', 'paid-social', 'paidsocial']);

// The page a visit landed on, by name. A shared guide and an invite are named by kind, never by id or token.
// The password page is left out: its link carries a one-time credential, and nobody discovers Cordia there.
const LANDING_PATHS = new Set(PUBLIC_PAGES.map(page => page.path).filter(path => path !== '/reset-password'));
export const SHARED_LANDINGS = ['shared_guide', 'classroom_invite'];
export const LANDINGS = [...SHARED_LANDINGS, ...LANDING_PATHS];

const onHost = (host, domain) => host === domain || host.endsWith(`.${domain}`);
const touch = (channel, source, landing) => ({ channel, source: source || null, landing });

export function landingFor(pathname) {
  if (/^\/sets\/[^/]+\/?$/.test(pathname)) return 'shared_guide';
  if (/^\/join\/[^/]+\/?$/.test(pathname)) return 'classroom_invite';
  const path = pathname.length > 1 ? pathname.replace(/\/$/, '') : pathname;
  return LANDING_PATHS.has(path) ? path : null;
}

// [channel, source] for a host, or null when it isn't one we name.
function fromHost(host) {
  const known = HOSTS.find(([domain]) => onHost(host, domain));
  if (known) return [known[1], known[2]];
  if (GOOGLE_SEARCH.test(host)) return ['organic_search', 'google'];
  const school = host.match(SCHOOL_HOST);
  return school ? ['school_system', school[1]] : null;
}

function fromReferrer(url) {
  if (url.protocol === 'android-app:') return ANDROID_APPS[url.hostname.toLowerCase()] || ['other_referral', null];
  const host = url.hostname.toLowerCase();
  if (onHost(host, 'bing.com') && /^\/chat(\/|$)/.test(url.pathname)) return ['ai_assistant', 'copilot'];
  return fromHost(host) || ['other_referral', null];
}

function fromTag(value) {
  const tag = String(value || '').trim().toLowerCase();
  if (Object.hasOwn(TAGS, tag)) return TAGS[tag];
  const host = tag.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  return host.includes('.') ? fromHost(host) : null;
}

const parse = value => { try { return new URL(value); } catch { return null; } };

// The labels for one page load, or null when it says nothing about where someone came from: a page that isn't a
// landing page, or a return from a sign-in page.
export function touchFrom({ href, referrer = '' }) {
  const page = parse(href);
  const landing = page && landingFor(page.pathname);
  if (!landing) return null;
  if (SHARED_LANDINGS.includes(landing)) return touch(landing, null, landing);
  let from = parse(referrer);
  if (from && !/^(https?|android-app):$/.test(from.protocol)) from = null;
  const host = from?.hostname.toLowerCase() || '';
  if (GOOGLE_SIGN_IN.test(host) || SIGN_IN_HOSTS.some(domain => onHost(host, domain))) return null;
  if (from && from.host === page.host) from = null;
  const query = page.searchParams;
  const tagged = fromTag(query.get('utm_source'));
  const [channel, source] = tagged || (from ? fromReferrer(from) : [UNKNOWN, null]);
  const paid = PAID_MEDIUMS.has((query.get('utm_medium') || '').trim().toLowerCase()) || Boolean(query.get('gclid') || query.get('msclkid'));
  if (paid) {
    const network = query.get('gclid') ? 'google' : query.get('msclkid') ? 'bing' : source;
    return touch('paid', CHANNELS.paid.includes(network) ? network : null, landing);
  }
  return touch(channel, source, landing);
}

// One kept touch, checked label by label; null when it isn't one of ours.
function validTouch(value) {
  if (!value || typeof value !== 'object' || !Object.hasOwn(CHANNELS, value.channel)) return null;
  const source = CHANNELS[value.channel].includes(value.source) ? value.source : null;
  return { at: value.at, ...touch(value.channel, source, LANDINGS.includes(value.landing) ? value.landing : null) };
}

// A note written before the labels (a referring host, campaign tags, a ref code, a path) read as labels.
// Its raw text goes no further.
function fromLegacy(note) {
  const text = value => (typeof value === 'string' ? value : '');
  const page = new URL('https://classroom.cordiaai.io/');
  for (const key of ['utm_source', 'utm_medium']) if (text(note[key])) page.searchParams.set(key, note[key]);
  const labels = note.ai_engine === 'bing_chat'
    ? touch('ai_assistant', 'copilot', null)
    : touchFrom({ href: page.href, referrer: text(note.referrer_host) ? `https://${note.referrer_host}/` : '' });
  return labels && { at: note.at, ...labels, landing: landingFor(text(note.landing_path)) };
}

const fresh = (value, now) => Boolean(value && Number.isFinite(value.at) && value.at <= now + DAY_MS && now - value.at < FIRST_TOUCH_DAYS * DAY_MS);
const known = value => Boolean(value && value.channel !== UNKNOWN);

// { v, first, latest } with whatever has expired or can't be read left out.
function read(storage, now) {
  let note = null;
  try { note = JSON.parse(storage.getItem(FIRST_TOUCH_KEY) || 'null'); } catch { /* damaged, or storage blocked */ }
  if (!note || typeof note !== 'object') return { first: null, latest: null };
  let { first, latest } = note;
  if (note.v !== VERSION) {
    first = fromLegacy(note);
    latest = known(first) ? first : null;
  } else {
    first = validTouch(first);
    latest = validTouch(latest);
  }
  first = fresh(first, now) ? first : null;
  latest = fresh(latest, now) && known(latest) ? latest : null;
  return { first: first || latest, latest };
}

// Records this page load. `navigation` is the browser's word for how it happened ('navigate', 'reload',
// 'back_forward'): reloading or going back repeats the old referrer and isn't a new visit. Storage can be blocked
// (private windows): then nothing is kept, and sign-up simply sends nothing.
export function recordTouch({ href, referrer = '', storage, navigation = 'navigate', now = Date.now() }) {
  if (!storage) return null;
  let raw = null;
  try { raw = storage.getItem(FIRST_TOUCH_KEY); } catch { return null; }
  let { first, latest } = read(storage, now);
  const labels = first && navigation !== 'navigate' ? null : touchFrom({ href, referrer });
  const landed = labels && { at: now, ...labels };
  if (landed && (!first || (!known(first) && known(landed)))) first = landed;
  if (known(landed)) latest = landed;
  try {
    if (!first) { if (raw !== null) storage.removeItem(FIRST_TOUCH_KEY); return null; }
    const note = { v: VERSION, first, latest };
    storage.setItem(FIRST_TOUCH_KEY, JSON.stringify(note));
    return note;
  } catch { return null; }
}

// What sign-up sends: labels and the day of the first touch, or null when nothing was kept.
export function acquisitionForSignup({ storage, now = Date.now() }) {
  if (!storage) return null;
  const { first, latest } = read(storage, now);
  if (!first) return null;
  const last = latest || first;
  return {
    v: VERSION,
    first_channel: first.channel, first_source: first.source, first_landing: first.landing,
    signup_channel: last.channel, signup_source: last.source, signup_landing: last.landing,
    first_seen: new Date(first.at).toISOString().slice(0, 10),
  };
}

// Once an account has it, the next person to sign up in this browser starts clean.
export function clearTouches(storage) {
  try { storage?.removeItem(FIRST_TOUCH_KEY); } catch { /* storage blocked */ }
}
