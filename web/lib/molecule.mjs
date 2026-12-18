// Molecules for 3D visuals, built from real chemistry instead of coordinates the model guesses.
// Claude names the atoms and which atoms bond (with bond order); this file works out the shape:
// bond lengths from measured values (covalent radii where none is listed), angles from VSEPR with
// measured values for the molecules students meet most, then a short relaxation that closes rings
// and keeps atoms apart. Atoms are drawn ball-and-stick: CPK colors (Jmol), sizes in proportion to
// each element's van der Waals radius, bonds that start and end inside their two atoms.
// Used by lib/visualSpec.mjs (cleanScene), on the server and again in the browser.

// symbol: [name, valence electrons, single, double, triple covalent radius (Å, Pyykkö 2009),
//          van der Waals radius (Å, Bondi/Alvarez), Jmol color, period]
const DATA = {
  H: ['Hydrogen', 1, 0.32, 0, 0, 1.2, '#FFFFFF', 1],
  He: ['Helium', 2, 0.46, 0, 0, 1.4, '#D9FFFF', 1],
  Li: ['Lithium', 1, 1.33, 1.24, 0, 1.82, '#CC80FF', 2],
  Be: ['Beryllium', 2, 1.02, 0.9, 0.85, 1.53, '#C2FF00', 2],
  B: ['Boron', 3, 0.85, 0.78, 0.73, 1.92, '#FFB5B5', 2],
  C: ['Carbon', 4, 0.75, 0.67, 0.6, 1.7, '#909090', 2],
  N: ['Nitrogen', 5, 0.71, 0.6, 0.54, 1.55, '#3050F8', 2],
  O: ['Oxygen', 6, 0.63, 0.57, 0.53, 1.52, '#FF0D0D', 2],
  F: ['Fluorine', 7, 0.64, 0.59, 0.53, 1.47, '#90E050', 2],
  Ne: ['Neon', 8, 0.67, 0, 0, 1.54, '#B3E3F5', 2],
  Na: ['Sodium', 1, 1.55, 1.6, 0, 2.27, '#AB5CF2', 3],
  Mg: ['Magnesium', 2, 1.39, 1.32, 1.27, 1.73, '#8AFF00', 3],
  Al: ['Aluminum', 3, 1.26, 1.13, 1.11, 1.84, '#BFA6A6', 3],
  Si: ['Silicon', 4, 1.16, 1.07, 1.02, 2.1, '#F0C8A0', 3],
  P: ['Phosphorus', 5, 1.11, 1.02, 0.94, 1.8, '#FF8000', 3],
  S: ['Sulfur', 6, 1.03, 0.94, 0.95, 1.8, '#FFFF30', 3],
  Cl: ['Chlorine', 7, 0.99, 0.95, 0.93, 1.75, '#1FF01F', 3],
  Ar: ['Argon', 8, 0.96, 1.07, 0.96, 1.88, '#80D1E3', 3],
  K: ['Potassium', 1, 1.96, 1.93, 0, 2.75, '#8F40D4', 4],
  Ca: ['Calcium', 2, 1.71, 1.47, 1.33, 2.31, '#3DFF00', 4],
  Mn: ['Manganese', 0, 1.19, 1.05, 0.97, 2.0, '#9C7AC7', 4],
  Fe: ['Iron', 0, 1.16, 1.09, 1.02, 2.0, '#E06633', 4],
  Co: ['Cobalt', 0, 1.11, 1.03, 0.96, 2.0, '#F090A0', 4],
  Ni: ['Nickel', 0, 1.1, 1.01, 1.01, 1.97, '#50D050', 4],
  Cu: ['Copper', 0, 1.12, 1.15, 1.2, 1.96, '#C88033', 4],
  Zn: ['Zinc', 0, 1.18, 1.2, 0, 2.01, '#7D80B0', 4],
  Ge: ['Germanium', 4, 1.21, 1.11, 1.14, 2.11, '#668F8F', 4],
  As: ['Arsenic', 5, 1.21, 1.14, 1.06, 1.85, '#BD80E3', 4],
  Se: ['Selenium', 6, 1.16, 1.07, 1.07, 1.9, '#FFA100', 4],
  Br: ['Bromine', 7, 1.14, 1.09, 1.1, 1.85, '#A62929', 4],
  Kr: ['Krypton', 8, 1.17, 1.21, 1.08, 2.02, '#5CB8D1', 4],
  Sn: ['Tin', 4, 1.4, 1.3, 1.32, 2.17, '#668080', 5],
  Te: ['Tellurium', 6, 1.36, 1.28, 1.21, 2.06, '#D47A00', 5],
  I: ['Iodine', 7, 1.33, 1.29, 1.25, 1.98, '#940094', 5],
  Xe: ['Xenon', 8, 1.31, 1.35, 1.22, 2.16, '#429EB0', 5],
  Pt: ['Platinum', 0, 1.23, 1.12, 1.1, 2.13, '#D0D0E0', 6],
  Au: ['Gold', 0, 1.24, 1.21, 1.23, 2.14, '#FFD123', 6],
};
export const ELEMENTS = Object.fromEntries(Object.entries(DATA).map(([symbol, [name, valence, single, double, triple, vdw, color, period]]) => [symbol, { symbol, name, valence, radii: [single, double || single, triple || double || single], vdw, color, period, metal: valence === 0 }]));
const BY_NAME = Object.fromEntries(Object.values(ELEMENTS).map(el => [el.name.toLowerCase(), el.symbol]));
BY_NAME.aluminium = 'Al';
BY_NAME.sulphur = 'S';

