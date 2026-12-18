// FB2-1: the Back loop between Practice and its guide. Practice's Back pushed the guide and the guide's Back
// went back in history, so the two pages sent the student to each other forever.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTrail, decideBack, isToolOf } from '../lib/navBack.mjs';

// A tab's history as Next.js drives it: push makes a new entry (new key), replace keeps the key, back steps.
function tab(start) {
  const trail = createTrail();
  let next = 1;
  const entries = [{ key: 'k' + next++, path: start }];
  let at = 0;
  const done = (popped = false) => trail.record(entries[at].key, entries[at].path, popped);
  done();
  const router = {
    push(path) { entries.splice(at + 1); entries.push({ key: 'k' + next++, path }); at += 1; done(); },
    replace(path) { entries[at] = { key: entries[at].key, path }; done(); },
    back() { assert.ok(at > 0, 'stepped back out of the app'); at -= 1; done(true); },
    // A reload: Next gives the reloaded entry a new key, and the page records it on first load.
    reload() { entries[at] = { key: 'k' + next++, path: entries[at].path }; done(); },
    // A reload whose new key lands after the first record (Next re-keys the entry a moment later).
    rekeyQuietly() { entries[at] = { key: 'k' + next++, path: entries[at].path }; },
  };
  const goBack = (fallback, skip) => {
    const choice = decideBack(trail.previous(), fallback, skip);
    if (choice.kind === 'back') router.back(); else router.replace(choice.href);
  };
  return { router, goBack, here: () => entries[at].path, length: () => entries.length };
}

// The buttons, as the pages wire them.
const practiceBack = (t, id) => t.goBack('/guide/' + id);
const guideBack = (t, id, folderId) => t.goBack(folderId ? '/folder/' + folderId : '/library', previous => isToolOf(previous, id));

test('Practice → Back → guide → Back reaches the class, not Practice again', () => {
  const t = tab('/folder/music');
  t.router.push('/guide/g1');
  t.router.push('/practice/g1');
  practiceBack(t, 'g1');
  assert.equal(t.here(), '/guide/g1');
  guideBack(t, 'g1', 'music');
  assert.equal(t.here(), '/folder/music');
});

test('pressing Back over and over always ends on the class or Library, never bouncing', () => {
  const t = tab('/home');
  t.router.push('/guide/g1');
  t.router.push('/practice/g1');
  const seen = [];
  for (let step = 0; step < 6 && t.here() !== '/home'; step += 1) {
    if (t.here().startsWith('/practice/')) practiceBack(t, 'g1');
    else guideBack(t, 'g1', null);
    seen.push(t.here());
  }
  assert.deepEqual(seen, ['/guide/g1', '/home']);
});

test('a guide reached from its own tool goes up to its class instead of back into the tool', () => {
  // Practice opened first (a link from the Tutor), then the guide pushed from there.
  const t = tab('/practice/g1');
  t.router.push('/guide/g1');
  guideBack(t, 'g1', 'music');
  assert.equal(t.here(), '/folder/music');
  // And from the class, nothing points back into the loop.
  assert.equal(t.length(), 2);
});

test('opened fresh (no page before it in the app), Practice goes to its guide and the guide to Library', () => {
  const t = tab('/practice/g1');
  practiceBack(t, 'g1');
  assert.equal(t.here(), '/guide/g1');
  guideBack(t, 'g1', null);
  assert.equal(t.here(), '/library');
  assert.equal(t.length(), 1, 'Back replaced the page instead of adding one');
});

test('Practice opened from the class page goes back to the class', () => {
  const t = tab('/folder/music');
  t.router.push('/practice/g1');
  practiceBack(t, 'g1');
  assert.equal(t.here(), '/folder/music');
});

test('a replace (Practice tidying its address) keeps where the page came from', () => {
  const t = tab('/guide/g1');
  t.router.push('/practice/g1?problem=3');
  t.router.replace('/practice/g1');
  practiceBack(t, 'g1');
  assert.equal(t.here(), '/guide/g1');
});

test('a reload of the guide keeps where it came from (FB2-1 review: the reloaded entry gets a new key)', () => {
  // Practice first, then the guide opened from it (a link), then a reload of the guide.
  const t = tab('/folder/music');
  t.router.push('/practice/g1');
  t.router.push('/guide/g1');
  t.router.reload();
  guideBack(t, 'g1', 'music');
  assert.equal(t.here(), '/folder/music');
});

test('Back into an entry whose key the trail never saw goes up, not back into the loop', () => {
  const t = tab('/folder/music');
  t.router.push('/guide/g1');
  t.router.rekeyQuietly();
  t.router.push('/practice/g1');
  practiceBack(t, 'g1');
  assert.equal(t.here(), '/guide/g1');
  guideBack(t, 'g1', 'music');
  assert.equal(t.here(), '/folder/music');
});

test('isToolOf matches only this guide\'s tools', () => {
  assert.ok(isToolOf('/practice/g1', 'g1'));
  assert.ok(isToolOf('/quiz/g1?check=1', 'g1'));
  assert.ok(isToolOf('/flashcards/study?guideId=g1', 'g1'));
  assert.ok(isToolOf('/learn/g1', 'g1'));
  assert.ok(!isToolOf('/practice/g2', 'g1'));
  assert.ok(!isToolOf('/guide/g1', 'g1'));
  assert.ok(!isToolOf('/folder/g1', 'g1'));
});

test('the trail survives a reload (sessionStorage) and forgets old entries', () => {
  const one = createTrail();
  one.record('a', '/home');
  one.record('b', '/guide/g1');
  const two = createTrail(JSON.parse(JSON.stringify(one.snapshot())));
  two.record('b', '/guide/g1');
  assert.equal(two.previous(), '/home');
  for (let i = 0; i < 100; i += 1) two.record('x' + i, '/p' + i);
  assert.ok(Object.keys(two.snapshot().entries).length <= 60);
  assert.equal(two.previous(), '/p98');
});

test('no study tool pushes its guide from Back, and the guide does not guess from history.length', () => {
  const files = ['components/PracticeWorkspace.js', 'pages/guide/[id].js', 'pages/sets/[id].js', 'pages/nclex/[guideId].js', 'pages/play/[guideId].js', 'pages/flashcards/study.js', 'pages/learn/[guideId].js', 'pages/quiz/[guideId].js'];
  for (const file of files) {
    const source = readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    assert.ok(!/history\.length > 1 \? router\.back\(\)/.test(source), file + ' still guesses from history.length');
    // Saving a shared set as your own opens your copy: a step forward, not Back.
    if (file !== 'pages/sets/[id].js') assert.ok(!/router\.push\(\(?(?:viewer \? '\/sets\/' : )?'\/guide\/' \+ guideId\)?\)/.test(source), file + ' still pushes the guide');
    assert.match(source, /lib\/navBack\.mjs/, file + ' does not use lib/navBack.mjs');
  }
  assert.match(readFileSync(new URL('../pages/_app.js', import.meta.url), 'utf8'), /installNavTrail\(router\)/);
});
