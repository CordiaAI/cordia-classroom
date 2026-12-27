import { clamp, mix, smooth } from './engine.mjs';

// A row of the page as a sheet of paper that crumples into a ball and drops into a button. Its own look is drawn once
// onto a sheet of points, and WebGL lights the bends. The row it stands in for is hidden while the sheet moves
// (holdDelete.mjs). One number, k, runs the whole way from the flat row (0) to the ball (1): holding takes it to HELD,
// and the way into the button takes it on from there, so no movement ends where the next begins. Every step can run
// backwards. The sheet bends in soft curves first and only creases as it closes.
const HELD = 0.58;
const BALL = 17; // px, the ball's radius
const COLS = 16; // the points that are moved; the sheet drawn through them is FINE times finer
const ROWS = 5;
const FINE = 3;
const ACROSS = COLS * FINE + 1;
const DOWN = ROWS * FINE + 1;
const EYE = 620; // px: how far away the eye is; nearer means stronger perspective
const CORNER = 14;
export const PAD = { x: 16, top: 60, bottom: 20 }; // px drawn around the row and the button, inside the dialog's own padding

const seed = n => { const s = Math.sin(n * 127.1 + 11.7) * 43758.5453; return s - Math.floor(s); };

// A point of the sheet: its place on it (u, v), its place on the ball, and how it creases. n is its number.
export function point(u, v, n, edge) {
  const loose = edge ? 0 : 1;
  const at = { u: u + ((seed(n + 7) - 0.5) * 0.7 * loose) / COLS, v: v + ((seed(n + 3) - 0.5) * 0.6 * loose) / ROWS };
  // Wrapped once round the ball, pushed in here and there.
  const turn = (at.u - 0.5) * Math.PI * 2.3 + (seed(n + 50) - 0.5) * 0.35;
  const tilt = (at.v - 0.5) * Math.PI * 0.98;
  const r = 0.8 + seed(n + 40) * 0.26;
  return {
    ...at,
    ball: [Math.sin(turn) * Math.cos(tilt) * r, Math.sin(tilt) * r, Math.cos(turn) * Math.cos(tilt) * r],
    far: Math.abs(at.u - 0.5) * 2,
    crease: (seed(n + 21) - 0.5) * 2,
    lean: seed(n + 33) - 0.5,
  };
}

// What is the same for the whole sheet now. s: { w, h: the row's size; to, by: the button's middle and top from the
// row's corner; hold: 0 to 1, how hard it is squeezed; out: 0 to 1, the way into the button }
export function frame(s) {
  const raw = s.hold * HELD + (1 - HELD) * Math.sin((Math.min(1, s.out / 0.6) * Math.PI) / 2);
  const k = clamp(raw, 0, 1);
  const fly = clamp((s.out - 0.04) / 0.96, 0, 1);
  const spin = -fly * 3.4 - k * 0.5;
  const fall = s.by + 26 - s.h / 2;
  return {
    k,
    pop: 1 - Math.min(0, raw) * 0.5, // let go, it springs open a little past flat
    sharp: smooth(0.42, 0.95, k),
    rough: smooth(0, 0.6, k) * (1 - smooth(0.62, 1, k)),
    cos: Math.cos(spin),
    sin: Math.sin(spin),
    size: mix(1, (BALL * 2) / s.w, smooth(0, 1, k) ** 1.05),
    tall: 1 + 0.14 * smooth(0.5, 1, fly) * (1 - s.out * 0.3),
    x: mix(s.w / 2, s.to, smooth(0, 1, k)),
    // Up a little as it is thrown, then falling faster and faster.
    y: s.h / 2 + fall * fly * fly * (0.62 + 0.38 * fly) - 26 * Math.sin(Math.PI * Math.min(1, fly * 1.5)) * (1 - fly) - 5 * smooth(0, 0.5, k),
  };
}

