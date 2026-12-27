import { Mover, clamp, mix, still } from './engine.mjs';

// A 3D model comes together the first time it is seen, and opens to the part a student picks. How depends on what it is:
//   layers  a body in layers (a planet cut open, a cell in its membrane): each shell comes in as two open halves that
//           close round the one inside it; a part under a shell is shown by sliding the shells above it open
//   parts   an object made of parts (an engine, a building): the parts come in from where they belong and seat, the inner
//           ones first; a picked part has the ones round it ease away
//   orbits  bodies going round another: they swing out from the middle to their own orbits; they never open
//   gather  a ready-made model of many pieces (a skeleton): they draw in from just apart, the middle first
//   ''      left alone, because pulling it apart would say something false or nothing: a molecule, a lattice or a cluster of
//           balls, arrows and lines, one single part
// components/visuals/Scene3D.js owns the scene. Everything here is an offset on top of where the scene puts its parts:
// place() lays it on for a frame, lift() takes it off, so what the scene measures is always the finished model.

const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const isBody = item => item.shape === 'sphere' && !item.cap && !item.motion && !item.orbit;

// The shells of a body, outermost first: the spheres cut open round one centre, or one sphere that holds the rest of the
// model (a globe's surface, a see-through membrane). Null when the model isn't one body.
export function shellsOf(objects) {
  const bodies = objects.filter(item => isBody(item) && (item.cutaway || item.surface || item.opacity < 0.6)).sort((a, b) => b.size[0] - a.size[0]);
  const outer = bodies[0];
  if (!outer) return null;
  const rest = objects.filter(item => item !== outer);
  const held = rest.filter(item => far(item.position, outer.position) <= outer.size[0] * 1.1);
  if (rest.length && held.length < rest.length * 0.6) return null;
  const same = bodies.filter(item => item.cutaway && outer.cutaway === item.cutaway && far(item.position, outer.position) < 1e-3);
  const shells = outer.cutaway ? same : [outer];
  // The innermost layer is the core the others close round, unless it is the only one.
  return { outer, shells: shells.length > 1 ? shells.slice(0, -1) : shells, core: shells.length > 1 ? shells.at(-1) : null };
}

export function howItOpens(scene) {
  const objects = scene?.objects || [];
  const bonds = (scene?.links || []).filter(link => !link.arrow).length;
  if (objects.some(item => String(item.color).startsWith('el-')) || bonds >= objects.length / 2) return '';
  if (shellsOf(objects)) return 'layers';
  if (objects.length < 2 || objects.length > 600) return '';
  if (objects.filter(item => item.orbit).length >= (objects.length - 1) / 2) return 'orbits';
  if (objects.filter(item => isBody(item) || item.shape === 'tube').length > objects.length * 0.6) return '';
  return 'parts';
}

// Models already watched coming together since the page was loaded: one is not put together again when it scrolls back.
const seen = new Set();
// While a model is streamed in, its first parts stand for it: the finished one starts the same way.
const nameOf = scene => JSON.stringify(scene.model || (scene.measured ? scene.objects : scene.objects.slice(0, 2).map(item => [item.shape, item.position, item.size])));
export const isNew = scene => !seen.has(nameOf(scene));
export const markSeen = scene => { if (scene.model || scene.measured || scene.objects.length > 1) seen.add(nameOf(scene)); };

const SHELL_GAP = 260; // ms between one shell and the next
const PART_GAP = 120; // the same for parts, less when there are many
const MOST = 900; // all of them have set off by then
const MANY = 60; // more objects than this travel by named part (a whole ring of blades), not one by one

