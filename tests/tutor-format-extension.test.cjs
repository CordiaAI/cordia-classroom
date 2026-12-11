// The side panel's answer formatter (extension/tutor-chat.js renderAnswer), run against a tiny fake DOM.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class Node_ {
  constructor(tag) { this.tag = tag; this.className = ''; this.children = []; this.textContent = ''; }
  appendChild(child) { this.children.push(child); return child; }
  append(...kids) { kids.forEach(kid => this.appendChild(kid)); }
  setAttribute() {}
  get text() { return this.textContent + this.children.map(child => child.text).join(''); }
}
const document = {
  createElement: tag => new Node_(tag),
  createElementNS: tag => new Node_(tag),
  createTextNode: text => Object.assign(new Node_('#text'), { textContent: text }),
};
const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'extension', 'tutor-chat.js'), 'utf8'), { window, document, Math, Object, String });

// Each rendered line as "className:text" ("" className = plain paragraph); steps as "step:<title>" then their children.
function render(text) {
  const root = new Node_('div');
  window.CordiaTutorChat.renderAnswer(root, text);
  const out = [];
  const walk = node => node.children.forEach(child => {
    if (child.className === 'tutor-step') { walk(child.children[1]); return; }
    out.push(`${child.className}:${child.text}`);
  });
  walk(root);
  return out;
}

test('a quote inside a list item is a note without the ">"', () => {
  assert.deepEqual(render('- > RuBisCO attaches CO₂\n* > star\n  - > nested\n• > dot'),
    ['tutor-note:RuBisCO attaches CO₂', 'tutor-note:star', 'tutor-note:nested', 'tutor-note:dot']);
  assert.deepEqual(render('1. > t'), ['tutor-step-title:t']);
});

test('a ">" that is content stays literal', () => {
  assert.deepEqual(render('- x > 5\n- a -> b\n- -> start\n- >5\n- a > b > c'),
    ['tutor-bullet:x > 5', 'tutor-bullet:a -> b', 'tutor-bullet:-> start', 'tutor-bullet:>5', 'tutor-bullet:a > b > c']);
  assert.deepEqual(render('- >'), ['tutor-bullet:>']);
});

test('a top-level quote is unchanged and markup stays text', () => {
  assert.deepEqual(render('> top quote\nplain'), ['tutor-note:top quote', ':plain']);
  assert.deepEqual(render('- > <img src=x onerror=alert(1)>'), ['tutor-note:<img src=x onerror=alert(1)>']);
});
