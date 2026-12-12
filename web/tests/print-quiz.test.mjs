import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FORMAT, PRESETS, allocate, applyPreset, buildPrint, cleanFormat, decodeFormat, encodeFormat, matchingBlocks, matchingPreset, toggleType,
} from '../lib/printQuiz.mjs';

const range = (from, count) => Array.from({ length: count }, (_, i) => from + i);
// Distinct ideas per type, like a 60-question guide: 20 MC, 14 matching, 17 fill-in, 10 short answer.
// The first six fill-ins hold 8 blanks, as in the approved Mixed sample (36 points).
const POOLS = {
  mc: range(0, 20).map(i => ({ id: `mc${i}`, source: i, question: `Question ${i}?`, options: ['W', 'X', 'Y', 'Z'], answer: i % 4 })),
  matching: range(20, 14).map(i => ({ id: `m${i}`, source: i, term: `Term ${i}`, definition: `Definition ${i}` })),
  fill: range(34, 17).map((i, n) => ({ id: `f${i}`, source: i, parts: ['Before ', { blank: 'word' }, '.'], blanks: n === 0 || n === 3 ? ['one', 'two'] : ['one'], points: n === 0 || n === 3 ? 2 : 1 })),
  short: range(51, 10).map(i => ({ id: `s${i}`, source: i, question: `Why ${i}?`, key: `Because ${i}.`, points: 4 })),
};
const formatFor = key => applyPreset(DEFAULT_FORMAT, key);

test('point totals and question counts for each preset', () => {
  const totals = Object.fromEntries(PRESETS.map(preset => {
    const print = buildPrint(POOLS, formatFor(preset.key));
    return [preset.key, [print.questions, print.points]];
  }));
  assert.deepEqual(totals.mixed, [25, 36]);
  assert.deepEqual(totals.mc, [12, 12]);
  assert.deepEqual(totals.short, [9, 36]);
  assert.deepEqual(totals.fill, [12, 14]);
  assert.deepEqual(totals.matching, [12, 12]); // capped: 14 ideas hold 12 terms in 2 blocks plus 2 spare definitions
});

test('the header tag and parts follow the selection', () => {
  const mixed = buildPrint(POOLS, formatFor('mixed'));
  assert.equal(mixed.tag, 'MIXED FORMAT · 25 QUESTIONS · 36 POINTS');
  assert.deepEqual(mixed.parts.map(part => `${part.part} ${part.name} ${part.points}`), ['A Multiple choice 8', 'B Matching 8', 'C Fill in the blank 8', 'D Short answer 12']);
  assert.equal(mixed.instructions, 'Read each direction before you start. Write clearly in pen or pencil. Each blank is worth one point.');
  assert.equal(mixed.shortLines, 5);
  const short = buildPrint(POOLS, formatFor('short'));
  assert.equal(short.tag, 'SHORT ANSWER · 9 QUESTIONS · 36 POINTS');
  assert.deepEqual(short.parts, []);
  assert.equal(short.versions[0].sections[0].part, null);
  assert.equal(short.instructions, 'Read each direction before you start. Write clearly in pen or pencil.');
  assert.equal(short.shortLines, 6);
});

test('counts are capped to the material and the note says so plainly', () => {
  const format = { ...formatFor('short'), counts: { ...formatFor('short').counts, short: 15 } };
  const print = buildPrint(POOLS, format);
  assert.equal(print.questions, 10);
  assert.deepEqual(print.notes, ['This guide has enough for 10 short-answer questions.']);
  assert.deepEqual(buildPrint(POOLS, formatFor('matching')).notes, ['This guide has enough for 12 matching terms.']);
  const none = buildPrint({ ...POOLS, fill: [] }, formatFor('mixed'));
  assert.ok(none.notes.includes("This guide doesn't have material for fill-in-the-blank questions."));
  assert.equal(none.parts.length, 3);
});

test('never repeats an idea across types and never pads with repeats', () => {
  // Every type drawn from the same six ideas.
  const shared = {
    mc: range(0, 6).map(i => ({ ...POOLS.mc[i], source: i })),
    matching: range(0, 6).map(i => ({ ...POOLS.matching[i], source: i })),
    fill: [], short: range(0, 6).map(i => ({ ...POOLS.short[i], source: i })),
  };
  const { picked, extras } = allocate(shared, { ...formatFor('mixed'), counts: { mc: 6, matching: 2, fill: 0, short: 2 } });
  const sources = [...picked.short, ...picked.matching, ...extras, ...picked.mc].map(item => item.source);
  assert.equal(new Set(sources).size, sources.length);
  assert.equal(picked.short.length, 2);
  assert.equal(picked.matching.length, 2);
  assert.equal(extras.length, 1);
  assert.equal(picked.mc.length, 1);
});

