import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { cleanSvgSource, svgPaint } from '../../lib/visualSpec.mjs';
import { cssVar } from '../../lib/cssVar';
import { visualPalette } from './palette';

const NS = 'http://www.w3.org/2000/svg';
const ELEMENTS = new Set(['svg', 'g', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path', 'text', 'tspan', 'title', 'desc']);
const ATTRIBUTES = new Set([
  'viewBox', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height', 'd', 'points', 'transform',
  'text-anchor', 'dominant-baseline', 'font-size', 'font-weight', 'font-style', 'stroke-width', 'stroke-dasharray',
  'stroke-linecap', 'stroke-linejoin', 'opacity', 'dx', 'dy', 'class', 'letter-spacing',
]);
// Plain numbers, lengths, path data, transforms and keywords; never a url(), an entity or markup.
const SAFE_VALUE = /^[a-zA-Z0-9\s.,#%()+\-]*$/;
let instance = 0;

// Claude's SVG, rebuilt element by element from an allowlist (never inserted as markup), with each
// class turned into the current theme's colors. Returns the root <svg> or null.
export function buildSvg(source, palette, { id = 'cv', label = '' } = {}) {
  const clean = cleanSvgSource(source);
  if (!clean || typeof DOMParser === 'undefined') return null;
  const parsed = new DOMParser().parseFromString(clean, 'image/svg+xml');
  const root = parsed.documentElement;
  if (!root || root.nodeName !== 'svg' || parsed.getElementsByTagName('parsererror').length) return null;
  const markerId = `${id}-arrow`;

  function copy(node) {
    if (node.nodeType === 3) return document.createTextNode(node.textContent);
    if (node.nodeType !== 1 || !ELEMENTS.has(node.localName)) return null;
    const element = document.createElementNS(NS, node.localName);
    for (const { name, value } of [...node.attributes]) {
      const limit = name === 'd' || name === 'points' ? 20000 : 300;
      if (ATTRIBUTES.has(name) && value.length <= limit && SAFE_VALUE.test(value) && !/url\s*\(/i.test(value)) element.setAttribute(name, value);
    }
    const paint = svgPaint(node.getAttribute('class'), palette);
    for (const [key, value] of Object.entries(paint)) {
      if (key === 'arrow') element.setAttribute('marker-end', `url(#${markerId})`);
      else element.setAttribute(key, value);
    }
    if ((node.localName === 'text' || node.localName === 'tspan') && !paint.fill) element.setAttribute('fill', palette.ink);
    element.removeAttribute('class');
    for (const child of [...node.childNodes]) {
      const made = copy(child);
      if (made) element.appendChild(made);
    }
    return element;
  }

  const svg = copy(root);
  if (!svg) return null;
  if (!svg.getAttribute('viewBox')) {
    const width = Number(root.getAttribute('width')) || 800;
    const height = Number(root.getAttribute('height')) || 500;
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  }
  svg.removeAttribute('width');
  svg.removeAttribute('height');
  svg.setAttribute('xmlns', NS);
  svg.setAttribute('font-family', cssVar('--font-sans', 'system-ui, sans-serif').replace(/["]/g, "'"));
  svg.setAttribute('role', 'img');
  if (label) svg.setAttribute('aria-label', label);
  const defs = document.createElementNS(NS, 'defs');
  const marker = document.createElementNS(NS, 'marker');
  Object.entries({ id: markerId, viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse' })
    .forEach(([key, value]) => marker.setAttribute(key, value));
  const head = document.createElementNS(NS, 'path');
  head.setAttribute('d', 'M0 0L10 5L0 10z');
  head.setAttribute('fill', palette.muted);
  marker.appendChild(head);
  defs.appendChild(marker);
  svg.insertBefore(defs, svg.firstChild);
  return svg;
}

const SvgVisual = forwardRef(function SvgVisual({ svg, label, theme, onError }, ref) {
  const host = useRef(null);
  const id = useRef('');
  if (!id.current) { instance += 1; id.current = `cv${instance}`; }

  useImperativeHandle(ref, () => ({ toSvg: () => host.current?.querySelector('svg')?.outerHTML || '' }), []);

  useEffect(() => {
    if (!host.current) return;
    const built = buildSvg(svg, visualPalette(), { id: id.current, label });
    host.current.replaceChildren(...(built ? [built] : []));
    if (!built) onError?.();
  }, [svg, label, theme]);

  return <div ref={host} className="cv-svg" />;
});

export default SvgVisual;
