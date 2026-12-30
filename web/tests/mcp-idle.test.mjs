// Idle, active and failing connections on /mcp, over real HTTP through the pages/api adapter. A client may open a
// subscriptions/listen stream to hear about tool changes; Cordia never sends any, so that stream must end by itself
// instead of waiting for Vercel's time limit. Slow calls must still finish, and real failures must still be logged.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { OAuthError, OAuthErrorCode } from '@modelcontextprotocol/server';
import { mcpConfig } from '../lib/mcp/config.mjs';
import { createMcpEndpoint } from '../lib/mcp/endpoint.mjs';
import { webHandler } from '../lib/server/webRequest.mjs';

const VERSION = '2026-07-28';
const USER = '11111111-1111-4111-8111-111111111111';

async function serve(t, handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}

// The endpoint with a stand-in database. `database` answers each Supabase request; `check` stands for the grant check.
async function start(t, { database = (req, res) => res.end('[]'), check = () => {} } = {}) {
  const supabaseUrl = await serve(t, (req, res) => { req.resume(); res.setHeader('content-type', 'application/json'); database(req, res); });
  const config = { ...mcpConfig({}), supabaseUrl };
  const verifier = {
    async verifyAccessToken(token) {
      if (token !== 'good') throw new OAuthError(OAuthErrorCode.InvalidToken, 'The access token is invalid or expired.');
      check();
      return { token, clientId: 'app', scopes: [], expiresAt: Date.now() / 1000 + 3600, resource: new URL(config.audience), extra: { userId: USER } };
    },
  };
  const route = webHandler(createMcpEndpoint(config, { verifier }));
  const state = { open: 0 };
  const url = await serve(t, (req, res) => { state.open += 1; route(req, res).finally(() => { state.open -= 1; }); });
  const send = async (method, params = {}, { token = 'good', modern = true, timeout = 5000 } = {}) => {
    const meta = { 'io.modelcontextprotocol/protocolVersion': VERSION, 'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' }, 'io.modelcontextprotocol/clientCapabilities': {} };
    const response = await fetch(`${url}/mcp`, {
      method: 'POST',
      signal: AbortSignal.timeout(timeout),
      headers: {
        authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream',
        'mcp-protocol-version': modern ? VERSION : '2025-06-18',
        ...(modern ? { 'mcp-method': method, ...(params.name ? { 'mcp-name': params.name } : {}) } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: modern ? { ...params, _meta: meta } : params }),
    });
    const text = await response.text();
    const lines = text.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5));
    return { status: response.status, messages: (lines.length ? lines : [text]).map(line => JSON.parse(line)) };
  };
  return { send, state };
}

// What the server logged as an error while the test ran.
function errorsLogged(t) {
  const lines = [];
  t.mock.method(console, 'error', (...args) => { lines.push(args.join(' ')); });
  return lines;
}

const listen = { notifications: { toolsListChanged: true, promptsListChanged: true, resourcesListChanged: true } };

test('Cordia does not promise tool or prompt change messages, in either protocol era', async t => {
  const { send } = await start(t);
  const modern = await send('server/discover');
  const legacy = await send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } }, { modern: false });
  for (const { messages } of [modern, legacy]) {
    assert.deepEqual(messages[0].result.capabilities, { tools: { listChanged: false }, prompts: { listChanged: false } });
  }
  assert.equal((await send('tools/list')).messages[0].result.tools.length, 12);
  assert.ok((await send('prompts/list')).messages[0].result.prompts.length > 0);
});

test('idle: a listen stream ends by itself, with the result that marks a clean end', async t => {
  const errors = errorsLogged(t);
  const { send, state } = await start(t);
  const { status, messages } = await send('subscriptions/listen', listen);
  assert.equal(status, 200);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].method, 'notifications/subscriptions/acknowledged');
  assert.deepEqual(messages[0].params.notifications, {});
  assert.equal(messages[1].id, 1);
  assert.equal(messages[1].result.resultType, 'complete');
  assert.equal(state.open, 0);
  assert.deepEqual(errors, []);
});

test('a listen stream still needs a valid token, and a refused one is not logged as a failure', async t => {
  const errors = errorsLogged(t);
  const { send } = await start(t);
  assert.equal((await send('subscriptions/listen', listen, { token: 'bad' })).status, 401);
  assert.deepEqual(errors, []);
});

test('active: a slow tool call runs to the end, beside a listen stream that has ended', async t => {
  const { send } = await start(t, { database: (req, res) => setTimeout(() => res.end('[]'), req.url.includes('study_guides') ? 1500 : 0) });
  const started = Date.now();
  const [call, idle] = await Promise.all([
    send('tools/call', { name: 'list_study_sets', arguments: {} }, { timeout: 10000 }),
    send('subscriptions/listen', listen).then(() => Date.now() - started),
  ]);
  assert.ok(Date.now() - started >= 1500);
  assert.ok(idle < 1400);
  assert.notEqual(call.messages.at(-1).result.isError, true);
});

test('failing: a database error reaches the client as a tool error, and the log names the tool only', async t => {
  const errors = errorsLogged(t);
  const { send } = await start(t, { database: (req, res) => { res.statusCode = 400; res.end('{"message":"private detail"}'); } });
  const { messages } = await send('tools/call', { name: 'list_study_sets', arguments: {} });
  assert.equal(messages.at(-1).result.isError, true);
  assert.doesNotMatch(JSON.stringify(messages), /private detail/);
  assert.deepEqual(errors, ['[mcp] tool failed list_study_sets unavailable']);
});

test('failing: when the connection check is down, the client gets a 5xx and the log says so', async t => {
  const errors = errorsLogged(t);
  const { send } = await start(t, { check: () => { throw new OAuthError(OAuthErrorCode.ServerError, 'private detail'); } });
  const { status } = await send('tools/list');
  assert.ok(status >= 500);
  assert.deepEqual(errors, [`[mcp] request failed ${status}`]);
});

test('failing: a crash in a route is answered with a 500 and logged by its class only', async t => {
  const errors = errorsLogged(t);
  const url = await serve(t, webHandler(() => { throw new TypeError('private detail'); }));
  const response = await fetch(url);
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: 'Server error' });
  assert.deepEqual(errors, ['[web-handler] request failed TypeError']);
});

test('a body over the size limit gets a 413 and is not logged as a failure', async t => {
  const errors = errorsLogged(t);
  const url = await serve(t, webHandler(() => Response.json({})));
  const response = await fetch(url, { method: 'POST', body: 'x'.repeat(4 * 1024 * 1024 + 1) });
  assert.equal(response.status, 413);
  assert.deepEqual(errors, []);
});
