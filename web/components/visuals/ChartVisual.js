import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { visualPalette } from './palette';
import { cssVar } from '../../lib/cssVar';
import { formatValue, niceTicks } from './chartMath.mjs';

// Drawn at the frame's own width (320-720), so labels stay at their real size on a phone.
const MAX_W = 720;
const MIN_W = 320;
const H = 420;
const PAD = { top: 28, right: 24, bottom: 64, left: 64 };
const SERIES = ['c1', 'c2', 'c3', 'c4', 'c5'];

// A bar, line or pie chart drawn as plain SVG from checked numbers, in the page's colors.
const ChartVisual = forwardRef(function ChartVisual({ chart, label, theme }, ref) {
  const svgRef = useRef(null);
  const [W, setW] = useState(MAX_W);
  useImperativeHandle(ref, () => ({ toSvg: () => svgRef.current?.outerHTML || '' }), []);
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
  const { type, labels, series, unit } = chart;
  // A real font name, so a downloaded or kept chart keeps the page's type.
  const font = { fontFamily: cssVar('--font-sans', 'system-ui, sans-serif') };

  if (type === 'pie') {
    const values = series[0].values;
    const total = values.reduce((sum, v) => sum + v, 0) || 1;
    const colors = [...SERIES, 'c6', 'muted'];
    let angle = -Math.PI / 2;
    const narrow = W < 560;
    const r = narrow ? Math.min(110, W / 2 - 40) : 150; const inner = r * 0.56;
    const cx = narrow ? W / 2 : 210; const cy = narrow ? r + 20 : H / 2;
    const height = narrow ? cy + r + 24 + values.length * 28 : H;
    const point = (a, radius) => [cx + radius * Math.cos(a), cy + radius * Math.sin(a)];
    const slices = values.map((value, i) => {
      const start = angle;
      const sweep = (value / total) * Math.PI * 2;
      angle += sweep;
      const end = Math.min(angle, start + Math.PI * 2 - 1e-4);
      const large = end - start > Math.PI ? 1 : 0;
      const [x1, y1] = point(start, r); const [x2, y2] = point(end, r);
      const [x3, y3] = point(end, inner); const [x4, y4] = point(start, inner);
      return { d: `M${x1} ${y1}A${r} ${r} 0 ${large} 1 ${x2} ${y2}L${x3} ${y3}A${inner} ${inner} 0 ${large} 0 ${x4} ${y4}Z`, color: palette[colors[i % colors.length]], value, label: labels[i] };
    });
    return (
      <svg ref={svgRef} xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${W} ${height}`} role="img" aria-label={label} className="cv-chart" style={font}>
        {slices.map(slice => <path key={slice.label} d={slice.d} fill={slice.color} stroke={palette.paper} strokeWidth="2" />)}
        <text x={cx} y={cy - 4} textAnchor="middle" fontSize="26" fontWeight="600" fill={palette.ink}>{formatValue(total, unit)}</text>
        <text x={cx} y={cy + 20} textAnchor="middle" fontSize="13" fill={palette.muted}>{series[0].name || 'Total'}</text>
        {slices.map((slice, i) => (
          <g key={slice.label} transform={narrow ? `translate(24 ${cy + r + 40 + i * 28})` : `translate(410 ${cy - (slices.length * 30) / 2 + i * 30 + 15})`}>
            <rect x="0" y="-8" width="14" height="14" rx="4" fill={slice.color} />
            <text x="24" y="4" fontSize="14" fill={palette.ink}>{slice.label}</text>
            <text x={narrow ? W - 48 : 290} y="4" fontSize="14" textAnchor="end" fill={palette.muted} style={{ fontVariantNumeric: 'tabular-nums' }}>{`${Math.round((slice.value / total) * 100)}%`}</text>
          </g>
        ))}
      </svg>
    );
  }

  const all = series.flatMap(item => item.values);
  const ticks = niceTicks(Math.min(...all), Math.max(...all));
  const lo = ticks[0]; const hi = ticks[ticks.length - 1];
  const legend = series.length > 1;
  const narrow2 = W < 560;
  const legendRows = legend ? Math.ceil(series.length / (narrow2 ? 2 : 5)) : 0;
  const top = PAD.top + legendRows * 22;
  // The left margin fits the widest tick label, and the axis title beside it, so neither runs into the other.
  const tickChars = Math.max(...ticks.map(t => formatValue(t, unit).length));
  const padLeft = Math.max(PAD.left, Math.ceil(tickChars * 7.2) + (chart.y ? 40 : 16));
  const plotW = W - padLeft - PAD.right;
  const plotH = H - top - PAD.bottom;
  const y = v => top + plotH - ((v - lo) / (hi - lo)) * plotH;
  const band = plotW / labels.length;
  const x = i => padLeft + band * i + band / 2;
  const rotate = labels.some(item => item.length * 7 > band);

  return (
    <svg ref={svgRef} xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} className="cv-chart" style={font}>
      {ticks.map(t => (
        <g key={t}>
          <line x1={padLeft} x2={W - PAD.right} y1={y(t)} y2={y(t)} stroke={palette.hairline} strokeWidth={t === 0 ? 1.25 : 1} />
          <text x={padLeft - 10} y={y(t) + 4} textAnchor="end" fontSize="12" fill={palette.muted} style={{ fontVariantNumeric: 'tabular-nums' }}>{formatValue(t, unit)}</text>
        </g>
      ))}
      {type === 'bar' && series.map((item, s) => {
        const gap = 4;
        const width = Math.min(48, (band * 0.72 - gap * (series.length - 1)) / series.length);
        const groupW = width * series.length + gap * (series.length - 1);
        return item.values.map((v, i) => {
          const left = x(i) - groupW / 2 + s * (width + gap);
          const y0 = y(0); const y1 = y(v);
          // Every bar says its value (just past its end), so no number has to be read off the scale.
          return (
            <g key={`${s}-${i}`}>
              <rect x={left} y={Math.min(y0, y1)} width={width} height={Math.max(1, Math.abs(y1 - y0))} rx="4" fill={palette[SERIES[s]]}><title>{`${labels[i]}: ${formatValue(v, unit)}`}</title></rect>
              {width >= 16 && <text x={left + width / 2} y={v >= 0 ? y1 - 6 : y1 + 15} textAnchor="middle" fontSize={width >= 28 ? 12 : 10} fontWeight="600" fill={palette.ink} style={{ fontVariantNumeric: 'tabular-nums' }}>{formatValue(v, unit)}</text>}
            </g>
          );
        });
      })}
      {type === 'line' && series.map((item, s) => (
        <g key={item.name || s}>
          <polyline points={item.values.map((v, i) => `${x(i)},${y(v)}`).join(' ')} fill="none" stroke={palette[SERIES[s]]} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
          {item.values.map((v, i) => <circle key={i} cx={x(i)} cy={y(v)} r="4" fill={palette[SERIES[s]]} stroke={palette.paper} strokeWidth="1.5"><title>{`${labels[i]}: ${formatValue(v, unit)}`}</title></circle>)}
          {/* Each point says its value when there is room (one series, up to 12 points). */}
          {series.length === 1 && item.values.length <= 12 && item.values.map((v, i) => <text key={`v${i}`} x={x(i)} y={y(v) - 10} textAnchor="middle" fontSize="12" fontWeight="600" fill={palette.ink} style={{ fontVariantNumeric: 'tabular-nums' }}>{formatValue(v, unit)}</text>)}
        </g>
      ))}
      {labels.map((item, i) => (
        <text key={item + i} x={x(i)} y={top + plotH + 20} fontSize="12" fill={palette.muted}
          textAnchor={rotate ? 'end' : 'middle'} transform={rotate ? `rotate(-30 ${x(i)} ${top + plotH + 20})` : undefined}>{item}</text>
      ))}
      {chart.y && <text x={16} y={top + plotH / 2} fontSize="12" fill={palette.muted} textAnchor="middle" transform={`rotate(-90 16 ${top + plotH / 2})`}>{chart.y}</text>}
      {chart.x && !rotate && <text x={padLeft + plotW / 2} y={H - 12} fontSize="12" fill={palette.muted} textAnchor="middle">{chart.x}</text>}
      {legend && series.map((item, s) => (
        <g key={item.name || s} transform={`translate(${padLeft + (s % (narrow2 ? 2 : 5)) * 150} ${18 + Math.floor(s / (narrow2 ? 2 : 5)) * 20})`}>
          <rect x="0" y="-9" width="12" height="12" rx="3" fill={palette[SERIES[s]]} />
          <text x="18" y="1" fontSize="13" fill={palette.ink}>{item.name}</text>
        </g>
      ))}
    </svg>
  );
});

export default ChartVisual;
