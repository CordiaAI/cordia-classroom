// A class's icon (feedback 60673488, lib/classIcon.mjs): picked from the course code and the name, no AI.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CLASS_ICONS, LETTERS, autoClassIcon, chosenIcon, classIconFor, codePrefixes, iconLabel, isClassIcon } from '../lib/classIcon.mjs';
import { classLabel } from '../lib/classLabel.js';
import { COVER_ICONS } from '../lib/coverDesign.mjs';

// What components/Sidebar.js passes: classLabel's code ('' when none) and its title.
const fromName = name => { const { title, code } = classLabel(name); return autoClassIcon(code, title || name); };

test('the set is 25 to 40 icons, each one the page can draw, with a label', () => {
  assert.ok(CLASS_ICONS.length >= 25 && CLASS_ICONS.length <= 40, String(CLASS_ICONS.length));
  assert.equal(new Set(CLASS_ICONS.map(item => item.key)).size, CLASS_ICONS.length);
  for (const { key, label } of CLASS_ICONS) { assert.ok(COVER_ICONS.includes(key), key); assert.ok(label, key); assert.equal(iconLabel(key), label); }
});

test('real-looking codes and names map to a subject', () => {
  assert.equal(autoClassIcon('BUS 150', 'Introduction to Business'), 'Briefcase');
  assert.equal(autoClassIcon('ACCT 201', 'Financial Accounting'), 'Calculator');
  assert.equal(autoClassIcon('NURS 310', 'Adult Health I'), 'Stethoscope');
  assert.equal(autoClassIcon('ENGL 101', 'English Composition I'), 'Feather');
  assert.equal(autoClassIcon('CHEM 1A', 'General Chemistry'), 'FlaskConical');
  assert.equal(autoClassIcon('MUS 101', 'Music Appreciation'), 'Music');
  assert.equal(autoClassIcon('CIS 110', 'Introduction to Computers'), 'Code');
  assert.equal(autoClassIcon('PSY 200', 'General Psychology'), 'Brain');
  assert.equal(autoClassIcon('MA 125', 'Calculus I'), 'Sigma');
  assert.equal(autoClassIcon('HIST 201', 'US History to 1877'), 'Landmark');
  assert.equal(autoClassIcon('SPAN 102', 'Elementary Spanish II'), 'Languages');
  assert.equal(autoClassIcon('PHIL 110', 'Ethics'), 'Lightbulb');
  assert.equal(autoClassIcon('EDU 220', 'Foundations of Teaching'), 'GraduationCap');
  assert.equal(autoClassIcon('KIN 100', 'Fitness for Life'), 'Dumbbell');
});

test('the name says more than the code: two BU classes get different icons', () => {
  assert.equal(autoClassIcon('BUS 150', 'Introduction to Business'), 'Briefcase');
  assert.equal(autoClassIcon('BUS 220', 'Business Law'), 'Scale');
  assert.equal(autoClassIcon('BUS 230', 'Business Statistics'), 'ChartPie');
  assert.equal(autoClassIcon('CS 210', 'Programming Languages'), 'Code');
});

test('the code decides when the name says nothing', () => {
  assert.equal(autoClassIcon('NURS 310', 'Seminar'), 'Stethoscope');
  assert.equal(autoClassIcon('', 'ACCT 201'), 'Calculator');
  assert.equal(autoClassIcon('', 'MUL 101'), 'Music');
  assert.equal(autoClassIcon('ART HIST 210', 'Seminar'), 'Palette');
  assert.equal(autoClassIcon('', 'EH-102-136'), 'Feather');
});

test('Canvas-style names go through classLabel the way the sidebar does', () => {
  assert.equal(fromName('MUL 101 MUL-101-102: Introduction to Music'), 'Music');
  assert.equal(fromName('EH 102: English Composition II'), 'Feather');
  assert.equal(fromName('NUR210: Adult Health'), 'Stethoscope');
  assert.equal(fromName('MA 125'), 'Sigma');
});

test('no match gives null, so the letters show', () => {
  assert.equal(autoClassIcon('', ''), null);
  assert.equal(autoClassIcon('', 'Miscellaneous'), null);
  assert.equal(autoClassIcon('ZZZ 100', 'Seminar'), null);
  assert.equal(autoClassIcon('', 'Notes'), null);
  assert.equal(autoClassIcon(undefined, undefined), null);
});

test('words match whole words only', () => {
  assert.equal(autoClassIcon('', 'Smartphone Gallery'), null); // "art" is not inside "smart"
  assert.equal(autoClassIcon('', 'Partial Orders'), null);
});

test('code prefixes', () => {
  assert.deepEqual(codePrefixes('NURS 310'), ['NURS']);
  assert.deepEqual(codePrefixes('ACCT201'), ['ACCT']);
  assert.deepEqual(codePrefixes('ART HIST 210'), ['ART', 'ARTHIST']);
  assert.deepEqual(codePrefixes('EH-102-136'), ['EH']);
  assert.deepEqual(codePrefixes('Biology'), []);
});

test("the student's choice wins over the automatic pick; 'letters' means letters", () => {
  const base = { code: 'BUS 150', name: 'Introduction to Business' };
  assert.equal(classIconFor(base), 'Briefcase');
  assert.equal(classIconFor({ ...base, chosen: 'Globe' }), 'Briefcase'); // not in the curated set: ignored
  assert.equal(classIconFor({ ...base, chosen: 'Music' }), 'Music');
  assert.equal(classIconFor({ ...base, chosen: LETTERS }), null);
  assert.equal(classIconFor({ code: '', name: 'Notes', chosen: 'Dna' }), 'Dna');
  assert.equal(classIconFor({ code: '', name: 'Notes' }), null);
  assert.equal(classIconFor(), null);
  assert.ok(isClassIcon('Dna') && !isClassIcon('Nope'));
});

test("a folder's saved choice is read from cover.icon, and nothing else on the cover matters", () => {
  assert.equal(chosenIcon({ cover: { kind: 'design', color: 2, icons: ['Music'], icon: 'Dna' } }), 'Dna');
  assert.equal(chosenIcon({ cover: { kind: 'design', color: 2, icons: ['Music'], icon: 'letters' } }), LETTERS);
  assert.equal(chosenIcon({ cover: { kind: 'design', color: 2, icons: ['Music'] } }), null);
  assert.equal(chosenIcon({ cover: { icon: 'Bogus' } }), null);
  assert.equal(chosenIcon({}), null);
  assert.equal(chosenIcon(null), null);
});
