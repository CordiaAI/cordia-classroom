// The file of a ready-made model (lib/preparedModels.mjs) and what its surfaces look like, for Scene3D.
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

const LOAD_MS = 30000; // a stalled connection ends in "didn't load" and Try again, never an endless wait

export async function loadReady(file) {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('the model file took too long')), LOAD_MS); });
  try { return (await Promise.race([loader.loadAsync(file), late])).scene; } finally { clearTimeout(timer); }
}

// Each surface as a real-object color (lib/visualPalette.mjs), how far it leans to a second one, and its finish. A part's
// tone picks its own: neighbouring bones differ a little, so where one ends and the next begins can be seen.
const SURFACES = {
  bone: { from: 'ivory', to: 'tan', lean: [0.12, 0.24, 0.36, 0.5], roughness: 0.72 },
  tooth: { from: 'white', to: 'ivory', lean: [0.15], roughness: 0.35 },
  cartilage: { from: 'grey', to: 'blue', lean: [0.3], roughness: 0.6 },
  marble: { from: 'white', to: 'grey', lean: [0.06], roughness: 0.5 },
  plaster: { from: 'white', to: 'ivory', lean: [0.3], roughness: 0.9 },
  bronze: { from: 'brown', to: 'gold', lean: [0.35], roughness: 0.42, metalness: 0.75 },
};

// The material for a part, shared by every part that looks the same. 'own' keeps the file's picture of the real surface.
export function surfaceOf(THREE, palette, model, part, mesh, made) {
  if (model.surface === 'own') return mesh.material;
  const named = SURFACES[part.tone] ? part.tone : model.surface;
  const look = SURFACES[named] || SURFACES.plaster;
  const step = Number.isInteger(part.tone) ? part.tone : 0;
  const key = `${named}${step}`;
  if (!made.has(key)) {
    const color = new THREE.Color(palette[look.from]).lerp(new THREE.Color(palette[look.to]), look.lean[step] ?? look.lean[0]);
    made.set(key, new THREE.MeshStandardMaterial({ color, roughness: look.roughness, metalness: look.metalness || 0, side: THREE.DoubleSide }));
  }
  return made.get(key);
}

// How far back a camera looking along `towards` (from the model to the camera) must stand for every part to fit the frame.
// `sides` is the share of the frame's width the model may take (the names stand beside it).
export function roomFor(THREE, meshes, center, towards, camera, sides) {
  const back = towards.clone().normalize();
  const right = new THREE.Vector3().crossVectors(camera.up, back).normalize();
  if (right.lengthSq() < 0.5) right.set(1, 0, 0);
  const up = new THREE.Vector3().crossVectors(back, right);
  const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const tall = half * 0.84;
  const wide = half * (camera.aspect || 1) * sides;
  let distance = 0;
  meshes.forEach(mesh => spread(THREE, mesh, 80).forEach(point => {
    point.sub(center);
    const near = point.dot(back);
    distance = Math.max(distance, near + Math.abs(point.dot(right)) / wide, near + Math.abs(point.dot(up)) / tall);
  }));
  return distance;
}

// Points spread evenly over a part's own surface, in world space: the middles of triangles at even steps of area (its
// corners alone would crowd at the borders, where the file keeps most detail).
export function spread(THREE, mesh, count) {
  const { geometry } = mesh;
  const at = geometry.attributes.position;
  const corner = k => (geometry.index ? geometry.index.getX(k) : k);
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const face = k => { a.fromBufferAttribute(at, corner(k * 3)); b.fromBufferAttribute(at, corner(k * 3 + 1)); c.fromBufferAttribute(at, corner(k * 3 + 2)); };
  if (!geometry.userData.areas) {
    let sum = 0;
    geometry.userData.areas = Float64Array.from({ length: (geometry.index || at).count / 3 }, (_, k) => {
      face(k);
      sum += b.sub(a).cross(c.sub(a)).length();
      return sum;
    });
  }
  const { areas } = geometry.userData;
  const points = [];
  for (let k = 0, step = 0; step < count && k < areas.length; k += 1) {
    while (step < count && areas[k] >= ((step + 0.5) / count) * areas[areas.length - 1]) {
      face(k);
      points.push(new THREE.Vector3().add(a).add(b).add(c).divideScalar(3));
      step += 1;
    }
  }
  return points.map(point => mesh.localToWorld(point));
}

// What can be seen of each part, read from a small picture drawn with every part in a color of its own (its number). One
// drawing answers for all parts at once, which rays against 100,000 triangles can't do in time on a phone.
export function eyesOf(THREE, renderer, meshes) {
  const scene = new THREE.Scene();
  const twins = meshes.map((mesh, i) => {
    const twin = new THREE.Mesh(mesh.geometry, new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(((i + 1) & 255) / 255, ((i + 1) >> 8) / 255, 0), toneMapped: false, side: THREE.DoubleSide }));
    twin.matrixAutoUpdate = false;
    twin.matrix.copy(mesh.matrixWorld);
    if (mesh.userData.marker) twin.matrix.scale(new THREE.Vector3(3, 3, 3)); // a small dot would fall between this picture's points
    scene.add(twin);
    return twin;
  });
  const target = new THREE.WebGLRenderTarget(1, 1);
  const clear = new THREE.Color();
  // One picture (width x height) from each camera, side by side in one drawing. `only`: that part alone, nothing in front.
  // Returns part(k, x, y): which part is at a point of picture k (from its top left corner), -1 for none.
  const see = (cameras, width, height, only = -1) => {
    const across = Math.ceil(Math.sqrt(cameras.length));
    const down = Math.ceil(cameras.length / across);
    target.setSize(width * across, height * down);
    twins.forEach((twin, i) => { twin.visible = only < 0 || i === only; });
    renderer.getClearColor(clear);
    const alpha = renderer.getClearAlpha();
    const auto = renderer.autoClear;
    renderer.setClearColor(0x000000, 0);
    renderer.autoClear = false;
    target.scissorTest = false;
    renderer.setRenderTarget(target);
    renderer.clear();
    target.scissorTest = true;
    cameras.forEach((camera, k) => {
      const box = [(k % across) * width, Math.floor(k / across) * height, width, height];
      target.viewport.set(...box);
      target.scissor.set(...box);
      renderer.setRenderTarget(target); // takes up this picture's corner of the drawing
      renderer.render(scene, camera);
    });
    const pixels = new Uint8Array(width * across * height * down * 4);
    renderer.readRenderTargetPixels(target, 0, 0, width * across, height * down, pixels);
    renderer.setRenderTarget(null);
    renderer.setClearColor(clear, alpha);
    renderer.autoClear = auto;
    return (k, x, y) => {
      if (x < 0 || y < 0 || x >= width || y >= height) return -1;
      const at = (((Math.floor(k / across) * height) + (height - 1 - y)) * width * across + (k % across) * width + x) * 4;
      return pixels[at] + pixels[at + 1] * 256 - 1;
    };
  };
  return {
    see,
    // How much of a part is in view from each camera: 0 (hidden) to 1 (nothing in front of it).
    share: (mesh, cameras, size = 64) => {
      const own = meshes.indexOf(mesh);
      const [all, alone] = [see(cameras, size, size), see(cameras, size, size, own)];
      return cameras.map((_, k) => {
        let [seen, whole] = [0, 0];
        for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
          if (alone(k, x, y) === own) { whole += 1; if (all(k, x, y) === own) seen += 1; }
        }
        return whole ? seen / whole : 0;
      });
    },
    dispose: () => { target.dispose(); twins.forEach(twin => twin.material.dispose()); }, // the shapes are the model's own
  };
}
