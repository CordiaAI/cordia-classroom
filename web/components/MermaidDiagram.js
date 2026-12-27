import { cssVar } from '../lib/cssVar';
import { NARROW_FRAME, fitFlow, fitHeight, fitWidth, opensOnCentre } from '../lib/visualSpec.mjs';
import { useEffect, useRef, useState } from 'react';
import useScrollMore from './visuals/useScrollMore';

let renderCount = 0;
// mermaid.initialize is global: renders take turns, so two diagrams never swap themes mid-render.
let renderQueue = Promise.resolve();

export function currentTheme() {
  return typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

// Claude's visuals (components/visuals): the --draw-* colors in both themes, soft tinted boxes.
function visualConfig(theme) {
  const dark = theme === 'dark';
  const ink = cssVar('--draw-ink');
  const line = cssVar('--draw-graphite');
  const tint = cssVar('--draw-blue');
  const box = cssVar('--draw-box');
  return {
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'base',
    fontFamily: cssVar('--font-sans', 'system-ui, sans-serif'),
    // Plain SVG text everywhere (no HTML labels), so a diagram downloads as PNG in every browser.
    htmlLabels: false,
    flowchart: { curve: 'basis', padding: 14, nodeSpacing: 36, rankSpacing: 44, htmlLabels: false },
    // A mind map's labels wrap at a phrase, not every two words.
    mindmap: { padding: 12, maxNodeWidth: 180 },
    themeVariables: {
      darkMode: dark,
      background: 'transparent',
      fontSize: '15px',
      primaryColor: box, primaryTextColor: ink, primaryBorderColor: tint,
      secondaryColor: box, tertiaryColor: box,
      lineColor: line, textColor: ink, mainBkg: box, nodeBorder: tint,
      clusterBkg: 'transparent', clusterBorder: line,
      edgeLabelBackground: cssVar('--draw-label'), titleColor: ink,
      noteBkgColor: box, noteTextColor: ink,
      actorBkg: box, actorTextColor: ink, actorBorder: tint, signalColor: line, signalTextColor: ink, labelTextColor: ink,
      cScale0: tint, cScale1: cssVar('--draw-orange'), cScale2: cssVar('--draw-teal'),
      cScale3: cssVar('--draw-purple'), cScale4: cssVar('--draw-olive'), cScale5: cssVar('--draw-red'),
      // Words on those colors (a mind map's boxes, a timeline's sections): the page paper, which reads at 4.5:1 or more
      // on every --draw-* color in both themes (dark colors under light text, light colors under dark text).
      ...Object.fromEntries([0, 1, 2, 3, 4, 5].map(at => [`cScaleLabel${at}`, cssVar('--draw-paper')])),
      // A mind map's centre idea (and a git graph's first branch): ink with paper words, the strongest pair in both themes.
      git0: ink, gitBranchLabel0: cssVar('--draw-paper'),
    },
  };
}

// Light keeps Mermaid's neutral look; dark uses the page's own ink, card and olive colors.
export function mermaidConfig(theme = currentTheme(), tone = '') {
  if (tone === 'visual') return visualConfig(theme);
  if (theme !== 'dark') return { startOnLoad: false, theme: 'neutral', securityLevel: 'strict' };
  const ink = cssVar('--ink');
  const box = cssVar('--shot-frame');
  const line = cssVar('--olive-ink');
  return {
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'base',
    themeVariables: {
      darkMode: true,
      background: 'transparent',
      primaryColor: box,
      primaryTextColor: ink,
      primaryBorderColor: line,
      secondaryColor: box,
      tertiaryColor: box,
      lineColor: line,
      textColor: ink,
      mainBkg: box,
      nodeBorder: line,
      clusterBkg: 'transparent',
      clusterBorder: line,
      edgeLabelBackground: box,
      titleColor: ink,
      noteBkgColor: box,
      noteTextColor: ink,
      actorBkg: box,
      actorTextColor: ink,
      actorBorder: line,
      signalColor: line,
      signalTextColor: ink,
      labelTextColor: ink,
    },
  };
}

// Renders Mermaid source with strict security; AI-written diagrams never get script or HTML labels.
// tone 'visual' draws in the visuals' colors; onRendered gets the SVG text, onError a failed render.
export default function MermaidDiagram({ code, label = 'Diagram', className = 'study-aid-diagram', tone = '', onRendered, onError }) {
  const ref = useRef(null);
  const [error, setError] = useState(false);
  const more = useScrollMore(ref, `${error}:${code}`);
  const [theme, setTheme] = useState(currentTheme);
  // Whether the frame is narrow (a phone): a long sideways flowchart is then drawn top to bottom (fitFlow).
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.innerWidth < NARROW_FRAME);
  useEffect(() => {
    if (!ref.current || typeof ResizeObserver === 'undefined') return undefined;
    const watch = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width > 0 && entry.contentRect.width < NARROW_FRAME));
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, []);

  // Redraw when the theme changes.
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(currentTheme()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!code || !ref.current) return;
    let active = true;
    setError(false);
    const drawnCode = narrow ? fitFlow(code, 1) : code;
    const rendered = renderQueue.then(() => import('mermaid')).then(({ default: mermaid }) => {
      mermaid.initialize(mermaidConfig(theme, tone));
      renderCount += 1;
      return mermaid.render(`cordia-diagram-${renderCount}`, drawnCode);
    });
    renderQueue = rendered.catch(() => {});
    rendered.then(({ svg }) => {
      if (!active || !ref.current) return;
      ref.current.innerHTML = svg;
      // Fitted to the frame while its words stay readable (Mermaid writes them at its font size: 15 for visuals,
      // 16 otherwise), then the frame scrolls sideways rather than shrink them further.
      const drawn = ref.current.querySelector('svg');
      const [, , natural = 0, tall = 0] = drawn ? (drawn.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number) : [];
      const words = tone === 'visual' ? 15 : 16;
      const fit = fitWidth(natural, words);
      if (fit) drawn.style.minWidth = `${fit}px`;
      // Visuals carry a height cap (study aids never had one): raised for a tall drawing so its words keep 11 px.
      if (drawn && tone === 'visual') drawn.style.maxHeight = `${fitHeight(tall, words)}px`;
      // Wider than the frame: a mind map opens on its centre idea, a top-down flowchart on its first box, others at their start.
      if (drawn && opensOnCentre(drawnCode)) {
        const frame = ref.current;
        // A flowchart's first box is where it starts (its root); a mind map's centre idea sits in the middle.
        const first = /^\s*mindmap\b/.test(drawnCode) ? null : drawn.querySelector('g.node');
        const box = first?.getBoundingClientRect();
        const at = box && box.width ? box.left - frame.getBoundingClientRect().left + frame.scrollLeft + box.width / 2 : frame.scrollWidth / 2;
        frame.scrollLeft = Math.max(0, at - frame.clientWidth / 2);
      }
      more.refresh();
      onRendered?.(svg);
    }).catch(error => { if (active) { if (onError) console.error('[visual] Mermaid failed', error?.message || error); setError(true); onError?.(); } });
    return () => { active = false; };
  }, [code, theme, narrow]);

  if (error) return <pre className="study-aid-diagram-fallback">{code}</pre>;
  return <><div ref={ref} className={className} role="img" aria-label={label} {...more.props} />{more.hint}</>;
}
