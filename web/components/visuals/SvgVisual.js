import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { SVG_ELEMENTS, cleanSvgSource, fitHeight, fitWidth, readableSvg, safeSvgAttribute, svgPaint } from '../../lib/visualSpec.mjs';
import useScrollMore from './useScrollMore';
import { cssVar } from '../../lib/cssVar';
import { visualPalette } from './palette';

const NS = 'http://www.w3.org/2000/svg';
let instance = 0;

// Claude's SVG, rebuilt element by element from an allowlist (never inserted as markup), with each
// class turned into the current theme's colors. Returns the root <svg> or null.
// sizes, when given, gets the smallest word size (smallest) in the drawing's own units.
export function buildSvg(source, palette, { id = 'cv', label = '', sizes = null } = {}) {
  const clean = readableSvg(cleanSvgSource(source), palette, sizes);
  if (!clean || typeof DOMParser === 'undefined') return null;
  const parsed = new DOMParser().parseFromString(clean, 'image/svg+xml');
  const root = parsed.documentElement;
  if (!root || root.nodeName !== 'svg' || parsed.getElementsByTagName('parsererror').length) return null;
  const markerId = `${id}-arrow`;

  function copy(node) {
    if (node.nodeType === 3) return document.createTextNode(node.textContent);
    if (node.nodeType !== 1 || !SVG_ELEMENTS.has(node.localName) || node.namespaceURI !== NS) return null;
    const element = document.createElementNS(NS, node.localName);
    for (const { name, value } of [...node.attributes]) {
      if (safeSvgAttribute(name, value)) element.setAttribute(name, value);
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
  const more = useScrollMore(host, svg);
  const id = useRef('');
  if (!id.current) { instance += 1; id.current = `cv${instance}`; }

  useImperativeHandle(ref, () => ({ toSvg: () => host.current?.querySelector('svg')?.outerHTML || '' }), []);

  useEffect(() => {
    if (!host.current) return;
    const sizes = {};
    const built = buildSvg(svg, visualPalette(), { id: id.current, label, sizes });
    // As narrow as the frame allows while the smallest words stay readable; past that it scrolls sideways.
    const [, , natural = 0, tall = 0] = built ? built.getAttribute('viewBox').split(/[\s,]+/).map(Number) : [];
    const fit = fitWidth(natural, sizes.smallest);
    if (fit) built.style.minWidth = `${fit}px`;
    if (built) built.style.maxHeight = `${fitHeight(tall, sizes.smallest)}px`;
    host.current.replaceChildren(...(built ? [built] : []));
    if (!built) onError?.();
    more.refresh();
  }, [svg, label, theme]);

  return <><div ref={host} className="cv-svg" {...more.props} />{more.hint}</>;
});

export default SvgVisual;
