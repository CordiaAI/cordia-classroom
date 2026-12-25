// FLOATING-GLASS: every menu, popover, dropdown, listbox, tooltip and sheet is dense glass (docs/GLASS.md section 6),
// never an opaque white or near-white fill. Scans web/styles/*.css and the <style jsx> blocks in components and pages.
// Solid, a look and reduced transparency keep a solid fill on purpose, so rules scoped to them are skipped.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const web = new URL('..', import.meta.url).pathname;
const FLOATING = /(menu|popover|dropdown|tooltip|listbox|suggest|search-results|select-options|\.c-sheet|\.c-tip|\.c-shell-tip|\.kmap-tip|\.pc-tip|\.feedback-modal|\.upgrade-dialog|\.miy-sheet)/;
// A row or label inside a menu is not the floating surface.
const PART = /(menu-wrap|menu-label|menu-meta|menu-text|menu-note|menu-back|menu-head|menu-detail|menu-trigger|menu-btn|chat-home-menu|sb-menu|cc-menu|shell-menu-|sn-notes-dropdown-(trigger|header)|-trigger|\[role='menuitem'\]|\[role='option'\]|\boption\b|\bbutton\b|\bsvg\b|\blucide\b|\bhr\b|\bspan\b|\bli\b|\bp\b|\bh[1-6]\b|\bstrong\b|\binput\b|\ba\b)/;
const SCOPED_SOLID = /(data-glass=.solid.|data-look|prefers-reduced-transparency|:not\(\[data-glass|@supports not)/;

function files(dir, ext, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next' || name === 'tests') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, ext, out);
    else if (ext.some(e => name.endsWith(e))) out.push(path);
  }
  return out;
}

// Drop @media / @supports blocks that are about solid or reduced-transparency fallbacks (balanced braces).
function withoutFallbacks(text) {
  let out = '';
  for (let i = 0; i < text.length;) {
    const at = text.slice(i).search(/@(media|supports)[^{]*\{/);
    if (at < 0) { out += text.slice(i); break; }
    const start = i + at;
    out += text.slice(i, start);
    const open = text.indexOf('{', start);
    const head = text.slice(start, open);
    let depth = 1, j = open + 1;
    while (j < text.length && depth) { if (text[j] === '{') depth++; else if (text[j] === '}') depth--; j++; }
    out += SCOPED_SOLID.test(head) ? '' : text.slice(start, j);
    i = j;
  }
  return out;
}

const SOLID_TOKENS = /var\(--(surface-card|surface-raised|surface|card|bg-primary|bg-secondary|canvas|glass-solid|lg-menu|lg-fill-menu|surface-solid|white)\b/;
function nearWhiteRgb(text) {
  const m = text.match(/rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)/);
  return !!m && [m[1], m[2], m[3]].every(n => Number(n) >= 240);
}
function badFill(value, menuList = true) {
  const v = value.replace(/\s+/g, ' ').trim().toLowerCase();
  if (/^(#fff|#ffffff|white)\b/.test(v) || /\b(#fff|#ffffff|white)\s*(,|$|\))/.test(v) && !/gradient|color-mix/.test(v)) return 'white';
  const rgb = v.match(/rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)(?:\s*[,/]\s*([\d.]+))?\s*\)/);
  if (rgb && !/gradient|color-mix/.test(v)) {
    const [r, g, b] = [rgb[1], rgb[2], rgb[3]].map(Number);
    const a = rgb[4] === undefined ? 1 : Number(rgb[4]);
    if (r >= 240 && g >= 240 && b >= 240 && a >= 0.85) return 'near-white';
  }
  // A near-white fill kept at 90% or more reads as a white card however much frost sits under it.
  const mix = v.match(/color-mix\(in srgb, (.+?) (\d+(?:\.\d+)?)%, transparent\)/);
  if (menuList && mix && Number(mix[2]) >= 90 && (/var\(--lg-fill-menu\)|#f{3}\b|#f{6}\b|white/.test(mix[1]) || nearWhiteRgb(mix[1]))) return 'near-white at 90% or more';
  if (SOLID_TOKENS.test(v) && !/color-mix/.test(v)) return 'solid card token';
  return '';
}

export function scan(text, source) {
  const hits = [];
  for (const match of withoutFallbacks(text).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = match[1].replace(/\/\*[\s\S]*?\*\//g, '').trim();
    if (!FLOATING.test(selector) || SCOPED_SOLID.test(selector)) continue;
    // Only the floating surface itself: skip selectors whose last compound is a row or part.
    const last = selector.split(',').map(s => s.trim()).filter(s => FLOATING.test(s) && !SCOPED_SOLID.test(s)).filter(s => !PART.test(s.split(/\s+|>/).pop().replace(/:[\w-]+(\([^)]*\))?/g, '')));
    if (!last.length) continue;
    for (const decl of match[2].split(';')) {
      const m = decl.match(/^\s*(background(?:-color)?)\s*:\s*([\s\S]+)$/);
      if (!m) continue;
      // Dialogs and tooltips keep a dense fill on purpose (people type and read in them); a menu or list does not.
      const why = badFill(m[2].replace(/!important/, ''), /(menu|popover|dropdown|suggest|listbox|search-results|select-options)/.test(last[0]) && !/(tip|modal|dialog|sheet)/.test(last[0]));
      if (why) hits.push(`${source}: ${last[0].split('\n').pop().slice(0, 80)} { ${m[1]}: ${m[2].trim().slice(0, 60)} } is ${why}`);
    }
  }
  return hits;
}

test('no floating surface is an opaque white or card fill', () => {
  const hits = [];
  for (const path of files(web, ['.css', '.js'])) {
    const text = readFileSync(path, 'utf8');
    if (path.endsWith('.js') && !/<style/.test(text)) continue;
    hits.push(...scan(text, path.replace(web, '')));
  }
  assert.deepEqual(hits, []);
});

test('the shared menu sheet draws one dense frost for every floating list', () => {
  const css = readFileSync(join(web, 'styles/glass-menus.css'), 'utf8');
  for (const name of ['.c-menu', '.tutor-select-options', '.cls-suggest', '.ins-suggest', '.profile-menu', '.context-menu', '.class-guide-popover']) {
    assert.ok(css.includes(name), `${name} is on the shared menu surface`);
  }
  assert.match(css, /background: var\(--glass-sheen\), var\(--menu-frost\) !important/);
  const tokens = readFileSync(join(web, 'styles/tokens.css'), 'utf8');
  // The menu is the sidebar's glass: the pane fill and the pane frost, with no colour of its own.
  assert.match(tokens, /--menu-frost: linear-gradient\(var\(--glass-fill\), var\(--glass-fill\)\);/);
  assert.match(tokens, /--menu-frost-dense: linear-gradient\(var\(--glass-fill-strong\), var\(--glass-fill-strong\)\);/);
  assert.ok(!/--menu-frost-(fill|pct)/.test(tokens), 'the menu has no tint or alpha of its own');
  // The highlight menu floats over the text being read: it keeps the denser pane level.
  assert.match(css, /\.hl-menu \{ background: var\(--glass-sheen\), var\(--menu-frost-dense\) !important; \}/);
  assert.match(css, /-webkit-backdrop-filter: var\(--glass-blur\) !important;\n\s*backdrop-filter: var\(--glass-blur\) !important/);
  assert.match(css, /min-height: 44px/);
});

// The menu wears the sidebar's recipe, token for token: the sidebar is var(--glass-sheen), var(--surface-sidebar) (= --glass-fill) over
// var(--glass-blur), so the menu's fill and frost resolve to the same tokens and take the colour of whatever is behind.
test('menus use the sidebar glass tokens', () => {
  const tokens = readFileSync(join(web, 'styles/tokens.css'), 'utf8');
  const glass = readFileSync(join(web, 'styles/glass.css'), 'utf8');
  const menus = readFileSync(join(web, 'styles/glass-menus.css'), 'utf8');
  assert.match(tokens, /--surface-sidebar: var\(--glass-fill\);/);
  assert.match(glass, /\.c-side \{ background: var\(--glass-sheen\), var\(--surface-sidebar\) !important; \}/);
  assert.match(glass, /\.c-side[^{]*\{[^}]*backdrop-filter: var\(--glass-blur\)/);
  assert.match(tokens, /--menu-frost: linear-gradient\(var\(--glass-fill\), var\(--glass-fill\)\)/);
  assert.match(menus, /background: var\(--glass-sheen\), var\(--menu-frost\) !important/);
  assert.match(menus, /backdrop-filter: var\(--glass-blur\) !important/);
  assert.ok(!/rgb\(196, 214, 236\)/.test(tokens + menus), 'no fixed tint');
});

test('the scanner catches the fills it is meant to', () => {
  for (const bad of ['color-mix(in srgb, var(--lg-fill-menu) 92%, transparent)', 'color-mix(in srgb, rgb(250, 251, 249) 90%, transparent)', 'rgba(248, 249, 247, 0.92)', 'rgba(250, 250, 250, 0.9)']) {
    assert.ok(scan(`.x-menu { background: ${bad}; }`, 't').length, bad);
  }
  assert.deepEqual(scan('.x-menu { background: var(--glass-sheen), var(--menu-frost); }', 't'), []);
  for (const bad of ['#fff', '#FFFFFF', 'white', 'rgb(255,255,255)', 'rgba(250, 250, 250, 0.9)', 'var(--surface-card)', 'var(--surface-raised)', 'var(--lg-menu)']) {
    assert.ok(scan(`.x-menu { background: ${bad}; }`, 't').length, bad);
  }
  for (const ok of ['transparent', 'var(--glass-sheen), color-mix(in srgb, var(--lg-fill-menu) 72%, transparent)', 'rgba(255, 255, 255, 0.4)', 'var(--lift-pane)']) {
    assert.deepEqual(scan(`.x-menu { background: ${ok}; }`, 't'), [], ok);
  }
  assert.deepEqual(scan('@media (prefers-reduced-transparency: reduce) { .x-menu { background: #fff; } }', 't'), []);
});

test('a menu grows out of its button (and is instant from the keyboard), and a destructive row keeps clear of the safe ones', () => {
  const css = readFileSync(join(web, 'styles/glass-menus.css'), 'utf8');
  const motion = readFileSync(join(web, 'styles/controls-motion.css'), 'utf8');
  assert.match(motion, /transform-origin: var\(--grow-from, 50% 0\); animation: menu-grow/);
  assert.match(motion, /\.is-instant:not\(\.composer-tools\) \{ animation: none; \}/);
  for (const file of ['Menu', 'ShellMenu', 'AccountMenu', 'TutorSelect', 'calendar/parts']) {
    assert.match(readFileSync(join(web, `components/${file}.js`), 'utf8'), /growOrigin\(/, `${file} says where its button is`);
  }
  assert.match(css, /\.c-menu \[role='menuitem'\]\.is-danger, \.context-menu-danger\) \{ margin-top: 6px; \}/);
});
