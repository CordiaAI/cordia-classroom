import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { actionableRow, ownedGuideIds, screenList, searchRows, uniqueRows } from '../lib/searchResults.mjs';
import { publicSetRows } from '../lib/discover.mjs';

const source = file => readFile(new URL('../' + file, import.meta.url), 'utf8');

// Discover lists public sets from everyone, the student included: their own published guide, or a
// set they copied, came back under Public sets after it already showed under Guides.
test('a guide the student owns, or copied, never shows again under Public sets', () => {
  const own = searchRows([
    { kind: 'study_guide', id: 'mine', title: 'Cell biology' },
    { kind: 'flashcard', id: 'carded', title: 'Osmosis', snippet: 'What moves water? — Osmosis', card_index: 2 },
    { kind: 'study_guide', id: 'copy', title: 'Membranes' },
  ]);
  const library = [
    { id: 'mine', title: 'Cell biology' },
    { id: 'copy', title: 'Membranes', forked_from_guide_id: 'original' },
  ];
  const discover = [
    { id: 'mine', title: 'Cell biology' },        // the student's own guide, published
    { id: 'original', title: 'Membranes' },       // the set they copied
    { id: 'carded', title: 'Osmosis' },           // a guide whose card matched
    { id: 'other1', title: 'Cell biology' },      // someone else's set with the same name stays
    { id: 'other2', title: 'Cell transport' },
    { id: 'other2', title: 'Cell transport' },    // the same set twice from Discover
    { id: 'other3', title: 'Cell signalling' },
    { id: 'other4', title: 'Cell cycle' },
  ];
  const rows = publicSetRows(discover, 'cell', ownedGuideIds(library, own));
  assert.deepEqual(rows.map(row => row.id || row.kind), ['other1', 'other2', 'other3', 'explore']);
  // Three still show after the student's own are left out.
  assert.equal(rows.filter(row => row.kind === 'public').length, 3);
});

test('every library guide is dropped from Public sets, listed or not; a copy lists its original only once the copy is listed', () => {
  const ids = ownedGuideIds(
    [{ id: 'a' }, { id: 'b', forked_from_guide_id: 'c' }, { id: 'f', forked_from_guide_id: 'g' }, null],
    [{ kind: 'guide', id: 'b' }, { kind: 'guide', id: 'd' }, { kind: 'card', id: 'e' }, { kind: 'note', id: 'n' }],
  );
  // 'a' and 'f' are the student's own though the search did not list them; 'f' is not listed, so its original 'g' stays.
  assert.deepEqual([...ids].sort(), ['a', 'b', 'c', 'd', 'e', 'f']);
  assert.equal(ownedGuideIds(undefined, undefined).size, 0);
  const rows = publicSetRows([{ id: 'a', title: 'Mine, not listed' }, { id: 'g', title: 'The original' }, { id: 'x', title: 'Someone else' }], 'x', ids);
  assert.deepEqual(rows.map(row => row.id || row.kind), ['g', 'x', 'explore']);
});

// The rule: the list on screen and Enter only act on rows of the CURRENT query (or Recent while the field is empty).
const row = (key, kind = 'guide') => ({ key, kind, title: key, href: '/' + key });
const recent = [row('r1', 'recent'), row('r2', 'recent')];
const catRows = [row('cat1'), row('cat2')];
const dogRows = [row('dog1')];
const publicOnly = [row('p1', 'public'), row('explore', 'explore')];

test('empty field: Recent belongs, and Enter may open its row', () => {
  const list = screenList({ q: '', recent, answered: catRows, answerQ: 'cat' });
  assert.equal(list.state, 'recent');
  assert.deepEqual(list.rows, recent);
  assert.equal(actionableRow(list, 0).key, 'r1');
});

test('an answered query lists its own rows', () => {
  const list = screenList({ q: 'cat', answerQ: 'cat', answered: catRows, recent });
  assert.equal(list.state, 'answered');
  assert.equal(actionableRow(list, 1).key, 'cat2');
});

