// Pictures on flashcards: which URLs a card may show, which picture a Learn/Quiz/print question gets, and what
// Make a visual asks the engine to draw.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isCardImage } from '../lib/cardImageUrl.mjs';
import { cardVisualAsk, frontPictures, pictureFor, questionKey, withPictures } from '../lib/cardPictures.mjs';

const DB = 'https://db.example.co/storage/v1/object/public';
const PHOTO = `${DB}/card-images/11111111-2222-4333-8444-555555555555/9b2f3c1e-1111-4222-8333-444455556666.webp`;
const KEY = 'ab' + 'c'.repeat(62);
const LIGHT = `${DB}/visuals/ab/${KEY}/0.svg`;
const DARK = `${DB}/visuals/ab/${KEY}/1.svg`;

test('a card shows Cordia\'s stored photos and visuals, nothing else', () => {
  for (const url of [PHOTO, LIGHT, DARK, 'data:image/png;base64,iVBORw0KGgo=']) assert.ok(isCardImage(url), url);
  for (const url of [
    'https://evil.example.com/x.png',
    `${DB}/visuals/ab/${KEY}/0.svg?x=1`,
    `${DB}/visuals/ab/notahash/0.svg`,
    `${DB}/wallpapers/u/x.webp`,
    'data:image/svg+xml;base64,PHN2Zz4=',
    'javascript:alert(1)',
    '',
  ]) assert.ok(!isCardImage(url), url);
});

test('a question gets the picture on its card\'s front: by idea, else by the same question', () => {
  const cards = [
    { idea_id: 'idea001', front: 'Nephron', back: 'The kidney\'s filtering unit', front_image: LIGHT, front_image_dark: DARK },
    { front: 'What is chiaroscuro?', back: 'Strong light and dark contrast', front_image: PHOTO },
    { front: 'Consideration', back: 'Value exchanged', image: PHOTO }, // back only: would show the answer
    { front: 'Bad', back: 'x', front_image: 'https://evil.example.com/x.png' },
  ];
  const questions = [
    { idea_id: 'idea001', question: 'What does the nephron do?' },
    { question: '  what is CHIAROSCURO ' },
    { question: 'Consideration' },
    { question: 'Bad' },
  ];
  const out = withPictures(questions, cards, isCardImage);
  assert.deepEqual(out[0].picture, { src: LIGHT, dark: DARK });
  assert.deepEqual(out[1].picture, { src: PHOTO, dark: '' });
  assert.equal(out[2].picture, undefined);
  assert.equal(out[3].picture, undefined);
  assert.equal(out[2], questions[2], 'questions without a picture are the same objects');
  assert.equal(withPictures(questions, [], isCardImage), questions);
  assert.equal(questionKey('What is X?'), 'what is x');
  assert.deepEqual(pictureFor(frontPictures(cards, isCardImage), { question: 'nephron' }), { src: LIGHT, dark: DARK });
  // Same idea, but the front is the answer: its drawing (labeled Nephron) would give it away.
  assert.equal(pictureFor(frontPictures(cards, isCardImage), { idea_id: 'idea001', question: 'Which structure filters blood in the kidney?' }), null);
  assert.equal(pictureFor(frontPictures(cards, isCardImage), { idea_id: 'idea001', question: 'What are nephrons made of?' }), null, 'whole words only');
});

test('Make a visual draws the side, with the other side as context, or what the student typed', () => {
  assert.deepEqual(cardVisualAsk({ side: ' Mitosis ', other: 'Cell division' }), { text: 'Mitosis', context: 'Cell division', request: '' });
  assert.deepEqual(cardVisualAsk({ side: 'Mitosis', other: 'Cell division', prompt: 'the four stages in order' }), { text: 'the four stages in order', context: 'Mitosis\nCell division', request: 'the four stages in order' });
  assert.deepEqual(cardVisualAsk({ prompt: 'a nephron' }), { text: 'a nephron', context: '', request: 'a nephron' });
});