test('matching blocks of eight with one unused definition each', () => {
  assert.deepEqual(matchingBlocks(8), [8]);
  assert.deepEqual(matchingBlocks(16), [8, 8]);
  assert.deepEqual(matchingBlocks(17), [6, 6, 5]);
  const print = buildPrint(POOLS, formatFor('mixed'));
  const matching = print.versions[0].sections.find(section => section.type === 'matching');
  assert.equal(matching.blocks.length, 1);
  assert.equal(matching.blocks[0].terms.length, 8);
  assert.equal(matching.blocks[0].definitions.length, 9);
  assert.equal(matching.directions, 'Write the letter of the matching definition on the line. One definition is not used.');
  const key = print.versions[0].key.find(entry => entry.type === 'matching');
  matching.blocks[0].terms.forEach((term, i) => {
    const definition = matching.blocks[0].definitions.find(item => item.letter === key.entries[i].answer).definition;
    assert.equal(definition, term.term.replace('Term', 'Definition'));
  });
});

test('numbering runs straight through the parts and versions differ with their own keys', () => {
  const print = buildPrint(POOLS, { ...formatFor('mixed'), versions: true });
  assert.deepEqual(print.versions.map(version => version.label), ['A', 'B']);
  assert.deepEqual(print.versions[0].sections.map(section => section.start), [1, 9, 17, 23]);
  const [a, b] = print.versions.map(version => version.sections[0].items.map(item => item.id).join());
  assert.notEqual(a, b);
  print.versions.forEach(version => {
    const mc = version.sections[0];
    const key = version.key[0];
    mc.items.forEach((item, i) => {
      const original = POOLS.mc.find(pool => pool.id === item.id);
      assert.equal(item.options['ABCD'.indexOf(key.entries[i].answer)], original.options[original.answer]);
    });
  });
});

test('presets set toggles and counts, edits are kept, and at least one type stays on', () => {
  const mc = formatFor('mc');
  assert.deepEqual(mc.on, { mc: true, matching: false, fill: false, short: false });
  assert.equal(matchingPreset(mc), 'mc');
  const edited = toggleType(mc, 'short', true);
  assert.equal(matchingPreset(edited), null);
  assert.equal(toggleType(mc, 'mc', false), mc);
  assert.deepEqual(cleanFormat({ on: { mc: false, matching: false, fill: false, short: false }, counts: {} }).on, DEFAULT_FORMAT.on);
});

test('a format survives the print link', () => {
  const format = { ...formatFor('mixed'), counts: { mc: 10, matching: 8, fill: 4, short: 2 }, shuffleOptions: true, answerKey: false, versions: true };
  const back = decodeFormat(encodeFormat(format));
  assert.deepEqual(back.counts, format.counts);
  assert.deepEqual(back.on, format.on);
  assert.equal(back.shuffleOptions, true);
  assert.equal(back.answerKey, false);
  assert.equal(back.versions, true);
  assert.deepEqual(decodeFormat('garbage').on, DEFAULT_FORMAT.on);
});

// ---- The most each type can supply (feedback b24fe320) and the types the guide has to write (298f5965) ----
import { aboutTypes, availableFormat, clampToSupply, estimatePools, listTypes, nothingReady, setCount, supplyLimits, writeNeeds } from '../lib/printQuiz.mjs';
import { readFileSync } from 'node:fs';

const ready = (type, count) => range(0, count).map(i => ({ id: `${type}${i}`, source: `${type}${i}`, term: `Term ${i}`, definition: `Definition ${i}`, question: `Why ${i}?`, key: 'Because.', parts: [], blanks: ['x'], options: ['a', 'b', 'c'], answer: 0, points: 1 }));
const SMALL = { mc: ready('mc', 5), matching: ready('m', 3), short: ready('s', 2), fill: null, fill_possible: 0, matching_possible: 0, can_write: true };

test('the maximum per type is what the guide can supply', () => {
  assert.deepEqual(supplyLimits(SMALL), { mc: 5, matching: 2, fill: 0, short: 2 }); // 3 ideas hold 2 terms and the spare definition
  assert.equal(supplyLimits({ ...SMALL, matching: ready('m', 17) }).matching, 15); // 15 terms in 2 blocks need 17 ideas
  assert.equal(supplyLimits({ ...SMALL, matching: ready('m', 16) }).matching, 14); // 15 would need 17
  assert.equal(supplyLimits({ ...SMALL, mc: ready('mc', 80) }).mc, 50);
});

