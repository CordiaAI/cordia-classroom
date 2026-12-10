import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { classFromPath, defaultSheetClass, ownedClass, setSheetScopeClass, getSheetScopeClass } from '../lib/sheetClass.mjs';

const source = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('a class page defaults the New sheet to its class', () => {
  assert.equal(classFromPath('/folder/abc-123'), 'abc-123');
  assert.equal(defaultSheetClass({ pathname: '/folder/abc-123' }), 'abc-123');
});

test('other pages with no class scope default to None', () => {
  for (const pathname of ['/home', '/library', '/folder', '/folder/a/b', '/guide/5', '']) assert.equal(classFromPath(pathname), '');
  assert.equal(defaultSheetClass({ pathname: '/home' }), '');
});

test('a class-scoped chat on /home defaults to that class; an explicit class wins', () => {
  assert.equal(defaultSheetClass({ pathname: '/home', scope: '7' }), '7');
  assert.equal(defaultSheetClass({ pathname: '/folder/3', explicit: '9' }), '9');
  setSheetScopeClass(12);
  assert.equal(getSheetScopeClass(), '12');
  setSheetScopeClass('');
  assert.equal(getSheetScopeClass(), '');
});

test('never defaults to a class the student does not own', () => {
  const mine = [{ id: 1 }, { id: '2' }];
  assert.equal(ownedClass('2', mine), '2');
  assert.equal(ownedClass(1, mine), '1');
  assert.equal(ownedClass('99', mine), '');
  assert.equal(ownedClass('', mine), '');
});

test('wiring: openNewSheet defaults the class, the sheet applies and validates it, home sets the scope', async () => {
  const [sheet, component, home] = await Promise.all([source('lib/newSheet.js'), source('components/NewSheet.js'), source('pages/home.js')]);
  assert.match(sheet, /defaultSheetClass\(/);
  assert.match(component, /setFolderId\(event\.detail\?\.folderId/);
  assert.match(component, /ownedClass\(current, list\)/);
  assert.match(home, /setSheetScopeClass\(chipId/);
});
