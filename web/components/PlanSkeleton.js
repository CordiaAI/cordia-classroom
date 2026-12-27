import { FEATURE_COPY, FREE_SUMMARY, METERED, TIERS } from '../lib/plans';

const CARDS = [
  { name: 'Free', price: '$0 /month', benefits: FREE_SUMMARY },
  ...Object.values(TIERS).map(tier => ({ name: tier.name, price: `${tier.price} /${tier.per}`, pitch: tier.pitch, benefits: tier.benefits })),
];
// The line is all there, so it wraps where the real one will; the bar stops a word or two short of it, and reaches the
// rest when the words arrive.
function Words({ children }) {
  const cut = children.lastIndexOf(' ', Math.ceil(children.length * 0.8));
  const shown = cut > 0 ? children.slice(0, cut) : children;
  return <><span data-bone className="plan-skel-bar plan-skel-words">{shown}</span><span className="plan-skel-words">{children.slice(shown.length)}</span></>;
}

// The Plan tab's shape while the plan loads: the current-plan card and the plan cards as quiet glass blocks. Each bar
// is the card's own words with the ink taken out, set in the sizes pages/settings.js gives them, so nothing jumps when
// they arrive and each bar can write its line (components/Handoff.js). Still with reduced motion.
export default function PlanSkeleton() {
  return (
    <div className="plan-skel" role="status" aria-live="polite" aria-busy="true" aria-label="Loading your plan">
      <div className="c-card settings-card" aria-hidden="true">
        <span data-bone className="plan-skel-bar plan-skel-pill" />
        <div className="plan-skel-usage">
          {METERED.map(feature => (
            <div key={feature} className="plan-skel-row"><span className="plan-skel-label"><Words>{FEATURE_COPY[feature].label}</Words></span><span className="c-meta"><Words>0 / 00</Words></span><span data-bone className="plan-skel-bar plan-skel-meter" /></div>
          ))}
        </div>
      </div>
      <div className="plan-skel-plans" aria-hidden="true">
        {CARDS.map(card => (
          <div key={card.name} className="c-card settings-card plan-skel-card">
            <span className="c-section-title"><Words>{card.name}</Words></span>
            <span className="plan-skel-price"><Words>{card.price}</Words></span>
            {card.pitch && <span className="c-meta"><Words>{card.pitch}</Words></span>}
            <div className="plan-skel-list">
              {card.benefits.map(item => <div key={item} className="plan-skel-item"><span data-bone className="plan-skel-bar plan-skel-dot" /><span><Words>{item}</Words></span></div>)}
            </div>
            {card.pitch ? <span data-bone className="plan-skel-bar plan-skel-btn" /> : <span className="plan-skel-label"><Words>Current</Words></span>}
          </div>
        ))}
      </div>
      <style jsx global>{`
        .plan-skel { display: grid; gap: 1rem; }
        .plan-skel-card { align-content: start; }
        .plan-skel-usage { display: grid; gap: 10px; }
        .plan-skel-row { display: grid; grid-template-columns: 1fr auto; gap: 6px 12px; }
        .plan-skel-label { font-weight: 600; }
        .plan-skel-meter { grid-column: 1 / -1; height: 4px; }
        .plan-skel-plans { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
        /* Ink at a low alpha over the glass, so the blocks are tinted light in either theme, never white. */
        .plan-skel-bar { display: block; border-radius: 999px; background: var(--bone); animation: plan-skel-breathe 1.2s ease-in-out infinite; }
        .plan-skel-row:nth-child(2n) .plan-skel-bar, .plan-skel-item:nth-child(3n + 2) .plan-skel-bar { animation-delay: -0.17s; }
        .plan-skel-row:nth-child(3n) .plan-skel-bar, .plan-skel-item:nth-child(3n) .plan-skel-bar { animation-delay: -0.34s; }
        .plan-skel-words { display: inline; border-radius: 6px; color: transparent; text-shadow: none !important; user-select: none; -webkit-user-select: none; -webkit-box-decoration-break: clone; box-decoration-break: clone; }
        .plan-skel-pill { width: 3.75rem; height: 35px; }
        .plan-skel-price { font: 600 1.75rem/1 var(--font-sans); }
        .plan-skel-price .plan-skel-words { font-size: 1.25rem; }
        .plan-skel-list { display: grid; gap: 8px; }
        .plan-skel-item { display: flex; gap: 8px; align-items: flex-start; }
        .plan-skel-dot { flex: none; width: 18px; height: 18px; margin: 3px 1px 0; }
        .plan-skel-btn { width: 123px; height: 44px; }
        @keyframes plan-skel-breathe { 0%, 100% { opacity: 1; } 50% { opacity: 0.44; } }
        @media (prefers-reduced-motion: reduce) { .plan-skel-bar { animation: none; } }
        @media (max-width: 1100px) and (min-width: 768px) { .plan-skel-plans { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
        @media (max-width: 767px) { .plan-skel-plans { grid-template-columns: 1fr; } }
      `}</style>
    </div>
  );
}
