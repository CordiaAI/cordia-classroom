// "I have permission to record this lecture": every account ticks it actively; nothing is shared between accounts or
// kept under a made-up 'anon' account; Continue stays disabled until it is ticked.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { consentKey, dropSharedConsent, hasConsent, saveConsent } from '../lib/recordConsent.mjs';

const memory = () => {
  const map = new Map();
  return { getItem: key => (map.has(key) ? map.get(key) : null), setItem: (key, value) => map.set(key, String(value)), removeItem: key => map.delete(key), map };
};

test('a brand-new account has no consent, even after another account (or nobody) ticked the box', () => {
  const storage = memory();
  const write = (key, value) => storage.setItem(key, value);
  assert.equal(saveConsent(write, 'user-a'), true);
  assert.equal(hasConsent(storage, 'user-a'), true);
  assert.equal(hasConsent(storage, 'user-b'), false, 'another account does not inherit it');
  assert.equal(saveConsent(write, ''), false, 'with no account id nothing is saved');
  assert.equal(hasConsent(storage, ''), false, 'with no account id nothing counts');
  assert.equal(storage.map.has('cordiaRecordConsent:anon'), false);
});

test('a shared anon answer from an earlier version counts for no one and is removed', () => {
  const storage = memory();
  storage.setItem('cordiaRecordConsent:anon', '1');
  assert.equal(hasConsent(storage, ''), false);
  assert.equal(hasConsent(storage, 'user-new'), false);
  dropSharedConsent(storage);
  assert.equal(storage.map.size, 0);
  assert.equal(consentKey(''), '');
});

test('the consent screen starts unticked, resets each time it is shown, and Continue needs the tick', () => {
  const source = readFileSync(new URL('../components/LectureRecorder.js', import.meta.url), 'utf8');
  assert.match(source, /const \[consentChecked, setConsentChecked\] = useState\(false\);/, 'the consent box starts unticked');
  assert.match(source, /if \(phase === 'consent'\) setConsentChecked\(false\)/, 'cleared whenever the consent screen is entered');
  assert.match(source, /onStudentReset\(\(\) => setConsentChecked\(false\)\)/, 'cleared at sign-out and account change');
  assert.match(source, /disabled=\{!consentChecked\}/, 'Continue is disabled until ticked');
  assert.match(source, /if \(!consentChecked\) return; saveConsent\(\); begin\(true\)/);
  assert.doesNotMatch(source, /\|\| 'anon'/, 'no shared anon key');
});
