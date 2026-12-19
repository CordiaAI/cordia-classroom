// EXT-LOOK: the side panel draws the website's own look. Its copy of the tokens, the look rules and the fonts must
// match web/ (scripts/sync-extension-look.mjs), and its own stylesheet follows docs/GLASS.md: no colour literals
// (every colour is a token), no stroked borders and no underlines.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const read = file => readFileSync(path.join(__dirname, '..', file), 'utf8');
const css = read('extension/styles.css').replace(/\/\*[\s\S]*?\*\//g, '');
const html = read('extension/popup.html');

test("the extension's copy of the look matches the website", async () => {
  const { staleFiles } = await import('../scripts/sync-extension-look.mjs');
  assert.deepEqual(staleFiles(), [], 'run: node scripts/sync-extension-look.mjs');
});

test('the panel loads the tokens, then its styles, then paints the look before first paint', () => {
  const tokens = html.indexOf('href="look/tokens.css"');
  const styles = html.indexOf('href="styles.css"');
  const boot = html.indexOf('src="look-boot.js"');
  assert.ok(tokens > 0 && styles > tokens && boot > styles, 'tokens.css, styles.css, look-boot.js in that order');
  assert.ok(boot < html.indexOf('</head>'), 'look-boot.js runs in <head>');
  const lookBoot = read('extension/look-boot.js');
  assert.match(lookBoot, /user && c\.u === user\) apply\(c\)/, "the kept look is drawn only for the signed-in account");
  assert.match(lookBoot, /else if \(c\) chrome\.storage\.local\.remove\('panelLook'\)/, 'anyone else: it is removed');
  assert.match(read('extension/styles.css'), /html\[data-look-wait\] body \{ visibility: hidden; \}/, 'hidden until checked');
  assert.match(html, /<script type="module" src="panel-look.js"><\/script>/);
});

test('styles.css takes every colour from the tokens', () => {
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, 'hex colour');
  assert.doesNotMatch(css, /\b(rgb|hsl)a?\(\s*\d/, 'rgb()/hsl() literal (rgba(var(--…)) is fine)');
});

test('no stroked borders and no underlines (GLASS.md 1.3, 7)', () => {
  assert.doesNotMatch(css, /border:\s*(?!0[;\s}])[^;]*\b(solid|dashed|dotted)\b/);
  assert.doesNotMatch(css, /border(-[a-z]+)?-color:/);
  assert.doesNotMatch(css, /text-decoration:\s*underline/);
});

test('the website tells the extension when its look changes, and the bridge copies it for the signed-in account only', () => {
  const theme = read('web/lib/theme.js');
  assert.match(theme, /window\.postMessage\(\{ type: 'CORDIA_LOOK_UPDATED', \.\.\.\(Number\.isFinite\(at\) \? \{ at \} : \{\}\) \}, window\.location\.origin\)/);
  assert.match(theme, /announceLook\(changedAt\);/, 'after the look cache, with when the look changed');
  assert.match(theme, /cache\(settings, Date\.now\(\)\);/, 'a change made here is stamped now');
  assert.match(theme, /announceLook\(\);\n  wallTried/, 'a new photo link changes no look');
  const bridge = read('extension/asai-bridge.js');
  assert.match(bridge, /localStorage\.getItem\('cordiaLook:' \+ user\)/);
  assert.match(bridge, /event\.data\?\.type === 'CORDIA_LOOK_UPDATED' && localStorage\.getItem\('authToken'\)\) mirrorLook\(event\.data\.at\)/);
  assert.match(bridge, /if \(look && !same\) await chrome\.storage\.local\.remove\('look'\);/, "another account's look is removed");
  assert.match(bridge, /chrome\.storage\.local\.remove\(\['authToken', 'refreshToken', 'userEmail', 'look', 'panelLook'\]\)/);
  const background = read('extension/background.js');
  assert.equal((background.match(/remove\(\['authToken', 'refreshToken', 'userEmail', 'look', 'panelLook'\]\)/g) || []).length, 2, 'every sign-out in the worker forgets the look');
});