// Where a point is now. f: frame(s)
export function place(p, s, f, o) {
  const g = smooth(0, 1, clamp(f.k * 1.32 - (1 - p.far) * 0.32, 0, 1)); // the ends come in first, the middle last
  const wave = Math.sin(p.u * s.w * 0.036 + p.v * 1.7) * 0.75 + Math.sin(p.u * s.w * 0.064 - p.v * 2.6 + 1.3) * 0.45;
  const bend = mix(wave, p.crease, f.sharp);
  const [bx, by, bz] = p.ball;
  const x = (p.u - 0.5) * s.w * f.size * f.pop;
  const y = (p.v - 0.5) * s.h * mix(1, 0.62, f.rough) * f.pop;
  o.x = f.x + mix(x, ((bx * f.cos - by * f.sin) / f.tall) * BALL, g) + p.lean * 9 * f.rough * f.sharp;
  o.y = f.y + mix(y, (bx * f.sin + by * f.cos) * f.tall * BALL, g) + wave * 3 * f.rough * (1 - g);
  o.z = mix(bend * 14 * f.rough, bz * BALL, g) + 14 * f.rough;
  return o;
}

// How much of the four points around a place on the fine sheet it takes: a curve through them, or straight lines
// between the middle two as the paper creases (sharp: 0 to 1).
function shares(sharp) {
  return Array.from({ length: FINE + 1 }, (_, i) => {
    const t = i / FINE;
    const t2 = t * t;
    const t3 = t2 * t;
    const curve = [(-t3 + 2 * t2 - t) / 2, (3 * t3 - 5 * t2 + 2) / 2, (-3 * t3 + 4 * t2 + t) / 2, (t3 - t2) / 2];
    return curve.map((each, n) => mix(each, [0, 1 - t, t, 0][n], sharp));
  });
}
const around = Object.fromEntries([COLS, ROWS].map(most => [most, Array.from({ length: most * FINE + 1 }, (_, i) => {
  const cell = Math.min(most - 1, Math.floor(i / FINE));
  return { share: i - cell * FINE, from: [cell - 1, cell, cell + 1, cell + 2].map(n => clamp(n, 0, most)) };
})]));

const VERT = `attribute vec3 at;attribute vec2 uv;attribute vec3 face;uniform vec2 size;uniform vec2 eye;uniform float far;varying vec2 t;varying vec3 p;varying vec3 f;
void main(){float k=far/(far-at.z);vec2 q=eye+(at.xy-eye)*k;t=uv;p=at;f=face;gl_Position=vec4(q.x/size.x*2.-1.,1.-q.y/size.y*2.,-at.z/400.,1.);}`;
const FRAG = `#extension GL_OES_standard_derivatives : enable
precision highp float;varying vec2 t;varying vec3 p;varying vec3 f;uniform sampler2D ink;uniform vec4 back;uniform vec2 sheet;uniform float amount,dark,corner,sharp;
void main(){vec3 n=normalize(cross(dFdx(p),dFdy(p)));if(n.z<0.)n=-n;vec3 r=normalize(f);if(r.z<0.)r=-r;n=normalize(mix(r,n,sharp));
vec4 c=gl_FrontFacing?texture2D(ink,t):vec4(back.rgb*back.a,back.a);
vec2 q=abs(t-.5)*sheet-sheet*.5+corner;float e=length(max(q,0.))-corner;float w=fwidth(e)+.001;c*=1.-smoothstep(-w,w*.2,e);
vec3 l=normalize(vec3(-.42,-.62,.72));float s=1.+(dot(n,l)-l.z)*mix(.34,1.02,dark)*amount;
s=clamp(s,mix(.5,.6,dark),mix(1.05,1.75,dark));c.rgb+=c.a*dark*amount*max(0.,s-.85)*.16;
c.rgb*=s>1.?vec3(s):vec3(s-.10*(1.-s)*(1.-dark),s,s-.14*(1.-s)*(1.-dark));gl_FragColor=c;}`;

