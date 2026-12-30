// A walk of Cordia's cursor that goes straight to a place instead of clicking a step is reported to the server log
// ("Cursor miss"), with the target's id stripped, the route pattern, the tool and the reason, and nothing else.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cursorMissBody } from '../lib/errorReport.js';
import handler from '../pages/api/client-error.js';

test('fix8: the miss report carries the target pattern, route, tool and reason: no ids, no query, no user content', () => {
  const body = cursorMissBody({ target: 'guide.row:a0000000-0000-4000-8000-000000000207', page: '/folder/[id]?tab=guides', tool: 'learn', reason: 'not found', layout: 'shell', title: 'Music 101: Midterm Review', text: 'typed words' });
  assert.deepEqual(body, { kind: 'cursor-miss', target: 'guide.row:<id>', page: '/folder/[id]', tool: 'learn', reason: 'not found', layout: 'shell' });
  assert.equal(cursorMissBody({ target: 'sidebar.library', page: '/progress', tool: 'page', reason: 'covered' }).target, 'sidebar.library', 'a fixed id is sent as it is');
  assert.ok(JSON.stringify(cursorMissBody({ target: 'x'.repeat(500), page: 'p'.repeat(500), tool: 't'.repeat(500), reason: 'r'.repeat(500) })).length < 400, 'clipped');
});

test('fix8: /api/client-error logs a cursor miss as its own "Cursor miss" line, and other errors as before', () => {
  const lines = [];
  const original = console.error;
  console.error = (...args) => lines.push(args);
  try {
    const res = () => { const out = { code: 0, headers: {} }; out.setHeader = (k, v) => { out.headers[k] = v; return out; }; out.status = code => { out.code = code; return out; }; out.end = () => out; return out; };
    const miss = res();
    handler({ method: 'POST', body: { kind: 'cursor-miss', target: 'guide.row:<id>', page: '/folder/[id]', tool: 'learn', reason: 'not found', layout: 'shell', version: 'v1', message: 'ignored', stack: 'ignored' } }, miss);
    assert.equal(miss.code, 204);
    assert.equal(lines[0][0], 'Cursor miss');
    assert.deepEqual(JSON.parse(lines[0][1]), { target: 'guide.row:<id>', page: '/folder/[id]', tool: 'learn', reason: 'not found', layout: 'shell', version: 'v1' });
    const error = res();
    handler({ method: 'POST', body: { message: 'boom', page: '/x?y=1', source: 's', line: 3, stack: 'st', version: 'v1' } }, error);
    assert.equal(lines[1][0], 'Client error');
    assert.deepEqual(JSON.parse(lines[1][1]), { kind: 'Error', message: '(text left out)', page: 'other', source: 'page', line: 3, stack: '', version: 'v1' });
    const get = res();
    handler({ method: 'GET' }, get);
    assert.equal(get.code, 405);
  } finally { console.error = original; }
});
