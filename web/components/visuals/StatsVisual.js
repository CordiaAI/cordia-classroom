import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { visualPalette } from './palette';
import { cssVar } from '../../lib/cssVar';

// A share card (lib/visualSpec.mjs cleanStats): a headline and 2 to 6 big figures, each a real
// number with what it counts. Plain SVG in the page's colors, so it downloads as a PNG that looks
// the same as on screen.
const MAX_W = 720;
const MIN_W = 320;
const ACCENTS = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'];

const StatsVisual = forwardRef(function StatsVisual({ stats, title, label, theme }, ref) {
  const svgRef = useRef(null);
  const [W, setW] = useState(MAX_W);
  // The downloaded card gets the page's paper behind it (the frame shows through on screen, but a PNG has no frame:
  // dark mode's light ink on a clear PNG was unreadable once shared).
  useImperativeHandle(ref, () => ({
    toSvg: () => {
      const svg = svgRef.current?.outerHTML || '';
      const paper = visualPalette().paper;
      return svg.replace(/^(<svg[^>]*>)/, `$1<rect width="100%" height="100%" rx="16" fill="${paper}"/>`);
    },
  }), []);
  useEffect(() => {
    const host = svgRef.current?.parentElement;
    if (!host) return undefined;
    const fit = () => setW(Math.round(Math.min(MAX_W, Math.max(MIN_W, host.clientWidth || MAX_W))));
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const palette = useMemo(() => visualPalette(), [theme]);
  const font = { fontFamily: cssVar('--font-sans', 'system-ui, sans-serif') };

  const { items } = stats;
  const columns = W < 480 ? 2 : items.length === 4 ? 2 : Math.min(3, items.length);
  const rows = Math.ceil(items.length / columns);
  const pad = W < 480 ? 20 : 32;
  const gap = 12;
  const inset = W < 480 ? 14 : 18;
  const headline = stats.headline || title || '';
  const headSize = W < 480 ? 20 : 24;
  const headLines = wrap(headline, (W - pad * 2) / (headSize * 0.5), 2);
  const top = pad + headLines.length * (headSize + 6) + (headline ? 10 : 0);
  const tileW = (W - pad * 2 - gap * (columns - 1)) / columns;
  const big = W < 480 ? 32 : 44;
  // Labels and details wrap to the tile (two lines at most), so nothing runs past its edge on a phone.
  const fit = (value, size, most) => wrap(value || '', (tileW - inset * 2) / (size * 0.5), most);
  const tiles = items.map(item => ({ ...item, labelLines: fit(item.label, 14, 2), detailLines: fit(item.detail, 12, 2) }));
  const textH = Math.max(...tiles.map(tile => tile.labelLines.length * 18 + tile.detailLines.length * 16));
  const tileH = inset + big + 14 + textH + inset;
  const noteLines = wrap(stats.note || '', (W - pad * 2) / (12 * 0.5), 3);
  const H = top + rows * tileH + (rows - 1) * gap + (noteLines.length ? 20 + noteLines.length * 16 : 0) + pad;

  return (
    <svg ref={svgRef} xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} className="cv-chart cv-stats" style={font}>
      {headLines.map((line, i) => <text key={`h${i}`} x={pad} y={pad + headSize * 0.9 + i * (headSize + 6)} fontSize={headSize} fontWeight="650" fill={palette.ink}>{line}</text>)}
      {tiles.map((item, i) => {
        const col = i % columns;
        const row = Math.floor(i / columns);
        const x = pad + col * (tileW + gap);
        const y = top + row * (tileH + gap);
        const accent = palette[ACCENTS[i % ACCENTS.length]];
        const labelTop = y + inset + big + 14;
        return (
          <g key={item.label + i}>
            <rect x={x} y={y} width={tileW} height={tileH} rx="18" fill={accent} fillOpacity="0.1" />
            <text x={x + inset} y={y + inset + big * 0.8} fontSize={big} fontWeight="700" fill={palette.ink} style={{ fontVariantNumeric: 'tabular-nums' }}>
              {item.value}
              {item.unit && <tspan fontSize={big * 0.42} fontWeight="600" fill={palette.muted} dx="6">{item.unit}</tspan>}
            </text>
            {item.labelLines.map((line, k) => <text key={`l${k}`} x={x + inset} y={labelTop + 13 + k * 18} fontSize="14" fontWeight="600" fill={accent}>{line}</text>)}
            {item.detailLines.map((line, k) => <text key={`d${k}`} x={x + inset} y={labelTop + item.labelLines.length * 18 + 13 + k * 16} fontSize="12" fill={palette.muted}>{line}</text>)}
          </g>
        );
      })}
      {noteLines.map((line, i) => <text key={`n${i}`} x={pad} y={H - pad - (noteLines.length - 1 - i) * 16 + 4} fontSize="12" fill={palette.muted}>{line}</text>)}
    </svg>
  );
});

// Words into lines of about `chars` characters, `most` lines at most (the last one ends in … when cut).
function wrap(value, chars, most) {
  const limit = Math.max(6, Math.floor(chars));
  const lines = [];
  const words = String(value).split(/\s+/).filter(Boolean).flatMap(word => word.match(new RegExp(`.{1,${limit}}`, 'g')));
  for (const word of words) {
    const last = lines[lines.length - 1];
    if (last !== undefined && `${last} ${word}`.length <= limit) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  if (lines.length <= most) return lines;
  const kept = lines.slice(0, most);
  kept[most - 1] = `${kept[most - 1].slice(0, limit - 1)}…`;
  return kept;
}

export default StatsVisual;
