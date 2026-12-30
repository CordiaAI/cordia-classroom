// What a browser error report or a CSP report may leave in the server's log. The browser cleans a report before it
// sends it (lib/errorReport.js, lib/cspReport.mjs); this cleans it again, because anyone can post here and a tab opened
// before a release still sends the old shape. Everything is matched against a known form. What doesn't match is left out.
import { SAFE_DIRECTIVE, cleanBlocked, cleanSource } from '../cspReport.mjs';
import { cleanFrames, cleanScript, errorKind, safeMessage } from '../errorPrivacy.mjs';

// Every page's route (web/tests/log-privacy.test.mjs compares this with pages/). A page missing here is logged as "other".
export const PAGE_ROUTES = [
  '/', '/404', '/admin', '/ai-flashcard-maker', '/ai-quiz-generator', '/ai-study-guide-generator', '/assistant', '/auth/callback',
  '/best-ai-study-platforms-canvas-integration', '/billing', '/calendar', '/canvas', '/canvas-study-tool', '/chat/[id]', '/class/[id]',
  '/classrooms', '/classrooms/[id]', '/connect/claude', '/copyright', '/create', '/dashboard', '/explore', '/feedback-review',
  '/flashcards/study', '/folder/[id]', '/friends', '/guide/[id]', '/guides', '/guides/[slug]', '/home', '/honor-code', '/install-extension',
  '/instructors', '/join', '/join/[token]', '/learn/[guideId]', '/lecture/[id]', '/library', '/login', '/mission', '/nclex/[guideId]',
  '/oauth/consent', '/play/[guideId]', '/practice', '/practice/[guideId]', '/pricing', '/print/quiz/[id]', '/privacy', '/progress',
  '/quiz/[guideId]', '/reset-password', '/session', '/sets/[id]', '/settings', '/settings/privacy', '/signup', '/smartnotes', '/terms',
  '/tutor', '/u/[username]', '/week',
];
const FIXED = new Set(PAGE_ROUTES);
const DYNAMIC = PAGE_ROUTES.filter(route => route.includes('[')).map(route => ({ route, parts: route.split('/') }));

// "/guide/<an id>" or "/guide/[id]" -> "/guide/[id]"; anything unknown -> "other".
export function pageRoute(value) {
  let path = String(value || '');
  if (!path) return 'other';
  try { path = new URL(path, 'https://page.invalid').pathname; } catch { return 'other'; }
  path = path.replace(/%5B/gi, '[').replace(/%5D/gi, ']').replace(/(.)\/+$/, '$1');
  if (FIXED.has(path)) return path;
  const parts = path.split('/');
  return DYNAMIC.find(({ parts: known }) => known.length === parts.length && known.every((part, i) => part === parts[i] || (part[0] === '[' && parts[i])))?.route || 'other';
}

// The plain fields of a posted report. A nested value is never ours, and could make reading it throw.
const plain = body => Object.fromEntries(Object.entries(body || {}).filter(([, value]) => typeof value === 'string' || typeof value === 'number'));
const matching = (value, pattern, other = '') => (typeof value === 'string' && pattern.test(value) ? value : other);
const version = value => matching(value, /^[\w.-]{1,40}$/);
const lineNumber = value => (Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : null);

export const clientErrorLine = posted => {
  const body = plain(posted);
  return {
    kind: errorKind(body?.error || body?.message || String(body?.stack || '').split('\n')[0]),
    message: safeMessage(body?.message),
    page: pageRoute(body?.page),
    source: cleanScript(body?.source),
    line: lineNumber(body?.line),
    stack: cleanFrames(body?.stack),
    version: version(body?.version),
  };
};

const CURSOR_REASONS = new Set(['not found', 'covered', 'not an input target', 'slow']);
export const cursorMissLine = posted => {
  const body = plain(posted);
  return {
    target: matching(String(body?.target || '').replace(/:.*$/s, ':<id>'), /^[A-Za-z][\w.-]{0,55}(?::<id>)?$/, 'other'),
    page: pageRoute(body?.page),
    tool: matching(body?.tool, /^[a-z][a-z_]{0,29}$/),
    reason: CURSOR_REASONS.has(body?.reason) ? body.reason : 'other',
    layout: matching(body?.layout, /^[a-z]{1,10}$/),
    version: version(body?.version),
  };
};

// The page's own report (lib/cspReport.mjs), or a browser's from a page opened while report-uri was still set.
export function cspLine(body) {
  const old = body?.['csp-report'] && plain(body['csp-report']);
  const report = old ? {
    directive: old['effective-directive'] || String(old['violated-directive'] || '').split(' ')[0], blocked: old['blocked-uri'],
    page: old['document-uri'], source: old['source-file'], line: old['line-number'],
  } : plain(body);
  let origin = '';
  try { origin = new URL(report.page).origin; } catch { /* a route */ }
  return {
    directive: matching(report.directive, SAFE_DIRECTIVE, 'other'),
    blocked: cleanBlocked(report.blocked),
    page: pageRoute(report.page),
    source: cleanSource(report.source, origin),
    line: lineNumber(report.line),
  };
}