// Measured bond lengths (Å) for common bonds; '-' single, ':' aromatic or 1.5, '=' double, '#' triple.
const LENGTHS = {
  'C-H': 1.09, 'C-C': 1.54, 'C:C': 1.40, 'C=C': 1.34, 'C#C': 1.20, 'C-N': 1.47, 'C:N': 1.34, 'C=N': 1.28, 'C#N': 1.16,
  'C-O': 1.43, 'C:O': 1.25, 'C=O': 1.21, 'C#O': 1.13, 'C-F': 1.35, 'C-Cl': 1.77, 'C-Br': 1.94, 'C-I': 2.14, 'C-S': 1.82, 'C=S': 1.56,
  'H-N': 1.01, 'H-O': 0.96, 'H-S': 1.34, 'H-P': 1.42, 'H-H': 0.74, 'F-H': 0.92, 'Cl-H': 1.27, 'Br-H': 1.41, 'H-I': 1.61, 'H-Si': 1.48, 'B-H': 1.19,
  'N-N': 1.45, 'N=N': 1.25, 'N#N': 1.10, 'N-O': 1.40, 'N:O': 1.24, 'N=O': 1.21, 'O-O': 1.48, 'O:O': 1.28, 'O=O': 1.21,
  'O=S': 1.43, 'O-S': 1.57, 'O=P': 1.48, 'O-P': 1.63, 'O-Si': 1.63, 'B-F': 1.31, 'F-S': 1.56, 'F-P': 1.57, 'Cl-P': 2.04, 'F-Xe': 1.95,
  'Cl-Cl': 1.99, 'F-F': 1.42, 'Br-Br': 2.28, 'I-I': 2.67, 'F-N': 1.37, 'Cl-N': 1.75, 'F-O': 1.41, 'Cl-O': 1.70, 'Cl-S': 2.01, 'Cl-Si': 2.02,
};
// Measured values that differ from the general ones, for molecules students meet most (by formula).
const KNOWN = {
  H2O: { name: 'Water', angle: 104.5, lengths: { 'H-O': 0.958 } },
  CO2: { name: 'Carbon dioxide', lengths: { 'C=O': 1.16 } },
  CH4: { name: 'Methane', lengths: { 'C-H': 1.087 } },
  H3N: { name: 'Ammonia', shown: 'NH3', angle: 106.7, lengths: { 'H-N': 1.012 } },
  H2S: { name: 'Hydrogen sulfide', angle: 92.1, lengths: { 'H-S': 1.336 } },
  H3P: { name: 'Phosphine', shown: 'PH3', angle: 93.5, lengths: { 'H-P': 1.42 } },
  O2S: { name: 'Sulfur dioxide', shown: 'SO2', angle: 119.5, lengths: { 'O=S': 1.432 } },
  O3: { name: 'Ozone', angle: 116.8, lengths: { 'O:O': 1.278, 'O=O': 1.278, 'O-O': 1.278 } },
  F2O: { name: 'Oxygen difluoride', shown: 'OF2', angle: 103.1 },
  O2: { name: 'Oxygen', lengths: { 'O=O': 1.208 } },
  N2: { name: 'Nitrogen', lengths: { 'N#N': 1.098 } },
  H2: { name: 'Hydrogen', lengths: { 'H-H': 0.741 } },
  CO: { name: 'Carbon monoxide', lengths: { 'C#O': 1.128 } },
  BF3: { name: 'Boron trifluoride' },
  C2H4: { name: 'Ethene' },
  C2H2: { name: 'Ethyne' },
  C6H6: { name: 'Benzene', lengths: { 'C:C': 1.397, 'C-H': 1.084 } },
};

export const BOND_MARK = { 1: '-', 1.5: ':', 2: '=', 3: '#' };
const pairKey = (a, b, order) => [a, b].sort().join(BOND_MARK[order] || '-');
const round = (value, places = 2) => Math.round(value * 10 ** places) / 10 ** places;

