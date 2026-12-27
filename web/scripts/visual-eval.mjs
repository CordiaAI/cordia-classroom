// Paid live check of Claude's 3D models: the same requests, basic and detailed, through the real model, saved as JSON
// so two versions of the code can be compared on real output (not mocks). Costs about $1.50 a run (3 detailed models
// at about 20 cents, 3 basic at about 5 cents; the chess set, just the Moon and just the Earth add about 25 cents each).
//
//   ANTHROPIC_API_KEY=... node web/scripts/visual-eval.mjs --out <folder> [--lib <another checkout's web/lib>] [--only car-engine,heart] [--detail detailed] [--runs 3]
//
// --lib runs another checkout's code (origin/main, for the "before"); without it, this checkout's. --only and --detail
// pick one case or level; --runs repeats each one (for reliability). Each row says how long each step took and how
// much the build wrote, so a slow or failed model shows where its time went.
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const arg = name => { const at = process.argv.indexOf(`--${name}`); return at > 0 ? process.argv[at + 1] : ''; };
const out = resolve(arg('out') || 'visual-eval');
const lib = resolve(arg('lib') || new URL('../lib', import.meta.url).pathname);
if (!process.env.ANTHROPIC_API_KEY) { console.error('Set ANTHROPIC_API_KEY first.'); process.exit(1); }
const only = arg('only');
const level = arg('detail');
const runs = Math.max(1, Math.min(10, Number(arg('runs')) || 1));

const { writeVisual } = await import(pathToFileURL(join(lib, 'server/claudeVisual.mjs')).href);
const { KINDS_ALL } = await import(pathToFileURL(join(lib, 'visualSpec.mjs')).href);

// The requests as students typed them (the car engine is Jude's own, 12-21).
const CASES = [
  { name: 'car-engine', request: 'make me a 3d model of a car engine', text: 'A car engine: a four-stroke inline engine with its block, pistons, connecting rods, crankshaft, camshaft, valves and spark plugs, shown running.' },
  { name: 'jet-engine', request: 'make me a 3d model of a jet engine', text: 'A turbofan jet engine: the fan, compressor stages, combustor, turbine stages, shafts and exhaust nozzle, shown running.' },
  { name: 'heart', request: 'make me a 3d model of the human heart', text: 'The human heart: four chambers, the valves, the aorta, pulmonary artery and veins, and the venae cavae, shown beating.' },
  // A known object with exact counts and an exact arrangement (Jude's, 12-22): 64 squares, 32 pieces on their starting squares.
  { name: 'chess-set', request: 'make me a 3d model of a chess set', text: 'A chess set: the board and its pieces.' },
  // A ready-made model covers these (lib/preparedModels.mjs), and must not be used for the last one.
  { name: 'skeleton', request: 'show me a 3d skeleton', text: 'The human skeleton, with its main bones labeled.' },
  { name: 'skull', request: 'can i see a human skull in 3d', text: 'The human skull and the bones that make it up.' },
  { name: 'hand-bones', request: 'make a 3d model of the bones in the hand', text: 'The bones of the hand and wrist: carpals, metacarpals and phalanges.' },
  { name: 'arm-muscles', request: 'make me a 3d model of the arm muscles', text: 'The muscles of the upper arm: the biceps and triceps on the humerus, and how they pull on the forearm.' },
  // Museum scans (lib/models/statues.mjs): the first three are there; the last is not, and no other statue may stand in for it.
  { name: 'venus', request: 'show me the venus de milo in 3d', text: 'The Venus de Milo: its pose, drapery and missing arms.' },
  { name: 'lincoln', request: "can i see lincoln's life mask", text: "Abraham Lincoln's life mask of 1865." },
  { name: 'greek-ideals', request: 'make a visual of how greek sculptors changed the human figure over time', text: 'How Greek sculpture moved from stiff kouroi to contrapposto and then Hellenistic drama.' },
  { name: 'rodin-thinker', request: 'show me the thinker by rodin in 3d', text: "Rodin's The Thinker: its pose and what it stands for." },
  // Explore's "Model this part", word for word (lib/modelExplorer.mjs partAsks), as Jude pressed it (12-22).
  { name: 'just-moon', request: 'Make a 3D model of just the Moon, from the “Earth\'s Layers, Oceans, Atmosphere and Moon” model, with its own parts labeled.', text: 'Make a 3D model of just the Moon, from the “Earth\'s Layers, Oceans, Atmosphere and Moon” model, with its own parts labeled.' },
  { name: 'just-earth', request: 'Make a 3D model of just the Earth, from the “Solar System: Sun, Planets, Orbits” model, with its own parts labeled.', text: 'Make a 3D model of just the Earth, from the “Solar System: Sun, Planets, Orbits” model, with its own parts labeled.' },
];