test('ideas the guide could still write raise the maximum only while an AI quiz is left', () => {
  const more = { ...SMALL, matching_possible: 10, short_possible: 6, fill_possible: 12 };
  // 13 ideas: 11 terms + 2 blocks. Short answers stay at the 2 stored questions: nothing is written for them, even if an old reply says it could.
  assert.deepEqual(supplyLimits(more), { mc: 5, matching: 11, fill: 12, short: 2 });
  assert.deepEqual(supplyLimits({ ...more, can_write: false }), { mc: 5, matching: 2, fill: 0, short: 2 });
  assert.equal(supplyLimits({ ...more, fill: ready('f', 7) }).fill, 7); // written fill-in: the exact count
});

test('a count stops at the maximum, whatever was saved or chosen', () => {
  const limits = supplyLimits(SMALL);
  const saved = cleanFormat({ counts: { mc: 12, matching: 16, fill: 6, short: 9 }, on: { mc: true, matching: true, fill: false, short: true } });
  const clamped = clampToSupply(saved, limits);
  assert.deepEqual(clamped.counts, { mc: 5, matching: 2, fill: 6, short: 2 }); // fill has no supply: it keeps its count so the printout can say so
  assert.equal(setCount(saved, 'matching', 9, limits.matching).counts.matching, 2);
  assert.equal(setCount(saved, 'matching', 0, limits.matching).counts.matching, 1);
  assert.equal(setCount(saved, 'mc', 60).counts.mc, 50);
  const print = buildPrint(estimatePools(SMALL), clamped);
  assert.deepEqual(print.capped, {}); // nothing was asked beyond the supply, so there is nothing to apologise for
});

test('only the types short of ready items are written, and only when the guide could write more', () => {
  const more = { ...SMALL, matching_possible: 10, fill_possible: 12 };
  const wanted = cleanFormat({ counts: { mc: 4, matching: 8, fill: 6, short: 2 }, on: { mc: true, matching: true, fill: true, short: true } });
  assert.deepEqual(writeNeeds(more, wanted), { write: ['matching', 'fill'], locked: [] }); // short is never written
  assert.deepEqual(writeNeeds(more, cleanFormat({ ...wanted, on: { mc: true, matching: false, fill: false, short: false } })), { write: [], locked: [] });
  assert.deepEqual(writeNeeds({ ...more, matching_possible: 0 }, wanted).write, ['fill']); // nothing more to write: no request
  assert.deepEqual(writeNeeds({ ...more, can_write: false }, wanted), { write: [], locked: ['matching', 'fill'] }); // no AI quiz left
});

test('the estimate counts each idea the guide could write once, and totals follow the clamped counts', () => {
  const more = { ...SMALL, matching_possible: 10, fill_possible: 12 };
  const pools = estimatePools(more);
  assert.equal(pools.matching.length, 13);
  assert.equal(pools.short.length, 2); // only the stored questions: no stand-ins for short answers
  assert.equal(pools.fill.length, 12);
  const format = cleanFormat({ counts: { mc: 4, matching: 8, fill: 6, short: 2 }, on: { mc: true, matching: true, fill: true, short: true } });
  const print = buildPrint(pools, clampToSupply(format, supplyLimits(more)));
  assert.equal(print.questions, 4 + 8 + 6 + 2);
  assert.deepEqual(print.capped, {});
});

const SMALL_NONE = { ...SMALL, matching: [] };

test('types are listed for the notes', () => {
  assert.equal(listTypes(['fill']), 'fill-in-the-blank sentences');
  assert.equal(listTypes(['fill', 'matching']), 'fill-in-the-blank sentences and extra matching terms');
  // A guide with no ready matching terms has nothing to be "extra" to.
  assert.equal(listTypes(['matching'], nothingReady(SMALL_NONE)), 'matching terms');
  assert.equal(listTypes(['fill', 'matching'], nothingReady(SMALL_NONE)), 'fill-in-the-blank sentences and matching terms');
  assert.equal(listTypes(['matching'], nothingReady(SMALL)), 'extra matching terms');
});

// ---- Review fixes: a shortfall never prints silently, "about" for what is still to be written ----

