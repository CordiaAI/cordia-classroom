// Runs a real component from web/components without a DOM: a small stand-in for React's hooks, and the modules it
// imports passed in (anything not passed becomes an inert stub). For tests of what a click or a key actually does.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const babel = require('next/dist/compiled/babel/core');
const compiled = new Map();
function compile(file) {
  if (!compiled.has(file)) compiled.set(file, babel.transformSync(readFileSync(new URL(`../../components/${file}`, import.meta.url), 'utf8'), {
    babelrc: false,
    configFile: false,
    presets: [[require('next/dist/compiled/babel/preset-react'), { runtime: 'classic', pragma: 'h', pragmaFrag: '"fragment"' }]],
    plugins: [require('next/dist/compiled/babel/plugin-transform-modules-commonjs')],
  }).code);
  return compiled.get(file);
}

const changed = (a, b) => !a || !b || a.length !== b.length || a.some((value, i) => !Object.is(value, b[i]));
const stub = name => new Proxy({ __esModule: true }, { get: (target, key) => target[key] ?? (key === 'default' ? name.split('/').pop() : `${String(key)}`) });
export const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise(resolve => setImmediate(resolve)); };

// Runs a module of web/ (path from web/components) with the imports and globals a test hands it.
export function loadModule(file, { modules = {}, globals = {} } = {}) {
  const module = { exports: {} };
  const scope = { require: name => modules[name] || stub(name), module, exports: module.exports, ...globals };
  new Function(...Object.keys(scope), compile(file))(...Object.values(scope));
  return module.exports;
}

export function mountComponent(file, { modules = {}, globals = {}, props = {} } = {}) {
  const slots = [];
  let at = 0;
  let queued = [];
  const react = {
    useState(initial) { const i = at++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }]; },
    useRef(initial) { const i = at++; slots[i] ||= { current: initial }; return slots[i]; },
    useMemo(make) { at += 1; return make(); },
    useEffect(run, deps) { const i = at++; const slot = slots[i] ||= {}; if (changed(slot.deps, deps)) queued.push(() => { slot.off?.(); slot.off = run(); }); slot.deps = deps; },
  };
  const h = (type, own, ...children) => ({ type, props: own || {}, children });
  const module = { exports: {} };
  const scope = { require: name => (name === 'react' ? react : modules[name] || stub(name)), module, exports: module.exports, h, ...globals };
  new Function(...Object.keys(scope), compile(file))(...Object.values(scope));

  function render() {
    let tree;
    for (let pass = 0; pass < 6; pass += 1) {
      at = 0;
      tree = module.exports.default(props);
      const effects = queued;
      queued = [];
      if (!effects.length) break;
      effects.forEach(run => run());
    }
    return tree;
  }
  const all = (node = render(), found = []) => {
    if (Array.isArray(node)) node.forEach(child => all(child, found));
    else if (node?.props) { found.push(node); all(node.children, found); }
    return found;
  };
  const text = node => (Array.isArray(node) ? node.map(text).join('') : node?.props ? text(node.children) : typeof node === 'string' ? node : '');
  render();
  return {
    render, all,
    text: () => text(render()),
    button: label => all().find(node => node.type === 'button' && (text(node) === label || node.props['aria-label'] === label)),
    // The way a browser clicks: the handler gets an event.
    press(node) { node.props.onClick({ type: 'click', target: node, preventDefault() {}, stopPropagation() {} }); },
    unmount() { slots.forEach(slot => { if (typeof slot?.off === 'function') slot.off(); }); },
  };
}