export class Assembly extends Mover {
  // unit: the size of the pieces' own space in the group's, when they stand in a scaled one.
  // made: { item, mesh, root } for each object, root being what stands in the group (a moving part's pivot).
  constructor({ THREE, group, made, cuts, joined, kind, moves, extras, unit = 1 }) {
    super();
    Object.assign(this, { THREE, group, kind, moves, extras, unit, built: true, lit: new Map(), picked: '' });
    this.hit = this.spring(0, 0.24, 0.4, 0.0004);
    this.turn = this.spring(0, 1.5, 1, 0.0008);
    this.middle = this.spring(0, 0.6, 1, 0.002); // 1: the open model stands in the middle of the frame, not beside its names
    this.late = []; // what appears once the parts are in: { object, size }
    this.shells = [];
    this.pieces = [];
    const all = new THREE.Box3().setFromObject(group);
    this.centre = all.getCenter(new THREE.Vector3());
    this.reach = Math.max(0.01, all.getSize(new THREE.Vector3()).length() / 2);
    this.joined = made.filter(({ mesh }) => joined.has(mesh)).map(({ mesh }) => ({ mesh, size: this.spring(1, 0.36, 1, 0.004) }));
    const free = made.filter(({ mesh }) => !joined.has(mesh));
    if (kind === 'layers') this.layer(free, cuts); else this.sets(free).forEach(set => this.pieces.push(this.piece(set)));
  }

  sets(parts) {
    if (parts.length <= MANY || this.kind === 'gather') return parts.map(part => [part]);
    const named = new Map();
    parts.forEach(part => { const name = part.mesh.userData.part || part; named.set(name, [...(named.get(name) || []), part]); });
    return [...named.values()];
  }

  // What travels as one: an object, or several of them that are one part.
  piece(set) {
    const { THREE } = this;
    const [{ item, mesh, root }] = set;
    const box = new THREE.Box3();
    set.forEach(part => box.expandByObject(part.root));
    const middle = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    return {
      item, mesh, root, box, middle, radius: size.length() / 2, roots: set.map(part => ({ root: part.root, scale: part.root.scale.clone() })), last: new THREE.Vector3(), from: new THREE.Vector3(),
      come: this.spring(0, 0.6, 0.86, 0.001), size: this.spring(1, 0.4, 1, 0.004), out: null,
    };
  }

  // ---- a body in layers

  layer(parts, cuts) {
    const { THREE } = this;
    const { shells, core, outer } = shellsOf(parts.map(part => part.item));
    this.body = parts.find(part => part.item === outer);
    this.radius = outer.size[0];
    this.side = new THREE.Vector3(1, 0, 0).applyQuaternion(this.body.mesh.quaternion); // which way the halves part, in the group
    this.shells = shells.map((item, i) => {
      const { mesh } = parts.find(part => part.item === item);
      return { item, mesh, i, cut: cuts.find(cut => cut.mesh === mesh), open: this.spring(0, 0.62 - i * 0.04, 0.72, 0.0006), halves: null, last: 0, anchor: null };
    });
    parts.forEach(part => {
      if (shells.includes(part.item) || part.item === core) return;
      const piece = this.piece([part]);
      const held = piece.middle.distanceTo(this.body.mesh.position) + Math.min(piece.radius, part.item.size[0] || 0) < this.radius * 0.92 && !part.item.cap && part.item.shape !== 'tube';
      piece.on = !held; // it sits on the surface, or runs through it
      piece.through = part.item.shape !== 'tube' && !part.item.cap && piece.radius > this.radius; // an axis stays where it is
      this.pieces.push(piece);
    });
  }

  // The same mesh in two: the triangles left of the cut and the ones right of it, sharing every point with the whole.
  split(mesh, toBody) {
    const { THREE } = this;
    const { geometry } = mesh;
    const at = geometry.attributes.position;
    const index = geometry.index ? geometry.index.array : Array.from({ length: at.count }, (_, i) => i);
    const sides = [[], []];
    const point = new THREE.Vector3();
    for (let i = 0; i < index.length; i += 3) {
      let x = 0;
      for (let k = 0; k < 3; k += 1) x += point.fromBufferAttribute(at, index[i + k]).applyMatrix4(toBody).x;
      sides[x < 0 ? 0 : 1].push(index[i], index[i + 1], index[i + 2]);
    }
    return sides.map(list => {
      const half = new THREE.BufferGeometry();
      Object.entries(geometry.attributes).forEach(([name, value]) => half.setAttribute(name, value));
      half.setIndex(list);
      const made = new THREE.Mesh(half, mesh.material);
      made.castShadow = mesh.castShadow;
      made.receiveShadow = mesh.receiveShadow;
      made.userData.part = mesh.userData.part;
      made.visible = false;
      return made;
    });
  }