// ---- small vector helpers ----
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = a => Math.sqrt(dot(a, a));
const unit = a => { const l = length(a); return l > 1e-9 ? scale(a, 1 / l) : [1, 0, 0]; };
const deg = rad => (rad * 180) / Math.PI;
const rad = degrees => (degrees * Math.PI) / 180;
const angleBetween = (a, b) => deg(Math.acos(Math.max(-1, Math.min(1, dot(unit(a), unit(b))))));
// Any unit vector at right angles to `a`.
const perpendicular = a => unit(cross(a, Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
// Rotates v about the unit axis k by angle t (Rodrigues).
const rotate = (v, k, t) => add(add(scale(v, Math.cos(t)), scale(cross(k, v), Math.sin(t))), scale(k, dot(k, v) * (1 - Math.cos(t))));

export function elementSymbol(value) {
  const raw = String(value ?? '').trim();
  if (ELEMENTS[raw]) return raw;
  const cased = raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase();
  if (ELEMENTS[cased]) return cased;
  return BY_NAME[raw.toLowerCase()] || '';
}

// Hill formula: C first, then H, then the rest alphabetically (no carbon: all alphabetical).
export function hillFormula(symbols) {
  const counts = {};
  symbols.forEach(symbol => { counts[symbol] = (counts[symbol] || 0) + 1; });
  const order = counts.C ? ['C', 'H', ...Object.keys(counts).filter(s => s !== 'C' && s !== 'H').sort()] : Object.keys(counts).sort();
  return order.filter(symbol => counts[symbol]).map(symbol => symbol + (counts[symbol] > 1 ? counts[symbol] : '')).join('');
}
const SUBSCRIPT = '₀₁₂₃₄₅₆₇₈₉';
export const prettyFormula = formula => String(formula).replace(/\d/g, d => SUBSCRIPT[d]);

// Bond directions for an atom with `bonds` neighbours and `lone` lone pairs (VSEPR), as unit vectors.
// `angle` (degrees) overrides the bond-bond angle where the shape has a single one.
export function vseprDirections(bonds, lone, angle = 0) {
  const domains = bonds + lone;
  if (bonds <= 0) return [];
  if (bonds === 1) return [[1, 0, 0]];
  if (domains === 2 || (bonds === 2 && domains === 5)) return [[1, 0, 0], [-1, 0, 0]]; // linear (AX2, AX2E3)
  if (bonds === 2) {
    // Bent: AX2E (~118), AX2E2 (104.5); a measured angle wins.
    const theta = rad(angle || (domains === 3 ? 118 : 104.5));
    return [[Math.sin(theta / 2), -Math.cos(theta / 2), 0], [-Math.sin(theta / 2), -Math.cos(theta / 2), 0]];
  }
  if (bonds === 3 && domains === 3) return [0, 120, 240].map(t => [Math.cos(rad(t)), Math.sin(rad(t)), 0]);
  if (bonds === 3 && domains === 4) {
    // Trigonal pyramid: three bonds at `alpha` to each other around the lone pair (−z).
    const alpha = rad(angle || 107);
    const sinPhi = Math.sqrt((1 - Math.cos(alpha)) / 1.5);
    const cosPhi = Math.sqrt(Math.max(0, 1 - sinPhi * sinPhi));
    return [0, 120, 240].map(t => [sinPhi * Math.cos(rad(t)), sinPhi * Math.sin(rad(t)), -cosPhi]);
  }
  if (bonds === 4 && domains === 4) return [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]].map(unit);
  if (domains === 5) {
    // Trigonal bipyramid: lone pairs take equatorial places first (seesaw, T-shape).
    const axial = [[0, 0, 1], [0, 0, -1]];
    const equatorial = [0, 120, 240].map(t => [Math.cos(rad(t)), Math.sin(rad(t)), 0]).slice(lone);
    return [...axial, ...equatorial].slice(0, bonds);
  }
  if (domains === 6) {
    // Octahedron: a second lone pair sits opposite the first (square planar, square pyramid).
    const slots = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, -1], [0, 0, 1]];
    return slots.slice(0, 6 - lone).slice(0, bonds);
  }
  // More than six: spread evenly over a sphere.
  return Array.from({ length: bonds }, (_, i) => {
    const y = 1 - (2 * (i + 0.5)) / bonds;
    const r = Math.sqrt(1 - y * y);
    const t = i * Math.PI * (3 - Math.sqrt(5));
    return [Math.cos(t) * r, y, Math.sin(t) * r];
  });
}

// Checks Claude's atoms and bonds. Returns { atoms, bonds } or { problem } saying what is wrong, in
// words a retry can act on.
export function readMolecule(raw) {
  if (!raw || typeof raw !== 'object') return { problem: 'molecule is missing' };
  const list = Array.isArray(raw.atoms) ? raw.atoms : [];
  if (!list.length) return { problem: 'molecule has no atoms' };
  if (list.length > 80) return { problem: 'molecule has more than 80 atoms; show a simpler part of it' };
  const atoms = [];
  for (const [i, item] of list.entries()) {
    const entry = typeof item === 'string' ? { el: item } : item || {};
    const symbol = elementSymbol(entry.el ?? entry.element ?? entry.symbol);
    if (!symbol) return { problem: `atom ${i} has an unknown element "${String(entry.el ?? entry.element ?? '').slice(0, 12)}"` };
    const charge = Math.max(-3, Math.min(3, Math.round(Number(entry.charge) || 0)));
    atoms.push({ el: symbol, charge, label: String(entry.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 40) });
  }
  const seen = new Set();
  const bonds = [];
  for (const item of Array.isArray(raw.bonds) ? raw.bonds : []) {
    const [a, b, rawOrder = 1] = Array.isArray(item) ? item : [item?.a ?? item?.from, item?.b ?? item?.to, item?.order];
    const order = [1, 1.5, 2, 3].includes(Number(rawOrder)) ? Number(rawOrder) : null;
    if (!Number.isInteger(a) || !Number.isInteger(b) || a === b || !atoms[a] || !atoms[b] || !order) return { problem: `bond ${JSON.stringify(item).slice(0, 40)} is not [atom, atom, order 1, 1.5, 2 or 3]` };
    const key = Math.min(a, b) + ':' + Math.max(a, b);
    if (seen.has(key)) return { problem: `atoms ${a} and ${b} are bonded twice; give one bond with its order` };
    seen.add(key);
    bonds.push({ a, b, order });
  }
  if (bonds.length > 120) return { problem: 'too many bonds' };
  // Valence: the checks that catch a missing or extra atom.
  const sums = atoms.map(() => 0);
  const counts = atoms.map(() => 0);
  bonds.forEach(({ a, b, order }) => { sums[a] += order; sums[b] += order; counts[a] += 1; counts[b] += 1; });
  for (const [i, atom] of atoms.entries()) {
    const el = ELEMENTS[atom.el];
    if (atom.el === 'H' && atoms.length > 1 && counts[i] !== 1) return { problem: `hydrogen ${i} has ${counts[i]} bonds; every hydrogen has exactly one` };
    if (atom.el === 'C' && atoms.length > 1 && Math.round(sums[i] * 2) / 2 !== 4 - Math.abs(atom.charge)) {
      return { problem: `carbon ${i} has bond orders adding to ${sums[i]}; a neutral carbon has 4 (add the missing hydrogens or fix the bond orders, or give the charge)` };
    }
    if (['N', 'O', 'F', 'Cl', 'Br', 'I'].includes(atom.el) && !el.metal) {
      const usual = { N: 3, O: 2, F: 1, Cl: 1, Br: 1, I: 1 }[atom.el] + atom.charge * (atom.el === 'N' || atom.el === 'O' ? 1 : 0);
      const central = counts[i] > 1 && ['Cl', 'Br', 'I'].includes(atom.el); // interhalogens and oxyanions
      if (!central && Math.ceil(sums[i]) > usual && atom.el !== 'N') return { problem: `${el.name.toLowerCase()} ${i} has bond orders adding to ${sums[i]}, more than its usual ${usual} (give its charge if it is an ion)` };
      if (atom.el === 'N' && Math.ceil(sums[i]) > 4) return { problem: `nitrogen ${i} has bond orders adding to ${sums[i]}; nitrogen makes at most 4` };
    }
    if (!el.metal && el.valence - sums[i] - atom.charge < 0) return { problem: `${el.name.toLowerCase()} ${i} has more bonds than it has electrons for (bond orders ${sums[i]}, charge ${atom.charge})` };
  }
  return { atoms, bonds };
}

