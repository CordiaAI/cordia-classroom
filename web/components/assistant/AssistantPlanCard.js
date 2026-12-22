import { ArrowUpRight, MessageCircle } from 'lucide-react';
import { ASSISTANT_OFFER, assistantPlanLine } from '../../lib/plans';
import { assistantAppUrl } from '../../lib/assistantOrigin.mjs';

const ICON = { size: 20, strokeWidth: 1.75, 'aria-hidden': true };

// Settings › Plan: where Cordia Assistant stands for this student. Academic Weapon includes it, an add-on
// bought in the Assistant turns it on, and every other plan gets the offer, linked to the Assistant's own
// upgrade page (same sign-in). The Assistant opens in its own tab: it is its own app.
export default function AssistantPlanCard({ status }) {
  const line = assistantPlanLine(status);
  if (line.kind === 'none') return null; // no add-on to offer until the Assistant's checkout is live
  const has = line.kind !== 'offer';
  return (
    <div className="c-card settings-card asst-row asst-plan" data-spot="plan-assistant">
      <span className="asst-row-label">
        <MessageCircle {...ICON} />
        <span className="asst-app-text">
          <strong className="asst-row-title">{ASSISTANT_OFFER.name}</strong>
          <span className="c-meta">{line.kind === 'included' ? ASSISTANT_OFFER.includedWithPlan : has ? line.text : ASSISTANT_OFFER.pitch}</span>
        </span>
      </span>
      <div className="asst-actions">
        {has ? (
          <a className="c-btn c-btn--secondary" href={assistantAppUrl()} target="_blank" rel="noopener noreferrer">
            {ASSISTANT_OFFER.open}<ArrowUpRight {...ICON} /><span className="sr-only"> (opens in a new tab)</span>
          </a>
        ) : (
          <a className="c-btn c-btn--secondary" href={assistantAppUrl(ASSISTANT_OFFER.upgradePath)} target="_blank" rel="noopener noreferrer">
            {/* "7-day" never breaks at its hyphen when the label wraps on a phone. */}
            {line.text.replace(/(\d)-day/g, '$1\u2011day')}<ArrowUpRight {...ICON} /><span className="sr-only"> (opens in a new tab)</span>
          </a>
        )}
      </div>
    </div>
  );
}