  // A shell opened: its two halves, each with the wall it has where it parts and its hollow inside.
  halve(shell) {
    const { THREE } = this;
    const { mesh, item, cut } = shell;
    // Down to the next layer; a globe that isn't cut open is solid, any other single shell is a thin wall.
    const inner = cut?.next || (item.surface && !item.cutaway ? 0 : this.radius * 0.94);
    shell.halves = this.split(mesh, new THREE.Matrix4());
    const faces = mesh.userData.faces || [];
    if (item.opacity >= 0.6) {
      const wall = faces[0]?.material || this.extras.wall(item);
      shell.halves.forEach((half, k) => {
        const gap = THREE.MathUtils.degToRad(item.cutaway || 0) / 2;
        const hollow = inner && new THREE.Mesh(new THREE.SphereGeometry(inner, 48, 32, k ? Math.PI / 2 + gap : Math.PI * 1.5, Math.PI - gap), wall);
        // The rim behind, where the halves meet; a body with no cut has it all the way round.
        const rim = new THREE.Mesh(new THREE.RingGeometry(inner, item.size[0], 48, 1, item.cutaway ? -Math.PI / 2 : 0, item.cutaway ? Math.PI : Math.PI * 2), wall);
        rim.rotation.y = Math.PI / 2;
        [hollow, rim].filter(Boolean).forEach(each => { each.userData.part = mesh.userData.part; each.receiveShadow = true; half.add(each); });
      });
    }
    shell.halves.forEach(half => mesh.add(half));
    shell.faces = faces.map(face => ({ face, way: Math.cos(face.rotation.y) < 0 ? -1 : 1 }));
  }

  // How far shell i stands open, in the scene's units; the features on it travel with the halves of the outermost.
  openShell(shell, wide) {
    const { mesh } = shell;
    const on = wide > 1e-4;
    if (on && !shell.halves) this.halve(shell);
    if (!shell.halves) return;
    if (on !== shell.on) {
      shell.on = on;
      mesh.geometry.setDrawRange(0, on ? 0 : Infinity); // the whole one draws nothing while its halves stand in for it
      shell.halves.forEach(half => { half.visible = on; half.material = mesh.material; half.children.forEach(child => { child.visible = on; }); });
    }
    shell.halves.forEach((half, k) => { half.position.x = k ? wide : -wide; });
    shell.faces.forEach(({ face, way }) => { face.position.x = way * wide; });
    const anchor = shell.cut?.anchor;
    if (anchor) { anchor.position.x -= shell.last; shell.last = on ? Math.sign(anchor.position.x) * wide : 0; anchor.position.x += shell.last; }
  }

  // ---- coming together

  // Before the first frame: every part where it comes from. room: how far off the middle is out of the frame.
  begin(room) {
    if (still()) return;
    this.built = false;
    this.pieces.forEach(piece => piece.size.set(0));
    this.joined.forEach(part => part.size.set(0));
    this.late.forEach(part => part.size.set(0));
    this.shells.forEach(shell => shell.open.set(room * 1.4 + shell.item.size[0]));
    if (this.kind === 'orbits') return;
    const { centre, reach } = this;
    this.pieces.forEach(piece => {
      piece.from.copy(piece.middle).sub(centre);
      if (this.kind === 'gather') { piece.from.multiplyScalar(0.5); return; }
      if (this.isBase(piece)) piece.from.set(0, -1, 0);
      else if (piece.from.length() < reach * 0.08) piece.from.set(0, 1, 0);
      piece.from.normalize().multiplyScalar(reach * 0.85);
    });
  }