// Lays out a checked molecule in 3D (Å). Returns atoms with positions, bonds, and the measured facts.
export function layoutMolecule({ atoms, bonds }) {
  const n = atoms.length;
  const formula = hillFormula(atoms.map(atom => atom.el));
  const known = KNOWN[formula] || {};
  const neighbours = atoms.map(() => []);
  bonds.forEach(({ a, b, order }) => { neighbours[a].push({ to: b, order }); neighbours[b].push({ to: a, order }); });
  let trigonal = () => false; // set once the shapes are known
  const bondLength = (a, b, order) => {
    const key = pairKey(atoms[a].el, atoms[b].el, order);
    if (known.lengths?.[key]) return known.lengths[key];
    // A single bond between two flat atoms is conjugated (amide C–N, ester C–O, the bond between two
    // double bonds): partly double, so it sits between the two lengths.
    if (order === 1 && trigonal(a) && trigonal(b)) {
      const double = LENGTHS[pairKey(atoms[a].el, atoms[b].el, 2)];
      if (LENGTHS[key] && double) return (LENGTHS[key] + double) / 2;
    }
    if (LENGTHS[key]) return LENGTHS[key];
    const slot = order >= 3 ? 2 : order >= 2 ? 1 : 0;
    const ra = ELEMENTS[atoms[a].el].radii;
    const rb = ELEMENTS[atoms[b].el].radii;
    const base = ra[slot] + rb[slot];
    return order === 1.5 ? (ra[0] + rb[0] + ra[1] + rb[1]) / 2 : base;
  };
  const lone = atoms.map((atom, i) => {
    const el = ELEMENTS[atom.el];
    if (el.metal) return 0;
    const sum = neighbours[i].reduce((total, { order }) => total + order, 0);
    return Math.max(0, Math.floor((el.valence - Math.ceil(sum) - atom.charge) / 2));
  });
  // A measured angle for this exact molecule, or the heavier-hydride rule (H2S, PH3 ~92°).
  const angleFor = i => {
    const centralOnly = neighbours[i].length >= 2 && neighbours[i].every(({ to }) => neighbours[to].length === 1);
    if (known.angle && centralOnly) return known.angle;
    if (lone[i] > 0 && ELEMENTS[atoms[i].el].period >= 3 && neighbours[i].every(({ to }) => atoms[to].el === 'H') && neighbours[i].length + lone[i] === 4) return 92;
    return 0;
  };
  // A nitrogen or oxygen next to a double or aromatic bond shares its lone pair with it (amides, pyrrole,
  // aniline, esters), so it is flat like a double-bonded atom rather than pyramidal.
  const inPi = i => neighbours[i].some(({ order }) => order >= 1.5);
  const shape = atoms.map((atom, i) => {
    const conjugated = ['N', 'O', 'S'].includes(atom.el) && lone[i] > 0 && neighbours[i].length >= 2 && neighbours[i].length + lone[i] === 4
      && !inPi(i) && neighbours[i].some(({ to }) => inPi(to));
    return conjugated ? lone[i] - 1 : lone[i];
  });
  const directions = atoms.map((_, i) => vseprDirections(neighbours[i].length, shape[i], angleFor(i)));
  trigonal = i => neighbours[i].length > 1 && neighbours[i].length + shape[i] === 3;

  // Ring bonds (not bridges), so a chain inside a ring turns back towards itself.
  const inRing = new Set();
  {
    const order = new Array(n).fill(-1);
    const low = new Array(n).fill(0);
    let clock = 0;
    const visit = (v, parentEdge) => {
      order[v] = low[v] = clock++;
      for (const { to } of neighbours[v]) {
        const edge = Math.min(v, to) + ':' + Math.max(v, to);
        if (edge === parentEdge) continue;
        if (order[to] < 0) { visit(to, edge); low[v] = Math.min(low[v], low[to]); if (low[to] <= order[v]) inRing.add(edge); }
        else { low[v] = Math.min(low[v], order[to]); inRing.add(edge); }
      }
    };
    for (let v = 0; v < n; v += 1) if (order[v] < 0) visit(v, '');
  }

  // First placement: walk out from the most connected atom, giving each atom its VSEPR directions,
  // turned so one points back at the atom it came from.
  const position = atoms.map(() => null);
  const components = [];
  for (let start = 0; start < n; start += 1) {
    if (position[start]) continue;
    const members = [];
    let root = start;
    { // the most connected atom of this piece
      const stack = [start];
      const mark = new Set([start]);
      while (stack.length) { const v = stack.pop(); members.push(v); for (const { to } of neighbours[v]) if (!mark.has(to)) { mark.add(to); stack.push(to); } }
      root = members.reduce((best, v) => (neighbours[v].length > neighbours[best].length ? v : best), members[0]);
    }
    position[root] = [0, 0, 0];
    const frames = { [root]: directions[root] }; // each placed atom's bond directions, in world space
    const taken = { [root]: new Set() }; // which of those directions already hold a bond
    const queue = [root];
    while (queue.length) {
      const v = queue.shift();
      // A neighbour placed already (the parent, or the far side of a ring) keeps the direction nearest it,
      // so a hydrogen never lands where a ring bond closes.
      for (const { to } of neighbours[v]) {
        if (!position[to] || to === v) continue;
        const towards = unit(sub(position[to], position[v]));
        let best = -1;
        frames[v].forEach((d, k) => { if (!taken[v].has(k) && (best < 0 || dot(d, towards) > dot(frames[v][best], towards))) best = k; });
        if (best >= 0) taken[v].add(best);
      }
      for (const { to, order } of neighbours[v]) {
        if (position[to]) continue;
        let slot = frames[v].findIndex((_, k) => !taken[v].has(k));
        if (slot < 0) slot = frames[v].length;
        taken[v].add(slot);
        const dir = frames[v][slot] || perpendicular(frames[v][0] || [1, 0, 0]);
        position[to] = add(position[v], scale(dir, bondLength(v, to, order)));
        // The child's own directions: its first points back at v.
        const local = directions[to];
        if (!local.length) continue;
        const back = scale(dir, -1);
        const axis = cross(local[0], back);
        const turn = length(axis) < 1e-9 ? (dot(local[0], back) > 0 ? null : perpendicular(back)) : unit(axis);
        const angle = Math.acos(Math.max(-1, Math.min(1, dot(local[0], back))));
        let world = local.map(d => (turn ? rotate(d, turn, angle) : d));
        // Spin about the bond: the next bond lies opposite v's other bond (zigzag), or beside it inside a ring.
        const other = frames[v].find((d, k) => k !== slot && dot(d, dir) < 0.999);
        if (world.length > 1 && other) {
          const ring = inRing.has(Math.min(v, to) + ':' + Math.max(v, to));
          const reference = sub(other, scale(back, dot(other, back)));
          const current = sub(world[1], scale(back, dot(world[1], back)));
          if (length(reference) > 1e-6 && length(current) > 1e-6) {
            const want = ring ? reference : scale(reference, -1);
            const spin = Math.atan2(dot(cross(unit(current), unit(want)), back), dot(unit(current), unit(want)));
            world = world.map(d => rotate(d, back, spin));
          }
        }
        frames[to] = world;
        taken[to] = new Set();
        queue.push(to);
      }
    }
    components.push(members);
  }

  // x and y joined by a short path that avoids a and b: they sit on the same side of a ring bond.
  const sameRing = (x, y, a, b) => {
    let frontier = [x];
    const seen = new Set([x, a, b]);
    for (let depth = 0; depth < 5 && frontier.length; depth += 1) {
      const next = [];
      for (const v of frontier) for (const { to } of neighbours[v]) { if (to === y) return true; if (!seen.has(to)) { seen.add(to); next.push(to); } }
      frontier = next;
    }
    return false;
  };
  // The smallest ring holding x-c-y (0 when they share none, up to 8 atoms).
  const ringSize = (c, x, y) => {
    let frontier = [x];
    const seen = new Set([x, c]);
    for (let depth = 1; depth <= 6 && frontier.length; depth += 1) {
      const next = [];
      for (const v of frontier) for (const { to } of neighbours[v]) { if (to === y) return depth + 2; if (!seen.has(to)) { seen.add(to); next.push(to); } }
      frontier = next;
    }
    return 0;
  };
  // The angle at c between its bonds to x and y: the VSEPR shape, except inside small rings, where a
  // ring's own angles win (a five-ring of flat atoms has 108° inside and 126° outside).
  const pairAngle = (c, x, y) => {
    const list = neighbours[c].map(({ to }) => to);
    const domains = list.length + shape[c];
    const inside = (p, q) => ringSize(c, p, q);
    const small = k => k >= 3 && k <= 5;
    const k = inside(x, y);
    if (domains === 3 || domains === 4) {
      const ringAngle = size => (domains === 3 ? (180 * (size - 2)) / size : { 3: 60, 4: 88, 5: 104.5 }[size]);
      if (small(k)) return rad(ringAngle(k));
      if (domains === 3 && list.length === 3 && !k) {
        // Outside a small ring the two other angles share what its angle leaves (a fused six-ring keeps 120°).
        const other = list.find(v => v !== x && v !== y);
        const near = [inside(x, other), inside(y, other)];
        const ring = near.find(small);
        if (ring) return rad(360 - ringAngle(ring) - (near.includes(6) ? 120 : (360 - ringAngle(ring)) / 2));
      }
    }
    const dirs = directions[c];
    const theta = rad(angleBetween(sub(position[x], position[c]), sub(position[y], position[c])));
    return dirs.length >= 2 ? idealPairAngle(dirs, theta) : theta;
  };
  // Targets: bond lengths, 1-3 distances from the bond angles, and flat double bonds.
  const targets = [];
  const bonded = new Set();
  const near = new Set();
  bonds.forEach(({ a, b, order }) => { targets.push({ a, b, d: bondLength(a, b, order), k: 1 }); bonded.add(Math.min(a, b) + ':' + Math.max(a, b)); });
  atoms.forEach((_, c) => {
    const list = neighbours[c];
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const a = list[i].to;
        const b = list[j].to;
        const la = bondLength(c, a, list[i].order);
        const lb = bondLength(c, b, list[j].order);
        const ideal = pairAngle(c, a, b);
        // Angles inside a ring give way a little, so rings with unequal bonds still close flat.
        targets.push({ a, b, d: Math.sqrt(la * la + lb * lb - 2 * la * lb * Math.cos(ideal)), k: ringSize(c, a, b) ? 0.3 : 0.6 });
        near.add(Math.min(a, b) + ':' + Math.max(a, b));
      }
    }
  });
  // Bonds between two trigonal atoms (double, aromatic, or conjugated like an amide) stay flat:
  // substituents keep the cis or trans distance. A pair reached across two bonds (para atoms of a
  // ring) gets one target, the average, so the two never fight.
  const flatPairs = new Map();
  bonds.forEach(({ a, b, order }) => {
    if (neighbours[a].length + shape[a] !== 3 || neighbours[b].length + shape[b] !== 3) return;
    // Inside a ring, the two ring neighbours are cis to each other, and so are the two outside ones.
    let ringPair = null;
    for (const { to: x } of neighbours[a]) for (const { to: y } of neighbours[b]) if (!ringPair && x !== b && y !== a && x !== y && sameRing(x, y, a, b)) ringPair = [x, y];
    for (const { to: x, order: ox } of neighbours[a]) {
      if (x === b) continue;
      for (const { to: y, order: oy } of neighbours[b]) {
        if (y === a || y === x) continue;
        const key = Math.min(x, y) + ':' + Math.max(x, y);
        if (bonded.has(key) || near.has(key)) continue;
        const px = sub(position[x], position[a]);
        const py = sub(position[y], position[b]);
        const axis = unit(sub(position[b], position[a]));
        const cis = ringPair ? (x === ringPair[0]) === (y === ringPair[1]) : dot(sub(px, scale(axis, dot(px, axis))), sub(py, scale(axis, dot(py, axis)))) >= 0;
        // The flat distance from the ideal lengths and angles (a at the origin, b along +X).
        const ab = bondLength(a, b, order);
        const lx = bondLength(a, x, ox);
        const ly = bondLength(b, y, oy);
        const ta = pairAngle(a, b, x);
        const tb = pairAngle(b, a, y);
        const d = Math.hypot(ab - ly * Math.cos(tb) - lx * Math.cos(ta), (cis ? 1 : -1) * ly * Math.sin(tb) - lx * Math.sin(ta));
        const entry = flatPairs.get(key) || { a: x, b: y, sum: 0, count: 0 };
        entry.sum += d;
        entry.count += 1;
        flatPairs.set(key, entry);
      }
    }
  });
  flatPairs.forEach(({ a, b, sum, count }, key) => { targets.push({ a, b, d: sum / count, k: 0.3 }); near.add(key); });

  // Relax: move every atom a little towards its targets, and push apart atoms that crowd each other.
  // Returns how far from its targets the result still is.
  const FLAT = 0.15;
  const flats = atoms.map((_, c) => (neighbours[c].length === 3 && shape[c] === 0 ? [c, ...neighbours[c].map(({ to }) => to)] : null)).filter(Boolean);
  bonds.forEach(({ a, b }) => {
    if (neighbours[a].length + shape[a] !== 3 || neighbours[b].length + shape[b] !== 3) return;
    const x = neighbours[a].find(({ to }) => to !== b)?.to;
    if (x === undefined) return;
    for (const { to: y } of neighbours[b]) if (y !== a && y !== x) flats.push([a, x, b, y]);
  });
  const stiffness = atoms.map(() => 0.4);
  flats.forEach(quad => quad.forEach(i => { stiffness[i] += FLAT; }));
  targets.forEach(({ a, b, k }) => { stiffness[a] += k; stiffness[b] += k; });
  const relax = (start, steps) => {
    const at = start.map(p => p.slice());
    const grad = atoms.map(() => [0, 0, 0]);
    const velocity = atoms.map(() => [0, 0, 0]);
    let strain = 0;
    for (let step = 0; step < steps; step += 1) {
      strain = 0;
      grad.forEach(g => { g[0] = 0; g[1] = 0; g[2] = 0; });
      for (const { a, b, d, k } of targets) {
        const delta = sub(at[b], at[a]);
        const dist = length(delta) || 1e-6;
        strain += k * (dist - d) ** 2;
        const force = (k * (dist - d)) / dist;
        for (let axis = 0; axis < 3; axis += 1) { grad[a][axis] += force * delta[axis]; grad[b][axis] -= force * delta[axis]; }
      }
      for (let a = 0; a < n; a += 1) {
        for (let b = a + 1; b < n; b += 1) {
          const key = a + ':' + b;
          if (bonded.has(key) || near.has(key)) continue;
          const delta = sub(at[b], at[a]);
          const dist = length(delta) || 1e-6;
          const floor = 0.62 * (ELEMENTS[atoms[a].el].vdw + ELEMENTS[atoms[b].el].vdw);
          if (dist >= floor) continue;
          strain += 0.4 * (dist - floor) ** 2;
          const force = (0.4 * (dist - floor)) / dist;
          for (let axis = 0; axis < 3; axis += 1) { grad[a][axis] += force * delta[axis]; grad[b][axis] -= force * delta[axis]; }
        }
      }
      // Flat atoms and flat bonds: the signed volume of each four atoms that must share a plane is
      // pulled to zero (a trigonal atom with its three neighbours; a neighbour of each end of a flat bond).
      for (const [p0, p1, p2, p3] of flats) {
        const u = sub(at[p1], at[p0]);
        const v = sub(at[p2], at[p0]);
        const w = sub(at[p3], at[p0]);
        const volume = dot(u, cross(v, w));
        strain += FLAT * volume * volume;
        const g1 = cross(v, w);
        const g2 = cross(w, u);
        const g3 = cross(u, v);
        const f = -2 * FLAT * volume;
        for (let axis = 0; axis < 3; axis += 1) {
          grad[p1][axis] += f * g1[axis];
          grad[p2][axis] += f * g2[axis];
          grad[p3][axis] += f * g3[axis];
          grad[p0][axis] -= f * (g1[axis] + g2[axis] + g3[axis]);
        }
      }
      // Gradient steps with momentum (slow modes such as a ring's pucker settle in a few hundred steps).
      const friction = step < steps * 0.8 ? 0.85 : 0.5;
      for (let i = 0; i < n; i += 1) {
        velocity[i] = add(scale(velocity[i], friction), scale(grad[i], 0.3 / stiffness[i]));
        at[i] = add(at[i], velocity[i]);
      }
    }
    return { at, strain };
  };
  // Rings can settle into a tangle: try a few nudged starts and keep the least strained.
  // A small fixed nudge off any flat start also lets rings of tetrahedral atoms pucker.
  const ringAtoms = new Set([...inRing].flatMap(edge => edge.split(':').map(Number)));
  const steps = n > 40 ? 900 : 1500;
  let best = null;
  const tries = ringAtoms.size ? (n > 40 ? 3 : 5) : 1;
  for (let attempt = 0; attempt < tries && !(best && best.strain < 1e-4); attempt += 1) {
    let seed = 7 + attempt * 7919;
    const jitter = () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647 - 0.5) * (attempt ? 1.2 : 0.3); };
    const start = position.map((p, i) => (ringAtoms.has(i) ? add(p, [jitter(), jitter(), jitter()]) : p));
    const result = relax(start, steps);
    if (!best || result.strain < best.strain) best = result;
  }
  best.at.forEach((p, i) => { position[i] = p; });

  // Separate pieces (ions, several molecules) side by side, then centre and turn the whole thing so
  // its longest extent runs across the screen and its flattest side faces the camera.
  let offset = 0;
  components.forEach(members => {
    const xs = members.map(v => position[v][0]);
    const min = Math.min(...xs);
    const max = Math.max(...xs);
    members.forEach(v => { position[v] = add(position[v], [offset - min, 0, 0]); });
    offset += max - min + 3.2;
  });
  const centre = scale(position.reduce((sum, p) => add(sum, p), [0, 0, 0]), 1 / n);
  let placed = position.map(p => sub(p, centre));
  placed = facing(placed);

  const facts = describeMolecule({ atoms, bonds, positions: placed, neighbours, formula: known.shown || formula, name: known.name || '' });
  return { atoms: atoms.map((atom, i) => ({ ...atom, position: placed[i] })), bonds, formula, name: known.name || '', facts, lone };
}

