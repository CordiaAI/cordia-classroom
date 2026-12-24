// Browser checks never reach the live database or backend (tests/qa/no-live.cjs). They once sent the live Supabase
// project about 40,000 refused requests a day.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const TESTS = new URL('../../tests/', import.meta.url);
const NO_LIVE = fileURLToPath(new URL('qa/no-live.cjs', TESTS));
const { blockLive, answer, LIVE } = createRequire(import.meta.url)(NO_LIVE);
const DB = 'https://xoolkofwihjasrvjpbrs.supabase.co';

// Files that open a browser on their own terms: no page of the app, or everything already answered.
const OWN = {
  'extension-capture.test.cjs': 'the capture script on pages written in the test',
  'extension-capture-matrix.test.cjs': 'the capture script on a local fixture server, its upload replaced',
  'extension-load.test.cjs': 'the packaged extension, signed out',
  'extension-look-sync.test.cjs': 'answers its own hosts',
  'print-quiz-smoke.cjs': 'answers every address but its own site',
  'oauth/consent_e2e.mjs': 'a local Supabase stack',
  'qa/extension-panel-shots.cjs': 'answers the whole live host',
  'qa/extension-install-shot.cjs': 'answers the whole live host',
};

test('the stand-in answers database calls with an empty database, and nothing else', () => {
  assert.deepEqual(answer('GET', `${DB}/rest/v1/study_days?select=*`).json, []);
  assert.equal(answer('POST', `${DB}/rest/v1/rpc/set_my_timezone`).json, null);
  assert.equal(answer('POST', `${DB}/rest/v1/study_days`).status, 201);
  for (const url of [`${DB}/auth/v1/user`, `${DB}/storage/v1/object/x`, 'https://autostudy-ai.fly.dev/rest/v1/x']) {
    assert.equal(answer('GET', url), null, url);
    assert.match(url, LIVE);
  }
  for (const url of ['http://localhost:8000/rest/v1/x', 'https://supabase.co.example.com/rest/v1/x']) assert.doesNotMatch(url, LIVE);
});

test('a database call is answered and never sent on', async () => {
  let handler;
  await blockLive({ route: async (_match, fn) => { handler = fn; } });
  const seen = [];
  await handler({ request: () => ({ method: () => 'GET', url: () => `${DB}/rest/v1/study_days` }), fulfill: reply => seen.push(reply.status), abort: () => seen.push('stopped') });
  assert.deepEqual(seen, [200]);
});

test('a call nothing answers is stopped and fails the run, even when the check itself passes', () => {
  const script = `const { blockLive } = require(${JSON.stringify(NO_LIVE)});
    blockLive({ route: async (_match, fn) => fn({ request: () => ({ method: () => 'GET', url: () => '${DB}/auth/v1/user' }), fulfill: () => {}, abort: () => console.log('stopped') }) }).then(() => process.exit(0));`;
  assert.throws(() => execFileSync(process.execPath, ['-e', script], { stdio: 'pipe' }), error => {
    assert.equal(error.status, 1);
    assert.match(String(error.stdout), /stopped/);
    assert.match(String(error.stderr), /FAIL live server: GET https:\/\/xoolk\w+\.supabase\.co\/auth\/v1\/user/);
    return true;
  });
});

test('every script that opens a browser blocks the live servers', async () => {
  for (const mock of ['qa/mock-api.cjs', 'e2e/mock-api.cjs']) {
    assert.match(await readFile(new URL(mock, TESTS), 'utf8'), /async function install\(context, state\) \{\n\s+await blockLive\(context\);/, `${mock} blocks first, so its own routes win`);
  }
  const files = (await readdir(TESTS, { recursive: true })).map(name => name.replaceAll('\\', '/')).filter(name => /\.[cm]?js$/.test(name));
  const open = [];
  for (const name of files) {
    if (OWN[name]) continue;
    const source = await readFile(new URL(name, TESTS), 'utf8');
    const contexts = source.match(/\bnewContext\(|\b(?:browser|b)\.newPage\(|launchPersistentContext\(/g)?.length || 0;
    const blocked = source.match(/\binstall\(|\bblockLive\(/g)?.length || 0;
    if (contexts > blocked) open.push(`${name}: ${contexts} browser contexts, ${blocked} blocked`);
  }
  assert.deepEqual(open, [], 'call install() from qa/mock-api.cjs or blockLive() from qa/no-live.cjs on each one');
});
