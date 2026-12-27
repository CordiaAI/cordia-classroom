import { Fragment, useState } from 'react';
import Link from 'next/link';
import { X } from 'lucide-react';
import { deadlineTitle, safeHref } from '../../lib/formatters';

const SHOWN = 4;

function shortDate(value) {
  const date = new Date(value || '');
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

// What each alert says (from GET /alerts).
const ALERT_TEXT = {
  grade_drop: alert => `Grade dropped: ${alert.from}% → ${alert.to}%`,
  missing: alert => `Missing: ${alert.title}`,
  deadline: alert => `Date change: ${alert.title}`,
  new_work: alert => `New work: ${alert.title}`,
  exam_prep: alert => `${alert.title} in ${alert.days} day${alert.days === 1 ? '' : 's'}`,
  module_done: alert => `Finished: ${alert.module}`,
  draft_stalled: alert => `${alert.title}: draft hasn't grown in 2 days`,
  repo_quiet: alert => `${alert.title}: no commits in 2 days`,
  slack_post: alert => `#${alert.channel}: ${alert.title}`,
  date_change: alert => (alert.change === 'cancelled'
    ? `Cancelled: ${alert.title}`
    : `${alert.title}: ${shortDate(alert.old_due)} → ${shortDate(alert.new_due)}`),
};

// "Prof. Lee" from "Prof. Lee <lee@school.edu>"; the address when there's no name.
function senderName(sender) {
  const text = String(sender || '');
  const open = text.indexOf('<');
  if (open < 0) return text.trim();
  const close = text.indexOf('>', open);
  return text.slice(0, open).trim() || text.slice(open + 1, close < 0 ? undefined : close).trim();
}

// An alert's title without its Canvas section code; a Slack post is shown as it was written.
const cleaned = row => (row.alert && row.alert.kind !== 'slack_post' ? { ...row, alert: { ...row.alert, title: deadlineTitle(row.alert) } } : row);

// What changed in the student's classes and apps: alerts (GET /alerts), each with its one action and a dismiss, then the
// announcements no alert covers (lib/todayTasks.mjs classUpdates). busy: the id of the alert whose action is running.
export default function ClassUpdates({ updates, busy, onAccept, onReview, onDismiss }) {
  const [all, setAll] = useState(false);
  if (!updates.length) return null;

  return (
    <section className="c-section" aria-labelledby="updates-title">
      <h2 id="updates-title" className="c-section-title">Class updates</h2>
      <div className="c-card c-list">
        {(all ? updates : updates.slice(0, SHOWN)).map(cleaned).map(({ key, alert, news }) => (
          <Fragment key={key}>
            {alert ? (
              <div className={'c-list-row today-alert is-' + alert.kind}>
                <span className="c-grow">
                  <span className="today-alert-title">{ALERT_TEXT[alert.kind]?.(alert) || alert.title}</span>
                  <span className="c-meta">{[alert.kind === 'date_change' ? senderName(alert.sender) : alert.course, alert.summary,
                    (alert.kind === 'draft_stalled' || alert.kind === 'repo_quiet') && `due in ${alert.days} day${alert.days === 1 ? '' : 's'}`,
                    alert.kind === 'slack_post' && 'Slack'].filter(Boolean).join(' · ')}</span>
                </span>
                {alert.url && <a className="c-btn c-btn--quiet c-btn--sm" href={safeHref(alert.url, '#')} target="_blank" rel="noreferrer">Open</a>}
                {alert.kind === 'draft_stalled' && (
                  <Link className="c-btn c-btn--secondary c-btn--sm" href={`/tutor?assignment=${encodeURIComponent(alert.item_key)}&title=${encodeURIComponent(alert.title || '')}&ask=${encodeURIComponent('Help me get unstuck on my draft: what should I write next, based on the rubric?')}`}>Get unstuck</Link>
                )}
                {alert.kind === 'repo_quiet' && (
                  <Link className="c-btn c-btn--secondary c-btn--sm" href={`/tutor?assignment=${encodeURIComponent(alert.item_key)}&title=${encodeURIComponent(alert.title || '')}&ask=${encodeURIComponent('Read my code against the instructions and help me pick the next thing to build.')}`}>Get unstuck</Link>
                )}
                {alert.kind === 'date_change' && (
                  <button type="button" className="c-btn c-btn--secondary c-btn--sm" disabled={Boolean(busy)} onClick={() => onAccept(alert)}>
                    {busy === alert.id ? 'Updating…' : alert.change === 'cancelled' ? 'Remove it' : 'Update'}
                  </button>
                )}
                {(alert.kind === 'exam_prep' || (alert.kind === 'module_done' && alert.folder_id)) && (
                  <button type="button" className="c-btn c-btn--secondary c-btn--sm" disabled={Boolean(busy)} onClick={() => onReview(alert)}>
                    {busy === alert.id ? 'Gathering…' : alert.kind === 'exam_prep' ? 'Build review' : 'Make review set'}
                  </button>
                )}
                <button type="button" className="c-icon-btn" aria-label="Dismiss" onClick={() => onDismiss(alert)}><X size={18} strokeWidth={1.75} aria-hidden="true" /></button>
              </div>
            ) : (
              <div className="c-list-row today-alert">
                <span className="c-grow">
                  <span className="today-alert-title">{news.title}{news.changes !== 'none' && <span className="cu-flag">{news.changes === 'deadline' ? 'Date change' : 'New work'}</span>}</span>
                  <span className="c-meta">{[news.course, news.summary].filter(Boolean).join(' · ')}</span>
                </span>
              </div>
            )}
          </Fragment>
        ))}
      </div>
      {updates.length > SHOWN && <button type="button" className="c-btn c-btn--quiet c-btn--sm cu-more" aria-expanded={all} onClick={() => setAll(value => !value)}>{all ? 'Show fewer' : `Show all ${updates.length}`}</button>}
      <style jsx>{`
        .cu-more { justify-self: start; }
        .cu-flag { margin-left: 8px; padding: 2px 8px; border-radius: var(--r-pill); background: var(--olive-tint); color: var(--olive-ink); font: 600 var(--fs-12)/1.4 var(--font-sans); }
        .today-alert { gap: var(--space-3); }
        .today-alert .c-grow { display: grid; gap: 2px; min-width: 0; }
        .today-alert-title { font: 600 var(--fs-15)/1.4 var(--font-sans); color: var(--ink); }
        .today-alert.is-grade_drop .today-alert-title, .today-alert.is-missing .today-alert-title { color: var(--error); }
        .today-alert.is-date_change .today-alert-title { font-variant-numeric: tabular-nums; }
        /* Phones: the text and its dismiss share the first line; the action drops under the text. */
        @media (max-width: 480px) {
          .today-alert { flex-wrap: wrap; row-gap: var(--space-2); }
          .today-alert .c-grow { flex-basis: calc(100% - 56px); }
          .today-alert :global(.c-icon-btn) { order: 1; }
          .today-alert :global(.c-btn) { order: 2; }
        }
      `}</style>
    </section>
  );
}
