import { useEffect, useMemo } from 'react';
import { useRouter } from 'next/router';
import { useRequireAuth } from '../lib/auth';
import AIChatWidget from '../components/AIChatWidget';
import { lastGuide } from '../lib/userStore';
import { askFromQuery, assignmentFromQuery } from '../lib/chatAssignment.mjs';
import { shellOnPhone } from '../lib/useNewShell';
import { HOME_ROUTE } from '../lib/newShell.mjs';

// The Tutor at full size. Everywhere else it opens as a side panel from "Ask".
export default function TutorPage() {
  const { ready } = useRequireAuth();
  const router = useRouter();
  const { query, isReady } = router;
  // /tutor?assignment=canvas-123&title=...: opened from an assignment, rubric and all.
  const assignment = useMemo(() => assignmentFromQuery(query), [query.assignment, query.title]);
  const ask = askFromQuery(query);
  // ?general=1: a clean General chat with nothing selected (the Tutor's "Continue in a new chat", backend TU2).
  const general = query.general === '1';
  // ?chat=<id>: a saved chat opened from the sidebar's Recent chats.
  const chat = typeof query.chat === 'string' && /^[\w-]{1,64}$/.test(query.chat) ? query.chat : '';
  // A phone with the new shell on works on an assignment in the chat page, like every other chat there.
  const toChat = ready && isReady && Boolean(assignment) && shellOnPhone();
  useEffect(() => {
    if (toChat) router.replace({ pathname: HOME_ROUTE, query: { assignment: assignment.key, title: assignment.title, ...(ask ? { ask } : {}) } });
  }, [toChat]);
  // Wait for the address to be read, so a chat from Recent chats isn't preceded by a fresh one.
  if (!ready || !isReady || toChat) return null;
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
