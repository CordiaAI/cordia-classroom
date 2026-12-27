import { useRef, useState } from 'react';
import Link from 'next/link';
import { Check, Hammer, Link2, MessageCircle, Paperclip, Play } from 'lucide-react';
import { apiFetch } from '../lib/api';
import CordiaLoader, { useWorkingMark } from './CordiaLoader';
import { crisisMark, mayLeave } from '../lib/crisisStay.mjs';
import { sayKept } from '../lib/toasts';
import { READY_IN_LIBRARY } from '../lib/studyPlans';
import { pressKey, stillOffered } from '../lib/tutorPress.mjs';

// The buttons under a Tutor study plan (backend services/study_helper.plan_reply): start the check-in
// in Learn, ask the Tutor to build the Learn set, build an exam's review set from Canvas, or attach notes.
// The Tutor's offer to make a set (backend routers/chat.py tool_reply) is one build button the same way. A choice
// (backend routers/chat.py _choice: the Tutor asking, TU2) is 2 to 4 buttons that each send their label as the reply; a
// named action (kind "do": the Tutor's "Yes, …" or a row of "Which one?") sends its token with its label.
// The first button is the next step (primary); the rest are secondary. tutor: lib/useTutorChat.js.
const ICON = { size: 16, strokeWidth: 1.75, 'aria-hidden': true };
const ICONS = { checkin: Play, build: Hammer, canvas_review: Hammer, attach: Paperclip, link: Link2, choice: MessageCircle, do: Check };
const insideApp = href => typeof href === 'string' && href.startsWith('/') && !href.startsWith('//');

export function learnLink(guideId, testDate) {
  const query = new URLSearchParams();
  if (testDate) query.set('test', testDate);
  query.set('checkin', '1');
  return `/learn/${encodeURIComponent(guideId)}?${query}`;
}

