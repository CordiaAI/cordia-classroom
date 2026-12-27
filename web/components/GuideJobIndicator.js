import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { useRouter } from 'next/router';
import CordiaLoader from './CordiaLoader';
import GuidePages from './GuidePages';
import { openUpgrade } from '../lib/api';
import { dismissGuideJob, useGuideJobs } from '../lib/guideJobs';
import { newGuideHref } from '../lib/checkYourself';

// How long a "… is ready" notice stays before it clears itself (the set is in the Library).
const DONE_NOTICE_MS = 20000;

// One notice, from Building to ready: the same element the whole way, so its pages stay on it.
function JobNotice({ job, more }) {
  const router = useRouter();
  const note = useRef(null);
  const built = useRef(job.status === 'running'); // made while the student was here, so its pages were seen landing
  const running = job.status === 'running';
  const pages = built.current && job.status !== 'error';
  return (
    <div ref={note} className={`guide-job guide-job-${job.status}${pages ? ' has-pages' : ''}`} role={running ? 'status' : undefined}>
      {pages && <GuidePages note={note} title={job.title} guideId={job.guideId} ready={!running} />}
      {running && <CordiaLoader size={20} label="Making your guide" />}
      {running ? <span>Building “{job.title}”{more > 0 ? ` + ${more} more` : ''}…</span>
        : job.status === 'done' ? <span>“{job.title}” is ready{job.from ? ` (from ${job.from})` : ''}</span>
          : <span>{job.error}</span>}
      {job.status === 'done' && (
        <button type="button" className="guide-job-open" onClick={() => { dismissGuideJob(job.id); router.push(newGuideHref(job.guideId)); }}>Open</button>
      )}
      {job.status === 'error' && job.upgrade && (
        <button type="button" className="guide-job-open" onClick={() => { dismissGuideJob(job.id); openUpgrade({ feature: 'guide' }); }}>View plans</button>
      )}
      {!running && <button type="button" className="c-icon-btn guide-job-dismiss" onClick={() => dismissGuideJob(job.id)} aria-label="Dismiss"><X size={18} strokeWidth={1.75} aria-hidden="true" /></button>}
    </div>
  );
}

// Top-right status for study guides building in the background, on every page.
// Every notice wraps to fit the screen, so its Open and × buttons are always reachable.
export default function GuideJobIndicator() {
  const router = useRouter();
  const jobs = useGuideJobs();
  const doneKey = jobs.filter(job => job.status === 'done').map(job => `${job.id}:${job.guideId}`).join(',');

  // A finished set's notice clears itself after a while, and at once on that set's own page.
  useEffect(() => {
    const done = jobs.filter(job => job.status === 'done');
    const here = typeof router.query.id === 'string' && router.pathname.startsWith('/guide/') ? router.query.id : '';
    done.filter(job => job.guideId && job.guideId === here).forEach(job => dismissGuideJob(job.id));
    const timers = done.filter(job => job.guideId !== here).map(job => setTimeout(() => dismissGuideJob(job.id), DONE_NOTICE_MS));
    return () => timers.forEach(clearTimeout);
  }, [doneKey, router.asPath]);

  if (!jobs.length) return null;

  const running = jobs.filter(job => job.status === 'running');
  const finished = jobs.filter(job => job.status !== 'running');

  return (
    <div className="guide-jobs" aria-live="polite">
      {[...running.slice(0, 1), ...finished].map(job => <JobNotice key={job.id} job={job} more={running.length - 1} />)}
      <style jsx global>{`
        .guide-jobs { position: fixed; top: 86px; right: 20px; z-index: 95; display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; justify-items: end; width: max-content; max-width: min(380px, calc(100vw - 32px)); }
        .guide-job { display: flex; align-items: center; gap: 10px; min-width: 0; max-width: 100%; box-sizing: border-box; padding: 8px 10px 8px 14px; border: 1px solid var(--line); border-radius:12px; background: var(--surface); box-shadow:var(--shadow-card); color: var(--ink); font-size: 0.8125rem; font-weight:600; }
        .guide-job span { flex: 1 1 auto; min-width: 0; white-space: normal; overflow-wrap: anywhere; line-height: 1.35; }
        .guide-job-running .cordia-loader { gap: 0; flex: 0 0 auto; }
        .guide-job-running .cordia-loader svg { filter: none; }
        .guide-job-error span { color: var(--error); }
        .guide-job-open { flex: 0 0 auto; padding: 5px 11px; border: 0; border-radius:999px; background: var(--olive); color: var(--on-olive); font: inherit; font-size: 0.8125rem; cursor: pointer; }
        .guide-job .guide-job-dismiss { position: relative; width: 32px; height: 32px; }
        .guide-job .guide-job-dismiss::after { content: ''; position: absolute; inset: -6px; border-radius: 50%; }
        @media (max-width: 720px) { .guide-jobs { top: auto; bottom: calc(var(--tabbar-h, 0px) + 80px); left: 16px; right: 16px; width: auto; max-width: none; } }
      `}</style>
    </div>
  );
}
