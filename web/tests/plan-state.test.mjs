import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { SETTINGS_TABS, cardState, effectiveTier, isUnlimited, planLabel, settingsTabFrom, PLAN_EVENT, announcePlan } from '../lib/planState.mjs';

const trial = { plan: 'pro', tier: 'weapon', on_trial: true, status: 'trialing' };
const paid = { plan: 'pro', tier: 'pro', on_trial: false };
const free = { plan: 'free', tier: 'free', on_trial: false };

test('an active trial counts as the trial plan, not Free', () => {
  assert.equal(effectiveTier(trial), 'weapon');
  assert.equal(effectiveTier(paid), 'pro');
  assert.equal(effectiveTier(free), 'free');
  assert.equal(effectiveTier(null), 'free');
  assert.equal(planLabel(trial), 'Academic Weapon trial');
  assert.equal(planLabel(paid), 'Pro');
  assert.equal(planLabel(free), 'Free');
});

test('plan cards: the current plan and the trial are marked on the right card only', () => {
  assert.equal(cardState(trial, 'weapon'), 'trial');
  assert.equal(cardState(trial, 'free'), '');
  assert.equal(cardState(trial, 'pro'), '');
  assert.equal(cardState(paid, 'pro'), 'current');
  assert.equal(cardState(free, 'free'), 'current');
  assert.equal(cardState(null, 'free'), '', 'nothing is marked before the plan is known');
});

test('unlimited comes from the status the backend sends', () => {
  assert.equal(isUnlimited({ ...free, unlimited: true }), true);
  assert.equal(isUnlimited(free), false);
  assert.equal(isUnlimited(null), false);
});

test('Settings tab from the address: section or tab, old names included', () => {
  assert.equal(settingsTabFrom({ tab: 'billing' }), 'plan');
  assert.equal(settingsTabFrom({ section: 'billing' }), 'plan');
  assert.equal(settingsTabFrom({ section: 'subscription' }), 'plan');
  assert.equal(settingsTabFrom({ tab: 'plan' }), 'plan');
  assert.equal(settingsTabFrom({ tab: 'TUTOR' }), 'tutor');
  assert.equal(settingsTabFrom({ section: 'study' }), 'tutor');
  assert.equal(settingsTabFrom({ tab: 'connectors' }), 'connectors');
  assert.equal(settingsTabFrom({ section: ['plan', 'x'] }), 'plan');
  assert.equal(settingsTabFrom({ tab: 'nonsense' }), 'account');
  assert.equal(settingsTabFrom({}), null);
  for (const key of SETTINGS_TABS) assert.equal(settingsTabFrom({ tab: key }), key);
});

test('announcePlan sends the new status to open screens', () => {
  const seen = [];
  globalThis.window = { dispatchEvent: event => seen.push(event) };
  globalThis.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init.detail; } };
  announcePlan(trial);
  announcePlan(null);
  delete globalThis.window;
  assert.equal(seen.length, 1);
  assert.equal(seen[0].type, PLAN_EVENT);
  assert.equal(seen[0].detail.tier, 'weapon');
});

test('wiring: the upgrade window announces, Settings and Pricing listen, Plan shows a skeleton', async () => {
  const read = file => readFile(new URL('../' + file, import.meta.url), 'utf8');
  const [modal, settings, pricing] = await Promise.all([read('components/UpgradeModal.js'), read('pages/settings.js'), read('pages/pricing.js')]);
  assert.match(modal, /announcePlan\(data\)/);
  assert.match(settings, /addEventListener\(PLAN_EVENT/);
  assert.match(pricing, /addEventListener\(PLAN_EVENT/);
  assert.match(settings, /<PlanSkeleton \/>/);
  assert.doesNotMatch(settings, /SectionLoader height=\{160\}/);
  assert.match(settings, /Unlimited/);
});
