import { useSyncExternalStore } from 'react';
import { onStudentReset } from './browserStore.mjs';

// What the guide's tabs (components/GuideTabs.js) need to know about the guide the page has already loaded: is it
// someone else's shared guide, and is it nursing material. In memory only, for this page load.
const NURSING_TERMS = ['nursing', 'nurse', 'nclex', 'patient', 'vital signs', 'medication administration', 'care plan', 'nursing diagnosis', 'iv therapy', 'delegation', 'scope of practice', 'sbar', 'discharge planning', 'wound care', 'fall prevention', 'infection control', 'postoperative', 'preoperative', 'lab values', 'contraindications'];

// NCLEX Mode is offered only for nursing material.
export function isNursing(guide) {
  if (guide?.domain === 'nursing') return true;
  const text = `${guide?.title || ''}\n${guide?.study_guide || ''}`.toLowerCase();
  return NURSING_TERMS.filter(term => text.includes(term)).length >= 4;
}

const known = new Map();
const listeners = new Set();
// Sign-out or another account: what one student's guides are is not the next one's.
onStudentReset(() => { known.clear(); listeners.forEach(listener => listener()); });

export function noteGuide(guide) {
  if (!guide?.id) return;
  const id = String(guide.id);
  const before = known.get(id);
  // nursing stays undefined (not known) until a read carries the guide's text: a read of only the cards does not.
  const judged = guide.domain || guide.study_guide !== undefined ? isNursing(guide) : before?.nursing;
  const next = { viewer: Boolean(guide.viewer), nursing: judged };
  if (before && before.viewer === next.viewer && before.nursing === next.nursing) return;
  known.set(id, next);
  listeners.forEach(listener => listener());
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useGuideInfo(guideId) {
  return useSyncExternalStore(subscribe, () => known.get(String(guideId)) || null, () => null);
}
