// C-01B: browser error reports and CSP reports say nothing about the student: not when they are sent, and not when the
// server logs them, whatever is posted. Every made-up private value holds MARK.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { cspWatchScript } from '../lib/cspReport.mjs';
import { cleanFrames, currentRoute } from '../lib/errorPrivacy.mjs';
import { errorBody } from '../lib/errorReport.js';
import { PAGE_ROUTES, clientErrorLine, cspLine, cursorMissLine, pageRoute } from '../lib/server/reportPrivacy.mjs';
import { errorLabel, reasonLabel } from '../lib/server/safeLog.mjs';
import clientError from '../pages/api/client-error.js';
import cspReport from '../pages/api/csp-report.js';

const MARK = 'zqxsynthetic';
const ID = '00000000-0000-4000-8000-00000000abcd';
const SITE = 'https://classroom.cordiaai.io';
const clean = (value, note) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  assert.ok(!text.toLowerCase().includes(MARK) && !text.includes(ID), `${note || ''} ${text}`);
};

async function logged(handler, body) {
  const lines = [];
  const saved = { error: console.error, warn: console.warn };
  console.error = console.warn = (...args) => lines.push(args.join(' '));
  let code = 0;
  const res = { setHeader() {}, status(value) { code = value; return this; }, end() { return this; } };
  try { await handler({ method: 'POST', body }, res); } finally { Object.assign(console, saved); }
  assert.equal(code, 204);
  return lines.join('\n');
}

test('the route list is every page, and only the route is ever logged', async () => {
  const files = (await readdir(new URL('../pages/', import.meta.url), { recursive: true })).map(name => name.replaceAll('\\', '/'))
    .filter(name => name.endsWith('.js') && !name.startsWith('api/') && !/^_/.test(name));
  assert.deepEqual([...PAGE_ROUTES].sort(), files.map(name => `/${name.slice(0, -3)}`.replace(/\/index$/, '') || '/').sort());
  for (const route of PAGE_ROUTES) {
    assert.equal(pageRoute(route), route);
    const address = route.replace(/\[\w+\]/g, MARK);
    assert.equal(pageRoute(`${SITE}${address}?q=${MARK}#${MARK}`), route);
  }
  for (const other of [`/${MARK}`, `/guide/${ID}/${MARK}`, '', null, {}, 'http://[', `//${MARK}/guide`]) clean(pageRoute(other));
  assert.equal(pageRoute(''), 'other');
  assert.equal(pageRoute(`/nothing/${ID}`), 'other');
});

const chrome = `SyntaxError: Unexpected token 'M', "${MARK} essay" is not valid JSON
    at JSON.parse (<anonymous>)
    at async open (${SITE}/_next/static/chunks/app-1a2b.js:10:2345)
    at Object.${MARK} (${SITE}/guide/${ID}?q=${MARK}:3:4)
    at chrome-extension://${MARK}/content.js:1:2`;
const safari = `open@${SITE}/_next/static/chunks/app-1a2b.js:10:2345\n${MARK}@${SITE}/guide/${ID}:3:4\n@${SITE}/u/${MARK}:5:6`;

test('a browser error is cleaned before it is sent, and still says what broke and where', () => {
  const error = Object.assign(new SyntaxError(`Unexpected token 'M', "${MARK} essay" is not valid JSON`), { stack: chrome });
  const body = errorBody({ message: `Uncaught ${error}`, error, source: `${SITE}/_next/static/chunks/app-1a2b.js?${MARK}`, line: 10 }, '/guide/[id]');
  assert.deepEqual(body, {
    error: 'SyntaxError', message: 'Not valid JSON', page: '/guide/[id]', source: '/_next/static/chunks/app-1a2b.js', line: 10,
    stack: 'at async open (/_next/static/chunks/app-1a2b.js:10:2345)\nat page:3:4\nat extension:1:2',
  });
  assert.equal(cleanFrames(safari), 'at open (/_next/static/chunks/app-1a2b.js:10:2345)\nat page:3:4\nat page:5:6');
  // Rejections can carry anything at all.
  for (const reason of [MARK, new Error(MARK), { message: MARK, stack: MARK }, { [MARK]: ID }, null, undefined, 7]) {
    clean(errorBody({ message: `Unhandled: ${reason?.message || String(reason)}`, error: reason }, ''));
  }
  // Cleaning twice (browser, then server) changes nothing.
  assert.deepEqual(clientErrorLine(body), { kind: 'SyntaxError', message: 'Not valid JSON', page: body.page, source: body.source, line: 10, stack: body.stack, version: '' });
});

test('common errors keep a fixed phrase', () => {
  const said = message => clientErrorLine({ message }).message;
  assert.equal(said("Uncaught TypeError: Cannot read properties of undefined (reading 'title')"), 'Cannot read properties of undefined');
  assert.equal(said('Minified React error #418; visit https://react.dev/errors/418?args[]=' + MARK), 'Minified React error #418');
  assert.equal(said(`${MARK} is not defined`), 'is not defined');
  assert.equal(said('Failed to fetch'), 'The network failed');
  assert.equal(said(`Guide ${MARK} broke`), '(text left out)');
});

test('the route comes from the router, never the address bar', () => {
  assert.equal(currentRoute({ next: { router: { pathname: '/guide/[id]' } } }), '/guide/[id]');
  assert.equal(currentRoute({ document: { getElementById: () => ({ textContent: '{"page":"/u/[username]"}' }) } }), '/u/[username]');
  assert.equal(currentRoute({ document: { getElementById: () => null }, location: { pathname: `/${MARK}` } }), '');
});

