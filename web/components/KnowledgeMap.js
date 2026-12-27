import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { cardsDueTotal } from '../lib/cardCounts.mjs';
import { alignProgress, dayKey, studiedToday } from '../lib/spacedReview.mjs';
import { getUserId } from '../lib/api';
import { storeGet, studentSet } from '../lib/browserStore.mjs';
import { guard, still, track } from '../lib/physics/engine.mjs';
import { Globe } from '../lib/physics/globe.mjs';

// Each guide is a cluster on a slowly turning sphere; each of its flashcards is a point, coloured
// by how well it's known. Drawn on one canvas with a small perspective projection (lib/physics/globe.mjs).
// Drag to turn it; the cards studied today are thrown in the first time the map is seen after studying them.
const MAX_GUIDES = 24;
const MAX_CARDS = 48;
const MAX_THROWN = 6;
const SHOWN = 'cordiaMapShown'; // today's cards that already joined the map: { day, cards }
const LEVELS = [
  { key: 'new', label: 'Not studied' },
  { key: 'learning', label: 'Learning' },
  { key: 'known', label: 'Known' },
  { key: 'mastered', label: 'Mastered' },
];

const ORDER = LEVELS.map(level => level.key);
// Learn's levels (lib/learnEngine.mjs) on this scale: New, Learning, Familiar = known, Mastered.
const LEARN_SCALE = ['new', 'learning', 'known', 'mastered'];

// Flashcards: box 0 or missed = learning; box 1-2 or known = known; box 3+ = mastered
// (lib/spacedReview.mjs). Learn's level for the same question (learnLevels, the guide summary's
// flashcard_learn) counts too; the stronger of the two wins, so studying in either shows here.
export function cardLevel(progress, index, learnLevels) {
  const entry = progress?.schedule?.[index];
  let level = 'new';
  if (entry) level = entry.box >= 3 ? 'mastered' : entry.box >= 1 ? 'known' : 'learning';
  else if ((progress?.known || []).includes(index)) level = 'known';
  else if ((progress?.unknown || []).includes(index)) level = 'learning';
  const learned = LEARN_SCALE[learnLevels?.[index]] || 'new';
  return ORDER.indexOf(learned) > ORDER.indexOf(level) ? learned : level;
}

// The guide's progress laid out for its cards as they are now (entries follow their card by idea id;
// the list summary's card_ids stand in for the cards).
function guideProgress(guide) {
  const ids = Array.isArray(guide?.card_ids) ? guide.card_ids : null;
  return ids ? alignProgress(guide.flashcard_progress, ids.map(id => ({ idea_id: id }))) : guide?.flashcard_progress;
}

function seeded(seed) {
  let value = seed % 2147483647 || 1;
  return () => { value = (value * 16807) % 2147483647; return (value - 1) / 2147483646; };
}

function buildScene(guides) {
  const chosen = guides.filter(guide => Number(guide.flashcard_count) > 0).slice(0, MAX_GUIDES);
  const golden = Math.PI * (3 - Math.sqrt(5));
  const clusters = chosen.map((guide, index) => {
    // Cluster centres spread evenly over a sphere (Fibonacci lattice).
    const y = 1 - ((index + 0.5) / chosen.length) * 2;
    const radius = Math.sqrt(1 - y * y);
    const theta = golden * index;
    return { guide, x: Math.cos(theta) * radius, y, z: Math.sin(theta) * radius };
  });
  const points = [];
  clusters.forEach((cluster, clusterIndex) => {
    const count = Math.min(MAX_CARDS, Number(cluster.guide.flashcard_count) || 0);
    const progress = guideProgress(cluster.guide);
    const random = seeded(clusterIndex * 7919 + count * 31 + 7);
    for (let card = 0; card < count; card += 1) {
      const [x, y, z] = [cluster.x, cluster.y, cluster.z].map(at => at + (random() - 0.5) * 0.78);
      const out = (0.93 + random() * 0.14) / Math.hypot(x, y, z); // on the globe, give or take
      points.push({ cluster: clusterIndex, card, level: cardLevel(progress, card, cluster.guide.flashcard_learn), today: studiedToday(progress, card), x: x * out, y: y * out, z: z * out });
    }
  });
  return { clusters, points };
}

