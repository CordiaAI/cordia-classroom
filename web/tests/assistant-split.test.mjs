// Cordia Assistant as its own app: one origin setting, /assistant/* still forwarded, the plan screens say who has it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { DEFAULT_ASSISTANT_ORIGIN, assistantAppUrl, assistantOrigin, assistantProxyTarget, cleanOrigin } from '../lib/assistantOrigin.mjs';

const require = createRequire(import.meta.url);
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

async function rewrites(env) {
  const saved = { ...process.env };
  delete process.env.ASSISTANT_URL; delete process.env.ASSISTANT_ORIGIN;
  Object.assign(process.env, env);
  try {
    delete require.cache[require.resolve('../next.config.js')];
    return (await require('../next.config.js').rewrites()).find(rule => rule.source === '/assistant/:path*') || null;
  } finally {
    process.env = saved;
  }
}

test('the origin is one setting, https only, defaulting to assistant.cordiaai.io', () => {
  assert.equal(DEFAULT_ASSISTANT_ORIGIN, 'https://assistant.cordiaai.io');
  assert.equal(assistantOrigin({}), DEFAULT_ASSISTANT_ORIGIN);
  assert.equal(assistantOrigin({ ASSISTANT_ORIGIN: 'https://Assistant.example.test/' }), 'https://assistant.example.test');
  for (const bad of ['http://assistant.example.test', 'https://a.test/path', 'javascript:alert(1)', 'https://a.test"x', '']) {
    assert.equal(cleanOrigin(bad), null, bad);
  }
  assert.equal(assistantOrigin({ ASSISTANT_ORIGIN: 'http://insecure.test' }), DEFAULT_ASSISTANT_ORIGIN);
  assert.equal(assistantAppUrl('/upgrade', 'https://a.test'), 'https://a.test/upgrade');
  assert.equal(assistantAppUrl('', 'https://a.test'), 'https://a.test');
});

test('classroom.cordiaai.io/assistant keeps forwarding: ASSISTANT_URL while set, else ASSISTANT_ORIGIN', async () => {
  assert.equal(assistantProxyTarget({}), null);
  assert.equal(assistantProxyTarget({ ASSISTANT_URL: 'https://cordia-assistant.vercel.app/', ASSISTANT_ORIGIN: 'https://assistant.cordiaai.io' }), 'https://cordia-assistant.vercel.app');
  assert.equal(assistantProxyTarget({ ASSISTANT_ORIGIN: 'https://assistant.cordiaai.io' }), 'https://assistant.cordiaai.io');
  assert.equal(assistantProxyTarget({ ASSISTANT_ORIGIN: 'https://classroom.cordiaai.io' }), null); // would loop
  assert.equal(await rewrites({}), null);
  assert.deepEqual(await rewrites({ ASSISTANT_URL: 'https://old.vercel.app' }), { source: '/assistant/:path*', destination: 'https://old.vercel.app/assistant/:path*' });
  assert.deepEqual(await rewrites({ ASSISTANT_ORIGIN: 'https://assistant.cordiaai.io' }), { source: '/assistant/:path*', destination: 'https://assistant.cordiaai.io/assistant/:path*' });
  // Calls from Classroom stay same-origin, with the student's token.
  assert.match(read('lib/assistant.js'), /const BASE = '\/assistant\/api'/);
});

test('the browser gets the origin from the build, read by its literal name', async () => {
  const config = read('next.config.js');
  assert.match(config, /NEXT_PUBLIC_ASSISTANT_ORIGIN: assistantOrigin\(\)/);
  assert.match(read('lib/assistantOrigin.mjs'), /process\.env\.NEXT_PUBLIC_ASSISTANT_ORIGIN/);
  const saved = { ...process.env };
  delete process.env.ASSISTANT_ORIGIN;
  try {
    delete require.cache[require.resolve('../next.config.js')];
    const resolved = await require('../next.config.js')('phase-test');
    assert.equal(resolved.env.NEXT_PUBLIC_ASSISTANT_ORIGIN, DEFAULT_ASSISTANT_ORIGIN);
  } finally {
    process.env = saved;
  }
});