  // The ground a model stands on: flat, low and wide.
  isBase(piece) {
    const size = piece.box.max.clone().sub(piece.box.min);
    return size.y < Math.max(size.x, size.z) * 0.12 && piece.middle.y < this.centre.y && Math.max(size.x, size.z) > this.reach * 0.9;
  }

  start() {
    if (this.built || this.started) return;
    this.started = true;
    if (this.kind !== 'orbits') this.turn.set(-0.5).to(0);
    let at = 150;
    const inside = this.pieces.filter(piece => !piece.on).sort((a, b) => this.isBase(b) - this.isBase(a) || this.depth(a) - this.depth(b));
    const gap = Math.min(PART_GAP, MOST / Math.max(1, inside.length));
    const seat = 0.5 / Math.sqrt(Math.max(1, inside.length));
    inside.forEach(piece => {
      this.after(at, () => {
        piece.size.tune(this.kind === 'orbits' ? 0.7 : 0.4, 1).to(1);
        if (this.kind === 'gather') { piece.size.tune(0.6, 1); piece.come.tune(0.9, 0.95).set(1).to(0); return; }
        if (this.kind !== 'parts') return;
        piece.come.set(1).to(0);
        this.after(340, () => { this.hit.kick(seat); this.turn.kick(seat * 0.4); });
      });
      at += gap;
    });
    if (inside.length) at += 200;
    [...this.shells].reverse().forEach((shell, i) => {
      this.after(at, () => {
        shell.open.tune(0.6, 0.86).to(0);
        this.after(400, () => { this.hit.kick(0.45 + i * 0.2); this.turn.kick(0.3); });
      });
      at += SHELL_GAP;
    });
    if (this.shells.length) at += 330;
    if (this.kind === 'gather') { at += 350; this.after(at, () => this.hit.kick(0.3)); }
    const last = [...this.joined, ...this.pieces.filter(piece => piece.on), ...this.late];
    last.forEach((part, i) => this.after(at + (i * 240) / last.length, () => part.size.to(1)));
    this.after(at + (last.length ? 520 : 260), () => { this.built = true; });
  }

  // From the inside out: a part is in before the one that goes round it.
  depth(piece) {
    if (this.kind === 'orbits') return piece.item.orbit?.radius || 0;
    return piece.middle.distanceTo(this.centre) + piece.radius;
  }

  // Something that appears once the parts are in (an arrow, a measure).
  add(object) { this.late.push({ object, size: this.spring(1, 0.36, 1, 0.004) }); }

  // ---- opening to a part

  // room: how far a shell can slide before it leaves the frame.
  pick(name, room = Infinity) {
    if (name === this.picked) return;
    this.picked = name;
    if (name && !this.lit.has(name)) this.lit.set(name, this.spring(0, 0.3, 1, 0.004));
    this.lit.forEach((glow, key) => glow.to(key === name ? 1 : 0));
    if (this.kind === 'layers') this.openLayers(name, room);
    else if (this.kind === 'parts' && !this.moves) this.openParts(name);
    this.wake();
  }

  openLayers(name, room) {
    const under = this.pieces.some(piece => !piece.on && piece.mesh.userData.part === name);
    const own = this.shells.find(shell => shell.mesh.userData.part === name);
    const on = this.pieces.some(piece => piece.on && piece.mesh.userData.part === name);
    const depth = !name || on ? 0 : own ? own.i : under || this.known(name) ? this.shells.length : 0;
    const count = this.shells.length;
    this.shells.forEach((shell, i) => {
      const wide = mix(0.95, 0.5, count > 1 ? i / (count - 1) : 0) * (0.62 + (0.38 * (depth - i)) / count) * this.radius;
      const opens = i < depth;
      // Each slides as much less as the outermost has to, so they stay one behind the other.
      shell.open.tune(opens ? 0.62 : 0.5, opens ? 0.72 : 0.8).to(opens ? wide * Math.min(1, room / (0.95 * this.radius)) : 0);
    });
  }

  known(name) { let found = false; this.group.traverse(object => { found ||= object.userData.part === name; }); return found; }

