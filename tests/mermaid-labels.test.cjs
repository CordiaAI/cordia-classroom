// Diagram words must be readable. Mermaid works out label colors from the theme it is given, so an update can hide every
// word in a box without an error (13.0.0 drew flowchart boxes with invisible labels over our see-through box color).
// Draws one of each common diagram with MermaidDiagram.js's own settings and reads the color each word ends up with.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { blockLive } = require('./qa/no-live.cjs');

const web = path.join(__dirname, '../web');
const component = fs.readFileSync(path.join(web, 'components/MermaidDiagram.js'), 'utf8');
const settings = component.slice(component.indexOf('function visualConfig'), component.indexOf('// Renders Mermaid source')).replace(/export function/g, 'function');
const tokens = fs.readFileSync(path.join(web, 'styles/tokens.css'), 'utf8');
const DIAGRAMS = {
  flowchart: ['flowchart TD\n  A["Evaporation"] -->|cools| B["Rain"]', ['Evaporation', 'cools', 'Rain']],
  er: ['erDiagram\n  STUDENT ||--o{ COURSE : takes', ['STUDENT', 'COURSE', 'takes']],
  state: ['stateDiagram-v2\n  Solid --> Liquid: melt', ['Solid', 'Liquid', 'melt']],
  class: ['classDiagram\n  Animal <|-- Dog', ['Animal', 'Dog']],
  sequence: ['sequenceDiagram\n  Patient->>Nurse: Reports pain', ['Patient', 'Nurse', 'Reports pain']],
};

test('every word of a diagram is drawn in a visible color, in light and dark', async () => {
  const browser = await chromium.launch({ ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}) });
  try {
    for (const theme of ['light', 'dark']) {
      const context = await browser.newContext();
      await blockLive(context);
      const page = await context.newPage();
      await page.setContent(`<!doctype html><html data-theme="${theme}"><head><style>${tokens}</style></head><body></body></html>`);
      await page.addScriptTag({ path: path.join(web, 'node_modules/mermaid/dist/mermaid.min.js') });
      await page.addScriptTag({ content: `const cssVar = (name, fallback = '') => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;\n${settings}\nwindow.mermaidConfig = mermaidConfig;` });
      for (const tone of ['visual', '']) {
        for (const [kind, [code, words]] of Object.entries(DIAGRAMS)) {
          const drawn = await page.evaluate(async ({ code, theme, tone, id }) => {
            window.mermaid.initialize(window.mermaidConfig(theme, tone));
            const { svg } = await window.mermaid.render(id, code);
            const box = document.createElement('div');
            box.innerHTML = svg;
            document.body.append(box);
            const pixel = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
            const alpha = color => { pixel.clearRect(0, 0, 1, 1); pixel.fillStyle = color; pixel.fillRect(0, 0, 1, 1); return pixel.getImageData(0, 0, 1, 1).data[3] / 255; };
            const seen = [...box.querySelectorAll('text, foreignObject')].map(node => {
              const leaf = node.localName === 'text' ? node.querySelector('tspan tspan') || node.querySelector('tspan') || node : node.querySelector('p, span') || node;
              const style = getComputedStyle(leaf);
              return { words: node.textContent.replace(/\s+/g, ' ').trim(), alpha: alpha(node.localName === 'text' ? style.fill : style.color) };
            });
            box.remove();
            return seen;
          }, { code, theme, tone, id: `t-${theme}-${tone || 'plain'}-${kind}` });
          for (const word of words) {
            const found = drawn.filter(item => item.words === word);
            assert.ok(found.length, `${kind} (${theme}, ${tone || 'plain'}): "${word}" is missing; drew ${JSON.stringify(drawn)}`);
            assert.ok(found.every(item => item.alpha > 0.5), `${kind} (${theme}, ${tone || 'plain'}): "${word}" is invisible`);
          }
        }
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }
});
