// Content-Security-Policy reports, cleaned in the browser. With `report-uri` the browser itself sends the full address
// of the page (a guide's id, an invite's key), and nothing can edit that. So the policy has no report-uri: the script
// below, first in every page's <head>, hears each violation and sends the rule, the blocked site, the route and
// the place in our own code. What it can't see: a violation inside a worker, or this site refused in a frame.
export const SAFE_DIRECTIVE = /^[a-z]{3,12}(?:-[a-z]{2,10}){1,3}$/;

// These two are also the script's own code (cspWatchScript), so they use nothing outside themselves.
export function cleanBlocked(value) {
  value = String(value || '');
  if (/^(?:inline|eval|wasm-eval|self|data|blob|extension|other)$/.test(value)) return value;
  var match = /^([a-z][a-z-]{1,24}):(?:\/\/([a-z0-9.-]{1,120})(?::\d{1,5})?(?:[/?#]|$))?/i.exec(value);
  if (!match) return 'other';
  if (/^(?:https?|wss?)$/i.test(match[1])) return match[2] ? match[1].toLowerCase() + '://' + match[2].toLowerCase() : 'other';
  return /extension$/i.test(match[1]) ? 'extension' : /^(?:data|blob)$/i.test(match[1]) ? match[1].toLowerCase() : 'other';
}
export function cleanSource(value, origin) {
  value = String(value || '');
  if (!value) return '';
  if (origin && value.indexOf(origin + '/') === 0) value = value.slice(origin.length);
  var built = /^(\/_next\/static\/[\w.~@/-]{1,150})(?:[?#]|$)/.exec(value);
  if (built && built[1].indexOf('..') < 0) return built[1];
  return /extension(?::|$)/.test(value.slice(0, 30)) ? 'extension' : 'page';
}

function watch(win, doc, cleanBlocked, cleanSource) {
  var sent = 0, seen = {};
  doc.addEventListener('securitypolicyviolation', function (event) {
    try {
      var report = {
        directive: String(event.effectiveDirective || event.violatedDirective || '').split(' ')[0],
        blocked: cleanBlocked(event.blockedURI), source: cleanSource(event.sourceFile, win.location.origin), line: event.lineNumber || null,
      };
      var key = report.directive + ' ' + report.blocked + ' ' + report.source + ' ' + report.line;
      if (sent >= 10 || seen[key]) return;
      seen[key] = true; sent += 1;
      win.setTimeout(function () {
        var route = win.next && win.next.router && win.next.router.pathname;
        if (!route) { try { route = JSON.parse(doc.getElementById('__NEXT_DATA__').textContent).page; } catch (e) { route = ''; } }
        report.page = /^\/[\w[\]./-]{0,80}$/.test(route || '') ? route : '';
        // no-referrer: the page's address is in that header otherwise.
        win.fetch('/api/csp-report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(report),
          keepalive: true, credentials: 'omit', referrerPolicy: 'no-referrer' }).catch(function () {});
      }, 1000);
    } catch (e) { /* reporting never breaks the page */ }
  });
}
export const cspWatchScript = () => `(${watch})(window,document,${cleanBlocked},${cleanSource});`;