test('every place a card or its question shows uses CardPicture with the dark drawing', () => {
  const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  assert.match(read('components/FlashcardViewer.js'), /<CardPicture src=\{card\?\.front_image\} dark=\{card\?\.front_image_dark\}/);
  assert.match(read('components/FlashcardViewer.js'), /<CardPicture src=\{card\?\.image\} dark=\{card\?\.image_dark\}/);
  assert.match(read('components/BlockGame.js'), /dark=\{card\.front_image_dark\}/);
  assert.equal((read('components/RetainCards.js').match(/<CardPicture src=\{question\.picture\?\.src\}/g) || []).length, 4);
  assert.match(read('pages/learn/[guideId].js'), /withPictures\(/);
  assert.match(read('pages/quiz/[guideId].js'), /withPictures\(data\.questions, cards,/);
  assert.match(read('pages/print/quiz/[id].js'), /<QuestionPicture item=\{item\} \/>/);
  assert.match(read('lib/guideCreate.js'), /front_image_dark: pair\.frontImageDark/);
  assert.match(read('lib/studyQueue.mjs'), /front_image_dark: card\.front_image_dark/);
  // Make a visual is a form in a portal, opened from the New card sheet (also a form): React bubbles its submit
  // through the portal, so it must stop there or Make would save the card.
  assert.match(read('components/CardPhoto.js'), /onSubmit=\{event => \{ event\.preventDefault\(\); event\.stopPropagation\(\);/);
});

test('Make visuals: cards whose front has no picture yet, never more than the month has left or 20 at once', async () => {
  const { cardsToDraw, hasPlace, runSize, MAX_PER_RUN } = await import('../lib/cardVisualsPlan.mjs');
  const pairs = [
    { term: 'Nephron', definition: 'Filtering unit' },
    { term: 'Glomerulus', definition: 'Capillary tuft', frontImage: PHOTO },
    { term: 'ab', definition: 'too short to draw from' },
    { term: '  Loop of Henle ', definition: '' }, // half-written: not saved, so not drawn
    { term: 'nephron', definition: 'Same front again' }, // would pay twice for the same picture
    { term: 'Collecting duct', definition: 'Last stop' },
  ];
  assert.deepEqual(cardsToDraw(pairs), [
    { index: 0, term: 'Nephron', other: 'Filtering unit' },
    { index: 5, term: 'Collecting duct', other: 'Last stop' },
  ]);
  assert.deepEqual(cardsToDraw([{ term: 'Nephron', definition: 'a', frontImage: PHOTO }, { term: 'NEPHRON', definition: 'b' }]), [], 'a front already drawn is not drawn again');
  assert.ok(hasPlace(pairs, { index: 0, term: 'Nephron' }));
  assert.ok(hasPlace(pairs.slice(1).concat(pairs[0]), { index: 0, term: 'Nephron' }), 'found again after rows moved');
  assert.ok(!hasPlace([{ term: 'Nephron', frontImage: PHOTO }], { index: 0, term: 'Nephron' }), 'never over a picture added meanwhile');
  assert.ok(!hasPlace([{ term: 'Nephrons' }], { index: 0, term: 'Nephron' }), 'term edited: dropped');
  assert.equal(MAX_PER_RUN, 20);
  assert.equal(runSize(74, 200), 20, 'a big set draws 20 at a time');
  assert.equal(runSize(74, 7), 7, 'never more than the month has left');
  assert.equal(runSize(3, 200), 3);
  assert.equal(runSize(5, 0), 0);
  assert.equal(runSize(5, undefined), 0, 'unknown usage draws nothing');
});

test('Make a visual is labelled on every card editor, and Make visuals sits on Write cards and Edit guide', () => {
  const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  assert.match(read('components/CardPhoto.js'), /<Shapes size=\{18\} strokeWidth=\{1\.75\} aria-hidden="true" \/><span>Make a visual<\/span>/);
  assert.match(read('pages/create.js'), /<CardVisualsBulk pairs=\{manualPairs\} onPicture=\{placeVisual\}/);
  assert.doesNotMatch(read('pages/create.js'), /\{!isEdit && \(\s*<CardVisualsBulk/, 'not hidden on Edit guide');
});

test('A drawing fills its frame, and the row shows a readable picture that opens full size', () => {
  const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const picture = read('components/CardPicture.js');
  assert.match(picture, /\.card-pic\.is-drawing img \{ width: 100%; \}/, 'an SVG with only a viewBox is not left at 0px');
  const photo = read('components/CardPhoto.js');
  assert.match(photo, /size="preview" className="card-visual-preview"/, 'Make a visual previews full width');
  assert.match(photo, /<CardPicture src=\{value\} dark=\{dark\} size="row" \/>/, 'no tiny thumbnail on the row');
  assert.match(photo, /\.card-photo-remove \{ position: absolute; right: 6px; bottom: 6px;/, 'remove sits inside the picture');
  assert.match(photo, /function PictureSheet/);
});
