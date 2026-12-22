// Paid live check of Claude's 3D models: the same requests, basic and detailed, through the real model, saved as JSON
// so two versions of the code can be compared on real output (not mocks). Costs about $1.50 a run (3 detailed models
// at about 20 cents, 3 basic at about 5 cents).
//
//   ANTHROPIC_API_KEY=... node web/scripts/visual-eval.mjs --out <folder> [--lib <another checkout's web/lib>]
//
// --lib runs another checkout's code (origin/main, for the "before"); without it, this checkout's.
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const arg = name => { const at = process.argv.indexOf(`--${name}`); return at > 0 ? process.argv[at + 1] : ''; };
const out = resolve(arg('out') || 'visual-eval');
const lib = resolve(arg('lib') || new URL('../lib', import.meta.url).pathname);
if (!process.env.ANTHROPIC_API_KEY) { console.error('Set ANTHROPIC_API_KEY first.'); process.exit(1); }
const only = arg('only');

const { writeVisual } = await import(pathToFileURL(join(lib, 'server/claudeVisual.mjs')).href);
const { KINDS_ALL } = await import(pathToFileURL(join(lib, 'visualSpec.mjs')).href);

// The requests as students typed them (the car engine is Jude's own, 12-21).
const CASES = [
  { name: 'car-engine', request: 'make me a 3d model of a car engine', text: 'A car engine: a four-stroke inline engine with its block, pistons, connecting rods, crankshaft, camshaft, valves and spark plugs, shown running.' },
  { name: 'jet-engine', request: 'make me a 3d model of a jet engine', text: 'A turbofan jet engine: the fan, compressor stages, combustor, turbine stages, shafts and exhaust nozzle, shown running.' },
  { name: 'heart', request: 'make me a 3d model of the human heart', text: 'The human heart: four chambers, the valves, the aorta, pulmonary artery and veins, and the venae cavae, shown beating.' },
];

mkdirSync(out, { recursive: true });
const rows = [];
for (const item of CASES.filter(c => !only || c.name === only)) {
  for (const detail of ['basic', 'detailed']) {
    const started = Date.now();
    let result;
    try {
      result = await writeVisual({ text: item.text, request: item.request, detail, kinds: KINDS_ALL, timeoutMs: 75000, budgetMs: 140000 });
    } catch (error) {
      result = { fallback: 'error', why: String(error?.message || error) };
    }
    const seconds = Math.round((Date.now() - started) / 1000);
    const objects = result.spec?.scene?.objects || [];
    const shapes = Object.entries(objects.reduce((all, part) => ({ ...all, [part.shape]: (all[part.shape] || 0) + 1 }), {})).map(([shape, count]) => `${shape} ${count}`).join(', ');
    const row = { case: item.name, detail, seconds, kind: result.spec?.kind || '', parts: objects.length, shapes, joined: objects.filter(part => part.motion?.type === 'join').length, fallback: result.fallback || '', why: result.why || '' };
    rows.push(row);
    writeFileSync(join(out, `${item.name}-${detail}.json`), JSON.stringify({ ...row, request: item.request, text: item.text, spec: result.spec || null }, null, 2));
    console.log(`${item.name} ${detail}: ${row.kind || row.fallback} · ${row.parts} parts · ${seconds} s · ${shapes}`);
  }
}
writeFileSync(join(out, 'summary.json'), JSON.stringify(rows, null, 2));
console.log(`Saved to ${out}`);
