import { useEffect, useRef, useState } from 'react';
import { Users, X } from 'lucide-react';
import PublishSheet from './PublishSheet';
import { crisisMark } from '../lib/crisisStay.mjs';
import { SHARE_TIP, offersShare } from '../lib/guideVisibility.mjs';
import { progressRead, useProgress } from '../lib/progress';
import { dismissTip } from '../lib/tips';
import useGuideVisibility from '../lib/useGuideVisibility';
import { readUserValue, writeUserValue } from '../lib/userStore';

const SHOWN = 'cordiaShareOffered'; // { guide, at, done }

// The line leaves once it is answered: focus goes to who can see the guide, which is what the answer was about.
const focusVisibility = () => requestAnimationFrame(() => document.querySelector('.vis [aria-haspopup]')?.focus({ preventScroll: true }));

// One quiet line on a guide the student has just made: share it by link, or close it for good. When it shows is
// lib/guideVisibility.mjs offersShare. The guide stays private until they press the button, and the Honor Code
// comes first exactly as it does from the visibility menu. Never beside a 988 reply shown on this page load.
//   ready: the guide has its questions, and nothing else on the page is asking for the student's attention
export default function ShareSuggestion({ guide, course, copy, ready, onChange, onToast }) {
  const progress = useProgress();
  const { asking, setAsking, shareLink } = useGuideVisibility({ guide, onChange, onToast });
  const [offer, setOffer] = useState(''); // the guide it is showing on
  const [busy, setBusy] = useState(false);
  const button = useRef(null);
  const wanted = offersShare({
    guide, course, copy, ready: ready && !crisisMark() && progressRead() && progress.wt?.status !== 'active',
    dismissed: progress.tips.includes(SHARE_TIP), shown: readUserValue(SHOWN),
  });

  useEffect(() => {
    if (!wanted) return;
    setOffer(guide.id);
    if (readUserValue(SHOWN)?.guide !== guide.id) writeUserValue(SHOWN, { guide: guide.id, at: Date.now() });
  }, [wanted, guide.id]);

  if (!wanted || offer !== guide.id) return null;

  const answered = () => writeUserValue(SHOWN, { guide: guide.id, at: Date.now(), done: true });

  async function share(changes) {
    setBusy(true);
    const ok = await shareLink(changes);
    setBusy(false);
    if (ok) { answered(); focusVisibility(); }
    return ok;
  }

  return (
    <section className="share-offer" aria-label="Share with your class">
      <Users size={20} strokeWidth={1.75} aria-hidden="true" />
      <p>
        <strong>Share with your class</strong>
        <span>Only you can see this guide. Anyone you send the link to can study it{guide.attribution === 'anonymous' ? '' : ', with your name on it'}.</span>
      </p>
      <button ref={button} type="button" className="c-btn c-btn--secondary c-btn--sm" data-agent-wait="wait.share.suggest" disabled={busy} onClick={() => share()}>Share by link</button>
      <button type="button" className="c-icon-btn" onClick={() => { dismissTip(SHARE_TIP); focusVisibility(); }} aria-label="Don’t suggest sharing again" title="Don’t suggest this again"><X size={18} strokeWidth={1.75} aria-hidden="true" /></button>
      {asking && (
        <PublishSheet
          visibility={asking}
          attribution={guide.attribution || 'named'}
          onClose={() => { setAsking(null); button.current?.focus({ preventScroll: true }); }}
          onPublish={async chosen => { if (await share({ attribution: chosen, accept_honor_code: true })) setAsking(null); }}
          onPrivate={() => { answered(); onToast?.('Kept private'); setAsking(null); focusVisibility(); }}
        />
      )}
      <style jsx>{`
        .share-offer { display: flex; align-items: center; gap: 10px; padding: 8px 8px 8px 16px; border-radius: var(--r-row); background: var(--olive-tint); color: var(--ink); }
        .share-offer > :global(.lucide) { color: var(--olive-ink); flex: 0 0 auto; }
        .share-offer p { flex: 1 1 0; min-width: 0; margin: 0; display: grid; gap: 2px; font: 500 0.875rem/1.4 var(--font-sans); }
        .share-offer strong { font: 600 0.9375rem/1.4 var(--font-sans); }
        .share-offer .c-btn { flex: 0 0 auto; }
        @media (max-width: 560px) {
          .share-offer { display: grid; grid-template-columns: auto 1fr auto; align-items: start; }
          .share-offer > :global(.lucide) { margin-top: 10px; }
          .share-offer p { grid-column: 2; padding-top: 8px; }
          .share-offer .c-icon-btn { grid-column: 3; grid-row: 1; }
          .share-offer .c-btn { grid-column: 2; justify-self: start; margin-bottom: 4px; }
        }
      `}</style>
    </section>
  );
}