mkdirSync(out, { recursive: true });
const rows = [];
// Every model call's reply, kept whole next to the picture (a cause can't be confirmed from the picture alone).
const STAGES = [[/^You plan/, 'plan'], [/^You check the plan/, 'plan check'], [/^You check a study visual/, 'fact check'], [/^You place the missing copies/, 'repair']];
function recorded(replies) {
  return async (url, init = {}) => {
    let asked = {};
    try { asked = JSON.parse(init.body || '{}'); } catch {}
    const system = Array.isArray(asked.system) ? asked.system.map(block => block.text || '').join('') : String(asked.system || '');
    const entry = { stage: STAGES.find(([pattern]) => pattern.test(system))?.[1] || 'build or other', model: asked.model || '', started: new Date().toISOString() };
    replies.push(entry);
    try {
      const response = await fetch(url, init);
      entry.status = response.status;
      response.clone().text().then(body => {
        // A streamed reply is kept as its text (and its stop reason); any other reply as it came.
        if (!body.includes('event: ')) { entry.reply = body; return; }
        const events = body.split('\n').filter(line => line.startsWith('data: ')).map(line => { try { return JSON.parse(line.slice(6)); } catch { return {}; } });
        entry.reply = events.map(event => event.delta?.text || '').join('');
        entry.stop = events.map(event => event.delta?.stop_reason).filter(Boolean).pop() || '';
      }, error => { entry.error = `reading the reply: ${error?.message || error}`; });
      return response;
    } catch (error) {
      entry.error = String(error?.message || error);
      throw error;
    }
  };
}
for (const item of CASES.filter(c => !only || only.split(',').includes(c.name))) {
  for (const detail of ['basic', 'detailed'].filter(name => !level || name === level)) for (let run = 1; run <= runs; run += 1) {
    const started = Date.now();
    const steps = [];
    const replies = [];
    let parts = 0;
    let firstPart = 0;
    const onEvent = event => { if (event.type === 'part') { parts = event.objects.length; firstPart ||= Date.now() - started; } };
    let result;
    try {
      // The same limits as the live route (pages/api/visual.js).
      result = await writeVisual({ text: item.text, request: item.request, detail, kinds: KINDS_ALL, fetch: recorded(replies), timeoutMs: 75000, budgetMs: 140000, onEvent, trace: step => steps.push(step) });
    } catch (error) {
      result = { fallback: 'error', why: String(error?.message || error) };
    }
    const seconds = Math.round((Date.now() - started) / 1000);
    const objects = result.spec?.scene?.objects || [];
    const ready = result.spec?.scene?.model; // a ready-made model has no shapes of its own to count
    const shapes = ready ? `READY-MADE ${ready.id}${ready.only?.length ? ` (${ready.only.join(', ')})` : ''}` : Object.entries(objects.reduce((all, part) => ({ ...all, [part.shape]: (all[part.shape] || 0) + 1 }), {})).map(([shape, count]) => `${shape} ${count}`).join(', ');
    const timing = steps.filter(step => step.stage !== 'count check').map(step => `${step.stage} ${Math.round(step.ms / 1000)} s${step.usage ? ` (${step.usage.output} tokens out)` : step.chars ? ` (${step.chars} chars)` : ''}`).join(', ');
    const row = { case: item.name, detail, run, seconds, partial: Boolean(result.partial), streamedParts: parts, firstPartSeconds: Math.round(firstPart / 1000), timing, kind: result.spec?.kind || '', parts: objects.length, shapes, joined: objects.filter(part => part.motion?.type === 'join').length, short: steps.flatMap(step => step.counts || []), repaired: steps.filter(step => step.stage === 'repair').reduce((sum, step) => sum + step.added, 0), stillShort: steps.flatMap(step => step.left || []), repairWhy: steps.map(step => step.why).filter(Boolean).join(' '), leftOut: steps.flatMap(step => step.missing || []), fallback: result.fallback || '', why: result.why || '' };
    rows.push(row);
    await new Promise(done => setTimeout(done, 500)); // the last reply's text finishes reading
    writeFileSync(join(out, `${item.name}-${detail}${runs > 1 ? `-${run}` : ''}-replies.json`), JSON.stringify(replies, null, 2));
    writeFileSync(join(out, `${item.name}-${detail}${runs > 1 ? `-${run}` : ''}.json`), JSON.stringify({ ...row, request: item.request, text: item.text, plan: steps.filter(step => step.plan).map(step => step.plan), problems: steps.flatMap(step => step.problems || []), spec: result.spec || null }, null, 2));
    console.log(`${item.name} ${detail}${runs > 1 ? ` #${run}` : ''}: ${row.kind || row.fallback}${row.partial ? ' (partial, ran out of time)' : ''} · ${row.parts} parts · ${seconds} s · ${shapes}${timing ? ` · ${timing}` : ''}${row.short.length ? ` · SHORT: ${row.short.join('; ')} · repair added ${row.repaired}${row.stillShort.length ? `, still short: ${row.stillShort.join('; ')}` : ', none short now'}${row.repairWhy ? ` (${row.repairWhy})` : ''}` : ''}${row.leftOut.length ? ` · LEFT OUT: ${row.leftOut.join('; ')}` : ''}`);
  }
}
writeFileSync(join(out, 'summary.json'), JSON.stringify(rows, null, 2));
console.log(`Saved to ${out}`);
