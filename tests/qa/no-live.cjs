// Keeps browser checks off the live servers. Every Supabase database call a page makes is answered here by a small
// stand-in (an empty database). Anything else sent to a live server (or the live site) that the check doesn't answer itself is stopped,
// named, and fails the run. mock-api.cjs calls this in install(), before its own routes: a route added later wins.
//   const { blockLive } = require('./no-live.cjs'); await blockLive(context);   // or a page
const LIVE = /^https?:\/\/(?:[a-z0-9-]+\.supabase\.(?:co|in)|autostudy-ai\.fly\.dev|(?:[a-z0-9-]+\.)*(?:cordiaai\.io|cordiacode\.com))(?::\d+)?(?:\/|$)/i;
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };

// What the empty database answers, or null when the request is not a database call. A function (rpc) answers null: it
// ran and found nothing.
function answer(method, address) {
  const { pathname, hostname } = new URL(address);
  if (!/\.supabase\.(?:co|in)$/i.test(hostname) || !pathname.startsWith('/rest/v1/')) return null;
  if (method === 'OPTIONS') return { status: 200, headers: CORS };
  if (pathname.startsWith('/rest/v1/rpc/')) return { status: 200, headers: CORS, json: null };
  if (method === 'GET' || method === 'HEAD') return { status: 200, headers: { ...CORS, 'content-range': '*/0' }, json: [] };
  return { status: method === 'POST' ? 201 : 204, headers: CORS };
}

const leaks = new Set();
function leaked(method, address) {
  const { origin, pathname } = new URL(address);
  const what = `${method} ${origin}${pathname}`;
  if (leaks.has(what)) return;
  if (!leaks.size) process.on('exit', () => { console.error(`FAIL live server: ${[...leaks].join(', ')}`); process.exitCode = 1; });
  leaks.add(what);
  console.error(`FAIL live server: ${what} was stopped. Answer it in the check, or in tests/qa/no-live.cjs.`);
}

async function blockLive(target) {
  await target.route(LIVE, route => {
    const request = route.request();
    const reply = answer(request.method(), request.url());
    if (reply) return route.fulfill(reply);
    leaked(request.method(), request.url());
    return route.abort('blockedbyclient');
  });
}

module.exports = { blockLive, answer, LIVE };
