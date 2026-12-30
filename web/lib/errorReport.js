import { cleanFrames, cleanScript, currentRoute, errorKind, safeMessage } from './errorPrivacy.mjs';

// Sends uncaught errors to /api/client-error (Vercel logs). At most 5 per page load, and
// the same one only once, so a loop can't flood the logs. A report is cleaned here, before it is
// sent: the kind of error, the route pattern and places in our code, never its text or the address.
let sent = 0;
const seen = new Set();

// Not sendBeacon: it can't leave out the Referer header, which is the page's full address.
function post(body) {
  try {
    fetch('/api/client-error', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true, credentials: 'omit', referrerPolicy: 'no-referrer',
      body: JSON.stringify({ ...body, version: process.env.NEXT_PUBLIC_APP_VERSION || '' }),
    }).catch(() => {});
  } catch { /* reporting never breaks the page */ }
}

export const errorBody = ({ message, error, source, line }, page) => ({
  error: errorKind(error?.name || message),
  message: safeMessage(message),
  page,
  source: cleanScript(source),
  line: line || null,
  stack: cleanFrames(error?.stack),
});

function send(detail) {
  const body = errorBody(detail, currentRoute(window));
  const key = `${body.error} ${body.message} ${body.source} ${body.line} ${body.stack}`;
  if (sent >= 5 || seen.has(key)) return;
  seen.add(key);
  sent += 1;
  post(body);
}

export function installErrorReporting() {
  if (typeof window === 'undefined' || window.__cordiaErrors) return;
  window.__cordiaErrors = true;
  window.addEventListener('error', event => {
    // Resource load failures (a broken image) carry no error; skip them.
    if (!event.error && !event.message) return;
    send({ message: event.message, error: event.error, source: event.filename, line: event.lineno });
  });
  window.addEventListener('unhandledrejection', event => {
    const reason = event.reason;
    send({ message: `Unhandled: ${reason?.message || String(reason)}`, error: reason });
  });
}

// A walk of Cordia's cursor that could not click a step and went straight to the place (lib/cursorEngine.mjs miss()).
// Sent so a production miss is visible in the server log ("Cursor miss", shipped to Axiom): which registered target, on
// which route, for which tool, and why. Ids are stripped (guide.row:<id>), the page is the route pattern
// (/folder/[id]), and nothing the student typed or owns is sent. Once per target and page per load, at most 10.
let cursorSent = 0;
const cursorSeen = new Set();
export const cursorMissBody = info => ({
  kind: 'cursor-miss',
  target: String(info?.target || '').replace(/:.*$/, ':<id>').slice(0, 60),
  page: String(info?.page || '').split(/[?#]/)[0].slice(0, 80),
  tool: String(info?.tool || '').slice(0, 30),
  reason: String(info?.reason || '').slice(0, 40),
  layout: String(info?.layout || '').slice(0, 10),
});
export function reportCursorMiss(info) {
  if (typeof window === 'undefined') return;
  const body = cursorMissBody(info);
  const key = `${body.target} ${body.page} ${body.reason}`;
  if (cursorSent >= 10 || cursorSeen.has(key)) return;
  cursorSeen.add(key);
  cursorSent += 1;
  post(body);
}
