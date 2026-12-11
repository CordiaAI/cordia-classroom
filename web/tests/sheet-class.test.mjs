import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { classLoadResult, classFromPath, defaultSheetClass, ownedClass, setSheetScopeClass, getSheetScopeClass } from '../lib/sheetClass.mjs';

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
  assert.match(component, /classLoadResult\(folderIdRef\.current, data\)/);
  assert.match(component, /setFolderId\(result\.folderId\)/);
  assert.match(home, /setSheetScopeClass\(chipId/);
});

test('loading window: an unvalidated URL class is dropped once the list loads without it; an owned one is kept', () => {
  const list = { folders: [{ id: 'a' }, { id: 'b' }] };
  assert.deepEqual(classLoadResult('zzz', list), { state: 'ready', folders: list.folders, folderId: '' });
  assert.deepEqual(classLoadResult('b', list), { state: 'ready', folders: list.folders, folderId: 'b' });
  assert.equal(classLoadResult('', list).folderId, '');
});

test('failure path: the default is kept and the state says failed, so the server decides', () => {
  for (const data of [null, undefined, { detail: 'nope' }, { folders: null }]) {
    assert.deepEqual(classLoadResult('b', data), { state: 'failed', folders: [], folderId: 'b' });
  }
});

test('wiring: Create and auto-create wait for the class list; the select says Loading and a failure note shows', async () => {
  const component = await source('components/NewSheet.js');
  assert.match(component, /classState === 'loading'\) return; \/\/ held until the class is checked/);
  assert.match(component, /classState === 'loading'\}>/);
  assert.match(component, /Loading classes/);
  assert.match(component, /Couldn&rsquo;t load your classes/);
  assert.match(component, /loadFolders\(\)\.then\(settle, \(\) => settle\(null\)\)/);
});

test('the loading guard is inside create, newNote and trySample, so Enter and every other path waits', async () => {
  const component = await source('components/NewSheet.js');
  for (const name of ['async function create()', 'async function newNote()', 'function trySample()']) {
    const at = component.indexOf(name);
    assert.ok(at > 0, name);
    assert.ok(component.slice(at, at + name.length + 120).includes("if (classState === 'loading') return;"), name + ' lacks the guard');
  }
});
