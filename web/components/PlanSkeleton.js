// The Plan tab's shape while the plan loads: the current-plan card and the three plan cards as quiet glass blocks,
// so the tab is never empty and nothing jumps when the real cards arrive. Still with reduced motion.
export default function PlanSkeleton() {
  return (
    <div className="plan-skel" role="status" aria-live="polite" aria-busy="true" aria-label="Loading your plan">
      <div className="c-card settings-card plan-skel-now" aria-hidden="true">
        <span className="plan-skel-bar plan-skel-pill" />
        {[0, 1, 2].map(i => (
          <div key={i} className="plan-skel-row"><span className="plan-skel-bar plan-skel-label" /><span className="plan-skel-bar plan-skel-count" /><span className="plan-skel-bar plan-skel-meter" /></div>
        ))}
      </div>
      <div className="plan-skel-plans" aria-hidden="true">
        {[0, 1, 2].map(i => (
          <div key={i} className="c-card settings-card plan-skel-card">
            <span className="plan-skel-bar plan-skel-name" />
            <span className="plan-skel-bar plan-skel-price" />
            <span className="plan-skel-bar plan-skel-line" />
            <span className="plan-skel-bar plan-skel-line plan-skel-short" />
            <span className="plan-skel-bar plan-skel-line" />
            <span className="plan-skel-bar plan-skel-btn" />
          </div>
        ))}
      </div>
      <style jsx>{`
        .plan-skel { display: grid; gap: 1rem; }
        .plan-skel-now, .plan-skel-card { display: grid; gap: 14px; align-content: start; }
        .plan-skel-row { display: grid; grid-template-columns: 1fr auto; gap: 8px 12px; align-items: center; }
        .plan-skel-row .plan-skel-meter { grid-column: 1 / -1; }
        .plan-skel-plans { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
        /* Ink at a low alpha over the glass, so the blocks are tinted light in either theme, never white. */
        .plan-skel-bar { display: block; height: 14px; border-radius: 999px; background: linear-gradient(90deg, color-mix(in srgb, var(--ink) 7%, transparent), color-mix(in srgb, var(--ink) 13%, transparent), color-mix(in srgb, var(--ink) 7%, transparent)); background-size: 200% 100%; animation: plan-skel-shimmer 1.4s linear infinite; }
        .plan-skel-pill { width: 9.5rem; height: 32px; }
        .plan-skel-label { width: 7rem; }
        .plan-skel-count { width: 3rem; }
        .plan-skel-meter { height: 4px; }
        .plan-skel-name { width: 8rem; height: 18px; }
        .plan-skel-price { width: 5.5rem; height: 28px; }
        .plan-skel-line { width: 100%; }
        .plan-skel-short { width: 62%; }
        .plan-skel-btn { width: 100%; height: 44px; margin-top: 6px; }
        @keyframes plan-skel-shimmer { from { background-position: 200% 0; } to { background-position: -200% 0; } }
        @media (prefers-reduced-motion: reduce) { .plan-skel-bar { animation: none; } }
        @media (max-width: 1100px) and (min-width: 768px) { .plan-skel-plans { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
        @media (max-width: 767px) { .plan-skel-plans { grid-template-columns: 1fr; } }
      `}</style>
    </div>
  );
}
