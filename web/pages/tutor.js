import { useMemo } from 'react';
import { useRouter } from 'next/router';
import { useRequireAuth } from '../lib/auth';
import AIChatWidget from '../components/AIChatWidget';
import { lastGuide } from '../lib/userStore';

// The Tutor at full size. Everywhere else it opens as a side panel from "Ask".
export default function TutorPage() {
  const { ready } = useRequireAuth();
  const { query, isReady } = useRouter();
  // /tutor?assignment=canvas-123&title=...: opened from an assignment, rubric and all.
  const key = typeof query.assignment === 'string' && /^[\w@.:-]{1,200}$/.test(query.assignment) ? query.assignment : '';
  const assignment = useMemo(() => (key ? { key, title: typeof query.title === 'string' ? query.title.slice(0, 200) : '' } : null), [key, query.title]);
  // ?ask=... fills the box with a first question (e.g. "Check my draft against the rubric").
  const ask = typeof query.ask === 'string' ? query.ask.slice(0, 500) : '';
  // ?general=1: a clean General chat with nothing selected (the Tutor's "Continue in a new chat", backend TU2).
  const general = query.general === '1';
  // ?chat=<id>: a saved chat opened from the sidebar's Recent chats.
  const chat = typeof query.chat === 'string' && /^[\w-]{1,64}$/.test(query.chat) ? query.chat : '';
  // Wait for the address to be read, so a chat from Recent chats isn't preceded by a fresh one.
  if (!ready || !isReady) return null;
  return (
    <div className="tutor-page">
      <h1 className="sr-only">Tutor</h1>
      <div className="c-glass tutor-page-panel">
        <AIChatWidget preferredGuideId={assignment || general ? '' : lastGuide()?.id || ''} freshOnMount resumeChatId={chat} assignment={assignment} initialPrompt={ask} startGeneral={general} />
      </div>
      <style jsx>{`
        .tutor-page { display: grid; justify-items: center; }
        .tutor-page-panel { width: min(820px, 100%); height: calc(100vh - var(--bar-h) - 56px); min-height: 480px; border-radius:var(--r-card); overflow: hidden; display: flex; }
        .tutor-page-panel :global(.cordia-tutor) { flex: 1; min-width: 0; }
        @media (max-width: 767px) { .tutor-page-panel { height: calc(100vh - 56px - var(--tabbar-h) - 120px); } }
      `}</style>
    </div>
  );
}
