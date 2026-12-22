// The AI limit notice (components/AiBudgetNotice.js, lib/aiBudgetNotice.mjs): what it says at the cap and when paused,
// who is offered a bigger plan, and that it never covers a study screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { budgetNotice } from '../lib/aiBudgetNotice.mjs';

const status = extra => ({ tier: 'pro', ai_budget: 'saver', resets_at: '2027-01-01T00:00:00+00:00', ...extra });

test('nothing under the cap, for unlimited accounts, or when the API does not say', () => {
  for (const mode of ['full', undefined, 'other']) assert.equal(budgetNotice(status({ ai_budget: mode })), null);
  assert.equal(budgetNotice(null), null);
});

test('it says when the limit resets, and no money', () => {
  for (const mode of ['saver', 'stop']) {
    const notice = budgetNotice(status({ ai_budget: mode }));
    assert.equal(notice.title, "You've hit this month's AI limit. It resets Jan 1.");
    assert.doesNotMatch(notice.title + notice.body, /\$|dollar/i);
  }
  assert.notEqual(budgetNotice(status({ ai_budget: 'stop' })).body, budgetNotice(status()).body);
});

test('the next plan up is offered, and nothing on Academic Weapon', () => {
  const upgrade = extra => budgetNotice(status(extra)).upgrade;
  assert.equal(upgrade({ tier: 'free' }), 'pro');
  assert.equal(upgrade({ tier: 'pro' }), 'weapon');
  assert.equal(upgrade({ tier: 'weapon', on_trial: true }), 'weapon');
  assert.equal(upgrade({ tier: 'weapon' }), null);
});

test('once closed it comes back only when paused, on a new plan, or in a new month', () => {
  const key = extra => budgetNotice(status(extra)).key;
  assert.equal(key(), key());
  for (const change of [{ ai_budget: 'stop' }, { tier: 'weapon' }, { resets_at: '2027-02-01T00:00:00+00:00' }]) assert.notEqual(key(), key(change));
});

test('study screens stay clear, and the notice is the shared glass', () => {
  const read = file => readFileSync(new URL(`../components/${file}`, import.meta.url), 'utf8');
  assert.match(read('Layout.js'), /<AiBudgetNotice quiet=\{focus\} \/>/);
  const notice = read('AiBudgetNotice.js');
  assert.match(notice, /className="c-tip ai-limit"/);
  assert.doesNotMatch(notice, /background|underline|#fff/i);
});
