// "Show my first name" belongs with the profile and privacy choices, not under Connectors.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(fileURLToPath(import.meta.url), '..', '..');
const read = file => readFileSync(join(web, file), 'utf8');

test('Profile and privacy shows the sharing switch', () => {
  assert.match(read('pages/settings/privacy.js'), /import SharingSettings from '..\/..\/components\/SharingSettings'/);
  assert.match(read('pages/settings/privacy.js'), /<SharingSettings \/>/);
});

test('Settings > Connectors no longer shows it', () => {
  assert.doesNotMatch(read('pages/settings.js'), /SharingSettings/);
});
