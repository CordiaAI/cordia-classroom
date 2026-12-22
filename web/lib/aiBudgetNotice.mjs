// What the AI limit notice says (components/AiBudgetNotice.js), from /billing/status: `ai_budget` is 'full', 'saver'
// (past the month's cap: lighter models) or 'stop' (paused until the reset). No amounts: they are Cordia's cost.
import { nextReset, resetLabel } from './plans.js';

export function budgetNotice(status) {
  const mode = status?.ai_budget;
  if (mode !== 'saver' && mode !== 'stop') return null;
  const resetsAt = status.resets_at || nextReset();
  const trial = Boolean(status.on_trial);
  return {
    key: `${mode}:${resetsAt.slice(0, 7)}:${trial ? 'trial' : status.tier}`,  // closing it lasts until one of these changes
    title: `You've hit this month's AI limit. It resets ${resetLabel(resetsAt)}.`,
    body: mode === 'saver'
      ? "Until then, new guides, visuals and the Tutor's voice are simpler."
      : "Until then, new AI work is paused. What you've already made still works.",
    // The next plan up, for the upgrade window; null on Academic Weapon.
    upgrade: trial || status.tier === 'pro' ? 'weapon' : status.tier === 'weapon' ? null : 'pro',
    resetsAt,
  };
}
