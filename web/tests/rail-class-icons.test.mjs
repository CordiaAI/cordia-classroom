import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { coverFor } from '../lib/coverDesign.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test("a class in the sidebar shows the class's cover icon, and its letters only without one", () => {
  const sidebar = read('components/Sidebar.js');
  assert.match(sidebar, /const cover = coverFor\(folder\);/, 'the same cover the class header reads');
  assert.match(sidebar, /icon: COVER_ICON_COMPONENTS\[cover\.icons\[0\]\] \? cover\.icons\[0\] : ''/);
  assert.match(read('components/SidebarClasses.js'), /<span className="c-side-initials">\{Icon \? <Icon size=\{20\}.*?\/> : item\.initials\}<\/span>/);
  assert.match(read('styles/system.css'), /\.c-side-initials > svg \{ display: block; width: 16px; height: 16px; \}/);
});

test('a chosen cover icon is the one the bubble gets; a class with none falls back to letters', () => {
  assert.equal(coverFor({ name: 'BUS 201', cover: { kind: 'design', color: 2, icons: ['Briefcase', 'Handshake'] } }).icons[0], 'Briefcase');
  // Without a saved design the cover's icons come from the class's name, as on its page; letters show only when
  // none is a known icon (an old saved design naming one this build doesn't draw).
  assert.ok(coverFor({ name: 'Intro to Biology' }).icons.length > 0);
});
