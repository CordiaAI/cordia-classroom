// A class a component puts on the page must have a style somewhere. #407 deleted rules that Practice, the quiz cards
// and NCLEX still used, and nothing failed. This reads every className in components/ and pages/ (plain strings,
// templates, conditions and same-file helpers) and looks each class up in web/styles/*.css and the pages' own
// <style> blocks. A class name finished at runtime ('practice-token-' + kind) needs one class with that beginning.
// Classes that only come from data or another file's helper can't be read this way.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import postcss from 'postcss';

const { parse } = createRequire(import.meta.url)('next/dist/compiled/babel/parser');
const web = new URL('../', import.meta.url).pathname;
const DYNAMIC = '\0';

// Used on purpose without a style of their own: a hook for tests, the walkthrough or a script, or a second name on an
// element another class already styles. Add one here only when the element looks right without it.
const NO_STYLE = new Set([
  'about-skip', 'adm', 'ag-scrim', 'agent-cursor-live', 'auth-phone-btn', 'bg-drag', 'c-confetti', 'c-icon-btn--sm',
  'c-toggle-label', 'cal-view--*', 'calendar-page', 'cc-meta', 'cg', 'cg-done', 'cls-new-school', 'cls-page', 'cm',
  'cp', 'crp-member', 'cursor-speed-picker', 'cw', 'cw-plan', 'delete-unsent', 'fb-seg', 'feedback-add-shot',
  'guide-starred', 'guide-update', 'has-ends', 'idb-q', 'ins-school', 'is-above', 'is-b', 'is-crisis', 'is-end', 'is-good',
  'is-person', 'is-size', 'is-starred', 'is-start', 'is-sub', 'is-todo', 'is-tutor', 'is-working', 'is-zoom',
  'kmap-empty', 'l0', 'lib-mine', 'mem-clear', 'mic-help', 'miy-theme', 'mo-head', 'mo-study-count', 'nb-dups',
  'nb-side', 'ov-step', 'pc-note', 'plan-card-pro', 'pq-body', 'pq-date', 'pq-name', 'pq-score', 'pq-version',
  'practice-token-symbol', 'quiz-ask', 'quiz-next', 'quiz-remember', 'review-later', 'settings-phone', 'sq-card',
  // In open pull requests, not on main yet.
  'cordia-tutor-body', 'cv-stats', 'msg-action-label', 'msg-edit',
]);

const files = dir => readdirSync(web + dir, { recursive: true, encoding: 'utf8' })
  .filter(name => name.endsWith('.js') && !(dir === 'pages' && name.startsWith('api/'))).map(name => `${dir}/${name}`);
const sources = ['components', 'pages'].flatMap(files).map(name => {
  const code = readFileSync(web + name, 'utf8');
  return { name, ast: parse(code, { sourceType: 'module', plugins: ['jsx'] }).program };
});

function walk(node, visit) {
  if (!node || typeof node.type !== 'string') return;
  visit(node);
  for (const key of Object.keys(node)) {
    const value = node[key];
    if (Array.isArray(value)) value.forEach(child => walk(child, visit));
    else if (value && typeof value.type === 'string') walk(value, visit);
  }
}

// The values an expression can take, each at least once (not every combination). DYNAMIC stands for what can't be read.
function values(node, scope, seen = new Set()) {
  const read = child => values(child, scope, seen);
  const join = lists => Array.from({ length: Math.max(1, ...lists.map(list => list.length)) }, (_, i) => lists.map(list => list[i % list.length]).join(''));
  const follow = name => {
    if (!scope.has(name) || seen.has(name)) return [DYNAMIC];
    return scope.get(name).flatMap(child => values(child, scope, new Set(seen).add(name)));
  };
  switch (node?.type) {
    case 'StringLiteral': return [node.value];
    case 'NullLiteral': case 'BooleanLiteral': return [''];
    case 'JSXExpressionContainer': case 'ParenthesizedExpression': return read(node.expression);
    case 'TemplateLiteral': return join(node.quasis.flatMap((quasi, i) => [[quasi.value.cooked], ...(node.expressions[i] ? [read(node.expressions[i])] : [])]));
    case 'BinaryExpression': return node.operator === '+' ? join([read(node.left), read(node.right)]) : [DYNAMIC];
    case 'ConditionalExpression': return [...read(node.consequent), ...read(node.alternate)];
    case 'LogicalExpression': return node.operator === '&&' ? ['', ...read(node.right)] : [...read(node.left), ...read(node.right)];
    case 'ArrayExpression': return node.elements.flatMap(child => (child ? read(child) : []));
    case 'ObjectExpression': return node.properties.flatMap(property => (property.value ? read(property.value) : []));
    case 'Identifier': return node.name === 'undefined' ? [''] : follow(node.name);
    case 'MemberExpression': return node.object.type === 'Identifier' && node.computed ? follow(node.object.name) : [DYNAMIC];
    case 'CallExpression':
      if (node.callee.type === 'Identifier') return follow(node.callee.name);
      return node.callee.type === 'MemberExpression' && ['join', 'filter', 'trim', 'concat'].includes(node.callee.property.name)
        ? [...read(node.callee.object), ...(node.callee.property.name === 'concat' ? node.arguments.flatMap(read) : [])] : [DYNAMIC];
    default: return [DYNAMIC];
  }
}