test('the server cleans whatever is posted: an old tab, a stranger, or nonsense', async () => {
  const raw = { message: `Unhandled: ${MARK}`, page: `/guide/${ID}?q=${MARK}`, source: `${SITE}/guide/${ID}`, line: MARK, stack: chrome, version: `${MARK} ${MARK}` };
  const line = await logged(clientError, raw);
  clean(line);
  assert.match(line, /^Client error \{"kind":"Error","message":"\(text left out\)","page":"\/guide\/\[id\]","source":"page","line":null,/);
  clean(await logged(clientError, JSON.stringify(raw)));
  const miss = await logged(clientError, { kind: 'cursor-miss', target: `guide.row:${ID}`, page: `/folder/${ID}`, tool: `${MARK} x`, reason: MARK, layout: `${MARK} 1`, version: '1.0' });
  clean(miss);
  assert.match(miss, /^Cursor miss \{"target":"guide\.row:<id>","page":"\/folder\/\[id\]","tool":"","reason":"other"/);
  for (const handler of [clientError, cspReport]) {
    for (const body of [undefined, null, '', `{"broken ${MARK}`, [MARK], { [MARK]: MARK }, { message: { a: MARK }, stack: [MARK], page: [MARK], source: { a: 1 } }, { page: { toString: 1 }, message: { toString: 1 } }, { 'csp-report': { 'document-uri': { toString: 1 } } }, { 'csp-report': MARK }]) {
      clean(await logged(handler, body), JSON.stringify(body));
    }
  }
});

test("a browser's own CSP report is cleaned", async () => {
  const line = await logged(cspReport, JSON.stringify({ 'csp-report': {
    'document-uri': `${SITE}/join/${MARK}?next=${ID}`, referrer: `${SITE}/u/${MARK}`, 'violated-directive': `img-src 'self' ${MARK}`,
    'blocked-uri': `https://user:${MARK}@images.example/${MARK}.png?${ID}`, 'source-file': `${SITE}/guide/${ID}`, 'line-number': 4, 'script-sample': MARK,
  } }));
  clean(line);
  assert.equal(line, 'CSP violation {"directive":"img-src","blocked":"other","page":"/join/[token]","source":"page","line":4}');
  assert.equal(cspLine({ blocked: `https://images.example/${MARK}`, directive: MARK }).blocked, 'https://images.example');
});

function browser(route) {
  const requests = [];
  const listeners = {};
  const document = { addEventListener: (name, listener) => { listeners[name] = listener; }, getElementById: () => null };
  const window = { location: { origin: SITE, href: `${SITE}/guide/${ID}?q=${MARK}` }, next: route ? { router: { pathname: route } } : undefined, setTimeout: run => run(),
    fetch: (url, options) => { requests.push({ url, ...options }); return Promise.resolve(); } };
  vm.runInNewContext(cspWatchScript(), { window, document });
  return { requests, violate: event => listeners.securitypolicyviolation(event) };
}

test('the page script sends a clean CSP report, each once, ten at most', () => {
  const page = browser('/guide/[id]');
  const event = { effectiveDirective: 'img-src', blockedURI: `https://images.example/${MARK}?${ID}`, documentURI: `${SITE}/guide/${ID}`, referrer: `${SITE}/${MARK}`,
    sourceFile: `${SITE}/_next/static/chunks/a.js?${MARK}`, lineNumber: 7, sample: MARK, originalPolicy: MARK };
  page.violate(event);
  page.violate(event);
  assert.equal(page.requests.length, 1);
  const [sent] = page.requests;
  clean(sent);
  assert.equal(sent.referrerPolicy, 'no-referrer');
  assert.deepEqual(JSON.parse(sent.body), { directive: 'img-src', blocked: 'https://images.example', source: '/_next/static/chunks/a.js', line: 7, page: '/guide/[id]' });
  assert.deepEqual(cspLine(JSON.parse(sent.body)), JSON.parse(sent.body), 'the server keeps it as it is');
  for (let line = 0; line < 30; line += 1) page.violate({ ...event, blockedURI: 'inline', sourceFile: `${SITE}/guide/${ID}`, lineNumber: line });
  assert.equal(page.requests.length, 10);
  page.requests.forEach(request => clean(request));
  const early = browser('');
  early.violate({ blockedURI: `data:${MARK}`, effectiveDirective: 'script-src-elem' });
  assert.equal(JSON.parse(early.requests[0].body).page, '');
});

test("the web server's own failure lines name the kind of failure only", async () => {
  assert.equal(errorLabel(Object.assign(new TypeError(MARK), { cause: { code: 'ECONNRESET' } })), 'TypeError code=ECONNRESET');
  assert.equal(errorLabel(Object.assign(new Error(MARK), { status: 429, code: `${MARK} x` })), 'Error status=429');
  assert.equal(errorLabel(MARK), 'Error');
  assert.equal(reasonLabel(`not JSON: ${MARK}`), 'not JSON');
  assert.equal(reasonLabel(`no set can be copied (${MARK}: a path)`), 'no set can be copied');
  // No log call in the server code is handed an error's text or an answer.
  for (const folder of ['../lib/server/', '../pages/api/']) {
    for (const name of await readdir(new URL(folder, import.meta.url), { recursive: true })) {
      if (!/\.m?js$/.test(name)) continue;
      const source = await readFile(new URL(`${folder}${name}`, import.meta.url), 'utf8');
      for (const [call] of source.matchAll(/console\.\w+\(.*/g)) assert.doesNotMatch(call, /\.message\b|\.stack\b|\.slice\(|\.text\b|(?<!\.missing)\.join\(|\|\| error\b|(?<!reasonLabel\(\w+)\.why\b/, `${name}: ${call}`);
    }
  }
});
