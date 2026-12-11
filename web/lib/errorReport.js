// Sends uncaught errors to /api/client-error (Vercel logs). At most 5 per page load, and
// the same message only once, so a loop can't flood the logs.
let sent = 0;
const seen = new Set();

function send(detail) {
  const key = detail.message;
  if (sent >= 5 || !key || seen.has(key)) return;
  seen.add(key);
  sent += 1;
  const body = JSON.stringify({ ...detail, page: window.location.pathname, version: process.env.NEXT_PUBLIC_APP_VERSION || '' });
  if (!navigator.sendBeacon?.('/api/client-error', new Blob([body], { type: 'application/json' }))) {
    fetch('/api/client-error', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
  }
}

export function installErrorReporting() {
  if (typeof window === 'undefined' || window.__cordiaErrors) return;
  window.__cordiaErrors = true;
  window.addEventListener('error', event => {
    // Resource load failures (a broken image) carry no error; skip them.
    if (!event.error && !event.message) return;
    send({ message: event.message, source: event.filename, line: event.lineno, stack: event.error?.stack });
  });
  window.addEventListener('unhandledrejection', event => {
    const reason = event.reason;
    send({ message: `Unhandled: ${reason?.message || String(reason)}`, stack: reason?.stack });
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
  const json = JSON.stringify({ ...body, version: process.env.NEXT_PUBLIC_APP_VERSION || '' });
  try {
    if (!navigator.sendBeacon?.('/api/client-error', new Blob([json], { type: 'application/json' }))) {
      fetch('/api/client-error', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: json, keepalive: true }).catch(() => {});
    }
  } catch { /* reporting never breaks the walk */ }
}
