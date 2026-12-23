// The Canvas token reminder is a toast in the app's one toast slot, not a pop-up of its own at a fixed top offset.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = readFileSync(join(fileURLToPath(import.meta.url), '..', '..', 'components/CanvasReminder.js'), 'utf8');

test('it speaks through toasts.say', () => {
  assert.match(source, /import \{ toasts \} from '..\/lib\/toasts'/);
  assert.match(source, /toasts\.say\('Canvas needs to be reconnected/);
  assert.match(source, /toasts\.say\(`/);
});

test('it draws nothing and sets no position of its own', () => {
  assert.match(source, /return null;/);
  assert.doesNotMatch(source, /c-tip|top: 80px|style jsx/);
});