test('plan lines: Academic Weapon includes it, an add-on turns it on, others get the offer', async () => {
  const { ASSISTANT_OFFER, TIERS, assistantPlanLine } = await import('../lib/plans.js');
  assert.ok(TIERS.weapon.benefits.includes('Cordia Assistant included'));
  assert.ok(!TIERS.pro.benefits.some(item => /Assistant/.test(item)));
  assert.deepEqual(assistantPlanLine({ tier: 'weapon', assistant: { included: true, via: 'plan' } }), { kind: 'included', text: 'Cordia Assistant included' });
  assert.equal(assistantPlanLine({ tier: 'weapon' }).kind, 'included'); // before the backend sends `assistant`
  assert.deepEqual(assistantPlanLine({ tier: 'pro', assistant: { included: true, via: 'addon' } }), { kind: 'addon', text: ASSISTANT_OFFER.addonActive });
  // Checkout switch OFF (the default): other plans are offered nothing; included and add-on lines still show.
  assert.equal(ASSISTANT_OFFER.checkout.enabled, false);
  for (const tier of ['free', 'pro']) {
    assert.deepEqual(assistantPlanLine({ tier, assistant: { included: false, via: null } }), { kind: 'none', text: '' });
  }
  assert.equal(assistantPlanLine({ tier: 'free' }).kind, 'none');
  // Checkout switch ON: the $9.99 offer.
  const selling = { ...ASSISTANT_OFFER, checkout: { enabled: true } };
  for (const tier of ['free', 'pro']) {
    assert.deepEqual(assistantPlanLine({ tier, assistant: { included: false, via: null } }, selling), { kind: 'offer', text: 'Add Cordia Assistant - $9.99/mo, 7-day free trial' });
  }
  assert.equal(assistantPlanLine({ tier: 'weapon' }, selling).kind, 'included');
  assert.match(read('lib/plans.js'), /checkout: \{ enabled: process\.env\.NEXT_PUBLIC_ASSISTANT_CHECKOUT === 'on' \}/);
  assert.equal(ASSISTANT_OFFER.upgradePath, '/upgrade');
  // The member price is wording plus a switch, off until it is turned on.
  assert.equal(ASSISTANT_OFFER.memberDiscount.enabled, false);
  const discounted = { ...selling, memberDiscount: { ...ASSISTANT_OFFER.memberDiscount, enabled: true } };
  assert.equal(assistantPlanLine({ tier: 'free' }, discounted).text, ASSISTANT_OFFER.memberDiscount.addon);
  assert.match(read('lib/plans.js'), /enabled: process\.env\.NEXT_PUBLIC_ASSISTANT_MEMBER_DISCOUNT === 'on'/);
});

test('Settings › Plan shows the Assistant row; the Assistant page opens the app; links leave in their own tab', () => {
  const settings = read('pages/settings.js');
  assert.match(settings, /<AssistantPlanCard status=\{status\} \/>/);
  const card = read('components/assistant/AssistantPlanCard.js');
  assert.match(card, /if \(line\.kind === 'none'\) return null;/);
  // The Assistant settings' add-on link is behind the same switch.
  assert.match(read('components/assistant/AssistantSettings.js'), /ASSISTANT_OFFER\.checkout\.enabled && <a [^>]*assistantAppUrl\(ASSISTANT_OFFER\.upgradePath\)/);
  assert.match(card, /assistantAppUrl\(ASSISTANT_OFFER\.upgradePath\)/);
  assert.match(card, /assistantAppUrl\(\)/);
  const page = read('pages/assistant.js');
  assert.match(page, /\{ASSISTANT_OFFER\.open\}/);
  for (const file of [card, page, read('components/assistant/AssistantSettings.js')]) {
    for (const link of file.match(/<a className="c-btn[^>]*>/g) || []) {
      if (/assistantAppUrl/.test(link)) assert.match(link, /target="_blank" rel="noopener noreferrer"/);
    }
  }
  // Every current Assistant setting stays.
  const settingsTabs = read('components/assistant/AssistantSettings.js');
  for (const tab of ["key: 'uses'", "key: 'personality'", "key: 'schedule'", "key: 'data'"]) assert.ok(settingsTabs.includes(tab), tab);
});