// Today's cards that haven't been shown joining the map yet, now marked as shown.
function newToday({ clusters, points }) {
  const key = `${SHOWN}:${getUserId()}`;
  const day = dayKey();
  let shown = [];
  try { const kept = JSON.parse(storeGet('local', key) || '{}'); if (kept.day === day) shown = kept.cards; } catch { /* unreadable: nothing shown yet */ }
  const name = point => `${clusters[point.cluster].guide.id}/${point.card}`;
  const fresh = points.filter(point => point.today && !shown.includes(name(point)));
  if (fresh.length) try { studentSet('local', key, JSON.stringify({ day, cards: [...shown, ...fresh.map(name)] })); } catch { /* storage blocked */ }
  return fresh.slice(0, MAX_THROWN).map(point => ({ cluster: point.cluster, card: point.card, title: clusters[point.cluster].guide.title || 'Untitled guide', word: LEVELS[ORDER.indexOf(point.level)].label }));
}

export default function KnowledgeMap({ guides }) {
  const canvasRef = useRef(null);
  const wrapRef = useRef(null);
  const globe = useRef(null);
  const [hover, setHover] = useState(null);
  const scene = useMemo(() => buildScene(guides || []), [guides]);
  // Every guide's cards, not just the ones drawn: the same number Home shows (lib/cardCounts.mjs).
  const due = useMemo(() => cardsDueTotal(guides), [guides]);
  const totals = useMemo(() => LEVELS.map(level => ({ ...level, count: scene.points.filter(point => point.level === level.key).length })), [scene]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap || !scene.points.length) return undefined;
    const map = guard(() => new Globe(canvas, scene));
    if (!map) return undefined; // nothing to draw on: the counts under it say it all
    globe.current = map;
    const fit = () => { const width = wrap.clientWidth; if (width) map.size(width, Math.min(420, Math.max(280, width * 0.6))); };
    fit();
    const resized = new ResizeObserver(fit);
    resized.observe(wrap);
    // It turns only while it is on screen, and today's cards wait until most of it can be seen.
    let thrown = false;
    const seen = new IntersectionObserver(([entry]) => {
      map.show(entry.isIntersecting);
      if (!thrown && entry.intersectionRatio >= 0.6 && !still()) { thrown = true; map.add(newToday(scene)); }
    }, { threshold: [0, 0.6] });
    seen.observe(canvas);
    const themed = new MutationObserver(() => { map.paint(); map.draw(); });
    themed.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-look'] });
    const release = track(canvas, { onDown: () => { setHover(null); map.down(); }, onMove: at => map.move(at), onUp: at => map.up(at) });
    return () => { release(); resized.disconnect(); seen.disconnect(); themed.disconnect(); map.stop(); globe.current = null; };
  }, [scene]);

  function onPointerMove(event) {
    if (globe.current?.held) return;
    const box = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - box.left;
    const y = event.clientY - box.top;
    const point = globe.current?.at(x, y);
    setHover(point ? { x, y, point } : null);
  }

  if (!scene.points.length) {
    return (
      <section className="c-card kmap kmap-empty" aria-labelledby="kmap-title">
        <h2 id="kmap-title" className="c-section-title">Knowledge map</h2>
        <p className="c-meta">Make flashcards from a guide and your map starts here: every card becomes a point that lights up as you learn it.</p>
        <style jsx>{`.kmap { display: grid; gap: 8px; padding: 20px; } .kmap p { margin: 0; }`}</style>
      </section>
    );
  }

  const hoverGuide = hover ? scene.clusters[hover.point.cluster].guide : null;
  return (
    <section className="c-card kmap" aria-labelledby="kmap-title">
      <div className="kmap-head">
        <h2 id="kmap-title" className="c-section-title">Knowledge map</h2>
        <span className="c-meta">Drag to turn it</span>
      </div>
      <div ref={wrapRef} className="kmap-stage">
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={`Knowledge map of ${scene.points.length} flashcards across ${scene.clusters.length} guides: ${totals.map(level => `${level.count} ${level.label.toLowerCase()}`).join(', ')}.`}
          onPointerMove={onPointerMove}
          onPointerLeave={() => setHover(null)}
        />
        {hover && (
          <div className="kmap-tip" style={{ left: hover.x, top: hover.y }} aria-hidden="true">
            <strong>{hoverGuide.title || 'Untitled guide'}</strong>
            <span>Card {hover.point.card + 1} · {LEVELS.find(level => level.key === hover.point.level).label}</span>
          </div>
        )}
      </div>
      <ul className="kmap-legend">
        {totals.map(level => <li key={level.key}><i className={'is-' + level.key} aria-hidden="true" />{level.label}<strong>{level.count}</strong></li>)}
      </ul>
      <p className="c-meta kmap-due">{due.toLocaleString()} {due === 1 ? 'card' : 'cards'} due now</p>
      <details className="kmap-list">
        <summary className="c-meta">By guide</summary>
        <ul>
          {scene.clusters.map(({ guide }) => {
            const count = Math.min(MAX_CARDS, Number(guide.flashcard_count) || 0);
            const progress = guideProgress(guide);
            const learned = Array.from({ length: count }, (_, index) => cardLevel(progress, index, guide.flashcard_learn)).filter(level => level === 'known' || level === 'mastered').length;
            return <li key={guide.id}><Link href={'/flashcards/study?guideId=' + guide.id}>{guide.title || 'Untitled guide'}</Link><span className="c-meta">{learned} of {count} known</span></li>;
          })}
        </ul>
      </details>
      <style jsx>{`
        .kmap { display: grid; gap: 12px; padding: 20px; min-width: 0; }
        .kmap-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
        .kmap-stage { position: relative; min-width: 0; }
        .kmap-stage canvas { display: block; width: 100%; cursor: grab; touch-action: pan-y; }
        .kmap-stage canvas:active { cursor: grabbing; }
        .kmap-tip { position: absolute; transform: translate(-50%, calc(-100% - 12px)); display: grid; gap: 2px; padding: 8px 10px; border-radius: var(--r-input); background: var(--glass-sheen), var(--menu-frost); -webkit-backdrop-filter: blur(28px) saturate(120%); backdrop-filter: blur(28px) saturate(120%); box-shadow: var(--shadow-float, var(--shadow)); font: 500 var(--fs-13)/1.3 var(--font-sans); white-space: nowrap; pointer-events: none; }
        .kmap-tip strong { max-width: 220px; overflow: hidden; text-overflow: ellipsis; }
        .kmap-legend { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 8px 18px; font: 500 var(--fs-13)/1 var(--font-sans); color: var(--muted); }
        .kmap-legend li { display: inline-flex; align-items: center; gap: 6px; }
        .kmap-legend strong { color: var(--ink); font-variant-numeric: tabular-nums; }
        .kmap-due { margin: 0; font-variant-numeric: tabular-nums; }
        .kmap-legend i { width: 10px; height: 10px; border-radius: 50%; }
        .is-new { background: var(--muted); }
        .is-learning { background: var(--warning); }
        .is-known { background: var(--olive-ink); }
        .is-mastered { background: var(--success); box-shadow: 0 0 0 3px var(--success-bg); }
        .kmap-list ul { list-style: none; margin: 8px 0 0; padding: 0; display: grid; gap: 6px; }
        .kmap-list li { display: flex; justify-content: space-between; gap: 12px; min-width: 0; }
        .kmap-list a { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink); }
        .kmap-list summary { cursor: pointer; }
      `}</style>
    </section>
  );
}