test('a search still out lists no rows at all, and nothing can be opened', () => {
  const list = screenList({ q: 'dog', answerQ: 'cat', answered: catRows, recent });
  assert.equal(list.state, 'searching');
  assert.deepEqual(list.rows, []);
  assert.equal(list.belongs, false);
  assert.equal(actionableRow(list, 0), null);
  // The very first query: Recent is gone too, and Enter cannot open a recent item.
  const first = screenList({ q: 'dog', recent });
  assert.deepEqual(first.rows, []);
  assert.equal(actionableRow(first, 0), null);
});

test('an answer for another query is the same as no answer', () => {
  const list = screenList({ q: 'dog', answerQ: 'cat', answered: catRows });
  assert.equal(list.state, 'searching');
  assert.deepEqual(list.rows, []);
  assert.equal(actionableRow(list, 0), null);
  const typed = screenList({ q: 'ca', answerQ: 'cat', answered: catRows });
  assert.deepEqual(typed.rows, []);
  assert.equal(actionableRow(typed, 0), null);
});

test('a failed query lists only its own public sets, never the last answer', () => {
  // Failed after a good answer for another query, and failed as the very first query.
  for (const answerQ of ['cat', '']) {
    const list = screenList({ q: 'dog', failedQ: 'dog', answerQ, answered: catRows, publicOnly, recent });
    assert.equal(list.state, 'unreachable');
    assert.deepEqual(list.rows, publicOnly);
    assert.equal(actionableRow(list, 0).key, 'p1');
    assert.ok(list.rows.every(r => !catRows.includes(r) && !recent.includes(r)));
  }
  const none = screenList({ q: 'dog', failedQ: 'dog', answerQ: 'cat', answered: catRows, publicOnly: [], recent });
  assert.deepEqual(none.rows, []);
  assert.equal(actionableRow(none, 0), null);
  // A failure for another query does not hide this one.
  assert.equal(screenList({ q: 'cat', failedQ: 'dog', answerQ: 'cat', answered: catRows }).state, 'answered');
});

