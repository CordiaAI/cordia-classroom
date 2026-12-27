import { clamp, mix, smooth } from './engine.mjs';

// A row of the page as a sheet of paper that can really crumple: its own look is drawn once onto a grid of points, and
// WebGL lights the facets as they buckle. The row it stands in for is hidden while the sheet moves (holdDelete.mjs).
const FACET = 19; // px: about how wide a fold is
const ROWS = 4;
const EYE = 620; // px: how far away the eye is; nearer means stronger perspective
const CORNER = 14;
export const PAD = { x: 16, top: 60, bottom: 20 }; // px drawn around the row and the button, inside the dialog's own padding

const seed = n => { const s = Math.sin(n * 127.1 + 11.7) * 43758.5453; return s - Math.floor(s); };
const inOut = t => t * t * (3 - 2 * t);
const part = (a, b, t) => clamp((t - a) / (b - a), 0, 1);

// A point of the sheet: its place on it (u, v), which way it buckles, and its place in the ball.
export function point(u, v, n, edge) {
  const free = edge ? 0 : 1;
  const angle = seed(n) * 6.283;
  const z = seed(n + 90) * 2 - 1;
  const far = 0.72 + seed(n + 40) * 0.28;
  const flat = Math.sqrt(1 - z * z);
  return {
    u: u + (seed(n + 7) - 0.5) * 0.045 * free,
    v: v + (seed(n + 3) - 0.5) * 0.15 * free,
    side: seed(n + 21) > 0.5 ? 1 : -1,
    big: 0.5 + seed(n + 60) * 0.5,
    ball: [Math.cos(angle) * flat * far, Math.sin(angle) * flat * far, z * far],
    late: seed(n + 33),
    edge: edge ? 1 : 0.35,
  };
}

// Where a point is now. s: { w, h: the row's size; to, by: the button's middle and top from the row's corner;
// hold: 0 to 1, how hard it is being squeezed; out: 0 to 1, crushed, thrown and dropped into the button; strain; t }
export function place(p, s, o) {
  const crush = inOut(part(0, 0.36, s.out));
  const fly = part(0.24, 1, s.out);
  const near = clamp(s.hold * (0.72 + 0.5 * Math.hypot((p.u - 0.5) * 2, (p.v - 0.5) * 1.1)) + crush, 0, 1.15);
  const gather = mix(s.w * 0.6, s.to, 0.5);
  const shake = s.strain * (seed(p.late * 99 + Math.floor(s.t * 38)) - 0.5) * 1.8;
  const x0 = gather + (p.u * s.w - gather) * (1 - 0.34 * s.hold - 0.1 * crush);
  const y0 = (p.v - 0.5) * s.h * (1 - 0.2 * s.hold);
  const z0 = p.side * p.big * 17 * near * (0.35 + 0.65 * smooth(0, 0.5, near));
  // Crushed to a ball that turns, thrown a little way up, then falling faster and faster.
  const c = clamp(crush * 1.35 - p.late * 0.35, 0, 1);
  const size = mix(25, 19, fly);
  const spin = -fly * 4.6 - crush * 0.7;
  const [ca, sa, ta, tb] = [Math.cos(spin), Math.sin(spin), Math.cos(spin * 0.6), Math.sin(spin * 0.6)];
  const [bx, by, bz] = p.ball;
  const x1 = bx * ca - by * sa;
  const y1 = bx * sa + by * ca;
  const x2 = bz * tb + x1 * ta;
  const z1 = bz * ta - x1 * tb;
  const fall = s.by + 26 - s.h / 2;
  const cy = -4 * 44 * fly * (1 - fly) * 0.9 + fall * fly * fly * (0.55 + 0.45 * fly);
  const cx = mix(gather, s.to, inOut(fly));
  const stretch = 1 + 0.16 * smooth(0.55, 1, fly);
  o.x = mix(x0, cx + (x2 * size) / stretch, c) + p.edge * p.side * p.big * 7 * near * (1 - c);
  o.y = s.h / 2 + mix(y0, y1 * size * stretch, c) + cy * c + shake + p.edge * (p.late - 0.5) * 13 * near * (1 - c);
  o.z = mix(z0, z1 * size, c) + 26 * Math.sin(Math.PI * clamp(fly * 1.1, 0, 1)) * c;
  o.lift = c;
}

const VERT = `attribute vec3 at;attribute vec2 uv;uniform vec2 size;uniform vec2 eye;uniform float far;varying vec2 t;varying vec3 p;
void main(){float k=far/(far-at.z);vec2 q=eye+(at.xy-eye)*k;t=uv;p=at;gl_Position=vec4(q.x/size.x*2.-1.,1.-q.y/size.y*2.,-at.z/400.,1.);}`;
const FRAG = `#extension GL_OES_standard_derivatives : enable
precision highp float;varying vec2 t;varying vec3 p;uniform sampler2D ink;uniform vec4 back;uniform vec2 sheet;uniform float amount,dark,corner;
void main(){vec3 n=normalize(cross(dFdx(p),dFdy(p)));if(n.z<0.)n=-n;
vec4 c=gl_FrontFacing?texture2D(ink,t):vec4(back.rgb*back.a,back.a);
vec2 q=abs(t-.5)*sheet-sheet*.5+corner;float e=length(max(q,0.))-corner;float w=fwidth(e)+.001;c*=1.-smoothstep(-w,w*.2,e);
vec3 l=normalize(vec3(-.42,-.62,.72));float s=1.+(dot(n,l)-l.z)*mix(.3,.9,dark)*amount;
s=clamp(s,mix(.5,.6,dark),mix(1.05,1.75,dark));c.rgb+=c.a*dark*amount*max(0.,s-.85)*.16;
c.rgb*=s>1.?vec3(s):vec3(s-.10*(1.-s)*(1.-dark),s,s-.14*(1.-s)*(1.-dark));gl_FragColor=c;}`;