test('a printout asked for more than the guide has says how many it has', () => {
  const pools = { mc: ready('mc', 6), matching: [], short: [], fill: [] };
  const format = cleanFormat({ counts: { mc: 12, matching: 0, fill: 0, short: 0 }, on: { mc: true, matching: false, fill: false, short: false } });
  const print = buildPrint(pools, format);
  assert.equal(print.questions, 6);
  assert.deepEqual(print.notes, ['This guide has enough for 6 multiple-choice questions.']);
  assert.deepEqual(print.capped, { mc: 6 });
});

test('the print page lays out the linked format as it is, never trimmed to what the guide has', () => {
  const page = readFileSync(new URL('../pages/print/quiz/[id].js', import.meta.url), 'utf8');
  assert.doesNotMatch(page, /clampToSupply/);
  assert.match(page, /buildPrint\([^\n]*, format, /);
});

test('the sheet sends counts within what the guide has and leaves out a type it has nothing for', () => {
  const limits = supplyLimits(SMALL); // fill: 0
  const format = cleanFormat({ counts: { mc: 12, matching: 16, fill: 6, short: 9 }, on: { mc: true, matching: true, fill: true, short: true } });
  const sent = availableFormat(format, limits);
  assert.deepEqual(sent.counts, { mc: 5, matching: 2, fill: 6, short: 2 });
  assert.deepEqual(sent.on, { mc: true, matching: true, fill: false, short: true });
  const print = buildPrint(estimatePools(SMALL), sent);
  assert.deepEqual(print.notes, []);
  // Nothing on would be nothing to print: the format stays as it was.
  const none = availableFormat(cleanFormat({ counts: { mc: 4, matching: 4, fill: 4, short: 4 }, on: { mc: false, matching: false, fill: true, short: false } }), limits);
  assert.equal(none.on.fill, true);
});

test('only the types whose maximum counts ideas still to be written read "about"', () => {
  const more = { ...SMALL, matching_possible: 10, short_possible: 0, fill_possible: 12 };
  assert.deepEqual(aboutTypes(more), ['matching', 'fill']);
  assert.deepEqual(aboutTypes({ ...more, fill: ready('f', 7) }), ['matching']); // written fill-in: the exact count
  assert.deepEqual(aboutTypes({ ...more, can_write: false }), []);
  assert.deepEqual(aboutTypes(SMALL), []);
});

// ---- Review fixes, round 2: what a used-up allowance says ----
import { couldWrite, lockedTypes } from '../lib/printQuiz.mjs';
import { nextReset, resetLabel } from '../lib/plans.js';

test('with no AI quiz left, the note names only the rows the sheet shows as needing one', () => {
  const used = { ...SMALL, matching_possible: 10, short_possible: 0, fill_possible: 12, can_write: false };
  const limits = supplyLimits(used); // fill 0 (could be written), matching 2 (ready only), short 2
  const format = cleanFormat({ counts: { mc: 4, matching: 8, fill: 6, short: 2 }, on: { mc: true, matching: true, fill: true, short: true } });
  const shown = availableFormat(format, limits);
  assert.equal(shown.on.fill, false); // the row is off...
  assert.ok(couldWrite(used, 'fill')); // ...but the guide could write it, so it reads "Needs an AI quiz", not "None in guide"
  assert.deepEqual(lockedTypes(used, shown, limits), ['matching', 'fill']);
  // Short has nothing more to write; matching turned off leaves only the row that reads "Needs an AI quiz".
  assert.deepEqual(lockedTypes(used, { ...shown, on: { ...shown.on, matching: false } }, limits), ['fill']);
  // A guide with nothing to write, or an allowance left: no note.
  assert.deepEqual(lockedTypes({ ...SMALL, can_write: false }, shown, supplyLimits(SMALL)), []);
  assert.deepEqual(lockedTypes({ ...used, can_write: true }, shown, limits), []);
  assert.equal(couldWrite(SMALL, 'fill'), false); // "None in guide"
});

test('the sheet labels a locked type and builds its notes from what it shows', () => {
  const sheet = readFileSync(new URL('../components/PrintQuizSheet.js', import.meta.url), 'utf8');
  assert.match(sheet, /'Needs an AI quiz' : 'None in guide'/);
  assert.match(sheet, /writeNeeds\(pools, shown\)/);
  assert.match(sheet, /lockedTypes\(pools, shown, limits\)/);
  assert.doesNotMatch(sheet, /writeNeeds\(pools, format\)/);
});

test('the reset date is the UTC first of the month, whatever the time zone', () => {
  assert.equal(resetLabel('2026-12-01T00:00:00+00:00'), new Date(Date.UTC(2026, 11, 1)).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }));
  assert.match(resetLabel('2026-12-01T00:00:00+00:00'), /1/);
  assert.doesNotMatch(resetLabel('2026-12-01T00:00:00+00:00'), /30/);
  assert.equal(resetLabel(''), '');
  assert.equal(resetLabel('garbage'), '');
  assert.equal(nextReset(new Date(Date.UTC(2026, 10, 21, 23, 30))), '2026-12-01T00:00:00.000Z');
  assert.equal(nextReset(new Date(Date.UTC(2026, 11, 31))), '2027-01-01T00:00:00.000Z');
});