// The bond angle the VSEPR shape gives for the pair now at `theta` (nearest of the shape's angles).
function idealPairAngle(dirs, theta) {
  const angles = new Set();
  for (let i = 0; i < dirs.length; i += 1) for (let j = i + 1; j < dirs.length; j += 1) angles.add(Math.round(angleBetween(dirs[i], dirs[j]) * 100) / 100);
  let best = theta;
  let gap = Infinity;
  angles.forEach(angle => { const r = rad(angle); if (Math.abs(r - theta) < gap) { gap = Math.abs(r - theta); best = r; } });
  return best;
}

// Turns the molecule so its longest axis is x, the next y, and the thinnest faces the camera (z).
function facing(points) {
  if (points.length < 2) return points;
  const cov = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  points.forEach(p => { for (let i = 0; i < 3; i += 1) for (let j = 0; j < 3; j += 1) cov[i][j] += p[i] * p[j]; });
  const axes = [];
  let matrix = cov.map(row => row.slice());
  for (let k = 0; k < 2; k += 1) {
    let v = k === 0 ? [1, 0.31, 0.17] : [0.13, 1, 0.29];
    for (let i = 0; i < 80; i += 1) {
      v = [dot(matrix[0], v), dot(matrix[1], v), dot(matrix[2], v)];
      axes.forEach(axis => { v = sub(v, scale(axis, dot(v, axis))); });
      if (length(v) < 1e-9) { v = perpendicular(axes[0] || [1, 0, 0]); break; }
      v = unit(v);
    }
    axes.push(v);
  }
  const third = unit(cross(axes[0], axes[1]));
  const rotated = points.map(p => [dot(p, axes[0]), dot(p, axes[1]), dot(p, third)]);
  return rotated.map(p => p.map(v => (Math.abs(v) < 1e-9 ? 0 : v)));
}