  openParts(name) {
    const { THREE, reach } = this;
    const mine = this.pieces.filter(piece => name && piece.mesh.userData.part === name);
    const away = new THREE.Vector3();
    this.pieces.forEach(piece => {
      piece.out ||= [0, 1, 2].map(() => this.spring(0, 0.62, 0.8, 0.001));
      away.set(0, 0, 0);
      if (mine.length && !this.isBase(piece)) {
        if (mine.includes(piece)) this.wayOut(piece, away);
        else {
          const near = mine.reduce((a, b) => (b.middle.distanceTo(piece.middle) < a.middle.distanceTo(piece.middle) ? b : a));
          away.copy(piece.middle).sub(near.middle);
          const distance = away.length();
          if (distance > 1e-3 && !this.holds(piece, near)) away.multiplyScalar((reach * 0.42 * Math.exp(-distance / reach)) / distance);
          else away.set(0, 0, 0);
          if (!this.holds(piece, near)) this.clear(piece, near, away);
        }
      }
      piece.out.forEach((spring, k) => spring.tune(mine.length ? 0.62 : 0.5, mine.length ? 0.78 : 0.86).to(away.getComponent(k)));
    });
  }

  // A part standing between the student and the picked one moves on until it no longer covers it, the shortest way.
  clear(piece, near, away) {
    const { THREE } = this;
    if (piece.item.opacity < 0.6) return;
    const eye = this.extras.eye();
    const sight = new THREE.Ray(eye, near.middle.clone().sub(eye).normalize());
    const box = piece.box.clone().translate(away);
    const hit = sight.intersectBox(box, new THREE.Vector3());
    if (!hit || hit.distanceTo(eye) > near.middle.distanceTo(eye) - near.radius * 0.5) return;
    const room = near.radius * 0.8;
    const ways = [[1, 0, 0, hit.x - box.min.x], [-1, 0, 0, box.max.x - hit.x], [0, 1, 0, hit.y - box.min.y], [0, 0, 1, hit.z - box.min.z], [0, 0, -1, box.max.z - hit.z]]
      .filter(([x, y, z]) => Math.abs(sight.direction.dot(new THREE.Vector3(x, y, z))) < 0.75); // not along the line of sight
    const [x, y, z, distance] = ways.sort((a, b) => a[3] - b[3])[0];
    away.add(new THREE.Vector3(x, y, z).multiplyScalar(Math.min(distance + room, this.reach)));
  }

  // One part inside another, which hides it.
  holds(outer, inner) { return outer !== inner && outer.item.opacity >= 0.6 && outer.radius > inner.radius && outer.box.containsPoint(inner.middle); }

