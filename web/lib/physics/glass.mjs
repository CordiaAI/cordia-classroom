// Glass that parts like a liquid: shapes measured by their distance from each point of the screen, so where two come near
// they run into one, and where they draw apart a neck thins and lets go. Light, edge and shadow come from that same
// distance. One small WebGL canvas, made on first use and kept. Without WebGL, begin() is false and nothing is drawn here.
const MOST = 4;
const VERT = 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}';
const FRAG = `#extension GL_OES_standard_derivatives : enable
precision highp float;uniform vec2 from;uniform float k,high,dark,calm,show;uniform vec4 box[${MOST}],how[${MOST}],hole,glass,film,fall;uniform float holeR;
float melt(float a,float b,float s,out float h){s=max(s,.001);h=clamp(.5+.5*(b-a)/s,0.,1.);return mix(b,a,h)-s*h*(1.-h);}
float pane(vec2 p,vec4 b,float r){vec2 q=abs(p-b.xy)-b.zw+r;return length(max(q,0.))+min(max(q.x,q.y),0.)-r;}
/* x: distance, y: how much of the bubble's own colour */
vec2 map(vec2 p){vec2 now=vec2(1e4,0.);for(int i=0;i<${MOST};i++){if(how[i].w<.5)break;float h;float d=pane(p,box[i],how[i].x);float n=melt(now.x,d,how[i].y,h);now=vec2(n,mix(how[i].z,now.y,h));}return now;}
void main(){
  vec2 p=vec2(gl_FragCoord.x,high-gl_FragCoord.y)/k+from;vec2 m=map(p);float d=m.x,one=1./k;
  float cover=clamp(.5-d/one,0.,1.);
  float sh=fall.w*pow(1.-smoothstep(-fall.y*.6,fall.y,map(p-vec2(0.,fall.x)).x),1.6);
  vec4 c=mix(glass,film,clamp(m.y,0.,1.));
  vec2 g=vec2(dFdx(d),-dFdy(d))*k;g/=max(length(g),.6);
  float t=clamp(-d/11.,0.,1.),slope=1.-t;slope=slope*slope*(3.-2.*slope);vec3 n=vec3(g*slope,sqrt(max(0.,1.-slope*slope*.92)));
  vec3 L=normalize(vec3(-.42,-.74,.62)),H=normalize(L+vec3(0.,0.,1.));float s=.55*(1.-calm);
  c.rgb+=c.rgb*(dot(n,L)-L.z)*mix(.3,.42,dark)*s+pow(max(dot(n,H),0.),70.)*s*mix(.5,.34,dark)*slope*1.4+smoothstep(.25,1.,slope)*max(0.,g.y)*s*mix(.1,.07,dark);
  c.rgb=mix(c.rgb,vec3(1.),smoothstep(-2.4,-.9,d)*max(0.,-g.y)*mix(.5,.16,dark)*(1.-calm));
  /* the message box is the page's own, shadow and all: only the neck's foot lies over its edge */
  float in_=pane(p,hole,holeR);cover*=mix(1.,smoothstep(0.,4.,in_-d)*smoothstep(-9.,0.,in_),clamp(.5-in_,0.,1.));
  vec2 q=p-vec2(0.,fall.x);sh*=smoothstep(-1.,1.,in_)*smoothstep(0.,6.,pane(q,hole,holeR)-map(q).x);
  float a=(cover*c.a+(1.-cover)*sh)*show;gl_FragColor=vec4((c.rgb*cover*c.a+mix(vec3(.13,.19,.12),vec3(0.),dark)*(1.-cover)*sh)*show,a);
}`;

let canvas = null;
let gl = null;
let at = null;
let none = false;

function begin() {
  if (gl && !gl.isContextLost()) return true;
  if (none) return false;
  canvas?.remove();
  canvas = Object.assign(document.createElement('canvas'), { className: 'motion-overlay' });
  canvas.setAttribute('aria-hidden', 'true');
  gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false });
  if (!gl?.getExtension('OES_standard_derivatives')) { none = true; gl = null; return false; }
  const program = gl.createProgram();
  [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]].forEach(([type, source]) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  });
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { none = true; gl = null; return false; }
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const corner = gl.getAttribLocation(program, 'p');
  gl.enableVertexAttribArray(corner);
  gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
  at = Object.fromEntries(['from', 'k', 'high', 'dark', 'calm', 'show', 'box', 'how', 'hole', 'holeR', 'glass', 'film', 'fall'].map(name => [name, gl.getUniformLocation(program, name)]));
  return true;
}

export const liquid = {
  begin,
  // area: { x, y, w, h } on the page. shapes: { x, y (middle), w, h, r, k (how readily it runs into the ones before it),
  // tint }. hole: the message box, { x, y, w, h, r }. glass, film: [r, g, b, a] from 0 to 1. calm: 1 is flat, as at rest.
  // under: the canvas with the words, which lies on top.
  draw({ area, shapes, hole, glass, film, dark, calm = 0, show = 1, cast = [6, 20, 0.15], under }) {
    if (!begin()) return;
    if (!canvas.isConnected) under.before(canvas);
    const k = Math.min(2, window.devicePixelRatio || 1);
    const [w, h] = [Math.round(area.w * k), Math.round(area.h * k)];
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; Object.assign(canvas.style, { width: `${w / k}px`, height: `${h / k}px` }); }
    canvas.style.transform = `translate(${area.x}px, ${area.y}px)`;
    const box = new Float32Array(MOST * 4);
    const how = new Float32Array(MOST * 4);
    shapes.slice(0, MOST).forEach((shape, i) => {
      box.set([shape.x, shape.y, shape.w / 2, shape.h / 2], i * 4);
      how.set([Math.min(shape.r, shape.w / 2, shape.h / 2), shape.k || 0, shape.tint || 0, 1], i * 4);
    });
    gl.viewport(0, 0, w, h);
    gl.uniform2f(at.from, area.x, area.y);
    gl.uniform1f(at.k, k);
    gl.uniform1f(at.high, h);
    gl.uniform1f(at.dark, dark ? 1 : 0);
    gl.uniform1f(at.calm, calm);
    gl.uniform1f(at.show, show);
    gl.uniform4fv(at.box, box);
    gl.uniform4fv(at.how, how);
    gl.uniform4f(at.hole, hole.x, hole.y, hole.w / 2, hole.h / 2);
    gl.uniform1f(at.holeR, hole.r);
    gl.uniform4f(at.glass, ...glass);
    gl.uniform4f(at.film, ...film);
    gl.uniform4f(at.fall, cast[0], cast[1], 0, cast[2] * (dark ? 2 : 1));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  },
  end() { canvas?.remove(); },
};