export class Paper {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl', { alpha: true, antialias: true, premultipliedAlpha: true });
    this.gl = gl;
    if (!gl?.getExtension('OES_standard_derivatives')) return; // ready stays false: the row fades instead
    const program = gl.createProgram();
    for (const [type, text] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, text);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
    gl.useProgram(program);
    this.set = Object.fromEntries(['size', 'eye', 'far', 'back', 'sheet', 'amount', 'dark', 'corner', 'sharp'].map(name => [name, gl.getUniformLocation(program, name)]));
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [name, value] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]) gl.texParameteri(gl.TEXTURE_2D, name, value);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniform1f(this.set.far, EYE);
    gl.uniform1f(this.set.corner, CORNER);

    this.points = [];
    for (let j = 0; j <= ROWS; j++) for (let i = 0; i <= COLS; i++) this.points.push(point(i / COLS, j / ROWS, j * (COLS + 1) + i, i === 0 || j === 0 || i === COLS || j === ROWS));
    this.cage = new Float32Array(this.points.length * 5); // x, y, z, u, v
    this.half = new Float32Array(ACROSS * (ROWS + 1) * 5); // fine across, not yet down
    this.data = new Float32Array(ACROSS * DOWN * 8); // the same five, then which way it faces
    const index = [];
    for (let j = 0; j < DOWN - 1; j++) for (let i = 0; i < ACROSS - 1; i++) {
      const a = j * ACROSS + i;
      index.push(a, a + ACROSS, a + 1, a + 1, a + ACROSS, a + ACROSS + 1);
    }
    this.count = index.length;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(index), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    for (const [name, size, from] of [['at', 3, 0], ['uv', 2, 12], ['face', 3, 20]]) {
      const slot = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(slot);
      gl.vertexAttribPointer(slot, size, gl.FLOAT, false, 32, from);
    }
    this.made = true;
  }

  get ready() { return Boolean(this.made) && !this.gl.isContextLost(); }

  // A page has few of these, and the oldest one goes dark when there are too many, so it is given back at once.
  destroy() { this.gl?.getExtension('WEBGL_lose_context')?.loseContext(); }

  // Take the row's look and size. width, height: of everything the sheet can move over.
  take(row, width, height) {
    const { gl, canvas } = this;
    const box = row.getBoundingClientRect();
    this.w = row.offsetWidth;
    this.h = row.offsetHeight;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const wide = width + PAD.x * 2;
    const high = height + PAD.top + PAD.bottom;
    Object.assign(canvas.style, { left: `${-PAD.x}px`, top: `${-PAD.top}px`, width: `${wide}px`, height: `${high}px` });
    canvas.width = Math.round(wide * dpr);
    canvas.height = Math.round(high * dpr);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(this.set.size, wide, high);

    const picture = document.createElement('canvas');
    picture.width = dpr > 1.3 ? 2048 : 1024; // powers of two, so it shrinks cleanly as it is squeezed
    picture.height = picture.width / 4;
    const g = picture.getContext('2d', { willReadFrequently: true });
    const css = getComputedStyle(row);
    const scale = box.width / this.w || 1;
    g.scale(picture.width / this.w, picture.height / this.h);
    const color = value => {
      g.save(); g.resetTransform(); g.clearRect(0, 0, 1, 1); g.fillStyle = value; g.fillRect(0, 0, 1, 1);
      const found = [...g.getImageData(0, 0, 1, 1).data].map(each => each / 255);
      g.restore();
      return found;
    };
    const sheet = color(css.backgroundColor);
    gl.uniform4fv(this.set.back, color(css.getPropertyValue('--crumple-back')));
    gl.uniform1f(this.set.dark, sheet[0] + sheet[1] + sheet[2] < 1.2 ? 1 : 0);
    gl.uniform2f(this.set.sheet, this.w, this.h);
    g.fillStyle = css.backgroundColor;
    g.fillRect(0, 0, this.w, this.h);
    g.fillStyle = css.getPropertyValue('--crumple-edge');
    g.beginPath(); g.roundRect(0, 0, this.w, this.h, CORNER); g.roundRect(0, 1, this.w, this.h, CORNER); g.fill('evenodd');
    for (const node of row.querySelectorAll('[data-ink]')) write(g, node, box, scale);
    for (const icon of row.querySelectorAll('svg')) sketch(g, icon, box, scale);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
    gl.generateMipmap(gl.TEXTURE_2D);
    const fine = gl.getExtension('EXT_texture_filter_anisotropic');
    if (fine) gl.texParameterf(gl.TEXTURE_2D, fine.TEXTURE_MAX_ANISOTROPY_EXT, 8);
  }

  // state: { to, by, hold, out }
  draw(state) {
    const { gl, cage, points } = this;
    const s = { ...state, w: this.w, h: this.h };
    const f = frame(s);
    const o = {};
    let i = 0;
    let x = 0;
    let y = 0;
    for (const p of points) {
      place(p, s, f, o);
      cage[i++] = o.x + PAD.x; cage[i++] = o.y + PAD.top; cage[i++] = o.z; cage[i++] = p.u; cage[i++] = p.v;
      x += o.x; y += o.y;
    }
    this.weave(f.sharp);
    gl.uniform2f(this.set.eye, x / points.length + PAD.x, y / points.length + PAD.top);
    gl.uniform1f(this.set.sharp, f.sharp);
    gl.uniform1f(this.set.amount, clamp(state.hold * 3 + state.out * 8, 0, 1));
    gl.bufferData(gl.ARRAY_BUFFER, this.data, gl.DYNAMIC_DRAW);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.drawElements(gl.TRIANGLES, this.count, gl.UNSIGNED_SHORT, 0);
    this.canvas.style.setProperty('--lift', smooth(0, 0.6, f.k));
  }

  // From the moved points to the fine sheet, across and then down, and then which way each point faces.
  weave(sharp) {
    const { cage, half, data } = this;
    const share = shares(sharp);
    const blend = (from, step, start, at, to, out) => {
      const k = share[at.share];
      const [a, b, c, d] = at.from.map(n => start + n * step);
      for (let n = 0; n < 5; n++) out[to + n] = k[0] * from[a + n] + k[1] * from[b + n] + k[2] * from[c + n] + k[3] * from[d + n];
    };
    for (let j = 0; j <= ROWS; j++) for (let i = 0; i < ACROSS; i++) blend(cage, 5, j * (COLS + 1) * 5, around[COLS][i], (j * ACROSS + i) * 5, half);
    for (let j = 0; j < DOWN; j++) for (let i = 0; i < ACROSS; i++) blend(half, ACROSS * 5, i * 5, around[ROWS][j], (j * ACROSS + i) * 8, data);
    const line = ACROSS * 8;
    for (let j = 0; j < DOWN; j++) for (let i = 0; i < ACROSS; i++) {
      const at = j * line + i * 8;
      const [left, right] = [i ? at - 8 : at, i < ACROSS - 1 ? at + 8 : at];
      const [up, down] = [j ? at - line : at, j < DOWN - 1 ? at + line : at];
      const [ax, ay, az] = [data[right] - data[left], data[right + 1] - data[left + 1], data[right + 2] - data[left + 2]];
      const [bx, by, bz] = [data[down] - data[up], data[down + 1] - data[up + 1], data[down + 2] - data[up + 2]];
      data[at + 5] = ay * bz - az * by;
      data[at + 6] = az * bx - ax * bz;
      data[at + 7] = ax * by - ay * bx;
    }
  }
}

