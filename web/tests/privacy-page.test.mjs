// The privacy page names every outside service the code sends data to, and says what deletion and the download cover.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(fileURLToPath(import.meta.url), '..', '..', '..');
const page = readFileSync(join(repo, 'web/pages/privacy.js'), 'utf8');

// An address the code calls -> the name the page must use for it.
const SERVICES = {
  'api.anthropic.com': 'Anthropic',
  'api.groq.com': 'Groq',
  'api.openai.com': 'OpenAI',
  'api.napkin.ai': 'Napkin',
  'api.elevenlabs.io': 'ElevenLabs',
  'backend.composio.dev': 'Composio',
  'api.stripe.com': 'Stripe',
};

function sources(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next' || name === '__pycache__') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.(py|mjs|js)$/.test(name)) out.push(path);
  }
  return out;
}

test('every outside service the code calls is named on the privacy page', () => {
  const code = [...sources(join(repo, 'backend', 'services')), ...sources(join(repo, 'backend', 'routers')),
    ...sources(join(repo, 'web', 'lib', 'server')), ...sources(join(repo, 'web', 'pages', 'api'))]
    .map(file => readFileSync(file, 'utf8')).join('\n');
  for (const [host, name] of Object.entries(SERVICES)) {
    if (host === 'api.stripe.com' || code.includes(host)) assert.ok(page.includes(name), `${name} (${host}) is not on the privacy page`);
  }
});

test('the page names the other processors that hold data', () => {
  for (const name of ['Supabase', 'Fly.io', 'Vercel', 'Axiom', 'Stripe', 'Google', 'Instructure', 'ElevenLabs']) {
    assert.ok(page.includes(name), name);
  }
});

test('the page says mail is read, and what deletion and the download cover', () => {
  assert.match(page, /Watch for date changes/);
  assert.match(page, /last two days of mail/);
  assert.match(page, /disconnect every app you connected/);
  assert.match(page, /delete your Stripe customer/);
  assert.match(page, /feedback and its screenshots/);
  assert.match(page, /a link to each file you stored/);
  assert.match(page, /who has the address can open/);
});