// What the model shows, measured from it: formula, shape, bond lengths and angles. Goes into the alt
// text and the fact check, so neither can disagree with the drawing.
function describeMolecule({ atoms, bonds, positions, neighbours, formula, name }) {
  const parts = [`${name ? `${name}, ` : ''}${prettyFormula(formula)}`];
  const centres = atoms.map((_, i) => i).filter(i => neighbours[i].length >= 2);
  if (centres.length === 1 && atoms.length <= 9) {
    const c = centres[0];
    const list = neighbours[c].map(({ to }) => to);
    const lone = Math.max(0, Math.floor((ELEMENTS[atoms[c].el].valence - neighbours[c].reduce((t, { order }) => t + Math.ceil(order), 0) - atoms[c].charge) / 2));
    const shape = SHAPES[`${list.length}:${ELEMENTS[atoms[c].el].metal ? 0 : lone}`];
    if (shape) parts.push(shape);
    const angles = [];
    for (let i = 0; i < list.length; i += 1) for (let j = i + 1; j < list.length; j += 1) angles.push(angleBetween(sub(positions[list[i]], positions[c]), sub(positions[list[j]], positions[c])));
    const distinct = [...new Set(angles.map(a => round(a, 1)))].sort((x, y) => x - y);
    const a = atoms[list[0]].el;
    const b = atoms[list[1]].el;
    if (distinct.length) parts.push(`${a}–${atoms[c].el}–${b} ${distinct.slice(0, 2).map(v => `${v}°`).join(' and ')}`);
  }
  const seen = new Set();
  // C first and H last, as chemists write them (C–H, O–H, C=O).
  const rank = el => (el === 'C' ? '0' : el === 'H' ? '2' : '1' + el);
  bonds.forEach(({ a, b, order }) => {
    const key = pairKey(atoms[a].el, atoms[b].el, order);
    if (seen.has(key) || seen.size >= 3) return;
    seen.add(key);
    const [first, second] = [a, b].sort((x, y) => rank(atoms[x].el).localeCompare(rank(atoms[y].el)));
    parts.push(`${atoms[first].el}${{ 1: '–', 1.5: '⋯', 2: '=', 3: '≡' }[order]}${atoms[second].el} ${round(length(sub(positions[a], positions[b])), 2)} Å`);
  });
  return parts.join(' · ');
}
const SHAPES = {
  '2:0': 'linear', '2:1': 'bent', '2:2': 'bent', '2:3': 'linear', '3:0': 'trigonal planar', '3:1': 'trigonal pyramidal', '3:2': 'T-shaped',
  '4:0': 'tetrahedral', '4:1': 'seesaw', '4:2': 'square planar', '5:0': 'trigonal bipyramidal', '5:1': 'square pyramidal', '6:0': 'octahedral',
};