test('the palette acts on rows only through screenList', async () => {
  const modal = await source('components/SearchModal.js');
  assert.match(modal, /screenList\(/);
  assert.match(modal, /actionableRow\(list, active\)/);
  assert.match(modal, /actionableRow\(list, index\)/);
  assert.doesNotMatch(modal, /results\[active\]\)\s*go|go\(results\[/);
  assert.match(modal, /Search isn't reachable\./);
  assert.doesNotMatch(modal, /Try again/);
});

test('each row shows once, by its stable key, in order', () => {
  const rows = uniqueRows([{ key: 'g1', title: 'A' }, { key: 'g2', title: 'B' }, { key: 'g1', title: 'A again' }, { title: 'no key' }, null]);
  assert.deepEqual(rows.map(row => row.title), ['A', 'B']);
  // The shared search never lists the same hit twice either.
  const found = searchRows([
    { kind: 'study_guide', id: 'g1', title: 'Cells' },
    { kind: 'study_guide', id: 'g1', title: 'Cells' },
    { kind: 'flashcard', id: 'g1', title: 'Cells', snippet: 'A — B', card_index: 0 },
    { kind: 'flashcard', id: 'g1', title: 'Cells', snippet: 'C — D', card_index: 1 },
  ]);
  assert.deepEqual(found.map(row => row.key), ['guideg1:', 'cardg1:0', 'cardg1:1']);
});

test('the palette is a glass pill over a separate glass results bubble 8px below, with the app focus ring from the keyboard', async () => {
  const search = await source('components/SearchModal.js');
  assert.match(search, /'search-pill' \+ \(ringed/);
  assert.match(search, /className="search-bubble"/);
  assert.match(search, /\.c-search-palette \{ display: grid; gap: 8px;/);
  assert.match(search, /backdrop-filter: var\(--glass-blur\)/);
  assert.match(search, /background: var\(--glass-sheen\), var\(--glass-fill-strong\)/);
  // No ring while the field is simply open and typed in; the app's own ring when the keyboard brings focus back.
  assert.match(search, /\.search-pill\.is-ringed \{ outline: 2px solid var\(--focus-ring\); outline-offset: 2px; \}/);
  assert.match(search, /onFocus=\{\(\) => setRinged\(tabbedRef\.current\)\}/);
  // Listbox semantics, with the field pointing at the active option.
  assert.match(search, /role="listbox"/);
  assert.match(search, /role="option"/);
  assert.match(search, /aria-activedescendant=/);
  // Public sets are asked for with the student's own ids, and every list goes through uniqueRows.
  assert.match(search, /publicSetRows\(publicGuides, q, ownedGuideIds\(/);
  assert.doesNotMatch(search, /transition: all/);
  assert.doesNotMatch(search, /#[0-9a-fA-F]{3,8}\b|rgba?\(/, 'colours come from tokens.css');
});

const css = async () => (await source('components/SearchModal.js')).match(/<style jsx>\{`([\s\S]*?)`\}<\/style>/)[1];

test('a search that cannot be reached says so with a Retry, lists nothing of another query, and never claims nothing matches', async () => {
  const search = await source('components/SearchModal.js');
  // No answer at all (not an empty one) is a failure: the shared search and the older search both came back without results.
  assert.match(search, /if \(!Array\.isArray\(data\?\.results\)\) \{ setFailed\(q\); return; \}/);
  assert.match(search, /"Search isn't reachable\."/);
  assert.match(search, /className="c-btn c-btn--quiet search-retry" onClick=\{retry\}>Retry</);
  // What is listed comes from screenList alone; "Nothing of yours" needs an answer.
  assert.match(search, /const results = list\.rows;/);
  assert.doesNotMatch(search, /heldRef|is-held/, 'no other query\'s rows are kept on screen');
  assert.match(search, /status = unreachable \? .* : q && !ownCount \? \(searching \? 'Searching' : 'Nothing of yours matches'\)/);
  // Retry asks again and hands focus back to the field (its button goes away); from the keyboard the pill keeps its ring.
  assert.match(search, /setRetries\(count => count \+ 1\);/);
  assert.match(search, /if \(event\?\.detail === 0\) tabbedRef\.current = true;\s*inputRef\.current\?\.focus\(\);\s*if \(event\?\.detail === 0\) setRinged\(true\);/);
  assert.match(search, /\}, \[query, retries\]\);/);
});

test('public sets show only under the query they were asked for', async () => {
  const search = await source('components/SearchModal.js');
  assert.match(search, /setPublicHits\(\{ q, guides: Array\.isArray\(data\?\.guides\) \? data\.guides : \[\] \}\)/);
  assert.match(search, /const publicGuides = publicHits\.q === q \? publicHits\.guides : \[\];/);
  assert.doesNotMatch(search, /publicSetRows\(publicHits,/);
});

test('Escape works from anywhere, Tab stays inside the dialog, and a press on a heading keeps focus in the field', async () => {
  const search = await source('components/SearchModal.js');
  assert.match(search, /document\.addEventListener\('keydown', onKey, true\)/);
  assert.match(search, /event\.key === 'Escape' && !event\.isComposing\) \{ event\.stopPropagation\(\); closeRef\.current\(\)/);
  assert.match(search, /!box\.contains\(at\)/);
  // The palette's trap is the only one that runs: it stops the Tab before another dialog's trap sees it.
  assert.match(search, /event\.shiftKey && at === first\) \{ event\.preventDefault\(\); event\.stopPropagation\(\); last\.focus\(\)/);
  assert.match(search, /!event\.shiftKey && at === last\) \{ event\.preventDefault\(\); event\.stopPropagation\(\); first\.focus\(\)/);
  assert.match(search, /onMouseDown=\{event => \{ if \(!event\.target\.closest\('input, button'\)\) event\.preventDefault\(\); \}\}/);
  // The ring from the keyboard is cleared by any mouse press.
  assert.match(search, /addEventListener\('pointerdown', onPointer, true\)/);
  assert.match(search, /const onPointer = \(\) => \{ tabbedRef\.current = false; \};/);
});

test('the listbox holds labelled groups of options, and the click is on the option itself', async () => {
  const search = await source('components/SearchModal.js');
  assert.match(search, /role="group" aria-labelledby=\{label \? labelId : undefined\}/);
  assert.match(search, /id=\{labelId\} className="c-meta c-search-group"/);
  assert.match(search, /role="option" aria-selected=\{list\.belongs && index === active\}/);
  assert.match(search, /onClick=\{\(\) => \{ const row = actionableRow\(list, index\); if \(row\) go\(row\); \}\}/);
  assert.doesNotMatch(search, /<button[^>]*c-search-hit/, 'no focusable button inside an option');
  assert.doesNotMatch(search, /<li\b/);
  // The field still points at an option id that exists.
  assert.match(search, /aria-activedescendant=\{list\.belongs && results\[active\] \? optionId\(active\) : undefined\}/);
  assert.match(search, /id=\{optionId\(index\)\}/);
});

test('while a search is out the palette says so, lists nothing, and keeps its height', async () => {
  const search = await source('components/SearchModal.js');
  assert.match(await source('lib/searchResults.mjs'), /return \{ state: 'searching', owner: q, rows: \[\], belongs: false \}/);
  // A polite status line, the listbox busy, the field not expanded; the bubble holds the height it had.
  assert.match(search, /<span role="status" aria-live="polite">\{status\}<\/span>/);
  assert.match(search, /aria-busy=\{searching \|\| undefined\}/);
  assert.match(search, /aria-expanded=\{results\.length > 0\}/);
  assert.match(search, /style=\{searching && reservedRef\.current \? \{ minHeight: reservedRef\.current \} : undefined\}/);
  // Enter does not open anything while a typed query is still out: it waits for that query's answer.
  assert.match(search, /enterRef\.current = q/);
});

test('Cmd/Ctrl+K never opens over Send feedback (a draft and its screenshots), and Search hands focus back after taking over Make it yours', async () => {
  for (const file of ['components/Sidebar.js', 'components/LegacySidebar.js']) {
    const bar = await source(file);
    assert.match(bar, /feedbackOpenRef\.current = showFeedback;/);
    // The guard comes before closeMakeItYours(), and only comment lines sit between them.
    const guard = 'if (feedbackOpenRef.current) return;';
    const take = 'const taken = closeMakeItYours();';
    const i = bar.indexOf(guard);
    const j = bar.indexOf(take);
    assert.ok(i >= 0 && j >= 0 && i < j, `${file}: guard and closeMakeItYours() must both exist, guard first`);
    for (const line of bar.slice(i + guard.length, j).split('\n')) {
      if (line.trim() === '') continue;
      assert.ok(line.trim().startsWith('//'), `${file}: only comments may sit between the guard and closeMakeItYours(), found: ${line.trim()}`);
    }
    assert.doesNotMatch(bar, /closeMakeItYours\(\);\s*setShowFeedback\(false\)/);
    assert.match(bar, /data-search-button/);
  }
  const search = await source('components/SearchModal.js');
  assert.match(search, /if \(takenOver && !usable\(opener\)\) opener = sidebarSearchButton\(\);/);
  assert.match(await source('components/MakeItYours.js'), /event\.detail\.returnTo = returnTo\.current/);
});

test('a hovered row takes the inner glass, only the keys draw the ring, and a new query starts at the top', async () => {
  const search = await source('components/SearchModal.js');
  assert.match(search, /\.c-search-hit\.is-active\.is-pointer \{ background: var\(--glass-inner\); box-shadow: var\(--glass-inner-shadow\); \}/);
  assert.match(search, /how === 'keys' \? ' is-keys' : how === 'pointer' \? ' is-pointer'/);
  assert.match(search, /function changeQuery\(value\) \{\s*enterRef\.current = '';\s*setHow\('auto'\);\s*setActive\(0\);/);
  assert.match(search, /useEffect\(\(\) => setActive\(0\), \[q, list\.state, results\.length\]\);/);
});

test('Search takes the top alone: it closes Make it yours and the feedback dialog, and they close Search', async () => {
  for (const file of ['components/Sidebar.js', 'components/LegacySidebar.js']) {
    const bar = await source(file);
    assert.match(bar, /closeMakeItYours\(\);\s*set(ShowFeedback|ShowFeedback)\(false\);\s*set(Search|ShowSearch)\(\{ instant: true \}|true\)/, file);
    assert.match(bar, /closeMakeItYours\(\);\s*set(Search|ShowSearch)\((null|false)\);\s*setShowFeedback\(true\)/, file);
  }
  assert.match(await source('components/MakeItYours.js'), /addEventListener\(CLOSE_MAKE_IT_YOURS_EVENT, onTaken\)/);
});

test('the library is loaded again each time Search opens, and a failed load keeps the last copy', async () => {
  const search = await source('components/SearchModal.js');
  assert.doesNotMatch(search, /if \(!cache\) \{/);
  assert.match(search, /if \(!Array\.isArray\(guides\?\.guides\) && !Array\.isArray\(notes\?\.notes\)\) return;/);
});

// Contrast of two colours the way WCAG states it.
function channels(value) {
  const hex = value.match(/^#([0-9a-f]{6})$/i);
  if (hex) return [0, 2, 4].map(i => parseInt(hex[1].slice(i, i + 2), 16));
  return value.match(/rgba?\(([^)]+)\)/)[1].split(',').map(Number);
}
const over = ([r, g, b, a = 1], under) => [r, g, b].map((c, i) => c * a + under[i] * (1 - a));
const lum = color => { const [r, g, b] = color.map(v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

test('the active row ring is 3:1 or better on the results glass in light, dark and Paper & Clay', async () => {
  const styles = await css();
  assert.match(styles, /\.c-search-hit\.is-active \{ box-shadow: inset 0 0 0 2px var\(--focus-ring\); \}/);
  const tokens = await source('styles/tokens.css');
  const get = (block, name) => { const m = block.match(new RegExp(`${name}:\\s*([^;]+);`)); assert.ok(m, `missing ${name}`); return m[1].trim(); };
  const dark = tokens.indexOf("[data-theme='dark'] {");
  const light = tokens.slice(tokens.indexOf(':root {'), dark);
  const night = tokens.slice(dark, tokens.indexOf('}', dark));
  const clay = tokens.slice(tokens.indexOf(":root[data-look='paper-clay'] {"));
  const clayNight = tokens.slice(tokens.indexOf("[data-theme='dark'][data-look='paper-clay'] {"));
  const accent = (name, block) => `rgb(${get(block, name)})`;
  const looks = {
    light: { ring: channels(get(light, '--focus-ring')), canvas: channels(get(light, '--canvas')), fill: channels(get(light, '--glass-fill-strong')) },
    dark: { ring: channels(get(night, '--focus-ring')), canvas: channels(get(night, '--canvas')), fill: channels(get(night, '--glass-fill-strong')) },
    'paper and clay': {
      ring: channels(accent('--ca-l-ink', tokens.slice(tokens.indexOf(":root[data-look='paper-clay']:not([data-accent])")))),
      canvas: [255, 255, 255], fill: channels(get(clay, '--glass-fill-strong')),
    },
    'paper and clay dark': {
      ring: channels(accent('--ca-d-ink', tokens.slice(tokens.indexOf(":root[data-look='paper-clay']:not([data-accent])")))),
      canvas: [48, 48, 46], fill: channels(get(clayNight, '--glass-fill-strong')),
    },
  };
  for (const [name, { ring, canvas, fill }] of Object.entries(looks)) {
    assert.ok(ratio(ring, over(fill, canvas)) >= 3, `${name}: ring on the results glass`);
  }
});

test('the tour ring is not animated, so it never trails the cut-out', async () => {
  const spotlight = await source('components/Spotlight.js');
  const ring = spotlight.match(/\.spot-ring \{[^}]*\}/)[0];
  assert.doesNotMatch(ring, /transition/);
});
