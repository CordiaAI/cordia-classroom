// Plain helpers for guide visibility (social plan, Stage 3), kept free of React and the API so the
// Node tests can check them.

export const VISIBILITIES = ['public', 'link', 'classroom', 'private'];
export const VISIBILITY_LABELS = { public: 'Public', link: 'Link', classroom: 'Classroom', private: 'Private' };

// The chip's text: "Classroom · MGT 300" names the class; anything unknown reads as Private.
export function chipLabel(visibility, course) {
  const key = VISIBILITIES.includes(visibility) ? visibility : 'private';
  return key === 'classroom' && course?.code ? `Classroom · ${course.code}` : VISIBILITY_LABELS[key];
}

// One line of the outline preview as plain text: no heading marks, quote marks, bullets or bold.
export function outlineLine(line) {
  const text = String(line || '').trim();
  return {
    heading: /^#{1,6}\s/.test(text),
    text: text.replace(/^#{1,6}\s+/, '').replace(/^>\s*/, '').replace(/^[-*•]\s+/, '')
      .replace(/\*\*(.+?)\*\*|__(.+?)__/g, '$1$2').replace(/`([^`]+)`/g, '$1').replace(/\s+/g, ' ').trim(),
  };
}

// The second line of a saved guide in Library > Saved.
export function savedMeta(item) {
  const who = item.author ? item.author.display_name || `@${item.author.username}` : 'Anonymous classmate';
  const count = Number(item.question_count) || 0;
  const updated = Number(item.version || 1) > Number(item.pinned_version || 1) ? 'Updated since you saved it' : '';
  return [who, `${count} ${count === 1 ? 'question' : 'questions'}`, updated].filter(Boolean).join(' · ');
}

// "Share with your class" on a guide the student has just made (components/ShareSuggestion.js). It only ever offers:
// nothing is shared until they press its button. Kept rare on purpose: a private guide of their own, made in the
// last day, with questions to study; one guide a week; and never again once they close it.
//   shown: { guide, at, done } the last guide it was offered on, in this browser; done: they answered it there
const DAY = 86400000;
export const SHARE_TIP = 'share-class'; // in the account's dismissed tips, so closing it holds on every device
export function offersShare({ guide, course, copy, ready, dismissed, shown, now = Date.now() }) {
  if (!guide?.id || !ready || dismissed || copy) return false;
  if ((guide.visibility || 'private') !== 'private' || (guide.review_status || 'ok') !== 'ok' || course?.sharing_blocked) return false;
  const age = now - Date.parse(guide.created_at || '');
  if (!(age < DAY)) return false;
  if (shown?.guide === guide.id) return !shown.done;
  return !shown?.at || now - shown.at >= 7 * DAY;
}