export default function StudyPlanActions({ plan, tutor, latest }) {
  const [working, setWorking] = useState('');
  const [problem, setProblem] = useState('');
  // The working mark replaces the label after 300ms and stays at least 500ms (useWorkingMark), on the
  // button that was pressed.
  const marked = useWorkingMark(Boolean(working));
  const pressed = useRef('');
  if (working) pressed.current = working;
  const actions = (plan?.actions || []).filter(action => action.kind !== 'link' || insideApp(action.href));
  if (!actions.length) return null;

  // Builds the exam's review set from the class's Canvas material (POST /plans/{key}/review-set), then opens its check-in.
  async function buildFromCanvas(action) {
    setWorking(action.kind);
    setProblem('');
    const since = crisisMark();
    let timeZone = '';
    try { timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { /* the server's zone */ }
    const made = await apiFetch(`/plans/${encodeURIComponent(action.item_key)}/review-set`, { method: 'POST', body: JSON.stringify({ time_zone: timeZone }) });
    if (made?.guide?.id && !(await mayLeave(since))) { // a 988 reply showed while it was building: the student stays on it
      setWorking('');
      sayKept(READY_IN_LIBRARY);
      return;
    }
    if (made?.guide?.id) {
      tutor.router.push(learnLink(made.guide.id, plan.test_date || String(made.due_at || '').slice(0, 10)));
      return;
    }
    setWorking('');
    setProblem(typeof made?.detail === 'string' ? made.detail : 'The review set could not be built. Try again, or attach your notes instead.');
  }

  function run(action) {
    // The build button names its tool, so it runs without asking the model (and still says what it is making). It
    // also names the exact material it was offered for (lib/tutorPress.mjs): the press picks that guide or note again
    // and sends the tool, the tool it opens once built (action.open) and the material's hash only while that material
    // is still the one selected (lib/useTutorChat.js send).
    const contextKey = pressKey(action.material);
    if (action.kind === 'build') window.dispatchEvent(new CustomEvent('cordia:tutor-prompt', { detail: { prompt: action.prompt, send: true, tool: action.tool, ...(action.open ? { open: action.open } : {}), ...(action.material ? { material: action.material } : {}), ...(contextKey ? { contextKey } : {}) } }));
    if (action.kind === 'choice') window.dispatchEvent(new CustomEvent('cordia:tutor-prompt', { detail: { prompt: action.prompt, send: true, button: true } }));
    // A named action ("Yes, rename it to …", or one row of "Which one?"): its token goes with it, and the server runs
    // exactly what it saved under that token (backend routers/chat.py _run_confirmed).
    if (action.kind === 'do') window.dispatchEvent(new CustomEvent('cordia:tutor-prompt', { detail: { prompt: action.prompt, send: true, button: true, confirm: action.token } }));
    if (action.kind === 'attach') tutor.fileRef.current?.click();
    if (action.kind === 'canvas_review') buildFromCanvas(action);
  }

  // A build whose material is no longer selected (removed, swapped, renamed) can't be pressed; the line below says so.
  const gone = action => action.kind === 'build' && !stillOffered(action.material, tutor);
  const changed = latest && actions.some(gone);

  return (
    <div className="plan-actions">
      <div className="plan-row">
        {actions.map((action, index) => {
          const Icon = ICONS[action.kind] || Play;
          // One olive button per view: only the latest plan's next step is primary.
          const tone = index === 0 && latest ? 'c-btn--primary' : 'c-btn--secondary';
          const body = <><Icon {...ICON} /><span>{action.label}</span></>;
          if (action.kind === 'checkin' || action.kind === 'link') {
            return insideApp(action.href) && <Link key={action.kind + index} href={action.href} className={`c-btn c-btn--sm ${tone} plan-btn`}>{body}</Link>;
          }
          // Asking the Tutor or opening the file picker only makes sense from the latest reply.
          // The working button keeps its look (aria-disabled, ignored clicks) so its mark stays readable; the rest disable.
          const busy = working === action.kind;
          const showMark = marked && pressed.current === action.kind;
          const off = !busy && (gone(action) || Boolean(working) || tutor.busy || (!latest && action.kind !== 'canvas_review'));
          return (
            <button key={action.kind + index} type="button" className={`c-btn c-btn--sm ${tone} plan-btn${busy ? ' is-busy' : ''}${showMark ? ' is-marked' : ''}`}
              onClick={() => { if (!working && !marked) run(action); }} disabled={off} aria-disabled={busy || undefined} aria-busy={busy || undefined} title={action.label}>
              <span className="plan-face">{body}</span>
              {(busy || showMark) && <span className="plan-spinner"><CordiaLoader size={18} label={`${action.label}: working`} /></span>}
            </button>
          );
        })}
      </div>
      {changed && <p className="plan-changed">What's selected changed since this offer. Ask again to make it from what's selected now.</p>}
      {problem && <p className="plan-problem" role="alert">{problem}</p>}
      <style jsx>{`
        .plan-actions { display: grid; gap: var(--space-2); margin: var(--space-3) 0 0.625rem; }
        .plan-row { display: flex; flex-wrap: wrap; gap: var(--space-2); min-width: 0; }
        .plan-actions :global(.plan-btn.is-busy) { cursor: progress; }
        .plan-actions :global(.plan-btn) { position: relative; max-width: 100%; padding: 0 var(--space-4); font-family: var(--font-sans); font-size: 0.875rem; }
        /* A long label (an offer names its material) stays on one line and ends in "…" where there is room for most of
           it; the title attribute keeps the whole of it. */
        .plan-face { min-width: 0; max-width: 100%; }
        .plan-face :global(svg) { flex: none; }
        .plan-face span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        /* Phones and touch screens: a 44px tap target. On a phone the label wraps onto as many lines as it needs (the reply
           column is under 200px wide at 320px), so the material's whole name stays readable (review F6b round 4, L8). */
        @media (max-width: 767px), (pointer: coarse) { .plan-actions :global(.plan-btn) { height: 2.75rem !important; min-height: 2.75rem !important; } }
        @media (max-width: 767px) {
          .plan-actions :global(.plan-btn) { height: auto !important; padding-block: var(--space-2); text-align: start; border-radius: var(--r-input); }
          .plan-face span { white-space: normal; overflow-wrap: anywhere; line-height: 1.3; }
        }
        .plan-changed { margin: 0; color: var(--muted); font: 500 0.8125rem/1.45 var(--font-sans); }
        .plan-face { display: inline-flex; align-items: center; gap: var(--space-2); }
        /* Pressed: disabled at once. After 300ms (is-marked) the mark replaces the label, which keeps its
           width, so nothing moves while it works. With reduced motion it shows without the fade. */
        .is-marked .plan-face { visibility: hidden; }
        .plan-spinner { position: absolute; inset: 0; display: grid; place-items: center; opacity: 0; }
        .is-marked .plan-spinner { opacity: 1; animation: plan-show 150ms var(--ease); }
        @keyframes plan-show { from { opacity: 0; } to { opacity: 1; } }
        @media (prefers-reduced-motion: reduce) { .is-marked .plan-spinner { animation: none; } }
        .plan-problem { margin: 0; padding: var(--space-2) var(--space-3); border-radius: var(--r-input); background: var(--error-bg); color: var(--error); font: 500 0.8125rem/1.45 var(--font-sans); }
      `}</style>
    </div>
  );
}
