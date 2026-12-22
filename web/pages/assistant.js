import { useRouter } from 'next/router';
import { useRequireAuth } from '../lib/auth';
import { ArrowUpRight } from 'lucide-react';
import AssistantSettings from '../components/assistant/AssistantSettings';
import { ASSISTANT_OFFER } from '../lib/plans';
import { assistantAppUrl } from '../lib/assistantOrigin.mjs';

// Cordia Assistant, Cordia's texting assistant: its own place in the nav. Everything on it
// loads from /assistant/api/* (the Assistant app, forwarded in next.config.js). The Assistant is also its own
// app (assistant.cordiaai.io, same sign-in); the header opens it in its own tab.
export default function AssistantPage() {
  const { ready } = useRequireAuth();
  const router = useRouter();
  if (!ready) return null;
  return (
    <div className="c-page assistant-page">
      <header className="c-page-head">
        <h1 className="c-title">Assistant</h1>
        <a className="c-btn c-btn--secondary" href={assistantAppUrl()} target="_blank" rel="noopener noreferrer" data-spot="assistant-open-app">
          {ASSISTANT_OFFER.open}<ArrowUpRight size={20} strokeWidth={1.75} aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span>
        </a>
      </header>
      <AssistantSettings onOpenPlan={() => router.push('/settings?section=plan')} />
    </div>
  );
}
