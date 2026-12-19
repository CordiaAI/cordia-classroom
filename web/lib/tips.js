import { getProgress, updateProgress } from './progress';
import { studentSet } from './browserStore.mjs';

// One-time tips (glass pill, a few words), each at the moment a feature is useful. A tap
// dismisses it for good; at most one per session, never during a walkthrough.
export const TIPS = {
  ask: { text: 'Ask why', icon: 'MessageCircle' },
  calendar: { text: 'Add deadlines', icon: 'CalendarDays' },
  insights: { text: 'Your weak spots', icon: 'ChartColumn' },
  highlight: { text: 'Highlight to explain', icon: 'Highlighter' },
  keys: { text: 'Space flips · 1 Still learning · 2 Got it', icon: 'Keyboard' },
  typing: { text: 'Typing shortcuts', icon: 'Keyboard' },
};

export const TIP_EVENT = 'cordia:tip';
export const TIP_DONE_EVENT = 'cordia:tip-done';

// What's new adds a tip per new feature at runtime (lib/whatsNew.js): its anchor is any selector,
// and `release` names the feature, so dismissing the tip dismisses the feature too.
export function registerTip(id, tip) {
  if (!TIPS[id]) TIPS[id] = tip;
}

export function tipSelector(id) {
  return TIPS[id]?.selector || `[data-tip="${id}"]`;
}

export function isTipDismissed(id) {
  return getProgress().tips.includes(id);
}

export function dismissTip(id) {
  if (!isTipDismissed(id)) updateProgress(current => ({ tips: [...current.tips, id] }));
}

// The student did what the tip teaches: dismissed for good, and closed if it is showing.
export function finishTip(id) {
  dismissTip(id);
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(TIP_DONE_EVENT, { detail: { id } }));
}

function shownThisSession() {
  try { return sessionStorage.getItem('cordiaTipShown'); } catch { return null; }
}

export function requestTip(id, text) {
  if (typeof window === 'undefined' || !TIPS[id] || isTipDismissed(id)) return;
  if (getProgress().wt?.status === 'active') return;
  const shown = shownThisSession();
  if (shown && shown !== id) return;
  window.dispatchEvent(new CustomEvent(TIP_EVENT, { detail: { id, text } }));
}

export function markTipShown(id) {
  try { studentSet('session', 'cordiaTipShown', id); } catch {}
}