// One line of the row's words, cut short where the page cuts it.
function write(g, node, box, scale) {
  const at = node.getBoundingClientRect();
  const css = getComputedStyle(node);
  g.font = `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
  g.fillStyle = css.color;
  g.textBaseline = 'alphabetic';
  const room = at.width / scale + 1;
  let words = node.textContent;
  if (g.measureText(words).width > room) {
    while (words && g.measureText(`${words}…`).width > room) words = words.slice(0, -1);
    words = `${words.trimEnd()}…`;
  }
  const { fontBoundingBoxAscent: up, fontBoundingBoxDescent: down } = g.measureText('x');
  g.fillText(words, (at.left - box.left) / scale, (at.top - box.top + at.height / 2) / scale + (up - down) / 2);
}

// A line icon (lucide), redrawn from its own shapes.
function sketch(g, icon, box, scale) {
  const at = icon.getBoundingClientRect();
  const css = getComputedStyle(icon);
  g.save();
  g.translate((at.left - box.left) / scale, (at.top - box.top) / scale);
  g.scale(at.width / scale / 24, at.height / scale / 24);
  g.strokeStyle = css.color;
  g.lineWidth = parseFloat(css.strokeWidth);
  g.lineCap = g.lineJoin = 'round';
  const n = (shape, name) => Number(shape.getAttribute(name) || 0);
  for (const shape of icon.children) {
    const line = new Path2D(shape.getAttribute('d') || '');
    if (shape.localName === 'rect') line.roundRect(n(shape, 'x'), n(shape, 'y'), n(shape, 'width'), n(shape, 'height'), n(shape, 'rx'));
    else if (shape.localName === 'circle') line.arc(n(shape, 'cx'), n(shape, 'cy'), n(shape, 'r'), 0, 7);
    else if (shape.localName === 'line') { line.moveTo(n(shape, 'x1'), n(shape, 'y1')); line.lineTo(n(shape, 'x2'), n(shape, 'y2')); }
    g.stroke(line);
  }
  g.restore();
}
