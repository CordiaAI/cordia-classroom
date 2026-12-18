import { useEffect, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { prefersReducedMotion, visualPalette } from './palette';

// An interactive three.js scene built from a checked scene spec (lib/visualSpec.mjs cleanScene):
// shapes, links and labels only, never code. Drag to turn, scroll or pinch to zoom, arrow keys turn
// it too. Draws only while on screen, and holds still with reduced motion. While Claude is still
// writing it, `scene` grows: new parts are added to the same scene (each grows in) and the view
// widens to fit them, so the model builds in front of the student.
export default function Scene3D({ scene, label, theme }) {
  const host = useRef(null);
  const labelsRef = useRef(null);
  const api = useRef(null);
  const latest = useRef(scene);
  latest.current = scene;
  const labelText = useRef(label);
  labelText.current = label;
  const [failed, setFailed] = useState(false);
  const [moved, setMoved] = useState(false);

  useEffect(() => {
    let disposed = false;
    let cleanup = () => {};
    Promise.all([import('three'), import('three/examples/jsm/controls/OrbitControls.js')]).then(([THREE, { OrbitControls }]) => {
      if (disposed || !host.current) return;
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
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      const canvas = renderer.domElement;
      canvas.className = 'cv-3d-canvas';
      canvas.setAttribute('role', 'img');
      const describe = text => canvas.setAttribute('aria-label', `${String(text || 'Model').replace(/[.\s]+$/, '')}. Interactive 3D model: drag or use the arrow keys to turn it, scroll to zoom.`);
      describe(labelText.current);
      canvas.tabIndex = 0;
      canvasHost.prepend(canvas);

      const world = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 200);
      camera.position.set(...latest.current.camera);
      const sky = new THREE.HemisphereLight(0xffffff, 0xd9dcd5, 1.9);
      world.add(sky);
      const sun = new THREE.DirectionalLight(0xffffff, 1.5);
      sun.position.set(6, 10, 8);
      world.add(sun);
      const rim = new THREE.DirectionalLight(0xffffff, 0.45);
      rim.position.set(-8, 4, -6);
      world.add(rim);

      const group = new THREE.Group();
      world.add(group);
      const color = role => new THREE.Color(palette[role] || palette.c1);
      const painted = [];
      const paint = (material, role) => { painted.push({ material, role }); return material; };
      // A theme switch recolors the scene in place: the view and any motion carry on.
      const recolor = () => {
        const now = visualPalette();
        const night = document.documentElement.getAttribute('data-theme') === 'dark';
        painted.forEach(({ material, role }) => material.color.set(now[role] || now.c1));
        sky.groundColor.set(night ? 0x1a1a1c : 0xd9dcd5);
        sky.intensity = night ? 1.6 : 1.9;
        sun.intensity = night ? 1.7 : 1.5;
        renderer.toneMappingExposure = night ? 1.05 : 1.0;
      };
      const geometryFor = ({ shape, size: [a = 1, b = a, c = a] }) => {
        switch (shape) {
          case 'sphere': return new THREE.SphereGeometry(a, 48, 32);
          case 'box': return new THREE.BoxGeometry(a, b, c);
          case 'cylinder': return new THREE.CylinderGeometry(a, a, b, 48);
          case 'cone': return new THREE.ConeGeometry(a, b, 48);
          case 'torus': return new THREE.TorusGeometry(a, Math.min(b, a), 24, 96);
          case 'capsule': return new THREE.CapsuleGeometry(a, b, 8, 24);
          default: return new THREE.PlaneGeometry(a, b);
        }
      };
      const labelled = [];
      const orbiting = [];
      const growing = [];
      const toRad = THREE.MathUtils.degToRad;
      const still = prefersReducedMotion();
      // A part added while the model is being built grows in; the first build and reduced motion just appear.
      const grow = (object, animate) => {
        if (!animate || still) return;
        object.scale.setScalar(0.001);
        growing.push({ object, start: performance.now() });
      };
      const addObject = item => {
        const material = paint(new THREE.MeshStandardMaterial({
          color: color(item.color), roughness: 0.42, metalness: 0.05,
          transparent: item.opacity < 1, opacity: item.opacity, side: item.shape === 'plane' ? THREE.DoubleSide : THREE.FrontSide,
        }), item.color);
        const mesh = new THREE.Mesh(geometryFor(item), material);
        mesh.position.set(...item.position);
        mesh.rotation.set(toRad(item.rotation[0]), toRad(item.rotation[1]), toRad(item.rotation[2]));
        if (item.shape === 'plane' && !item.rotation.some(Boolean)) mesh.rotation.x = -Math.PI / 2;
        group.add(mesh);
        if (item.orbit) orbiting.push({ mesh, ...item.orbit, phase: Math.atan2(item.position[2] - item.orbit.center[2], item.position[0] - item.orbit.center[0]) || 0 });
        if (item.label) addTag({ object: mesh, text: item.label, offset: (item.size[0] || 1) * 1.15 });
        return mesh;
      };
      const addLink = link => {
        const from = new THREE.Vector3(...link.from);
        const to = new THREE.Vector3(...link.to);
        const direction = to.clone().sub(from);
        const length = direction.length();
        if (length < 1e-3) return null;
        const material = paint(new THREE.MeshStandardMaterial({ color: color(link.color), roughness: 0.5 }), link.color);
        const radius = Math.max(0.03, Math.min(0.08, length * 0.02));
        const shaftLength = link.arrow ? Math.max(length - radius * 6, length * 0.6) : length;
        const shaft = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, shaftLength, 16), material);
        const holder = new THREE.Object3D();
        holder.position.copy(from);
        holder.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.clone().normalize());
        shaft.position.y = shaftLength / 2;
        holder.add(shaft);
        if (link.arrow) {
          const head = new THREE.Mesh(new THREE.ConeGeometry(radius * 3, length - shaftLength, 24), material);
          head.position.y = shaftLength + (length - shaftLength) / 2;
          holder.add(head);
        }
        group.add(holder);
        if (link.label) {
          const middle = new THREE.Object3D();
          middle.position.copy(from.clone().add(to).multiplyScalar(0.5));
          group.add(middle);
          addTag({ object: middle, text: link.label, offset: 0.35 });
        }
        return holder;
      };
      const tags = [];
      const addTag = entry => {
        const tag = document.createElement('span');
        tag.className = 'cv-3d-label';
        tag.textContent = entry.text;
        tag.style.opacity = '0';
        labelsRef.current?.appendChild(tag);
        labelled.push(entry);
        tags.push(tag);
      };

      // Frame the whole scene, whatever camera the spec gave: at once the first time, then (while the
      // model is still being built and the student hasn't moved it) the view eases out to fit new parts.
      const view = { position: new THREE.Vector3(), target: new THREE.Vector3(), moving: false, distance: 1 };
      const fit = () => {
        const bounds = new THREE.Box3().setFromObject(group);
        if (bounds.isEmpty()) return;
        const center = bounds.getCenter(new THREE.Vector3());
        const radius = Math.max(bounds.getSize(new THREE.Vector3()).length() / 2, 1);
        const reach = Math.max(radius, ...orbiting.map(item => item.center.reduce((sum, v, i) => sum + (v - center.getComponent(i)) ** 2, 0) ** 0.5 + item.radius + 0.5));
        // Seen from where the camera is now (the spec's camera the first time).
        const towards = camera.position.clone().sub(controls ? controls.target : center).normalize();
        if (!Number.isFinite(towards.x) || towards.lengthSq() < 1e-6) towards.set(0.6, 0.4, 0.7).normalize();
        view.distance = reach / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.08;
        view.position.copy(center.clone().add(towards.multiplyScalar(view.distance)));
        view.target.copy(center);
      };
      const added = { objects: 0, links: 0 };
      let controls = null;
      let moved = false;
      // Adds the parts of `next` not drawn yet. Returns whether anything was added.
      const sync = (next, animate) => {
        const objects = next.objects.slice(added.objects);
        const links = next.links.slice(added.links);
        if (!objects.length && !links.length) return false;
        const made = [...objects.map(item => addObject(item)), ...links.map(link => addLink(link))].filter(Boolean);
        added.objects = next.objects.length;
        added.links = next.links.length;
        fit(); // measured at full size, before the new parts start small
        made.forEach(object => grow(object, animate));
        return true;
      };
      sync(latest.current, false);
      camera.position.copy(view.position);
      camera.lookAt(view.target);

      controls = new OrbitControls(camera, canvas);
      controls.target.copy(view.target);
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;
      controls.enablePan = false;
      // Zoom limits follow the model's size; while the view eases to a new size they also allow where the camera is now.
      const limits = () => {
        const now = camera.position.distanceTo(controls.target);
        const keep = view.moving || moved; // never snap a camera that is easing, or that the student placed
        controls.minDistance = Math.min(view.distance * 0.35, keep ? now : Infinity);
        controls.maxDistance = Math.max(view.distance * 2.5, keep ? now : 0);
      };
      limits();
      controls.autoRotate = latest.current.spin && !still;
      controls.autoRotateSpeed = 0.8;
      controls.update();
      const home = { position: camera.position.clone(), target: controls.target.clone() };
      controls.addEventListener('start', () => { controls.autoRotate = false; moved = true; view.moving = false; limits(); setMoved(true); });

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
        setMoved(true);
        camera.position.copy(controls.target.clone().add(new THREE.Vector3().setFromSpherical(spherical)));
        controls.update();
      };
      canvas.addEventListener('keydown', onKey);

      const projected = new THREE.Vector3();

      const resize = () => {
        const { width, height } = canvasHost.getBoundingClientRect();
        if (!width || !height) return;
        renderer.setSize(width, height, false);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
      };
      resize();
      const sizeObserver = new ResizeObserver(resize);
      sizeObserver.observe(canvasHost);

      let visible = true;
      let frame = 0;
      const timer = new THREE.Timer();
      const draw = time => {
        frame = 0;
        if (!visible || disposed) return;
        timer.update(time);
        const elapsed = timer.getElapsed();
        if (!still) {
          for (const item of orbiting) {
            const angle = item.phase + (elapsed / item.seconds) * Math.PI * 2;
            const tilt = toRad(item.tilt);
            const x = Math.cos(angle) * item.radius;
            const z = Math.sin(angle) * item.radius;
            item.mesh.position.set(item.center[0] + x, item.center[1] + z * Math.sin(tilt), item.center[2] + z * Math.cos(tilt));
          }
        }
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
          controls.target.lerp(view.target, 0.12);
          const length = THREE.MathUtils.lerp(spun.length(), view.distance, 0.12);
          camera.position.copy(controls.target.clone().add(spun.setLength(length)));
          if (Math.abs(length - view.distance) < 0.01 && controls.target.distanceTo(view.target) < 0.01) { view.moving = false; limits(); }
        }
        controls.update();
        renderer.render(world, camera);
        const { width, height } = canvas.getBoundingClientRect();
        const placed = labelled.map(({ object, offset }, i) => {
          object.getWorldPosition(projected);
          projected.y += offset;
          projected.project(camera);
          const x = ((projected.x + 1) / 2) * width;
          const y = ((1 - projected.y) / 2) * height;
          tags[i].style.transform = `translate(-50%, -100%) translate(${x}px, ${y}px)`;
          const size = tags[i].size || (tags[i].size = { w: tags[i].offsetWidth, h: tags[i].offsetHeight });
          return { x, y, depth: projected.z, size, behind: projected.z > 1 };
        });
        // Two labels on top of each other: the nearer one stays readable, the farther one fades.
        placed.forEach((tag, i) => {
          const covered = placed.some((other, j) => j !== i && !other.behind && other.depth < tag.depth
            && Math.abs(other.x - tag.x) < (other.size.w + tag.size.w) / 2 && Math.abs(other.y - tag.y) < (other.size.h + tag.size.h) / 2);
          tags[i].style.opacity = tag.behind ? '0' : covered ? '0.12' : '1';
        });
        frame = requestAnimationFrame(draw);
      };
      const viewObserver = new IntersectionObserver(([entry]) => {
        visible = entry.isIntersecting;
        if (visible && !frame) frame = requestAnimationFrame(draw);
      });
      viewObserver.observe(canvasHost);
      frame = requestAnimationFrame(draw);

      recolor();
      api.current = {
        recolor,
        describe,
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
          camera.position.copy(home.position);
          controls.target.copy(home.target);
          controls.autoRotate = latest.current.spin && !still;
          controls.update();
          moved = false;
          setMoved(false);
        },
      };
      // Parts that arrived while three.js was loading.
      api.current.sync(latest.current);

      cleanup = () => {
        cancelAnimationFrame(frame);
        sizeObserver.disconnect();
        viewObserver.disconnect();
        canvas.removeEventListener('keydown', onKey);
        controls.dispose();
        tags.forEach(tag => tag.remove());
        group.traverse(object => {
          object.geometry?.dispose();
          object.material?.dispose();
        });
        renderer.dispose();
        canvas.remove();
        api.current = null;
      };
    }).catch(error => { console.error('[visual] 3D scene failed', error); if (!disposed) setFailed(true); });
    return () => { disposed = true; cleanup(); };
  }, []);

  useEffect(() => { api.current?.sync(scene); }, [scene]);
  useEffect(() => { api.current?.describe(label); }, [label]);
  useEffect(() => { api.current?.recolor(); }, [theme]);

  if (failed) {
    return (
      <div className="cv-3d cv-3d--failed" role="img" aria-label={label}>
        <p className="cv-note">This device can’t show 3D. {label}</p>
      </div>
    );
  }
  return (
    <div className="cv-3d" ref={host}>
      <div className="cv-3d-labels" ref={labelsRef} aria-hidden="true" />
      <div className="cv-3d-hint" aria-hidden="true"><span className="is-mouse">Drag to turn · scroll to zoom</span><span className="is-touch">Drag to turn · pinch to zoom</span></div>
      <button type="button" className={'c-icon-btn c-icon-btn--sm cv-3d-reset' + (moved ? ' is-shown' : '')} aria-label="Reset view" title="Reset view" onClick={() => api.current?.reset()} tabIndex={moved ? 0 : -1}>
        <RotateCcw size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>
  );
}
