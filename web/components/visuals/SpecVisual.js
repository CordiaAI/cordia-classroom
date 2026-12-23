import dynamic from 'next/dynamic';
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { KINDS_ALL, cleanSpec } from '../../lib/visualSpec.mjs';
import MermaidDiagram from '../MermaidDiagram';
import SvgVisual from './SvgVisual';
import ChartVisual from './ChartVisual';
import StatsVisual from './StatsVisual';
import { useTheme } from './palette';

// three.js loads only when a 3D visual is on the page.
const Scene3D = dynamic(() => import('./Scene3D'), { ssr: false, loading: () => <div className="cv-3d" aria-hidden="true" /> });

// One visual Claude wrote, drawn in the page's colors. toSvg() (through ref) gives a self-contained
// SVG of a 2D visual, so it can be kept in an Outline or downloaded; 3D gives ''.
const SpecVisual = forwardRef(function SpecVisual({ spec: given, alt, onError, onPart = null }, ref) {
  const theme = useTheme();
  // Checked again here: whatever reaches a renderer has the shape lib/visualSpec.mjs allows.
  const spec = useMemo(() => cleanSpec(given, KINDS_ALL), [given]);
  useEffect(() => { if (!spec) onError?.(); }, [spec]);
  const inner = useRef(null);
  const mermaidSvg = useRef('');
  const label = alt || spec?.alt || spec?.title || 'Visual';
  useImperativeHandle(ref, () => ({
    kind: spec?.kind,
    toSvg: () => (!spec ? '' : spec.kind === 'mermaid' ? mermaidSvg.current : inner.current?.toSvg?.() || ''),
  }), [spec]);

  if (!spec) return null;
  if (spec.kind === 'mermaid') {
    return <MermaidDiagram code={spec.code} label={label} className="cv-mermaid" tone="visual" onRendered={svg => { mermaidSvg.current = svg; }} onError={onError} />;
  }
  if (spec.kind === 'svg') return <SvgVisual ref={inner} svg={spec.svg} label={label} theme={theme} onError={onError} />;
  if (spec.kind === 'chart') return <ChartVisual ref={inner} chart={spec.chart} label={label} theme={theme} />;
  if (spec.kind === 'stats') return <StatsVisual ref={inner} stats={spec.stats} title={spec.title} label={label} theme={theme} />;
  if (spec.kind === 'scene3d') return <Scene3D scene={spec.scene} label={label} theme={theme} onPart={onPart} />;
  return null;
});

export default SpecVisual;