  // A part inside another slides out of it, the shortest way, sooner toward the student than away.
  wayOut(piece, out) {
    const holder = this.pieces.filter(other => this.holds(other, piece)).sort((a, b) => b.radius - a.radius)[0];
    if (!holder) return;
    const { THREE } = this;
    const eye = this.extras.eye().sub(piece.middle).normalize();
    let best = Infinity;
    [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1]].forEach(([x, y, z]) => {
      const way = new THREE.Vector3(x, y, z);
      const along = (box, v) => (v.x + v.y + v.z > 0 ? box.max : box.min).dot(v);
      const distance = along(holder.box, way) + along(piece.box, way.clone().negate()) + piece.radius * 0.15;
      const cost = distance * (1.4 - way.dot(eye));
      if (cost < best) { best = cost; out.copy(way).multiplyScalar(Math.min(distance, this.reach * 0.9)); }
    });
  }

  // ---- drawing

  // Puts the offsets on, after the scene has moved its own parts. Call lift() before it does.
  place() {
    const { group } = this;
    this.pieces.forEach(piece => {
      const { root, last, come, size } = piece;
      const s = clamp(size.x, 0, 1);
      last.set(0, 0, 0);
      if (this.kind === 'orbits') { if (piece.item.orbit) last.set(...piece.item.orbit.center).sub(root.position).multiplyScalar(1 - s); }
      else if (come.x) last.copy(piece.from).multiplyScalar(come.x);
      if (piece.out) last.set(last.x + piece.out[0].x, last.y + piece.out[1].x, last.z + piece.out[2].x);
      // What lies on a body's surface rises through it into its place.
      const grown = piece.on && root.position.distanceTo(this.body.mesh.position) < 1e-3 ? mix(0.8, 1, s) : Math.max(0.001, s);
      const wide = this.shells.length && piece.on && !piece.through ? this.shells[0].open.x : 0;
      if (this.built && wide > 1e-4) this.carry(piece, wide);
      else if (piece.halves) this.whole(piece);
      if (this.unit !== 1) last.divideScalar(this.unit);
      piece.roots.forEach(part => { part.root.visible = s > 0.004; part.root.scale.copy(part.scale).multiplyScalar(grown); part.root.position.add(last); });
    });
    this.shells.forEach(shell => this.openShell(shell, Math.max(0, shell.open.x)));
    this.late.forEach(({ object, size }) => { object.visible = size.x > 0.004; object.scale.setScalar(Math.max(0.001, clamp(size.x, 0, 1))); });
    group.rotation.y = this.turn.x;
    group.scale.setScalar(1 + this.hit.x);
    group.position.copy(this.centre).applyAxisAngle(this.up ||= new this.THREE.Vector3(0, 1, 0), this.turn.x).multiplyScalar(-1 - this.hit.x).add(this.centre); // about its own middle
    this.lit.forEach((glow, name) => { if (glow.shown !== glow.x) { glow.shown = glow.x; this.glow(name, glow.x); } });
  }

  lift() {
    this.pieces.forEach(piece => { piece.roots.forEach(({ root, scale }) => { root.position.sub(piece.last); root.scale.copy(scale); }); piece.last.set(0, 0, 0); });
    this.group.rotation.y = 0;
    this.group.scale.setScalar(1);
    this.group.position.set(0, 0, 0);
  }

  // A joined part (a rod between two others) spans its ends wherever they are: it only thickens in, once they have landed.
  thicken() {
    this.joined.forEach(({ mesh, size }) => { if (size.x < 1) { if (size.x < 0.004) mesh.visible = false; mesh.scale.x = mesh.scale.z = Math.max(0.001, size.x); } });
  }

  // A feature goes with the half it lies on; one that lies on both parts with them.
  carry(piece, wide) {
    const { THREE, side } = this;
    const { mesh, last } = piece;
    if (piece.way === undefined) {
      const toBody = new THREE.Matrix4().copy(this.body.mesh.matrix).invert().multiply(mesh.matrix);
      const halves = this.split(mesh, toBody);
      const counts = halves.map(half => half.geometry.index.count);
      piece.way = counts[0] && counts[1] ? 0 : counts[1] ? 1 : -1;
      if (piece.way) halves.forEach(half => half.geometry.dispose());
      else { piece.halves = halves; halves.forEach(half => mesh.add(half)); piece.along = side.clone().applyQuaternion(mesh.quaternion.clone().invert()); }
    }
    if (piece.way) { last.addScaledVector(side, piece.way * wide); return; }
    mesh.geometry.setDrawRange(0, 0);
    piece.halves.forEach((half, k) => { half.visible = true; half.material = mesh.material; half.position.copy(piece.along).multiplyScalar(k ? wide : -wide); });
  }

  whole(piece) {
    if (!piece.halves[0].visible) return;
    piece.mesh.geometry.setDrawRange(0, Infinity);
    piece.halves.forEach(half => { half.visible = false; });
  }

  // The picked part is a shade brighter, in its own colour.
  glow(name, x) {
    this.group.traverse(object => {
      const paint = object.isMesh && object.userData.part === name ? object.material : null;
      if (paint?.emissive) paint.emissive.copy(paint.map ? paint.color.clone().multiplyScalar(0.3) : paint.color).multiplyScalar(0.26 * x);
    });
  }

  draw() {} // Scene3D draws, on its own frames
}