test('a refused write keeps the 402 details and Upgrade is left out on the top plan', async () => {
  const { responseJson } = await import('../lib/api.js');
  const body = { detail: { code: 'limit_reached', feature: 'ai_quiz', resets_at: '2026-12-01T00:00:00+00:00', upgrade_tier: null, message: 'No AI quizzes left.' } };
  const data = await responseJson(new Response(JSON.stringify(body), { status: 402 }));
  assert.equal(data.detail, 'No AI quizzes left.');
  assert.equal(data.limit.resets_at, '2026-12-01T00:00:00+00:00');
  assert.equal(data.limit.upgrade_tier, null);
  const note = readFileSync(new URL('../components/UsedUpNote.js', import.meta.url), 'utf8');
  assert.match(note, /upgradeTier !== null &&/);
  const page = readFileSync(new URL('../pages/print/quiz/[id].js', import.meta.url), 'utf8');
  assert.match(page, /written\?\.limit\?\.resets_at \|\| free\.resets_at \|\| nextReset\(\)/);
});

test('short answers are never written: only the stored questions, no "Needs an AI quiz", "N in guide" on the sheet', () => {
  const used = { ...SMALL, short_possible: 6, can_write: false }; // an old reply that still claims short could be written
  assert.equal(couldWrite(used, 'short'), false);
  assert.deepEqual(lockedTypes(used, availableFormat(cleanFormat(null), supplyLimits(used)), supplyLimits(used)), []);
  assert.deepEqual(aboutTypes({ ...SMALL, short_possible: 6 }), []);
  assert.equal(writeNeeds({ ...SMALL, short_possible: 6 }, cleanFormat({ counts: { mc: 0, matching: 0, fill: 0, short: 9 }, on: { short: true } })).write.length, 0);
  assert.equal(supplyLimits({ ...SMALL, short: [] }).short, 0); // none stored: "None in guide"
  const sheet = readFileSync(new URL('../components/PrintQuizSheet.js', import.meta.url), 'utf8');
  assert.match(sheet, /type === 'short' \? ' in guide' : ''/);
  const backend = readFileSync(new URL('../../backend/routers/quiz.py', import.meta.url), 'utf8');
  assert.match(backend, /write: List\[Literal\["fill", "matching"\]\]/);
});

test('the upgrade window gets the plan limit\'s feature, resets_at and upgrade_tier', async () => {
  const { responseJson } = await import('../lib/api.js');
  const body = { detail: { code: 'limit_reached', feature: 'ai_quiz', resets_at: '2026-12-01T00:00:00+00:00', upgrade_tier: 'pro', message: 'No AI quizzes left.' } };
  const data = await responseJson(new Response(JSON.stringify(body), { status: 402 }));
  const api = readFileSync(new URL('../lib/api.js', import.meta.url), 'utf8');
  assert.match(api, /const detail = data\?\.limit \|\|/);
  assert.equal(data.limit.feature, 'ai_quiz');
  assert.equal(data.limit.upgrade_tier, 'pro');
});

import { FOCUSABLE, claimKey, hasOpenDialog, isTopDialog, pushDialog, removeDialog, tabTarget } from '../lib/dialogFocus.mjs';

