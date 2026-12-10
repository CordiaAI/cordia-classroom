import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { claimKey, hasOpenDialog, isTopDialog, pushDialog, removeDialog, returnTarget, topDialog, whenNoDialog } from '../lib/dialogFocus.mjs';

// A stand-in for a dialog element: contains() and focus() are all the stack and returnTarget use.
function el(name, children = []) {
  return { name, isConnected: true, children, contains(node) { return node === this || children.some(child => child === node || child.contains?.(node)); }, focus() {} };
}
const home = dialog => dialog.children.find(child => child.home) || dialog;

test('only the topmost dialog on the stack takes the keys, for each sheet with the upgrade window over it', () => {
  for (const name of ['Make it yours', 'Send feedback', 'Keyboard shortcuts', 'Print quiz']) {
    const sheet = el(name);
    const upgrade = el('upgrade');
    assert.equal(hasOpenDialog(), false);
    pushDialog(sheet);
    assert.equal(isTopDialog(sheet), true, name);
    pushDialog(upgrade); // a 402 opens the upgrade window over the sheet
    assert.equal(isTopDialog(upgrade), true, name);
    assert.equal(isTopDialog(sheet), false, name); // the sheet beneath ignores Escape, Tab and outside clicks
    assert.equal(topDialog(), upgrade);
    const escape = {};
    assert.equal(claimKey(escape), true); // the upgrade window takes the press...
    assert.equal(claimKey(escape), false); // ...and nobody else gets the same one
    removeDialog(upgrade);
    assert.equal(isTopDialog(sheet), true, name); // the next Escape belongs to the sheet
    removeDialog(sheet);
    assert.equal(hasOpenDialog(), false);
  }
});

test('pushing the same dialog twice keeps one entry, and removing one from the middle keeps the order', () => {
  const [a, b, c] = [el('a'), el('b'), el('c')];
  pushDialog(a); pushDialog(b); pushDialog(b); pushDialog(c);
  removeDialog(b);
  assert.equal(topDialog(), c);
  removeDialog(c);
  assert.equal(topDialog(), a);
  removeDialog(a);
  removeDialog(a); // removing twice is harmless
  assert.equal(topDialog(), null);
  assert.equal(isTopDialog(null), false);
});

test('closing a dialog returns focus to the one beneath, then that one returns it to its opener', () => {
  const button = el('Send');
  const title = Object.assign(el('title'), { home: true });
  const sheet = el('sheet', [title, button]);
  const page = el('Send feedback (account menu)');
  // The upgrade window closes with the sheet still open: back to the control in the sheet that was focused.
  assert.equal(returnTarget(button, sheet, home), button);
  // The control is gone (or focus was on the page): the sheet's own title.
  assert.equal(returnTarget({ ...button, isConnected: false }, sheet, home), title);
  assert.equal(returnTarget(page, sheet, home), title);
  assert.equal(returnTarget(null, sheet, home), title);
  // Nothing beneath: the opener, if it is still on the page.
  assert.equal(returnTarget(page, null, home), page);
  assert.equal(returnTarget({ ...page, isConnected: false }, null, home), null);
});

test('Make it yours, Send feedback and the shortcuts sheet are on the stack, with outside clicks for the top one only', () => {
  const read = file => readFileSync(new URL(`../components/${file}.js`, import.meta.url), 'utf8');
  const miy = read('MakeItYours');
  assert.match(miy, /useDialogFocus\(sheetRef, onClose, phase !== 'closing', \{ alsoRef: toastRef, returnFocus: false \}\)/);
  assert.match(miy, /event\.target === event\.currentTarget && isTopDialog\(sheetRef\.current\)/);
  assert.match(miy, /id="miy-title" tabIndex=\{-1\} data-dialog-start/);
  assert.doesNotMatch(miy, /addEventListener\('keydown'/);
  const feedback = read('FeedbackModal');
  assert.match(feedback, /useDialogFocus\(dialogRef, onClose\)/);
  assert.match(feedback, /event\.target === event\.currentTarget && isTopDialog\(dialogRef\.current\)/);
  assert.doesNotMatch(feedback, /addEventListener\('keydown'/);
  const keys = read('ShortcutsSheet');
  assert.match(keys, /useDialogFocus\(dialogRef, onClose\)/);
  assert.match(keys, /if \(isTopDialog\(dialogRef\.current\)\) onClose\(\)/);
  assert.doesNotMatch(keys, /addEventListener\('keydown'/);
  // One rule in one place: the hook hears Escape and Tab first and stops them for the dialogs beneath.
  const hook = readFileSync(new URL('../lib/useDialogFocus.js', import.meta.url), 'utf8');
  assert.match(hook, /window\.addEventListener\('keydown', onKey, true\)/);
  assert.match(hook, /if \(!isTopDialog\(dialog\) \|\| \(event\.key !== 'Escape' && event\.key !== 'Tab'\)\) return;\n\s*event\.stopPropagation\(\);/);
});

test('the username and age forms wait for the stack to clear, then show once, as the last dialog leaves', () => {
  // Nothing open: shows at once.
  let shown = 0;
  whenNoDialog(() => { shown += 1; });
  assert.equal(shown, 1);
  // A sheet open, then the upgrade window over it: waits through both, shows when the last one leaves.
  const [sheet, upgrade] = [el('sheet'), el('upgrade')];
  pushDialog(sheet);
  let waited = 0;
  whenNoDialog(() => { waited += 1; });
  assert.equal(waited, 0);
  pushDialog(upgrade);
  removeDialog(upgrade);
  assert.equal(waited, 0, 'the sheet is still open');
  removeDialog(sheet);
  assert.equal(waited, 1, 'shown as the last dialog left');
  pushDialog(sheet); removeDialog(sheet);
  assert.equal(waited, 1, 'shown once, not again');
  // Cancelled before the stack clears (the form no longer wanted): never shown.
  pushDialog(sheet);
  let cancelled = 0;
  const stop = whenNoDialog(() => { cancelled += 1; });
  stop();
  removeDialog(sheet);
  assert.equal(cancelled, 0);
  for (const file of ['UsernameClaim', 'AgeGate']) {
    const source = readFileSync(new URL(`../components/${file}.js`, import.meta.url), 'utf8');
    assert.match(source, /const showing = useWhenNoDialog\(/, file);
    assert.match(source, /useDialogFocus\(formRef, [^,]+, showing\)/, file);
    assert.match(source, /if \(![a-z]+ \|\| !showing\) return null;/, file);
    assert.doesNotMatch(source, /addEventListener\('keydown'/, file);
  }
});
