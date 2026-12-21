import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { X } from 'lucide-react';
import { LIMIT_EVENT, apiFetch, getToken, openUpgrade } from '../lib/api';
import { budgetNotice } from '../lib/aiBudgetNotice.mjs';
import { storeGet, studentSet } from '../lib/browserStore.mjs';
import { PLAN_EVENT } from '../lib/planState.mjs';

const CLOSED = 'cordiaAiLimitClosed';
const FADE_MS = 160;
const RECHECK_MS = 5 * 60 * 1000;

// One quiet line when the month's AI limit is reached: when it resets, what is different until then, and the next
// plan up. Never over a study screen (quiet), and once closed it stays closed until something changes.
export default function AiBudgetNotice({ quiet = false }) {
  const router = useRouter();
  const [notice, setNotice] = useState(null);
  const [leaving, setLeaving] = useState(false);
  const checkedAt = useRef(0);

  const show = useCallback(status => {
    const next = budgetNotice(status);
    setNotice(next && storeGet('local', CLOSED) !== next.key ? next : null);
  }, []);
  const check = useCallback(() => {
    if (!getToken()) return;
    checkedAt.current = Date.now();
    apiFetch('/billing/status', { quietLimit: true }).then(status => { if (status?.tier) show(status); });
  }, [show]);

  // On arrival, then at most every few minutes as the student moves around.
  useEffect(() => { if (Date.now() - checkedAt.current > RECHECK_MS) check(); }, [router.asPath, check]);
  useEffect(() => {
    const onLimit = event => { if (event.detail?.feature === 'ai_budget') check(); };
    const onPlan = event => { if (event.detail?.ai_budget) show(event.detail); else check(); };
    window.addEventListener(LIMIT_EVENT, onLimit);
    window.addEventListener(PLAN_EVENT, onPlan);
    return () => { window.removeEventListener(LIMIT_EVENT, onLimit); window.removeEventListener(PLAN_EVENT, onPlan); };
  }, [check, show]);

  // It fades out, then goes; the timer covers a browser that skips the animation (reduced motion).
  function close() {
    studentSet('local', CLOSED, notice.key);
    setLeaving(true);
    setTimeout(() => { setNotice(null); setLeaving(false); }, FADE_MS);
  }

  return (
    <div className="ai-limit-host" role="status">
      {notice && !quiet && (
        <div className="c-tip ai-limit" data-leaving={leaving ? '' : undefined}>
          <p><strong>{notice.title}</strong> <span>{notice.body}</span></p>
          <button type="button" className="c-icon-btn" onClick={close} aria-label="Dismiss"><X size={20} strokeWidth={1.75} aria-hidden="true" /></button>
          {notice.upgrade && (
            <button type="button" className="c-btn c-btn--secondary c-btn--sm" onClick={() => openUpgrade({ feature: 'ai_budget', upgrade_tier: notice.upgrade, resets_at: notice.resetsAt })}>See plans</button>
          )}
        </div>
      )}
      <style jsx>{`
        .ai-limit { top: 16px; left: calc(var(--side-w, 0px) + 16px); right: 16px; margin-inline: auto; width: fit-content; max-width: 620px; gap: 12px; padding: 10px 8px 10px 20px; animation: ai-limit-in 240ms cubic-bezier(0.32, 0.72, 0, 1); }
        .ai-limit[data-leaving] { pointer-events: none; animation: ai-limit-out ${FADE_MS}ms var(--ease-exit) forwards; }
        :global(.canvas-reminder) ~ .ai-limit-host .ai-limit { top: 136px; }
        p { margin: 0; line-height: 1.4; }
        strong, span { display: block; }
        strong { font-weight: 600; text-wrap: balance; }
        span { color: var(--muted); font-weight: 500; font-size: 0.875rem; text-wrap: pretty; }
        .ai-limit :global(button) { flex: 0 0 auto; }
        .ai-limit :global(.c-icon-btn) { order: 1; }
        @keyframes ai-limit-in { from { opacity: 0; transform: translateY(-8px); } }
        @keyframes ai-limit-out { to { opacity: 0; } }
        @media (max-width: 767px) {
          .ai-limit { top: 64px; left: 16px; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: start; width: auto; padding: 12px 8px 14px 16px; gap: 10px 8px; }
          .ai-limit :global(.c-icon-btn) { order: 0; }
          .ai-limit :global(.c-btn) { justify-self: start; }
          p { padding-top: 6px; }
          :global(.canvas-reminder) ~ .ai-limit-host .ai-limit { top: 120px; }
        }
      `}</style>
    </div>
  );
}
