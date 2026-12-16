import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import { apiFetch, getToken } from '../lib/api';
import { loadOnboarding } from '../lib/onboarding';
import { pendingSteps } from '../lib/featureOnboarding.mjs';
import { claimSurface, dismissFeature, releaseSurface, useWhatsNew } from '../lib/whatsNew';
import { FEEDBACK, prefKey } from '../lib/submitQuiz.mjs';
import { setPref } from '../lib/progress';
import { MEMORY_STYLES } from './AboutYou';

// One feature step at a time for students who onboarded before that feature shipped
// (lib/featureOnboarding.mjs). "Not now" dismisses it for good, like finishing it. Finished steps are
// kept with What's new's seen lists, and a step takes What's new's one announcement surface, so a
// step and a What's new card or tip never show together.
const HIDDEN_ON = ['/learn/[guideId]', '/quiz/[guideId]', '/session', '/flashcards/study', '/nclex/[guideId]', '/practice/[guideId]'];

function MemoryStyle({ onDone }) {
  const [picked, setPicked] = useState([]);
  const toggle = value => setPicked(current => (current.includes(value) ? current.filter(item => item !== value) : [...current, value]));
  async function save() {
    await apiFetch('/onboarding/answers', { method: 'POST', body: JSON.stringify({ answers: [{ question_id: 'memory_style', version: 2, answer: { value: picked }, source: 'settings' }] }) });
    onDone();
  }
  return (
    <>
      <p className="fo-body">After a miss, Help me remember gives you a memory trick. Pick the kinds that stick for you.</p>
      <div className="fo-choices" role="group" aria-label="Memory trick styles">
        {MEMORY_STYLES.map(style => (
          <button key={style.value} type="button" aria-pressed={picked.includes(style.value)} className="c-chip" onClick={() => toggle(style.value)}>{style.label}</button>
        ))}
      </div>
      <div className="fo-actions"><button type="button" className="c-btn c-btn--primary" disabled={!picked.length} onClick={save}>Save</button></div>
    </>
  );
}

function FeedbackTiming({ onDone }) {
  const [value, setValue] = useState('each');
  return (
    <>
      <p className="fo-body">Quiz can tell you after each question, or hold every answer until you submit, like a real test. You can change this on the quiz screen any time.</p>
      <div className="fo-choices" role="radiogroup" aria-label="Show if I'm right">
        {Object.entries(FEEDBACK).map(([key, label]) => (
          <button key={key} type="button" role="radio" aria-checked={value === key} className="c-chip" onClick={() => setValue(key)}>{label}</button>
        ))}
      </div>
      <div className="fo-actions"><button type="button" className="c-btn c-btn--primary" onClick={() => { setPref(prefKey('quiz'), value); onDone(); }}>Save</button></div>
    </>
  );
}

const BODIES = { 'step-memory-style': MemoryStyle, 'step-feedback-timing': FeedbackTiming };

export default function FeatureOnboarding() {
  const router = useRouter();
  const whatsNew = useWhatsNew();
  const [onboarding, setOnboarding] = useState(null);
  const [shown, setShown] = useState(false); // holds the shared announcement surface

  useEffect(() => {
    if (!getToken()) return;
    let alive = true;
    loadOnboarding().then(data => { if (alive) setOnboarding(data); });
    return () => { alive = false; };
  }, []);

  const queue = whatsNew.ready ? pendingSteps(onboarding, whatsNew.seen).filter(item => BODIES[item.id]) : [];
  const step = HIDDEN_ON.includes(router.pathname) ? null : queue[0];

  useEffect(() => {
    if (step && !shown) setShown(claimSurface('feature-step'));
    if (!step && shown) { releaseSurface('feature-step'); setShown(false); }
  }, [step?.id, shown]);
  useEffect(() => () => releaseSurface('feature-step'), []);

  if (!step || !shown) return null;
  const Body = BODIES[step.id];

  function finish() {
    dismissFeature(step.id);
  }

  return (
    <section className="c-card fo" role="dialog" aria-labelledby="fo-title" aria-live="polite">
      <div className="fo-head">
        <span className="fo-kicker">New{queue.length > 1 ? ` · 1 of ${queue.length}` : ''}</span>
        <button type="button" className="c-btn c-btn--quiet c-btn--sm" onClick={finish}>Not now</button>
      </div>
      <h2 id="fo-title" className="fo-title">{step.title}</h2>
      <Body onDone={finish} />
      <style jsx>{`
        /* Sits above the Tutor bubble (glass.css: 56px tall, 24px up; 48px on phones), so it never covers Save. */
        .fo { position: fixed; z-index: 60; right: max(var(--space-4), env(safe-area-inset-right, 0px)); bottom: calc(24px + 56px + var(--space-3) + env(safe-area-inset-bottom, 0px)); max-height: calc(100dvh - 24px - 56px - 2 * var(--space-3)); overflow-y: auto; width: min(400px, calc(100vw - 2 * var(--space-4))); display: grid; gap: var(--space-3); padding: var(--space-5); }
        /* It floats over the page's own text, so past Frosted it keeps a raised fill and a frost: at Clear the page's
           text read through it (glass.css drops the frost at Clear, and the clear fill is 8%). */
        :global(:root:is([data-glass='level'], [data-glass='clear'])) .fo { --glass-fill: var(--surface-raised); -webkit-backdrop-filter: blur(24px) saturate(120%); backdrop-filter: blur(24px) saturate(120%); }
        .fo-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); }
        .fo-kicker { color: var(--olive-ink); font: 600 var(--fs-13)/1 var(--font-sans); }
        .fo-title { margin: 0; font: 500 var(--fs-20)/1.25 var(--font-display); color: var(--ink); }
        .fo :global(.fo-body) { margin: 0; color: var(--muted); font: 500 var(--fs-15)/1.45 var(--font-sans); }
        .fo :global(.fo-choices) { display: flex; flex-wrap: wrap; gap: var(--space-2); }
        /* Chosen chips take a soft olive tint (glass.css paints every chip with !important). */
        .fo :global(.fo-choices .c-chip:is([aria-pressed='true'], [aria-checked='true'])) { background: var(--olive-tint) !important; color: var(--olive-ink) !important; font-weight: 700; }
        .fo :global(.fo-actions) { display: flex; justify-content: flex-end; }
        /* The new shell's tool rail runs down the right edge: the card sits left of it, not under it. */
        @media (min-width: 768px) { :global(:root[data-shell='new']) .fo { right: max(calc(var(--side-gap) + var(--rail-w) + var(--space-3)), env(safe-area-inset-right, 0px)); width: min(400px, calc(100vw - var(--side-gap) - var(--rail-w) - 2 * var(--space-4))); } }
        @media (max-width: 767px) { .fo { bottom: calc(var(--tabbar-h, 64px) + 12px + 48px + var(--space-3) + env(safe-area-inset-bottom, 0px)); max-height: calc(100dvh - var(--tabbar-h, 64px) - 60px - 2 * var(--space-3)); } }
      `}</style>
    </section>
  );
}
