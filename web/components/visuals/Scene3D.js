import { useEffect, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { prefersReducedMotion, visualPalette } from './palette';
import { ELEMENTS } from '../../lib/molecule.mjs';
import { Assembly, howItOpens, isNew, markSeen } from '../../lib/physics/assemble.mjs';
import { modelContents } from '../../lib/preparedModels.mjs';
import { CHECK_FRAMES, drawVerdict, paintedShare, tooManyLosses } from '../../lib/drawCheck.mjs';

const SETTLE_FRAMES = 12; // drawn after a ready-made model's last change (frames, not time: a slow phone's frames are long)
const FIND_MS = 400; // the view's turn to a part picked from the list

// A spec color: a palette role (follows the theme) or an element's CPK color (el-O, el-H...).
// Surface finishes (lib/visualSpec.mjs FINISHES). Satin is the default look of every part.
const FINISH = {
  matte: { roughness: 0.85, metalness: 0 },
  satin: { roughness: 0.42, metalness: 0.05 },
  gloss: { roughness: 0.15, metalness: 0.05 },
  metal: { roughness: 0.3, metalness: 0.9 },
  glass: { roughness: 0.05, metalness: 0 },
};

const colorOf = (role, palette) => palette[role] || ELEMENTS[String(role).slice(3)]?.color || palette.c1;

// An interactive three.js scene built from a checked scene spec (lib/visualSpec.mjs cleanScene):
// shapes, links and labels only, never code. Drag to turn, scroll or pinch to zoom, arrow keys turn
// it too. Draws only while on screen, and holds still with reduced motion. While Claude is still
// writing it, `scene` grows: new parts are added to the same scene (each grows in) and the view
// widens to fit them, so the model builds in front of the student.
// onPart(name): a part's label or the part itself was clicked (the model explorer opens on it).
// part: the part open in the explorer; the model opens to it (lib/physics/assemble.mjs). A ready-made model
// (lib/preparedModels.mjs) lights it up instead, and turns to it when `find` is on.
// fill: the model fills its box (the full-screen explorer) instead of keeping the card's shape.
export default function Scene3D({ scene, label, theme, onPart = null, part = '', find = false, fill = false }) {
  const host = useRef(null);
  const labelsRef = useRef(null);
  const api = useRef(null);
  const latest = useRef(scene);
  latest.current = scene;
  const partClick = useRef(onPart);
  partClick.current = onPart;
  const labelText = useRef(label);
  labelText.current = label;
  const [failed, setFailed] = useState(false);
  const [moved, setMoved] = useState(false);
  // Browsers keep only about 16 WebGL contexts per page and silently drop the oldest, which left
  // older models in a long Tutor chat as labels over an empty frame. So a scene holds a context
  // only while it is on screen (or close to it), gives it back when scrolled away, and rebuilds
  // if the browser takes it anyway.
  const [live, setLive] = useState(false);
  const [build, setBuild] = useState(0);
  // A frame the browser "renders" but the GPU leaves blank (a broken or repeatedly lost context)
  // must never show floating labels over nothing: the labels wait until pixels are seen, and a
  // blank frame turns into a plain note with the parts and a Try again button.
  const [blank, setBlank] = useState(false);
  // A ready-made model's file: on its way, or it didn't come (its parts are listed, with Try again).
  const [waiting, setWaiting] = useState(Boolean(scene?.model));
  const [missing, setMissing] = useState(false);
  const picked = useRef({ part, find });
  picked.current = { part, find };
  const readyKey = scene?.model ? JSON.stringify(scene.model) : '';
  const losses = useRef([]);

  useEffect(() => {
    const node = host.current;
    if (!node) return undefined;
    const near = new IntersectionObserver(([entry]) => setLive(entry.isIntersecting), { rootMargin: '400px 0px' });
    near.observe(node);
    return () => near.disconnect();
  }, [failed, blank, missing]);

  useEffect(() => {
    if (!live || blank || missing) return undefined;
    let disposed = false;
    let cleanup = () => {};
    const contents = readyKey ? modelContents(latest.current.model) : null;
    setWaiting(Boolean(contents));
    // The file and its loader come only with a ready-made model; without them the parts are listed instead.
    const file = contents ? import('./readyModel').then(async tools => ({ tools, root: await tools.loadReady(contents.model.file) }))
      .catch(error => { console.error('[visual] ready-made model failed to load', error); return null; }) : null;
    Promise.all([import('three'), import('three/examples/jsm/controls/OrbitControls.js'), import('three/examples/jsm/environments/RoomEnvironment.js'), import('three/examples/jsm/geometries/RoundedBoxGeometry.js'), file]).then(([THREE, { OrbitControls }, { RoomEnvironment }, { RoundedBoxGeometry }, given]) => {
      if (disposed || !host.current) return;
      if (contents) { setWaiting(false); if (!given) { setMissing(true); return; } }
      const canvasHost = host.current;
      let renderer;
      try {
        renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
      } catch {
        setFailed(true);
        return;
      }
      const palette = visualPalette();
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.localClippingEnabled = true; // surface features on a cut-open body are cut with it
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      const canvas = renderer.domElement;
      const onLost = event => {
        event.preventDefault();
        if (disposed) return;
        const { losses: kept, giveUp } = tooManyLosses(losses.current, performance.now());
        losses.current = kept;
        if (giveUp) { console.warn('[visual] 3D context keeps being lost; showing the parts instead'); setBlank(true); }
        else setBuild(n => n + 1); // a fresh scene with a fresh context
      };
      canvas.addEventListener('webglcontextlost', onLost);
      canvas.className = 'cv-3d-canvas';
      canvas.setAttribute('role', 'img');
      const describe = text => canvas.setAttribute('aria-label', `${String(text || 'Model').replace(/[.\s]+$/, '')}. Interactive 3D model: drag or use the arrow keys to turn it, scroll to zoom.`);
      describe(labelText.current);
      canvas.tabIndex = 0;
      canvasHost.prepend(canvas);

      const world = new THREE.Scene();
      // A soft studio room reflected in metal and gloss, so steel reads as steel rather than grey paint.
      const pmrem = new THREE.PMREMGenerator(renderer);
      const room = new RoomEnvironment();
      world.environment = pmrem.fromScene(room, 0.04).texture;
      world.environmentIntensity = 0.45;
      room.dispose?.();
      pmrem.dispose();
      // A soft shadow under the model grounds it on the card (a shadow-only floor, nothing drawn around it).
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFShadowMap; // PCFSoftShadowMap is gone from this three.js
      const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 200);
      camera.position.set(...latest.current.camera);
      const sky = new THREE.HemisphereLight(0xffffff, 0xd9dcd5, 1.9);
      world.add(sky);
      const sun = new THREE.DirectionalLight(0xffffff, 1.5);
      sun.position.set(6, 10, 8);
      sun.castShadow = true;
      sun.shadow.mapSize.set(1024, 1024);
      sun.shadow.radius = 6;
      sun.shadow.bias = -0.0005;
      world.add(sun);
      world.add(sun.target);
      const floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.16 }));
      floor.rotation.x = -Math.PI / 2;
      floor.receiveShadow = true;
      world.add(floor);
      const rim = new THREE.DirectionalLight(0xffffff, 0.45);
      rim.position.set(-8, 4, -6);
      world.add(rim);

      const group = new THREE.Group();
      world.add(group);
      const color = role => new THREE.Color(colorOf(role, palette));
      const painted = [];
      // Once the model has been redrawn plain (see plainer below), parts added after that are plain too.
      const look = { plain: false };
      const flat = old => new THREE.MeshLambertMaterial({ color: old.color.clone(), map: old.map || null, transparent: old.transparent, opacity: old.opacity, depthWrite: old.depthWrite, side: old.side, clippingPlanes: old.clippingPlanes, clipIntersection: old.clipIntersection });
      const paint = (material, role) => {
        let used = material;
        if (look.plain && material.isMeshStandardMaterial) { used = flat(material); material.dispose(); }
        painted.push({ material: used, role });
        return used;
      };
      // A theme switch recolors the scene in place: the view and any motion carry on.
      const recolor = () => {
        const now = visualPalette();
        const night = document.documentElement.getAttribute('data-theme') === 'dark';
        painted.forEach(({ material, role }) => { if (role !== 'surface') material.color.set(colorOf(role, now)); });
        sky.groundColor.set(night ? 0x1a1a1c : 0xd9dcd5);
        // A ready-made model's shape is all in fine relief: less light from everywhere, more from one side, so bone reads as bone.
        sky.intensity = contents ? 1 : night ? 1.6 : 1.9;
        sun.intensity = contents ? 2.3 : night ? 1.7 : 1.5;
        renderer.toneMappingExposure = night ? 1.05 : 1.0;
        if (contents) { tint(ready.byName.get(ready.lit)?.userData.worn); wake(); }
      };
      const geometryFor = ({ shape, size: [a = 1, b = a, c = a], points, closed, profile, outline, sides, turns, teeth, hole, cutaway, cap, surface }) => {
        switch (shape) {
          // A cutaway sphere opens toward +z (the gap centred on it); a cap is the patch of surface around +y.
          case 'sphere': {
            if (!cutaway) break;
            const gap = THREE.MathUtils.degToRad(cutaway);
            const cut = new THREE.SphereGeometry(a, surface ? 128 : 64, surface ? 64 : 32, Math.PI / 2 + gap / 2, Math.PI * 2 - gap);
            // A photo is laid on the whole way round: three.js would stretch it over the part left after the cut.
            if (surface) { const uv = cut.attributes.uv; for (let i = 0; i < uv.count; i += 1) uv.setX(i, (Math.PI / 2 + gap / 2 + uv.getX(i) * (Math.PI * 2 - gap)) / (Math.PI * 2)); }
            return cut;
          }
          default: break;
        }
        switch (shape) {
          case 'sphere': return cap ? new THREE.SphereGeometry(a, 48, 12, 0, Math.PI * 2, 0, THREE.MathUtils.degToRad(cap)) : new THREE.SphereGeometry(a, surface ? 128 : 48, surface ? 64 : 32);
          // Edges softly rounded, as made things are: a box reads as a part, not a placeholder block.
          case 'box': return new RoundedBoxGeometry(a, b, c, 2, Math.min(a, b, c) * 0.08);
          // [radius, height] or [top radius, height, bottom radius] (a tapered part); sides makes it a
          // prism with that many flat faces (a hex nut, a triangular prism, a pencil).
          case 'cylinder': return new THREE.CylinderGeometry(a, c, b, sides || 48);
          // A coil (size [radius, wire radius, height], turns): a spring, a coiled wire, a spiral path.
          case 'coil': {
            const steps = Math.max(24, Math.round(turns * 24));
            const helix = Array.from({ length: steps + 1 }, (_, i) => {
              const t = i / steps;
              const angle = t * turns * Math.PI * 2;
              return new THREE.Vector3(Math.cos(angle) * a, (t - 0.5) * c, Math.sin(angle) * a);
            });
            return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(helix), Math.min(1200, steps * 2), Math.min(b, a * 0.9), 10, false);
          }
          // A toothed wheel (size [radius, depth], teeth, hole as a share of the radius), facing z like an extrude.
          case 'gear': {
            const tall = Math.min(a * 0.2, ((Math.PI * 2 * a) / teeth) * 0.45);
            const rim = [];
            for (let i = 0; i < teeth; i += 1) {
              const at = (i / teeth) * Math.PI * 2;
              const pitch = (Math.PI * 2) / teeth;
              [[0, a - tall], [0.2, a], [0.5, a], [0.7, a - tall]].forEach(([share, r]) => rim.push(new THREE.Vector2(Math.cos(at + share * pitch) * r, Math.sin(at + share * pitch) * r)));
            }
            const wheel = new THREE.Shape(rim);
            if (hole) wheel.holes.push(new THREE.Path().absarc(0, 0, a * hole, 0, Math.PI * 2, true));
            const bevel = Math.min(0.03, b * 0.15);
            const geometry = new THREE.ExtrudeGeometry(wheel, { depth: b, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 24 });
            geometry.translate(0, 0, -b / 2);
            return geometry;
          }
          // A smooth tube through the points (a backbone, a pipe, a vessel), size [radius].
          case 'tube': {
            const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)), Boolean(closed), 'centripetal');
            return new THREE.TubeGeometry(curve, Math.min(400, points.length * 16), a, 16, Boolean(closed));
          }
          // A round turned part: the [radius, height] profile spun around the y axis.
          case 'lathe': return new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), 64);
          // A flat outline given depth (size [depth]), centred on its depth, edges softly rounded.
          case 'extrude': {
            const outlineShape = new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y)));
            const bevel = Math.min(0.04, a * 0.15);
            const geometry = new THREE.ExtrudeGeometry(outlineShape, { depth: a, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 24 });
            geometry.translate(0, 0, -a / 2);
            return geometry;
          }
          case 'cone': return new THREE.ConeGeometry(a, b, 48);
          case 'torus': return new THREE.TorusGeometry(a, Math.min(b, a), 24, 96);
          case 'capsule': return new THREE.CapsuleGeometry(a, b, 8, 24);
          default: return new THREE.PlaneGeometry(a, b);
        }
      };
      const labelled = [];
      // Layers cut open alike (same centre and cut): each one's label anchor sits halfway across its own band of the cut
      // face (between it and the next layer in), the layers taking turns above and below the middle so their labels part.
      const cuts = [];
      const placeCuts = () => {
        cuts.forEach(cut => {
          const inner = cuts.filter(other => other.at === cut.at && other.cutaway === cut.cutaway && other.radius < cut.radius);
          const next = Math.max(0, ...inner.map(other => other.radius));
          // Its faces are the half ring from the next layer in to its own edge, so no two layers' faces overlap.
          if (cut.next !== next) {
            cut.next = next;
            (cut.mesh.userData.faces || []).forEach(disc => { disc.geometry.dispose(); disc.geometry = next ? new THREE.RingGeometry(next, cut.radius, 48, 1, -Math.PI / 2, Math.PI) : new THREE.CircleGeometry(cut.radius, 48, -Math.PI / 2, Math.PI); });
          }
          const r = (cut.radius + next) / 2;
          const lift = (inner.length % 2 ? -1 : 1) * 0.6;
          const phi = Math.PI / 2 - THREE.MathUtils.degToRad(cut.cutaway) / 2;
          cut.anchor?.position.set(-Math.cos(phi) * r * Math.cos(lift), r * Math.sin(lift), Math.sin(phi) * r * Math.cos(lift));
        });
      };
      let lastTube = null; // the last named line, for the unnamed pieces of it that follow
      const continues = (line, item) => {
        if (line.position !== String(item.position)) return false;
        const ends = line.entry.paths.flatMap(({ points }) => [points[0], points.at(-1)]);
        const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-3;
        if ([item.points[0], item.points.at(-1)].some(end => ends.some(other => near(end, other)))) return true;
        const reach = point => Math.hypot(...point);
        const radius = reach(line.entry.paths[0].points[0]);
        return radius > 0 && line.entry.paths[0].points.every(point => Math.abs(reach(point) - radius) < radius * 0.01)
          && item.points.every(point => Math.abs(reach(point) - radius) < radius * 0.01);
      };
      const sets = new Map(); // a named part's shape -> its label entry, for the unnamed copies of it that come after it
      // A feature on the surface of a body that is cut open (a patch, a crater, a peak) is cut by the same wedge, so it never
      // covers the cut and the layers it shows: two planes through the body's axis, in its own turn, cut away what lies
      // between them (clipIntersection: only what is behind both). Kept in step with the body each frame.
      const features = [];
      const clips = [];
      const clipFeatures = () => {
        if (!cuts.length) return;
        group.updateMatrixWorld(true);
        features.forEach(feature => {
          if (feature.clip) return;
          const centre = feature.mesh.getWorldPosition(new THREE.Vector3());
          const body = cuts.filter(cut => {
            const at = cut.mesh.getWorldPosition(new THREE.Vector3());
            const outer = Math.max(...cuts.filter(other => other.at === cut.at).map(other => other.radius));
            if (cut.radius !== outer) return false;
            const off = centre.distanceTo(at);
            // A cap is a piece of a sphere centred on the body; any other feature sits on its surface.
            return feature.cap ? off < outer * 0.15 && feature.radius > outer * 0.8 && feature.radius < outer * 1.3 : off > outer * 0.75 && off < outer * 1.3;
          })[0];
          if (!body) return;
          let clip = clips.find(item => item.body === body);
          if (!clip) {
            const half = toRad(body.cutaway) / 2;
            const [a, b] = [Math.PI / 2 - half, Math.PI / 2 + half];
            const local = [new THREE.Plane(new THREE.Vector3(-Math.sin(a), 0, -Math.cos(a)), 0), new THREE.Plane(new THREE.Vector3(Math.sin(b), 0, Math.cos(b)), 0)];
            clip = { body, local, planes: local.map(plane => plane.clone()) };
            clips.push(clip);
          }
          feature.clip = clip;
          feature.mesh.material.clippingPlanes = clip.planes;
          feature.mesh.material.clipIntersection = true;
          feature.mesh.material.needsUpdate = true;
        });
      };
      // Whether a point of a part lies in the wedge cut away with the body it sits on (see clipFeatures).
      const cutOff = (object, point) => {
        const planes = object?.material?.clipIntersection ? object.material.clippingPlanes : null;
        return Boolean(planes?.length) && planes.every(plane => plane.distanceToPoint(point) < 0);
      };
      const placeClips = () => clips.forEach(clip => {
        clip.body.mesh.updateWorldMatrix(true, false);
        clip.planes.forEach((plane, i) => plane.copy(clip.local[i]).applyMatrix4(clip.body.mesh.matrixWorld));
      });
      const orbiting = [];
      let globeBody = null; // a globe's photo-carrying body (lib/globe.mjs), framed with room for its names
      const moving = [];
      const joins = [];
      const joinA = new THREE.Vector3();
      const joinB = new THREE.Vector3();
      const upward = new THREE.Vector3(0, 1, 0);
      const named = new Map(); // a part's id (never shown) -> its mesh, for the parts joined to it
      const growing = [];
      let build = null; // how the model comes together and opens to a part (lib/physics/assemble.mjs), once all of it is here
      const toRad = THREE.MathUtils.degToRad;
      const still = prefersReducedMotion();
      // A part added while the model is being built grows in; the first build and reduced motion just appear.
      const grow = (object, animate) => {
        if (!animate || still) return;
        object.scale.setScalar(0.001);
        growing.push({ object, start: performance.now() });
      };
      const colored = []; // each part's color and the paints it was drawn with (a finished model may change a part's color)
      const addObject = item => {
        const first = painted.length;
        const surface = FINISH[item.finish] || FINISH.satin;
        const material = paint(new THREE.MeshStandardMaterial({
          color: color(item.color), roughness: surface.roughness, metalness: surface.metalness,
          // A see-through part (a cell membrane) doesn't hide what is inside it.
          transparent: item.opacity < 1, opacity: item.opacity, depthWrite: item.opacity >= 1, side: item.shape === 'plane' || item.cutaway || item.cap ? THREE.DoubleSide : THREE.FrontSide,
          flatShading: Boolean(item.sides), // a prism's faces read as flat faces
        }), item.color);
        if (item.finish === 'glass') { material.transparent = true; material.opacity = Math.min(material.opacity, 0.25); material.depthWrite = false; }
        // A globe's surface (lib/globe.mjs): the body's real photo, turned round its axis by "turn" degrees. The photo is
        // the app's own (public/visuals/globes/); its cut faces keep the layer's color (cloned below, before the photo).
        const faceMaterial = item.cutaway ? material.clone() : null;
        if (item.surface) {
          // Until the photo is in, the body shows in its layer's color (never a blank white ball); then the photo, white
          // under it in every theme so its own colors show.
          material.roughness = 0.95;
          material.metalness = 0;
          // Its paint entry follows the material if the model is redrawn plain before the photo comes.
          const entry = painted.find(each => each.material === material);
          new THREE.TextureLoader().load(`/visuals/globes/${item.surface}.jpg`, photo => {
            if (disposed) { photo.dispose(); return; }
            photo.colorSpace = THREE.SRGBColorSpace;
            photo.wrapS = THREE.RepeatWrapping;
            photo.offset.x = -item.turn / 360;
            photo.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
            entry.role = 'surface';
            entry.material.map = photo;
            entry.material.color.set(0xffffff);
            entry.material.needsUpdate = true;
          });
        }
        const mesh = new THREE.Mesh(geometryFor(item), material);
        mesh.castShadow = material.opacity >= 0.5;
        if (item.surface) globeBody = { mesh, radius: item.size[0] };
        if (item.cutaway) {
          // The two flat faces of the cut, in the layer's color. Layers cut alike share these planes: a smaller one is drawn
          // in front, so each layer shows as its own band (core, then mantle, then crust).
          const face = paint(faceMaterial, item.color);
          face.side = THREE.DoubleSide;
          const half = THREE.MathUtils.degToRad(item.cutaway) / 2;
          mesh.userData.faces = [Math.PI / 2 - half, Math.PI / 2 + half].map(phi => {
            const disc = new THREE.Mesh(new THREE.CircleGeometry(item.size[0], 48, -Math.PI / 2, Math.PI), face);
            disc.rotation.y = phi + Math.PI; // the half disc's +x side turned to lie along the cut edge at phi
            disc.userData.part = item.label || ''; // a click on the cut face opens the layer
            mesh.add(disc);
            return disc;
          });
          // Every cut layer counts, named or not, so the layer around it starts its band at its edge.
          cuts.push({ mesh, anchor: null, radius: item.size[0], cutaway: item.cutaway, at: item.position.join() });
          placeCuts();
        }
        mesh.position.set(...item.position);
        mesh.rotation.set(toRad(item.rotation[0]), toRad(item.rotation[1]), toRad(item.rotation[2]));
        if (item.shape === 'plane' && !item.rotation.some(Boolean)) mesh.rotation.x = -Math.PI / 2;
        if (item.id) named.set(item.id, mesh);
        if (item.motion?.type === 'join') {
          // A part joined between two other parts (a rod, a lever, a cable): each frame it spans their
          // centres, so it follows them as they move (a connecting rod between a crank and a piston).
          group.add(mesh);
          joins.push({ mesh, from: item.motion.from, to: item.motion.to, length: Math.max(0.01, item.size[1] ?? item.size[0] ?? 1) });
        } else if (item.motion) {
          // A moving part hangs from a pivot at the point it turns about, so a crank throw swings
          // around the crank's axis and a piston slides along its bore.
          const pivot = new THREE.Group();
          const about = item.motion.about || item.position;
          pivot.position.set(...about);
          mesh.position.set(item.position[0] - about[0], item.position[1] - about[1], item.position[2] - about[2]);
          pivot.add(mesh);
          group.add(pivot);
          moving.push({ ...item.motion, pivot, home: pivot.position.clone(), axis: new THREE.Vector3(...item.motion.axis).normalize() });
        } else {
          group.add(mesh);
        }
        if (item.orbit) orbiting.push({ mesh, ...item.orbit, phase: Math.atan2(item.position[2] - item.orbit.center[2], item.position[0] - item.orbit.center[0]) || 0 });
        // The label sits just above the part's top, whatever its shape and turn (a wide flat chassis
        // gets its label on its top, not a width above it).
        mesh.userData.part = item.label || ''; // which part this is (a click on it opens it in the explorer)
        // The unnamed copies that follow a named part (its repeat, or the same shape written out again) are that part:
        // a click on any of them opens it, and its label can stand on whichever copy shows (see placeLabels).
        const sig = JSON.stringify([item.shape, item.size, item.profile, item.outline, item.points, item.teeth, item.sides, item.cutaway, item.cap]);
        const owner = item.label ? null : sets.get(sig);
        if (owner) {
          mesh.userData.part = owner.text;
          mesh.geometry.computeBoundingBox();
          const anchor = new THREE.Object3D();
          if (item.cap) anchor.position.set(0, item.size[0], 0);
          else mesh.geometry.boundingBox.getCenter(anchor.position);
          mesh.add(anchor);
          owner.copies.push(anchor);
        }
        // A line drawn in several pieces (a latitude broken by a cut): the unnamed pieces right after a named one, alike in
        // size, color and place, are that line, so its name can stand on whichever piece is in view. A piece continues the
        // line when it starts or ends where a piece of it does, or runs on the same sphere about the same point (a meridian
        // broken by the cut).
        if (item.shape === 'tube' && !item.label && lastTube && lastTube.color === item.color && lastTube.size === String(item.size) && continues(lastTube, item)) {
          lastTube.entry.paths.push({ mesh, points: item.points });
          mesh.userData.part = lastTube.entry.text;
        } else lastTube = null;
        if (item.label && item.shape === 'tube') {
          // A tube's label sits on the tube itself (halfway along it), not at the middle of its bounds.
          const anchor = new THREE.Object3D();
          anchor.position.set(...item.points[Math.floor(item.points.length / 2)]);
          mesh.add(anchor);
          const reach = new THREE.Box3().setFromPoints(item.points.map(point => new THREE.Vector3(...point))).getSize(new THREE.Vector3()).length();
          addTag({ object: anchor, text: item.label, offset: item.size[0] * 1.6, faint: item.opacity < 0.5, weight: reach, paths: [{ mesh, points: item.points }] });
          lastTube = { entry: labelled[labelled.length - 1], color: item.color, size: String(item.size), position: String(item.position) };
        } else if (item.label) {
          // The label sits over the middle of the part's own shape (an outline or profile need not be
          // centred on the part's position).
          mesh.geometry.computeBoundingBox();
          const anchor = new THREE.Object3D();
          // A patch on a surface is named at its middle, on the surface (the middle of its bounds is inside the body).
          if (item.cap) anchor.position.set(0, item.size[0], 0);
          else mesh.geometry.boundingBox.getCenter(anchor.position);
          mesh.add(anchor);
          // A cut-open layer is named on its own band of the cut face (see placeCuts), not at the centre all layers share.
          if (item.cutaway) { cuts.find(cut => cut.mesh === mesh).anchor = anchor; placeCuts(); }
          group.updateMatrixWorld(true);
          const box = new THREE.Box3().setFromObject(mesh);
          const centre = anchor.getWorldPosition(new THREE.Vector3());
          addTag({ object: anchor, text: item.label, offset: item.cutaway ? 0.05 : Math.max(0.05, box.max.y - centre.y) * 1.05, faint: item.opacity < 0.5, weight: box.getSize(new THREE.Vector3()).length() });
          // Layers cut open together are named in a column beside the cut (see placeColumns).
          if (item.cutaway) { const cut = cuts.find(each => each.mesh === mesh); cut.entry = labelled[labelled.length - 1]; cut.entry.cut = cut; }
        }
        // An unnamed part belongs to the nearest named part before it of the same shape (inlet and exhaust valves stay apart).
        if (item.label && item.shape !== 'tube') sets.set(sig, labelled[labelled.length - 1]);
        // A part that moves or orbits is never cut: the planes reach past the body, and it would vanish as it passed them.
        if (!item.cutaway && !item.motion && !item.orbit) features.push({ mesh, cap: Boolean(item.cap), radius: item.size[0], clip: null });
        colored.push({ color: item.color, shape: item.shape, at: [item.position, item.size, item.rotation].join('|'), paints: painted.slice(first) });
        return mesh;
      };
      const addLink = link => {
        const from = new THREE.Vector3(...link.from);
        const to = new THREE.Vector3(...link.to);
        const direction = to.clone().sub(from);
        const length = direction.length();
        if (length < 1e-3) return null;
        const material = paint(new THREE.MeshStandardMaterial({ color: color(link.color), roughness: 0.5, transparent: link.opacity < 1, opacity: link.opacity ?? 1, depthWrite: !(link.opacity < 1) }), link.color);
        const radius = link.radius || Math.max(0.03, Math.min(0.08, length * 0.02));
        const shaftLength = link.arrow ? Math.max(length - radius * 6, length * 0.6) : length;
        const holder = new THREE.Object3D();
        holder.position.copy(from);
        holder.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.clone().normalize());
        if (link.dashed) {
          // A dashed link (a hydrogen bond, an attraction between molecules): short dashes with gaps.
          const count = Math.max(2, Math.round(shaftLength / 0.32));
          const dash = (shaftLength / count) * 0.55;
          const piece = new THREE.CylinderGeometry(radius, radius, dash, 12);
          for (let k = 0; k < count; k += 1) {
            const segment = new THREE.Mesh(piece, material);
            segment.position.y = (shaftLength / count) * (k + 0.5);
            holder.add(segment);
          }
        } else {
          const shaft = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, shaftLength, 16), material);
          shaft.position.y = shaftLength / 2;
          holder.add(shaft);
        }
        if (link.arrow) {
          const head = new THREE.Mesh(new THREE.ConeGeometry(radius * 3, length - shaftLength, 24), material);
          head.position.y = shaftLength + (length - shaftLength) / 2;
          holder.add(head);
        }
        holder.children.forEach(piece => { piece.userData.part = link.label || ''; }); // a click on it opens it, like its label
        group.add(holder);
        if (link.label) {
          const middle = new THREE.Object3D();
          middle.position.copy(from.clone().add(to).multiplyScalar(0.5));
          group.add(middle);
          addTag({ object: middle, text: link.label, offset: 0.35, weight: length });
        }
        return holder;
      };
      const tags = [];
      const leaders = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      leaders.setAttribute('class', 'cv-3d-leaders');
      labelsRef.current?.appendChild(leaders);
      const addTag = entry => {
        const leader = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        leaders.appendChild(leader);
        entry.leader = leader;
        const tag = document.createElement('span');
        tag.className = 'cv-3d-label' + (entry.small ? ' is-measure' : '');
        tag.dataset.part = entry.text;
        tag.textContent = entry.text;
        tag.style.opacity = '0';
        tag.style.pointerEvents = 'none'; // a hidden label never catches a drag or a click meant for the model
        // A part's label opens it in the explorer (a measurement is not a part). A hidden label takes no click.
        if (!entry.small) tag.addEventListener('click', () => { if (tag.style.opacity !== '0') partClick.current?.(entry.text); });
        labelsRef.current?.appendChild(tag);
        entry.copies = [entry.object];
        labelled.push(entry);
        tags.push(tag);
      };

      // Frame the whole scene, whatever camera the spec gave: at once the first time, then (while the
      // model is still being built and the student hasn't moved it) the view eases out to fit new parts.
      const view = { position: new THREE.Vector3(), target: new THREE.Vector3(), moving: false, distance: 1, shift: 0 };
      // The layers cut open together (two or more named, sharing a centre and a cut), outermost first, or null.
      const COLUMN_GAP = 14;
      const PLATE_GAP = 22; // between a ready-made model and the names beside it (placePlate)
      const columnStack = () => {
        const stacks = new Map();
        cuts.forEach(cut => { if (cut.entry) stacks.set(cut.at + '|' + cut.cutaway, [...(stacks.get(cut.at + '|' + cut.cutaway) || []), cut]); });
        const stack = [...stacks.values()].sort((a, b) => b.length - a.length)[0];
        return stack && stack.length >= 2 ? stack.sort((a, b) => b.radius - a.radius) : null;
      };
      // Room for the column at a camera distance: { distance, shift }. The body moves aside (by shift px, toward the side
      // away from the cut) only as far as it must, and steps back (a larger distance) only when the frame is too narrow
      // for the body and the column side by side (a phone).
      // A globe fills at most ~70% of the frame's shorter side, so the names round it (poles, axis, places at its edge)
      // stay in view: the distance that needs, or the one given when that is already far enough.
      const globeRoom = distance => {
        const { width, height } = canvas.getBoundingClientRect();
        if (!globeBody || !width || !height) return distance;
        const radius = globeBody.radius * globeBody.mesh.getWorldScale(new THREE.Vector3()).x;
        const share = Math.min(height, width) / height;
        const most = Math.atan(0.7 * share * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))); // the outline's widest half-angle
        return Math.max(distance, radius / Math.sin(most));
      };
      const columnRoom = (distance, from, to) => {
        const stack = columnStack();
        const { width, height } = canvas.getBoundingClientRect();
        if (!stack || !width || !height) return { distance, shift: 0 };
        const outer = stack[0];
        const right = to.clone().sub(from).normalize().cross(camera.up).normalize();
        const opening = new THREE.Vector3(0, 0, 1).applyQuaternion(outer.mesh.getWorldQuaternion(new THREE.Quaternion()));
        const side = opening.dot(right) >= 0 ? 1 : -1;
        const column = Math.max(...stack.map(cut => tags[labelled.indexOf(cut.entry)]?.offsetWidth || 0)) + COLUMN_GAP + 8;
        const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
        // The body's radius on screen, in px: its outline seen from this distance (wider than radius / distance up close).
        const radius = outer.radius * outer.mesh.getWorldScale(new THREE.Vector3()).x;
        const onScreen = d => (Math.tan(Math.asin(Math.min(0.99, radius / d))) / tan) * (height / 2);
        const room = width - 24 - column;
        let far = distance;
        while (room > 40 && onScreen(far) * 2 > room && far < distance * 4) far *= 1.04;
        const shown = onScreen(far);
        return { distance: far, shift: side * Math.max(0, Math.min(column / 2, width / 2 + shown + column - width + 4)) };
      };
      // The frame is drawn shifted sideways by view.shift px (room for the column), the orbit still about the model.
      const applyShift = () => {
        const { width, height } = canvas.getBoundingClientRect();
        const shift = view.shift * (1 - (build?.middle.x || 0));
        if (shift && width && height) camera.setViewOffset(width, height, shift, 0, width, height);
        else camera.clearViewOffset();
      };
      const fit = () => {
        build?.lift(); // measured as the finished model, wherever its parts are just now
        const bounds = new THREE.Box3().setFromObject(group);
        if (bounds.isEmpty()) return;
        const center = bounds.getCenter(new THREE.Vector3());
        // The farthest surface from the centre (each part's own bounding sphere), not the box corner,
        // so a round model fills the frame.
        let radius = 1;
        const ball = new THREE.Sphere();
        group.updateMatrixWorld(true);
        group.traverse(object => {
          if (!object.isMesh) return;
          if (!object.geometry.boundingSphere) object.geometry.computeBoundingSphere();
          ball.copy(object.geometry.boundingSphere).applyMatrix4(object.matrixWorld);
          radius = Math.max(radius, ball.center.distanceTo(center) + ball.radius);
        });
        const reach = Math.max(radius, ...orbiting.map(item => item.center.reduce((sum, v, i) => sum + (v - center.getComponent(i)) ** 2, 0) ** 0.5 + item.radius + 0.5));
        // Seen from where the camera is now (the spec's camera the first time).
        const towards = camera.position.clone().sub(controls ? controls.target : center).normalize();
        if (!Number.isFinite(towards.x) || towards.lengthSq() < 1e-6) towards.set(0.6, 0.4, 0.7).normalize();
        view.distance = reach / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 0.94; // the part spheres already overstate the size
        view.position.copy(center.clone().add(towards.multiplyScalar(view.distance)));
        view.target.copy(center);
        if (ready) { // framed to its own outline: a standing skeleton fills the height, a hand the width
          const { width } = canvas.getBoundingClientRect();
          const widest = Math.max(0, ...tags.map(tag => tag.offsetWidth)) + PLATE_GAP;
          view.distance = given.tools.roomFor(THREE, ready.meshes, center, towards, camera, Math.min(0.85, Math.max(0.6, 1 - (2 * widest) / (width || 1))));
          view.position.copy(center.clone().add(towards.normalize().multiplyScalar(view.distance)));
        }
        const framed = globeRoom(view.distance);
        if (framed > view.distance) {
          view.distance = framed;
          view.position.copy(center.clone().add(towards.normalize().multiplyScalar(view.distance)));
        }
        // Layers cut open together are named in a column beside the body on its cut side: when the frame is too narrow
        // for the body and the column side by side (a phone), the body moves aside and, if it must, steps back.
        // Once the student has turned or zoomed it, the view stays where they put it (no sideways jump under them).
        if (!moved) {
          const room = columnRoom(view.distance, view.position, view.target);
          if (room.distance !== view.distance) {
            view.distance = room.distance;
            view.position.copy(center.clone().add(towards.normalize().multiplyScalar(view.distance)));
          }
          view.shift = room.shift;
          applyShift();
        }
        // The floor sits just under the model, the sun's shadow box just covers it.
        floor.position.set(center.x, bounds.min.y - 0.02, center.z);
        floor.scale.setScalar(reach * 4);
        sun.target.position.copy(center);
        sun.position.copy(center).add(new THREE.Vector3(...(ready ? [5, 13, 7] : [6, 10, 8])).setLength(reach * 3));
        Object.assign(sun.shadow.camera, { left: -reach * 1.5, right: reach * 1.5, top: reach * 1.5, bottom: -reach * 1.5, near: 0.1, far: reach * 6 });
        sun.shadow.camera.updateProjectionMatrix();
        if (ready) { renderer.shadowMap.autoUpdate = false; renderer.shadowMap.needsUpdate = true; } // it never moves: its shadow is drawn once
      };
      const addPoint = tag => {
        const point = new THREE.Object3D();
        point.position.set(...tag.position);
        group.add(point);
        addTag({ object: point, text: tag.text, offset: 0, small: true });
        return null; // nothing to grow
      };
      // Each joined part spans the centres of its two ends (a rod between a crank pin and a piston). A part whose ends
      // aren't drawn yet (still streaming in) stays hidden rather than floating where it was put.
      const placeJoins = () => {
        if (!joins.length) return;
        group.updateMatrixWorld(true);
        for (const item of joins) {
          const from = named.get(item.from);
          const to = named.get(item.to);
          item.mesh.visible = Boolean(from && to);
          if (!from || !to) continue;
          const a = group.worldToLocal(from.getWorldPosition(joinA));
          const b = group.worldToLocal(to.getWorldPosition(joinB));
          const span = joinB.copy(b).sub(a);
          const length = span.length();
          if (length < 1e-4) continue;
          item.mesh.position.copy(a).addScaledVector(span, 0.5);
          item.mesh.quaternion.setFromUnitVectors(upward, span.divideScalar(length));
          item.mesh.scale.set(1, length / item.length, 1);
        }
      };
      // A ready-made model: each part of its file is a mesh of its own, so it is clicked, named and lit like any part.
      const ready = given ? { meshes: [], byName: new Map(), lit: '', over: '', quiet: 0, pose: '' } : null;
      // A ready-made model is a hundred thousand triangles that mostly stand still: it is drawn again only for a moment after
      // something changed, and until its names have settled, so a phone isn't kept busy by a still picture.
      const wake = () => { if (ready) ready.quiet = 0; };
      const resting = () => {
        if (!ready || !check.drawn) return false;
        const pose = [...camera.position, ...camera.quaternion, ...camera.projectionMatrix.elements].map(v => Number(v).toFixed(4)).join();
        if (pose !== ready.pose) { ready.pose = pose; wake(); }
        ready.quiet += 1;
        return ready.quiet > SETTLE_FRAMES;
      };
      const nameReady = (part, weight, mesh = ready.byName.get(part)) => {
        if (!mesh || labelled.some(entry => entry.text === part)) return;
        const anchor = new THREE.Object3D();
        mesh.geometry.boundingBox.getCenter(anchor.position);
        mesh.add(anchor);
        addTag({ object: anchor, text: part, offset: 0, weight });
        const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle'); // the leader's end on the part
        dot.setAttribute('r', '2.5');
        leaders.appendChild(dot);
        labelled[labelled.length - 1].dot = dot;
      };
      if (ready) {
        const { root, tools } = given;
        world.environmentIntensity = 0.3;
        const shown = new Map(contents.parts.map(item => [item.node, item]));
        const made = new Map();
        root.updateMatrixWorld(true);
        const found = [];
        root.traverse(mesh => { if (mesh.isMesh && shown.has(mesh.name)) found.push(mesh); });
        const own = new THREE.Box3();
        found.forEach(mesh => own.expandByObject(mesh));
        const size = own.getSize(new THREE.Vector3());
        // Ten units along its longest side, whatever the file measures, standing at the middle.
        const holder = new THREE.Group();
        const scale = 10 / Math.max(size.x, size.y, size.z, 1e-6);
        holder.scale.setScalar(scale);
        holder.position.copy(own.getCenter(new THREE.Vector3())).multiplyScalar(-scale);
        group.add(holder);
        found.forEach(mesh => {
          const item = shown.get(mesh.name);
          const place = mesh.matrixWorld.clone(); // its own place, size and turn in the file
          holder.add(mesh);
          place.decompose(mesh.position, mesh.quaternion, mesh.scale);
          mesh.material = tools.surfaceOf(THREE, palette, contents.model, item, mesh, made);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          mesh.geometry.computeBoundingBox();
          mesh.userData.part = item.name;
          ready.meshes.push(mesh);
          ready.byName.set(item.name, mesh);
        });
        group.updateMatrixWorld(true);
        contents.keys.forEach((item, i) => nameReady(item.name, 1000 - i));
        // The other one of each pair is named instead when only it can be seen.
        const other = { Left: 'Right', Right: 'Left' };
        contents.keys.forEach((item, i) => nameReady(item.name.replace(/^(Left|Right)\b/, side => other[side]), 500 - i));
        // A named point on a one-piece surface: a small marker, clicked like a part.
        contents.spots.forEach((spot, i) => {
          const marker = new THREE.Mesh(new THREE.SphereGeometry(0.07, 20, 14), paint(new THREE.MeshStandardMaterial({ color: color('c3'), roughness: 0.4 }), 'c3'));
          marker.position.set(...spot.at).multiplyScalar(scale).add(holder.position);
          marker.userData.part = spot.name;
          marker.userData.marker = true;
          group.add(marker);
          marker.geometry.computeBoundingBox();
          ready.byName.set(spot.name, marker);
          nameReady(spot.name, 1000 - i, marker);
        });
        group.updateMatrixWorld(true);
        const seen = [...new Set([...ready.meshes, ...ready.byName.values()])];
        ready.eyes = { meshes: seen, ...tools.eyesOf(THREE, renderer, seen) };
      }
      // The part under the pointer is a shade brighter; the open one is in the drawing teal. A lit part inside others
      // (the vomer, the sacrum behind the hips) shows through them: the rest thins out while it can't be seen otherwise.
      const tint = worn => { const now = visualPalette(); worn?.color.set(now.c3).lerp(new THREE.Color(now.white), 0.12); };
      const wear = (mesh, how) => {
        if (!mesh) return;
        wake();
        mesh.userData.plain ??= mesh.material;
        if (mesh.userData.worn) { mesh.userData.worn.dispose(); mesh.userData.worn = null; }
        mesh.material = mesh.userData.plain;
        if (!how) { mesh.userData.plain = undefined; return; }
        const worn = mesh.userData.plain.clone();
        if (how === 'lit') { tint(worn); worn.map = null; worn.transparent = false; worn.opacity = 1; worn.depthWrite = true; }
        else worn.emissive?.set(palette.tan).multiplyScalar(0.28);
        mesh.userData.worn = worn;
        mesh.material = worn;
      };
      const thin = on => {
        if (!ready || ready.thin === on) return;
        ready.thin = on;
        wake();
        new Set(ready.meshes.map(mesh => mesh.userData.plain || mesh.material)).forEach(material => {
          material.transparent = on;
          material.opacity = on ? 0.16 : 1;
          material.depthWrite = !on;
          material.needsUpdate = true;
        });
      };
      let flight = null; // the view on its way to a part: { from, to, start }
      const find = mesh => {
        const box = new THREE.Box3().setFromObject(mesh);
        const middle = box.getCenter(new THREE.Vector3());
        const reach = box.getSize(new THREE.Vector3()).length() / 2;
        const distance = Math.min(view.distance, Math.max(reach / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * 2.4, view.distance * (ready.meshes.length > 60 ? 0.12 : 0.4))); // close enough to see it, far enough to see where it is
        const now = new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
        // The turn nearest the present one that shows the part best.
        const tries = [0, 45, -45, 90, -90, 135, -135, 180].flatMap(turn => [now.phi, Math.PI * 0.36, Math.PI * 0.6].map(phi => {
          const at = new THREE.Spherical(distance, phi, now.theta + toRad(turn));
          const from = new THREE.PerspectiveCamera(camera.fov, 1, camera.near, camera.far);
          from.position.setFromSpherical(at).add(middle);
          from.lookAt(middle);
          from.updateMatrixWorld();
          return { at, from, cost: Math.abs(turn) / 300 + Math.abs(phi - now.phi) / 12 };
        }));
        const shares = ready.eyes.share(mesh, tries.map(({ from }) => from));
        const best = tries.map((item, k) => ({ ...item, seen: shares[k] - item.cost })).reduce((a, b) => (b.seen > a.seen ? b : a));
        flight = { start: performance.now(), from: { target: controls.target.clone(), at: now }, to: { target: middle, at: best.at } };
        controls.autoRotate = false;
        moved = true;
        view.moving = false;
        setMoved(true);
      };
      const fly = time => {
        if (!flight) return;
        const t = still ? 1 : Math.min(1, (time - flight.start) / FIND_MS);
        const ease = t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2; // ease-in-out: it is already on screen
        const { from, to } = flight;
        controls.target.lerpVectors(from.target, to.target, ease);
        const mix = (a, b) => a + (b - a) * ease;
        camera.position.setFromSpherical(new THREE.Spherical(mix(from.at.radius, to.at.radius), mix(from.at.phi, to.at.phi), mix(from.at.theta, to.at.theta))).add(controls.target);
        if (t >= 1) { flight = null; ready.look = true; }
      };
      const light = (name, go) => {
        if (!ready) return;
        wear(ready.byName.get(ready.over), '');
        ready.over = '';
        if (ready.lit !== name) wear(ready.byName.get(ready.lit), '');
        ready.lit = name;
        const mesh = ready.byName.get(name);
        if (!mesh) { thin(false); return; }
        wear(mesh, 'lit');
        nameReady(name, -1); // named while it is open, whether or not it is one of the names shown from the start
        tags.forEach(tag => tag.classList.toggle('is-active', tag.dataset.part === name));
        if (go) find(mesh); else ready.look = true;
      };
      const added = { objects: 0, links: 0, tags: 0 };
      let controls = null;
      let moved = false;
      const roomBeside = (distance = view.distance) => Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * distance * camera.aspect; // from the middle to the frame's edge
      // The whole model is here: it comes together if it hasn't been watched doing so, and can open to a part.
      const assemble = (next, made) => {
        const kind = ready ? (ready.meshes.length > 3 ? 'gather' : '') : howItOpens(next);
        if (!kind) return;
        const parts = ready ? ready.meshes.map(mesh => ({ item: { size: [0] }, mesh, root: mesh })) : next.objects.map((item, i) => ({ item, mesh: made[i], root: made[i].parent === group ? made[i] : made[i].parent }));
        build = new Assembly({
          THREE, group, kind, cuts, made: parts, joined: new Set(joins.map(join => join.mesh)), moves: moving.length + joins.length > 0,
          unit: ready ? ready.meshes[0].parent.scale.x : 1,
          extras: { eye: () => camera.position.clone(), wall: item => { const role = item.surface ? 'tan' : item.color; return paint(new THREE.MeshStandardMaterial({ color: color(role), roughness: 0.9, side: THREE.DoubleSide }), role); } },
        });
        if (fill || still || !isNew(next)) return;
        made.slice(next.objects.length).forEach(object => build.add(object));
        build.begin(roomBeside());
      };
      // Adds the parts of `next` not drawn yet. Returns whether anything was added.
      const sync = (next, animate) => {
        // A part drawn while the model streamed in can come back in another color once the model is whole (its real color).
        let repainted = false;
        next.objects.slice(0, added.objects).forEach((item, i) => {
          // Only the same part: the finished model can have lost a part the stream drew (a stick turned into a link).
          const part = colored[i];
          if (!part || part.color === item.color || part.shape !== item.shape || part.at !== [item.position, item.size, item.rotation].join('|')) return;
          part.color = item.color;
          part.paints.forEach(entry => { entry.role = item.color; });
          repainted = true;
        });
        if (repainted) recolor();
        const objects = next.objects.slice(added.objects);
        const links = next.links.slice(added.links);
        const points = (next.tags || []).slice(added.tags);
        if (!objects.length && !links.length && !points.length && !(ready && !ready.framed)) return false;
        if (ready) ready.framed = true;
        const made = [...objects.map(item => addObject(item)), ...links.map(link => addLink(link)), ...points.map(addPoint)].filter(Boolean);
        added.objects = next.objects.length;
        added.links = next.links.length;
        added.tags = (next.tags || []).length;
        clipFeatures(); // a body cut open may come before or after the features on it
        placeJoins(); // in place before the view is measured
        fit(); // measured at full size, before the new parts start small
        if (!animate && partClick.current) assemble(next, made);
        else { build?.lift(); build?.stop(); build = null; }
        markSeen(next);
        made.forEach(object => { if (!joins.some(join => join.mesh === object)) grow(object, animate); }); // a joined part's length is its ends'
        return true;
      };
      if (ready) { const { width, height } = canvasHost.getBoundingClientRect(); if (width && height) camera.aspect = width / height; } // framed for this frame's shape from the start
      sync(latest.current, false);
      camera.position.copy(view.position);
      camera.lookAt(view.target);

      controls = new OrbitControls(camera, canvas);
      controls.target.copy(view.target);
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;
      // A ready-made model is looked at up close: zoom goes to where the pointer or the pinch is.
      controls.enablePan = Boolean(ready);
      controls.zoomToCursor = Boolean(ready);
      // Zoom limits follow the model's size; while the view eases to a new size they also allow where the camera is now.
      const limits = () => {
        const now = camera.position.distanceTo(controls.target);
        const keep = view.moving || moved; // never snap a camera that is easing, or that the student placed
        controls.minDistance = Math.min(view.distance * (ready ? 0.06 : 0.35), keep ? now : Infinity);
        controls.maxDistance = Math.max(view.distance * 2.5, keep ? now : 0);
      };
      limits();
      controls.autoRotate = latest.current.spin && !still;
      controls.autoRotateSpeed = 0.8;
      controls.update();
      const home = { position: camera.position.clone(), target: controls.target.clone() };
      controls.addEventListener('start', () => { wake(); flight = null; controls.autoRotate = false; moved = true; view.moving = false; limits(); setMoved(true); });

      const onKey = event => {
        const step = 0.12;
        const offset = camera.position.clone().sub(controls.target);
        const spherical = new THREE.Spherical().setFromVector3(offset);
        if (event.key === 'ArrowLeft') spherical.theta -= step;
        else if (event.key === 'ArrowRight') spherical.theta += step;
        else if (event.key === 'ArrowUp') spherical.phi = Math.max(0.15, spherical.phi - step);
        else if (event.key === 'ArrowDown') spherical.phi = Math.min(Math.PI - 0.15, spherical.phi + step);
        else if (event.key === '+' || event.key === '=') spherical.radius = Math.max(controls.minDistance, spherical.radius * 0.9);
        else if (event.key === '-') spherical.radius = Math.min(controls.maxDistance, spherical.radius * 1.1);
        else return;
        event.preventDefault();
        controls.autoRotate = false;
        moved = true; // a key turn or zoom is the student's own view, like a drag: a resize no longer moves it
        view.moving = false;
        limits();
        setMoved(true);
        camera.position.copy(controls.target.clone().add(new THREE.Vector3().setFromSpherical(spherical)));
        controls.update();
      };
      canvas.addEventListener('keydown', onKey);

      // A click (not a drag) on a part opens it, like its label.
      const ray = new THREE.Raycaster();
      const sight = new THREE.Raycaster();
      let pressed = null;
      // Only a main-button press or one finger counts: a second finger (a pinch) or another button cancels it.
      let fingers = 0;
      const onDown = event => {
        if (event.isPrimary) fingers = 0; // a new first touch: a release lost earlier (the window lost focus) can't stick
        fingers += 1;
        pressed = event.isPrimary && event.button === 0 && fingers === 1 ? { x: event.clientX, y: event.clientY } : null;
      };
      const onCancel = () => { fingers = Math.max(0, fingers - 1); pressed = null; };
      const onUp = event => {
        fingers = Math.max(0, fingers - 1);
        if (!event.isPrimary || !pressed || !partClick.current || Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 5) { pressed = null; return; }
        pressed = null;
        const box = canvas.getBoundingClientRect();
        ray.setFromCamera(new THREE.Vector2(((event.clientX - box.left) / box.width) * 2 - 1, -((event.clientY - box.top) / box.height) * 2 + 1), camera);
        // A see-through shell (a cell membrane) doesn't take the click from the parts inside it.
        const hits = ray.intersectObjects(group.children, true).filter(found => found.object.userData.part && found.object.visible && !cutOff(found.object, found.point));
        const hit = hits.find(found => (found.object.material?.opacity ?? 1) >= 0.5) || hits[0];
        if (hit) partClick.current(hit.object.userData.part);
      };
      // A mouse over a ready-made model shows which part a click would open.
      let under = null;
      const onHover = event => { if (event.pointerType === 'mouse') under = event.buttons ? null : { x: event.clientX, y: event.clientY }; };
      const onLeave = () => { under = { x: -1e4, y: -1e4 }; };
      const hover = () => {
        if (!under || !ready || !partClick.current) return;
        const box = canvas.getBoundingClientRect();
        ray.setFromCamera(new THREE.Vector2(((under.x - box.left) / box.width) * 2 - 1, -((under.y - box.top) / box.height) * 2 + 1), camera);
        under = null;
        const name = ray.intersectObjects([...ready.byName.values()], false)[0]?.object.userData.part || '';
        canvas.style.cursor = name ? 'pointer' : '';
        if (name === ready.over) return;
        if (ready.over !== ready.lit) wear(ready.byName.get(ready.over), '');
        ready.over = name;
        if (name && name !== ready.lit) wear(ready.byName.get(name), 'over');
      };
      if (ready) { canvas.addEventListener('pointermove', onHover); canvas.addEventListener('pointerleave', onLeave); }
      canvas.addEventListener('pointerdown', onDown);
      canvas.addEventListener('pointerup', onUp);
      canvas.addEventListener('pointercancel', onCancel);

      const projected = new THREE.Vector3();
      const centre = new THREE.Vector3();
      // Labels never sit on top of each other: nearest first (see-through shells last), each takes the
      // first free spot around its part (on top, beside, below, then rings further out), keeps that spot
      // while it stays free, and glides between spots. A label moved off its part gets a thin leader
      // line to it. A label with no free spot at all is hidden for that frame, never shown faded.
      // What shows at a screen point (the nearest solid part; a see-through shell counts only when nothing
      // solid is there): true when it is this label's own part, or nothing at all.
      const onOwnPart = (entry, [x, y], width, height) => {
        if (!width || !height) return true;
        ray.setFromCamera(new THREE.Vector2((x / width) * 2 - 1, -(y / height) * 2 + 1), camera);
        const hits = ray.intersectObjects(group.children, true).filter(found => found.object.isMesh && found.object.visible && found.object !== floor && !cutOff(found.object, found.point));
        const hit = hits.find(found => (found.object.material?.opacity ?? 1) >= 0.5) || hits[0];
        return !hit || hit.object === entry.object.parent || (hit.object.userData.part && hit.object.userData.part === entry.text);
      };
      // Layers cut open together are named in a column beside the body on its cut side, outermost first, each with a
      // leader to a dot on its own band of the cut face turned most toward the camera. The dots run up and out from the
      // centre, so the leaders keep the column's order and never cross; a label never sits on another layer. A layer
      // whose dot can't be seen (the cut turned away, or the band behind another part) is left out until it shows.
      const dotAt = new THREE.Vector3();
      // What shows at the dot is this layer's band of the cut face itself (not the body's outside, which the outer layer
      // also is): a cut turned away names no layers.
      const onOwnFace = (cut, [x, y], width, height) => {
        if (!width || !height) return true;
        ray.setFromCamera(new THREE.Vector2((x / width) * 2 - 1, -(y / height) * 2 + 1), camera);
        const hits = ray.intersectObjects(group.children, true).filter(found => found.object.isMesh && found.object.visible && found.object !== floor && !cutOff(found.object, found.point));
        const hit = hits.find(found => (found.object.material?.opacity ?? 1) >= 0.5) || hits[0];
        return Boolean(hit && (cut.mesh.userData.faces || []).includes(hit.object));
      };
      const columnScratch = { normal: new THREE.Vector3(), toCamera: new THREE.Vector3(), at: new THREE.Vector3(), middle: new THREE.Vector3(), scale: new THREE.Vector3() };
      const placeColumns = (width, height, toScreen, taken) => {
        const handled = new Set();
        handled.count = 0; // how many layer names show (they come out of the frame's label budget)
        const stack = columnStack();
        // A layer no longer in the column (another body became the main stack) leaves no dot behind.
        cuts.forEach(cut => { if (cut.entry?.dot && !stack?.includes(cut)) cut.entry.dot.style.opacity = '0'; });
        if (!stack) return handled;
        stack.forEach(cut => handled.add(labelled.indexOf(cut.entry)));
        const hide = cut => {
          const i = labelled.indexOf(cut.entry);
          tags[i].style.opacity = '0';
          tags[i].style.pointerEvents = 'none';
          cut.entry.leader.style.opacity = '0';
          if (cut.entry.dot) cut.entry.dot.style.opacity = '0';
          tags[i].at = undefined;
        };
        const outer = stack[0];
        const { normal, toCamera, at, middle, scale } = columnScratch;
        // The face turned most toward the camera (layers cut alike share both planes, so face k is the same plane for all).
        let face = 0;
        let facing = -1;
        (outer.mesh.userData.faces || []).forEach((disc, k) => {
          normal.set(0, 0, 1).transformDirection(disc.matrixWorld);
          toCamera.copy(camera.position).sub(disc.getWorldPosition(at)).normalize();
          const value = Math.abs(normal.dot(toCamera));
          if (value > facing) { facing = value; face = k; }
        });
        // Edge-on: the bands are too thin to point at, so no layer is named, not even the one open in the explorer (its
        // panel names it).
        if (facing < 0.15 || outer.mesh.parent?.visible === false) { stack.forEach(hide); return handled; }
        outer.mesh.getWorldPosition(middle);
        projected.copy(middle).project(camera);
        const [gx, gy] = toScreen(projected);
        // The body's outline on screen (wider than radius / distance up close, so a zoomed-in body is never overlapped).
        const radius = outer.radius * outer.mesh.getWorldScale(scale).x;
        const near = camera.position.distanceTo(middle);
        const body = near > radius ? (Math.tan(Math.asin(radius / near)) / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) * (height / 2) : Infinity;
        const stamp = performance.now();
        const rows = stack.map((cut, k) => {
          const disc = cut.mesh.userData.faces?.[face];
          if (!disc) return null;
          const m = (cut.radius + (cut.next || 0)) / 2;
          // Outer dots rise further round (50° above the middle for the outermost, 30° for the innermost), so a thin outer
          // band's dot stands clear of the next one's.
          const rise = THREE.MathUtils.degToRad(30 + (20 * (stack.length - 1 - k)) / (stack.length - 1));
          disc.localToWorld(dotAt.set(m * Math.cos(rise), m * Math.sin(rise), 0));
          projected.copy(dotAt).project(camera);
          if (projected.z > 1) return null;
          const [x, y] = toScreen(projected);
          const i = labelled.indexOf(cut.entry);
          const tag = tags[i];
          // Seen: what shows at the dot is this layer's own band (read every 150 ms, the layers taking turns).
          tag.face ??= { at: stamp - 150 + k * 25, value: false };
          if (stamp - tag.face.at >= 150) tag.face = { at: stamp, value: onOwnFace(cut, [x, y], width, height) };
          // The layer open in the explorer keeps its name, but its dot and leader show only on its own band.
          const active = tag.classList.contains('is-active');
          if (!tag.face.value && !active) return null;
          const size = tag.size || (tag.size = { w: tag.offsetWidth, h: tag.offsetHeight });
          return { cut, i, tag, x, y, w: size.w, h: size.h, pointed: tag.face.value };
        });
        stack.forEach((cut, k) => { if (!rows[k]) hide(cut); });
        // Top to bottom in the order of the dots' heights (outermost first from the start view), so no two leaders cross.
        let shown = rows.filter(Boolean).sort((p, q) => p.y - q.y);
        if (!shown.length) return handled;
        const wide = Math.max(...shown.map(row => row.w));
        // The cut side (where the dots are), else the other side; with room on neither (zoomed right in), no layer is
        // named rather than a name sitting on the body.
        const roomRight = width - 4 - (gx + body + COLUMN_GAP);
        const roomLeft = gx - body - COLUMN_GAP - 4;
        const cutSide = shown.reduce((sum, row) => sum + row.x, 0) / shown.length >= gx ? 1 : -1;
        const fits = side => (side > 0 ? roomRight : roomLeft) >= wide - 4; // within a few px: the edge clamp takes it
        let side = fits(cutSide) ? cutSide : fits(-cutSide) ? -cutSide : 0;
        if (!side) { // the layer a student opened still has its name, at the edge of the frame
          stack.forEach(cut => { if (!tags[labelled.indexOf(cut.entry)].classList.contains('is-active')) hide(cut); });
          shown = shown.filter(row => row.tag.classList.contains('is-active'));
          if (!shown.length) return handled;
          side = roomRight > roomLeft ? 1 : -1;
        }
        handled.count = shown.length;
        // Each as near its dot's height as the one above lets it be, then kept inside the frame (the drag hint included).
        const ys = [];
        shown.forEach((row, k) => { ys.push(k ? Math.max(row.y, ys[k - 1] + (shown[k - 1].h + row.h) / 2 + 6) : row.y); });
        const floorAt = height - 4 - (taken[0] && (side > 0 ? taken[0].right > width - 4 - wide - 8 : taken[0].left < 4 + wide + 8) ? height - taken[0].top + 3 : 0);
        const over = Math.max(0, ys.at(-1) + shown.at(-1).h / 2 - floorAt);
        const lift = over - Math.max(0, 4 - (ys[0] - shown[0].h / 2 - over));
        shown.forEach((row, k) => {
          const y = ys[k] - lift;
          // Left-aligned in the column on the right, right-aligned on the left.
          const edge = side > 0 ? Math.min(gx + body + COLUMN_GAP, width - 4 - row.w) : Math.max(gx - body - COLUMN_GAP, 4 + row.w);
          const x = side > 0 ? edge + row.w / 2 : edge - row.w / 2;
          const glide = still || !row.tag.at ? 1 : 0.25;
          row.tag.at = row.tag.at ? [row.tag.at[0] + (x - row.tag.at[0]) * glide, row.tag.at[1] + (y - row.tag.at[1]) * glide] : [x, y];
          row.tag.style.transform = `translate(-50%, -50%) translate(${row.tag.at[0]}px, ${row.tag.at[1]}px)`;
          row.tag.style.opacity = '1';
          row.tag.style.pointerEvents = '';
          row.tag.spot = undefined;
          taken.push({ left: row.tag.at[0] - row.w / 2, right: row.tag.at[0] + row.w / 2, top: row.tag.at[1] - row.h / 2, bottom: row.tag.at[1] + row.h / 2 });
          const entry = row.cut.entry;
          const leader = entry.leader;
          leader.setAttribute('x1', row.x.toFixed(1)); leader.setAttribute('y1', row.y.toFixed(1));
          leader.setAttribute('x2', (row.tag.at[0] - (side * row.w) / 2).toFixed(1)); leader.setAttribute('y2', row.tag.at[1].toFixed(1));
          leader.style.opacity = row.pointed ? '1' : '0';
          if (!entry.dot) {
            entry.dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
            entry.dot.setAttribute('r', '3');
            leaders.appendChild(entry.dot);
          }
          entry.dot.setAttribute('cx', row.x.toFixed(1)); entry.dot.setAttribute('cy', row.y.toFixed(1));
          entry.dot.style.opacity = row.pointed ? '1' : '0';
        });
        // Other names (places, lines) stay off the cut: the open faces count as taken.
        const corners = [];
        (outer.mesh.userData.faces || []).forEach(disc => [-90, -45, 0, 45, 90].forEach(turn => {
          const t = THREE.MathUtils.degToRad(turn);
          disc.localToWorld(dotAt.set(outer.radius * Math.cos(t), outer.radius * Math.sin(t), 0));
          projected.copy(dotAt).project(camera);
          if (projected.z <= 1) corners.push(toScreen(projected));
        }));
        if (corners.length) {
          const xs = corners.map(([x]) => x);
          const yz = corners.map(([, y]) => y);
          taken.push({ left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...yz) + 6, bottom: Math.max(...yz) - 6 });
        }
        return handled;
      };
      // A ready-made model is labelled like a plate in an anatomy book: names in a column down each side of it, on the side
      // their part is on, in the order the parts stand, each with a line to a point of its part that can be seen.
      const placePlate = () => {
        const { width, height } = canvas.getBoundingClientRect();
        const stamp = performance.now();
        const onScreen = point => {
          projected.copy(point).project(camera);
          return [((projected.x + 1) / 2) * width, ((1 - projected.y) / 2) * height, projected.z];
        };
        const active = i => tags[i].classList.contains('is-active');
        // What shows of each part, read again when the view, the frame or the open part has changed (at most every 150 ms).
        const view = [...camera.matrixWorld.elements.map(v => v.toFixed(4)), Math.round(width), Math.round(height), ready.lit, ready.thin, labelled.length].join();
        if (view !== ready.seen) wake(); // still to be read: not at rest yet
        if (view !== ready.seen && stamp - (ready.seenAt || 0) > 150) {
          ready.seen = view;
          ready.seenAt = stamp;
          const wide = Math.round(Math.min(320, width / 2));
          const tall = Math.round((wide * height) / width);
          const all = ready.eyes.see([camera], wide, tall);
          const sums = new Map(); // part -> [points, x, y] it shows at
          const add = (part, x, y) => { const sum = sums.get(part) || [0, 0, 0]; sum[0] += 1; sum[1] += x; sum[2] += y; sums.set(part, sum); };
          const rim = Math.round((24 * wide) / width); // the frame's faded edge: nothing is named there
          for (let y = rim; y < tall - rim; y += 1) for (let x = rim; x < wide - rim; x += 1) { const part = all(0, x, y); if (part >= 0) add(part, x, y); }
          // The open part shows through the others when they are thinned out.
          const lit = ready.thin ? ready.eyes.meshes.indexOf(ready.byName.get(ready.lit)) : -1;
          const alone = lit >= 0 ? ready.eyes.see([camera], wide, tall, lit) : null;
          if (alone) { sums.delete(lit); for (let y = 0; y < tall; y += 1) for (let x = 0; x < wide; x += 1) if (alone(0, x, y) === lit) add(lit, x, y); }
          labelled.forEach((entry, i) => {
            const mesh = entry.object.parent;
            const part = ready.eyes.meshes.indexOf(mesh);
            const at = part === lit ? alone : all;
            const [count, sumX, sumY] = sums.get(part) || [0, 0, 0];
            // A sliver seen through a gap (the back of the skull through the nose) is not named: it must show over some of
            // the space it takes up on screen.
            const { min, max } = mesh.geometry.boundingBox;
            const [l, t, rt, b] = Array.from({ length: 8 }, (_, k) => onScreen(centre.set(k & 1 ? max.x : min.x, k & 2 ? max.y : min.y, k & 4 ? max.z : min.z).applyMatrix4(mesh.matrixWorld)))
              .reduce(([x0, y0, x1, y1], [x, y]) => [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)], [width, height, 0, 0]);
            const space = Math.max(0, Math.min(rt, width) - Math.max(l, 0)) * Math.max(0, Math.min(b, height) - Math.max(t, 0)) * (wide / width) ** 2;
            entry.count = count;
            entry.covered = count < (active(i) || mesh.userData.marker ? 1 : Math.max(8, space * 0.04));
            if (entry.covered) return;
            // The point it has stays while it can be seen, so the line's end doesn't wander as the model turns.
            const [heldX, heldY] = onScreen(entry.object.getWorldPosition(centre));
            if (entry.spot && heldY > 24 && heldY < height - 24 && at(0, Math.floor((heldX / width) * wide), Math.floor((heldY / height) * tall)) === part) return;
            // Else the point of it nearest the middle of what shows.
            let best = null;
            for (let y = 0; y < tall; y += 1) for (let x = 0; x < wide; x += 1) {
              if (at(0, x, y) !== part) continue;
              const away = (x - sumX / count) ** 2 + (y - sumY / count) ** 2;
              if (!best || away < best.away) best = { x, y, away };
            }
            ray.setFromCamera(new THREE.Vector2(((best.x + 0.5) / wide) * 2 - 1, 1 - ((best.y + 0.5) / tall) * 2), camera);
            const hit = ray.intersectObject(mesh, false)[0];
            if (!hit) { entry.covered = !entry.spot; return; }
            entry.object.position.copy(mesh.worldToLocal(hit.point));
            entry.spot = true;
          });
        }
        const budget = Math.max(6, Math.min(16, Math.round((width * height) / 24000)));
        // The model's own edges on screen: the columns stand just outside them, or at the frame's edges when it fills the frame.
        let left = Infinity;
        let right = -Infinity;
        ready.meshes.forEach(mesh => {
          const { min, max } = mesh.geometry.boundingBox;
          for (let k = 0; k < 8; k += 1) {
            const [x, , z] = onScreen(centre.set(k & 1 ? max.x : min.x, k & 2 ? max.y : min.y, k & 4 ? max.z : min.z).applyMatrix4(mesh.matrixWorld));
            if (z < 1) { left = Math.min(left, x); right = Math.max(right, x); }
          }
        });
        const middle = (Math.max(0, left) + Math.min(width, right)) / 2;
        const edges = { [-1]: Math.max(6, left - PLATE_GAP), 1: Math.min(width - 6, right + PLATE_GAP) };
        const pairs = new Set();
        const shown = labelled.map((entry, i) => ({ entry, i, tag: tags[i] }))
          .filter(item => {
            const { entry, tag, i } = item;
            if (!entry.spot || entry.covered || (entry.weight < 0 && !active(i))) return false;
            [item.x, item.y] = onScreen(entry.object.getWorldPosition(centre));
            tag.size ||= { w: tag.offsetWidth, h: tag.offsetHeight };
            const side = Math.abs(item.x - middle) < 20 && entry.side ? entry.side : item.x < middle ? -1 : 1;
            if (side !== entry.side) { entry.side = side; tag.at = null; } // changes column at once, never glides across the model
            // A name that would lie over the point it names (a narrow frame) would seem to name what it covers.
            const end = side < 0 ? Math.max(6 + tag.size.w, edges[-1]) : Math.min(width - 6 - tag.size.w, edges[1]);
            return active(i) || (item.x - end) * -side >= 8;
          })
          .sort((p, q) => Number(active(q.i)) - Number(active(p.i)) || q.entry.weight - p.entry.weight)
          // One of a pair is named, the left or the right one: the open one, else the first unless the other shows far better.
          .filter(({ entry, i }, k, all) => {
            const pair = entry.text.replace(/^(Left|Right) /, '');
            const twin = all.find(item => item.i !== i && item.entry.text.replace(/^(Left|Right) /, '') === pair);
            if (twin && !active(i) && twin.entry.count > entry.count * 1.6) return false;
            return !pairs.has(pair) && pairs.add(pair);
          })
          .slice(0, budget);
        const hint = host.current?.querySelector('.cv-3d-hint');
        const boxes = [];
        const placed = new Set();
        [-1, 1].forEach(side => {
          const column = shown.filter(item => item.entry.side === side).sort((p, q) => p.y - q.y);
          if (!column.length) return;
          const step = column[0].tag.size.h + 6;
          const top = 8 + step / 2 + (side > 0 && moved ? 44 : 0); // under the button that puts the view back
          const bottom = (side < 0 && hint?.offsetWidth ? hint.offsetTop : height) - 6 - step / 2;
          const room = Math.max(1, Math.floor((bottom - top) / step) + 1);
          while (column.length > room) column.splice(column.indexOf(column.reduce((a, b) => (a.entry.weight < b.entry.weight && !active(a.i) ? a : b))), 1);
          // Each name as near its part's height as the ones above and below let it: halfway between pushing down and pushing up.
          const down = [];
          column.forEach((item, k) => { down[k] = Math.max(item.y, k ? down[k - 1] + step : top); });
          const up = [];
          for (let k = column.length - 1; k >= 0; k -= 1) up[k] = Math.min(column[k].y, k < column.length - 1 ? up[k + 1] - step : bottom);
          const at = down.map((y, k) => (y + up[k]) / 2);
          at.forEach((y, k) => { at[k] = Math.max(y, k ? at[k - 1] + step : top); });
          for (let k = at.length - 1; k >= 0; k -= 1) at[k] = Math.min(at[k], k < at.length - 1 ? at[k + 1] - step : bottom);
          const edge = edges[side];
          // Two neighbours whose lines would cross trade places.
          for (let pass = 0; pass < column.length; pass += 1) {
            let traded = false;
            for (let k = 1; k < column.length; k += 1) {
              const [p, q] = [column[k - 1], column[k]];
              const inner = side < 0 ? Math.min(p.x, q.x) : Math.max(p.x, q.x); // the nearer point: both lines are drawn there
              const height = (item, y) => y + (item.y - y) * ((inner - edge) / ((item.x - edge) || 1));
              if (height(p, at[k - 1]) > height(q, at[k]) + 0.5) { [column[k - 1], column[k]] = [q, p]; traded = true; }
            }
            if (!traded) break;
          }
          column.forEach((item, k) => {
            const { w, h } = item.tag.size;
            const x = side < 0 ? Math.max(6 + w / 2, edge - w / 2) : Math.min(width - 6 - w / 2, edge + w / 2);
            const box = { left: x - w / 2, right: x + w / 2, top: at[k] - h / 2, bottom: at[k] + h / 2 };
            if (boxes.some(other => box.left < other.right + 4 && box.right > other.left - 4 && box.top < other.bottom + 2 && box.bottom > other.top - 2)) return;
            boxes.push(box);
            placed.add(item.i);
            const { tag, entry } = item;
            const glide = still || !tag.at ? 1 : 0.25;
            tag.at = tag.at ? [tag.at[0] + (x - tag.at[0]) * glide, tag.at[1] + (at[k] - tag.at[1]) * glide] : [x, at[k]];
            if (Math.abs(x - tag.at[0]) + Math.abs(at[k] - tag.at[1]) > 0.5) wake(); // still gliding
            tag.style.transform = `translate(-50%, -50%) translate(${tag.at[0]}px, ${tag.at[1]}px)`;
            entry.leader.setAttribute('x1', item.x.toFixed(1)); entry.leader.setAttribute('y1', item.y.toFixed(1));
            entry.leader.setAttribute('x2', (tag.at[0] - (side * w) / 2).toFixed(1)); entry.leader.setAttribute('y2', tag.at[1].toFixed(1));
            entry.dot.setAttribute('cx', item.x.toFixed(1)); entry.dot.setAttribute('cy', item.y.toFixed(1));
          });
        });
        labelled.forEach((entry, i) => {
          const on = placed.has(i);
          tags[i].style.opacity = entry.leader.style.opacity = entry.dot.style.opacity = on ? '1' : '0';
          tags[i].style.pointerEvents = on ? '' : 'none';
          if (!on) tags[i].at = null;
        });
      };

      const placeLabels = () => {
        if (ready) { placePlate(); return; }
        const { width, height } = canvas.getBoundingClientRect();
        const toScreen = vector => [((vector.x + 1) / 2) * width, ((1 - vector.y) / 2) * height];
        // The drag hint in the bottom corner counts as taken, so no label covers it.
        const hint = host.current?.querySelector('.cv-3d-hint');
        const hintBox = hint && hint.offsetWidth ? { left: hint.offsetLeft, right: hint.offsetLeft + hint.offsetWidth, top: hint.offsetTop, bottom: hint.offsetTop + hint.offsetHeight } : null;
        const taken = hintBox ? [hintBox] : [];
        const column = placeColumns(width, height, toScreen, taken);
        // A part with copies (squares, pistons, blades) is named on a copy that shows: when the one it stands on is covered
        // (a piece on a square), the label moves to a copy whose middle is that part, so its leader never points at another.
        const stamp = performance.now();
        // A part hidden behind another solid part (a core inside a closed shell, a far-side feature) is not named: a label
        // never points at something the student can't see. Labels on see-through shells and measurements always show.
        labelled.forEach((entry, i) => {
          // Each label is looked at every 150 ms, the labels taking turns (not all in one frame).
          entry.seen ??= stamp - (i * 11) % 150;
          if (entry.small || column.has(i) || stamp - entry.seen < 150) return;
          entry.seen = stamp - ((stamp - entry.seen) % 150); // keeps its turn after a pause, so labels never all check in one frame
          // Seen when nothing solid stands between the camera and some point of it: its middle, where its label stands, or
          // one of a few points on its own surface (a board's rim around its squares, a chassis under an engine). See-through
          // shells (below 0.85) never hide what is inside them.
          const points = anchor => {
            const mesh = anchor.parent;
            const middle = anchor.getWorldPosition(new THREE.Vector3());
            const own = [middle, middle.clone().setY(middle.y + entry.offset * 0.9)];
            const where = mesh?.isMesh ? mesh.geometry?.attributes?.position : null;
            if (!where) return own;
            mesh.userData.samples ??= Array.from({ length: Math.min(12, where.count) }, (_, k) => new THREE.Vector3().fromBufferAttribute(where, Math.floor((k * where.count) / Math.min(12, where.count))));
            // A feature cut away with the body it sits on (see clipFeatures) is seen only where it is left.
            return [...own, ...mesh.userData.samples.map(point => mesh.localToWorld(point.clone()))].filter(point => !cutOff(mesh, point));
          };
          const blocks = (anchor, found) => found.object.isMesh && found.object.visible && found.object !== floor && (found.object.material?.opacity ?? 1) >= 0.85 && !cutOff(found.object, found.point)
            && found.object !== anchor.parent && !(anchor.parent?.isMesh && found.object.parent === anchor.parent) && found.object.userData.part !== entry.text;
          const shows = anchor => points(anchor).some(point => {
            projected.copy(point).project(camera);
            if (projected.z > 1 || Math.abs(projected.x) > 0.98 || Math.abs(projected.y) > 0.98) return false;
            const far = camera.position.distanceTo(point);
            sight.set(camera.position, point.sub(camera.position).normalize());
            sight.far = far * 0.98;
            return !sight.intersectObjects(group.children, true).some(found => blocks(anchor, found));
          });
          // A line's name stands on a part of that line in view, the one nearest its middle (a latitude turned half away
          // keeps its name on the half still facing the camera); with none of it in view, it has no name.
          if (entry.paths && !entry.faint) {
            const own = entry.object.parent;
            // The named piece first (nearest its middle first), then the other pieces of the same line.
            const tries = entry.paths.flatMap(({ mesh, points }, piece) => {
              const middle = (points.length - 1) / 2;
              const step = Math.max(1, Math.floor(points.length / 12));
              return points.map((_, k) => k).filter(k => k % step === 0 || k === points.length - 1 || k === Math.round(middle))
                .sort((p, q) => (piece ? 0 : Math.abs(p - middle) - Math.abs(q - middle)))
                .map(k => ({ mesh, at: points[k] }));
            });
            const seen = tries.find(({ mesh, at }) => {
              const point = mesh.localToWorld(new THREE.Vector3(...at));
              if (cutOff(mesh, point)) return false;
              projected.copy(point).project(camera);
              if (projected.z > 1 || Math.abs(projected.x) > 0.98 || Math.abs(projected.y) > 0.98) return false;
              const far = camera.position.distanceTo(point);
              sight.set(camera.position, point.sub(camera.position).normalize());
              sight.far = far * 0.98;
              return !sight.intersectObjects(group.children, true).some(found => blocks(entry.object, found));
            });
            entry.covered = seen === undefined;
            const spot = seen && own.worldToLocal(seen.mesh.localToWorld(new THREE.Vector3(...seen.at)));
            if (spot && entry.object.position.distanceToSquared(spot) > 1e-8) {
              entry.object.position.copy(spot);
              tags[i].spot = undefined;
              tags[i].own = undefined;
            }
            return;
          }
          if (entry.faint || shows(entry.object)) { entry.covered = false; entry.misses = 0; return; }
          // A set tries a few of its other copies each turn, starting where the last turn stopped.
          const others = entry.copies.filter(anchor => anchor !== entry.object);
          const start = entry.next || 0;
          const tried = Array.from({ length: Math.min(12, others.length) }, (_, k) => others[(start + k) % others.length]);
          entry.next = (start + tried.length) % Math.max(1, others.length);
          const better = tried.find(shows);
          // Hidden once every copy has been tried and none shows.
          entry.misses = better ? 0 : (entry.misses || 0) + tried.length;
          entry.covered = !better && entry.misses >= others.length;
          if (better) { entry.object = better; tags[i].spot = undefined; tags[i].own = undefined; }
        });
        const order = labelled.map(({ object, offset }, i) => {
          object.getWorldPosition(centre);
          projected.copy(centre).project(camera);
          const behind = projected.z > 1;
          const [cx, cy] = toScreen(projected);
          projected.copy(centre);
          projected.y += offset;
          projected.project(camera);
          const [, ay] = toScreen(projected);
          const tag = tags[i];
          const size = tag.size || (tag.size = { w: tag.offsetWidth, h: tag.offsetHeight });
          return { i, cx, cy, reach: Math.max(0, cy - ay), depth: projected.z, behind, size, small: labelled[i].small, faint: labelled[i].faint };
        }).sort((p, q) => {
          // The part open in the explorer places first (it always has its label); see-through shells place last.
          const active = Number(tags[q.i].classList.contains('is-active')) - Number(tags[p.i].classList.contains('is-active'));
          return active || (p.faint === q.faint ? p.depth - q.depth : p.faint ? 1 : -1);
        });
        // A detailed model names 30 parts; all at once they bury the model. The frame shows as many as its size reads
        // well (6 on a phone, up to 14 on a wide screen), the biggest parts first; every part is still named in the
        // explorer and on a click. Fixed per frame size, so the same labels stay put while the model turns.
        // The layers' column comes out of the same budget, so a cut body shows fewer other names (smallest first: on a
        // phone the places go before the lines), never fewer than two.
        const budget = Math.max(column.count ? 2 : 6, Math.min(14, Math.round((width * height) / 24000)) - column.count);
        // A part still hidden (a joined part whose ends aren't drawn) takes no slot; the part open in the explorer always has one.
        const shown = new Set(labelled.map((entry, i) => [i, entry.small || tags[i].classList.contains('is-active') ? Infinity : entry.weight || 0]).filter(([i]) => !column.has(i) && labelled[i].object.parent?.visible !== false && (!labelled[i].covered || tags[i].classList.contains('is-active'))).sort((p, q) => q[1] - p[1]).slice(0, budget).map(([i]) => i));
        const free = box => box.left >= 2 && box.right <= width - 2 && box.top >= 2 && box.bottom <= height - 2
          && !taken.some(other => box.left < other.right + 4 && box.right > other.left - 4 && box.top < other.bottom + 3 && box.bottom > other.top - 3);
        for (const item of order) {
          if (column.has(item.i)) continue; // placed in the column above
          const tag = tags[item.i];
          // Behind the camera, or on a joined part still hidden (its ends not drawn): no label.
          if (item.behind || !shown.has(item.i) || labelled[item.i].object.parent?.visible === false) { tag.style.opacity = '0'; tag.style.pointerEvents = 'none'; labelled[item.i].leader.style.opacity = '0'; continue; }
          const { w, h } = item.size;
          const r = item.reach;
          // Each spot is the label's centre.
          // Nearest spots first: on the part's top, then beside and below it, then rings further out.
          const spots = item.small ? [[item.cx, item.cy], [item.cx, item.cy - h - 2], [item.cx, item.cy + h + 2]] : [[item.cx, item.cy - r - h / 2]];
          if (!item.small) {
            for (const ring of [1, 1.9, 2.8]) {
              for (const turn of [0, 180, 45, 135, 315, 225, 90, 270]) {
                const angle = (turn * Math.PI) / 180;
                const dx = Math.cos(angle) * (r * 0.8 + w / 2 + 6) * ring;
                const dy = -Math.sin(angle) * (r * 0.8 + h / 2 + 4) * ring;
                spots.push([item.cx + dx, item.cy + dy]);
              }
            }
          }
          const boxAt = ([x, y]) => ({ left: x - w / 2, right: x + w / 2, top: y - h / 2, bottom: y + h / 2 });
          // A label with no leader must sit on its own part: the spot on top is taken only when what
          // shows under it is that part (or nothing). Over a neighbour (the part stacked above it), it
          // moves beside, with a leader to its own part, so it never names the wrong one.
          // Read again every 150 ms, not every frame (a ray per label against every part).
          const at = performance.now();
          if (!item.small && (!tag.own || at - tag.own.at > 150)) tag.own = { at, value: onOwnPart(labelled[item.i], spots[0], width, height) };
          const own = item.small || tag.own.value;
          const usable = index => (index > 0 || own) && free(boxAt(spots[index]));
          const keep = tag.spot !== undefined && usable(tag.spot) ? tag.spot : spots.findIndex((_, index) => usable(index));
          const chosen = keep >= 0 ? keep : 0;
          tag.spot = keep >= 0 ? keep : undefined;
          const [x, y] = spots[chosen];
          if (keep >= 0) taken.push(boxAt([x, y]));
          // Glide to a new spot rather than jump (reduced motion: jump).
          const glide = still || !tag.at ? 1 : 0.25;
          tag.at = tag.at ? [tag.at[0] + (x - tag.at[0]) * glide, tag.at[1] + (y - tag.at[1]) * glide] : [x, y];
          tag.style.transform = `translate(-50%, -50%) translate(${tag.at[0]}px, ${tag.at[1]}px)`;
          // Leader from the part to the label's nearest edge, when the label is away from the part's top.
          const leader = labelled[item.i].leader;
          const away = keep > 0 && !item.small;
          if (away) {
            const ex = Math.max(tag.at[0] - w / 2, Math.min(item.cx, tag.at[0] + w / 2));
            const ey = Math.max(tag.at[1] - h / 2, Math.min(item.cy, tag.at[1] + h / 2));
            leader.setAttribute('x1', item.cx.toFixed(1)); leader.setAttribute('y1', item.cy.toFixed(1));
            leader.setAttribute('x2', ex.toFixed(1)); leader.setAttribute('y2', ey.toFixed(1));
          }
          leader.style.opacity = away ? '1' : '0';
          // No free spot anywhere near: hidden this frame rather than shown faded and unreadable.
          tag.style.opacity = keep >= 0 ? '1' : '0';
          tag.style.pointerEvents = keep >= 0 ? '' : 'none';
        }
      };

      const resize = () => {
        const { width, height } = canvasHost.getBoundingClientRect();
        if (!width || !height) return;
        renderer.setSize(width, height, false);
        wake();
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
        // A new frame width (a phone turned, a panel resized) needs its own shift, while the student hasn't moved the view.
        if (!moved && controls && ready) {
          fit();
          view.moving = true;
          limits();
          home.position.copy(view.position);
          home.target.copy(view.target);
        } else if (!moved && controls) {
          // Narrower (a phone turned upright): the view steps back as far as a globe's names and the column need, easing
          // there; the shift is worked out for that distance, and Reset comes back to it.
          const room = columnRoom(globeRoom(view.distance), view.position, view.target);
          view.shift = room.shift;
          const far = room.distance;
          if (far > view.distance) {
            view.position.sub(view.target).setLength(far).add(view.target);
            view.distance = far;
            view.moving = true;
            limits();
            home.position.copy(view.position);
            home.target.copy(view.target);
          }
        }
        applyShift();
      };
      resize();
      const sizeObserver = new ResizeObserver(resize);
      sizeObserver.observe(canvasHost);

      let visible = true;
      let frame = 0;
      // Pixel check (lib/drawCheck.mjs): counts frames once every part is full size, reads the
      // frame back at CHECK_FRAMES, and shows the labels only once the model is really there.
      const gl = renderer.getContext();
      const check = { drawn: false, settled: 0, attempt: 0, plain: false };
      // Some GPUs draw the shadow floor but not the model (a lit, reflective material that fails on
      // that driver): the frame then showed only labels over a faint shadow, and the old check, which
      // counted the shadow, called it drawn. The check now reads the model alone; when it stays
      // blank the model is redrawn once in plain materials before the frame gives up.
      const plainer = () => {
        check.plain = true;
        look.plain = true;
        world.environment = null;
        // A link's shaft and arrow head share one material: swap it once and give both the same plain one.
        const swapped = new Map();
        group.traverse(object => {
          const old = object.isMesh ? object.material : null;
          if (!old?.isMeshStandardMaterial) return;
          if (!swapped.has(old)) { swapped.set(old, flat(old)); old.dispose(); }
          object.material = swapped.get(old);
        });
        painted.forEach(entry => { if (swapped.has(entry.material)) entry.material = swapped.get(entry.material); });
        Object.assign(check, { settled: 0, attempt: 0 });
      };
      const verify = () => {
        if (check.drawn || growing.length || build?.built === false || !group.children.some(child => child.isMesh || child.children.length)) return;
        check.settled += 1;
        if (check.settled !== CHECK_FRAMES[check.attempt]) return;
        let share = 0;
        if (!gl.isContextLost()) {
          const w = gl.drawingBufferWidth;
          const h = gl.drawingBufferHeight;
          const pixels = new Uint8Array(w * h * 4);
          floor.visible = false; // the model alone: a shadow is not a model
          renderer.render(world, camera);
          gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          floor.visible = true;
          renderer.render(world, camera);
          share = paintedShare(pixels);
        }
        const verdict = drawVerdict({ share, attempt: check.attempt });
        if (verdict === 'drawn') { check.drawn = true; canvasHost.classList.add('is-drawn'); return; }
        if (verdict === 'blank' && !check.plain && !gl.isContextLost()) { console.warn('[visual] 3D model drew nothing; redrawing it in plain materials'); plainer(); return; }
        if (verdict === 'blank') { console.warn('[visual] 3D frame stayed blank; showing the parts instead'); setBlank(true); return; }
        check.attempt += 1;
      };
      const timer = new THREE.Timer();
      const draw = time => {
        frame = 0;
        if (!visible || disposed) return;
        timer.update(time);
        const elapsed = timer.getElapsed();
        build?.lift();
        if (!still) {
          for (const item of moving) {
            const turn = ((elapsed / item.seconds) + item.phase) % 1;
            if (item.type === 'spin') item.pivot.quaternion.setFromAxisAngle(item.axis, turn * Math.PI * 2);
            else if (item.type === 'swing') item.pivot.quaternion.setFromAxisAngle(item.axis, toRad(item.angle) * Math.sin(turn * Math.PI * 2));
            else item.pivot.position.copy(item.home).addScaledVector(item.axis, item.distance * 0.5 * (1 - Math.cos(turn * Math.PI * 2)));
          }
          for (const item of orbiting) {
            const angle = item.phase + (elapsed / item.seconds) * Math.PI * 2;
            const tilt = toRad(item.tilt);
            const x = Math.cos(angle) * item.radius;
            const z = Math.sin(angle) * item.radius;
            item.mesh.position.set(item.center[0] + x, item.center[1] + z * Math.sin(tilt), item.center[2] + z * Math.cos(tilt));
          }
        }
        build?.place();
        if (view.shift && build && build.middle.x !== build.middle.was) { build.middle.was = build.middle.x; applyShift(); }
        placeJoins(); // joined parts follow their ends, with reduced motion too
        build?.thicken();
        if (ready && build && ready.gathering !== !build.built) { ready.gathering = !build.built; ready.seen = ''; }
        if (ready?.gathering) { wake(); ready.beat = (ready.beat || 0) + 1; }
        if (ready && (ready.gathering ? ready.beat % 4 === 0 : ready.beat)) { renderer.shadowMap.needsUpdate = true; if (!ready.gathering) ready.beat = 0; } // its shadow follows as it gathers, then is drawn once more
        if (growing.length) {
          const at = performance.now();
          for (let i = growing.length - 1; i >= 0; i -= 1) {
            const t = Math.min(1, (at - growing[i].start) / 320);
            growing[i].object.scale.setScalar(Math.max(0.001, 1 - (1 - t) ** 3)); // ease-out cubic
            if (t >= 1) growing.splice(i, 1);
          }
          // Everything is full size now: measure once more, so the view fits the whole model.
          if (!growing.length && !moved) { fit(); view.moving = true; limits(); home.position.copy(view.position); home.target.copy(view.target); }
        }
        if (view.moving) {
          // Ease towards the wider view; spin carries on around the new center.
          const spun = camera.position.clone().sub(controls.target);
          controls.target.lerp(view.target, still ? 1 : 0.12);
          const length = THREE.MathUtils.lerp(spun.length(), view.distance, still ? 1 : 0.12);
          camera.position.copy(controls.target.clone().add(spun.setLength(length)));
          if (Math.abs(length - view.distance) < 0.01 && controls.target.distanceTo(view.target) < 0.01) { view.moving = false; limits(); }
        }
        fly(performance.now());
        hover();
        controls.update();
        if (ready?.look) { // the open part is hidden behind others from here: they thin out so it shows
          ready.look = false;
          const mesh = ready.byName.get(ready.lit);
          thin(Boolean(mesh) && ready.eyes.share(mesh, [camera], 160)[0] < 0.2);
        }
        if (resting()) { frame = requestAnimationFrame(draw); return; }
        placeClips();
        renderer.render(world, camera);
        verify(); // same task as the render, so the drawing buffer is still readable
        placeLabels();
        frame = requestAnimationFrame(draw);
      };
      const viewObserver = new IntersectionObserver(([entry]) => {
        visible = entry.isIntersecting;
        if (entry.intersectionRatio > 0.3 || (visible && entry.intersectionRect.height > window.innerHeight * 0.3)) build?.start(); // it comes together where it can be watched
        if (visible && !frame) frame = requestAnimationFrame(draw);
      }, { threshold: [0, 0.31, 0.6] });
      viewObserver.observe(canvasHost);
      frame = requestAnimationFrame(draw);

      recolor();
      api.current = {
        recolor,
        describe,
        // The view steps back a little while the model stands open, unless the student has placed it.
        open: name => {
          if (ready) { light(name, picked.current.find); return; }
          if (!build || build.kind === 'orbits') { build?.pick(name); return; }
          const steps = moved ? 1 : camera.aspect < 1.1 ? 1.4 : 1.16;
          build.pick(name, roomBeside(moved ? camera.position.distanceTo(controls.target) : home.position.distanceTo(home.target) * steps) - (globeBody?.radius || build.radius || 0) - 0.1);
          if (moved) return;
          const opens = [...build.shells.map(shell => shell.open), ...build.pieces.flatMap(piece => piece.out || [])].some(spring => spring.t);
          view.distance = home.position.distanceTo(home.target) * (opens ? steps : 1);
          build.middle.to(opens && camera.aspect < 1.1 ? 1 : 0); // a phone has no room for the open halves and the names side by side
          view.moving = true;
        },
        sync: next => {
          // The finished spec can turn the spin off, and its camera may have come after the parts.
          if (!moved) controls.autoRotate = next.spin && !still;
          if (!sync(next, true)) return;
          recolor();
          if (!moved) view.moving = true;
          limits();
          home.position.copy(view.position);
          home.target.copy(view.target);
        },
        reset: () => {
          view.moving = false;
          flight = null;
          if (ready) ready.look = true;
          camera.position.copy(home.position);
          controls.target.copy(home.target);
          controls.autoRotate = latest.current.spin && !still;
          controls.update();
          moved = false;
          setMoved(false);
          // The frame may have changed size while the view was the student's: framed again for it (globe, column, shift).
          view.position.copy(home.position);
          view.target.copy(home.target);
          view.distance = home.position.distanceTo(home.target);
          limits();
          resize();
        },
      };
      // Parts that arrived while three.js was loading.
      api.current.sync(latest.current);
      if (picked.current.part) api.current.open(picked.current.part);

      cleanup = () => {
        cancelAnimationFrame(frame);
        build?.stop();
        sizeObserver.disconnect();
        viewObserver.disconnect();
        canvas.removeEventListener('keydown', onKey);
        canvas.removeEventListener('pointerdown', onDown);
        canvas.removeEventListener('pointerup', onUp);
        canvas.removeEventListener('pointercancel', onCancel);
        canvas.removeEventListener('webglcontextlost', onLost);
        if (ready) { ready.eyes.dispose(); canvas.removeEventListener('pointermove', onHover); canvas.removeEventListener('pointerleave', onLeave); }
        controls.dispose();
        tags.forEach(tag => tag.remove());
        leaders.remove();
        group.traverse(object => {
          object.geometry?.dispose();
          object.material?.map?.dispose();
          object.material?.dispose();
          object.userData.plain?.map?.dispose(); // a lit part's own surface, set aside while it is lit
          object.userData.plain?.dispose();
        });
        world.environment?.dispose();
        floor.geometry.dispose();
        floor.material.dispose();
        renderer.dispose();
        renderer.forceContextLoss(); // free the context now, not whenever the page is collected
        canvas.remove();
        canvasHost.classList.remove('is-drawn');
        api.current = null;
      };
    }).catch(error => { console.error('[visual] 3D scene failed', error); if (!disposed) setFailed(true); });
    return () => { disposed = true; cleanup(); setMoved(false); };
  }, [live, build, blank, missing, readyKey]);

  useEffect(() => { api.current?.sync(scene); }, [scene]);
  useEffect(() => { api.current?.describe(label); }, [label]);
  useEffect(() => { api.current?.recolor(); }, [theme]);
  useEffect(() => { api.current?.open(part); }, [part]);

  if (failed) {
    return (
      <div className="cv-3d cv-3d--failed" role="img" aria-label={label}>
        <p className="cv-note">This device can’t show 3D. {label}</p>
      </div>
    );
  }
  if (blank || missing) {
    const parts = [...new Set([...(modelContents(scene?.model)?.keys || []).map(item => ({ label: item.name })), ...(scene?.objects || []), ...(scene?.links || []), ...(scene?.tags || [])]
      .map(part => String(part.label || part.text || '').trim()).filter(Boolean))];
    return (
      <div className="cv-3d cv-3d--blank">
        <div className="cv-3d-blank">
          <p className="cv-3d-blank-title">{missing ? 'This 3D model didn’t load.' : 'This 3D model couldn’t be drawn in this browser.'}</p>
          {label ? <p className="cv-note">{label}</p> : null}
          {parts.length ? <ul className="cv-3d-parts" aria-label="Parts of the model">{parts.map(part => <li key={part}>{part}</li>)}</ul> : null}
          <button type="button" className="c-btn c-btn--sm" onClick={() => { losses.current = []; setBlank(false); setMissing(false); setBuild(n => n + 1); }}>Try again</button>
        </div>
      </div>
    );
  }
  return (
    // Explorable is a data attribute, not a class: the class list also holds is-drawn (set by the draw check), which a
    // className change when onPart arrives after a streamed build would wipe, hiding every label.
    <div className={'cv-3d' + (fill ? ' cv-3d--fill' : '')} data-explorable={onPart ? '' : undefined} data-ready={readyKey ? '' : undefined} ref={host}>
      <div className="cv-3d-labels" ref={labelsRef} aria-hidden="true" />
      {waiting ? <p className="cv-3d-wait" role="status">Loading the model…</p> : null}
      <div className="cv-3d-hint" aria-hidden="true"><span className="is-mouse">Drag to turn · scroll to zoom</span><span className="is-touch">Drag to turn · pinch to zoom</span></div>
      <button type="button" className={'c-icon-btn c-icon-btn--sm cv-3d-reset' + (moved ? ' is-shown' : '')} aria-label="Reset view" title="Reset view" onClick={() => api.current?.reset()} tabIndex={moved ? 0 : -1}>
        <RotateCcw size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>
  );
}
