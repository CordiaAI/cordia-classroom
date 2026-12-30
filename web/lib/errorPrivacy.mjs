// What an error report may say (lib/errorReport.js in the browser, lib/server/reportPrivacy.mjs before the log).
// An error's text can hold what the student typed ("Unexpected token 'M', "My essay..." is not valid JSON"), a title or
// an address with an id. So the text is never sent: only the kind of error, a fixed phrase for the common ones, and
// the code's own file names, functions and line numbers.
const KINDS = /^(?:Unhandled: ?)?(?:Uncaught )?((?:[A-Z][A-Za-z]{1,30})?(?:Error|Exception))\b/;
export const errorKind = text => (KINDS.exec(String(text || ''))?.[1] || 'Error');

const PHRASES = [
  [/\bMinified React error #(\d{1,4})\b/, match => `Minified React error #${match[1]}`],
  [/Cannot (read|set) propert(?:y|ies)\b.* of (undefined|null)\b/, match => `Cannot ${match[1]} properties of ${match[2]}`],
  [/ is not a function\b/, 'is not a function'],
  [/ is not (?:defined|iterable|an object|a constructor)\b/, match => match[0].trim()],
  [/can't access property\b|undefined is not\b|null is not\b/, 'Cannot read properties of an empty value'],
  [/Loading (?:CSS )?chunk\b|ChunkLoadError|dynamically imported module/, 'Loading a chunk failed'],
  [/Failed to fetch|Load failed|NetworkError|network error/i, 'The network failed'],
  [/ResizeObserver loop/, 'ResizeObserver loop'],
  [/Maximum call stack|too much recursion/, 'Maximum call stack size exceeded'],
  [/JSON/, 'Not valid JSON'],
  [/quota/i, 'Storage is full'],
  [/hydrat/i, 'Hydration failed'],
  [/abort/i, 'Aborted'],
  [/^(?:Unhandled: ?)?Script error\.?$/, 'Script error'],
];
export const WITHHELD = '(text left out)';
const OWN_PHRASES = new Set([WITHHELD]);
export function safeMessage(text) {
  const value = String(text || '').slice(0, 2000);
  if (OWN_PHRASES.has(value)) return value;
  for (const [pattern, phrase] of PHRASES) {
    const match = pattern.exec(value);
    if (match) return typeof phrase === 'function' ? phrase(match) : phrase;
  }
  return WITHHELD;
}

// A script's address: only the app's own built files are named. Everything else is a word for where it came from.
export function cleanScript(address) {
  const value = String(address || '');
  if (!value) return '';
  const built = /^(?:https?:\/\/[^/\s]+)?(\/_next\/static\/[\w./~@-]{1,150})(?:[?#]|$)/.exec(value);
  if (built && !built[1].includes('..')) return built[1];
  if (/^(?:chrome|moz|safari-web|ms-browser)-extension:/i.test(value) || value === 'extension') return 'extension';
  return 'page';
}

const NAME = /^(?:async |new )?[A-Za-z_$][\w$.]{0,60}$/;
// Chrome: "    at name (address:1:2)" or "    at address:1:2". Safari and Firefox: "name@address:1:2".
const FRAME = /^\s*(?:at (?:(.{1,120}?) \((\S{1,600}):(\d{1,7}):(\d{1,7})\)|(\S{1,600}):(\d{1,7}):(\d{1,7}))|([^@\s]{0,120})@(\S{1,600}):(\d{1,7}):(\d{1,7}))\s*$/;
export function cleanFrames(stack) {
  const frames = [];
  for (const line of String(stack || '').slice(0, 8000).split('\n')) {
    const match = FRAME.exec(line);
    if (!match) continue; // the error's text, or a form we don't know
    const [name, address, row, column] = [match[1] || match[8] || '', match[2] || match[5] || match[9], match[3] || match[6] || match[10], match[4] || match[7] || match[11]];
    const script = cleanScript(address);
    const place = `${script}:${row}:${column}`;
    frames.push(NAME.test(name) && script !== 'page' ? `at ${name} (${place})` : `at ${place}`);
    if (frames.length === 12) break;
  }
  return frames.join('\n').slice(0, 1200);
}

// The page as the router knows it: "/guide/[id]", never the address.
export function currentRoute(win) {
  let route = win?.next?.router?.pathname;
  if (!route) { try { route = JSON.parse(win.document.getElementById('__NEXT_DATA__').textContent).page; } catch { /* not there yet */ } }
  return typeof route === 'string' && /^\/[\w[\]./-]{0,80}$/.test(route) ? route : '';
}
