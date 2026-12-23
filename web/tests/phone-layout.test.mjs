// Phones (under 768px): styles/phone.css, and where a phone's Tutor button and chats go.
// Browser checks: tests/qa/chats-check.cjs, chat-scope-check.cjs (WIDTH=390), send-queue-check.cjs, cursor-check.cjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(fileURLToPath(import.meta.url), '..', '..');
const read = file => readFileSync(join(web, file), 'utf8');
const phone = read('styles/phone.css');

test('phone.css loads last and never touches a wider screen', () => {
  const styles = [...read('pages/_app.js').matchAll(/import '\.\.\/styles\/([\w-]+\.css)'/g)].map(match => match[1]);
  assert.equal(styles.at(-1), 'phone.css');
  const outside = phone.replace(/\/\*[\s\S]*?\*\//g, '').split(/^\}/m).map(block => block.trim()).filter(Boolean);
  for (const block of outside) assert.match(block, /^@media \(max-width: 767px\)/, block.slice(0, 80));
});

test('the bars and menus keep their frost at Clear glass, and are solid when transparency is reduced', () => {
  for (const surface of ['.c-topbar, .c-tabbar', '.c-menu, .c-search-results']) {
    const rules = [...phone.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(rule => rule[1].includes(surface));
    assert.ok(rules.some(rule => /[^-]backdrop-filter: blur\(28px\)/.test(rule[2])), `${surface} frost`);
    assert.ok(rules.some(rule => /background: var\(--lg-menu\)/.test(rule[2])), `${surface} solid fallback`);
  }
});

test('the chat page serves phones: only the switch turned off sends a chat to the Tutor page', () => {
  const home = read('pages/home.js');
  assert.doesNotMatch(home, /shellActive\(/);
  assert.match(home, /phone=\{shell === false\}/);
  assert.match(home, /aria-label="Recent chats"|label="Recent chats"/);
});

test('every way to the full Tutor on a phone goes to the chat page, not /tutor', () => {
  for (const file of ['components/TutorBubble.js', 'components/TutorDrawer.js', 'pages/learn/[guideId].js']) {
    assert.match(read(file), /shellOnPhone\(\)/, file);
    assert.match(read(file), /phoneTutorHref\(/, file);
  }
  assert.match(read('lib/chats.js'), /peekKeptTutorChat\(getUserId\(\)\)/);
});