// Scene parts (lib/visualSpec.mjs shapes) for a laid-out molecule: atoms as CPK spheres, bonds as two
// half-sticks in each atom's color (two or three sticks for double and triple bonds), the bond angle
// marked for small molecules, and labels.
export const UNITS_PER_ANGSTROM = 1.6;
export function moleculeParts(layout, { labels = true } = {}) {
  const { atoms, bonds } = layout;
  const reach = Math.max(0.5, ...atoms.map(atom => length(atom.position) + ELEMENTS[atom.el].vdw * 0.3));
  const s = Math.min(UNITS_PER_ANGSTROM, 6.5 / reach); // big molecules shrink to fit the scene
  const at = i => scale(atoms[i].position, s);
  // Ball-and-stick: each atom at 22% of its van der Waals radius (Jmol's default is 20%), so bonds show.
  const radius = el => round(ELEMENTS[el].vdw * 0.22 * s, 3);
  const labelled = labels && !atoms.some(atom => atom.label) && atoms.length <= 14;
  const named = new Set();
  const objects = atoms.map((atom, i) => {
    let label = atom.label;
    if (labelled && !named.has(atom.el)) { named.add(atom.el); label = ELEMENTS[atom.el].name; }
    return { shape: 'sphere', position: at(i).map(v => round(v, 3)), size: [radius(atom.el)], color: `el-${atom.el}`, label: label || '' };
  });
  const links = [];
  const stick = 0.11 * s;
  bonds.forEach(({ a, b, order }) => {
    const from = at(a);
    const to = at(b);
    const axis = unit(sub(to, from));
    // Sticks of a double or triple bond sit side by side in the plane of a neighbouring bond.
    const other = atoms.findIndex((_, k) => k !== a && k !== b && layout.bonds.some(bond => (bond.a === a && bond.b === k) || (bond.b === a && bond.a === k) || (bond.a === b && bond.b === k) || (bond.b === b && bond.a === k)));
    let side = other >= 0 ? sub(at(other), from) : [0, 1, 0];
    side = sub(side, scale(axis, dot(side, axis)));
    // No neighbouring bond to follow (CO₂, N₂): side by side across the screen, never towards the camera.
    if (length(side) < 1e-6) side = length(cross(axis, [0, 0, 1])) > 1e-6 ? cross(axis, [0, 0, 1]) : perpendicular(axis);
    side = unit(side);
    const count = order === 3 ? 3 : order >= 1.5 ? 2 : 1;
    const thin = count === 1 ? stick : stick * 0.62;
    const gap = thin * 2.3;
    const middle = scale(add(from, to), 0.5);
    for (let k = 0; k < count; k += 1) {
      const shift = scale(side, (k - (count - 1) / 2) * gap);
      const dashed = order === 1.5 && k === 1;
      links.push({ from: add(from, shift).map(v => round(v, 3)), to: add(middle, shift).map(v => round(v, 3)), color: `el-${atoms[a].el}`, radius: round(thin, 3), ...(dashed ? { opacity: 0.45 } : {}) });
      links.push({ from: add(middle, shift).map(v => round(v, 3)), to: add(to, shift).map(v => round(v, 3)), color: `el-${atoms[b].el}`, radius: round(thin, 3), ...(dashed ? { opacity: 0.45 } : {}) });
    }
  });
  // The bond angle of a small molecule with one centre: a thin arc between two bonds and its value.
  const tags = [];
  const centres = atoms.map((_, i) => i).filter(i => bonds.filter(bond => bond.a === i || bond.b === i).length >= 2);
  if (centres.length === 1 && atoms.length <= 9) {
    const c = centres[0];
    const ends = bonds.filter(bond => bond.a === c || bond.b === c).map(bond => (bond.a === c ? bond.b : bond.a));
    const u = unit(sub(at(ends[0]), at(c)));
    const v = unit(sub(at(ends[1]), at(c)));
    const theta = Math.acos(Math.max(-1, Math.min(1, dot(u, v))));
    if (deg(theta) > 179) return { objects, links, tags, camera: [0.6, 1.2, 11] }; // a straight line needs no arc (the alt says linear, 180°)
    const normal = length(cross(u, v)) > 1e-6 ? unit(cross(u, v)) : [0, 0, 1];
    // The arc sits on the visible part of the two sticks, between the atoms, so it never reads as a bond.
    const shortest = Math.min(...ends.map(e => length(sub(at(e), at(c))) - radius(atoms[e].el)));
    const r = radius(atoms[c].el) + (shortest - radius(atoms[c].el)) * 0.45;
    const pieces = Math.max(6, Math.round(deg(theta) / 12));
    let previous = add(at(c), scale(u, r));
    for (let k = 1; k <= pieces; k += 1) {
      const point = add(at(c), scale(rotate(u, normal, (theta * k) / pieces), r));
      links.push({ from: previous.map(x => round(x, 3)), to: point.map(x => round(x, 3)), color: 'muted', radius: round(0.018 * s, 3), opacity: 0.6 });
      previous = point;
    }
    const mid = rotate(u, normal, theta / 2);
    tags.push({ position: add(at(c), scale(mid, r + 0.17 * s)).map(x => round(x, 3)), text: `${round(deg(theta), 1)}°` });
  }
  return { objects, links, tags, camera: [0.6, 1.2, 11] };
}
