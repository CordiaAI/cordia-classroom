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
function badFill(value) {
  const v = value.replace(/\s+/g, ' ').trim().toLowerCase();
  if (/^(#fff|#ffffff|white)\b/.test(v) || /\b(#fff|#ffffff|white)\s*(,|$|\))/.test(v) && !/gradient|color-mix/.test(v)) return 'white';
  const rgb = v.match(/rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)(?:\s*[,/]\s*([\d.]+))?\s*\)/);
  if (rgb && !/gradient|color-mix/.test(v)) {
    const [r, g, b] = [rgb[1], rgb[2], rgb[3]].map(Number);
    const a = rgb[4] === undefined ? 1 : Number(rgb[4]);
    if (r >= 240 && g >= 240 && b >= 240 && a > 0.85) return 'near-white';
  }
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
      const why = badFill(m[2].replace(/!important/, ''));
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
  assert.match(tokens, /--menu-frost: linear-gradient\(color-mix\(in srgb, var\(--lg-fill-menu\) var\(--menu-frost-pct\), transparent\)/);
  // Light lets the sky through (about half the fill); dark keeps a dense fill so light text holds 4.5:1 over a bright wallpaper.
  assert.match(tokens, /--lg-fill-menu: rgb\(250, 251, 249\);[^\n]*\n\s*--menu-frost-pct: 52%;/);
  assert.match(tokens, /--lg-fill-menu: rgb\(42, 42, 44\);\n\s*--menu-frost-pct: 88%;/);
  // The highlight menu floats over the text being read: it keeps the dense fill.
  assert.match(css, /\.hl-menu \{ background: var\(--glass-sheen\), var\(--menu-frost-dense\) !important; \}/);
  assert.match(css, /backdrop-filter: blur\(28px\) saturate\(120%\)/);
  assert.match(css, /min-height: 44px/);
});

test('the scanner catches the fills it is meant to', () => {
  for (const bad of ['#fff', '#FFFFFF', 'white', 'rgb(255,255,255)', 'rgba(250, 250, 250, 0.9)', 'var(--surface-card)', 'var(--surface-raised)', 'var(--lg-menu)']) {
    assert.ok(scan(`.x-menu { background: ${bad}; }`, 't').length, bad);
  }
  for (const ok of ['transparent', 'var(--glass-sheen), color-mix(in srgb, var(--lg-fill-menu) 72%, transparent)', 'rgba(255, 255, 255, 0.4)', 'var(--lift-pane)']) {
    assert.deepEqual(scan(`.x-menu { background: ${ok}; }`, 't'), [], ok);
  }
  assert.deepEqual(scan('@media (prefers-reduced-transparency: reduce) { .x-menu { background: #fff; } }', 't'), []);
});

test('a menu eases in from a slight scale, and a destructive row keeps clear of the safe ones', () => {
  const css = readFileSync(join(web, 'styles/glass-menus.css'), 'utf8');
  assert.match(css, /@keyframes glass-menu-in \{ from \{ opacity: 0; transform: translateY\(-4px\) scale\(0\.97\);/);
  assert.match(css, /\.c-menu \[role='menuitem'\]\.is-danger, \.context-menu-danger\) \{ margin-top: 6px; \}/);
});
