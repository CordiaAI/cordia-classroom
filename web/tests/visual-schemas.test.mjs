// Every JSON schema the web sends as structured output stays well inside Anthropic's compile limits. A real call refused
// "Schema is too complex" (12-23: the add call had 23 optional fields, under the documented 24), so the budget here is
// far below the documented one: few optional fields, no unions, shallow nesting, only keywords the API compiles.
// Documented (Claude 5.5 and earlier): at most 24 optional and 16 union fields across a request's schemas, every object
// additionalProperties false, no numeric or length constraints.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ADD_SCHEMA, REPAIR_SCHEMA, partsJson } from '../lib/server/claudeVisual.mjs';
import { aiChat } from '../lib/server/aiChat.mjs';

const SCHEMAS = { ADD_SCHEMA, REPAIR_SCHEMA };
const ALLOWED = new Set(['type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'description']);

function measure(schema) {
  const found = { optional: 0, unions: 0, depth: 0, problems: [] };
  const walk = (node, objects) => {
    for (const key of Object.keys(node)) if (!ALLOWED.has(key)) found.problems.push(`keyword ${key}`);
    if (Array.isArray(node.type) || node.anyOf || node.oneOf) found.unions += 1;
    if (node.type === 'object') {
      if (node.additionalProperties !== false) found.problems.push('an object without additionalProperties false');
      found.depth = Math.max(found.depth, objects + 1);
      const required = new Set(node.required || []);
      for (const [name, child] of Object.entries(node.properties || {})) {
        if (!required.has(name)) found.optional += 1;
        walk(child, objects + 1);
      }
    }
    if (node.items) walk(node.items, objects);
  };
  walk(schema, 0);
  return found;
}

for (const [name, schema] of Object.entries(SCHEMAS)) {
  test(`${name} is far inside the structured output limits`, () => {
    const found = measure(schema);
    assert.deepEqual(found.problems, []);
    assert.ok(found.optional <= 24 && found.unions <= 16, 'the documented limits');
    assert.ok(found.optional <= 4, `${found.optional} optional fields: make them required (each roughly doubles the grammar)`);
    assert.equal(found.unions, 0, 'no unions or type arrays');
    assert.ok(found.depth <= 3, `objects nested ${found.depth} deep`);
  });
}

test('the add call writes flat parts; its JSON is read even after working written first', () => {
  const flat = '{"parts": [{"shape": "sphere", "label": "Africa", "color": "green", "opacity": 1, "position": [0, 0, 0], "size": [7.56], "rotation": [80, 20, 0], "cap": 18, "points": [], "at": []}]}';
  assert.equal(partsJson(flat).parts[0].label, 'Africa');
  assert.equal(partsJson(`I'll place Africa first.\n${flat}`).parts.length, 1);
  assert.equal(partsJson('no json'), null);
});

const reply = text => new Response(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'x', stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } }), { headers: { 'content-type': 'application/json' } });
const refused = message => new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message } }), { status: 400, headers: { 'content-type': 'application/json' } });

test('a schema the API refuses never means no answer: the call runs once more without it', async () => {
  const bodies = [];
  const fetchImpl = async (_url, init) => { const body = JSON.parse(init.body); bodies.push(body); return body.output_config.format ? refused('Schema is too complex for compilation.') : reply('{"parts": []}'); };
  const made = await aiChat({ name: 'anthropic', key: 'sk-ant-test', chatModel: 'claude-sonnet-5-5' }, { system: 'You add the parts', user: 'x', maxTokens: 100, json: true, schema: ADD_SCHEMA, timeoutMs: 20000, retries: 0, fetchImpl });
  assert.equal(made.text, '{"parts": []}');
  assert.equal(bodies.length, 2);
  assert.ok(bodies[0].output_config.format && !bodies[1].output_config.format);
  // Any other refusal is not retried.
  const other = [];
  const none = await aiChat({ name: 'anthropic', key: 'sk-ant-test', chatModel: 'claude-sonnet-5-5' }, { system: 's', user: 'x', maxTokens: 100, json: true, schema: ADD_SCHEMA, timeoutMs: 20000, retries: 0, fetchImpl: async (_url, init) => { other.push(init); return refused('max_tokens too large'); } });
  assert.equal(none, null);
  assert.equal(other.length, 1);
});

test('patches given with more places stay on their body, each turned to face its place', async () => {
  const { addMissingParts } = await import('../lib/server/claudeVisual.mjs');
  const parts = addMissingParts('{"parts": [{"shape": "sphere", "label": "Maria", "color": "grey", "opacity": 1, "position": [0, 0, 0], "size": [2.02], "rotation": [0, 0, 0], "cap": 20, "points": [], "at": [[2, 0, 0], [0, 0, 2]]}]}');
  assert.equal(parts.length, 3);
  assert.ok(parts.every(part => part.position.every(value => value === 0) && part.cap === 20), 'all centred on the body');
  assert.notDeepEqual(parts[1].rotation, parts[2].rotation);
  assert.equal(parts[0].label, 'Maria');
  assert.ok(!parts[1].label && !parts[2].label);
});

test('the add call can only name colours the page draws', () => {
  assert.deepEqual(ADD_SCHEMA.properties.parts.items.properties.color.enum.includes('grey'), true);
  assert.equal(ADD_SCHEMA.properties.parts.items.properties.color.enum.includes('dark grey'), false);
});