export class Paper {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl', { alpha: true, antialias: true, premultipliedAlpha: true });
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
    this.gl = gl;
    this.program = program;
    this.set = Object.fromEntries(['size', 'eye', 'far', 'back', 'sheet', 'amount', 'dark', 'corner'].map(name => [name, gl.getUniformLocation(program, name)]));
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [name, value] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]) gl.texParameteri(gl.TEXTURE_2D, name, value);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniform1f(this.set.far, EYE);
    this.ready = true;
  }

  // Take the row's look and size. width, height: of everything the sheet can move over.
  take(row, width, height) {
    const { gl, canvas } = this;
    const box = row.getBoundingClientRect();
    this.w = row.offsetWidth;
    this.h = row.offsetHeight;
    const cols = Math.max(8, Math.round(this.w / FACET));
    if (cols !== this.cols) this.grid(cols);

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    Object.assign(canvas.style, { left: `${-PAD.x}px`, top: `${-PAD.top}px`, width: `${width + PAD.x * 2}px`, height: `${height + PAD.top + PAD.bottom}px` });
    canvas.width = Math.round((width + PAD.x * 2) * dpr);
    canvas.height = Math.round((height + PAD.top + PAD.bottom) * dpr);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(this.set.size, width + PAD.x * 2, height + PAD.top + PAD.bottom);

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
    const paper = color(css.backgroundColor);
    gl.uniform4fv(this.set.back, color(css.getPropertyValue('--paper-back')));
    gl.uniform1f(this.set.dark, paper[0] + paper[1] + paper[2] < 1.2 ? 1 : 0);
    gl.uniform2f(this.set.sheet, this.w, this.h);
    gl.uniform1f(this.set.corner, CORNER);
    g.fillStyle = css.backgroundColor;
    g.fillRect(0, 0, this.w, this.h);
    g.fillStyle = css.getPropertyValue('--paper-edge');
    g.beginPath(); g.roundRect(0, 0, this.w, this.h, CORNER); g.roundRect(0, 1, this.w, this.h, CORNER); g.fill('evenodd');
    for (const node of row.querySelectorAll('[data-ink]')) write(g, node, box, scale);
    for (const icon of row.querySelectorAll('svg')) sketch(g, icon, box, scale);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
    gl.generateMipmap(gl.TEXTURE_2D);
    const fine = gl.getExtension('EXT_texture_filter_anisotropic');
    if (fine) gl.texParameterf(gl.TEXTURE_2D, fine.TEXTURE_MAX_ANISOTROPY_EXT, 8);
  }

  grid(cols) {
    const { gl } = this;
    this.cols = cols;
    this.points = [];
    const index = [];
    for (let j = 0; j <= ROWS; j++) for (let i = 0; i <= cols; i++) this.points.push(point(i / cols, j / ROWS, j * (cols + 1) + i, i === 0 || j === 0 || i === cols || j === ROWS));
    for (let j = 0; j < ROWS; j++) for (let i = 0; i < cols; i++) {
      const a = j * (cols + 1) + i;
      const [b, c, d] = [a + 1, a + cols + 1, a + cols + 2];
      index.push(...(seed(a) > 0.5 ? [a, c, d, a, d, b] : [a, c, b, b, c, d]));
    }
    this.count = index.length;
    this.data = new Float32Array(this.points.length * 5);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(index), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    for (const [name, size, at] of [['at', 3, 0], ['uv', 2, 12]]) {
      const place = gl.getAttribLocation(this.program, name);
      gl.enableVertexAttribArray(place);
      gl.vertexAttribPointer(place, size, gl.FLOAT, false, 20, at);
    }
  }

  draw(state) {
    const { gl, data, points } = this;
    const s = { ...state, w: this.w, h: this.h };
    const o = {};
    let i = 0;
    let x = 0;
    let y = 0;
    for (const p of points) {
      place(p, s, o);
      data[i++] = o.x + PAD.x; data[i++] = o.y + PAD.top; data[i++] = o.z; data[i++] = p.u; data[i++] = p.v;
      x += o.x; y += o.y;
    }
    gl.uniform2f(this.set.eye, x / points.length + PAD.x, y / points.length + PAD.top);
    gl.uniform1f(this.set.amount, clamp(state.hold * 3 + state.out * 8, 0, 1));
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.drawElements(gl.TRIANGLES, this.count, gl.UNSIGNED_SHORT, 0);
    this.canvas.style.setProperty('--lift', clamp(o.lift, 0, 1));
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