// Every name in a file with what it can be: a constant's value, or what a function returns.
function scopeOf(ast) {
  const scope = new Map();
  const add = (name, nodes) => scope.set(name, [...(scope.get(name) || []), ...nodes]);
  const returns = fn => {
    if (fn.body.type !== 'BlockStatement') return [fn.body];
    const found = [];
    walk(fn.body, node => { if (node.type === 'ReturnStatement' && node.argument) found.push(node.argument); });
    return found;
  };
  walk(ast, node => {
    if (node.type === 'FunctionDeclaration' && node.id) add(node.id.name, returns(node));
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.init) {
      add(node.id.name, /Function/.test(node.init.type) ? returns(node.init) : [node.init]);
    }
  });
  return scope;
}

const used = new Map();
for (const { name, ast } of sources) {
  const scope = scopeOf(ast);
  walk(ast, node => {
    if (node.type !== 'JSXAttribute' || node.name.name !== 'className' || !node.value) return;
    for (const value of values(node.value, scope)) {
      for (const token of value.split(/\s+/)) {
        const at = token.indexOf(DYNAMIC);
        const key = at < 0 ? token : token.slice(0, at) + '*';
        if (/^[a-z][\w-]*\*?$/i.test(key)) used.set(key, (used.get(key) || new Set()).add(name));
      }
    }
  });
}

const sheets = readdirSync(web + 'styles').filter(name => name.endsWith('.css')).map(name => postcss.parse(readFileSync(web + 'styles/' + name, 'utf8')));
const styled = new Set();
const addClasses = text => { for (const match of text.matchAll(/\.(-?[a-z_][\w-]*)/gi)) styled.add(match[1]); };
sheets.forEach(sheet => sheet.walkRules(rule => addClasses(rule.selector)));
for (const { ast } of sources) {
  walk(ast, node => { if (node.type === 'TemplateLiteral' && node.quasis.some(quasi => /\{[^}]*:/.test(quasi.value.raw))) node.quasis.forEach(quasi => addClasses(quasi.value.raw)); });
}
const hasStyle = key => (key.endsWith('*') ? [...styled].some(name => name.startsWith(key.slice(0, -1))) : styled.has(key));

test('every class a component uses has a style', () => {
  assert.ok(used.size > 1000, `the scan reads the components: ${used.size}`);
  for (const known of ['practice-board', 'practice-token-*', 'retain-slot', 'retain-cloze-blank', 'nclex-sata-checkbox', 'missed', 'quiz-score']) assert.ok(used.has(known), `the scan finds ${known}`);
  const missing = [...used].filter(([key]) => !hasStyle(key) && !NO_STYLE.has(key)).map(([key, names]) => `.${key} (${[...names].join(', ')})`);
  assert.deepEqual(missing, [], 'classes with no rule in web/styles or a <style> block');
});

// A class can keep its colours and lose its shape, as .practice-board did. These are the parts whose layout the page
// can't work without; each must still be declared for exactly that selector, outside a media query.
test('the answer screens keep the layout they depend on', () => {
  const declared = (selector, property) => {
    let value;
    sheets.forEach(sheet => sheet.walkRules(rule => {
      if (rule.parent.type === 'root' && rule.selectors.includes(selector)) rule.walkDecls(property, decl => { value = decl.value; });
    }));
    return value;
  };
  for (const [selector, property, expected] of [
    ['.practice-board', 'position', /^relative$/],
    ['.practice-board', 'min-height', /^\d+px$/],
    ['.practice-board > canvas', 'position', /^absolute$/],
    ['.practice-board > textarea', 'position', /^absolute$/],
    ['.practice-token', 'position', /^absolute$/],
    ['.practice-layout', 'display', /^grid$/],
    ['.practice-source-answer.is-blurred', 'filter', /blur/],
    ['.retain-match-row', 'display', /^grid$/],
    ['.practice-problem-panel', 'overflow', /^hidden$/],
    ['.practice-evaluation.correct', 'background', /state-right-fill/],
    ['.quiz-question-card', 'max-width', /px$/],
    ['.retain-feedback', 'padding', /px/],
    ['.retain-fill-input.wrong', 'background', /state-wrong-fill/],
    ['.progress-bar-container', 'height', /px$/],
    ['.progress-bar-fill', 'height', /^100%$/],
  ]) assert.match(String(declared(selector, property)), expected, `${selector} { ${property} }`);
});

test('every animation the styles play has its keyframes', () => {
  const frames = new Set();
  const played = new Set();
  sheets.forEach(sheet => {
    sheet.walkAtRules('keyframes', rule => { frames.add(rule.params); });
    sheet.walkDecls(/^animation(-name)?$/, decl => {
      for (const [name] of decl.value.replace(/[\w-]+\([^)]*(\([^)]*\))*[^)]*\)/g, ' ').matchAll(/(?<![\w.-])[a-z][\w-]*/gi)) played.add(name);
    });
  });
  const words = new Set(['none', 'both', 'forwards', 'backwards', 'infinite', 'alternate', 'alternate-reverse', 'reverse', 'normal', 'running', 'paused', 'linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out', 'step-start', 'step-end', 'important', 'inherit', 'initial', 'unset']);
  assert.deepEqual([...played].filter(name => !words.has(name) && !frames.has(name)), []);
});