test('Tab and Shift+Tab wrap inside the dialog, and focus outside it is pulled back in', () => {
  const dialog = { name: 'dialog' };
  const [a, b, c] = [{ name: 'a' }, { name: 'b' }, { name: 'c' }];
  const items = [a, b, c];
  const inside = { dialog, inside: true };
  assert.equal(tabTarget(items, c, false, inside), a); // Tab from the last goes to the first
  assert.equal(tabTarget(items, a, true, inside), c); // Shift+Tab from the first goes to the last
  assert.equal(tabTarget(items, b, false, inside), null); // the middle: the browser moves on by itself
  assert.equal(tabTarget(items, b, true, inside), null);
  assert.equal(tabTarget(items, dialog, false, inside), a); // focus on the dialog itself
  assert.equal(tabTarget(items, dialog, true, inside), c);
  assert.equal(tabTarget(items, { name: 'page' }, false, { dialog, inside: false }), a); // focus left for the page behind
  assert.equal(tabTarget(items, { name: 'page' }, true, { dialog, inside: false }), c);
  assert.equal(tabTarget([], dialog, false, inside), dialog); // nothing to focus: stay on the dialog
  assert.match(FOCUSABLE, /button:not\(\[disabled\]\)/);
  const sheet = readFileSync(new URL('../components/PrintQuizSheet.js', import.meta.url), 'utf8');
  assert.match(sheet, /useDialogFocus\(dialogRef, onClose\)/);
  assert.match(sheet, /ref=\{dialogRef\} tabIndex=\{-1\}/);
  const hook = readFileSync(new URL('../lib/useDialogFocus.js', import.meta.url), 'utf8');
  assert.match(hook, /event\.key === 'Escape'/);
  assert.match(hook, /returnTarget\(opener/);
});

test('with two dialogs open only the topmost takes the keys, and one Escape closes one dialog', () => {
  const sheet = { name: 'sheet' };
  const upgrade = { name: 'upgrade' };
  assert.equal(hasOpenDialog(), false);
  pushDialog(sheet);
  assert.equal(hasOpenDialog(), true); // the global shortcuts (Cmd+K, Alt+F, ?) stand down while any dialog is open
  assert.equal(isTopDialog(sheet), true);
  pushDialog(upgrade); // opened from inside the sheet
  assert.equal(isTopDialog(sheet), false);
  assert.equal(isTopDialog(upgrade), true);
  const escape = {};
  assert.equal(claimKey(escape), true);
  assert.equal(claimKey(escape), false); // the same key press is not handed on
  removeDialog(upgrade);
  assert.equal(isTopDialog(sheet), true); // the sheet is back on top
  removeDialog(sheet);
  assert.equal(isTopDialog(sheet), false);
  assert.equal(hasOpenDialog(), false);
  for (const file of ['Sidebar', 'LegacySidebar']) {
    const bar = readFileSync(new URL(`../components/${file}.js`, import.meta.url), 'utf8');
    assert.match(bar, /const onKey = event => \{\n(\s*\/\/[^\n]*\n)+\s*if \(hasOpenDialog\(\)\) return;/, file);
  }
  const modal = readFileSync(new URL('../components/UpgradeModal.js', import.meta.url), 'utf8');
  assert.match(modal, /useDialogFocus\(dialogRef, close, open\)/);
  assert.match(modal, /ref=\{dialogRef\} tabIndex=\{-1\} className="upgrade-dialog"/);
});

test('Retry keeps focus in the dialog, the title takes focus on open, and the error sits left at the normal gap', () => {
  const sheet = readFileSync(new URL('../components/PrintQuizSheet.js', import.meta.url), 'utf8');
  assert.match(sheet, /function retry\(\) \{[^}]*titleRef\.current\?\.focus/);
  assert.match(sheet, /<h2 ref=\{titleRef\} id="pqs-title" className="pqs-title" tabIndex=\{-1\} data-dialog-start>/);
  assert.match(sheet, /\.pqs \.retain-action-error \{ margin: 0; justify-self: start; \}/);
  const modal = readFileSync(new URL('../components/UpgradeModal.js', import.meta.url), 'utf8');
  assert.match(modal, /<h3 id="upgrade-title" tabIndex=\{-1\} data-dialog-start>/);
  assert.doesNotMatch(modal, /upgrade-dialog:focus/);
  const hook = readFileSync(new URL('../lib/useDialogFocus.js', import.meta.url), 'utf8');
  assert.match(hook, /\[data-dialog-start\]/);
});

test('the sheet\'s error state offers Retry and Cancel', () => {
  const sheet = readFileSync(new URL('../components/PrintQuizSheet.js', import.meta.url), 'utf8');
  assert.match(sheet, />Retry<\/button>/);
  assert.match(sheet, /\{error && \([\s\S]*?>Cancel<\/button>/);
});

test('the guide title wraps after underscores and hyphenates at desktop width', () => {
  const page = readFileSync(new URL('../pages/guide/[id].js', import.meta.url), 'utf8');
  assert.match(page, /\.guide-title-btn \{[^}]*hyphens: auto/);
  assert.match(page, /breakAfterUnderscores\(guide\.title\)/);
});
